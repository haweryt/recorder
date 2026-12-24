// Одна запись: экран (видео), системный звук и микрофон, каждый своей дорожкой
// и своим файлом. Микрофон при потере (смена гарнитуры, Bluetooth ушёл в режим
// звонка) переподключается сам и пишется дальше новым куском mic-N.webm.
// Сдвиг начала каждой дорожки (offsetMs) хранится в meta.json, по нему Мак
// склеивает дорожки обратно в одну шкалу времени.

// Safari узнаём по подписи: у остальных в ней тоже стоит слово Safari, но рядом своё имя.
export const SAFARI = /^((?!chrome|chromium|crios|fxios|edg|android).)*safari/i.test(globalThis.navigator?.userAgent || '');

export const QUALITY = {
  low: { fps: 10, video: 1_000_000 },
  normal: { fps: 15, video: 2_500_000 },
  high: { fps: 30, video: 5_000_000 },
};
const AUDIO_BPS = 96_000;
const SLICE_MS = 1000;
const MIC_RETRY_MS = 3000;

const MIME = {
  // Safari умеет H264 только в mp4: такой файл читают все плееры, и Мак его не пережимает
  video: ['video/webm;codecs=h264', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
  audio: ['audio/webm;codecs=opus', 'audio/webm'],
};

export function pickMime(kind) {
  return MIME[kind].find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

export function isoLocal(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
  );
}

export function makeId(d = new Date()) {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(3)), (b) => b.toString(36).padStart(2, '0'))
    .join('')
    .slice(0, 6);
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${rand}`
  );
}

async function getMic(deviceId) {
  const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: deviceId } } });
    } catch (e) {
      if (e && e.name === 'NotAllowedError') throw e;
      // выбранного устройства больше нет: берём микрофон по умолчанию
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: base });
}

export class Session extends EventTarget {
  constructor(store, opts) {
    super();
    this.store = store;
    this.opts = opts; // {mode, micId, language, title, speaker, quality}
    this.tracks = [];
    this.state = 'idle';
    this.paused = false;
    this.pausedTotal = 0;
    this.pauseStart = 0;
    this.micSeg = 0;
    this.display = null;
    this.mic = null;
    this.metaChain = Promise.resolve();
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  alert(key, level, text) {
    this.emit('alert', { key, level, text });
  }

  mediaMs() {
    if (!this.t0) return 0;
    const now = performance.now();
    return now - this.t0 - this.pausedTotal - (this.paused ? now - this.pauseStart : 0);
  }

  // Вызывать прямо из обработчика клика: выбор экрана требует жеста пользователя.
  async acquire() {
    const q = QUALITY[this.opts.quality] || QUALITY.normal;
    if (this.opts.mode === 'screen') {
      this.display = await navigator.mediaDevices.getDisplayMedia({
        // displaySurface только подсказка: браузер откроет свой выбор сразу на этой вкладке
        // (экраны, окна или вкладки), окончательно выбирает человек.
        video: {
          displaySurface: this.opts.surface || 'monitor',
          frameRate: { ideal: q.fps, max: q.fps },
          width: { max: 2560 },
          height: { max: 1600 },
        },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        systemAudio: 'include',
        selfBrowserSurface: 'exclude',
        preferCurrentTab: false,
        surfaceSwitching: 'include',
        monitorTypeSurfaces: 'include',
      });
    }
    try {
      this.mic = await getMic(this.opts.micId);
    } catch (e) {
      if (this.opts.mode !== 'screen') {
        this.release();
        throw e;
      }
      this.mic = null;
    }
  }

  async start() {
    const now = new Date();
    this.id = makeId(now);
    const q = QUALITY[this.opts.quality] || QUALITY.normal;
    this.meta = {
      app: 'recorder',
      version: 2, // 2: offsetMs видео по моменту вызова start(), а не по событию onstart
      id: this.id,
      title: this.opts.title || '',
      language: this.opts.language || 'auto',
      speaker: this.opts.speaker || 'Я',
      mode: this.opts.mode,
      startedAt: isoLocal(now),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
      userAgent: navigator.userAgent,
      state: 'recording',
      tracks: [],
      pauses: [],
      events: [],
    };
    const video = this.display && this.display.getVideoTracks()[0];
    if (video) {
      const s = video.getSettings();
      this.meta.video = { surface: s.displaySurface || '', width: s.width, height: s.height, frameRate: s.frameRate };
      this.meta.sourceLabel = video.label || '';
    }
    // Запись держит именованную блокировку: по ней восстановление после вылета
    // отличает оборванную запись от идущей в другой вкладке.
    if (navigator.locks) {
      this.lockReleased = new Promise((release) => {
        this.releaseLock = release;
      });
      navigator.locks.request(`rec-${this.id}`, () => this.lockReleased);
    }
    this.t0 = performance.now();
    await this.saveMeta();
    this.state = 'recording';

    if (video) {
      const file = pickMime('video').includes('mp4') ? 'video.mp4' : 'video.webm';
      await this.addTrack('video', file, new MediaStream([video]), { videoBitsPerSecond: q.video });
      video.addEventListener('ended', () => {
        this.event('screen-ended');
        this.emit('screen-ended');
      });
    }
    const sys = this.display && this.display.getAudioTracks()[0];
    if (sys) {
      await this.addTrack('system', 'system.webm', new MediaStream([sys]), { audioBitsPerSecond: AUDIO_BPS });
      sys.addEventListener('ended', () => {
        this.event('system-audio-ended');
        this.alert('sys-ended', 'error', 'Захват системного звука прекратился. Голоса собеседников дальше не пишутся.');
      });
      this.emit('stream', { kind: 'system', stream: new MediaStream([sys]) });
    } else if (this.opts.mode === 'screen') {
      this.alert(
        'no-sys',
        'warn',
        SAFARI
          ? 'Голосов собеседников в записи не будет: Safari их не отдаёт. Для созвона остановите запись и откройте рекордер в Chrome.'
          : 'Системный звук не захвачен: голосов собеседников в записи не будет. Чтобы их записать, остановите запись и при выборе экрана поставьте галочку «Поделиться системным звуком».',
      );
    }
    if (this.mic) {
      await this.startMic(this.mic);
    } else {
      this.alert('no-mic', 'warn', 'Микрофон недоступен: ваш голос в записи не будет. Проверьте разрешение на микрофон.');
    }
    this.onDeviceChange = () => this.checkMic();
    navigator.mediaDevices.addEventListener('devicechange', this.onDeviceChange);
    this.emit('started');
  }

  async addTrack(kind, file, stream, opts) {
    const mime = pickMime(kind === 'video' ? 'video' : 'audio');
    await this.store.open(this.id, file);
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, ...opts } : opts);
    const audio = stream.getAudioTracks()[0];
    const t = {
      kind,
      file,
      rec,
      stream,
      chain: Promise.resolve(),
      bytes: 0,
      offsetMs: 0,
      mime: rec.mimeType || mime,
      label: (audio && audio.label) || (kind === 'video' ? this.meta.sourceLabel || '' : ''),
      closing: null,
    };
    rec.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      t.chain = t.chain
        .then(() => this.store.append(this.id, file, e.data))
        .then((size) => {
          t.bytes = size;
        })
        .catch((err) => this.diskError(err));
    };
    rec.onerror = (e) => {
      this.alert(`rec-${file}`, 'error', `Ошибка записи дорожки ${file}: ${(e.error && e.error.message) || 'неизвестная'}`);
    };
    const started = new Promise((resolve) => {
      rec.onstart = () => {
        t.offsetMs = Math.max(0, Math.round(this.mediaMs()));
        resolve();
      };
    });
    const called = this.mediaMs();
    rec.start(SLICE_MS);
    await started;
    // Картинка пишется с момента вызова, а onstart у видео приходит на 0,2–0,5 с позже,
    // когда поднимется кодировщик. По нему звук опережал бы картинку.
    if (kind === 'video') t.offsetMs = Math.round(called);
    if (this.paused && rec.state === 'recording') rec.pause();
    this.tracks.push(t);
    this.meta.tracks.push({ kind, file, mime: t.mime, offsetMs: t.offsetMs, label: t.label });
    await this.saveMeta();
    return t;
  }

  async startMic(stream) {
    this.micSeg += 1;
    const file = `mic-${this.micSeg}.webm`;
    const t = await this.addTrack('mic', file, stream, { audioBitsPerSecond: AUDIO_BPS });
    const track = stream.getAudioTracks()[0];
    this.micTrack = track;
    this.emit('stream', { kind: 'mic', stream });
    track.addEventListener('ended', () => this.micLost(t));
    if (this.micSeg > 1) {
      this.alert('mic-lost', 'info', `Микрофон переподключён: ${track.label || 'по умолчанию'}. Запись продолжается.`);
    }
  }

  checkMic() {
    if (this.state !== 'recording' || !this.micTrack) return;
    if (this.micTrack.readyState === 'ended') this.micLost(this.tracks.find((t) => t.stream.getAudioTracks()[0] === this.micTrack));
  }

  micLost(t) {
    if (this.state !== 'recording' || this.reconnecting) return;
    this.event('mic-lost', { file: t && t.file });
    this.alert('mic-lost', 'error', 'Микрофон пропал (сменилось устройство?). Пробую подключить заново…');
    if (t) this.closeTrack(t);
    this.reconnecting = true;
    const retry = async () => {
      if (this.state !== 'recording') {
        this.reconnecting = false;
        return;
      }
      try {
        const s = await getMic(null);
        if (this.state !== 'recording') {
          // запись остановили, пока ждали микрофон: не включать его снова
          s.getTracks().forEach((x) => x.stop());
          this.reconnecting = false;
          return;
        }
        this.mic = s;
        this.reconnecting = false;
        await this.startMic(s);
        this.event('mic-reconnected', { file: `mic-${this.micSeg}.webm` });
      } catch {
        this.retryTimer = setTimeout(retry, MIC_RETRY_MS);
      }
    };
    this.retryTimer = setTimeout(retry, 1000);
  }

  event(type, extra = {}) {
    this.meta.events.push({ type, atMs: Math.round(this.mediaMs()), ...extra });
    this.saveMeta().catch(() => {});
  }

  diskError(err) {
    this.alert('disk', 'error', `Не удаётся сохранить запись на диск: ${err.message}. Освободите место.`);
  }

  saveMeta() {
    this.meta.tracks.forEach((m) => {
      const t = this.tracks.find((x) => x.file === m.file);
      if (t) m.bytes = t.bytes;
    });
    const snapshot = JSON.parse(JSON.stringify(this.meta));
    this.metaChain = this.metaChain.then(() => this.store.writeMeta(this.id, snapshot)).catch((e) => this.diskError(e));
    return this.metaChain;
  }

  pause() {
    if (this.state !== 'recording' || this.paused) return;
    this.tracks.forEach((t) => t.rec.state === 'recording' && t.rec.pause());
    this.paused = true;
    this.pauseStart = performance.now();
    this.meta.pauses.push({ atMs: Math.round(this.mediaMs()) });
    this.saveMeta();
  }

  resume() {
    if (this.state !== 'recording' || !this.paused) return;
    this.pausedTotal += performance.now() - this.pauseStart;
    this.paused = false;
    this.tracks.forEach((t) => t.rec.state === 'paused' && t.rec.resume());
    const last = this.meta.pauses[this.meta.pauses.length - 1];
    if (last) last.wallMs = Math.round(performance.now() - this.pauseStart);
    this.saveMeta();
  }

  closeTrack(t) {
    if (t.closing) return t.closing;
    t.closing = new Promise((resolve) => {
      if (t.rec.state === 'inactive') resolve();
      else {
        t.rec.addEventListener('stop', () => resolve(), { once: true });
        t.rec.stop();
      }
    })
      .then(() => t.chain)
      .then(() => this.store.close(this.id, t.file))
      .catch((e) => this.diskError(e));
    return t.closing;
  }

  async stop() {
    if (this.state !== 'recording') return;
    if (this.paused) this.resume();
    this.state = 'stopping';
    clearTimeout(this.retryTimer);
    if (this.onDeviceChange) navigator.mediaDevices.removeEventListener('devicechange', this.onDeviceChange);
    const duration = Math.round(this.mediaMs());
    await Promise.all(this.tracks.map((t) => this.closeTrack(t)));
    this.release();
    this.meta.state = 'complete';
    this.meta.durationMs = duration;
    this.meta.endedAt = isoLocal(new Date());
    await this.saveMeta();
    if (this.releaseLock) this.releaseLock();
    this.state = 'done';
    this.emit('stopped', { id: this.id });
  }

  release() {
    for (const s of [this.display, this.mic]) if (s) s.getTracks().forEach((t) => t.stop());
    this.tracks.forEach((t) => t.stream.getTracks().forEach((x) => x.stop()));
  }
}
