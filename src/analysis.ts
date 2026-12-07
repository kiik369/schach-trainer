// Partieanalyse: bewertet jede Stellung mit Stockfish, ordnet jeden Zug ein
// und berechnet die Genauigkeit beider Seiten.

import { Chess, type Move, type Square } from 'chess.js';
import type { Engine, EngineLine } from './engine';

export type Category = 'brilliant' | 'best' | 'great' | 'good' | 'inaccuracy' | 'miss' | 'mistake' | 'blunder';
export type Side = 'white' | 'black';

export const CATEGORY_INFO: Record<Category, { label: string; symbol: string; color: string }> = {
  brilliant: { label: 'Brillant', symbol: '!!', color: '#2bc4b0' },
  best: { label: 'Bester Zug', symbol: '★', color: '#6aa84f' },
  great: { label: 'Sehr gut', symbol: '✓', color: '#93c47d' },
  good: { label: 'Gut', symbol: '•', color: '#a8b49a' },
  inaccuracy: { label: 'Ungenau', symbol: '?!', color: '#e6c34a' },
  miss: { label: 'Verpasst', symbol: '✗', color: '#d77fb3' },
  mistake: { label: 'Fehler', symbol: '?', color: '#e8873a' },
  blunder: { label: 'Patzer', symbol: '??', color: '#e0524d' },
};

export const CATEGORY_ORDER: Category[] = ['brilliant', 'best', 'great', 'good', 'inaccuracy', 'miss', 'mistake', 'blunder'];

/** Bewertung einer Stellung, immer aus Sicht von Weiß. */
export interface PositionEval {
  fen: string;
  /** Hundertstel-Bauern aus Sicht von Weiß (Matt wird als ±10000 abgebildet). */
  cp: number;
  /** Matt in n aus Sicht von Weiß (positiv = Weiß setzt matt). */
  mate?: number;
  /** Bester Zug in UCI-Notation (fehlt bei Partieende). */
  bestUci?: string;
  /** Beste Fortsetzung in SAN, ab dieser Stellung. */
  pvSan: string[];
}

export interface MoveReview {
  ply: number; // 0 = erster Zug von Weiß
  side: Side;
  san: string;
  uci: string;
  from: Square;
  to: Square;
  category: Category;
  /** Gewinnchance (aus Sicht des Ziehenden) vor und nach dem Zug, 0–100. */
  winBefore: number;
  winAfter: number;
  accuracy: number;
  bestSan?: string;
  bestUci?: string;
  /** Kurze Erklärung in Textform. */
  comment: string;
}

export interface SideSummary {
  accuracy: number;
  counts: Record<Category, number>;
}

export interface GameReview {
  key: string;
  positions: PositionEval[];
  moves: MoveReview[];
  summary: Record<Side, SideSummary>;
}

const MATE_CP = 10000;
export const ANALYSIS_DEPTH = 14;

// ---------- Mathematik ----------

