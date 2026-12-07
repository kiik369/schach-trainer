// Spielerprofil: erkennt Fehlermotive in analysierten Partien und fasst sie
// über alle Partien zusammen (Elo-Schätzung, Phasen, größte Baustellen).

import { Chess, type Move, type Square } from 'chess.js';
import { analyseGame, CATEGORY_ORDER, reviewKey, type Category, type GameReview, type PositionEval, type Side } from './analysis';
import type { Engine } from './engine';
import { loadHistory, loadReview, storeReview, updateGameStats, type FinishedGame } from './storage';

// ---------- Typen ----------

export type Motif =
  | 'mate_allowed'
  | 'hanging_piece'
  | 'fork_allowed'
  | 'missed_mate'
  | 'missed_fork'
  | 'missed_material'
  | 'positional'
  | 'tempo_loss'
  | 'early_king'
  | 'no_castle';

export type Phase = 'opening' | 'middlegame' | 'endgame';

export interface MotifHit {
  motif: Motif;
  ply: number;
  san: string;
}

export interface GameStats {
  v: 1;
  /** Durchschnittlicher Verlust in Hundertstel-Bauern pro Zug. */
  acpl: number;
  accuracy: number;
  playerMoves: number;
  phase: Record<Phase, { acc: number; n: number }>;
  counts: Record<Category, number>;
  hits: MotifHit[];
}

export const MOTIF_INFO: Record<Motif, { label: string; group: string; tip: string }> = {
  mate_allowed: {
    label: 'Matt zugelassen',
    group: 'Taktik',
    tip: 'Prüfe vor jedem Zug, welche Schachgebote der Gegner danach hat – besonders auf deinen König mit wenig Bauernschutz.',
  },
  hanging_piece: {
    label: 'Figur eingestellt',
    group: 'Taktik',
    tip: 'Frag dich vor jedem Zug: Ist die Figur danach gedeckt? Und was greift der letzte Zug des Gegners an?',
  },
  fork_allowed: {
    label: 'Gabel zugelassen',
    group: 'Taktik',
    tip: 'Achte auf Felder, von denen eine gegnerische Figur zwei deiner Figuren gleichzeitig angreifen kann – vor allem Springerfelder.',
  },
  missed_mate: {
    label: 'Matt verpasst',
    group: 'Taktik',
    tip: 'Suche in jeder Stellung zuerst nach Schachgeboten. Oft steckt ein Matt dahinter.',
  },
  missed_fork: {
    label: 'Gabel verpasst',
    group: 'Taktik',
    tip: 'Schau, ob eine deiner Figuren zwei gegnerische Figuren (oder König und Figur) gleichzeitig angreifen kann.',
  },
  missed_material: {
    label: 'Materialgewinn verpasst',
    group: 'Taktik',
    tip: 'Prüfe vor jedem Zug alle Schlagzüge: Hängt beim Gegner etwas?',
  },
  positional: {
    label: 'Stellungsfehler',
    group: 'Strategie',
    tip: 'Kein direkter taktischer Fehler, aber die Stellung wurde schlechter. Achte auf aktive Figuren und einen sicheren König.',
  },
  tempo_loss: {
    label: 'Tempoverlust in der Eröffnung',
    group: 'Eröffnung',
    tip: 'Ziehe in der Eröffnung jede Figur möglichst nur einmal, bis alle entwickelt sind. Springer und Läufer zuerst.',
  },
  early_king: {
    label: 'König zu früh bewegt',
    group: 'Eröffnung',
    tip: 'Lass den König in der Eröffnung stehen und rochiere – ein wandernder König ist ein leichtes Ziel.',
  },
  no_castle: {
    label: 'Nicht rochiert',
    group: 'Eröffnung',
    tip: 'Rochiere früh, meistens bis Zug 10. Dafür Springer und Läufer zwischen König und Turm zuerst entwickeln.',
  },
};

const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const BAD: Category[] = ['inaccuracy', 'miss', 'mistake', 'blunder'];

// ---------- Hilfsfunktionen für Motive ----------

function playUci(fen: string, uci?: string): { board: Chess; move: Move } | null {
  if (!uci) return null;
  const board = new Chess(fen);
  try {
    const move = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return { board, move };
  } catch {
    return null;
  }
}

