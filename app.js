import { Store } from './store.js';
import { SAFARI, Session } from './session.js';
import { Meter, Watch, toDb } from './meters.js';
import { Receiver } from './uploader.js';
import { LOCAL_TRANSCRIPT } from './store.js';
import { transcribeHere } from './transcriber.js';
import { Board } from './board.js';
import { Todo } from './todo.js';
import { Questions } from './questions.js';
import { Shared } from './shared.js';

const $ = (s) => document.querySelector(s);
const SETTINGS_KEY = 'recorder.settings';
const DEFAULTS = { speaker: '', surface: 'monitor', quality: 'normal', asrModel: 'turbo', receiverUrl: '', token: '', language: 'auto', micId: '', me: '' };

const store = new Store();
let session = null;
let audioCtx = null;
const meters = { mic: null, system: null };
const watches = {
  mic: new Watch({ zeroMs: 5000, quietMs: 30000 }),
  system: new Watch({ zeroMs: 0, quietMs: 60000 }),
};
let loop = null;
const alerts = new Map();
const busy = new Map(); // id записи -> AbortController отправки
const jobs = new Map(); // id записи -> {text, frac}: что сейчас делается с записью (расшифровка, скачивание)

// ---------- настройки ----------

function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

let settings = loadSettings();

// Ссылка-приглашение: …/#pair=<адрес приёмника>|<код>. Фрагмент после # не
// уходит на сервер, его видит только этот браузер.
function readPairing() {
  // …/#pair=<адрес приёмника>|<код>[|<имя в расшифровке>]
  // macOS `open` и некоторые мессенджеры кодируют | как %7C
  const m = location.hash.replace(/%7C/gi, '|').match(/^#pair=([^|]+)\|([^|]+)(?:\|(.+))?$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    settings.receiverUrl = decodeURIComponent(m[1]);
    settings.token = decodeURIComponent(m[2]);
    if (m[3]) settings.speaker = decodeURIComponent(m[3]).trim().slice(0, 40);
    settings.me = ''; // ссылка именная: кто здесь, решит имя из неё
  } catch {
    showToast('Ссылка-приглашение повреждена (обрезалась при копировании?). Попросите прислать её заново.');
    return;
  }
  saveSettings(settings);
  showToast('Мак подключён: задачи и записи общие.');
  showTab('todo');
  refreshShared();
}

function showToast(text) {
  const el = document.createElement('div');
  el.className = 'card alert info';
  el.textContent = text;
  $('main').prepend(el);
  setTimeout(() => el.remove(), 8000);
}

// ---------- проверки браузера ----------

async function checkSupport() {
  const miss = [];
  if (!window.isSecureContext) miss.push('страница открыта не по https');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) miss.push('запись экрана');
  if (typeof MediaRecorder === 'undefined') miss.push('MediaRecorder');
  if (!navigator.storage || !navigator.storage.getDirectory) miss.push('хранилище файлов (OPFS)');
  else {
    try {
      if (!(await store.supported())) miss.push('быстрая запись файлов (OPFS)');
    } catch {
      miss.push('быстрая запись файлов (OPFS)');
    }
  }
  if (miss.length) {
    const el = $('#unsupported');
    el.hidden = false;
    el.textContent = `Этот браузер не умеет: ${miss.join(', ')}. Запись здесь не заработает, откройте рекордер в свежем Chrome, Edge или Safari. «Задачи» работают и тут.`;
    $('#startBtn').disabled = true;
  }
}

async function updateStorageInfo() {
  if (!navigator.storage || !navigator.storage.estimate) return;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  const free = quota - usage;
  $('#storageInfo').textContent = quota ? `свободно для записей ≈ ${fmtBytes(free)}` : '';
}

// ---------- микрофоны ----------

async function listMics() {
  const sel = $('#mic');
  let devices = [];
  try {
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  } catch {
    /* нет доступа */
  }
  const labelled = devices.some((d) => d.label);
  sel.innerHTML = '';
  sel.append(new Option('По умолчанию', ''));
  for (const d of devices) {
    if (!d.deviceId || d.deviceId === 'default') continue;
    sel.append(new Option(d.label || 'Микрофон', d.deviceId));
  }
  sel.value = [...sel.options].some((o) => o.value === settings.micId) ? settings.micId : '';
  $('#micAccess').hidden = labelled || devices.length === 0;
}

