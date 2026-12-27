// Вкладка «Вопросы»: все вопросы по людям и статус каждого. Список приходит готовым, здесь его только смотрят,
// ищут и пишут к вопросу ответ или комментарий. Статус меняется сам, когда меняется на той стороне.
import { Desk } from './desk.js';
import { avatar, h, icon } from './dom.js';

export const STATUS = { new: 'Не спросили', wait: 'Ждём ответа', part: 'Ответили частично', done: 'Ответили' };
const ORDER = ['part', 'wait', 'new', 'done']; // внутри человека: сверху то, что ближе к ответу
const EVENTS = {
  new: 'Записали вопрос', call: 'Спросили на созвоне', mail: 'Спросили письмом или в файле', ready: 'Вопрос готов к отправке',
  part: 'Ответили частично', done: 'Ответили', again: 'Снова открыт',
};
const ASKS = ['call', 'mail'];
const nobody = (who) => /^не решено/i.test(who); // адресата ещё нет: в кружке вопрос, а не буквы

const up = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export function day(at, now = new Date()) {
  const [y, m, d] = at.split('-');
  return `${d}.${m}${+y === now.getFullYear() ? '' : `.${y}`}`;
}
const times = (n) => (n % 10 > 1 && n % 10 < 5 && !(n % 100 > 11 && n % 100 < 15) ? 'раза' : 'раз');
const asked = (x) => x.log.filter((e) => ASKS.includes(e.kind));
const again = (x) => x.status === 'new' && x.met && asked(x).length > 0; // спросили, но до ответа не дошло или шаг наш

// Подпись под вопросом в списке: что с ним сейчас.
export function hint(x, now) {
  if (x.status === 'done') return x.known;
  const once = again(x) && asked(x).pop().at;
  const ready = x.status === 'new' && x.log.filter((e) => e.kind === 'ready' && (!once || e.at > once)).pop();
  if (once && !ready) return x.turn || `спросить снова, спрашивали ${day(once, now)}`;
  if (ready) return `готов с ${day(ready.at, now)}`;
  if (x.turn) return x.turn;
  const last = asked(x).pop();
  if (x.status === 'part') return last && x.met ? `последний раз спросили ${day(last.at, now)}` : 'остаток ещё не спросили';
  return last ? `спросили ${day(last.at, now)}${x.met ? '' : ', но не самого адресата'}` : '';
}

// Строка под названием открытого вопроса.
export function state(x, now) {
  const n = asked(x);
  return [
    n.length ? `Спрашивали ${n.length} ${times(n.length)}, последний ${day(n[n.length - 1].at, now)}` : x.status !== 'done' && 'Ещё не спрашивали',
    n.length > 0 && !x.met && x.status !== 'done' && 'Самого адресата ещё не спрашивали',
    up(x.turn),
    x.next && `Дальше: ${x.next}`,
  ].filter(Boolean).map((s) => s.replace(/[.\s]+$/, '')).join('. ');
}

const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ё/g, 'е');
export function find(items, text) {
  const words = norm(text).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter((x) => {
    const all = norm([x.title, x.who, x.role, x.known, x.left, x.ask, ...x.msgs.map((m) => m.text)].join(' '));
    return words.every((w) => all.includes(w));
  });
}

// [[кто, вопросы], …]: у кого больше, тот выше, без адресата внизу.
export function byPerson(items) {
  const g = new Map();
  for (const x of items) g.set(x.who, [...(g.get(x.who) || []), x]);
  return [...g].sort((a, b) => nobody(a[0]) - nobody(b[0]) || b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([who, xs]) => [who, xs.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))]);
}

// Статус это форма, а не только цвет: пунктир, половина, три четверти, галочка.
function mark(status) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const add = (tag, attrs) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    svg.append(e);
  };
  for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', class: 'st', 'data-st': status, role: 'img', 'aria-label': STATUS[status] })) svg.setAttribute(k, v);
  if (status === 'done') {
    add('circle', { cx: 8, cy: 8, r: 7.5, fill: 'currentColor' });
    add('path', { d: 'M4.8 8.3l2.2 2.2 4.2-4.6', class: 'st-tick' });
    return svg;
  }
  add('circle', { cx: 8, cy: 8, r: 6.6, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, ...(status === 'new' && { 'stroke-dasharray': '2.4 1.75' }) });
  if (status === 'wait') add('path', { d: 'M8 4a4 4 0 0 1 0 8Z', fill: 'currentColor' });
  if (status === 'part') add('path', { d: 'M8 4a4 4 0 1 1-4 4h4Z', fill: 'currentColor' });
  return svg;
}

