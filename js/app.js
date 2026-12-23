import { MODES, learnable, shuffle, createGame, flip, resolveMiss, isOver, winners, bestGrid } from './game.js';
import { MAX_ZOOM } from './merge.js';
import * as store from './photos.js';
import * as backup from './backup.js';
import * as sync from './sync.js';

const view = document.getElementById('view');
const toastEl = document.getElementById('toast');
const MISS_MS = 600; // so lange je Karte bleibt ein Fehlversuch sichtbar
let cleanup = []; // wird beim Verlassen einer Ansicht abgearbeitet
let visit = 0;

// ---- Hilfen ----
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

let toastTimer;
function toast(text, stay = false, ms = 4000) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  if (!stay) toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Bildadressen gelten nur für die laufende Ansicht.
function photoImg(photo) {
  const url = URL.createObjectURL(photo.blob);
  cleanup.push(() => URL.revokeObjectURL(url));
  const img = h('img', { src: url, alt: '', draggable: false });
  showCrop(img, photo);
  return img;
}
// Gleicher Punkt für Ausrichtung und Vergrößerung: x/y bleiben so bei jedem Zoom der Anteil des möglichen Wegs.
// Das umgebende Element muss überstehende Teile abschneiden.
function showCrop(img, { x, y, zoom = 1 }) {
  img.style.objectPosition = img.style.transformOrigin = `${x}% ${y}%`;
  img.style.transform = zoom > 1 ? `scale(${zoom})` : '';
}

// Karte mit einem Wort. „ / “ beginnt eine neue Zeile. Die Schrift wird so groß, wie es auf die Karte passt.
const ruler = document.createElement('canvas').getContext('2d');
function wordFace(text) {
  ruler.font = `600 100px ${getComputedStyle(document.body).fontFamily}`;
  const lines = text.split(' / '), wide = (s) => ruler.measureText(s).width / 100;
  let size = 40; // in Prozent der Kartenbreite
  const fits = () => {
    const room = 80 / size;
    const rows = lines.reduce((n, l) => n + Math.max(1, Math.ceil((wide(l) / room) * (l.includes(' ') ? 1.15 : 1))), 0);
    return rows * size * 1.2 <= 88 && text.split(' ').every((w) => wide(w) <= room);
  };
  while (size > 7 && !fits()) size--;
  return h('span', { className: 'word', style: `--fit: ${size}cqw` }, h('span', {}, lines.map((l) => h('span', {}, l))));
}

// Dialog öffnen; liefert den Wert des gedrückten Knopfs ('' bei Abbruch).
function openDialog(...content) {
  const dialog = h('dialog', {}, h('form', { method: 'dialog' }, ...content));
  const close = () => dialog.close('');
  cleanup.push(close);
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => {
    cleanup = cleanup.filter((f) => f !== close);
    dialog.remove();
    resolve(dialog.returnValue);
  }));
}
const cancelButton = () => h('button', { type: 'button', className: 'quiet', onclick: (e) => e.target.closest('dialog').close('') }, 'Abbrechen');

async function askName(title, value = '') {
  const input = h('input', { type: 'text', value, maxLength: 40, required: true, autofocus: true, ariaLabel: 'Name', placeholder: 'z. B. Urlaub' });
  const ok = await openDialog(h('h2', {}, title), input, h('div', { className: 'actions' }, cancelButton(), h('button', { value: 'ok' }, 'Speichern')));
  return ok ? input.value.trim() : '';
}
const confirmDialog = async (title, text, action) => Boolean(await openDialog(
  h('h2', {}, title), h('p', {}, text),
  h('div', { className: 'actions' }, cancelButton(), h('button', { value: 'ok', className: 'danger' }, action))));

// ---- Bestwerte und letzte Auswahl ----
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(`photopairs.${key}`)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(`photopairs.${key}`, JSON.stringify(value)); } catch { /* dann eben ohne */ } };

// ---- Sichern und Öffnen ----
async function saveBackup(id) {
  try {
    toast('Die Datei wird vorbereitet …', true);
    const file = await backup.makeFile(id);
    toast(await backup.saveFile(file) ? `„${file.name}“ wurde erstellt.` : 'Abgebrochen.');
  } catch (err) {
    console.error(err);
    toast('Die Datei konnte nicht erstellt werden.');
  }
}

function openBackupButton(className = 'quiet') {
  const input = h('input', {
    type: 'file', hidden: true, // ohne „accept“: iOS kennt die Endung .photopairs nicht
    onchange: async () => {
      const [file] = input.files;
      input.value = '';
      if (!file) return;
      let text;
      try {
        toast('Die Datei wird gelesen …', true);
        const r = await backup.openFile(file);
        text = `${count(r.added, 'Foto', 'Fotos')} hinzugefügt${r.duplicates ? `, ${r.duplicates} schon vorhanden` : ''}.`;
        if (location.hash.length > 2) location.hash = '#/'; else await route();
      } catch (err) {
        console.error(err);
        text = err.name === 'QuotaExceededError' ? 'Der Speicherplatz des Browsers reicht dafür nicht.' : err instanceof SyntaxError ? 'Die Datei ist beschädigt.' : err.message;
      }
      setTimeout(() => toast(text), 50); // nach dem Ansichtswechsel
    },
  });
  return [h('button', { className, onclick: () => input.click() }, 'Datei öffnen'), input];
}

