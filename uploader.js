// Отправка записи на Мак кусками с докачкой. Каждый кусок идёт со своей
// SHA-256, приёмник проверяет её и дописывает кусок, только если он встаёт
// ровно в конец файла. После обрыва отправка продолжается с того байта,
// который приёмник уже сохранил.

const CHUNK = 4 * 1024 * 1024;
const MAX_TRIES = 8;

function hex(buf) {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Receiver {
  constructor(url, token) {
    this.base = String(url || '').replace(/\/+$/, '');
    this.token = token || '';
  }

  async api(path, init = {}) {
    const headers = { Authorization: `Bearer ${this.token}`, ...(init.headers || {}) };
    const r = await fetch(`${this.base}${path}`, { ...init, headers, cache: 'no-store' });
    let body = null;
    try {
      body = await r.json();
    } catch {
      /* не JSON */
    }
    return { status: r.status, ok: r.ok, body };
  }

  async ping() {
    const r = await this.api('/api/ping');
    if (!r.ok) throw new Error(r.status === 401 ? 'неверный код доступа' : `приёмник ответил ${r.status}`);
    return r.body;
  }

  // Запрос с ясной причиной отказа: Мак недоступен, неверный код или приёмник ещё старый.
  async ask(path, init = {}) {
    const fail = (kind, text) => Object.assign(new Error(text), { kind });
    let r;
    try {
      r = await this.api(path, { signal: AbortSignal.timeout(20_000), ...init });
    } catch {
      throw fail('off', 'Мак не отвечает');
    }
    if (r.status === 401) throw fail('code', 'неверный код доступа');
    if (r.status === 404) throw fail('old', (r.body && r.body.error) || 'приёмник на Маке старый');
    if (r.status >= 502 || !r.body) throw fail('off', 'Мак не отвечает');
    if (!r.ok) throw new Error(r.body.error || `приёмник ответил ${r.status}`);
    return r.body;
  }

  post(path, body) {
    return this.ask(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  // «Отправить»: send = {by, ops} отправляет действия, без него только список (rev: что уже есть здесь).
  board(send, rev = -1) {
    return send ? this.post('/api/board', send) : this.ask(`/api/board?rev=${rev}`);
  }

  questions(rev) {
    return this.ask(`/api/questions?rev=${encodeURIComponent(rev)}`);
  }

  async recordings() {
    return (await this.ask('/api/recordings')).recordings;
  }

  // Адрес видео для плеера: временная ссылка без кода доступа.
  async videoUrl(rec) {
    return this.base + (await this.post(`/api/ticket/${rec}/video`, {})).path;
  }

  async text(rec) {
    let r;
    try {
      r = await fetch(`${this.base}/api/result/${rec}/text`, { headers: { Authorization: `Bearer ${this.token}` }, cache: 'no-store' });
    } catch {
      throw new Error('Мак не отвечает');
    }
    if (!r.ok) throw new Error(r.status === 401 ? 'неверный код доступа' : `приёмник ответил ${r.status}`);
    return r.text();
  }

  async status(rec) {
    const r = await this.api(`/api/status/${rec}`);
    return r.ok ? r.body : null;
  }

  async sendFile(rec, name, file, onBytes, signal) {
    const path = `/api/upload/${rec}/${encodeURIComponent(name)}`;
    // meta.json здесь меняется после отправки (sentAt, processed): докачка дописала бы хвост новой
    // версии к старой, поэтому он всегда уходит целиком одним куском и заменяет прежний
    const whole = name === 'meta.json';
    let tries = 0;
    let off = null;
    while (true) {
      if (signal && signal.aborted) throw new DOMException('отменено', 'AbortError');
      try {
        if (off === null && whole) {
          off = 0;
        } else if (off === null) {
          const r = await this.api(path);
          if (!r.ok) throw new Error(`приёмник ответил ${r.status}`);
          off = r.body.size;
          if (off > file.size) throw new Error(`на Маке файл ${name} больше, чем здесь`);
          onBytes(off);
        }
        if (off >= file.size && !(whole && off === 0)) return;
        const buf = await file.slice(off, whole ? file.size : off + CHUNK).arrayBuffer();
        const sha = hex(await crypto.subtle.digest('SHA-256', buf));
        const r = await this.api(`${path}?offset=${off}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha },
          body: buf,
          signal,
        });
        if (r.status === 409 && r.body && typeof r.body.size === 'number') {
          off = r.body.size;
          continue;
        }
        if (r.status === 401) throw Object.assign(new Error('неверный код доступа'), { fatal: true });
        if (r.status === 400 || r.status === 409) {
          throw Object.assign(new Error((r.body && r.body.error) || `приёмник ответил ${r.status}`), { fatal: true });
        }
        if (!r.ok) throw new Error(`приёмник ответил ${r.status}${r.body && r.body.error ? `: ${r.body.error}` : ''}`);
        off = r.body.size;
        onBytes(off);
        tries = 0;
        if (whole) return;
      } catch (e) {
        if (e.name === 'AbortError' || e.fatal) throw e;
        tries += 1;
        if (tries >= MAX_TRIES) throw e;
        off = null; // переспросить, сколько дошло
        await sleep(Math.min(30_000, 1000 * 2 ** tries));
      }
    }
  }

  // Скачать готовый результат с Мака (what: 'bundle' или 'video') в writable (FileSystemWritableFileStream)
  // или, если его нет, в Blob. onProgress(done, total).
  async download(rec, what, writable, onProgress, signal) {
    try {
      return await this.downloadTo(rec, what, writable, onProgress, signal);
    } catch (e) {
      // окно «Сохранить как» уже создало файл: без abort он остался бы пустым
      if (writable) await writable.abort().catch(() => {});
      throw e;
    }
  }

  async downloadTo(rec, what, writable, onProgress, signal) {
    const r = await fetch(`${this.base}/api/result/${rec}/${what}`, {
      headers: { Authorization: `Bearer ${this.token}` },
      cache: 'no-store',
      signal,
    });
    if (!r.ok) {
      let msg = `приёмник ответил ${r.status}`;
      try {
        msg = (await r.json()).error || msg;
      } catch {
        /* не JSON */
      }
      throw new Error(msg);
    }
    const total = Number(r.headers.get('Content-Length')) || 0;
    let done = 0;
    const count = new TransformStream({
      transform(chunk, ctl) {
        done += chunk.byteLength;
        onProgress(done, total);
        ctl.enqueue(chunk);
      },
    });
    const body = r.body.pipeThrough(count);
    if (writable) {
      await body.pipeTo(writable, { signal });
      if (total && done !== total) throw new Error(`скачалось ${done} из ${total} байт`);
      return null;
    }
    const blob = await new Response(body).blob();
    if (total && blob.size !== total) throw new Error(`скачалось ${blob.size} из ${total} байт`);
    return blob;
  }

  // files: [{name, file}] из Store.files(). onProgress(done, total).
  async send(rec, files, onProgress, signal) {
    const total = files.reduce((s, f) => s + f.file.size, 0);
    // уже принята целиком (повторное нажатие): заново не шлём
    const st = await this.status(rec);
    if (st && ['queued', 'processing', 'done'].includes(st.state)) {
      onProgress(total, total);
      return { ok: true, state: st.state };
    }
    const done = new Map();
    const report = () => onProgress([...done.values()].reduce((s, x) => s + x, 0), total);
    for (const f of files) {
      await this.sendFile(rec, f.name, f.file, (n) => {
        done.set(f.name, n);
        report();
      }, signal);
    }
    const r = await this.api(`/api/complete/${rec}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: files.map((f) => ({ name: f.name, size: f.file.size })) }),
      signal,
    });
    if (!r.ok) throw new Error((r.body && r.body.error) || `приёмник ответил ${r.status}`);
    return r.body;
  }
}
