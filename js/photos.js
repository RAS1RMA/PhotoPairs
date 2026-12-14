// Fotoablage. Nur dieses Modul weiß, wo Sammlungen und Fotos liegen (derzeit IndexedDB auf dem Gerät).
// Soll die Ablage später woanders sein, wird nur diese Datei ersetzt.
//
// Sammlung: { id, name, created, changed, pos, posAt }; pos = eigene Reihenfolge, posAt = Zeitpunkt des Anordnens
// Foto:     { id, collection, blob, hash, x, y, zoom, created, changed }
//           x/y = Ausschnitt in Prozent (50/50 = Mitte), zoom = 1 (ganzes Foto) bis 3
//           text = Wort für „Lernen“, textAt = Zeitpunkt der Eingabe
// In der Datenbank liegt das Bild als reine Bytes (data: ArrayBuffer), nicht als Blob: Safari verliert Blobs,
// wenn ein Eintrag geändert und neu gespeichert wird. Nach außen liefert dieses Modul weiterhin blob.
// Gelöschtes wird vermerkt, damit der Abgleich es nicht wieder zurückholt.
import { newId, cleanText, cleanPhoto, cleanCollection, mergeIndex } from './merge.js';

const SHORT_SIDE = 800; // Pixel der kürzeren Seite in der gespeicherten Kopie
let dbName = 'photopairs';
let dbPromise;

// Nur für die Prüfungen: andere Datenbank verwenden.
export function useDatabase(name) { dbName = name; dbPromise = undefined; }

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn); // nur eigene Änderungen, nicht die aus dem Abgleich
const changed = () => listeners.forEach((fn) => fn());

const ask = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 2);
    req.onupgradeneeded = (e) => {
      const d = req.result;
      if (e.oldVersion < 1) {
        d.createObjectStore('collections', { keyPath: 'id', autoIncrement: true });
        d.createObjectStore('photos', { keyPath: 'id', autoIncrement: true }).createIndex('collection', 'collection');
      }
      d.createObjectStore('deleted', { keyPath: 'id' });
      d.createObjectStore('kv');
      if (e.oldVersion === 1) renumber(req.transaction);
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); dbPromise = undefined; };
      toBytes(req.result).then(() => resolve(req.result), reject);
    };
    req.onblocked = () => reject(new Error('PhotoPairs ist noch in einem anderen Fenster offen.'));
    req.onerror = () => reject(req.error);
  });
  dbPromise.catch(() => { dbPromise = undefined; });
  return dbPromise;
}

// Version 1 hatte laufende Nummern; für den Abgleich braucht es Kennungen, die auf allen Geräten eindeutig sind.
async function renumber(tx) {
  const cs = tx.objectStore('collections'), ps = tx.objectStore('photos');
  const collections = await ask(cs.getAll()), photos = await ask(ps.getAll());
  const ids = new Map(collections.map((c) => [c.id, newId()]));
  cs.clear(); ps.clear();
  collections.forEach((c) => cs.add({ ...c, id: ids.get(c.id), changed: c.created }));
  photos.forEach((p) => ps.add({ ...p, id: newId(), collection: ids.get(p.collection), changed: p.created }));
}

// Bis 0.3.1 lagen die Bilder als Blob in der Datenbank: einmalig umwandeln. Nicht mehr lesbare Bilder werden entfernt,
// aber nicht als gelöscht vermerkt, damit der Dropbox-Abgleich sie wieder holen kann.
export const damaged = { count: 0 };
async function toBytes(d) {
  const store = (name, mode) => d.transaction(name, mode).objectStore(name);
  if (await ask(store('kv', 'readonly').get('bytes'))) return;
  for (const id of await ask(store('photos', 'readonly').getAllKeys())) {
    const { blob } = await ask(store('photos', 'readonly').get(id)) ?? {};
    if (!blob) continue;
    let data = null;
    for (let attempt = 0; attempt < 3 && !data; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 300));
      data = await blob.arrayBuffer().catch(() => null);
    }
    const photos = store('photos', 'readwrite');
    const { blob: _, ...rest } = await ask(photos.get(id)) ?? {};
    if (!rest.id) continue;
    if (data?.byteLength) await ask(photos.put({ ...rest, data }));
    else { await ask(photos.delete(id)); damaged.count++; }
  }
  await ask(store('kv', 'readwrite').put(true, 'bytes'));
}
const toBlob = (data) => new Blob([data], { type: 'image/jpeg' });

