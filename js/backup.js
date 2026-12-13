// Sammlungen als eine Datei sichern und wieder öffnen.
import * as store from './photos.js';
import { cleanIndex, toJson } from './merge.js';
import { writeZip, readZip } from './zip.js';

const INDEX = 'sammlung.json';
const photoName = (id) => `fotos/${id}.jpg`;

// id weglassen = alle Sammlungen
export async function makeFile(id) {
  const all = await store.getIndex();
  const collections = all.collections.filter((c) => !id || c.id === id);
  const photos = all.photos.filter((p) => !id || p.collection === id);
  const files = [{ name: INDEX, data: new Blob([toJson({ collections, photos, deleted: [] })]) }];
  for (const p of photos) {
    const data = await store.getBlob(p.id);
    if (data) files.push({ name: photoName(p.id), data });
  }
  const title = id ? collections[0].name : 'Alle Sammlungen';
  const d = new Date();
  const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  return new File([await writeZip(files)], `${title.replace(/[\\/:*?"<>|\p{Cc}]/gu, '-')} ${day}.photopairs`, { type: 'application/octet-stream' });
}

// Am iPhone und iPad das Teilen-Menü (AirDrop, „In Dateien sichern“), sonst ein Download.
// Liefert false, wenn das Teilen abgebrochen wurde.
export async function saveFile(file) {
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (err) {
      if (err.name === 'AbortError') return false;
    }
  }
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}

export async function openFile(file) {
  const files = await readZip(file);
  if (!files.has(INDEX)) throw new Error('Das ist keine PhotoPairs-Datei.');
  const index = cleanIndex(JSON.parse(new TextDecoder().decode(files.get(INDEX))));
  const blobs = new Map();
  for (const p of index.photos) {
    const data = files.get(photoName(p.id));
    if (data?.[0] === 0xff && data[1] === 0xd8) blobs.set(p.id, new Blob([data], { type: 'image/jpeg' })); // nur JPEG
  }
  return store.restore(index, blobs);
}
