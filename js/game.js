// Spielregeln, ohne Oberfläche und ohne Zeitgeber.
// Spielarten: cards = Karten je Foto, sizes = wie viele verschiedene Fotos.
// Bei „Lernen“ zeigt eine Karte das Foto und die andere das Wort dazu.
export const MODES = {
  2: { label: 'Paare', one: 'Paar', many: 'Paare', cards: 2, sizes: [6, 10, 15, 21, 32] },
  3: { label: 'Drillinge', one: 'Drilling', many: 'Drillinge', cards: 3, sizes: [4, 6, 10] },
  4: { label: 'Vierlinge', one: 'Vierling', many: 'Vierlinge', cards: 4, sizes: [3, 5, 8] },
  lernen: { label: 'Lernen', one: 'Paar', many: 'Paare', cards: 2, sizes: [6, 10, 15, 21, 32] },
};

// Fotos, mit denen man lernen kann: mit Wort und jedes Wort nur einmal, sonst wäre unklar, was zusammengehört.
export function learnable(photos) {
  const seen = new Set();
  return photos.filter(({ text }) => {
    const key = text?.toLocaleLowerCase('de');
    return key && !seen.has(key) && seen.add(key);
  });
}

export function shuffle(list, rng = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function createGame(photoIds, { group = 2, players = 1, rng = Math.random } = {}) {
  return {
    cards: shuffle(photoIds.flatMap((photo) => Array.from({ length: group }, (_, side) => ({ photo, side }))), rng).map((c) => ({ ...c, state: 'down', by: null })),
    open: [],
    locked: false,
    group,
    players,
    current: 0,
    scores: Array(players).fill(0),
    moves: 0,
  };
}

// Ein Zug sind immer so viele Karten, wie zur Gruppe gehören (2, 3 oder 4). Danach: alle gleich ('match') oder nicht ('miss').
// Nach 'miss' bleiben die Karten offen und alles ist gesperrt, bis resolveMiss() aufgerufen wird.
export function flip(game, i) {
  const card = game.cards[i];
  if (!card || card.state !== 'down' || game.locked) return 'ignored';
  card.state = 'up';
  game.open.push(i);
  if (game.open.length === 1) return 'first';
  if (game.open.length < game.group) return 'more';
  game.moves++;
  const turned = game.open.map((k) => game.cards[k]);
  if (turned.some((c) => c.photo !== card.photo)) {
    game.locked = true;
    return 'miss';
  }
  for (const c of turned) { c.state = 'found'; c.by = game.current; }
  game.scores[game.current]++;
  game.open = [];
  return 'match';
}

export function resolveMiss(game) {
  if (!game.locked) return;
  game.locked = false;
  for (const i of game.open) game.cards[i].state = 'down';
  game.open = [];
  game.current = (game.current + 1) % game.players;
}

export const isOver = (game) => game.cards.every((c) => c.state === 'found');

export function winners(game) {
  const top = Math.max(...game.scores);
  return game.scores.flatMap((s, i) => (s === top ? [i] : []));
}

// Spaltenzahl, bei der quadratische Karten die Fläche w × h am besten ausnutzen.
export function bestGrid(n, w, h, gap) {
  let best = { cols: 1, rows: n, size: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const size = Math.floor(Math.min((w - gap * (cols - 1)) / cols, (h - gap * (rows - 1)) / rows));
    if (size > best.size) best = { cols, rows, size };
  }
  return best;
}