// ---- Einstellungen ----
async function settingsView(alive) {
  const { photos } = await store.getIndex();
  if (!alive()) return;
  const box = h('div', {});
  view.replaceChildren(
    h('header', {}, h('a', { href: '#/', className: 'up' }, '‹ Sammlungen'), h('h1', {}, 'Einstellungen')),
    h('section', { className: 'panel' },
      h('h2', {}, 'Sichern und übertragen'),
      h('p', {}, 'Speichere alle Sammlungen samt Fotos in einer Datei. Auf einem anderen Gerät öffnest du sie hier mit „Datei öffnen“. Vorhandene Sammlungen werden dabei ergänzt, nicht überschrieben.'),
      h('div', { className: 'actions start' },
        h('button', { disabled: !photos.length, onclick: () => saveBackup() }, 'Alle Sammlungen sichern'), openBackupButton())),
    h('section', { className: 'panel' }, h('h2', {}, 'Dropbox-Abgleich'), box));
  settingsBox = box;
  cleanup.push(() => { settingsBox = null; });
  drawSync();
}

let settingsBox = null;
function syncText() {
  const { phase, message, last } = sync.status;
  if (phase === 'syncing') return `${message || 'Wird abgeglichen'} …`;
  if (message) return message;
  return last ? `Abgeglichen um ${new Date(last).toLocaleTimeString('de', { hour: '2-digit', minute: '2-digit' })} Uhr.` : '';
}
function drawSync() {
  if (!settingsBox) return;
  const busy = sync.status.phase === 'syncing';
  if (!sync.configured()) {
    settingsBox.replaceChildren(h('p', {}, 'Noch nicht verfügbar: Der Dropbox-App-Schlüssel ist nicht eingetragen.'));
  } else if (!sync.connected()) {
    settingsBox.replaceChildren(
      h('p', {}, 'Ausgeschaltet. Wenn du ihn einschaltest, werden verkleinerte Kopien deiner Fotos in deine Dropbox geladen, und alle verbundenen Geräte haben dieselben Sammlungen. PhotoPairs sieht dort nur seinen eigenen Ordner.'),
      sync.status.message && h('p', { className: 'error' }, sync.status.message),
      h('button', { onclick: () => sync.login().catch((err) => toast(err.message)) }, 'Mit Dropbox verbinden'));
  } else {
    settingsBox.replaceChildren(
      h('p', { className: sync.status.phase === 'error' ? 'error' : '' }, `Eingeschaltet. ${syncText()}`),
      h('div', { className: 'actions start' },
        h('button', { disabled: busy, onclick: () => sync.sync() }, 'Jetzt abgleichen'),
        h('button', {
          className: 'quiet',
          onclick: async () => {
            if (await confirmDialog('Verbindung trennen?', 'Deine Sammlungen bleiben auf diesem Gerät und in der Dropbox erhalten.', 'Trennen')) await sync.logout();
          },
        }, 'Trennen')));
  }
}
sync.onStatus(() => {
  drawSync();
  const line = document.getElementById('syncLine');
  if (line) line.textContent = syncText();
});
sync.onRemoteData(() => { // Spiel, offene Dialoge und Einstellungen nicht stören
  if (document.body.classList.contains('sorting')) { missedRoute = true; return; }
  if (!document.querySelector('dialog') && !/^#\/(spiel|einstellungen)/.test(location.hash)) route();
});

// ---- Start: Sammlungen ----
const SORTS = {
  own: ['Eigene Reihenfolge', null],
  abc: ['ABC', (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })],
  new: ['Zuletzt angelegt', (a, b) => b.created - a.created],
};
const HOLD_MS = 350; // so lange gedrückt halten, bis sich eine Sammlung löst
let missedRoute = false; // während des Ziehens kam etwas aus dem Abgleich

