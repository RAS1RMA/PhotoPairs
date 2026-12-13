// Verzeichnis aller Sammlungen und Fotos (ohne Bilddaten) und das Zusammenführen zweier Stände.
// { collections: [{ id, name, created, changed, pos, posAt }], (pos/posAt nur, wenn von Hand angeordnet)
//   photos: [{ id, collection, hash, x, y, zoom, created, changed }],
//   deleted: [[id, Zeitpunkt]] }
const isId = (v) => typeof v === 'string' && /^[0-9a-z]{8,64}$/.test(v);
const number = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
const percent = (v) => Math.min(100, Math.max(0, number(v, 50)));
export const MAX_ZOOM = 3;
const zoomed = (v) => Math.min(MAX_ZOOM, Math.max(1, number(v, 1)));
const byId = (a, b) => (a.id < b.id ? -1 : 1);

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

export const cleanCollection = (c) => ({
  id: c.id, name: String(c.name ?? '').trim().slice(0, 40) || 'Ohne Namen', created: number(c.created), changed: number(c.changed),
  ...(number(c.posAt) > 0 && { pos: number(c.pos), posAt: c.posAt }),
});
export const cleanPhoto = (p) => ({ id: p.id, collection: p.collection, hash: String(p.hash ?? p.id).slice(0, 80), x: percent(p.x), y: percent(p.y), zoom: zoomed(p.zoom), created: number(p.created), changed: number(p.changed) });

// Fremde Daten (Dropbox, Sicherungsdatei) auf das erwartete Format bringen.
export function cleanIndex(raw) {
  if (!raw || raw.format !== 'photopairs' || !Array.isArray(raw.collections) || !Array.isArray(raw.photos)) throw new Error('Das ist keine PhotoPairs-Datei.');
  if (raw.schema > 1) throw new Error('Die Daten stammen aus einer neueren Version von PhotoPairs.');
  return {
    collections: raw.collections.filter((c) => isId(c?.id)).map(cleanCollection),
    photos: raw.photos.filter((p) => isId(p?.id) && isId(p.collection)).map(cleanPhoto),
    deleted: (raw.deleted ?? []).filter((d) => isId(d?.[0])).map(([id, at]) => [id, number(at)]),
  };
}

export const toJson = (index) => JSON.stringify({ format: 'photopairs', schema: 1, ...index });

// Spätere Änderung gewinnt, Löschen ist endgültig. Beide Seiten kommen unabhängig zum selben Ergebnis.
export function mergeIndex(a, b) {
  const deleted = new Map(a.deleted);
  for (const [id, at] of b.deleted) deleted.set(id, Math.max(at, deleted.get(id) ?? 0));

  const newest = (list) => {
    const map = new Map();
    for (const e of list) {
      const old = map.get(e.id);
      if (!old || e.changed > old.changed || (e.changed === old.changed && JSON.stringify(e) > JSON.stringify(old))) map.set(e.id, e);
    }
    return [...map.values()].filter((e) => !deleted.has(e.id)).sort(byId);
  };
  // Der Platz wird getrennt vom Namen abgeglichen: Anordnen und Umbenennen auf zwei Geräten stören sich nicht.
  const all = [...a.collections, ...b.collections].map(cleanCollection), places = new Map();
  for (const { id, pos, posAt } of all) {
    const old = places.get(id);
    if (posAt && (!old || posAt > old.posAt || (posAt === old.posAt && pos > old.pos))) places.set(id, { pos, posAt });
  }
  const collections = newest(all.map(({ pos, posAt, ...c }) => c)).map((c) => ({ ...c, ...places.get(c.id) }));
  const alive = new Set(collections.map((c) => c.id));
  const seen = new Set();
  const photos = newest([...a.photos, ...b.photos].map(cleanPhoto)).filter((p) => {
    // Auf zwei Geräten hinzugefügt: gleiche Karten dürfen nicht doppelt vorkommen.
    const key = `${p.collection} ${p.hash}`;
    if (alive.has(p.collection) && !seen.has(key)) { seen.add(key); return true; }
    deleted.set(p.id, p.changed);
    return false;
  });
  return { collections, photos, deleted: [...deleted].sort((x, y) => (x[0] < y[0] ? -1 : 1)) };
}