// ---------- предупреждения ----------

function setAlert(key, level, text) {
  const box = $('#alerts');
  let el = alerts.get(key);
  if (!text) {
    if (el) el.remove();
    alerts.delete(key);
    updateTitle();
    return;
  }
  if (!el) {
    el = document.createElement('div');
    alerts.set(key, el);
    box.append(el);
    if (level !== 'info') notify(text);
  }
  el.className = `alert ${level}`;
  el.textContent = text;
  updateTitle();
}

function notify(text) {
  if (document.visibilityState === 'visible') return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    new Notification('Рекордер', { body: text, tag: 'recorder-alert' });
  } catch {
    /* не поддерживается в этом окне */
  }
}

// Запись идёт, а открыта другая вкладка: беда со звуком всё равно должна быть на виду.
function showRecWarn() {
  const bad = [...alerts.values()].filter((el) => !el.classList.contains('info'));
  const worst = bad.find((el) => el.classList.contains('error')) || bad[0];
  const el = $('#recWarn');
  el.hidden = !session || !worst || currentTab() === 'rec';
  el.textContent = worst ? `Идёт запись. ${worst.textContent}` : '';
}

function updateTitle() {
  showRecWarn();
  if (!session || session.state !== 'recording') {
    document.title = 'Рекордер';
    return;
  }
  const bad = [...alerts.values()].some((el) => !el.classList.contains('info'));
  document.title = `${bad ? '⚠ ' : '● '}${fmtTime(session.mediaMs())} · Рекордер`;
}

// ---------- запись ----------

function currentOpts() {
  return {
    mode: document.querySelector('input[name=mode]:checked').value,
    surface: document.querySelector('input[name=surface]:checked').value,
    micId: $('#mic').value,
    language: $('#lang').value,
    title: $('#title').value.trim(),
    speaker: settings.speaker.trim() || 'Я',
    quality: settings.quality,
  };
}

async function start() {
  const err = $('#startError');
  err.textContent = '';
  const opts = currentOpts();
  settings.language = opts.language;
  settings.micId = opts.micId;
  saveSettings(settings);
  const s = new Session(store, opts);
  try {
    await s.acquire(); // первым делом: выбор экрана требует свежего клика
  } catch (e) {
    console.warn('acquire', e);
    err.textContent =
      e && e.name === 'NotAllowedError'
        ? 'Запись отменена или браузеру запрещено записывать экран/микрофон.'
        : `Не удалось начать: ${(e && e.message) || e}`;
    return;
  }
  session = s;
  audioCtx = audioCtx || new AudioContext();
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  s.addEventListener('alert', (e) => setAlert(e.detail.key, e.detail.level, e.detail.text));
  s.addEventListener('stream', (e) => attachMeter(e.detail.kind, e.detail.stream));
  s.addEventListener('screen-ended', () => stop());

  $('#setup').hidden = true;
  $('#live').hidden = false;
  $('#recDot').hidden = false;
  $('#liveTitle').textContent = opts.title;
  $('#sysMeter').classList.toggle('off', opts.mode !== 'screen');
  $('#sysMeter .state').textContent = opts.mode === 'screen' ? '' : 'не записывается';
  try {
    await s.start();
  } catch (e) {
    console.warn('start', e);
    await s.stop().catch(() => {});
    s.release();
    resetLive();
    err.textContent = `Запись не началась: ${(e && e.message) || e}`;
    return;
  }
  await keepAwake();
  loop = setInterval(tick, 200);
  window.addEventListener('beforeunload', guardUnload);
  refreshLibrary();
}

function attachMeter(kind, stream) {
  if (meters[kind]) meters[kind].disconnect();
  meters[kind] = new Meter(audioCtx, stream);
  watches[kind].reset();
  const el = kind === 'mic' ? $('#micMeter') : $('#sysMeter');
  el.classList.remove('off');
}

