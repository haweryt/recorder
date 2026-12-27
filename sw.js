// Офлайн-оболочка: сначала сеть (всегда свежий код), при её отсутствии кэш.
const CACHE = 'recorder-v7';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'session.js', 'store.js', 'opfs-worker.js',
  'meters.js', 'uploader.js', 'dom.js', 'board.js', 'desk.js', 'todo.js', 'questions.js', 'shared.js', 'textclean.js', 'transcriber.js', 'mp4.js', 'vendor/mediabunny.min.js', 'asr-worker.js', 'vendor/transformers.min.js',
  'icon.svg', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  // no-cache: спросить у сервера, не новее ли там; иначе новая версия приходила бы с опозданием на 10 минут
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return r;
  }).catch(() => caches.match(e.request)));
});
