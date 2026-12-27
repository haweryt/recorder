// Мелочи для сборки страницы: узлы без innerHTML (текст людей никогда не становится разметкой),
// ссылки в тексте, дата словами.

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'role') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

// Нажали мимо окна: закрыть. Поля самого окна не «мимо», и выделение, начатое внутри, тоже.
export function closeOutside(dialog) {
  dialog.addEventListener('pointerdown', (e) => {
    const r = dialog.getBoundingClientRect();
    if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
  });
}

// Текст с нажимаемыми ссылками: [строка | {href, text}]. Только http(s).
export function splitLinks(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"«»]+/g)) {
    let url = m[0].replace(/[.,;:!?…]+$/, '');
    // скобка в конце чужая, если внутри ссылки нет открывающей: «(см. https://a.b/c)»
    while (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1).replace(/[.,;:!?…]+$/, '');
    if (!/^https?:\/\/[^/]/.test(url)) continue;
    if (m.index > at) out.push(text.slice(at, m.index));
    const shown = url.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/$/, '');
    out.push({ href: url, text: shown.length > 60 ? `${shown.slice(0, 57)}…` : shown });
    at = m.index + url.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function linked(text) {
  return splitLinks(text).map((p) =>
    typeof p === 'string' ? p : h('a', { href: p.href, target: '_blank', rel: 'noopener noreferrer', title: p.href }, p.text));
}

// Как назвать ссылку: {name, ext, from}. У файла имя без расширения, у прочего адрес покороче.
export function linkInfo(url) {
  const plain = { name: url.replace(/^https?:\/\/(?:www\.)?/, '').slice(0, 60), ext: '', from: '' };
  try {
    const u = new URL(url);
    const path = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const from = u.hostname === 'github.com' && path.length > 1 ? `GitHub, ${path[1]}` : u.hostname.replace(/^www\./, '');
    const file = /^(.+)\.([a-z0-9]{2,5})$/i.exec(path.pop() || '');
    return file ? { name: file[1], ext: file[2].toLowerCase(), from } : { ...plain, from };
  } catch {
    return plain; // кривой адрес: показываем как есть
  }
}

// Значки одной толщины, рисуются цветом текста рядом.
const ICONS = {
  send: 'M21 3 3 10.5l7 3 3 7L21 3ZM10 13.5 21 3',
  ask: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM9.7 9.6a2.4 2.4 0 1 1 3.5 2.1c-.8.4-1.2.9-1.2 1.7M12 16.4h.01',
  chat: 'M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.3 0-2.5-.3-3.6-.9L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5Z',
  plus: 'M12 5v14M5 12h14',
  check: 'M5.5 12.5l4.3 4.3L18.5 8',
  edit: 'M4 20l.9-4L16.2 4.7a1.8 1.8 0 0 1 2.6 0l.5.5a1.8 1.8 0 0 1 0 2.6L8 19.1 4 20Z',
  trash: 'M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7',
  back: 'M15 5l-7 7 7 7',
  fold: 'M9 6l6 6-6 6',
  out: 'M8 16l8-8M9.5 8H16v6.5',
  up: 'M12 19V5.5M6 11.5l6-6 6 6',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]);
  svg.append(p);
  return svg;
}

// Кружок с буквами имени. Цвет у имени всегда один и тот же.
export function avatar(name, small) {
  const words = name.split(/[,(]/)[0].match(/[\p{L}\p{N}]+/gu) || ['?'];
  const letters = [words[0], words.length > 1 ? words[words.length - 1] : ''].map((w) => w.slice(0, 1)).join('');
  const sum = [...name].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 997, 7);
  return h('span', { className: `ava${small ? ' small' : ''}`, 'aria-hidden': 'true', style: `--h: ${(sum % 9) * 40 + 15}` }, letters.toUpperCase());
}

export function when(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86400000);
  if (days === 0) return `сегодня ${time}`;
  if (days === 1) return `вчера ${time}`;
  const year = d.getFullYear() === now.getFullYear() ? '' : `.${d.getFullYear()}`;
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}${year} ${time}`;
}
