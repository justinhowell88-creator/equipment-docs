// Offline support: keeps the app's own files on the phone so it opens with no signal.
// Bump VERSION whenever any app file changes.
const VERSION = 'v14';
const CACHE = 'equipdocs-' + VERSION;
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'js/app.js', 'js/db.js', 'js/ai.js', 'js/pdf.js', 'js/ocr.js', 'js/airports.js',
  'vendor/jspdf.umd.min.js', 'vendor/zxing-library-0.23.0.min.js', 'vendor/qrcode-generator-1.4.4.js', 'vendor/anthropic-sdk-1.14.0.mjs', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('equipdocs-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// App files: try the network first so updates show up right away; fall back to the saved copy offline.
// Big vendor files (text reader, PDF, barcode): use the saved copy first.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // AI calls go straight to the network
  const vendor = url.pathname.includes('/vendor/') || url.pathname.includes('/icons/');
  const save = (res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return res; };
  if (vendor) {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then(save)));
  } else {
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(save)
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))));
  }
});
