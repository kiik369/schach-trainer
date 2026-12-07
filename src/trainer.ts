// Adaptiver Trainer: spielt so stark wie eine gewünschte Elo und wählt unter
// gleich guten Zügen bevorzugt solche, die deine Baustellen auf die Probe stellen.
// Er spielt dafür nie absichtlich schlechte Züge – er wählt nur zwischen guten Alternativen.

import { Chess, type Color as ChessColor, type Square } from 'chess.js';
import type { Engine } from './engine';
import { computeProfile, forkTargets, type Motif, type Phase } from './profile';

export type TestKind = 'threat' | 'fork' | 'king' | 'endgame';

export const TEST_INFO: Record<TestKind, { label: string; note: string }> = {
  threat: {
    label: 'Drohungen erkennen',
    note: 'Der Trainer hat hier gezielt eine Drohung gegen eine deiner Figuren aufgebaut.',
  },
  fork: {
    label: 'Gabeln erkennen',
    note: 'Der Trainer hat hier eine mögliche Gabel vorbereitet.',
  },
  king: {
    label: 'Königssicherheit',
    note: 'Der Trainer hat hier gezielt Druck auf deinen König gemacht.',
  },
  endgame: {
    label: 'Endspiel',
    note: 'Der Trainer hat hier Figuren getauscht, um in Richtung Endspiel zu steuern.',
  },
};

/** Welche Prüfung passt zu welcher Baustelle? */
const FOCUS_TEST: Partial<Record<Motif, TestKind>> = {
  hanging_piece: 'threat',
  missed_material: 'threat',
  tempo_loss: 'threat',
  fork_allowed: 'fork',
  missed_fork: 'fork',
  mate_allowed: 'king',
  missed_mate: 'king',
  no_castle: 'king',
  early_king: 'king',
};

export interface TrainerPlan {
  elo: number;
  tests: TestKind[];
}

export interface TrainerChoice {
  uci: string;
  test?: TestKind;
}

// ---------- Trainer-Stärke ----------

const STORE_TRAINER = 'schach.trainer';
const MIN_ELO = 400;
const MAX_ELO = 2600;
/** Der Trainer spielt etwas stärker als du, damit es fordernd bleibt. */
const EDGE = 100;

interface TrainerState {
  elo: number;
  games: number;
}

function loadState(): TrainerState | null {
  try {
    return JSON.parse(localStorage.getItem(STORE_TRAINER) ?? '') as TrainerState;
  } catch {
    return null;
  }
}

/** Aktuelle Stärke des Trainers. Startwert: deine geschätzte Elo + 100 (oder 800 ohne Profil). */
export function trainerElo(): number {
  const s = loadState();
  if (s) return s.elo;
  const profile = computeProfile();
  return clampElo(profile.elo !== null ? profile.elo + EDGE : 800);
}

/** Passt die Stärke nach einer Partie an und liefert die neue Elo. */
export function updateTrainerElo(outcome: 'win' | 'draw' | 'loss'): { before: number; after: number } {
  const before = trainerElo();
  const delta = outcome === 'win' ? 60 : outcome === 'draw' ? 15 : -40;
  const after = clampElo(before + delta);
  const games = (loadState()?.games ?? 0) + 1;
  localStorage.setItem(STORE_TRAINER, JSON.stringify({ elo: after, games } satisfies TrainerState));
  return { before, after };
}

function clampElo(elo: number): number {
  return Math.round(Math.max(MIN_ELO, Math.min(MAX_ELO, elo)) / 10) * 10;
}

/** Was soll der Trainer in der nächsten Partie üben? */
export function makePlan(): TrainerPlan {
  const profile = computeProfile();
  const tests = new Set<TestKind>();
  for (const m of profile.focus) {
    const t = FOCUS_TEST[m];
    if (t) tests.add(t);
  }
  const weakPhase = weakestPhase(profile.phase);
  if (weakPhase === 'endgame') tests.add('endgame');
  return { elo: trainerElo(), tests: [...tests] };
}

function weakestPhase(phase: Record<Phase, { acc: number; n: number }>): Phase | undefined {
  return (Object.keys(phase) as Phase[]).filter((k) => phase[k].n >= 10).sort((a, b) => phase[a].acc - phase[b].acc)[0];
}

// ---------- Spielstärke ----------

/** Suchtiefe: schwache Stufen rechnen weniger weit. */
function depthFor(elo: number): number {
  return Math.round(Math.max(3, Math.min(13, 3 + (elo - 400) / 200)));
}

/** Wie viel schlechter (in Hundertstel-Bauern) darf ein Zug höchstens sein? */
function maxLossFor(elo: number): number {
  return Math.max(10, 650 * Math.exp(-(elo - 400) / 450));
}

/** "Temperatur" der Zufallsauswahl: je höher, desto eher wird ein schwächerer Zug gewählt. */
function temperatureFor(elo: number): number {
  return Math.max(4, 260 * Math.exp(-(elo - 400) / 420));
}

/** Wahrscheinlichkeit für einen "menschlichen Aussetzer" (nur auf niedrigen Stufen). */
function slipChanceFor(elo: number): number {
  return Math.max(0, 0.2 * (1 - (elo - 400) / 1000));
}

/** Schwache Stufen betrachten mehr Kandidaten, damit auch schlechtere Züge vorkommen. */
function candidateCount(elo: number): number {
  return elo < 1200 ? 10 : 6;
}