export class Questions extends Desk {
  constructor(parts) {
    super(parts);
    this.name = 'Вопросы';
    this.op = 'qmsg';
    this.lost = 'Вопрос убрали из списка, а ты не дописал';
    this.filter = ''; // статус или '' (все открытые)
    this.text = ''; // что ищем
    this.folds = new Map(); // человек -> раскрыт ли, если нажимали сами
    this.last = ''; // чей вопрос смотрели последним: на телефоне его список остаётся раскрытым
  }

  rows() {
    return this.board.questions();
  }

  // Список ещё не пришёл: это не значит, что вопросы пропали.
  rescue(items) {
    return items.length > 0 && super.rescue(items);
  }

  // Точка «новое» стоит ещё на человеке и на статусе.
  read() {
    this.draw();
  }

  // Кто раскрыт, тот раскрыт и остаётся: иначе, открыв вопрос другого человека, назад вернёшься не туда.
  go(id) {
    for (const b of this.root.querySelectorAll('.q-who[aria-expanded=true]')) this.folds.set(b.dataset.key.slice(4), true);
    super.go(id);
  }

  // Что видно в списке. Открытый вопрос может в него не попадать, на экране он остаётся.
  seen(items) {
    return find(items, this.text).filter((x) => (this.filter ? x.status === this.filter : x.status !== 'done'));
  }

  first(items) {
    const top = byPerson(this.seen(items))[0];
    return top && top[1][0];
  }

  // Сменили фильтр или поиск: справа открываем первый из найденных, кроме недописанного.
  narrow() {
    this.folds.clear();
    if (this.wide.matches && !this.kept()) this.open = null;
    this.draw();
    const list = this.root.querySelector('.s-list');
    if (list) list.scrollTop = 0;
  }

  screen(items, me, x) {
    this.setCount(items.filter((i) => i.status !== 'done').length);
    const p = this.board.askProblem;
    if (!items.length) {
      return [h('section', { className: 'card' }, h('p', { className: 'muted' }, p === 'old' ? 'На Маке ещё старая версия приёмника, вопросов он не отдаёт.'
        : p && p !== 'off' ? `Вопросы не загрузились: ${p}` : p ? 'Вопросы появятся, когда Мак ответит.' : 'Вопросов пока нет.'))];
    }
    if (x) this.last = x.who;
    const wide = this.wide.matches;
    return [
      p && p !== 'off' && !this.board.problem && h('div', { className: 'alert error' }, p === 'old' ? 'На Маке ещё старая версия приёмника, вопросы не обновляются.' : `Вопросы не обновились: ${p}`),
      h('div', { className: `s-work q-work${wide ? ' wide' : ''}` },
        (wide || !x) && this.top(items, me),
        (wide || !x) && this.list(byPerson(this.seen(items)), me, x),
        x ? this.pane(x) : wide && h('section', { className: 's-pane' })),
    ];
  }

  top(items, me) {
    const got = find(items, this.text);
    const chip = (key, name, n) => h('button', {
      type: 'button', className: 'q-chip', 'data-st': key || null, 'data-key': `chip:${key}`, 'aria-pressed': String(this.filter === key),
      onclick: () => { this.filter = key; this.narrow(); },
    }, key && mark(key), name, h('b', {}, n), key && this.filter !== key && items.some((i) => i.status === key && this.board.fresh(i, me)) && h('i', { className: 'dot', title: 'Новое' }));
    return h('div', { className: 'q-top' },
      h('div', { className: 'q-chips', 'data-scroll': 'chips' },
        chip('', 'Все открытые', got.filter((x) => x.status !== 'done').length),
        Object.entries(STATUS).map(([k, name]) => chip(k, name, got.filter((x) => x.status === k).length))),
      h('input', {
        type: 'search', className: 'q-find', placeholder: 'Найти вопрос или человека', 'aria-label': 'Найти вопрос или человека', autocomplete: 'off',
        'data-key': 'find', value: this.text, oninput: (e) => { this.text = e.target.value; this.narrow(); },
      }));
  }

