// Вкладка «Задачи»: что кому отправить и что у кого спросить. Слева список, справа выбранная задача: описание,
// документы, комментарии. На телефоне сначала список, нажал на строку, открылась задача.
// Кружок слева закрывает, закрытые лежат внизу, их можно вернуть.
import { Desk, MAX } from './desk.js';
import { avatar, h, icon, linked, linkInfo, when } from './dom.js';

const LINE = 300;
const LINKS = 20;
const LINK = 2000;
const TEXTS = ['to', 'text', 'about', 'links'];
const FORM = ['kind', ...TEXTS];
const KINDS = {
  send: { name: 'Отправить', to: 'Кому', text: 'Что отправить', noTo: 'Напиши, кому отправить.', noText: 'Напиши, что отправить.', say: 'Комментарий' },
  ask: { name: 'Спросить', to: 'У кого', text: 'Что спросить', noTo: 'Напиши, у кого спросить.', noText: 'Напиши, что спросить.', say: 'Ответ или комментарий' },
};
const EMPTY = { kind: 'send', to: '', text: '', about: '', links: '' };
const kindOf = (x) => KINDS[x.kind] || KINDS.send;
// Открытые в том порядке, в каком стоят на экране: сначала все «Отправить», потом «Спросить».
const groups = (items) => Object.values(KINDS).flatMap((k) => items.filter((x) => x.col !== 'done' && kindOf(x) === k));

// Поля формы текстом: ссылки по одной в строке.
const asForm = (x) => ({ kind: x.kind, to: x.to, text: x.text, about: x.about, links: x.links.join('\n') });
const differ = (a, b) => FORM.filter((k) => a[k].trim() !== b[k].trim());

// Из набранного в форме: {kind, to, text, about, links: [...]} или {error}.
export function readForm(f) {
  const links = f.links.split(/\s+/).filter(Boolean);
  if (!f.to.trim()) return { error: kindOf(f).noTo };
  if (!f.text.trim()) return { error: kindOf(f).noText };
  const bad = links.find((u) => !/^https?:\/\/[^/]/.test(u));
  if (bad) return { error: `Это не ссылка: ${bad.slice(0, 80)}. Она должна начинаться с https://` };
  if (links.length > LINKS) return { error: `Ссылок больше ${LINKS}, столько не поместится.` };
  if (links.some((u) => u.length > LINK)) return { error: 'Одна из ссылок слишком длинная.' };
  return { kind: f.kind, to: f.to.trim(), text: f.text.trim(), about: f.about.trim(), links };
}

export class Todo extends Desk {
  constructor(parts) {
    super(parts);
    this.name = 'Задачи';
    this.op = 'msg';
    this.lost = 'Задачу удалили, а ты не дописал';
    this.showDone = false; // раскрыты закрытые
    this.forms = new Map(); // набранное в форме: 'new' или задача -> {kind, to, text, about, links, from, error}
    this.toast = h('div', { className: 'toast', role: 'status', hidden: true });
    document.body.append(this.toast);
    this.board.addEventListener('rejected', (e) => {
      const { error, op } = e.detail;
      const typed = op ? [op.to, op.text, op.about, ...(op.links || [])].filter(Boolean).join('. ') : '';
      this.note(`Не принято: ${error}${typed && `. Текст: ${typed}`}`);
    });
  }

  rows() {
    return this.board.items();
  }

  first(items) {
    return groups(items)[0];
  }

  kept() {
    return super.kept() || this.forms.has(this.open);
  }

  unsent(gone) {
    const lost = super.unsent(gone);
    for (const [id, f] of this.forms) {
      if (id === 'new' || !gone(id)) continue;
      this.forms.delete(id);
      if (differ(f, f.from).length) lost.push(TEXTS.map((k) => f[k].trim()).filter(Boolean).join('. '));
    }
    return lost;
  }

  view(items, me, x) {
    if (!me) this.toast.hidden = true; // без имени вернуть закрытое нельзя
    return super.view(items, me, x);
  }

  screen(items, me, x) {
    const todo = items.filter((x) => x.col !== 'done');
    const done = items.filter((x) => x.col === 'done');
    const total = Math.max(done.length, this.board.state.doneTotal || 0);
    this.setCount(todo.length);
    const wide = this.wide.matches;
    const inside = this.adding || x;
    return [
      h('div', { className: `s-work${wide ? ' wide' : ''}` },
        (wide || !inside) && this.list(todo, done, total, me, x),
        (wide || inside) && (this.adding ? this.form('new', null) : !x ? this.nothing()
          : this.forms.has(x.id) ? this.form(x.id, x) : this.pane(x))),
    ];
  }

