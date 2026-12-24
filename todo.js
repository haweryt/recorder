// Вкладка «Дела»: простой канбан. Завёл карточку, перетащил мышкой, клик открывает её целиком.
import { closeOutside, h, linked, when } from './dom.js';
import { COLS } from './board.js';

const MAX = 4000;
const NOTES = 'recorder.notes';

// Перерисовать, не сбив курсор и набранный текст.
function paint(root, nodes) {
  const a = document.activeElement;
  const key = a && root.contains(a) ? a.dataset.key : null;
  const sel = key && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
  root.replaceChildren(...nodes.flat().filter(Boolean));
  const el = key && [...root.querySelectorAll('[data-key]')].find((x) => x.dataset.key === key);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (sel && sel[0] !== null && el.setSelectionRange) el.setSelectionRange(...sel);
}

export class Todo {
  // me/setMe: кто сидит за этим браузером; openSettings: показать настройки
  constructor({ root, dialog, count, board, connected, me, setMe, openSettings }) {
    Object.assign(this, { root, dialog, count, board, connected, me, setMe, openSettings });
    this.open = null; // открытая карточка
    this.edit = null; // в какой правят текст
    this.from = new Map(); // карточка -> текст, с которого начали правку
    this.drag = null; // какую держат мышкой
    this.mark = h('div', { className: 'drop-line' }); // куда ляжет
    this.drafts = new Map(); // недописанное: ключ поля -> текст (список перерисовывается сам)
    this.to = null; // кому новое дело
    this.toFor = null; // при каком имени это выбрано
    dialog.addEventListener('close', () => { this.open = null; this.edit = null; this.draw(); });
    closeOutside(dialog);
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

  draw() {
    if (this.drag) return; // карточку держат мышкой: перерисуем, когда отпустят
    const me = this.me();
    const live = me && this.connected() && this.people().length > 0;
    const items = live ? this.board.items() : [];
    const x = items.find((i) => i.id === this.open);
    if (live && this.rescue(items)) return; // перерисовала сама
    if (x && this.board.fresh(x, me) && document.visibilityState === 'visible') this.board.markSeen(x);
    paint(this.root, this.view());
    if (x) {
      paint(this.dialog, this.card(x));
      if (!this.dialog.open) this.dialog.showModal();
    } else if (this.dialog.open) this.dialog.close(); // удалили или сменили человека
  }

  // Карточку удалили, а в ней осталось недописанное: текст человека не выбрасываем.
  rescue(items) {
    const lost = [];
    for (const [key, text] of this.drafts) {
      const id = key.slice(3);
      if (key === 'new' || items.some((x) => x.id === id)) continue;
      this.drafts.delete(key);
      if (text.trim() && !(key.startsWith('ed:') && text === this.from.get(id))) lost.push(`Карточку удалили, а ты не дописал: ${text.trim()}`);
    }
    if (lost.length) this.setNotes([...this.notes, ...lost]);
    return lost.length > 0;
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
        : this.people().length ? 'Мак сейчас не отвечает. Видно то, что было в последний раз. Писать можно как обычно, всё уйдёт само, когда он включится.' : 'Мак сейчас не отвечает.'));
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
    const mine = items.filter((x) => x.who === me && (x.col === 'todo' || x.col === 'doing')).length;
    this.count.textContent = mine;
    this.count.hidden = !mine;
    return [
      ...this.banner(),
      this.addForm(people, me),
      h('div', { className: 'kanban' }, COLS.map(([col, title]) => this.column(col, title, items.filter((x) => x.col === col), me))),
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

  column(col, title, list, me) {
    const total = col === 'done' ? Math.max(list.length, this.board.state.doneTotal || 0) : list.length;
    // перед какой карточкой ляжет то, что держат; в «Готово» всегда наверх
    const next = (e) => {
      const tiles = [...e.currentTarget.querySelectorAll('.tile')].filter((t) => t.dataset.item !== this.drag);
      if (col === 'done') return tiles[0] || null;
      return tiles.find((t) => { const r = t.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; }) || null;
    };
    return h('section', {
      className: 'col', 'data-col': col, 'aria-label': title,
      ondragover: (e) => {
        if (!this.drag) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        e.currentTarget.insertBefore(this.mark, next(e));
      },
      ondragleave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) this.mark.remove(); },
      ondrop: (e) => {
        if (!this.drag) return;
        e.preventDefault();
        const before = next(e);
        const id = this.drag;
        this.drag = null;
        this.mark.remove();
        this.move(id, col, before && before.dataset.item);
      },
    }, h('h2', {}, title, ' ', h('small', {}, total || '')), list.map((x) => this.tile(x, me)));
  }

  move(id, col, before) {
    const items = this.board.items();
    const own = items.filter((x) => x.col === col);
    const at = own.findIndex((x) => x.id === id);
    const stays = at >= 0 && ((own[at + 1] && own[at + 1].id) || null) === before;
    if (stays || !items.some((x) => x.id === id)) this.draw();
    else this.act({ op: 'move', item: id, col, before });
  }

  tile(x, me) {
    const show = () => { this.open = x.id; this.draw(); };
    return h('article', {
      className: `tile${x.who === me ? ' mine' : ''}`, 'data-item': x.id, 'data-key': `open:${x.id}`, draggable: true, tabIndex: 0, role: 'button',
      onclick: (e) => { if (!e.target.closest('a')) show(); },
      onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); show(); } },
      ondragstart: (e) => {
        const el = e.currentTarget;
        this.drag = x.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', x.text);
        requestAnimationFrame(() => el.classList.add('held')); // не сразу, иначе и под мышкой будет бледная
      },
      ondragend: () => { this.drag = null; this.mark.remove(); this.draw(); },
    },
    h('div', { className: 't-title' }, linked(x.text)),
    h('div', { className: 't-foot' },
      h('span', { className: 'who' }, x.who),
      x.msgs.length > 0 && h('span', { title: 'Ответы' }, `💬 ${x.msgs.length}`),
      h('span', { className: 't-when' }, this.board.fresh(x, me) && h('i', { className: 'dot', title: 'Новое' }),
        x.waiting && this.board.problem === 'off' ? 'ждёт Мак' : when(x.upd))));
  }

  // Карточка целиком: кому, где, разговор, правка.
  card(x) {
    const off = this.board.problem === 'off';
    const pick = (label, list, now, act) => h('div', { className: 'pick' }, h('span', {}, label), list.map(([v, text]) => h('button', {
      type: 'button', className: `small ${v === now ? 'primary' : 'ghost'}`, 'aria-pressed': String(v === now), 'data-key': `${label}:${v}`,
      onclick: () => v !== now && act(v),
    }, text)));
    const top = (col) => (this.board.items().find((i) => i.col === col) || { id: null }).id;
    const ed = `ed:${x.id}`;
    const save = (e) => {
      e.preventDefault();
      const text = (this.drafts.get(ed) || '').trim();
      const from = this.from.get(x.id);
      if (!text) return;
      if (text !== from && text !== x.text && x.text !== from
        && !confirm(`Пока ты правил, текст уже поменяли: «${x.text}». Заменить твоим?`)) return;
      this.edit = null;
      if (text !== from && text !== x.text) return this.send(ed, { op: 'edit', item: x.id });
      this.drafts.delete(ed);
      this.draw();
    };
    return [
      h('div', { className: 'dlg-head' }, h('span', { className: 'muted small' }, `Завёл ${x.by}, ${when(x.at)}`),
        h('button', { type: 'button', className: 'ghost small', onclick: () => this.dialog.close() }, 'Закрыть')),
      this.edit === x.id
        ? h('form', { className: 'reply', onsubmit: save }, this.field(ed, 'Что сделать'), h('button', { className: 'primary' }, 'Сохранить'))
        : h('div', { className: 'c-title' }, linked(x.text)),
      pick('На ком', this.people().map((p) => [p.name, p.name]), x.who, (who) => this.act({ op: 'who', item: x.id, who })),
      pick('Где', COLS, x.col, (col) => this.act({ op: 'move', item: x.id, col, before: top(col) })),
      x.msgs.map((m) => h('div', { className: 'msg' }, h('b', {}, m.by), h('time', {}, when(m.at)),
        m.waiting && off && h('span', { className: 'wait' }, ' уйдёт, когда Мак включится'), h('div', { className: 'msg-text' }, linked(m.text)))),
      h('form', { className: 'reply', onsubmit: (e) => { e.preventDefault(); this.send(`re:${x.id}`, { op: 'msg', item: x.id }); } },
        this.field(`re:${x.id}`, 'Ответить'), h('button', { className: 'primary' }, 'Отправить')),
      h('div', { className: 'pick' },
        h('button', { type: 'button', className: 'link small', onclick: () => {
          this.edit = x.id;
          if ((this.drafts.get(ed) ?? this.from.get(x.id)) === this.from.get(x.id)) { // недоправленное с прошлого раза оставляем
            this.from.set(x.id, x.text);
            this.drafts.set(ed, x.text);
          }
          this.draw();
          this.dialog.querySelector(`[data-key="${ed}"]`).focus();
        } }, 'Изменить текст'),
        h('button', { type: 'button', className: 'link small danger-text', onclick: () => {
          if (!confirm(`Удалить «${x.text.slice(0, 80)}»?`)) return;
          this.drafts.delete(ed);
          this.drafts.delete(`re:${x.id}`);
          this.act({ op: 'del', item: x.id });
        } }, 'Удалить')),
    ];
  }
}