function tick() {
  if (!session || session.state !== 'recording') return;
  $('#timer').textContent = fmtTime(session.mediaMs());
  updateTitle();
  if (session.paused) return;
  const now = session.mediaMs();
  for (const kind of ['mic', 'system']) {
    const m = meters[kind];
    if (!m) continue;
    const lvl = m.read();
    const el = kind === 'mic' ? $('#micMeter') : $('#sysMeter');
    const db = toDb(lvl.rms);
    el.querySelector('.bar i').style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
    const st = watches[kind].update(now, lvl);
    el.classList.toggle('bad', st !== 'ok');
    if (st === 'zero') {
      el.querySelector('.state').textContent = 'нет сигнала';
      setAlert(
        `${kind}-silent`,
        'error',
        kind === 'mic'
          ? 'Микрофон не передаёт звук (сигнал нулевой). Проверьте устройство: сейчас ваш голос не записывается.'
          : 'Системный звук не идёт (сигнал нулевой): голоса собеседников сейчас не записываются.',
      );
    } else if (st === 'quiet') {
      const sec = Math.round((now - watches[kind].lastSound) / 1000);
      el.querySelector('.state').textContent = `тишина ${sec} с`;
      setAlert(
        `${kind}-silent`,
        'warn',
        kind === 'mic'
          ? `Микрофон молчит ${sec} с. Если вы говорите, проверьте, что выбран правильный микрофон.`
          : `Не слышно собеседников ${sec} с. Если разговор идёт, проверьте, что включён системный звук.`,
      );
    } else {
      el.querySelector('.state').textContent = db > -60 ? `${Math.round(db)} дБ` : 'тихо';
      setAlert(`${kind}-silent`);
    }
  }
}

async function stop() {
  if (!session || session.state !== 'recording') return;
  $('#stopBtn').disabled = true;
  $('#stopBtn').textContent = 'Сохраняю…';
  clearInterval(loop);
  await session.stop();
  window.removeEventListener('beforeunload', guardUnload);
  releaseAwake();
  resetLive();
  await refreshLibrary();
  showTab('lib'); // отсюда запись отправляется на Мак
}

function resetLive() {
  for (const k of Object.keys(meters)) {
    if (meters[k]) meters[k].disconnect();
    meters[k] = null;
  }
  for (const key of [...alerts.keys()]) setAlert(key);
  $('#live').hidden = true;
  $('#recDot').hidden = true;
  $('#live').classList.remove('paused');
  $('#setup').hidden = false;
  $('#stopBtn').disabled = false;
  $('#stopBtn').textContent = 'Остановить и сохранить';
  $('#pauseBtn').textContent = 'Пауза';
  $('#timer').textContent = '00:00:00';
  document.querySelectorAll('.meter').forEach((m) => m.classList.remove('bad'));
  session = null;
  updateTitle();
}

function togglePause() {
  if (!session) return;
  if (session.paused) {
    session.resume();
    $('#pauseBtn').textContent = 'Пауза';
    $('#live').classList.remove('paused');
  } else {
    session.pause();
    $('#pauseBtn').textContent = 'Продолжить';
    $('#live').classList.add('paused');
  }
}

function guardUnload(e) {
  e.preventDefault();
  e.returnValue = '';
}

let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    /* не дали: не страшно */
  }
}
function releaseAwake() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && session && session.state === 'recording' && !wakeLock) keepAwake();
});

// ---------- библиотека ----------

function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