  list(groups, me, x) {
    return h('section', { className: 's-list', 'aria-label': 'Вопросы по людям', 'data-scroll': 'list' },
      groups.map(([who, xs]) => this.person(who, xs, me, x)),
      !groups.length && h('p', { className: 'muted s-empty' }, this.text ? 'Ничего не нашлось.' : 'Здесь пусто.'),
      this.whoami(me));
  }

  person(who, xs, me, x) {
    const open = this.folds.get(who) ?? !!(this.filter || this.text || who === (x ? x.who : this.last));
    const parts = ORDER.map((k) => [k, xs.filter((i) => i.status === k).length]).filter(([, n]) => n);
    const said = parts.map(([k, n]) => `${STATUS[k]}: ${n}`).join(', ');
    return h('div', { className: 'q-group' },
      h('button', {
        type: 'button', className: 'q-who', 'data-key': `who:${who}`, 'aria-expanded': String(open), title: said, 'aria-label': `${who}. ${said}`,
        onclick: () => { this.folds.set(who, !open); this.draw(); },
      }, avatar(nobody(who) ? '?' : who, true), h('b', {}, who),
      !open && xs.some((i) => this.board.fresh(i, me)) && h('i', { className: 'dot', title: 'Новое' }), h('small', {}, xs.length),
      h('span', { className: 'q-bar' }, parts.map(([k, n]) => h('i', { 'data-st': k, style: `flex: ${n}` })))),
      open && h('div', { className: 'q-rows' }, xs.map((i) => this.row(i, me, i === x))));
  }

  row(x, me, on) {
    const text = hint(x);
    return h('button', { type: 'button', className: `q-row${on ? ' on' : ''}`, 'data-item': x.id, 'data-key': `head:${x.id}`, 'aria-current': on && 'true', onclick: () => this.go(x.id) },
      mark(x.status), h('span', { className: 'q-name' }, x.title), h('span', { className: 's-meta' }, this.marks(x, me)),
      text && h('small', {}, text));
  }

  pane(x) {
    const part = (name, text, cls = '') => text && h('div', { className: `q-part${cls}` }, h('h3', {}, name), h('p', {}, up(text)));
    const now = state(x);
    return h('section', { className: 's-pane', 'data-st': x.status, 'aria-label': x.title },
      this.backButton(),
      h('header', { className: 's-bar' }, avatar(nobody(x.who) ? '?' : x.who),
        h('div', { className: 's-whom' }, h('b', {}, x.who), x.role && h('span', {}, x.role)),
        h('span', { className: 'q-pill' }, mark(x.status), again(x) ? up(x.turn) || 'Спросить снова' : STATUS[x.status])),
      h('div', { className: 's-body', 'data-scroll': `pane:${x.id}` },
        h('h2', { className: 's-title' }, x.title),
        now && h('p', { className: 's-when' }, `${now}.`),
        part(x.status === 'done' ? 'Ответ' : 'Что известно', x.known),
        part('Чего не хватает', x.left, ' q-left'),
        x.status !== 'done' && x.ask && h('div', { className: 'q-ask' },
          h('div', {}, h('h3', {}, 'Готовый текст вопроса'), h('button', { type: 'button', className: 'small', 'data-key': `copy:${x.id}`, onclick: () => this.copy(x) }, this.copied === x.id ? 'Скопировано' : 'Скопировать')),
          h('p', {}, x.ask)),
        h('h3', { className: 's-sub' }, 'Что было'),
        h('ol', { className: 'q-log' }, [...x.log].reverse().map((e) => h('li', {}, h('time', {}, day(e.at)),
          h('span', {}, EVENTS[e.kind] || '', e.who && `: ${e.who}`), e.text && h('span', { className: 'muted' }, e.text)))),
        this.comments(x)),
      this.reply(x, 'Ответ или комментарий'));
  }

  async copy(x) {
    try {
      await navigator.clipboard.writeText(x.ask);
    } catch {
      return this.note('Браузер не дал скопировать, выдели текст вопроса сам.');
    }
    this.copied = x.id;
    this.draw();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.copied = ''; this.draw(); }, 2500);
  }
}
