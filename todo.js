// Вкладка «Отправить»: что и кому отправить. Нажал на строку, внутри описание, документы и комментарии.
// Кружок слева закрывает задачу, закрытые лежат внизу, их можно вернуть.
import { h, linked, linkName, when } from './dom.js';

const MAX = 4000;
const LINE = 300;
const LINKS = 20;
const LINK = 2000;
const NOTES = 'recorder.notes';
const FORM = ['to', 'text', 'about', 'links'];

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

// Поля формы текстом: ссылки по одной в строке.
const asForm = (x) => ({ to: x.to, text: x.text, about: x.about, links: x.links.join('\n') });
const differ = (a, b) => FORM.filter((k) => a[k].trim() !== b[k].trim());

// Из набранного в форме: {to, text, about, links: [...]} или {error}.
export function readForm(f) {
  const links = f.links.split(/\s+/).filter(Boolean);
  if (!f.to.trim()) return { error: 'Напиши, кому отправить.' };
  if (!f.text.trim()) return { error: 'Напиши, что отправить.' };
  const bad = links.find((u) => !/^https?:\/\/[^/]/.test(u));
  if (bad) return { error: `Это не ссылка: ${bad.slice(0, 80)}. Она должна начинаться с https://` };
  if (links.length > LINKS) return { error: `Ссылок больше ${LINKS}, столько не поместится.` };
  if (links.some((u) => u.length > LINK)) return { error: 'Одна из ссылок слишком длинная.' };
  return { to: f.to.trim(), text: f.text.trim(), about: f.about.trim(), links };
}

