// Вкладка «Записи», верхняя часть: всё, что прислали на Мак оба. Видео играет прямо здесь.
import { h, when } from './dom.js';

const CACHE = 'recorder.shared';
const BUSY = { receiving: 'ещё отправляется', queued: 'в очереди на обработку', processing: 'Мак обрабатывает' };

function length(ms) {
  const s = Math.round(ms / 1000);
  if (!s) return '';
  if (s < 60) return `${s} с`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${m % 60} мин`;
}

export class Shared {
  constructor({ root, dialog, rx, save }) {
    Object.assign(this, { root, dialog, rx, save });
    this.problem = '';
    this.loading = null;
    dialog.addEventListener('close', () => dialog.replaceChildren()); // закрыли: видео не играет дальше
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  }

  get list() {
    try {
      return JSON.parse(localStorage.getItem(CACHE)) || [];
    } catch {
      return [];
    }
  }

  get busy() {
    return this.list.some((r) => BUSY[r.state]);
  }

  refresh() {
    this.loading = this.loading || this.load().finally(() => { this.loading = null; });
    return this.loading;
  }

  async load() {
    const rx = this.rx();
    if (rx) {
      try {
        const list = await rx.recordings();
        this.problem = '';
        localStorage.setItem(CACHE, JSON.stringify(list));
      } catch (e) {
        this.problem = e.kind === 'off' ? 'Мак сейчас не отвечает. Смотреть записи можно, когда он включён.'
          : e.kind === 'old' ? 'На Маке ещё старая версия приёмника, общий список он пока не отдаёт.'
          : `Список не обновился: ${e.message}`;
      }
    }
    this.draw();
  }

  draw() {
    if (!this.rx()) {
      this.root.replaceChildren();
      return;
    }
    const list = this.list;
    this.root.replaceChildren(...[
      this.problem && h('div', { className: 'alert warn' }, this.problem),
      h('section', { className: 'card grp' }, h('h2', {}, 'Все записи ', h('small', {}, 'общие, лежат на Маке')),
        list.length ? list.map((r) => this.row(r)) : h('p', { className: 'muted empty' }, 'Пока ничего не прислано.')),
    ].filter(Boolean));
  }

  row(r) {
    const has = r.downloads || {};
    const note = h('div', { className: 'small muted note' }, r.state === 'error' ? 'Обработка не удалась' : BUSY[r.state] || '');
    const button = (label, on) => h('button', {
      type: 'button', className: 'ghost small', disabled: !!this.problem,
      onclick: async (e) => {
        e.target.disabled = true;
        note.textContent = 'Открываю…';
        try {
          await on();
          note.textContent = '';
        } catch (err) {
          note.textContent = `Не открылось: ${err.message}`;
        }
        e.target.disabled = false;
      },
    }, label);
    return h('div', { className: 'sent', 'data-shared': r.id },
      h('div', {}, h('div', { className: 't-title' }, r.title || 'Без названия'),
        h('div', { className: 'muted small' }, [r.who, when(r.startedAt), length(r.durationMs)].filter(Boolean).join(', ')), note),
      h('div', { className: 'row' },
        has.video && button(/\.m4a$/.test(has.video.name) ? 'Слушать' : 'Смотреть видео', () => this.play(r)),
        has.text && button('Расшифровка', () => this.read(r, has.text.name))));
  }

  show(r, ...kids) {
    this.dialog.replaceChildren(h('div', { className: 'dlg-head' }, h('h2', {}, r.title || `${r.who || 'Запись'}, ${when(r.startedAt)}`),
      h('button', { type: 'button', className: 'ghost small', onclick: () => this.dialog.close() }, 'Закрыть')), ...kids);
    if (!this.dialog.open) this.dialog.showModal();
  }

  async play(r) {
    const url = await this.rx().videoUrl(r.id);
    const fail = h('p', { className: 'error-text', hidden: true }, 'Видео не открылось. Закрой это окно и нажми ещё раз.');
    const v = h('video', { controls: true, autoplay: true, playsInline: true, preload: 'metadata', onerror: () => { fail.hidden = false; } });
    v.src = url;
    this.show(r, v, fail);
  }

  async read(r, name) {
    const text = await this.rx().text(r.id);
    this.show(r, h('div', { className: 'row' }, h('button', {
      type: 'button', className: 'ghost small', onclick: () => this.save(new Blob([text], { type: 'text/markdown;charset=utf-8' }), name),
    }, 'Скачать')), h('pre', { className: 'text' }, text));
  }
}
