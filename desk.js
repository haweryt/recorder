// Общее у «Задач» и «Вопросов»: слева список, справа открытое. На телефоне сначала список, нажал на строку,
// открылось одно, «назад» возвращает к списку. Комментарии, подпись «кто ты» и сообщения о связи тоже общие.
import { avatar, h, icon, linked, when } from './dom.js';

export const MAX = 4000;
const NOTES = 'recorder.notes';

// Перерисовать, не сбив курсор, набранный текст и прокрутку.
function paint(root, nodes) {
  const a = document.activeElement;
  const key = a && root.contains(a) ? a.dataset.key : null;
  const sel = key && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
  // кто читал конец переписки, остаётся в конце и после нового комментария
  const end = (x) => x.matches('.s-body') && x.scrollTop > 0 && x.scrollHeight - x.clientHeight - x.scrollTop < 4;
  const tops = new Map([...root.querySelectorAll('[data-scroll]')].map((x) => [x.dataset.scroll, end(x) ? 1e9 : x.scrollTop]));
  const list = nodes.flat().filter(Boolean);
  const box = document.createElement('div');
  if (key === 'find') box.append(...list);
  const twin = box.querySelector('[data-key=find]');
  if (twin && twin.value === a.value) paintAround(root, box, a, twin);
  else root.replaceChildren(...list);
  for (const x of root.querySelectorAll('[data-scroll]')) x.scrollTop = tops.get(x.dataset.scroll) || 0;
  if (root.contains(a)) return; // поле не трогали
  const el = key && [...root.querySelectorAll('[data-key]')].find((x) => x.dataset.key === key);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (sel && sel[0] !== null && el.setSelectionRange) el.setSelectionRange(...sel);
}

// То же, но поле, в котором печатают, остаётся на месте, меняется всё вокруг: заменить его значит оборвать слово,
// которое телефон ещё набирает. was и now: одинаковые места старого и нового, keep: поле, twin: его новая копия.
function paintAround(was, now, keep, twin) {
  const stay = [...was.childNodes].find((n) => n.contains(keep));
  for (const n of [...was.childNodes]) if (n !== stay) n.remove();
  let after = false;
  for (const n of [...now.childNodes]) {
    if (n.contains(twin)) after = true;
    else if (after) was.append(n);
    else was.insertBefore(n, stay);
  }
  if (stay === keep) return;
  const next = [...now.childNodes].find((n) => n.contains(twin));
  stay.className = next.className; // ширина могла смениться
  paintAround(stay, next, keep, twin);
}

// Наследник даёт: name (слово на кнопке «назад»), op (каким действием уходит комментарий), lost (что сказать, если строка
// пропала под недописанным), rows() все строки, first(rows) что открыть самому на широком экране, screen(rows, me, x)
// список и открытое, при желании kept(), unsent(gone) и read() после того, как «новое» увидели.
export class Desk {
  // me/setMe: кто сидит за этим браузером; openSettings: показать настройки
  constructor({ root, count, board, connected, me, setMe, openSettings }) {
    Object.assign(this, { root, count, board, connected, me, setMe, openSettings });
    this.open = null; // что открыто справа
    this.adding = false; // открыта форма нового
    this.drafts = new Map(); // недописанные комментарии: строка -> текст (список перерисовывается сам)
    this.auto = false; // открыто не человеком: на телефоне вместо этого показываем список
    this.at = 0; // где стоял список на телефоне, когда из него ушли
    this.wide = matchMedia('(min-width: 820px) and (min-height: 500px)'); // хватает ли места на обе половины (то же условие в styles.css)
    this.wide.addEventListener('change', () => this.turn());
    // «новое» снимается, когда человек это увидел: вернулся в окно или докрутил до конца
    window.addEventListener('focus', () => this.look());
    document.addEventListener('scroll', () => this.look(), { capture: true, passive: true });
    // на телефоне «назад» возвращает к списку, а не уводит со страницы
    window.addEventListener('popstate', () => {
      if (this.root.hidden || this.wide.matches || !this.inside()) return;
      this.leave();
    });
    board.addEventListener('change', () => this.draw());
    window.addEventListener('storage', (e) => {
      if (!e.key || e.key.startsWith('recorder.')) this.draw();
    });
  }

  inside() {
    return !!(this.open || this.adding);
  }