function fmtBytes(n) {
  if (n < 1024) return `${n} Б`;
  const u = ['КБ', 'МБ', 'ГБ', 'ТБ'];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0).replace('.', ',')} ${u[i]}`;
}

function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

function slug(s) {
  return (s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function exportName(meta) {
  const d = (meta.startedAt || '').slice(0, 16).replace('T', '_').replace(':', 'h');
  return [d || meta.id, slug(meta.title)].filter(Boolean).join('_');
}

// Записи, которые остались в состоянии «пишется» после вылета браузера.
async function recoverInterrupted(list) {
  let held = new Set();
  if (navigator.locks && navigator.locks.query) {
    const q = await navigator.locks.query();
    held = new Set((q.held || []).map((l) => l.name));
  }
  for (const r of list) {
    if (r.meta.state !== 'recording') continue;
    if (session && session.id === r.id) continue;
    if (held.has(`rec-${r.id}`)) continue;
    r.meta.state = 'interrupted';
    r.meta.recoveredAt = new Date().toISOString();
    await store.writeMeta(r.id, r.meta);
  }
}

async function refreshLibrary() {
  let list = [];
  try {
    list = await store.list();
    await recoverInterrupted(list);
  } catch (e) {
    $('#library').innerHTML = '';
    $('#library').append(Object.assign(document.createElement('p'), { className: 'error-text', textContent: `Не удалось прочитать записи: ${e.message}` }));
    return;
  }
  const box = $('#library');
  box.innerHTML = '';
  if (!list.length) {
    box.innerHTML = '<p class="muted">Пока записей нет.</p>';
  }
  for (const r of list) box.append(renderItem(r));
  // отправленные, но ещё не обработанные (например, вкладку перезагрузили): узнать, чем кончилось
  if (settings.receiverUrl && settings.token) {
    const rx = new Receiver(settings.receiverUrl, settings.token);
    for (const r of list) if (r.meta.sentAt && !r.meta.processed && !busy.has(r.id)) pollProcessing(rx, r);
  }
  updateStorageInfo();
}

function badge(text, cls = '') {
  return Object.assign(document.createElement('span'), { className: `badge ${cls}`, textContent: text });
}

function renderItem(r) {
  const node = $('#recItem').content.firstElementChild.cloneNode(true);
  const m = r.meta;
  node.dataset.id = r.id;
  node.querySelector('.rec-title').textContent = m.title || 'Без названия';
  const parts = [fmtDate(m.startedAt), m.durationMs ? fmtTime(m.durationMs) : '', fmtBytes(r.size)];
  node.querySelector('.rec-sub').textContent = parts.filter(Boolean).join(' · ');
  const b = node.querySelector('.rec-badges');
  const live = session && session.id === r.id;
  if (live) b.append(badge('идёт запись', 'warn'));
  else if (m.state === 'interrupted') b.append(badge('прервана, записанное сохранено', 'warn'));
  const kinds = new Set((m.tracks || []).map((t) => t.kind));
  if (kinds.has('video')) b.append(badge('экран'));
  if (kinds.has('mic')) b.append(badge('микрофон'));
  if (kinds.has('system')) b.append(badge('собеседники'));
  b.append(badge(m.language === 'auto' || !m.language ? 'язык: авто' : `язык: ${m.language}`));
  if (m.sentAt) b.append(badge('отправлено на Мак', 'ok'));
  if (m.processed) b.append(badge('обработано на Маке', 'ok'));
  node.querySelectorAll('button').forEach((btn) => {
    btn.disabled = live;
    btn.addEventListener('click', () => act(btn.dataset.act, r, node));
  });
  if (busy.has(r.id)) {
    node.querySelector('[data-act=send]').textContent = 'Остановить отправку';
  }
  node.querySelector('[data-act=local]').hidden = !r.transcript;
  const dl = (m.processed && m.macResult) || {};
  for (const what of ['bundle', 'video']) {
    const btn = node.querySelector(`[data-act=${what}]`);
    btn.hidden = !dl[what];
    if (dl[what]) btn.textContent += ` (${fmtBytes(dl[what].size)})`;
  }
  const job = jobs.get(r.id);
  if (job) showJob(node, job);
  if (jobs.has(`asr:${r.id}`)) node.querySelector('[data-act=asr]').disabled = true;
  return node;
}

async function act(what, r, node) {
  const msg = node.querySelector('.rec-msg');
  if (what === 'delete') {
    if (!confirm(`Удалить запись «${r.meta.title || 'Без названия'}» с этого компьютера? Отменить будет нельзя.`)) return;
    busy.get(r.id)?.abort();
    await store.remove(r.id);
    return refreshLibrary();
  }
  if (what === 'save') return saveToFolder(r, msg);
  if (what === 'mp4') return saveMp4(r);
  if (what === 'send') return sendToMac(r, node);
  if (what === 'asr') return transcribeLocal(r);
  if (what === 'local') return downloadLocal(r, msg);
  if (what === 'bundle' || what === 'video') return downloadFromMac(r, what);
}

// ---------- работа с записью в фоне: показ хода ----------

function recNode(id) {
  return document.querySelector(`.rec[data-id="${id}"]`);
}

function showJob(node, job) {
  if (!node) return;
  node.querySelector('.rec-msg').textContent = job.text;
  const bar = node.querySelector('progress');
  bar.hidden = job.frac === undefined;
  if (job.frac === null) bar.removeAttribute('value');
  else if (job.frac !== undefined) bar.value = job.frac;
}

// Ход пишется в jobs, а не в узел: список может перерисоваться, пока идёт долгая работа.
function setJob(id, text, frac) {
  if (text === undefined) {
    jobs.delete(id);
    const node = recNode(id);
    if (node) node.querySelector('progress').hidden = true;
    return;
  }
  const job = { text, frac };
  jobs.set(id, job);
  showJob(recNode(id), job);
}

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

// Куда писать большой файл. Chrome и Edge: окно «Сохранить как», пишем прямо туда. Safari такого окна
// не даёт: пишем во временный файл браузера на диске и отдаём его на скачивание, память не занята.
// Вернёт null, если окно закрыли; writable null: собирать в памяти (совсем старый браузер).
async function openOutput(name, types) {
  if (window.showSaveFilePicker) {
    // окно открывается первым: браузер разрешает его только сразу после нажатия
    try {
      const h = await window.showSaveFilePicker({ suggestedName: name, ...(types ? { types } : {}) });
      return { writable: await h.createWritable(), finish: async () => {} };
    } catch (e) {
      if (e && e.name === 'AbortError') return null;
    }
  }
  try {
    const { writable, file } = await store.temp();
    return { writable, finish: async () => saveBlob(await file(), name) };
  } catch {
    return { writable: null, finish: async (blob) => saveBlob(blob, name) };
  }
}

async function transcribeLocal(r) {
  const key = `asr:${r.id}`;
  if (jobs.has(key)) return;
  jobs.set(key, true);
  const btn = recNode(r.id)?.querySelector('[data-act=asr]');
  if (btn) btn.disabled = true;
  try {
    const files = await store.files(r.id);
    const t0 = performance.now();
    const res = await transcribeHere({
      meta: r.meta,
      files,
      name: exportName(r.meta),
      model: settings.asrModel,
      onStatus: (text, frac) => setJob(r.id, text, frac),
    });
    await store.writeText(r.id, LOCAL_TRANSCRIPT, res.md);
    const min = Math.max(1, Math.round((performance.now() - t0) / 60000));
    setJob(r.id);
    await refreshLibrary();
    const node = recNode(r.id);
    if (node) {
      node.querySelector('.rec-msg').textContent = `Расшифровано здесь за ~${min} мин: реплик ${res.segments}. Нажмите «Скачать расшифровку».`;
    }
  } catch (e) {
    setJob(r.id);
    const node = recNode(r.id);
    if (node) node.querySelector('.rec-msg').textContent = `Не расшифровалось: ${e.message}`;
  } finally {
    jobs.delete(key);
    const b = recNode(r.id)?.querySelector('[data-act=asr]');
    if (b) b.disabled = !!(session && session.id === r.id);
  }
}

async function downloadLocal(r, msg) {
  const text = await store.readText(r.id, LOCAL_TRANSCRIPT);
  if (text === null) {
    msg.textContent = 'Расшифровки здесь нет: нажмите «Расшифровать здесь».';
    return;
  }
  saveBlob(new Blob([text], { type: 'text/markdown;charset=utf-8' }), `${exportName(r.meta)}.md`);
}

async function downloadFromMac(r, what) {
  const info = ((r.meta.macResult || {})[what]) || {};
  const name = info.name || `${exportName(r.meta)}${what === 'bundle' ? '.zip' : '.mp4'}`;
  if (!settings.receiverUrl || !settings.token) {
    const node = recNode(r.id);
    if (node) node.querySelector('.rec-msg').textContent = 'Сначала укажите адрес приёмника и код доступа в настройках.';
    return;
  }
  const out = await openOutput(name);
  if (!out) return; // окно закрыли
  const rx = new Receiver(settings.receiverUrl, settings.token);
  setJob(r.id, `Скачиваю ${name}…`, 0);
  try {
    const blob = await rx.download(r.id, what, out.writable, (done, total) => {
      setJob(r.id, `Скачиваю ${name}: ${fmtBytes(done)}${total ? ` из ${fmtBytes(total)}` : ''}`, total ? done / total : null);
    });
    await out.finish(blob);
    setJob(r.id);
    const node = recNode(r.id);
    if (node) node.querySelector('.rec-msg').textContent = `Скачано: ${name}`;
  } catch (e) {
    setJob(r.id);
    const node = recNode(r.id);
    if (node) node.querySelector('.rec-msg').textContent = `Не скачалось: ${e.message}. Нажмите ещё раз.`;
  }
}

// Один файл для просмотра в любом плеере. Собирается здесь, Мак не нужен.
async function saveMp4(r) {
  const key = `mp4:${r.id}`;
  if (jobs.has(key)) return;
  const hasVideo = (r.meta.tracks || []).some((t) => t.kind === 'video');
  const name = `${exportName(r.meta)}${hasVideo ? '.mp4' : '.m4a'}`;
  const say = (text) => {
    const node = recNode(r.id);
    if (node) node.querySelector('.rec-msg').textContent = text;
  };
  const out = await openOutput(name, [hasVideo ? { description: 'Видео MP4', accept: { 'video/mp4': ['.mp4'] } }
    : { description: 'Звук M4A', accept: { 'audio/mp4': ['.m4a'] } }]);
  if (!out) return; // окно закрыли
  jobs.set(key, true);
  setJob(r.id, `Собираю ${name}…`, 0);
  try {
    const { buildMp4 } = await import('./mp4.js');
    const blob = await buildMp4({
      meta: r.meta,
      files: await store.files(r.id),
      writable: out.writable,
      onProgress: (done, total) => setJob(r.id, `Собираю ${name}: ${fmtTime(done * 1000)}${total ? ` из ${fmtTime(total * 1000)}` : ''}`, total ? done / total : null),
    });
    await out.finish(blob);
    setJob(r.id);
    say(`Сохранено: ${name}`);
  } catch (e) {
    setJob(r.id);
    say(`Не собралось: ${e.message}. Запись цела, её можно сохранить кнопкой «Исходные дорожки».`);
  } finally {
    jobs.delete(key);
  }
}

async function saveToFolder(r, msg) {
  const files = await store.files(r.id);
  const name = exportName(r.meta);
  if (window.showDirectoryPicker) {
    let dir;
    try {
      dir = await window.showDirectoryPicker({ id: 'recorder-export', mode: 'readwrite' });
    } catch {
      return; // окно закрыли
    }
    const sub = await dir.getDirectoryHandle(name, { create: true });
    let done = 0;
    for (const f of files) {
      msg.textContent = `Сохраняю ${f.name}…`;
      const w = await (await sub.getFileHandle(f.name, { create: true })).createWritable();
      await f.file.stream().pipeTo(w);
      done += 1;
    }
    msg.textContent = `Сохранено в папку «${name}»: ${done} файл(а).`;
  } else {
    for (const f of files) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f.file);
      a.download = `${name}_${f.name}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    }
    msg.textContent = 'Файлы отданы на скачивание.';
  }
}

