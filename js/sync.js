// Abgleich mit der Dropbox (nur, wenn in den Einstellungen verbunden).
// /photopairs.json = Verzeichnis, /fotos/<id>.jpg = Bilddaten, die sich nie ändern.
import * as store from './photos.js';
import * as dropbox from './dropbox.js';
import { cleanIndex, mergeIndex, toJson } from './merge.js';

const INDEX = '/photopairs.json', FOLDER = '/fotos';
const EMPTY = { collections: [], photos: [], deleted: [] };

export const status = { phase: 'off', message: '', last: 0 }; // off | syncing | idle | offline | error
const statusListeners = new Set(), dataListeners = new Set();
export const onStatus = (fn) => statusListeners.add(fn);
export const onRemoteData = (fn) => dataListeners.add(fn);
function setStatus(phase, message = '') {
  Object.assign(status, { phase, message });
  statusListeners.forEach((fn) => fn());
}

let timer, running = null, again = false;

export async function init() {
  store.onChange(() => { clearTimeout(timer); timer = setTimeout(sync, 2000); });
  document.addEventListener('visibilitychange', () => { clearTimeout(timer); sync(); });
  window.addEventListener('online', sync);
  try {
    await dropbox.init();
  } catch (err) {
    fail(err);
    return;
  }
  await sync();
}

export function sync() {
  if (!dropbox.connected()) return Promise.resolve();
  if (running) { again = true; return running; }
  running = (async () => {
    setStatus('syncing');
    try {
      do { again = false; await once(); } while (again && dropbox.connected());
      status.last = Date.now();
      setStatus(dropbox.connected() ? 'idle' : 'off');
    } catch (err) {
      fail(err);
    } finally {
      running = null;
    }
  })();
  return running;
}

function fail(err) {
  console.warn('Abgleich:', err);
  if (!navigator.onLine || err instanceof TypeError) setStatus('offline', 'Keine Verbindung. Der Abgleich wird später nachgeholt.');
  else setStatus('error', err.name === 'QuotaExceededError' ? 'Auf diesem Gerät ist kein Platz mehr für weitere Fotos.' : err.message);
}

async function once() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const file = await dropbox.download(INDEX);
    const remote = file ? cleanIndex(JSON.parse(await file.blob.text())) : EMPTY;
    const present = new Set(await dropbox.list(FOLDER));

    // 1. Fremden Stand übernehmen und fehlende Bilder holen
    let touched = await store.applyIndex(remote);
    let local = await store.getIndex();
    const here = new Set(local.photos.map((p) => p.id));
    const missing = mergeIndex(local, remote).photos.filter((p) => !here.has(p.id) && present.has(`${p.id}.jpg`));
    for (const [i, photo] of missing.entries()) {
      setStatus('syncing', `Foto ${i + 1} von ${missing.length} wird geladen`);
      const image = await dropbox.download(`${FOLDER}/${photo.id}.jpg`);
      if (image) await store.putSynced(photo, new Blob([image.blob], { type: 'image/jpeg' }));
      touched = true;
    }
    if (touched) dataListeners.forEach((fn) => fn());

    // 2. Eigene Bilder hochladen, erst danach das Verzeichnis
    local = await store.getIndex();
    const unsent = local.photos.filter((p) => !present.has(`${p.id}.jpg`));
    for (const [i, photo] of unsent.entries()) {
      setStatus('syncing', `Foto ${i + 1} von ${unsent.length} wird hochgeladen`);
      const blob = await store.getBlob(photo.id);
      if (blob) await dropbox.upload(`${FOLDER}/${photo.id}.jpg`, blob, 'overwrite');
    }
    const merged = mergeIndex(local, remote);
    if (toJson(merged) !== toJson(remote) && !await dropbox.upload(INDEX, new Blob([toJson(merged)]), file?.rev ?? null)) continue; // jemand war schneller

    // 3. Bilder gelöschter Fotos entfernen
    for (const [id] of merged.deleted) if (present.has(`${id}.jpg`)) await dropbox.remove(`${FOLDER}/${id}.jpg`);
    return;
  }
  throw new Error('Ein anderes Gerät speichert gerade. Bitte später noch einmal versuchen.');
}

export const { configured, connected, login, redirectUri } = dropbox;
export async function logout() {
  clearTimeout(timer);
  await running;
  await dropbox.logout();
  setStatus('off');
}