// Sammlungen mit Finger, Stift oder Maus umordnen: kurz halten, dann ziehen. Während des Ziehens bleiben die
// Elemente im Dokument an ihrem Platz (nur CSS „order“), sonst verliert Safari die Berührung.
function makeSortable(list, onDone) {
  let drag = null, timer, frame, moved = false;
  const items = [...list.children];
  let order = [...items];
  const arrange = () => order.forEach((li, i) => { li.style.order = i; });
  const place = () => { // Lage in der Liste, ohne laufende Bewegungen
    const box = list.getBoundingClientRect(), { li, dx, dy, x, y } = drag;
    // in der Liste bleiben, sonst wächst die Seite beim Mitrollen immer weiter
    const left = Math.max(0, Math.min(x - box.left - dx, list.offsetWidth - li.offsetWidth));
    const top = Math.max(0, Math.min(y - box.top - dy, list.offsetHeight - li.offsetHeight));
    const away = (o) => Math.hypot(left + li.offsetWidth / 2 - o.offsetLeft - o.offsetWidth / 2, top + li.offsetHeight / 2 - o.offsetTop - o.offsetHeight / 2);
    const over = order.reduce((best, o) => (away(o) < away(best) ? o : best), li);
    if (over !== li) {
      const before = new Map(order.map((o) => [o, [o.offsetLeft, o.offsetTop]]));
      const to = order.indexOf(over);
      order = order.filter((o) => o !== li);
      order.splice(to, 0, li);
      arrange();
      for (const [o, [l, t]] of before) if (o !== li && (l !== o.offsetLeft || t !== o.offsetTop)) o.animate([{ transform: `translate(${l - o.offsetLeft}px, ${t - o.offsetTop}px)` }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
    }
    li.style.transform = `translate(${left - li.offsetLeft}px, ${top - li.offsetTop}px) scale(1.05)`;
  };
  const scroll = () => { // am oberen und unteren Rand mitrollen
    const edge = 80, { y } = drag;
    const by = y < edge ? y - edge : y > innerHeight - edge ? y - innerHeight + edge : 0;
    if (by) { window.scrollBy(0, by / 6); place(); }
    frame = requestAnimationFrame(scroll);
  };
  const lift = () => {
    clearTimeout(timer);
    moved = drag.active = true;
    document.body.classList.add('sorting');
    drag.li.classList.add('lifted');
    place();
    frame = requestAnimationFrame(scroll);
  };
  const end = (keep) => {
    clearTimeout(timer);
    if (!drag) return;
    const { li, active, start } = drag;
    drag = null;
    if (!active) return;
    cancelAnimationFrame(frame);
    document.body.classList.remove('sorting');
    li.classList.remove('lifted');
    li.style.transform = '';
    const differs = keep && order.some((o, i) => o !== start[i]);
    if (!keep) order = start;
    order.forEach((o) => { o.style.order = ''; });
    const top = window.scrollY;
    if (differs) list.append(...order);
    window.scrollTo(0, top); // das Umhängen setzt die Seite sonst zurück
    onDone(differs ? order.map((o) => items.indexOf(o)) : null);
  };
  const on = (target, type, fn, options) => {
    target.addEventListener(type, fn, options);
    cleanup.push(() => target.removeEventListener(type, fn, options));
  };
  on(list, 'pointerdown', (e) => {
    const li = e.target.closest('li');
    if (!li || !e.isPrimary || e.button) return;
    moved = false;
    const box = li.getBoundingClientRect();
    drag = { li, id: e.pointerId, x: e.clientX, y: e.clientY, fromX: e.clientX, fromY: e.clientY, dx: e.clientX - box.left, dy: e.clientY - box.top, start: [...order], active: false };
    clearTimeout(timer);
    timer = setTimeout(lift, HOLD_MS);
  });
  on(document, 'pointermove', (e) => {
    if (e.pointerId !== drag?.id) return;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.active) place();
    else if (Math.hypot(e.clientX - drag.fromX, e.clientY - drag.fromY) > 8) {
      if (e.pointerType === 'mouse') lift(); else end(false); // Finger: das ist Scrollen
    }
  });
  on(document, 'pointerup', (e) => { if (e.pointerId === drag?.id) end(true); });
  on(document, 'pointercancel', (e) => { if (e.pointerId === drag?.id) end(false); });
  on(document, 'keydown', (e) => { if (e.key === 'Escape') end(false); });
  on(list, 'touchmove', (e) => { if (drag?.active) e.preventDefault(); }, { passive: false }); // nicht scrollen
  on(list, 'contextmenu', (e) => { if (drag) e.preventDefault(); });
  on(list, 'click', (e) => { if (moved) { e.preventDefault(); moved = false; } }, true); // Loslassen ist kein Antippen
  cleanup.push(() => end(false));
}

async function homeView(alive) {
  missedRoute = false;
  const collections = await store.listCollections();
  const sort = SORTS[read('sort', 'own')] ? read('sort', 'own') : 'own';
  if (SORTS[sort][1]) collections.sort(SORTS[sort][1]);
  const sets = await Promise.all(collections.map((c) => store.listPhotos(c.id)));
  if (!alive()) return;
  const create = async () => {
    const name = await askName('Neue Sammlung');
    if (name) location.hash = `#/sammlung/${await store.addCollection(name)}`;
  };
  const sortable = sort === 'own' && collections.length > 1;
  const list = h('ul', { className: sortable ? 'collections sortable' : 'collections' }, collections.map((c, i) => h('li', {},
    h('a', { href: `#/sammlung/${c.id}`, draggable: false },
      h('div', { className: 'cover' }, Array.from({ length: 4 }, (_, k) => h('span', { className: sets[i][k] ? '' : 'back' }, sets[i][k] && photoImg(sets[i][k])))),
      h('strong', {}, c.name), h('small', {}, count(sets[i].length, 'Foto', 'Fotos'))))));
  view.replaceChildren(
    h('header', {}, h('h1', {}, 'PhotoPairs'), h('a', { href: '#/einstellungen', className: 'link' }, 'Einstellungen'), collections.length > 0 && h('button', { onclick: create }, 'Neue Sammlung')),
    ...(sync.connected() ? [h('p', { id: 'syncLine', className: 'hint' }, syncText())] : []),
    collections.length > 1 && h('div', { className: 'sort' },
      h('label', {}, 'Sortieren: ', h('select', { onchange: (e) => { write('sort', e.target.value); route(); } },
        Object.entries(SORTS).map(([value, [label]]) => h('option', { value, selected: value === sort }, label)))),
      sortable && h('span', { className: 'hint' }, 'Zum Verschieben kurz gedrückt halten, dann ziehen.')) || '',
    collections.length
      ? list
      : h('section', { className: 'empty' },
        h('div', { className: 'fan', ariaHidden: 'true' }, h('span', { className: 'back' }), h('span', { className: 'back' })),
        h('h2', {}, 'Finde die Paare in deinen Fotos'),
        h('p', {}, 'Lege eine Sammlung an und füge Fotos hinzu, am besten 6 oder mehr. Es wird nichts ins Internet geladen, außer du schaltest den Dropbox-Abgleich ein.'),
        h('div', { className: 'actions center' }, h('button', { onclick: create }, 'Erste Sammlung anlegen'), openBackupButton())));
  if (!sortable) return;
  makeSortable(list, async (next) => {
    try {
      if (next) await store.orderCollections(next.map((i) => collections[i].id));
    } catch (err) {
      console.error(err);
      toast('Die Reihenfolge konnte nicht gespeichert werden.');
      missedRoute = true;
    }
    if (missedRoute && alive()) { missedRoute = false; route(); }
  });
}

// Erklärt, warum Fotos nicht übernommen wurden und was man tun kann.
function unreadableDialog(failed) {
  const names = (list) => h('p', { className: 'files' }, list.slice(0, 5).map((f) => f.name).join(', ') + (list.length > 5 ? ` und ${list.length - 5} weitere` : ''));
  const heic = failed.filter((f) => f.heic), other = failed.filter((f) => !f.heic);
  return openDialog(
    h('h2', { tabIndex: -1, autofocus: true }, failed.length === 1 ? 'Ein Foto konnte nicht gelesen werden' : `${failed.length} Fotos konnten nicht gelesen werden`),
    heic.length > 0 && h('div', {}, names(heic),
      h('p', {}, 'Das ist das iPhone-Format HEIC, das dieser Browser nicht öffnen kann. So klappt es:'),
      h('ul', {},
        h('li', {}, 'Füge die Fotos in PhotoPairs am iPhone, am iPad oder in Safari am Mac hinzu. Mit Dropbox-Abgleich erscheinen sie dann auch hier.'),
        h('li', {}, 'Oder speichere sie in einem Fotoprogramm als JPG und füge diese Dateien hinzu.')),
      h('p', {}, 'Für neue Fotos kannst du am iPhone in den Kamera-Einstellungen unter „Formate“ die Option „Maximale Kompatibilität“ wählen. Dann entstehen gleich JPGs.')),
    other.length > 0 && h('div', {}, names(other),
      h('p', {}, 'Die Datei ist beschädigt, kein Foto oder in einem Format, das dieser Browser nicht kennt. Öffne sie in einem Fotoprogramm, speichere sie als JPG oder PNG und füge sie noch einmal hinzu.')),
    h('div', { className: 'actions' }, h('button', { value: 'ok' }, 'Verstanden')));
}

// ---- Sammlung: Fotos und Spielauswahl ----
async function collectionView(alive, id) {
  const collection = await store.getCollection(id);
  const photos = collection && await store.listPhotos(id);
  if (!alive()) return;
  if (!collection) { location.replace('#/'); return; }

  const reload = () => alive() && route();
  const add = async (files) => {
    files = [...files];
    if (!files.length) return;
    let failed = [];
    try {
      const r = await store.addPhotos(id, files, (n, all) => toast(`Foto ${n} von ${all} wird geladen …`, true));
      toast([
        `${count(r.added, 'Foto', 'Fotos')} hinzugefügt`,
        r.duplicates && `${r.duplicates} schon vorhanden`,
        r.failed.length && `${r.failed.length} nicht lesbar`,
      ].filter(Boolean).join(', ') + '.');
      failed = r.failed;
    } catch (err) {
      console.error(err);
      toast('Speichern nicht möglich. Vermutlich ist der Speicherplatz des Browsers voll.');
    }
    const here = alive();
    await reload(); // schließt offene Dialoge, deshalb erst danach den Hinweis zeigen
    if (here && failed.length) await unreadableDialog(failed);
  };
  const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: () => add(picker.files) });

  const onDrag = (e) => { e.preventDefault(); view.classList.toggle('drop', e.type === 'dragover'); };
  const onDrop = (e) => { onDrag(e); add(e.dataTransfer.files); };
  const drags = [['dragover', onDrag], ['dragleave', onDrag], ['drop', onDrop]];
  drags.forEach(([t, f]) => document.addEventListener(t, f));
  cleanup.push(() => { drags.forEach(([t, f]) => document.removeEventListener(t, f)); view.classList.remove('drop'); });

  const rename = async () => {
    const name = await askName('Sammlung umbenennen', collection.name);
    if (name) { await store.renameCollection(id, name); reload(); }
  };
  const remove = async () => {
    if (await confirmDialog(`„${collection.name}“ löschen?`, `Die Sammlung und ihre ${count(photos.length, 'Fotokopie', 'Fotokopien')} werden aus dem Spiel gelöscht${sync.connected() ? ', auch in der Dropbox und auf deinen anderen Geräten' : ''}. Deine Originalfotos bleiben erhalten.`, 'Löschen')) {
      await store.deleteCollection(id);
      location.hash = '#/';
    }
  };

  view.replaceChildren(
    h('header', {}, h('a', { href: '#/', className: 'up' }, '‹ Sammlungen'), h('h1', {}, collection.name)),
    playPanel(id, photos, async () => { if (await editWords(photos)) reload(); }),
    h('section', {},
      h('div', { className: 'row' }, h('h2', {}, count(photos.length, 'Foto', 'Fotos')),
        h('div', { className: 'actions' },
          h('button', { onclick: () => picker.click() }, 'Fotos hinzufügen')), picker),
      photos.length
        ? h('p', { className: 'hint' }, 'Tippe auf ein Foto, um den Ausschnitt zu ändern oder es zu entfernen.')
        : h('p', { className: 'hint' }, 'Wähle mehrere Fotos auf einmal aus oder ziehe sie am Mac in dieses Fenster.'),
      h('ul', { className: 'photos' }, photos.map((p, i) => h('li', {},
        h('button', { ariaLabel: `Foto ${i + 1} bearbeiten`, onclick: async () => { if (await editPhoto(p)) reload(); } }, photoImg(p)), p.text && h('small', {}, p.text))))),
    h('footer', {}, photos.length > 0 && h('button', { className: 'quiet', onclick: () => saveBackup(id) }, 'Als Datei sichern'), h('button', { className: 'quiet', onclick: rename }, 'Umbenennen'), h('button', { className: 'quiet danger', onclick: remove }, 'Sammlung löschen')));
}