  // Недописанное в открытом: сам человек его не закрывал, на узком экране не прячем.
  kept() {
    return !!this.drafts.get(this.open);
  }

  // Недописанное к пропавшим строкам: забыть и вернуть тексты.
  unsent(gone) {
    const lost = [];
    for (const [id, text] of this.drafts) {
      if (!gone(id)) continue;
      this.drafts.delete(id);
      if (text.trim()) lost.push(text.trim());
    }
    return lost;
  }

  // Строки больше нет, а в ней осталось недописанное: текст человека не выбрасываем.
  rescue(items) {
    const lost = this.unsent((id) => !items.some((x) => x.id === id));
    if (lost.length) this.setNotes([...this.notes, ...lost.map((t) => `${this.lost}: ${t}`)]);
    return lost.length > 0;
  }

  read() {
    this.root.querySelector('.on .dot')?.remove();
  }

  // Что не ушло, держим до «Убрать», и после перезагрузки тоже: там текст человека.
  get notes() {
    return this.board.unsaved || this.board.read(NOTES, []);
  }

  setNotes(list) {
    try {
      this.board.write(NOTES, list);
      this.board.unsaved = null;
    } catch {
      this.board.unsaved = list; // хранилище полно: хотя бы на этой странице
    }
    this.board.changed(); // заметки видны на обеих вкладках
  }

  note(text) {
    this.setNotes([...this.notes, text]);
  }

  people() {
    return this.board.state.people || [];
  }

  // Беда одной вкладки не должна останавливать страницу: запись экрана живёт здесь же.
  draw() {
    try {
      this.redraw();
    } catch (e) {
      console.error(e);
      this.root.replaceChildren(h('div', { className: 'alert error' }, `Вкладка не открылась: ${e.message}`));
    }
  }

