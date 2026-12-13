// Spielregeln, ohne Oberfläche und ohne Zeitgeber.
// Spielarten: wie oft jedes Foto auf dem Tisch liegt. sizes = wie viele verschiedene Fotos.
export const MODES = {
  2: { one: 'Paar', many: 'Paare', sizes: [6, 10, 15, 21, 32] },
  3: { one: 'Drilling', many: 'Drillinge', sizes: [4, 6, 10] },
  4: { one: 'Vierling', many: 'Vierlinge', sizes: [3, 5, 8] },
};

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
    cards: shuffle(photoIds.flatMap((id) => Array(group).fill(id)), rng).map((photo) => ({ photo, state: 'down', by: null })),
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