const bestKey = (mode, size) => (mode === '2' ? size : `${mode}x${size}`); // Paare behalten ihre bisherigen Bestwerte
const RULES = {
  2: 'Finde immer zwei gleiche Fotos.',
  3: 'Finde immer drei gleiche Fotos. Du deckst drei Karten pro Zug auf.',
  4: 'Finde immer vier gleiche Fotos. Du deckst vier Karten pro Zug auf.',
  lernen: 'Finde zu jedem Foto das passende Wort.',
};
function playPanel(id, photos, enterWords) {
  const available = photos.length, words = learnable(photos).length;
  const groups = Object.keys(MODES), supply = (g) => (g === 'lernen' ? words : available);
  const playable = groups.filter((g) => MODES[g].sizes[0] <= supply(g));
  if (!playable.length) {
    const missing = Math.min(...groups.map((g) => MODES[g].sizes[0] - supply(g)));
    return h('section', { className: 'panel' }, h('p', {}, `Noch ${count(missing, 'Foto', 'Fotos')}, dann kannst du spielen.`));
  }
  const last = { group: '2', players: 1, ...read('last', {}) };
  const sizes = { 2: last.pairs, ...last.sizes }; // zuletzt gewählte Anzahl je Spielart
  const choice = (legend, name, options, checked) => h('fieldset', {}, h('legend', {}, legend),
    h('div', { className: 'choices' }, options.map(([value, label, disabled]) => h('label', {},
      h('input', { type: 'radio', name, value, checked: value === checked, disabled: Boolean(disabled) }), h('span', {}, label)))));
  // Spielarten untereinander: je ein großer Knopf mit Name und Regel (oder was noch fehlt), bei „Lernen“ dazu der Weg zu den Wörtern
  const modeChoice = (checked) => h('fieldset', {}, h('legend', {}, 'Spielart'),
    h('div', { className: 'choices modes' }, groups.map((g) => {
      const missing = MODES[g].sizes[0] - supply(g);
      const label = h('label', {},
        h('input', { type: 'radio', name: 'group', value: g, checked: g === checked, disabled: missing > 0 }), h('span', {}, h('b', {}, MODES[g].label),
        h('small', {}, missing > 0 ? `Noch ${count(missing, 'Foto', 'Fotos')}${g === 'lernen' ? ' mit Wort' : ''} nötig.` : RULES[g])));
      return g === 'lernen' ? h('div', { className: 'learn' }, label, h('button', { type: 'button', className: 'quiet', onclick: enterWords }, 'Wörter eingeben')) : label;
    })));
  const sizeChoice = (group) => {
    const all = MODES[group].sizes, possible = all.filter((s) => s <= supply(group)), wish = sizes[group] ?? all[0];
    return choice(MODES[group].many, 'size', all.map((s) => [s, String(s), s > supply(group)]), possible.includes(wish) ? wish : possible.at(-1));
  };
  const chosen = () => { const d = new FormData(form); return { group: d.get('group'), size: Number(d.get('size')), players: Number(d.get('players')) }; };
  const start = playable.includes(String(last.group)) ? String(last.group) : playable[0];
  let sizeField = sizeChoice(start);
  const best = h('p', { className: 'hint' });
  const form = h('form', {
    className: 'panel',
    onchange: (e) => {
      if (e.target.name === 'size') sizes[chosen().group] = chosen().size;
      if (e.target.name === 'group') {
        const next = sizeChoice(chosen().group);
        sizeField.replaceWith(next);
        sizeField = next;
      }
      showInfo();
    },
    onsubmit: (e) => {
      e.preventDefault();
      const { group, size, players } = chosen();
      write('last', { group, players, sizes: { ...sizes, [group]: size } });
      location.hash = `#/spiel/${id}/${size}/${players}/${group}`;
    },
  },
  modeChoice(start),
  sizeField,
  choice('Wer spielt?', 'players', [[1, 'Allein'], [2, 'Zu zweit'], [3, 'Zu dritt'], [4, 'Zu viert']], last.players),
  best, h('button', { className: 'big' }, 'Spielen'));
  function showInfo() {
    const { group, size, players } = chosen();
    const b = read('best', {})[bestKey(group, size)];
    best.textContent = players === 1 && b ? `Bestwerte: ${count(b.moves, 'Zug', 'Züge')}, ${clock(b.time)} Minuten` : '';
  }
  showInfo();
  return form;
}