async function sendToMac(r, node) {
  const msg = node.querySelector('.rec-msg');
  const bar = node.querySelector('progress');
  const btn = node.querySelector('[data-act=send]');
  if (busy.has(r.id)) {
    busy.get(r.id).abort();
    return;
  }
  if (!settings.receiverUrl || !settings.token) {
    msg.textContent = 'Сначала укажите адрес приёмника и код доступа в настройках.';
    $('#settings').showModal();
    return;
  }
  const rx = new Receiver(settings.receiverUrl, settings.token);
  const ctl = new AbortController();
  busy.set(r.id, ctl);
  btn.textContent = 'Остановить отправку';
  bar.hidden = false;
  msg.textContent = 'Соединяюсь с Маком…';
  try {
    await rx.ping();
    const files = await store.files(r.id);
    const t0 = performance.now();
    const res = await rx.send(
      r.id,
      files,
      (done, total) => {
        bar.value = total ? done / total : 1;
        const sec = (performance.now() - t0) / 1000;
        const speed = sec > 1 ? ` · ${fmtBytes(done / sec)}/с` : '';
        msg.textContent = `Отправлено ${fmtBytes(done)} из ${fmtBytes(total)}${speed}`;
      },
      ctl.signal,
    );
    r.meta.sentAt = r.meta.sentAt || new Date().toISOString();
    if (res && res.state === 'done') {
      const st = await rx.status(r.id).catch(() => null);
      r.meta.processed = true;
      r.meta.macResult = (st && st.downloads) || r.meta.macResult || {};
      await store.writeMeta(r.id, r.meta);
      await refreshLibrary();
      const n = recNode(r.id);
      if (n) n.querySelector('.rec-msg').textContent = 'Эта запись уже на Маке и обработана.';
      return;
    }
    await store.writeMeta(r.id, r.meta);
    msg.textContent = 'Отправлено. Мак обрабатывает запись…';
    shared.refresh();
    pollProcessing(rx, r);
  } catch (e) {
    msg.textContent =
      e.name === 'AbortError'
        ? 'Отправка остановлена. Нажмите «Отправить» ещё раз, она продолжится с того же места.'
        : `Не отправилось: ${e.message}. Нажмите «Отправить» ещё раз, отправка продолжится с того же места.`;
  } finally {
    busy.delete(r.id);
    btn.textContent = 'Отправить на Мак';
    bar.hidden = true;
  }
}