/** Prüfungen bekommen nur einen Bonus, wenn der Zug fast so gut ist wie der beste. */
const TEST_MAX_LOSS = 50;
const TEST_BONUS = 3;

// ---------- Zugauswahl ----------

export async function chooseMove(engine: Engine, fen: string, plan: TrainerPlan): Promise<TrainerChoice | null> {
  const lines = (await engine.analyse(fen, depthFor(plan.elo), candidateCount(plan.elo))).filter((l) => l.pv.length > 0);
  if (lines.length === 0) return null;

  const score = (l: (typeof lines)[number]) =>
    l.mate !== undefined ? (l.mate > 0 ? 100000 - l.mate * 100 : -100000 - l.mate * 100) : (l.cp ?? 0);
  const best = Math.max(...lines.map(score));
  const maxLoss = maxLossFor(plan.elo);
  const temp = temperatureFor(plan.elo);

  const candidates = lines
    .map((l) => ({ uci: l.pv[0], loss: Math.min(2000, best - score(l)) }))
    .filter((c) => c.loss <= maxLoss || c.loss === 0);

  // Gelegentlicher Aussetzer: irgendein Kandidat, der nicht völlig katastrophal ist.
  if (Math.random() < slipChanceFor(plan.elo)) {
    const pool = lines.map((l) => ({ uci: l.pv[0], loss: best - score(l) })).filter((c) => c.loss <= 900);
    if (pool.length) return { uci: pool[Math.floor(Math.random() * pool.length)].uci };
  }

  const weighted = candidates.map((c) => {
    let weight = Math.exp(-c.loss / temp);
    let test: TestKind | undefined;
    if (plan.tests.length && c.loss <= TEST_MAX_LOSS) {
      test = testsOf(fen, c.uci).find((t) => plan.tests.includes(t));
      if (test) weight *= TEST_BONUS;
    }
    return { ...c, weight, test };
  });

  const total = weighted.reduce((a, c) => a + c.weight, 0);
  let r = Math.random() * total;
  for (const c of weighted) {
    r -= c.weight;
    if (r <= 0) return { uci: c.uci, test: c.test };
  }
  return { uci: weighted[0].uci, test: weighted[0].test };
}

// ---------- Welche Baustelle prüft ein Zug? ----------

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

function testsOf(fen: string, uci: string): TestKind[] {
  const before = new Chess(fen);
  const ai = before.turn();
  const player: ChessColor = ai === 'w' ? 'b' : 'w';
  const after = new Chess(fen);
  let move;
  try {
    move = after.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return [];
  }
  const tests: TestKind[] = [];

  if (threats(after, ai) > threats(before, ai)) tests.push('threat');
  if (hasForkNext(after, ai)) tests.push('fork');
  if (after.inCheck() || kingPressure(after, ai, player) >= kingPressure(before, ai, player) + 2) tests.push('king');
  if (move.captured && VALUE[move.captured] >= 3 && VALUE[move.captured] === VALUE[move.piece]) tests.push('endgame');
  return tests;
}

/** Wie viele wertvolle Figuren des Gegners sind von `ai` bedroht (ungedeckt oder von billigerer Figur angegriffen)? */
function threats(board: Chess, ai: ChessColor): number {
  const player: ChessColor = ai === 'w' ? 'b' : 'w';
  let n = 0;
  for (const row of board.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== player || VALUE[cell.type] < 3 || cell.type === 'k') continue;
      const attackers = board.attackers(cell.square, ai);
      if (!attackers.length) continue;
      const cheapest = Math.min(...attackers.map((s) => VALUE[board.get(s)!.type]));
      if (!board.isAttacked(cell.square, player) || cheapest < VALUE[cell.type]) n++;
    }
  }
  return n;
}

/** Hätte `ai` im nächsten Zug eine Gabel, wenn der Gegner nicht aufpasst? */
function hasForkNext(board: Chess, ai: ChessColor): boolean {
  const parts = board.fen().split(' ');
  parts[1] = ai;
  parts[3] = '-';
  let sim: Chess;
  try {
    sim = new Chess(parts.join(' '));
  } catch {
    return false;
  }
  const player: ChessColor = ai === 'w' ? 'b' : 'w';
  const playerKing = sim.findPiece({ type: 'k', color: player })[0];
  if (!playerKing || sim.isAttacked(playerKing, ai)) return false;

  for (const m of sim.moves({ verbose: true })) {
    sim.move(m);
    const forks = forkTargets(sim, m.to as Square).length >= 2;
    // Die gabelnde Figur darf nicht einfach geschlagen werden können.
    const safe = !sim.isAttacked(m.to as Square, player) || VALUE[m.piece] <= 3;
    sim.undo();
    if (forks && safe) return true;
  }
  return false;
}

/** Wie viele Angriffe hat `ai` auf die Felder rund um den gegnerischen König? */
function kingPressure(board: Chess, ai: ChessColor, player: ChessColor): number {
  const king = board.findPiece({ type: 'k', color: player })[0];
  if (!king) return 0;
  const f = king.charCodeAt(0);
  const r = Number(king[1]);
  let n = 0;
  for (let df = -1; df <= 1; df++) {
    for (let dr = -1; dr <= 1; dr++) {
      const file = f + df;
      const rank = r + dr;
      if (file < 97 || file > 104 || rank < 1 || rank > 8) continue;
      n += board.attackers(`${String.fromCharCode(file)}${rank}` as Square, ai).length;
    }
  }
  return n;
}