// Zu jedem Foto das Wort für „Lernen“ eingeben. Liefert true, wenn gespeichert wurde.
async function editWords(photos) {
  const fields = photos.map((p, i) => h('input', {
    type: 'text', value: p.text ?? '', maxLength: 60, autocomplete: 'off', ariaLabel: `Wort zu Foto ${i + 1}`, enterKeyHint: 'next', autofocus: i === Math.max(0, photos.findIndex((q) => !q.text)),
    onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); (fields[i + 1] ?? save).focus(); } }, // Eingabetaste: nächstes Foto
  }));
  const save = h('button', { value: 'ok' }, 'Speichern');
  const ok = await openDialog(h('h2', {}, 'Wörter zum Lernen'),
    h('p', { className: 'hint' }, 'Was gehört zum Foto? Zum Beispiel „Oma“ oder „Hund“. Leere Felder werden beim Lernen ausgelassen.'),
    h('ul', { className: 'words' }, photos.map((p, i) => h('li', {}, h('span', {}, photoImg(p)), fields[i]))),
    h('div', { className: 'actions' }, cancelButton(), save));
  if (!ok) return false;
  const changed = photos.map((p, i) => [p.id, fields[i].value.trim(), p.text ?? '']).filter(([, now, old]) => now !== old);
  if (changed.length) await store.setWords(new Map(changed));
  return changed.length > 0;
}

