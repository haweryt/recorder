// Вкладка «Дела»: завести строку, поставить галочку, ответить, передать ход.
import { h, linked, when } from './dom.js';
import { OTHERS } from './board.js';

const MAX = 4000;
const NOTES = 'recorder.notes';

export class Todo {
  // me/setMe: кто сидит за этим браузером; openSettings: показать настройки
  constructor({ root, count, board, connected, me, setMe, openSettings }) {
    Object.assign(this, { root, count, board, connected, me, setMe, openSettings });
    this.open = null; // раскрытое дело
    this.drafts = new Map(); // недописанное: ключ поля -> текст (список перерисовывается сам)
    this.to = null; // кому новое дело
    this.toFor = null; // при каком имени это выбрано
    this.doneOpen = false;
    board.addEventListener('change', () => this.draw());
    board.addEventListener('rejected', (e) => {
      const { error, op } = e.detail;
      this.note(`Не принято: ${error}${op && op.text ? `. Текст: ${op.text}` : ''}`);
    });
    window.addEventListener('storage', (e) => {
      if (!e.key || e.key.startsWith('recorder.')) this.draw();
    });
  }

  // Что не ушло, держим до «Убрать», и после перезагрузки тоже: там текст человека.
  get notes() {
    return this.unsaved || this.board.read(NOTES, []);
  }

  setNotes(list) {
    try {
      this.board.write(NOTES, list);
      this.unsaved = null;
    } catch {
      this.unsaved = list; // хранилище полно: хотя бы на этой странице
    }
    this.draw();
  }

  note(text) {
    this.setNotes([...this.notes, text]);
  }

  people() {
    return this.board.state.people || [];
  }

  // Перерисовать, не сбив курсор и набранный текст.
  draw() {
    const a = document.activeElement;
    const key = a && this.root.contains(a) ? a.dataset.key : null;
    const sel = key && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
    this.root.replaceChildren(...this.view().filter(Boolean));
    if (key) {
      const el = [...this.root.querySelectorAll('[data-key]')].find((x) => x.dataset.key === key);
      if (el) {
        el.focus({ preventScroll: true });
        if (sel && sel[0] !== null && el.setSelectionRange) el.setSelectionRange(...sel);
      }
    }
  }

  banner() {
    const p = this.board.problem;
    const waiting = this.board.queue.length;
    const box = (level, ...kids) => h('div', { className: `alert ${level}` }, ...kids);
    const out = this.notes.map((text, i) => box('error', text, ' ', h('button', {
      type: 'button', className: 'link small', onclick: () => this.setNotes(this.notes.filter((_, k) => k !== i)),
    }, 'Убрать')));
    if (p === 'off') {
      out.push(box('warn', waiting
        ? `Мак сейчас не отвечает. Написанное сохранено здесь (${waiting}) и уйдёт само, когда он включится.`
        : 'Мак сейчас не отвечает. Видно то, что было в последний раз. Писать можно как обычно, всё уйдёт само, когда он включится.'));
    } else if (p === 'code') {
      out.push(box('error', 'Мак не принял код доступа. ', h('button', { type: 'button', className: 'link', onclick: this.openSettings }, 'Открыть настройки')));
    } else if (p === 'old') {
      out.push(box('warn', 'На Маке ещё старая версия приёмника, дела он пока не хранит.'));
    } else if (p) out.push(box('error', `Дела не обновились: ${p}`));
    return out;
  }