/** Welche wertvollen gegnerischen Figuren greift die Figur auf `square` an? (König zählt mit) */
export function forkTargets(board: Chess, square: Square): Square[] {
  const piece = board.get(square);
  if (!piece) return [];
  const enemy = piece.color === 'w' ? 'b' : 'w';
  const targets: Square[] = [];
  for (const row of board.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== enemy) continue;
      if (!board.attackers(cell.square, piece.color).includes(square)) continue;
      const v = PIECE_VALUE[cell.type];
      const defended = board.isAttacked(cell.square, enemy);
      if (cell.type === 'k' || (v >= 3 && (v > PIECE_VALUE[piece.type] || !defended))) targets.push(cell.square);
    }
  }
  return targets;
}

/** Gewinnt dieser Schlagzug Material? (Figur ≥ 3 und ungedeckt oder wertvoller als der Angreifer) */
function winsMaterial(fenBefore: string, move: Move): boolean {
  if (!move.captured || PIECE_VALUE[move.captured] < 3) return false;
  const board = new Chess(fenBefore);
  const owner = move.color === 'w' ? 'b' : 'w';
  const defended = board.isAttacked(move.to, owner);
  return !defended || PIECE_VALUE[move.captured] > PIECE_VALUE[move.piece];
}

function matedBy(p: PositionEval, side: Side): boolean {
  return p.mate !== undefined && p.mate !== 0 && (side === 'white' ? p.mate < 0 : p.mate > 0);
}

function mates(p: PositionEval, side: Side): boolean {
  return p.mate !== undefined && p.mate !== 0 && (side === 'white' ? p.mate > 0 : p.mate < 0);
}

/** Ordnet einen schlechten Zug genau einem Motiv zu (das wichtigste zuerst). */
function classifyMistake(before: PositionEval, after: PositionEval, side: Side): Motif {
  // 1. Matt zugelassen
  if (matedBy(after, side) && !matedBy(before, side)) return 'mate_allowed';
  // 2. Matt verpasst
  if (mates(before, side) && !mates(after, side)) return 'missed_mate';

  const reply = playUci(after.fen, after.bestUci);
  if (reply) {
    // 3. Gegner gewinnt Material durch Schlagen
    if (winsMaterial(after.fen, reply.move)) return 'hanging_piece';
    // 4. Gegner hat eine Gabel
    if (forkTargets(reply.board, reply.move.to).length >= 2) return 'fork_allowed';
  }

  const best = playUci(before.fen, before.bestUci);
  if (best) {
    if (forkTargets(best.board, best.move.to).length >= 2) return 'missed_fork';
    if (winsMaterial(before.fen, best.move)) return 'missed_material';
  }
  return 'positional';
}

/** Eröffnungsgewohnheiten, unabhängig von der Engine. */
function openingHabits(pgn: string, side: Side): MotifHit[] {
  const game = new Chess();
  game.loadPgn(pgn);
  const moves = game.history({ verbose: true });
  const color = side === 'white' ? 'w' : 'b';
  const hits: MotifHit[] = [];
  const board = new Chess();
  // Merkt sich für jedes Feld, welche "Figur" (Startfeld) dort steht und wie oft sie gezogen wurde.
  const idAt = new Map<string, string>();
  const moved = new Map<string, number>();
  let ownMoves = 0;
  let castled = false;

  moves.forEach((m, ply) => {
    const id = idAt.get(m.from) ?? m.from;
    if (m.color === color) {
      ownMoves++;
      const isCastle = m.isKingsideCastle() || m.isQueensideCastle();
      if (isCastle) castled = true;
      const attacked = board.isAttacked(m.from, color === 'w' ? 'b' : 'w');
      const inCheck = board.inCheck();

      if (ownMoves <= 10 && !isCastle && !m.captured && !attacked && !inCheck && m.piece !== 'k') {
        if ((moved.get(id) ?? 0) >= 1) hits.push({ motif: 'tempo_loss', ply, san: m.san });
      }
      if (ownMoves <= 12 && m.piece === 'k' && !isCastle && !inCheck && board.findPiece({ type: 'q', color: 'w' }).length + board.findPiece({ type: 'q', color: 'b' }).length > 0) {
        hits.push({ motif: 'early_king', ply, san: m.san });
      }
      if (ownMoves === 12 && !castled) hits.push({ motif: 'no_castle', ply, san: m.san });
      moved.set(id, (moved.get(id) ?? 0) + 1);
    }
    board.move(m.san);
    idAt.delete(m.from);
    idAt.set(m.to, id);
  });
  // Partie früh verloren, ohne je rochiert zu haben, während der König angegriffen wurde
  if (!castled && ownMoves >= 6 && ownMoves < 12 && game.isCheckmate() && game.turn() === color) {
    const lastOwn = moves.length - 2; // letzter eigener Zug vor dem Matt
    hits.push({ motif: 'no_castle', ply: lastOwn, san: moves[lastOwn].san });
  }
  return hits;
}

