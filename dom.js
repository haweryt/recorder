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
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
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

// Как назвать ссылку: у файла его имя, у прочего адрес покороче.
export function linkName(url) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    if (/\.[a-z0-9]{2,5}$/i.test(last)) return last;
  } catch {
    /* кривой адрес: показываем как есть */
  }
  return url.replace(/^https?:\/\/(?:www\.)?/, '').slice(0, 60);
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
