// Хранилище записей в OPFS: запись через воркер (быстро и надёжно),
// чтение, список и удаление прямо отсюда.

const ROOT = 'recordings';
const TEMP = 'downloads-tmp';
const ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4,12}$/;
// файлы записи (их и только их принимает Мак); transcript.md из браузера сюда не входит
const FILE_RE = /^(?:video\.(?:webm|mp4)|system\.webm|mic-\d{1,3}\.webm|meta\.json)$/;
export const LOCAL_TRANSCRIPT = 'transcript.md';

export class Store {
  constructor() {
    this.worker = new Worker(new URL('./opfs-worker.js', import.meta.url));
    this.seq = 0;
    this.pending = new Map();
    this.worker.onmessage = (e) => {
      const { id, ok, result, error } = e.data;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(new Error(error));
    };
  }

  call(op, args = {}, transfer = []) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, op, ...args }, transfer);
    });
  }

  supported() {
    return this.call('ping');
  }

  open(rec, name) {
    return this.call('open', { rec, name });
  }

  async append(rec, name, blob) {
    const buf = await blob.arrayBuffer();
    return this.call('append', { rec, name, buf }, [buf]);
  }

  close(rec, name) {
    return this.call('close', { rec, name });
  }

  writeText(rec, name, text) {
    return this.call('writeText', { rec, name, text });
  }

  // Текстовый файл записи или null, если его нет.
  async readText(rec, name) {
    try {
      const d = await (await this.dir()).getDirectoryHandle(rec);
      return await (await (await d.getFileHandle(name)).getFile()).text();
    } catch {
      return null;
    }
  }

  async has(rec, name) {
    try {
      const d = await (await this.dir()).getDirectoryHandle(rec);
      await d.getFileHandle(name);
      return true;
    } catch {
      return false;
    }
  }

  writeMeta(rec, meta) {
    return this.call('writeText', { rec, name: 'meta.json', text: JSON.stringify(meta, null, 2) });
  }

  async dir() {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(ROOT, { create: true });
  }

  async readMeta(rec) {
    try {
      const d = await (await this.dir()).getDirectoryHandle(rec);
      const f = await (await d.getFileHandle('meta.json')).getFile();
      return JSON.parse(await f.text());
    } catch {
      return null;
    }
  }

  // Раньше Safari не давал переименовать временный файл, и описание записи оставалось в нём.
  async rescueMeta(rec) {
    try {
      const meta = JSON.parse(await this.readText(rec, 'meta.json.tmp'));
      if (!meta || !Array.isArray(meta.tracks)) return null;
      await this.writeMeta(rec, meta);
      return meta;
    } catch {
      return null;
    }
  }

  // Файлы записи: дорожки по порядку, meta.json последним (он отправляется
  // последним, когда остальное уже на месте).
  async files(rec) {
    const d = await (await this.dir()).getDirectoryHandle(rec);
    const out = [];
    for await (const [name, h] of d.entries()) {
      if (h.kind !== 'file' || !FILE_RE.test(name)) continue;
      out.push({ name, file: await h.getFile() });
    }
    const rank = (n) => (n === 'meta.json' ? 2 : n.startsWith('video.') ? 0 : 1);
    out.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
    return out;
  }

  async list() {
    const all = await this.dir();
    const out = [];
    for await (const [name, h] of all.entries()) {
      if (h.kind !== 'directory' || !ID_RE.test(name)) continue;
      const meta = (await this.readMeta(name)) || (await this.rescueMeta(name)) || { id: name, state: 'unknown', tracks: [] };
      const files = await this.files(name);
      const transcript = await this.has(name, LOCAL_TRANSCRIPT);
      out.push({ id: name, meta, files, transcript, size: files.reduce((s, f) => s + f.file.size, 0) });
    }
    out.sort((a, b) => b.id.localeCompare(a.id));
    return out;
  }

  // Временный файл на диске браузера для сборки перед скачиванием: {writable, file()}.
  async temp() {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(TEMP, { create: true });
    const h = await dir.getFileHandle(`${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, { create: true });
    return { writable: await h.createWritable(), file: () => h.getFile() };
  }

  // Прошлые временные файлы: скачались давно, а этот список только занимает место.
  async cleanTemp() {
    try {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(TEMP);
      const old = [];
      for await (const name of dir.keys()) if (Date.now() - Number(name.split('-')[0]) > 6 * 3600_000) old.push(name);
      for (const name of old) await dir.removeEntry(name).catch(() => {});
    } catch {
      /* папки ещё нет */
    }
  }

  async remove(rec) {
    await (await this.dir()).removeEntry(rec, { recursive: true });
  }
}

export { ID_RE };