function phaseOf(fen: string, ply: number): Phase {
  if (ply < 20) return 'opening';
  const pieces = fen.split(' ')[0].replace(/[^nbrqNBRQ]/g, '').length;
  return pieces <= 6 ? 'endgame' : 'middlegame';
}

// ---------- Auswertung einer Partie ----------

export function computeGameStats(review: GameReview, pgn: string, side: Side): GameStats {
  const clamp = (cp: number) => Math.max(-1000, Math.min(1000, cp));
  const pov = (cp: number) => (side === 'white' ? clamp(cp) : -clamp(cp));
  const phase: GameStats['phase'] = {
    opening: { acc: 0, n: 0 },
    middlegame: { acc: 0, n: 0 },
    endgame: { acc: 0, n: 0 },
  };
  const counts = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, 0])) as Record<Category, number>;
  const hits: MotifHit[] = [];
  let lossSum = 0;
  let accSum = 0;
  let n = 0;

  for (const m of review.moves) {
    if (m.side !== side) continue;
    const before = review.positions[m.ply];
    const after = review.positions[m.ply + 1];
    lossSum += Math.max(0, pov(before.cp) - pov(after.cp));
    accSum += m.accuracy;
    n++;
    counts[m.category]++;
    const ph = phaseOf(before.fen, m.ply);
    phase[ph].acc += m.accuracy;
    phase[ph].n++;
    if (BAD.includes(m.category)) hits.push({ motif: classifyMistake(before, after, side), ply: m.ply, san: m.san });
  }
  for (const p of Object.values(phase)) if (p.n) p.acc /= p.n;
  hits.push(...openingHabits(pgn, side));
  hits.sort((a, b) => a.ply - b.ply);

  return {
    v: 1,
    acpl: n ? lossSum / n : 0,
    accuracy: n ? review.summary[side].accuracy : 0,
    playerMoves: n,
    phase,
    counts,
    hits,
  };
}

/** Sorgt dafür, dass alle gespielten Partien ausgewertet sind (analysiert fehlende mit Stockfish). */
export async function ensureAllStats(
  engine: Engine,
  onProgress: (gameIndex: number, gameCount: number, done: number, total: number) => void,
  isCancelled: () => boolean,
  onGameDone: () => void = () => {},
): Promise<boolean> {
  const missing = loadHistory().filter((g) => !g.stats);
  for (let i = 0; i < missing.length; i++) {
    if (isCancelled()) return false;
    const g = missing[i];
    try {
      const review = await reviewFor(engine, g, (d, t) => onProgress(i + 1, missing.length, d, t), isCancelled);
      if (!review) return false;
      updateGameStats(g.date, computeGameStats(review, g.pgn, g.playerColor));
    } catch (err) {
      // Defekte Partie überspringen, statt das ganze Profil zu blockieren.
      console.warn('Partie konnte nicht ausgewertet werden:', g.date, err);
      continue;
    }
    onGameDone();
  }
  return true;
}

async function reviewFor(
  engine: Engine,
  g: FinishedGame,
  onProgress: (done: number, total: number) => void,
  isCancelled: () => boolean,
): Promise<GameReview | null> {
  const c = new Chess();
  c.loadPgn(g.pgn);
  const cached = loadReview(reviewKey(c.history()));
  if (cached) return cached;
  const review = await analyseGame(engine, g.pgn, onProgress, isCancelled);
  if (review) storeReview(review);
  return review;
}

// ---------- Profil über alle Partien ----------

export interface MotifSummary {
  motif: Motif;
  count: number;
  /** Anteil der Partien, in denen das Motiv vorkam. */
  gameShare: number;
  examples: { date: string; ply: number; san: string }[];
}

