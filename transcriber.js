// Расшифровка записи прямо здесь, без Мака: звук дорожек раскодируется в 16 кГц моно,
// whisper работает в фоновом потоке (asr-worker.js), текст собирается в том же формате,
// что делает Мак, и сохраняется рядом с записью (transcript.md).

import { RATE, transcriptMd } from './textclean.js';

export const MODEL_SIZES = { turbo: '≈1,3 ГБ', small: '≈300 МБ', base: '≈100 МБ' };

// Раскодировать дорожку WebM/Opus в 16 кГц моно. OfflineAudioContext пересэмплирует сам.
async function decode(file) {
  const ctx = new OfflineAudioContext(1, RATE, RATE);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  if (buf.numberOfChannels === 1) return buf.getChannelData(0);
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += ch[i] / buf.numberOfChannels;
  }
  return out;
}

let worker = null;
function getWorker() {
  if (!worker) worker = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
  return worker;
}

// Модель остаётся загруженной в потоке между расшифровками; одновременно идёт одна.
let running = null;

// files: [{name, file}] из Store.files(); onStatus(text, fraction|null).
export async function transcribeHere({ meta, files, name, model, others = 'Собеседники', onStatus }) {
  if (running) throw new Error('уже идёт расшифровка другой записи, дождитесь её');
  const byName = new Map(files.map((f) => [f.name, f.file]));
  const tracks = [];
  for (const t of meta.tracks || []) {
    if (t.kind !== 'mic' && t.kind !== 'system') continue;
    const file = byName.get(t.file);
    if (!file || !file.size) continue;
    onStatus(`Готовлю звук: ${t.file}…`, null);
    let samples;
    try {
      samples = await decode(file);
    } catch (e) {
      throw new Error(`браузер не раскодировал ${t.file}: ${e.message}`);
    }
    tracks.push({ who: t.kind === 'mic' ? meta.speaker || 'Я' : others, offsetS: (t.offsetMs || 0) / 1000, samples });
  }
  if (!tracks.length) throw new Error('в записи нет дорожек со звуком');
  const total =
    (meta.durationMs || 0) / 1000 || Math.max(...tracks.map((t) => t.offsetS + t.samples.length / RATE));

  const w = getWorker();
  running = new Promise((resolve, reject) => {
    const dl = new Map(); // файл модели -> [скачано, всего]
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'load') {
        dl.set(m.file, [m.loaded || 0, m.total || 0]);
        let a = 0;
        let b = 0;
        for (const [x, y] of dl.values()) {
          a += x;
          b += y;
        }
        onStatus(`Скачиваю модель распознавания (один раз): ${Math.round(a / 1048576)} из ${Math.round(b / 1048576)} МБ`, b ? a / b : null);
      } else if (m.type === 'progress') {
        onStatus(m.total ? `Распознаю речь: кусок ${m.done} из ${m.total}` : 'Речи не найдено', m.total ? m.done / m.total : 1);
      } else if (m.type === 'done') resolve(m);
      else if (m.type === 'error') {
        const net = /fetch|network|NetworkError|Failed to load|404|403/i.test(m.message) && !m.started;
        reject(new Error(net
          ? `не удалось скачать модель распознавания с huggingface.co (сеть закрыта?). Отправьте запись на Мак, там расшифруется. Подробно: ${m.message}`
          : m.message));
      }
    };
    w.onerror = (e) => reject(new Error(e.message || 'фоновый поток распознавания упал'));
    w.postMessage(
      { op: 'run', model, language: meta.language, tracks },
      tracks.map((t) => t.samples.buffer),
    );
  });
  try {
    const r = await running;
    const label = `${r.model}, ${r.device === 'webgpu' ? 'видеокарта' : 'процессор'}`;
    return { md: transcriptMd({ name, meta, items: r.items, total, model: label }), device: r.device, segments: r.items.length };
  } catch (e) {
    // поток мог остаться в плохом состоянии (не хватило памяти видеокарты): следующий раз начнём с нового
    worker.terminate();
    worker = null;
    throw e;
  } finally {
    running = null;
  }
}
