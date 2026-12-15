// Расшифровка в браузере: whisper через transformers.js, на видеокарте (WebGPU), если она есть,
// иначе на процессоре. Звук не покидает компьютер; из сети скачивается только модель, один раз,
// дальше она лежит в кэше браузера.
//
// Вход:  {op: 'run', model, language, tracks: [{who, offsetS, samples: Float32Array 16 кГц}]}
// Выход: {type: 'load', file, loaded, total} пока качается модель,
//        {type: 'progress', done, total} по кускам звука,
//        {type: 'done', items: [{seg: {start, end, text}, who}], device, model},
//        {type: 'error', message}

import { pipeline, env, Tensor } from './vendor/transformers.min.js';
import { RATE, LANGS, power, chunks, hasSpeech, clean, unloop } from './textclean.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;

export const MODELS = {
  turbo: { id: 'onnx-community/whisper-large-v3-turbo', title: 'whisper large-v3-turbo' },
  small: { id: 'onnx-community/whisper-small', title: 'whisper small' },
  base: { id: 'onnx-community/whisper-base', title: 'whisper base' },
};

let loaded = null; // {key, asr, device}

async function gpu() {
  try {
    const a = navigator.gpu && (await navigator.gpu.requestAdapter());
    return a ? { ok: true, f16: a.features.has('shader-f16') } : { ok: false };
  } catch {
    return { ok: false };
  }
}

async function load(modelKey) {
  const m = MODELS[modelKey] || MODELS.turbo;
  const g = await gpu();
  const device = g.ok ? 'webgpu' : 'wasm';
  const key = `${m.id}|${device}`;
  if (loaded && loaded.key === key) return loaded;
  let dtype;
  if (device === 'webgpu') {
    // fp16 вдвое меньше и быстрее, но нужна поддержка видеокартой; без неё большая модель в 8 бит
    dtype = { encoder_model: g.f16 ? 'fp16' : modelKey === 'turbo' ? 'q8' : 'fp32', decoder_model_merged: 'q4' };
  } else {
    dtype = { encoder_model: 'q8', decoder_model_merged: 'q8' };
  }
  const asr = await pipeline('automatic-speech-recognition', m.id, {
    device,
    dtype,
    progress_callback: (p) => {
      if (p.status === 'progress') self.postMessage({ type: 'load', file: p.file, loaded: p.loaded, total: p.total });
    },
  });
  loaded = { key, asr, device, title: m.title };
  return loaded;
}

// Язык куска: whisper сам по себе (в transformers.js) без языка считает речь английской и переводит
// на английский. Поэтому язык выбирается явно: первый шаг декодера после <|startoftranscript|>,
// самый вероятный из LANGS (те же языки, что разрешены на Маке).
async function detectLang(asr, audio) {
  const gc = asr.model.generation_config;
  const sot = gc.decoder_start_token_id;
  const cand = LANGS.map((l) => [l, gc.lang_to_id[`<|${l}|>`]]).filter(([, id]) => id !== undefined);
  if (!cand.length) return null; // модель только английская: язык не выбрать
  const { input_features } = await asr.processor(audio);
  const out = await asr.model({
    input_features,
    decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]),
  });
  const logits = out.logits.data;
  const off = logits.length - out.logits.dims[out.logits.dims.length - 1]; // последний шаг
  let best = cand[0];
  for (const c of cand) if (logits[off + c[1]] > logits[off + best[1]]) best = c;
  return best[0];
}

async function run({ model, language, tracks }) {
  const { asr, device, title } = await load(model);
  const lang = language && language !== 'auto' ? language : null;
  const plan = tracks.map((t) => {
    const pw = power(t.samples);
    return { ...t, parts: chunks(t.samples.length, pw).filter(([a, b]) => hasSpeech(pw, a, b)) };
  });
  const total = plan.reduce((s, t) => s + t.parts.length, 0);
  let done = 0;
  self.postMessage({ type: 'progress', done, total });
  const items = [];
  for (const t of plan) {
    const segs = [];
    for (const [a, b] of t.parts) {
      const audio = t.samples.subarray(a, b);
      const chunkLang = lang || (await detectLang(asr, audio)) || 'en';
      const out = await asr(audio, {
        language: chunkLang,
        task: 'transcribe',
        return_timestamps: true,
      });
      const base = t.offsetS + a / RATE;
      const parts = out.chunks && out.chunks.length ? out.chunks : [{ timestamp: [0, (b - a) / RATE], text: out.text || '' }];
      for (const c of parts) {
        const text = clean(c.text || '');
        if (!text) continue;
        const [s, e] = c.timestamp || [0, null];
        segs.push({
          start: Math.round((base + (s || 0)) * 100) / 100,
          end: Math.round((base + (e ?? (b - a) / RATE)) * 100) / 100,
          text,
          lang: chunkLang,
        });
      }
      done += 1;
      self.postMessage({ type: 'progress', done, total });
    }
    for (const seg of unloop(segs)) items.push({ seg, who: t.who });
  }
  return { items, device, model: title };
}

self.onmessage = async (e) => {
  if (e.data.op !== 'run') return;
  try {
    const r = await run(e.data);
    self.postMessage({ type: 'done', ...r });
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err), started: !!loaded });
  }
};