export interface Profile {
  games: number;
  analysed: number;
  /** Ausgewertete Partien mit mindestens 5 eigenen Zügen (zählen für Elo und Genauigkeit). */
  rated: number;
  wins: number;
  draws: number;
  losses: number;
  elo: number | null;
  eloConfidence: 'niedrig' | 'mittel' | 'hoch';
  accuracy: number | null;
  trend: { date: string; accuracy: number; elo: number; result: 'win' | 'draw' | 'loss'; level: number }[];
  phase: Record<Phase, { acc: number; n: number }>;
  motifs: MotifSummary[];
  /** Die größten Baustellen (für den adaptiven Trainer). */
  focus: Motif[];
}

/**
 * Grobe Elo-Schätzung aus der Genauigkeit (Erfahrungswerte, stückweise linear).
 * Nur ein Richtwert – echte Elo entsteht aus Ergebnissen gegen bewertete Gegner.
 */
export function eloFromAccuracy(acc: number): number {
  const table: [number, number][] = [
    [40, 300], [50, 450], [60, 700], [70, 1000], [80, 1450], [87, 1900], [92, 2400], [96, 2800],
  ];
  if (acc <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [a1, e1] = table[i];
    const [a0, e0] = table[i - 1];
    if (acc <= a1) return Math.round((e0 + ((acc - a0) / (a1 - a0)) * (e1 - e0)) / 10) * 10;
  }
  return table[table.length - 1][1];
}

function outcome(g: FinishedGame): 'win' | 'draw' | 'loss' {
  if (g.result === '1/2-1/2') return 'draw';
  const whiteWon = g.result === '1-0';
  return whiteWon === (g.playerColor === 'white') ? 'win' : 'loss';
}

export function computeProfile(history: FinishedGame[] = loadHistory()): Profile {
  const analysed = history.filter((g) => g.stats && g.stats.playerMoves > 0);
  // Sehr kurze Partien (z. B. früh aufgegeben) verfälschen Genauigkeit und Elo.
  const rated = analysed.filter((g) => g.stats!.playerMoves >= 5);
  const recent = rated.slice(-10);

  const phase: Profile['phase'] = {
    opening: { acc: 0, n: 0 },
    middlegame: { acc: 0, n: 0 },
    endgame: { acc: 0, n: 0 },
  };
  for (const g of recent) {
    for (const k of Object.keys(phase) as Phase[]) {
      const p = g.stats!.phase[k];
      phase[k].acc += p.acc * p.n;
      phase[k].n += p.n;
    }
  }
  for (const p of Object.values(phase)) if (p.n) p.acc /= p.n;

  const byMotif = new Map<Motif, MotifSummary>();
  for (const g of analysed) {
    const seen = new Set<Motif>();
    for (const h of g.stats!.hits) {
      const s = byMotif.get(h.motif) ?? { motif: h.motif, count: 0, gameShare: 0, examples: [] };
      s.count++;
      s.examples.push({ date: g.date, ply: h.ply, san: h.san });
      if (!seen.has(h.motif)) s.gameShare++;
      seen.add(h.motif);
      byMotif.set(h.motif, s);
    }
  }
  const motifs = [...byMotif.values()]
    .map((s) => ({ ...s, gameShare: s.gameShare / analysed.length, examples: s.examples.slice(-5).reverse() }))
    .sort((a, b) => b.count - a.count);

  // Baustellen: Stellungsfehler sind zu allgemein, um gezielt zu trainieren.
  const focus = motifs.filter((m) => m.motif !== 'positional' && m.gameShare >= 0.25).slice(0, 3).map((m) => m.motif);

  const accuracy = recent.length ? recent.reduce((a, g) => a + g.stats!.accuracy, 0) / recent.length : null;
  const results = history.map(outcome);

  return {
    games: history.length,
    analysed: analysed.length,
    rated: rated.length,
    wins: results.filter((r) => r === 'win').length,
    draws: results.filter((r) => r === 'draw').length,
    losses: results.filter((r) => r === 'loss').length,
    elo: accuracy === null ? null : eloFromAccuracy(accuracy),
    eloConfidence: recent.length >= 8 ? 'hoch' : recent.length >= 4 ? 'mittel' : 'niedrig',
    accuracy,
    trend: rated.map((g) => ({
      date: g.date,
      accuracy: g.stats!.accuracy,
      elo: eloFromAccuracy(g.stats!.accuracy),
      result: outcome(g),
      level: g.level,
    })),
    phase,
    motifs,
    focus,
  };
}

