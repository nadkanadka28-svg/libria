/* LIBRIA – Service Worker: macht die App offline nutzbar */
const SHELL = 'lf-shell-v5';
const LIBS = 'lf-libs-v1';

const SHELL_FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/storage.js', 'js/text.js', 'js/importers.js', 'js/dict.js', 'js/translate.js', 'js/sense.js', 'js/sync.js', 'js/cards.js',
  'js/tts.js', 'js/reader.js', 'js/pdfview.js', 'js/app.js',
  'icons/icon-192.png', 'icons/icon-512.png'
];
const LIB_FILES = [
  'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const s = await caches.open(SHELL);
    await s.addAll(SHELL_FILES);
    const l = await caches.open(LIBS);
    for (const u of LIB_FILES) {
      try { if (!(await l.match(u))) await l.add(new Request(u, { mode: 'cors' })); } catch (err) { /* später erneut */ }
    }
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keep = [SHELL, LIBS, 'lf-dict-v2'];
    for (const k of await caches.keys()) if (!keep.includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Bibliotheken vom CDN: aus dem Speicher, sonst laden und merken
  if (url.hostname === 'cdnjs.cloudflare.com') {
    e.respondWith((async () => {
      const l = await caches.open(LIBS);
      const hit = await l.match(req.url);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) l.put(req.url, res.clone());
      return res;
    })());
    return;
  }

  if (url.origin !== self.location.origin) return;     // Übersetzungsdienste usw. direkt
  if (url.pathname.includes('/dict/')) return;           // Wörterbuch verwaltet die App selbst

  // App-Dateien: online die neueste Version, offline aus dem Speicher
  e.respondWith((async () => {
    const s = await caches.open(SHELL);
    try {
      const res = await fetch(req);
      if (res.ok) s.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await s.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return s.match('index.html');
      throw err;
    }
  })());
});