export class Todo {
  // me/setMe: кто сидит за этим браузером; openSettings: показать настройки
  constructor({ root, count, board, connected, me, setMe, openSettings }) {
    Object.assign(this, { root, count, board, connected, me, setMe, openSettings });
    this.open = null; // раскрытая задача
    this.adding = false; // открыта форма новой
    this.showDone = false; // раскрыты закрытые
    this.drafts = new Map(); // недописанные комментарии: задача -> текст (список перерисовывается сам)
    this.forms = new Map(); // набранное в форме: 'new' или задача -> {to, text, about, links, from, error}
    board.addEventListener('change', () => this.draw());
    board.addEventListener('rejected', (e) => {
      const { error, op } = e.detail;
      const typed = op ? [op.to, op.text, op.about, ...(op.links || [])].filter(Boolean).join('. ') : '';
      this.note(`Не принято: ${error}${typed && `. Текст: ${typed}`}`);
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
    const me = this.me();
    const live = me && this.connected() && this.people().length > 0;
    const items = live ? this.board.items() : [];
    if (live && this.rescue(items)) return; // перерисовала сама
    const x = items.find((i) => i.id === this.open);
    if (x && this.board.fresh(x, me) && !this.root.hidden && document.visibilityState === 'visible') this.board.markSeen(x);
    paint(this.root, this.view(items, me));
  }

  // Задачу удалили, а в ней осталось недописанное: текст человека не выбрасываем.
  rescue(items) {
    const lost = [];
    const gone = (id) => id !== 'new' && !items.some((x) => x.id === id);
    for (const [id, text] of this.drafts) {
      if (!gone(id)) continue;
      this.drafts.delete(id);
      if (text.trim()) lost.push(text.trim());
    }
    for (const [id, f] of this.forms) {
      if (!gone(id)) continue;
      this.forms.delete(id);
      if (differ(f, f.from).length) lost.push(FORM.map((k) => f[k].trim()).filter(Boolean).join('. '));
    }
    if (lost.length) this.setNotes([...this.notes, ...lost.map((t) => `Задачу удалили, а ты не дописал: ${t}`)]);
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
      out.push(box('warn', 'На Маке ещё старая версия приёмника, этот список он пока не хранит.'));
    } else if (p) out.push(box('error', `Список не обновился: ${p}`));
    return out;
  }

  view(items, me) {
    const people = this.people();
    this.count.hidden = true;
    if (!this.connected()) {
      return [h('section', { className: 'card' }, h('h2', {}, 'Список пока не подключён'),
        h('p', { className: 'muted' }, 'Он хранится на Маке. Открой в этом браузере свою ссылку с кодом или впиши адрес и код в настройках.'),
        h('button', { type: 'button', className: 'primary', onclick: this.openSettings }, 'Открыть настройки'))];
    }
    if (!people.length) {
      return [...this.banner(), h('section', { className: 'card' }, h('p', { className: 'muted' },
        this.board.problem ? 'Список появится, когда Мак ответит.' : 'Загружаю…'))];
    }
    if (!me) {
      return [...this.banner(), h('section', { className: 'card' }, h('h2', {}, 'Кто ты?'),
        h('p', { className: 'muted' }, 'Спрошу один раз, чтобы подписывать комментарии.'),
        h('div', { className: 'row' }, people.map((p) => h('button', { type: 'button', 'data-me': p.name, onclick: () => { this.setMe(p.name); this.draw(); } }, p.name))))];
    }
    const todo = items.filter((x) => x.col !== 'done');
    const done = items.filter((x) => x.col === 'done');
    // закрыл другой, пока здесь дописывают: недописанное остаётся на виду
    const showDone = this.showDone || done.some((x) => x.id === this.open && (this.drafts.get(x.id) || this.forms.has(x.id)));
    const total = Math.max(done.length, this.board.state.doneTotal || 0);
    this.count.textContent = todo.length;
    this.count.hidden = !todo.length;
    return [
      ...this.banner(),
      h('section', { className: 'card send', 'aria-label': 'Отправить' },
        h('div', { className: 's-top' }, h('h2', {}, 'Что и кому отправить'),
          !this.adding && h('button', { type: 'button', className: 'small', 'data-key': 'add', onclick: () => { this.adding = true; this.draw(); this.focus('new:to'); } }, 'Добавить')),
        this.adding && this.form('new', null),
        todo.length || this.adding ? todo.map((x) => this.row(x, me)) : h('p', { className: 'muted s-empty' }, 'Всё отправлено.')),
      total > 0 && h('section', { className: 'card send closed', 'aria-label': 'Закрыто' },
        h('button', { type: 'button', className: 's-fold', 'data-key': 'done', 'aria-expanded': String(showDone), onclick: () => { this.showDone = !showDone; this.draw(); } },
          h('span', { className: 's-arrow' }, '›'), 'Закрыто ', h('small', {}, total)),
        showDone && done.map((x) => this.row(x, me))),
      h('p', { className: 'muted small me' }, `Ты здесь: ${me}. `,
        h('button', { type: 'button', className: 'link small', onclick: () => { this.setMe(''); this.draw(); } }, 'Сменить')),
    ];
  }

  focus(key) {
    const el = [...this.root.querySelectorAll('[data-key]')].find((x) => x.dataset.key === key);
    if (el) el.focus();
  }

  act(op) {
    try {
      this.board.push(this.me(), op);
      return true;
    } catch (e) {
      this.note(`Браузер не дал сохранить: ${e.message}`);
      return false;
    }
  }

  // Комментарий из поля. Не дал браузер сохранить: текст остаётся в поле.
  say(x) {
    const text = (this.drafts.get(x.id) || '').trim();
    if (!text) return true;
    this.drafts.delete(x.id);
    if (this.act({ op: 'msg', item: x.id, text })) return true;
    this.drafts.set(x.id, text);
    this.draw();
    return false;
  }

  // Закрывает с недописанным комментарием: он уходит вместе с отметкой.
  toggle(x) {
    if (this.say(x)) this.act({ op: x.col === 'done' ? 'open' : 'close', item: x.id });
  }

  row(x, me) {
    const done = x.col === 'done';
    const isOpen = this.open === x.id;
    const verb = done ? 'Вернуть в список' : 'Закрыть задачу';
    const stamp = x.waiting && this.board.problem === 'off' ? 'ждёт Мак'
      : done && x.closed ? `закрыто: ${x.closed.by}, ${when(x.closed.at)}` : when(x.upd);
    return h('article', { className: `s-item${isOpen ? ' on' : ''}${done ? ' done' : ''}`, 'data-item': x.id },
      h('button', { type: 'button', className: 's-check', 'data-key': `check:${x.id}`, title: verb, 'aria-label': `${verb}: ${x.text}`, onclick: () => this.toggle(x) }, done && '✓'),
      h('button', { type: 'button', className: 's-head', 'data-key': `head:${x.id}`, 'aria-expanded': String(isOpen), onclick: () => { this.open = isOpen ? null : x.id; this.draw(); } },
        h('span', { className: 's-to' }, x.to || 'Кому не указано'),
        h('span', { className: 's-text' }, x.text),
        h('span', { className: 's-meta' },
          this.board.fresh(x, me) && h('i', { className: 'dot', title: 'Новое' }),
          x.msgs.length > 0 && h('span', { title: 'Комментарии' }, `💬 ${x.msgs.length}`),
          h('span', {}, stamp))),
      isOpen && (this.forms.has(x.id) ? this.form(x.id, x) : this.inside(x, verb)));
  }

  // Раскрытая задача: описание, документы, комментарии.
  inside(x, verb) {
    const off = this.board.problem === 'off';
    return h('div', { className: 's-body' },
      x.about && h('div', { className: 's-about' }, linked(x.about)),
      x.links.length > 0 && h('div', { className: 's-docs' }, x.links.map((u) => h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', title: u }, `📄 ${linkName(u)}`))),
      x.msgs.map((m) => h('div', { className: 'msg' }, h('b', {}, m.by), h('time', {}, when(m.at)),
        m.waiting && off && h('span', { className: 'wait' }, ' уйдёт, когда Мак включится'), h('div', { className: 'msg-text' }, linked(m.text)))),
      h('form', { className: 'reply', onsubmit: (e) => { e.preventDefault(); this.say(x); } },
        h('textarea', {
          rows: 1, placeholder: 'Комментарий', 'aria-label': 'Комментарий', maxLength: MAX, 'data-key': `re:${x.id}`, value: this.drafts.get(x.id) || '',
          oninput: (e) => this.drafts.set(x.id, e.target.value),
          onkeydown: (e) => { // Enter отправляет, Shift+Enter переносит строку
            if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
            e.preventDefault();
            e.target.form.requestSubmit();
          },
        }), h('button', { 'data-key': `say:${x.id}` }, 'Написать')),
      h('div', { className: 's-acts' },
        h('button', { type: 'button', className: x.col === 'done' ? 'small' : 'small primary', 'data-key': `close:${x.id}`, onclick: () => this.toggle(x) }, verb),
        h('button', { type: 'button', className: 'link small', 'data-key': `edit:${x.id}`, onclick: () => {
          this.forms.set(x.id, { ...asForm(x), from: asForm(x) });
          this.draw();
          this.focus(`${x.id}:text`);
        } }, 'Изменить'),
        h('button', { type: 'button', className: 'link small danger-text', 'data-key': `del:${x.id}`, onclick: () => {
          if (!confirm(`Удалить «${x.text.slice(0, 80)}»?`)) return;
          this.drafts.delete(x.id);
          this.act({ op: 'del', item: x.id });
        } }, 'Удалить')));
  }

  // Одна форма на новую задачу (id 'new', x нет) и на правку.
  form(id, x) {
    if (!this.forms.has(id)) {
      const empty = { to: '', text: '', about: '', links: '' };
      this.forms.set(id, { ...empty, from: empty });
    }
    const f = this.forms.get(id);
    const close = () => {
      this.forms.delete(id);
      if (!x) this.adding = false;
    };
    const save = (e) => {
      e.preventDefault();
      const got = readForm(f);
      f.error = got.error;
      if (got.error) return this.draw();
      let op = { op: 'add', ...got };
      if (x) { // уходит только то, что поменял: чужую правку остального не трогаем
        const mine = differ(f, f.from);
        const now = asForm(x);
        const clash = differ(now, f.from).filter((k) => mine.includes(k) && now[k].trim() !== f[k].trim());
        if (clash.length && !confirm(`Пока ты правил, это уже поменяли: «${clash.map((k) => now[k]).join('. ')}». Заменить твоим?`)) return;
        op = { op: 'edit', item: id, ...Object.fromEntries(mine.map((k) => [k, got[k]])) };
        if (!mine.length) {
          close();
          return this.draw();
        }
      }
      close();
      if (!this.act(op)) {
        this.forms.set(id, f);
        if (!x) this.adding = true;
        this.draw();
      }
    };
    const field = (key, label, tag, props) => h('label', { className: 'field' }, h('span', { className: 'label' }, label),
      h(tag, { ...props, 'data-key': `${id}:${key}`, value: f[key], oninput: (e) => { f[key] = e.target.value; } }));
    return h('form', { className: 's-form', onsubmit: save, noValidate: true },
      h('div', { className: 's-pair' },
        field('to', 'Кому', 'input', { maxLength: LINE, autocomplete: 'off' }),
        field('text', 'Что отправить', 'input', { maxLength: LINE, autocomplete: 'off' })),
      field('about', 'Описание', 'textarea', { rows: 3, maxLength: MAX }),
      field('links', 'Ссылки на документы, каждая с новой строки', 'textarea', { rows: 2, maxLength: 20000 }),
      f.error && h('div', { className: 'alert error', role: 'alert' }, f.error),
      h('div', { className: 's-acts' },
        h('button', { className: 'small primary', 'data-key': `${id}:save` }, x ? 'Сохранить' : 'Добавить'),
        h('button', { type: 'button', className: 'small ghost', 'data-key': `${id}:cancel`, onclick: () => { close(); this.draw(); } }, 'Отмена')));
  }
}
