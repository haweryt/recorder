// Пишет дорожки записи в приватную файловую систему браузера (OPFS).
// Каждый кусок дописывается и сразу сбрасывается на диск (flush), поэтому при
// вылете браузера всё записанное до этого момента остаётся в файле.
// Все операции идут строго по очереди: async-обработчики иначе перемешались бы.

const ROOT = 'recordings';
const handles = new Map(); // "rec/name" -> FileSystemSyncAccessHandle
let queue = Promise.resolve();

async function recDir(rec, create = true) {
  const root = await navigator.storage.getDirectory();
  const all = await root.getDirectoryHandle(ROOT, { create: true });
  return all.getDirectoryHandle(rec, { create });
}

function key(rec, name) {
  return `${rec}/${name}`;
}

async function open(rec, name) {
  const k = key(rec, name);
  if (!handles.has(k)) {
    const dir = await recDir(rec);
    const fh = await dir.getFileHandle(name, { create: true });
    handles.set(k, await fh.createSyncAccessHandle());
  }
  return handles.get(k).getSize();
}

function append(rec, name, buf) {
  const h = handles.get(key(rec, name));
  if (!h) throw new Error(`файл ${name} не открыт`);
  const at = h.getSize();
  const data = new Uint8Array(buf);
  let written = 0;
  while (written < data.length) {
    const n = h.write(data.subarray(written), { at: at + written });
    if (n <= 0) throw new Error('диск не принял данные');
    written += n;
  }
  h.flush();
  return at + written;
}

function close(rec, name) {
  const k = key(rec, name);
  const h = handles.get(k);
  if (h) {
    h.flush();
    h.close();
    handles.delete(k);
  }
}

async function writeText(rec, name, text) {
  // Сначала во временный файл, потом перенос: при вылете посреди записи
  // старый meta.json остаётся целым.
  const dir = await recDir(rec);
  const tmpName = `${name}.tmp`;
  const fh = await dir.getFileHandle(tmpName, { create: true });
  const h = await fh.createSyncAccessHandle();
  try {
    const data = new TextEncoder().encode(text);
    h.truncate(0);
    h.write(data, { at: 0 });
    h.flush();
  } finally {
    h.close();
  }
  let moved = false;
  if (typeof fh.move === 'function') {
    try {
      await fh.move(dir, name); // Safari требует папку вторым доводом, Chrome её тоже понимает
      moved = true;
    } catch {
      /* переписываем файл ниже */
    }
  }
  if (!moved) {
    const dst = await dir.getFileHandle(name, { create: true });
    const d = await dst.createSyncAccessHandle();
    try {
      const data = new TextEncoder().encode(text);
      d.truncate(0);
      d.write(data, { at: 0 });
      d.flush();
    } finally {
      d.close();
    }
    await dir.removeEntry(tmpName);
  }
}

async function handle(msg) {
  switch (msg.op) {
    case 'ping':
      return typeof FileSystemSyncAccessHandle !== 'undefined';
    case 'open':
      return open(msg.rec, msg.name);
    case 'append':
      return append(msg.rec, msg.name, msg.buf);
    case 'close':
      return close(msg.rec, msg.name);
    case 'writeText':
      return writeText(msg.rec, msg.name, msg.text);
    default:
      throw new Error(`неизвестная операция ${msg.op}`);
  }
}

self.onmessage = (e) => {
  const msg = e.data;
  queue = queue
    .then(() => handle(msg))
    .then(
      (result) => self.postMessage({ id: msg.id, ok: true, result }),
      (err) => self.postMessage({ id: msg.id, ok: false, error: String((err && err.message) || err) }),
    );
};
