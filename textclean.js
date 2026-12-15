// Те же правила, что у расшифровки на Маке (mac/transcribe.py, mac/process.py), для расшифровки
// прямо в браузере: резка звука по паузам, пропуск тишины, чистка выдумок и повторов, скрытие
// доступов, формат текста «[чч:мм:сс] Говорящий: текст». Меняя здесь, поменяйте и там.

export const RATE = 16000;
export const LANGS = ['fr', 'en', 'ru', 'pl']; // как languages в var/config.json на Маке
const STEP = RATE / 10; // кусок 0,1 с
const CHUNK_S = 20;
const CHUNK_MIN_S = 4;
const PAUSE_MIN_S = 0.4;
const QUIET_DB = -50;
const SPEECH_MIN_S = 0.3;
const GAP_S = 180;
const MERGE_GAP_S = 2.0;
const MERGE_MAX_CHARS = 600;
const LOOP_UNIT = 12;
const LOOP_MIN = 4;
const LOOP_WORDS = 10;
export const LOOP_MARK = '[распознаватель зациклился, часть речи здесь потеряна]';
export const MASK = '[скрыто]';

// ---------- звук ----------

// Средняя мощность каждого куска 0,1 с в шкале 16-битного звука (как в Python).
export function power(samples) {
  const out = [];
  for (let i = 0; i < samples.length; i += STEP) {
    const end = Math.min(samples.length, i + STEP);
    let s = 0;
    for (let j = i; j < end; j++) {
      const x = samples[j] * 32768;
      s += x * x;
    }
    out.push(end > i ? s / (end - i) : 0);
  }
  return out;
}

const THR = (32768 * 10 ** (QUIET_DB / 20)) ** 2;

export function pauses(pw) {
  const out = [];
  let run = 0;
  pw.forEach((x, j) => {
    if (x <= THR) run += 1;
    else {
      if (run) out.push([j - run, run]);
      run = 0;
    }
  });
  if (run) out.push([pw.length - run, run]);
  return out;
}

// Куски [начало, конец) в отсчётах: от CHUNK_MIN_S до CHUNK_S, разрез посередине самой длинной паузы.
export function chunks(n, pw) {
  const gaps = pauses(pw).filter(([, k]) => k * 0.1 >= PAUSE_MIN_S);
  const out = [];
  let start = 0;
  while (n - start > CHUNK_S * RATE) {
    const lo = Math.floor((start + CHUNK_MIN_S * RATE) / STEP);
    let hi = Math.floor((start + CHUNK_S * RATE) / STEP);
    const inside = gaps.map(([a, k]) => [k, a + Math.floor(k / 2)]).filter(([, m]) => lo <= m && m <= hi);
    let cut;
    if (inside.length) {
      cut = inside.reduce((b, x) => (x[0] > b[0] || (x[0] === b[0] && x[1] > b[1]) ? x : b))[1];
    } else {
      hi = Math.min(pw.length - 1, hi);
      cut = hi;
      for (let j = lo; j <= hi; j++) if (pw[j] <= pw[cut]) cut = j;
    }
    const end = Math.max(cut * STEP, start + STEP);
    out.push([start, end]);
    start = end;
  }
  const s0 = Math.floor(start / STEP);
  const n0 = Math.floor(n / STEP);
  const tail = gaps
    .map(([a, k]) => [k, a + Math.floor(k / 2)])
    .filter(([k, m]) => s0 + CHUNK_MIN_S * 10 <= m && m <= n0 - CHUNK_MIN_S * 10 && k * 0.1 >= 1.0);
  if (tail.length) {
    const cut = tail.reduce((b, x) => (x[0] > b[0] || (x[0] === b[0] && x[1] > b[1]) ? x : b))[1] * STEP;
    out.push([start, cut]);
    start = cut;
  }
  out.push([start, n]);
  return out;
}

export function hasSpeech(pw, a, b) {
  let loud = 0;
  for (let j = Math.floor(a / STEP); j < Math.ceil(b / STEP) && j < pw.length; j++) if (pw[j] > THR) loud += 1;
  return loud * 0.1 >= SPEECH_MIN_S;
}

// ---------- текст ----------