const polling = new Set();
function pollProcessing(rx, r) {
  if (polling.has(r.id)) return;
  polling.add(r.id);
  pollLoop(rx, r, 0);
}

async function pollLoop(rx, r, tries) {
  const st = await rx.status(r.id).catch(() => null);
  const node = document.querySelector(`.rec[data-id="${r.id}"] .rec-msg`);
  if (st && st.state === 'done') {
    polling.delete(r.id);
    const meta = (await store.readMeta(r.id)) || r.meta;
    meta.processed = true;
    meta.macResult = st.downloads || {};
    await store.writeMeta(r.id, meta);
    shared.refresh();
    return refreshLibrary();
  }
  if (st && st.state === 'error') {
    polling.delete(r.id);
    if (node) node.textContent = `Мак получил запись, но обработка не удалась: ${st.error || 'ошибка'}`;
    return;
  }
  if (node && st) node.textContent = st.state === 'processing' ? 'Мак обрабатывает запись…' : 'Запись в очереди на обработку…';
  if (tries < 360) setTimeout(() => pollLoop(rx, r, tries + 1), 10_000);
  else polling.delete(r.id);
}

// ---------- настройки: окно ----------

function openSettings() {
  const f = $('#settingsForm');
  f.speaker.value = settings.speaker;
  f.quality.value = settings.quality;
  f.asrModel.value = settings.asrModel;
  f.receiverUrl.value = settings.receiverUrl;
  f.token.value = settings.token;
  $('#receiverState').textContent = '';
  $('#settings').showModal();
}