// Ausschnitt verschieben und zoomen oder Foto entfernen. Liefert true, wenn sich etwas geändert hat.
async function editPhoto(photo) {
  const img = photoImg(photo);
  let { x, y, zoom = 1 } = photo;
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const move = (dx, dy) => { // Bildpunkte, um die das Bild verschoben wird
    const box = crop.clientWidth;
    const k = (box / Math.min(img.naturalWidth, img.naturalHeight)) * zoom;
    const spareX = img.naturalWidth * k - box, spareY = img.naturalHeight * k - box;
    if (spareX > 1) x = clamp(x - (dx / spareX) * 100, 0, 100);
    if (spareY > 1) y = clamp(y - (dy / spareY) * 100, 0, 100);
    showCrop(img, { x, y, zoom });
  };
  const setZoom = (value) => {
    zoom = clamp(value, 1, MAX_ZOOM);
    slider.value = zoom;
    showCrop(img, { x, y, zoom });
  };
  const slider = h('input', { type: 'range', min: 1, max: MAX_ZOOM, step: 0.01, value: zoom, oninput: () => setZoom(Number(slider.value)) });
  const keys = {
    ArrowLeft: () => move(-10, 0), ArrowRight: () => move(10, 0), ArrowUp: () => move(0, -10), ArrowDown: () => move(0, 10),
    '+': () => setZoom(zoom + 0.1), '-': () => setZoom(zoom - 0.1),
  };
  // Ein Finger oder die Maus verschiebt, zwei Finger zoomen.
  const pointers = new Map();
  const spread = () => { const [p, q] = [...pointers.values()]; return Math.max(1, Math.hypot(p.x - q.x, p.y - q.y)); };
  let gestureZoom = 1;
  const crop = h('div', {
    className: 'crop', tabIndex: 0, role: 'group', ariaLabel: 'Ausschnitt, mit den Pfeiltasten verschieben, mit Plus und Minus zoomen',
    onpointerdown: (e) => { crop.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); },
    onpointermove: (e) => {
      const old = pointers.get(e.pointerId);
      if (!old) return;
      const before = pointers.size === 2 && spread();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (before) setZoom((zoom * spread()) / before);
      else if (pointers.size === 1) move(e.clientX - old.x, e.clientY - old.y);
    },
    onlostpointercapture: (e) => pointers.delete(e.pointerId),
    onwheel: (e) => { e.preventDefault(); setZoom(zoom * Math.exp(-clamp(e.deltaY, -60, 60) * (e.ctrlKey ? 0.01 : 0.003))); },
    // Safari am Mac meldet das Aufziehen auf dem Trackpad so; am iPhone läuft es über die zwei Finger oben
    ongesturestart: (e) => { e.preventDefault(); gestureZoom = zoom; },
    ongesturechange: (e) => { e.preventDefault(); if (!pointers.size) setZoom(gestureZoom * e.scale); },
    onkeydown: (e) => { if (keys[e.key]) { e.preventDefault(); keys[e.key](); } },
  }, img);
  const answer = await openDialog(h('h2', {}, 'Ausschnitt'), h('p', { className: 'hint' }, 'Ziehe das Foto, bis der Ausschnitt passt. Zoomen kannst du mit dem Regler, dem Mausrad oder zwei Fingern.'), crop,
    h('label', { className: 'zoom' }, 'Zoom', slider),
    h('div', { className: 'actions' }, h('button', { value: 'remove', className: 'quiet danger' }, 'Entfernen'), cancelButton(), h('button', { value: 'ok' }, 'Speichern')));
  if (answer === 'remove') await store.deletePhoto(photo.id);
  if (answer === 'ok') await store.cropPhoto(photo.id, x, y, zoom);
  return Boolean(answer);
}