/** Gewinnchance in % aus Sicht von Weiß (Formel wie bei Lichess). */
export function winPercent(cpWhite: number): number {
  const cp = Math.max(-1000, Math.min(1000, cpWhite));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/** Genauigkeit eines einzelnen Zuges anhand des Verlusts an Gewinnchance. */
export function moveAccuracy(winLoss: number): number {
  const acc = 103.1668100711649 * Math.exp(-0.04354415386753951 * Math.max(0, winLoss)) - 3.166924740191411;
  return Math.max(0, Math.min(100, acc));
}

function gameAccuracy(values: number[]): number {
  if (values.length === 0) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const harmonic = values.length / values.reduce((a, b) => a + 1 / Math.max(b, 1), 0);
  return (mean + harmonic) / 2;
}

const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE_NAME: Record<string, string> = { p: 'Bauer', n: 'Springer', b: 'Läufer', r: 'Turm', q: 'Dame', k: 'König' };
const PIECE_ACC: Record<string, string> = { p: 'den Bauern', n: 'den Springer', b: 'den Läufer', r: 'den Turm', q: 'die Dame', k: 'den König' };

// ---------- Engine-Auswertung ----------

function lineToWhite(line: EngineLine | undefined, fen: string): { cp: number; mate?: number } {
  const whiteToMove = fen.split(' ')[1] === 'w';
  const sign = whiteToMove ? 1 : -1;
  if (!line) return { cp: 0 };
  if (line.mate !== undefined) {
    const m = line.mate * sign;
    return { cp: m > 0 ? MATE_CP - Math.abs(m) : -MATE_CP + Math.abs(m), mate: m };
  }
  return { cp: (line.cp ?? 0) * sign };
}

function uciToSanLine(fen: string, uciMoves: string[], max = 8): string[] {
  const c = new Chess(fen);
  const out: string[] = [];
  for (const u of uciMoves.slice(0, max)) {
    try {
      out.push(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san);
    } catch {
      break;
    }
  }
  return out;
}

async function evaluatePosition(engine: Engine, fen: string): Promise<PositionEval> {
  const c = new Chess(fen);
  if (c.isCheckmate()) {
    // Die Seite am Zug ist matt.
    return { fen, cp: c.turn() === 'w' ? -MATE_CP : MATE_CP, mate: 0, pvSan: [] };
  }
  if (c.isDraw() || c.isStalemate()) return { fen, cp: 0, pvSan: [] };
  const [line] = await engine.analyse(fen, ANALYSIS_DEPTH, 1);
  const { cp, mate } = lineToWhite(line, fen);
  return { fen, cp, mate, bestUci: line?.pv[0], pvSan: uciToSanLine(fen, line?.pv ?? []) };
}

// ---------- Einordnung ----------

/** Liegt die gezogene Figur nach dem Zug ungedeckt oder günstig schlagbar? (Grobe Opfer-Erkennung) */
function isSacrifice(fenAfter: string, move: Move): boolean {
  if (move.piece === 'p' || move.piece === 'k') return false;
  const c = new Chess(fenAfter);
  const captures = c.moves({ verbose: true }).filter((m) => m.to === move.to && m.captured);
  if (captures.length === 0) return false;
  const value = PIECE_VALUE[move.piece];
  const gained = move.captured ? PIECE_VALUE[move.captured] : 0;
  const cheapestAttacker = Math.min(...captures.map((m) => PIECE_VALUE[m.piece] || 100));
  const defended = c.isAttacked(move.to, move.color);
  // Opfer: Figur geht mit Materialverlust verloren.
  return value > gained && (!defended || cheapestAttacker < value);
}

function categorize(
  loss: number,
  isBest: boolean,
  winBefore: number,
  winAfter: number,
  opponentGaveChance: boolean,
  sacrifice: boolean,
): Category {
  if (isBest && sacrifice && winBefore < 90 && winAfter >= 50) return 'brilliant';
  if (isBest || loss < 0.5) return 'best';
  if (loss < 2) return 'great';
  if (loss < 5) return 'good';
  if (opponentGaveChance && loss < 20) return 'miss';
  if (loss < 10) return 'inaccuracy';
  if (loss < 20) return 'mistake';
  return 'blunder';
}

function describeEval(p: PositionEval): string {
  if (p.mate === 0) return 'Schachmatt';
  if (p.mate !== undefined && p.mate !== 0) return p.mate > 0 ? `Weiß setzt in ${p.mate} matt` : `Schwarz setzt in ${-p.mate} matt`;
  const v = (p.cp / 100).toFixed(1);
  return p.cp > 0 ? `+${v}` : v;
}

function buildComment(r: MoveReview, before: PositionEval, after: PositionEval, move: Move): string {
  const info = CATEGORY_INFO[r.category];
  const parts: string[] = [];
  const moveName = `${Math.floor(r.ply / 2) + 1}${r.side === 'white' ? '.' : '…'} ${r.san}`;

  if (r.category === 'brilliant') parts.push(`${moveName} ist brillant: ein starkes Opfer.`);
  else if (r.category === 'best') parts.push(`${moveName} ist der beste Zug.`);
  else parts.push(`${moveName}: ${info.label}.`);

  const isBad = ['inaccuracy', 'miss', 'mistake', 'blunder'].includes(r.category);

  // Was droht nach dem Zug? (Antwort der Engine)
  if (isBad && after.bestUci) {
    const c = new Chess(after.fen);
    try {
      const reply = c.move({ from: after.bestUci.slice(0, 2), to: after.bestUci.slice(2, 4), promotion: after.bestUci[4] });
      const moverMated = after.mate !== undefined && (r.side === 'white' ? after.mate < 0 : after.mate > 0);
      if (moverMated) parts.push(`Danach kann der Gegner in ${Math.abs(after.mate!)} Zug${Math.abs(after.mate!) > 1 ? 'en' : ''} mattsetzen (${reply.san}).`);
      else if (reply.captured && PIECE_VALUE[reply.captured] >= 3) parts.push(`Danach kann der Gegner mit ${reply.san} ${PIECE_ACC[reply.captured]} schlagen.`);
    } catch {
      /* ignorieren */
    }
  }

  if (isBad && r.bestSan) {
    let tip = `Besser war ${r.bestSan}`;
    const c = new Chess(before.fen);
    try {
      const best = c.move({ from: r.bestUci!.slice(0, 2), to: r.bestUci!.slice(2, 4), promotion: r.bestUci![4] });
      if (c.isCheckmate()) tip += ' – das wäre Schachmatt gewesen';
      else if (best.captured && PIECE_VALUE[best.captured] >= 3) tip += ` (gewinnt ${PIECE_ACC[best.captured]})`;
    } catch {
      /* ignorieren */
    }
    parts.push(`${tip}.`);
    if (r.category === 'miss') parts.push('Der Gegner hatte dir gerade eine Chance gegeben.');
  }

  if (r.category === 'brilliant') parts.push(`${PIECE_NAME[move.piece]} wird geopfert, aber es lohnt sich.`);
  parts.push(`Bewertung: ${describeEval(after)}.`);
  return parts.join(' ');
}

// ---------- Hauptfunktion ----------

export function reviewKey(pgnMoves: string[]): string {
  return pgnMoves.join(' ');
}

export async function analyseGame(
  engine: Engine,
  pgn: string,
  onProgress: (done: number, total: number) => void,
  isCancelled: () => boolean,
): Promise<GameReview | null> {
  const game = new Chess();
  game.loadPgn(pgn);
  const moves = game.history({ verbose: true });

  const replay = new Chess();
  const fens = [replay.fen()];
  for (const m of moves) {
    replay.move(m.san);
    fens.push(replay.fen());
  }

  const positions: PositionEval[] = [];
  for (let i = 0; i < fens.length; i++) {
    if (isCancelled()) return null;
    positions.push(await evaluatePosition(engine, fens[i]));
    onProgress(i + 1, fens.length);
  }

  const reviews: MoveReview[] = [];
  const accs: Record<Side, number[]> = { white: [], black: [] };
  const counts = (): Record<Category, number> =>
    Object.fromEntries(CATEGORY_ORDER.map((c) => [c, 0])) as Record<Category, number>;
  const summary: Record<Side, SideSummary> = {
    white: { accuracy: 0, counts: counts() },
    black: { accuracy: 0, counts: counts() },
  };

  let prevLoss = 0;
  moves.forEach((m, i) => {
    const side: Side = m.color === 'w' ? 'white' : 'black';
    const before = positions[i];
    const after = positions[i + 1];
    const pov = (cp: number) => (side === 'white' ? winPercent(cp) : 100 - winPercent(cp));
    const winBefore = pov(before.cp);
    const winAfter = pov(after.cp);
    const loss = Math.max(0, winBefore - winAfter);
    const uci = m.from + m.to + (m.promotion ?? '');
    const isBest = before.bestUci === uci;
    let category = categorize(loss, isBest, winBefore, winAfter, prevLoss >= 10, isSacrifice(after.fen, m));
    // Ein Zug, der ein schnelles Matt zulässt, ist immer ein Patzer (außer man war ohnehin schon matt).
    const matedBy = (p: PositionEval) => p.mate !== undefined && (side === 'white' ? p.mate < 0 : p.mate > 0);
    if (matedBy(after) && Math.abs(after.mate!) <= 3 && !matedBy(before)) category = 'blunder';

    const review: MoveReview = {
      ply: i,
      side,
      san: m.san,
      uci,
      from: m.from,
      to: m.to,
      category,
      winBefore,
      winAfter,
      accuracy: moveAccuracy(loss),
      bestUci: before.bestUci,
      bestSan: before.pvSan[0],
      comment: '',
    };
    review.comment = buildComment(review, before, after, m);
    reviews.push(review);
    accs[side].push(review.accuracy);
    summary[side].counts[category]++;
    prevLoss = loss;
  });

  summary.white.accuracy = gameAccuracy(accs.white);
  summary.black.accuracy = gameAccuracy(accs.black);

  return { key: reviewKey(moves.map((m) => m.san)), positions, moves: reviews, summary };
}

/** Die größten Fehler einer Seite (für „Schlüsselmomente“). */
export function keyMoments(review: GameReview, side: Side, max = 3): MoveReview[] {
  return review.moves
    .filter((m) => m.side === side && ['inaccuracy', 'miss', 'mistake', 'blunder'].includes(m.category))
    .sort((a, b) => b.winBefore - b.winAfter - (a.winBefore - a.winAfter))
    .slice(0, max)
    .sort((a, b) => a.ply - b.ply);
}
