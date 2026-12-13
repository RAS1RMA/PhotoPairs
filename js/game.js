// Spielregeln, ohne Oberfläche und ohne Zeitgeber.
export const SIZES = [6, 10, 15, 21, 32]; // Paare

export function shuffle(list, rng = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function createGame(photoIds, { players = 1, rng = Math.random } = {}) {
  return {
    cards: shuffle([...photoIds, ...photoIds], rng).map((photo) => ({ photo, state: 'down', by: null })),
    open: [],
    players,
    current: 0,
    scores: Array(players).fill(0),
    moves: 0,
  };
}

// Nach 'miss' bleiben beide Karten offen und alles ist gesperrt, bis resolveMiss() aufgerufen wird.
export function flip(game, i) {
  const card = game.cards[i];
  if (!card || card.state !== 'down' || game.open.length === 2) return 'ignored';
  card.state = 'up';
  game.open.push(i);
  if (game.open.length === 1) return 'first';
  game.moves++;
  const pair = game.open.map((k) => game.cards[k]);
  if (pair[0].photo !== pair[1].photo) return 'miss';
  for (const c of pair) { c.state = 'found'; c.by = game.current; }
  game.scores[game.current]++;
  game.open = [];
  return 'match';
}

export function resolveMiss(game) {
  if (game.open.length !== 2) return;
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