  list(todo, done, total, me, x) {
    const rows = (part) => part.map((i) => this.row(i, me, !this.adding && i === x));
    return h('section', { className: 's-list', 'aria-label': 'Список задач', 'data-scroll': 'list' },
      h('div', { className: 's-top' }, h('h2', {}, 'Задачи'),
        h('button', { type: 'button', className: 'small s-new', 'data-key': 'add', onclick: () => this.add() }, icon('plus'), 'Новая')),
      Object.entries(KINDS).map(([kind, { name }]) => {
        const part = todo.filter((i) => kindOf(i) === KINDS[kind]);
        return part.length > 0 && [h('h3', { className: 's-group' }, icon(kind), name, h('small', {}, part.length)), rows(part)];
      }),
      !todo.length && h('p', { className: 'muted s-empty' }, 'Открытых задач нет.'),
      total > 0 && h('button', { type: 'button', className: 's-group s-fold', 'data-key': 'done', 'aria-expanded': String(this.showDone), onclick: () => { this.showDone = !this.showDone; this.draw(); } },
        icon('fold'), 'Закрыто', h('small', {}, total)),
      this.showDone && rows(done),
      this.whoami(me));
  }

  nothing() {
    return h('section', { className: 's-pane s-none' }, icon('check'), h('b', {}, 'Всё закрыто'),
      h('span', { className: 'muted' }, 'Новая задача появится здесь.'));
  }

  // Форма новой задачи.
  add() {
    const wasList = !this.inside();
    if (!this.wide.matches) this.open = null;
    this.adding = true;
    this.enter(wasList);
    this.focus('new:to');
  }

  // Закрывает с недописанным комментарием: он уходит вместе с отметкой. Вместо вопроса «точно?» кнопка «Вернуть».
  toggle(x) {
    const f = this.forms.get(x.id);
    if (f && differ(f, f.from).length) {
      f.error = 'Сначала сохрани правку или отмени её.';
      this.go(x.id);
      this.root.querySelector('.s-form .alert').scrollIntoView({ block: 'nearest' });
      return;
    }
    const now = performance.now(); // двойной щелчок: на месте закрытой уже стоит соседняя, её не трогаем
    if (now - (this.toggled || -1e9) < 600) return;
    if (!this.say(x)) return;
    this.toggled = now;
    this.forms.delete(x.id);
    const closing = x.col !== 'done';
    const rest = groups(this.board.items());
    const at = rest.findIndex((i) => i.id === x.id);
    const mine = this.open === x.id;
    if (!this.act({ op: closing ? 'close' : 'open', item: x.id })) return;
    this.toast.hidden = true;
    if (!closing) return;
    const near = (rest[at + 1] || rest[at - 1] || {}).id || null;
    if (mine && !this.wide.matches) this.back();
    else if (mine) { // дальше открыта соседняя
      this.open = near;
      this.auto = true;
      this.draw();
    }
    if (document.activeElement === document.body) this.focus(`head:${near}`); // с клавиатуры: место в списке не теряется
    this.offer(`Закрыто: ${x.text}`, () => {
      if (mine && this.wide.matches) this.open = x.id;
      this.act({ op: 'open', item: x.id });
    });
  }

  // Плашка внизу на несколько секунд с кнопкой «Вернуть».
  offer(text, undo) {
    clearTimeout(this.timer);
    this.toast.replaceChildren(h('span', {}, text), h('button', { type: 'button', onclick: () => { this.toast.hidden = true; undo(); } }, 'Вернуть'));
    this.toast.hidden = false;
    const hide = () => { // пока на плашке курсор или фокус, не убираем
      if (this.toast.matches(':hover, :focus-within')) this.timer = setTimeout(hide, 2000);
      else this.toast.hidden = true;
    };
    this.timer = setTimeout(hide, 8000);
  }

  row(x, me, on) {
    const done = x.col === 'done';
    const verb = done ? 'Вернуть в список' : 'Закрыть задачу';
    return h('article', { className: `s-item${on ? ' on' : ''}${done ? ' done' : ''}`, 'data-item': x.id },
      h('button', { type: 'button', className: 's-check', 'data-key': `check:${x.id}`, title: verb, 'aria-label': `${verb}: ${x.text}`, onclick: () => this.toggle(x) }, icon('check')),
      h('button', { type: 'button', className: 's-head', 'data-key': `head:${x.id}`, 'aria-current': on && 'true', onclick: () => this.go(x.id) },
        h('span', { className: 's-to' }, x.to || 'Кому не указано'),
        h('span', { className: 's-meta' },
          this.marks(x, me)),
        h('span', { className: 's-text' }, x.text)));
  }