  redraw() {
    const me = this.me();
    const live = me && this.connected() && this.people().length > 0;
    const items = live ? this.rows() : [];
    if (live && this.rescue(items)) return; // перерисовала сама
    let x = items.find((i) => i.id === this.open);
    if (!x && this.wide.matches && items.length) { // справа всегда что-то открыто; выбор закреплён, новое сверху его не сдвинет
      x = this.first(items);
      this.open = x ? x.id : null;
      this.auto = true;
    }
    paint(this.root, this.view(items, me, x));
    this.item = x;
    this.look();
    const shown = x && !this.adding ? `${x.id}|${x.kind}|${x.col || x.status}` : '';
    if (shown !== this.shown && this.wide.matches) { // выбор перешёл на другую строку: она должна быть видна в списке
      const on = this.root.querySelector('.on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    }
    this.shown = shown;
    if (!this.toEnd) return;
    this.toEnd = false; // свой новый комментарий должен быть виден
    const body = this.root.querySelector('.s-body');
    if (body) body.scrollTop = body.scrollHeight;
  }

  // Вкладку открыли: пока она была скрыта, ответы не считались прочитанными.
  show() {
    if (!this.wide.matches && this.inside()) this.step();
    this.draw();
  }

  // Прочитано, если окно перед глазами и конец переписки виден. Иначе точка «новое» остаётся.
  look() {
    const x = this.item;
    const me = this.me();
    if (!x || !me || this.root.hidden || !document.hasFocus() || !this.board.fresh(x, me)) return;
    const pane = this.root.querySelector('.s-pane:not(.s-form) .s-body');
    if (!pane) return;
    const last = [...pane.querySelectorAll('.msg')].pop() || pane.querySelector('.s-title');
    const floor = this.wide.matches ? pane.getBoundingClientRect().bottom : window.innerHeight;
    if (last.getBoundingClientRect().bottom > floor + 2) return;
    this.board.markSeen(x);
    if (!this.board.fresh(x, me)) this.read(); // хранилище полно: отметка не легла, точка остаётся
  }

  // Окно стало узким или широким (повернули телефон).
  turn() {
    if (!this.wide.matches) {
      if (this.auto && !this.adding && !this.kept()) this.open = null;
      if (this.inside() && !this.root.hidden) this.step();
    }
    this.draw();
  }

  // Запись в истории, чтобы «назад» вело к списку, а не со страницы.
  step() {
    if (!history.state || !history.state.task) history.pushState({ task: true }, '');
  }

  // Открыть строку.
  go(id) {
    const wasList = !this.inside();
    this.open = id;
    this.auto = false;
    this.adding = false;
    this.enter(wasList);
  }

  // На телефоне открытое занимает весь экран: место в списке запомнили, показываем с самого верха.
  enter(wasList) {
    if (!this.wide.matches) {
      if (wasList) this.at = window.scrollY;
      this.step();
      window.scrollTo(0, 0); // до перерисовки: look() мерит, что видно, уже от верха
    }
    this.draw();
  }

  leave() {
    this.open = null;
    this.adding = false;
    this.draw();
    window.scrollTo(0, this.at);
  }

  // На телефоне: назад к списку.
  back() {
    if (history.state && history.state.task) history.back();
    this.leave();
  }

  focus(key) {
    const el = [...this.root.querySelectorAll('[data-key]')].find((x) => x.dataset.key === key);
    if (el) el.focus({ preventScroll: true });
  }

  act(op) {
    const me = this.me();
    if (!me) return null; // без имени Мак не примет, и очередь встала бы навсегда
    try {
      return this.board.push(me, op);
    } catch (e) {
      this.note(`Браузер не дал сохранить: ${e.message}`);
      return null;
    }
  }

  // Комментарий из поля. Не дал браузер сохранить: текст остаётся в поле.
  say(x) {
    const text = (this.drafts.get(x.id) || '').trim();
    if (!text) return true;
    this.drafts.delete(x.id);
    this.toEnd = this.open === x.id;
    if (this.act({ op: this.op, item: x.id, text })) return true;
    this.toEnd = false;
    this.drafts.set(x.id, text);
    this.draw();
    return false;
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
    return out.length ? [h('div', { className: 's-notes' }, out)] : out;
  }

  view(items, me, x) {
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
        h('div', { className: 'row' }, people.map((p) => h('button', { type: 'button', 'data-me': p.name, onclick: () => { this.setMe(p.name); this.board.changed(); } }, p.name))))];
    }
    return [...this.banner(), ...this.screen(items, me, x)];
  }

  setCount(n) {
    this.count.textContent = n;
    this.count.hidden = !n;
  }

  whoami(me) {
    return h('p', { className: 'muted small me' }, `Ты здесь: ${me}. `,
      h('button', { type: 'button', className: 'link small', onclick: () => { this.setMe(''); this.board.changed(); } }, 'Сменить'));
  }

  backButton() {
    return !this.wide.matches && h('button', { type: 'button', className: 'link s-back', 'data-key': 'back', onclick: () => this.back() }, icon('back'), this.name);
  }

  // Пометки справа в строке списка: ждёт отправки, сколько комментариев, новое.
  marks(x, me) {
    return [
      x.waiting && this.board.problem === 'off' && h('span', {}, 'ждёт Мак'),
      x.msgs.length > 0 && h('span', { className: 's-msgs', title: 'Комментарии' }, icon('chat'), x.msgs.length),
      this.board.fresh(x, me) && h('i', { className: 'dot', title: 'Новое' })];
  }

  comments(x) {
    const off = this.board.problem === 'off';
    return [x.msgs.length > 0 && h('h3', { className: 's-sub' }, 'Комментарии'),
      x.msgs.map((m) => h('div', { className: 'msg' }, avatar(m.by, true),
        h('div', {}, h('b', {}, m.by), h('time', {}, when(m.at)),
          m.waiting && off && h('span', { className: 'wait' }, ' уйдёт, когда Мак включится'), h('div', { className: 'msg-text' }, linked(m.text)))))];
  }

  reply(x, hint) {
    return h('form', { className: 'reply', onsubmit: (e) => { e.preventDefault(); this.say(x); } },
      h('textarea', {
        rows: 1, placeholder: hint, 'aria-label': hint, maxLength: MAX, 'data-key': `re:${x.id}`, value: this.drafts.get(x.id) || '',
        oninput: (e) => this.drafts.set(x.id, e.target.value),
        onkeydown: (e) => { // Enter отправляет, Shift+Enter переносит строку
          if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          e.target.form.requestSubmit();
        },
      }), h('button', { 'data-key': `say:${x.id}`, title: 'Написать', 'aria-label': 'Написать' }, icon('up')));
  }
}