$('#settings').addEventListener('close', () => {
  if ($('#settings').returnValue !== 'save') return;
  const f = $('#settingsForm');
  settings = {
    ...settings,
    speaker: f.speaker.value.trim(),
    quality: f.quality.value,
    asrModel: f.asrModel.value,
    receiverUrl: f.receiverUrl.value.trim(),
    token: f.token.value.trim(),
  };
  saveSettings(settings);
  board.changed();
  refreshShared();
  refreshLibrary();
});

$('#testReceiver').addEventListener('click', async () => {
  const f = $('#settingsForm');
  const out = $('#receiverState');
  out.textContent = 'Проверяю…';
  try {
    const info = await new Receiver(f.receiverUrl.value.trim(), f.token.value.trim()).ping();
    out.textContent = `Связь есть: ${info.name || 'Мак'}`;
  } catch (e) {
    out.textContent = `Нет связи: ${e.message}`;
  }
});

$('#notifyBtn').addEventListener('click', async () => {
  if (!('Notification' in window)) return;
  const p = await Notification.requestPermission();
  $('#notifyBtn').textContent = p === 'granted' ? 'Уведомления включены' : 'Уведомления запрещены в браузере';
});

// ---------- запуск ----------

$('#startBtn').addEventListener('click', start);
$('#stopBtn').addEventListener('click', stop);
$('#pauseBtn').addEventListener('click', togglePause);
$('#recWarn').addEventListener('click', () => showTab('rec'));
$('#settingsBtn').addEventListener('click', openSettings);
$('#refreshBtn').addEventListener('click', refreshLibrary);
$('#micAccess').addEventListener('click', async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
  } catch {
    /* отказали */
  }
  listMics();
});
const SURFACE_HINT = SAFARI ? {
  monitor: 'Safari сам спросит, какой экран записать. Голоса собеседников он не отдаёт, запишется только ваш микрофон. Для созвонов откройте рекордер в Chrome.',
  window: 'Safari сам спросит, какое окно записать. Голоса собеседников он не отдаёт, запишется только ваш микрофон. Для созвонов откройте рекордер в Chrome.',
} : {
  monitor:
    'После «Начать запись» браузер откроет окно выбора. Если мониторов несколько, каждый показан там отдельно: выберите нужный и включите «Поделиться системным звуком», чтобы записать голоса собеседников.',
  window:
    'Браузер покажет список открытых окон: выберите Teams или нужную программу. Внимание: при записи отдельного окна браузер не отдаёт системный звук, голоса собеседников не запишутся. Для созвонов выбирайте «Весь экран».',
  browser:
    'Браузер покажет список вкладок. Звук вкладки записывается (включите «Поделиться звуком вкладки»). Подходит для созвона в браузерной версии Teams.',
};
function updateSourceUi() {
  const mode = document.querySelector('input[name=mode]:checked').value;
  const surface = document.querySelector('input[name=surface]:checked').value;
  $('#surfaceField').hidden = mode !== 'screen';
  $('#surfaceHint').textContent = SURFACE_HINT[surface];
  settings.surface = surface;
  saveSettings(settings);
}
document.querySelectorAll('input[name=mode], input[name=surface]').forEach((r) => r.addEventListener('change', updateSourceUi));
if (SAFARI) {
  // отдельную вкладку и звук других программ Safari не отдаёт
  $('#screenLabel').textContent = 'Экран и микрофон';
  $('#tabSurface').remove();
}
const savedSurface = document.querySelector(`input[name=surface][value="${settings.surface || 'monitor'}"]`);
if (savedSurface) savedSurface.checked = true;
updateSourceUi();
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (!session) listMics();
});