const JUNK = new RegExp(
  '^(?:(?:субтитры (?:сделал|создавал|делал|подготовил)|редактор субтитров|спасибо за субтитры)(?![\\p{L}\\p{N}_]).*' +
    '|корректор [А-ЯЁ]\\..*|продолжение следует[.!…]*' +
    '|thank(?:s| you) for watching.*|subtitles by.*|please subscribe.*' +
    "|sous-titres? (?:réalisés|par)(?![\\p{L}\\p{N}_]).*|sous-titrage(?![\\p{L}\\p{N}_]).*|merci d['’]avoir regardé.*" +
    '|спасибо за (?:просмотр|внимание)[.!…]*' +
    ')$',
  'iu',
);
const MARKS = /\[[^\]\n]*\]|\((?:музыка|music|смех|laugh\w*|аплодисменты|applause|тишина|silence)[^)\n]*\)/giu;

export function clean(text) {
  const t = text.replace(MARKS, ' ').split(/\s+/).filter(Boolean).join(' ');
  if (!t.replace(/[ .,!?…-]/g, '') || JUNK.test(t)) return '';
  return t;
}

const key = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, '');

// Фраза до LOOP_UNIT слов, повторённая подряд LOOP_MIN+ раз, остаётся один раз с пометкой.
export function unloop(segs) {
  const toks = [];
  segs.forEach((s, i) => s.text.split(/\s+/).filter(Boolean).forEach((w) => toks.push([w, i])));
  const keys = toks.map(([w]) => key(w));
  const idx = [];
  keys.forEach((k, j) => k && idx.push(j));
  const seq = idx.map((j) => keys[j]);
  const keep = toks.map(() => true);
  const marks = new Set();
  const n = seq.length;
  const eq = (a, b, k) => {
    for (let x = 0; x < k; x++) if (seq[a + x] !== seq[b + x]) return false;
    return true;
  };
  let i = 0;
  while (i < n) {
    let best = null;
    for (let k = 1; k <= LOOP_UNIT; k++) {
      if (i + LOOP_MIN * k > n) break;
      let r = 1;
      while (i + (r + 1) * k <= n && eq(i, i + r * k, k)) r += 1;
      if (r >= Math.max(LOOP_MIN, Math.ceil(LOOP_WORDS / k)) && (!best || r * k > best[0] * best[1])) best = [r, k];
    }
    if (!best) {
      i += 1;
      continue;
    }
    const [r, k] = best;
    for (let j = idx[i + k - 1] + 1; j <= idx[i + r * k - 1]; j++) keep[j] = false;
    marks.add(idx[i + k - 1]);
    i += r * k;
  }
  if (!marks.size) return segs;
  const words = segs.map(() => []);
  toks.forEach(([w, si], j) => {
    if (keep[j]) words[si].push(w);
    if (marks.has(j)) words[si].push(LOOP_MARK);
  });
  return segs.flatMap((s, i) => (words[i].length ? [{ ...s, text: words[i].join(' ') }] : []));
}

// ---------- скрытие доступов ----------

const EMAIL = /[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu;
const PHONE = /(?<![\p{L}\p{N}_])(?:\+|00)?\d[\d ()./-]{7,}\d(?![\p{L}\p{N}_])/gu;
const LABELS =
  "pass(?:word|wort)?|mot de passe|mdp|пароль|hasło|pwd|pin|login|identifiant|логин|username|user ?name|" +
  "utilisateur|nom d['’]utilisateur|użytkownik";
const SECRET = new RegExp(`(?<![\\p{L}\\p{N}_])(${LABELS}|token|api[ _-]?key|secret)(?![\\p{L}\\p{N}_])(\\s*[:=]\\s*)(\\S.*)`, 'giu');

export function maskLine(line) {
  return line
    .replace(EMAIL, MASK)
    .replace(SECRET, (_, a, b) => `${a}${b}${MASK}`)
    .replace(PHONE, (m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 9 && !/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(m.trim()) ? MASK : m;
    });
}

// ---------- текст расшифровки ----------

const p2 = (n) => String(n).padStart(2, '0');
export function hms(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor((s % 3600) / 60))}:${p2(s % 60)}`;
}
function short(sec) {
  const s = Math.max(0, Math.floor(sec));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p2(Math.floor((s % 3600) / 60))}:${p2(s % 60)}` : `${p2(Math.floor(s / 60))}:${p2(s % 60)}`;
}