// Führt work in einer Transaktion aus; fertig, sobald alles gespeichert ist. In work nur auf ask(...) warten.
async function run(mode, work) {
  const tx = (await db()).transaction(['collections', 'photos', 'deleted', 'kv'], mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('Speichern abgebrochen'));
  });
  done.catch(() => {});
  let result;
  try {
    result = await work((name) => tx.objectStore(name));
  } catch (err) {
    try { tx.abort(); } catch { /* schon beendet */ }
    throw err;
  }
  await done;
  return result;
}

export const getValue = (key) => run('readonly', (s) => ask(s('kv').get(key)));
export const setValue = (key, value) => run('readwrite', (s) => ask(s('kv').put(value, key)));

const inOrder = (list) => list.sort((a, b) => a.created - b.created);
// Eigene Reihenfolge; noch nicht angeordnete Sammlungen kommen ans Ende.
export const listCollections = async () => inOrder(await run('readonly', (s) => ask(s('collections').getAll())))
  .sort((a, b) => (a.pos ?? 1e9) - (b.pos ?? 1e9));
export const getCollection = (id) => run('readonly', (s) => ask(s('collections').get(id)));
export const listPhotos = async (collection) => inOrder(await run('readonly', (s) => ask(s('photos').index('collection').getAll(collection))))
  .map(({ data, ...photo }) => ({ ...photo, blob: toBlob(data) }));

export async function addCollection(name) {
  const now = Date.now(), id = newId();
  await run('readwrite', (s) => ask(s('collections').add({ id, name, created: now, changed: now })));
  changed();
  return id;
}

// Ändert einen Eintrag, sofern es ihn noch gibt.
async function update(store, id, values) {
  await run('readwrite', async (s) => {
    const old = await ask(s(store).get(id));
    if (old) await ask(s(store).put({ ...old, ...values, changed: Math.max(Date.now(), old.changed + 1) }));
  });
  changed();
}
export const renameCollection = (id, name) => update('collections', id, { name });
export const cropPhoto = (id, x, y, zoom = 1) => update('photos', id, { x, y, zoom });

export async function orderCollections(ids) {
  await run('readwrite', async (s) => {
    const all = await ask(s('collections').getAll());
    const posAt = Math.max(Date.now(), ...all.map((c) => (c.posAt ?? 0) + 1));
    for (const c of all) if (ids.includes(c.id)) s('collections').put({ ...c, pos: ids.indexOf(c.id), posAt });
  });
  changed();
}

// words: Map Foto-Kennung → Wort ('' = keines)
export async function setWords(words) {
  await run('readwrite', async (s) => {
    for (const [id, word] of words) {
      const old = await ask(s('photos').get(id));
      if (old) s('photos').put({ ...old, text: cleanText(word), textAt: Math.max(Date.now(), (old.textAt ?? 0) + 1) });
    }
  });
  changed();
}

function drop(s, store, id, at = Date.now()) {
  s(store).delete(id);
  s('deleted').put({ id, at });
}
export async function deleteCollection(id) {
  await run('readwrite', async (s) => {
    const photos = await ask(s('photos').index('collection').getAllKeys(id));
    photos.forEach((p) => drop(s, 'photos', p));
    drop(s, 'collections', id);
  });
  changed();
}
export async function deletePhoto(id) {
  await run('readwrite', async (s) => drop(s, 'photos', id));
  changed();
}

// ---- Für Sicherung und Abgleich ----
async function readIndex(s) {
  const photos = await ask(s('photos').getAll());
  return {
    collections: (await ask(s('collections').getAll())).map(cleanCollection),
    photos: photos.map(cleanPhoto),
    deleted: (await ask(s('deleted').getAll())).map((d) => [d.id, d.at]),
  };
}
export const getIndex = () => run('readonly', readIndex);
export async function getBlob(id) {
  const photo = await run('readonly', (s) => ask(s('photos').get(id)));
  return photo && toBlob(photo.data);
}