  view() {
    const people = this.people();
    const me = this.me();
    this.count.hidden = true;
    if (!this.connected()) {
      return [h('section', { className: 'card' }, h('h2', {}, 'Дела пока не подключены'),
        h('p', { className: 'muted' }, 'Они хранятся на Маке. Открой в этом браузере свою ссылку с кодом или впиши адрес и код в настройках.'),
        h('button', { type: 'button', className: 'primary', onclick: this.openSettings }, 'Открыть настройки'))];
    }
    if (!people.length) {
      return [...this.banner(), h('section', { className: 'card' }, h('p', { className: 'muted' },
        this.board.problem ? 'Список появится, когда Мак ответит.' : 'Загружаю…'))];
    }
    if (!me) {
      return [...this.banner(), h('section', { className: 'card' }, h('h2', {}, 'Кто ты?'),
        h('p', { className: 'muted' }, 'Спрошу один раз, чтобы разложить дела на твои и чужие.'),
        h('div', { className: 'row' }, people.map((p) => h('button', { type: 'button', 'data-me': p.name, onclick: () => { this.setMe(p.name); this.draw(); } }, p.name))))];
    }
    const items = this.board.items();
    const byNew = (a, b) => b.upd.localeCompare(a.upd);
    const open = items.filter((x) => !x.done).sort(byNew);
    const done = items.filter((x) => x.done).sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || ''));
    const mine = open.filter((x) => x.who === me);
    this.count.textContent = mine.length;
    this.count.hidden = !mine.length;
    const group = (title, list, none) => h('section', { className: 'card grp' },
      h('h2', {}, title, ' ', h('small', {}, list.length || none)), list.map((x) => this.item(x, me)));
    return [
      ...this.banner(),
      this.addForm(people, me),
      group('За тобой', mine, 'ничего'),
      ...people.filter((p) => p.name !== me).map((p) => group(`За ${p.ins}`, open.filter((x) => x.who === p.name), 'ничего')),
      group('Ждём людей', open.filter((x) => x.who === OTHERS), 'никого'),
      done.length > 0 && h('details', { className: 'card grp', open: this.doneOpen, ontoggle: (e) => { this.doneOpen = e.target.open; } },
        h('summary', {}, 'Сделано ', h('small', {}, Math.max(done.length, this.board.state.doneTotal || 0))), done.map((x) => this.item(x, me))),
      h('p', { className: 'muted small me' }, `Ты здесь: ${me}. `,
        h('button', { type: 'button', className: 'link small', onclick: () => { this.setMe(''); this.draw(); } }, 'Сменить')),
    ];
  }

  // Поле, которое помнит набранное. Enter отправляет, Shift+Enter переносит строку.
  field(key, placeholder) {
    return h('textarea', {
      rows: 1, placeholder, 'aria-label': placeholder, maxLength: MAX, 'data-key': key, value: this.drafts.get(key) || '',
      oninput: (e) => this.drafts.set(key, e.target.value),
      onkeydown: (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        e.target.form.requestSubmit();
      },
    });
  }

  send(key, op) {
    const text = (this.drafts.get(key) || '').trim();
    if (!text) return;
    try {
      this.drafts.delete(key);
      this.board.push(this.me(), { ...op, text });
    } catch (e) {
      this.drafts.set(key, text);
      this.note(`Браузер не дал сохранить: ${e.message}`);
    }
  }

  act(op) {
    try {
      this.board.push(this.me(), op);
    } catch (e) {
      this.note(`Браузер не дал сохранить: ${e.message}`);
    }
  }

  addForm(people, me) {
    const other = people.find((p) => p.name !== me);
    if (this.toFor !== me) { // сел другой человек: снова предлагаем второго
      this.toFor = me;
      this.to = other ? other.name : me;
    }
    return h('form', { className: 'card add', onsubmit: (e) => { e.preventDefault(); this.send('new', { op: 'add', who: this.to }); } },
      this.field('new', 'Что сделать? Ссылку вставь прямо сюда'),
      h('div', { className: 'seg', role: 'radiogroup', 'aria-label': 'Кому' }, [...people].sort((a, b) => (a.name === me) - (b.name === me)).map((p) => h('label', {},
        h('input', { type: 'radio', name: 'to', value: p.name, checked: p.name === this.to, 'data-key': `to:${p.name}`, onchange: () => { this.to = p.name; } }),
        h('span', {}, p.name)))),
      h('button', { className: 'primary', 'data-key': 'add' }, 'Добавить'));
  }

  item(x, me) {
    const open = this.open === x.id;
    const last = x.msgs[x.msgs.length - 1];
    const fresh = this.board.fresh(x, me);
    if (open && fresh && !this.root.hidden && document.visibilityState === 'visible') this.board.markSeen(x);
    const toggle = (e) => {
      if (e.target.closest('a, input') || String(getSelection())) return;
      this.open = open ? null : x.id;
      this.draw();
    };
    return h('div', { className: `t${x.done ? ' done' : ''}`, 'data-item': x.id },
      h('div', { className: 't-row', onclick: toggle },
        h('input', { type: 'checkbox', checked: x.done, 'aria-label': 'Сделано', 'data-key': `done:${x.id}`, onchange: (e) => this.act({ op: 'done', item: x.id, done: e.target.checked }) }),
        h('div', { className: 't-body' },
          h('div', {
            className: 't-title', role: 'button', tabIndex: 0, 'aria-expanded': String(open), 'data-key': `open:${x.id}`,
            onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(e); } },
          }, linked(x.text)),
          !open && last && h('div', { className: 't-last' }, `${last.by}: ${last.text}`)),
        h('div', { className: 't-when' }, fresh && !open && h('i', { className: 'dot', title: 'Новое' }), x.waiting && this.board.problem === 'off' ? 'ждёт Мак' : when(x.upd))),
      open && this.thread(x));
  }

  thread(x) {
    const wait = h('span', { className: 'wait' }, ' уйдёт, когда Мак включится');
    const show = this.board.problem === 'off';
    const names = [...this.people().map((p) => [p.name, p.name]), [OTHERS, 'ждём людей']];
    return h('div', { className: 'th' },
      h('div', { className: 'muted small' }, `Завёл ${x.by}, ${when(x.at)}`, x.done && x.doneAt ? `. Сделано ${when(x.doneAt)}` : ''),
      x.msgs.map((m) => h('div', { className: 'msg' }, h('b', {}, m.by), h('time', {}, when(m.at)), m.waiting && show && wait.cloneNode(true), h('div', { className: 'msg-text' }, linked(m.text)))),
      h('form', { className: 'reply', onsubmit: (e) => { e.preventDefault(); this.send(`re:${x.id}`, { op: 'msg', item: x.id }); } },
        this.field(`re:${x.id}`, 'Ответить'), h('button', { className: 'primary', 'data-key': `send:${x.id}` }, 'Отправить')),
      !x.done && h('div', { className: 'move' }, 'Чей ход:', names.map(([who, label]) => h('button', {
        type: 'button', className: `small ${x.who === who ? 'primary' : 'ghost'}`, 'aria-pressed': String(x.who === who), 'data-key': `who:${x.id}:${who}`,
        onclick: () => x.who !== who && this.act({ op: 'who', item: x.id, who }),
      }, label))));
  }
}
