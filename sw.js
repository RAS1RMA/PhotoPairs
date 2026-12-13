// Service Worker: Programmdateien zwischenspeichern, damit das Spiel offline startet.
// Bei jeder neuen Version VERSION erhöhen. Fotos liegen nicht hier, sondern in der Datenbank.
const PREFIX = 'photopairs-';
const VERSION = `${PREFIX}v0.6.0`;
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/game.js', 'js/photos.js',
  'js/config.js', 'js/merge.js', 'js/zip.js', 'js/backup.js', 'js/dropbox.js', 'js/sync.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
// Nur eigene alte Zwischenspeicher löschen: Unter derselben Adresse können andere Programme liegen.
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Erst Netz (frische Version), sonst Zwischenspeicher.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok && !url.search) { // Adresse mit Anmeldecode nicht aufheben
          const copy = res.clone();
          e.waitUntil(caches.open(VERSION).then((c) => c.put(e.request, copy)));
        }
        return res;
      })
      .catch(async () => {
        const cache = await caches.open(VERSION);
        return (await cache.match(e.request, { ignoreSearch: true }))
          || (e.request.mode === 'navigate' && await cache.match('./')) || Response.error();
      })
  );
});
