// Дела: копия списка с Мака и очередь своих действий. Мак может спать: всё написанное сразу
// видно здесь, ждёт в очереди и уходит, когда он проснётся. У каждого действия свой номер,
// поэтому повторная отправка ничего не удваивает.
import { isoLocal } from './session.js';

export const COLS = [['todo', 'Сделать'], ['doing', 'В работе'], ['wait', 'Ждём'], ['done', 'Готово']];
const CACHE = 'recorder.kanban';
const QUEUE = 'recorder.ops';
const SEEN = 'recorder.seen';
const BATCH = 100;

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Список с Мака плюс ещё не отправленные действия. Уже учтённое Маком второй раз не добавляется.
export function applyOps(items, ops) {
  let out = items.map((x) => ({ ...x, msgs: [...x.msgs] }));
  for (const op of ops) {
    if (op.op === 'add') {
      if (!out.some((x) => x.id === op.id)) {
        out.unshift({ id: op.id, text: op.text, who: op.who, by: op.by, at: op.at, upd: op.at, updBy: op.by, col: COLS[0][0], msgs: [], waiting: true });
      }
      continue;
    }
    const it = out.find((x) => x.id === op.item);
    if (!it) continue;
    if (op.op === 'msg') {
      if (it.msgs.some((m) => m.id === op.id)) continue;
      it.msgs.push({ id: op.id, by: op.by, at: op.at, text: op.text, waiting: true });
    } else if (op.op === 'who') it.who = op.who;
    else if (op.op === 'edit') it.text = op.text;
    else if (op.op === 'del') {
      out = out.filter((x) => x !== it);
      continue;
    } else if (op.op === 'move') { // порядок на доске это порядок в списке; соседа уже нет: наверх
      out = out.filter((x) => x !== it);
      const to = out.findIndex((x) => x.id === op.before);
      out.splice(to >= 0 ? to : op.before ? 0 : out.length, 0, it);
      if (it.col === op.col) continue;
      it.col = op.col;
    }
    it.upd = op.at;
    it.updBy = op.by;
  }
  return out;
}

// Что в деле уже видели: время точное до секунды, поэтому ещё и число ответов.
const mark = (item) => `${item.upd}|${item.msgs.length}`;

export class Board extends EventTarget {
  // rx: () => Receiver или null, если приёмник не подключён
  constructor(rx, storage = localStorage) {
    super();
    this.rx = rx;
    this.storage = storage;
    this.problem = ''; // '' | 'off' | 'code' | 'old' | текст ошибки
    this.running = null;
    this.again = false;
  }

  read(key, empty) {
    try {
      return JSON.parse(this.storage.getItem(key)) || empty;
    } catch {
      return empty;
    }
  }

  write(key, value) {
    this.storage.setItem(key, JSON.stringify(value));
  }

  get state() {
    return this.read(CACHE, { rev: -1, items: [], people: [], doneTotal: 0 });
  }

  get queue() {
    return this.read(QUEUE, []);
  }

  items() {
    return applyOps(this.state.items, this.queue);
  }

  changed() {
    this.dispatchEvent(new Event('change'));
  }

  // Бросает, если браузер не дал сохранить: текст тогда остаётся в поле ввода.
  push(by, op) {
    const full = { id: newId(), at: isoLocal(new Date()), by, ...op };
    this.write(QUEUE, [...this.queue, full]);
    this.changed();
    this.sync();
    return full;
  }

  fresh(item, me) {
    return item.updBy !== me && this.read(SEEN, {})[item.id] !== mark(item);
  }

  markSeen(item) {
    const seen = this.read(SEEN, {});
    if (seen[item.id] === mark(item)) return;
    const alive = new Set(this.state.items.map((x) => x.id));
    const next = Object.fromEntries(Object.entries(seen).filter(([id]) => alive.has(id)));
    next[item.id] = mark(item);
    try {
      this.write(SEEN, next);
    } catch {
      /* не страшно: точка «новое» останется */
    }
  }

  // Отправить очередь и забрать свежий список. Одновременно идёт не больше одного обмена.
  sync() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.exchange().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        this.sync();
      }
    });
    return this.running;
  }

  async exchange() {
    const rx = this.rx();
    if (!rx) return;
    const before = `${this.problem}|${this.state.rev}|${this.queue.length}`;
    try {
      let sent = false;
      for (let q = this.queue; q.length; q = this.queue) {
        const by = q[0].by;
        const stop = q.findIndex((x) => x.by !== by);
        const part = q.slice(0, Math.min(stop < 0 ? q.length : stop, BATCH));
        const had = this.state.rev;
        const b = await rx.board({ by, ops: part.map(({ by: _, ...op }) => op) });
        this.keep(b, had);
        const gone = new Set(part.map((x) => x.id));
        this.write(QUEUE, this.queue.filter((x) => !gone.has(x.id)));
        for (const r of b.rejected || []) {
          this.dispatchEvent(new CustomEvent('rejected', { detail: { error: r.error, op: part.find((x) => x.id === r.id) } }));
        }
        sent = true;
      }
      if (!sent) {
        const had = this.state.rev;
        const b = await rx.board(null, had);
        if (!b.same) this.keep(b, had);
      }
      this.problem = '';
    } catch (e) {
      this.problem = e.kind || e.message || 'off';
    }
    if (before !== `${this.problem}|${this.state.rev}|${this.queue.length}`) this.changed();
  }

  // had: что лежало здесь, когда запрос уходил. Пока он шёл, другая вкладка могла получить новее.
  keep({ rev, items, people, doneTotal }, had) {
    const now = this.state.rev;
    if (now !== had && now > rev) return;
    this.write(CACHE, { rev, items, people, doneTotal });
  }
}