// ---- Spiel ----
async function gameView(alive, id, size, players, mode) {
  const all = await store.listPhotos(id);
  const photos = mode === 'lernen' ? learnable(all) : all;
  if (!alive()) return;
  if (!MODES[mode]?.sizes.includes(size) || photos.length < size || !(players >= 1 && players <= 4)) { location.replace(`#/sammlung/${id}`); return; }

  const { cards: group, one, many } = MODES[mode], isWord = (c) => mode === 'lernen' && c.side === 1;
  const chosen = shuffle(photos).slice(0, size);
  const game = createGame(chosen.map((p) => p.id), { players, group });
  const byId = new Map(chosen.map((p) => [p.id, p]));
  const number = new Map(chosen.map((p, i) => [p.id, i + 1]));

  // Zeit läuft ab der ersten Karte und nur, solange das Spiel sichtbar ist.
  let seconds = 0, running = false, lastTick = 0;
  const tick = () => {
    const now = performance.now();
    if (running && !document.hidden) seconds += Math.min(2, (now - lastTick) / 1000);
    lastTick = now;
    if (players === 1) status.textContent = `${count(game.moves, 'Zug', 'Züge')} · ${clock(seconds)}`;
  };
  const ticker = setInterval(tick, 250);
  let missTimer, endTimer;
  cleanup.push(() => { clearInterval(ticker); clearTimeout(missTimer); clearTimeout(endTimer); });

  const status = h('div', { className: 'status' });
  const board = h('div', { className: 'board' });
  const cards = game.cards.map((c, i) => h('button', { className: 'card', onclick: () => play(i) },
    h('span', { className: 'inner' }, h('span', { className: 'back' }), h('span', { className: 'front' }, isWord(c) ? wordFace(byId.get(c.photo).text) : photoImg(byId.get(c.photo))))));
  board.append(...cards);

  const quit = async () => {
    if (game.moves && !isOver(game) && !await confirmDialog('Spiel beenden?', 'Der Spielstand geht verloren.', 'Beenden')) return;
    location.hash = `#/sammlung/${id}`;
  };
  view.replaceChildren(h('div', { className: 'game' }, h('header', {}, h('button', { className: 'quiet', onclick: quit }, 'Beenden'), status), board));

  const layout = () => {
    const gap = board.clientWidth < 600 ? 6 : 12;
    const { cols, size } = bestGrid(cards.length, board.clientWidth, board.clientHeight, gap);
    board.style.cssText = `--cols:${cols};--size:${Math.min(size, 240)}px;--gap:${gap}px`;
  };
  const observer = new ResizeObserver(layout);
  observer.observe(board);
  cleanup.push(() => observer.disconnect());

  function paint() {
    game.cards.forEach((c, i) => {
      cards[i].className = `card ${c.state}`;
      const what = c.state === 'down' ? 'verdeckt' : `${isWord(c) ? byId.get(c.photo).text : `Foto ${number.get(c.photo)}`}${c.state === 'found' ? ', gefunden' : ''}`;
      cards[i].setAttribute('aria-label', `Karte ${i + 1}, ${what}`);
    });
    if (players > 1) {
      status.replaceChildren(...game.scores.map((s, p) => h('span', { className: `player p${p}${p === game.current ? ' turn' : ''}`, ariaLabel: `Spieler ${p + 1}: ${count(s, one, many)}${p === game.current ? ', am Zug' : ''}` },
        h('span', { className: 'name' }, `Spieler ${p + 1}`), h('b', {}, String(s)))));
    }
    tick();
  }

  function play(i) {
    const result = flip(game, i);
    if (result === 'ignored') return;
    if (!running) { running = true; lastTick = performance.now(); }
    paint();
    if (result === 'miss') missTimer = setTimeout(() => { resolveMiss(game); paint(); }, (mode === 'lernen' ? 1000 : MISS_MS) * group);
    if (isOver(game)) { running = false; endTimer = setTimeout(finish, 900); }
  }

  async function finish() {
    let title, text;
    if (players === 1) {
      const all = read('best', {});
      const key = bestKey(mode, size), old = all[key];
      const time = Math.floor(seconds);
      const records = [old && game.moves < old.moves && 'wenigste Züge', old && time < old.time && 'schnellste Zeit'].filter(Boolean);
      all[key] = { moves: Math.min(game.moves, old?.moves ?? Infinity), time: Math.min(time, old?.time ?? Infinity) };
      write('best', all);
      title = `Alle ${many} gefunden!`;
      text = `${count(game.moves, 'Zug', 'Züge')} in ${clock(time)} Minuten.${records.length ? ` Neuer Bestwert: ${records.join(' und ')}.` : ''}`;
    } else {
      const win = winners(game);
      title = win.length === 1 ? `Spieler ${win[0] + 1} gewinnt!` : 'Unentschieden!';
      text = game.scores.map((s, p) => `Spieler ${p + 1}: ${s}`).join(' · ');
    }
    const answer = await openDialog(h('h2', {}, title), h('p', {}, text),
      h('div', { className: 'actions' }, h('button', { value: 'back', className: 'quiet' }, 'Zur Sammlung'), h('button', { value: 'again', autofocus: true }, 'Noch einmal')));
    if (!alive()) return;
    if (answer === 'again') route();
    else if (answer === 'back') location.hash = `#/sammlung/${id}`;
  }

  paint();
  layout();
}