export function paragraphs(items) {
  const out = [];
  const sorted = [...items].sort((a, b) => a.seg.start - b.seg.start || (a.who < b.who ? -1 : a.who > b.who ? 1 : 0));
  for (const { seg, who } of sorted) {
    const last = out[out.length - 1];
    if (last && last.who === who && seg.start - last.end <= MERGE_GAP_S && last.text.length + seg.text.length < MERGE_MAX_CHARS) {
      last.text += ` ${seg.text}`;
      last.end = Math.max(last.end, seg.end);
    } else out.push({ at: seg.start, who, text: seg.text, end: seg.end });
  }
  return out;
}

export function gaps(segs, total) {
  const marks = [];
  let prev = 0;
  for (const s of [...segs].sort((a, b) => a.start - b.start)) {
    if (s.start - prev > GAP_S) marks.push(`${short(prev)}→${short(s.start)}`);
    prev = Math.max(prev, s.end);
  }
  if (total - prev > GAP_S) marks.push(`${short(prev)}→конец ${short(total)}`);
  return marks;
}

function audioNotes(meta) {
  const notes = [];
  const kinds = new Set((meta.tracks || []).map((t) => t.kind));
  if (meta.mode === 'screen' && !kinds.has('system')) notes.push('Системный звук не записан: голосов собеседников в записи нет.');
  if (!kinds.has('mic')) notes.push('Микрофон не записан.');
  for (const e of meta.events || []) {
    const at = short((e.atMs || 0) / 1000);
    if (e.type === 'mic-lost') notes.push(`${at} микрофон пропал`);
    else if (e.type === 'mic-reconnected') notes.push(`${at} микрофон подключился снова`);
    else if (e.type === 'system-audio-ended') notes.push(`${at} захват системного звука прекратился, дальше собеседников нет`);
  }
  if (meta.state === 'interrupted') notes.push('Запись оборвалась (браузер закрылся), сохранено всё до обрыва.');
  for (const p of meta.pauses || []) {
    notes.push(`${short((p.atMs || 0) / 1000)} пауза в записи${p.wallMs ? ` на ${short(p.wallMs / 1000)}` : ''}`);
  }
  return notes;
}

// items: [{seg: {start, end, text}, who}]; total: длительность записи, с.
export function transcriptMd({ name, meta, items, total, model }) {
  const started = (meta.startedAt || '').slice(0, 19).replace('T', ' ');
  const speaker = meta.speaker || 'Я';
  const what = (meta.tracks || []).some((t) => t.kind === 'video') ? 'экрана и звука' : 'звука';
  const seen = [...new Set(items.map((x) => x.seg.lang).filter(Boolean))];
  const lang =
    meta.language && meta.language !== 'auto'
      ? `Язык задан: ${meta.language}.`
      : seen.length
        ? `Языки по кускам: ${seen.join(', ')}.`
        : 'Язык: определялся у каждого куска.';
  const head = [
    `# ${name}`,
    '',
    `Запись ${what} рекордером, начало ${started} (${meta.timeZone || ''}), длительность ${hms(total)}, ` +
      `дорожки: микрофон = ${speaker}, система = собеседники. ${lang} Расшифровано в браузере на этом компьютере ` +
      `(${model}); кадров и текста с экрана здесь нет, их делает Мак. Расшифровка машинная, слова и имена могут быть неточны.`,
  ];
  const g = gaps(items.map((x) => x.seg), total);
  head.push(`Пропуски: ${g.length ? g.join(', ') : 'нет'} (больше 3 минут без реплик: пауза или кусок записи без речи)`);
  const notes = audioNotes(meta);
  if (notes.length) head.push(`Звук: ${notes.join('; ')}.`);
  if (!items.length) head.push('Речи в записи не распознано.');
  const body = paragraphs(items).map((p) => `[${hms(p.at)}] ${p.who}: ${maskLine(p.text)}`);
  return `${head.join('\n')}\n\n${body.join('\n\n')}\n`;
}