// Übernimmt einen fremden Stand. Fotos ohne Bilddaten kommen erst mit putSynced() dazu.
// Liefert true, wenn sich hier etwas geändert hat.
export const applyIndex = (remote) => run('readwrite', async (s) => {
  const local = await readIndex(s);
  const merged = mergeIndex(local, remote);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  let touched = false;
  for (const [store, list] of [['collections', merged.collections], ['photos', merged.photos]]) {
    const next = new Map(list.map((e) => [e.id, e]));
    for (const old of local[store]) {
      const e = next.get(old.id);
      if (!e) { s(store).delete(old.id); touched = true; }
      else if (!same(e, old)) { s(store).put({ ...await ask(s(store).get(old.id)), ...e }); touched = true; }
      next.delete(old.id);
    }
    if (store === 'collections') for (const e of next.values()) { s(store).put(e); touched = true; }
  }
  merged.deleted.forEach(([id, at]) => s('deleted').put({ id, at }));
  return touched;
});

export async function putSynced(photo, blob) {
  const data = await blob.arrayBuffer();
  await run('readwrite', async (s) => {
    if (await ask(s('deleted').get(photo.id)) || !await ask(s('collections').get(photo.collection))) return;
    s('photos').put({ ...photo, data });
  });
}

// Ergänzt Sammlungen aus einer Sicherung: Vorhandenes bleibt, Fehlendes kommt dazu, Gelöschtes wird neu angelegt.
// images: Map Foto-Kennung → ArrayBuffer. Liefert { collections, added, duplicates }.
export async function restore(index, images) {
  const now = Date.now();
  const result = await run('readwrite', async (s) => {
    const r = { collections: 0, added: 0, duplicates: 0 };
    const free = async (store, id) => (await ask(s('deleted').get(id)) || await ask(s(store).get(id)) ? newId() : id);
    // Wer hier schon angeordnet hat, behält seine Reihenfolge; Neues kommt ans Ende.
    const ordered = (await ask(s('collections').getAll())).some((c) => c.posAt);
    for (const { pos, posAt, ...c } of index.collections) {
      let id = c.id;
      if (!await ask(s('collections').get(id))) {
        id = await free('collections', id);
        s('collections').put({ ...c, ...(posAt && !ordered && { pos, posAt }), id, changed: now });
        r.collections++;
      }
      const known = new Set((await ask(s('photos').index('collection').getAll(id))).map((p) => p.hash));
      for (const p of index.photos.filter((q) => q.collection === c.id && images.has(q.id))) {
        if (known.has(p.hash)) { r.duplicates++; continue; }
        known.add(p.hash);
        s('photos').put({ ...p, id: await free('photos', p.id), collection: id, data: images.get(p.id), changed: now });
        r.added++;
      }
    }
    return r;
  });
  keep();
  changed();
  return result;
}

// Bitte an den Browser, die Daten nicht von sich aus zu löschen.
const keep = () => navigator.storage?.persist?.().catch(() => {});

// HEIC/HEIF erkennen: an der Kennung am Dateianfang, sonst an der Endung.
async function isHeic(file) {
  const head = await file.slice(4, 12).text().catch(() => '');
  return /^ftyp(hei|hev|mif1|msf1)/.test(head) || /\.hei[cf]$/i.test(file.name);
}

// Nimmt Bilddateien auf. Liefert { added, duplicates, failed: [{ name, heic }] }; Speicherfehler (z. B. Platz voll) werden geworfen.
export async function addPhotos(collection, files, onProgress = () => {}) {
  const known = new Set((await listPhotos(collection)).map((p) => p.hash));
  const result = { added: 0, duplicates: 0, failed: [] };
  let done = 0, last = 0;
  for (const file of files) {
    onProgress(++done, files.length);
    let hash, data;
    try {
      hash = fingerprint(new Uint8Array(await file.arrayBuffer()));
      if (known.has(hash)) { result.duplicates++; continue; }
      data = await (await shrink(file)).arrayBuffer();
    } catch {
      result.failed.push({ name: file.name, heic: await isHeic(file) });
      continue;
    }
    const now = Math.max(Date.now(), last + 1); // Reihenfolge der Auswahl behalten
    last = now;
    await run('readwrite', (s) => ask(s('photos').add({ id: newId(), collection, data, hash, x: 50, y: 50, zoom: 1, created: now, changed: now })));
    known.add(hash);
    result.added++;
  }
  if (result.added) { keep(); changed(); }
  return result;
}

// Einfacher Fingerabdruck zum Erkennen derselben Datei (FNV-1a); crypto.subtle fehlt ohne https.
function fingerprint(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return `${bytes.length}-${(h >>> 0).toString(16)}`;
}

async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, SHORT_SIDE / Math.min(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // durchsichtige Bilder
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('Bild nicht umwandelbar'))), 'image/jpeg', 0.85));
  } finally {
    URL.revokeObjectURL(url);
  }
}
