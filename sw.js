// Service Worker: Programmdateien zwischenspeichern, damit das Spiel offline startet.
// Bei jeder neuen Version VERSION erhöhen. Fotos liegen nicht hier, sondern in der Datenbank.
const PREFIX = 'photopairs-';
const VERSION = `${PREFIX}v0.6.1`;
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/game.js', 'js/photos.js',
  'js/config.js', 'js/merge.js', 'js/zip.js', 'js/backup.js', 'js/dropbox.js', 'js/sync.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

// Jede Datei frisch holen und prüfen: GitHub hat schon einmal leere Dateien ausgeliefert.
// Fehlt etwas, schlägt die Installation fehl, und die bisherige Version läuft einfach weiter.
async function load(file) {
  const res = await fetch(new Request(file, { cache: 'reload' }));
  if (!res.ok || !(await res.clone().blob()).size) throw new Error(`${file} ist unvollständig`);
  return [file, res];
}
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const files = await Promise.all(FILES.map(load));
    const cache = await caches.open(VERSION);
    await Promise.all(files.map(([file, res]) => cache.put(file, res)));
    await self.skipWaiting();
  })());
});
// Nur eigene alte Zwischenspeicher löschen: Unter derselben Adresse können andere Programme liegen.
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Erst die geprüfte, gespeicherte Version, sonst das Netz. Eine neue Version kommt nur als Ganzes über „install“.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const saved = await cache.match(e.request, { ignoreSearch: true });
    if (saved) return saved;
    try {
      return await fetch(e.request);
    } catch {
      return (e.request.mode === 'navigate' && await cache.match('./')) || Response.error();
    }
  })());
});