// ---- Wegweiser ----
async function route() {
  const me = ++visit;
  const old = cleanup;
  cleanup = [];
  old.forEach((f) => f());
  const [name, ...args] = location.hash.slice(2).split('/');
  const alive = () => me === visit;
  document.body.classList.toggle('playing', name === 'spiel');
  try {
    if (name === 'sammlung') await collectionView(alive, args[0] ?? '');
    else if (name === 'spiel') await gameView(alive, args[0] ?? '', Number(args[1]), Number(args[2]), args[3] ?? '2');
    else if (name === 'einstellungen') await settingsView(alive);
    else await homeView(alive);
  } catch (err) {
    console.error(err);
    if (alive()) view.replaceChildren(h('section', { className: 'empty' }, h('h2', {}, 'Die Fotos lassen sich nicht öffnen'), h('p', {}, 'Der Browser gibt den Speicher nicht frei. Im privaten Modus ist das Spiel oft nicht nutzbar.')));
  }
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); toastEl.classList.remove('show'); route(); });
// iPad als App: oben Platz für Unschärfe-Verlauf und Fensterknöpfe von iPadOS lassen (siehe app.css, .ipad-app)
if (navigator.maxTouchPoints > 1 && /iPad|Macintosh/.test(navigator.userAgent)
  && (navigator.standalone || matchMedia('(display-mode: standalone)').matches)) document.documentElement.classList.add('ipad-app');
route().then(() => {
  const n = store.damaged.count;
  if (n) toast(`${count(n, 'Foto war', 'Fotos waren')} durch einen Fehler in Safari beschädigt und ${n === 1 ? 'wurde' : 'wurden'} entfernt. Was nach einem Dropbox-Abgleich noch fehlt, füge bitte neu hinzu.`, false, 12000);
  return sync.init();
});

// ---- Offline-Betrieb und Updates ----
if ('serviceWorker' in navigator) {
  const sw = navigator.serviceWorker;
  let installed = Boolean(sw.controller); // beim allerersten Start ist die Übernahme kein Update
  sw.addEventListener('controllerchange', () => {
    if (installed) showUpdate();
    installed = true;
  });
  sw.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    let last = Date.now(); // beim Start prüft der Browser selbst
    const check = () => {
      if (document.hidden || Date.now() - last < 60 * 1000) return; // höchstens einmal pro Minute
      last = Date.now();
      reg.update().catch(() => { /* offline: nächstes Mal */ });
    };
    window.addEventListener('focus', check); // am Mac bleibt das Fenster sichtbar, auch wenn man woanders arbeitet
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    setInterval(check, 30 * 60 * 1000); // falls das Programm lange offen bleibt
  }).catch((e) => console.warn('Offline-Betrieb nicht verfügbar', e));
}
// Während eines Spiels bleibt die Leiste verborgen (app.css), denn Neuladen beendet das Spiel.
function showUpdate() {
  if (document.querySelector('.update-bar')) return;
  document.body.append(h('button', { className: 'update-bar', onclick: (e) => { e.target.textContent = 'Wird aktualisiert …'; location.reload(); } }, 'Neue Version verfügbar – tippen zum Aktualisieren'));
}