// ---------- вкладки, «Задачи», «Вопросы», общие записи ----------

const TAB_KEY = 'recorder.tab';
const TABS = ['rec', 'todo', 'ask', 'lib'];
const paired = () => !!(settings.receiverUrl && settings.token);
const mac = () => (paired() ? new Receiver(settings.receiverUrl, settings.token) : null);

const board = new Board(mac);
const common = {
  board,
  connected: paired,
  // имя выбрали сами, или оно совпало с именем из ссылки
  me: () => {
    const names = (board.state.people || []).map((p) => p.name);
    return names.find((n) => n === settings.me) || (settings.me === '?' ? '' : names.find((n) => n === settings.speaker)) || '';
  },
  setMe: (name) => {
    settings.me = name || '?';
    saveSettings(settings);
  },
  openSettings,
};
const desks = {
  todo: new Todo({ ...common, root: $('#todo'), count: $('#todoCount') }),
  ask: new Questions({ ...common, root: $('#ask'), count: $('#askCount') }),
};
const shared = new Shared({ root: $('#shared'), dialog: $('#viewer'), rx: mac, save: saveBlob });

function currentTab() {
  return document.querySelector('.tabs [aria-selected=true]')?.dataset.tab;
}

function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== name; });
  localStorage.setItem(TAB_KEY, name);
  showRecWarn();
  if (name === 'lib') shared.refresh();
  if (desks[name]) {
    board.sync();
    desks[name].show();
  }
}

function refreshShared() {
  board.sync();
  shared.refresh();
}

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
{
  const saved = localStorage.getItem(TAB_KEY);
  showTab(TABS.includes(saved) ? saved : paired() ? 'todo' : 'rec');
}
board.changed();
shared.draw();
// свежее с Мака: пока страница на виду, раз в 20 секунд, и сразу, когда к ней вернулись
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  board.sync();
  if (currentTab() === 'lib' && (shared.busy || shared.problem)) shared.refresh();
}, 20_000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshShared();
});
window.addEventListener('online', refreshShared);

$('#lang').value = settings.language;
readPairing();
window.addEventListener('hashchange', readPairing);
checkSupport();
store.cleanTemp();
listMics();
refreshLibrary();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// для автотестов
window.__recorder = { store, board, shared, showTab, get session() { return session; }, refreshLibrary, settings: () => settings };