  // Выбранная задача: кому, что, описание, документы, комментарии.
  pane(x) {
    const done = x.col === 'done';
    const tool = (key, name, label, onclick) => h('button', { type: 'button', className: 's-tool', 'data-key': `${key}:${x.id}`, title: label, 'aria-label': label, onclick }, icon(name));
    return h('section', { className: 's-pane', 'aria-label': x.text },
      this.backButton(),
      h('header', { className: 's-bar' }, avatar(x.to || '?'),
        h('div', { className: 's-whom' }, h('b', {}, x.to || 'Кому не указано'), h('span', {}, kindOf(x).name)),
        h('div', { className: 's-tools' },
          tool('edit', 'edit', 'Изменить', () => {
            this.forms.set(x.id, { ...asForm(x), from: asForm(x) });
            this.draw();
            this.focus(`${x.id}:text`);
          }),
          tool('del', 'trash', 'Удалить', () => {
            if (!confirm(`Удалить «${x.text.slice(0, 80)}»?`)) return;
            this.drafts.delete(x.id);
            this.act({ op: 'del', item: x.id });
          }),
          h('button', { type: 'button', className: done ? 'small' : 'small primary', 'data-key': `close:${x.id}`, onclick: () => this.toggle(x) }, !done && icon('check'), done ? 'Вернуть' : 'Закрыть'))),
      h('div', { className: 's-body', 'data-scroll': `pane:${x.id}` },
        h('h2', { className: 's-title' }, x.text),
        h('p', { className: 's-when' }, done && x.closed ? `Закрыто: ${x.closed.by}, ${when(x.closed.at)}` : `${x.by}, ${when(x.at)}`),
        x.about && h('div', { className: 's-about' }, linked(x.about)),
        x.links.length > 0 && h('div', { className: 's-docs' }, x.links.map((u) => this.doc(u))),
        this.comments(x)),
      this.reply(x, kindOf(x).say));
  }

  doc(url) {
    const { name, ext, from } = linkInfo(url);
    return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: url },
      h('span', { className: 's-ext', 'data-ext': ext.slice(0, 3) }, ext || icon('link')),
      h('span', { className: 's-file' }, h('b', {}, name), h('span', {}, from)), icon('out'));
  }

  // Одна форма на новую задачу (id 'new', x нет) и на правку.
  form(id, x) {
    if (!this.forms.has(id)) {
      this.forms.set(id, { ...EMPTY, from: EMPTY });
    }
    const f = this.forms.get(id);
    const names = KINDS[f.kind];
    const close = () => {
      this.forms.delete(id);
      if (x) return;
      if (this.wide.matches) this.adding = false;
      else this.back();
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
        if (clash.length && !confirm(`Пока ты правил, это уже поменяли: «${clash.map((k) => (k === 'kind' ? KINDS[now.kind].name : now[k])).join('. ')}». Заменить твоим?`)) return;
        op = { op: 'edit', item: id, ...Object.fromEntries(mine.map((k) => [k, got[k]])) };
        if (!mine.length) {
          close();
          return this.draw();
        }
      }
      const done = this.act(op);
      if (done) {
        close();
        if (!x && this.wide.matches) {
          this.open = done.id;
          this.auto = false;
        }
      }
      this.draw();
    };
    const field = (key, label, tag, props) => h('label', { className: 'field' }, h('span', { className: 'label' }, label),
      h(tag, { ...props, 'data-key': `${id}:${key}`, value: f[key], oninput: (e) => { f[key] = e.target.value; } }));
    return h('form', { className: 's-pane s-form', onsubmit: save, noValidate: true, 'aria-label': x ? 'Правка задачи' : 'Новая задача' },
      this.backButton(),
      h('div', { className: 's-body', 'data-scroll': `form:${id}` },
        h('h2', { className: 's-title' }, x ? 'Правка задачи' : 'Новая задача'),
        h('div', { className: 'seg', role: 'radiogroup', 'aria-label': 'Что сделать' }, Object.entries(KINDS).map(([kind, { name }]) =>
          h('label', {}, h('input', { type: 'radio', name: `kind-${id}`, 'data-key': `${id}:${kind}`, checked: f.kind === kind, onchange: () => { f.kind = kind; f.error = ''; this.draw(); } }), h('span', {}, name)))),
        field('to', names.to, 'input', { maxLength: LINE, autocomplete: 'off' }),
        field('text', names.text, 'input', { maxLength: LINE, autocomplete: 'off' }),
        field('about', 'Описание', 'textarea', { rows: 4, maxLength: MAX }),
        field('links', 'Ссылки на документы, каждая с новой строки', 'textarea', { rows: 2, maxLength: 20000 }),
        f.error && h('div', { className: 'alert error', role: 'alert' }, f.error),
        h('div', { className: 's-acts' },
          h('button', { className: 'primary', 'data-key': `${id}:save` }, x ? 'Сохранить' : 'Добавить'),
          h('button', { type: 'button', className: 'ghost', 'data-key': `${id}:cancel`, onclick: () => { close(); this.draw(); } }, 'Отмена'))));
  }
}
