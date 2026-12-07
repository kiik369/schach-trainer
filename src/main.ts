import { Chess, type Square } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import './style.css';
import { Engine, levelToOptions } from './engine';
import { AnalysisView, categoryBrushes } from './analysisView';
import { ProfileView } from './profileView';
import { computeGameStats } from './profile';
import { addGame, loadHistory, updateGameStats, type Color } from './storage';

type Promo = 'q' | 'r' | 'b' | 'n';

interface SavedGame {
  pgn: string;
  playerColor: Color;
  level: number;
}

const STORE_CURRENT = 'schach.current';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $('status');
const movesEl = $<HTMLOListElement>('moves');
const opponentEl = $('opponent');
const meEl = $('me');
const form = $<HTMLFormElement>('new-game');
const levelOut = $<HTMLOutputElement>('level-out');
const promoEl = $('promotion');
const levelInput = form.elements.namedItem('level') as HTMLInputElement;
const colorSelect = form.elements.namedItem('color') as HTMLSelectElement;
const playPanel = $('play-panel');
const historyEl = $<HTMLUListElement>('history');

const engine = new Engine(`${import.meta.env.BASE_URL}engine/stockfish-19-lite-single.js`);

let chess = new Chess();
let playerColor: Color = 'white';
let level = 3;
let thinking = false;
let resigned = false;
/** Wird bei jeder neuen Partie / Rücknahme erhöht, damit veraltete KI-Antworten verworfen werden. */
let generation = 0;

const cg: Api = Chessground($('board'), {
  coordinates: true,
  animation: { duration: 200 },
  highlight: { lastMove: true, check: true },
  movable: { free: false, showDests: true, events: { after: onUserMove } },
  premovable: { enabled: false },
});
cg.state.drawable.brushes = { ...cg.state.drawable.brushes, ...categoryBrushes() };

const analysis = new AnalysisView(cg, engine, () => {
  playPanel.hidden = false;
  cg.set({ orientation: playerColor });
  refresh();
  renderHistory();
  if (!isOver() && turnColor() !== playerColor) void aiMove();
});

// ---------- Brett & Anzeige ----------

function turnColor(): Color {
  return chess.turn() === 'w' ? 'white' : 'black';
}

function isOver(): boolean {
  return resigned || chess.isGameOver();
}

function legalDests(): Map<Key, Key[]> {
  const dests = new Map<Key, Key[]>();
  for (const m of chess.moves({ verbose: true })) {
    const list = dests.get(m.from) ?? [];
    list.push(m.to);
    dests.set(m.from, list);
  }
  return dests;
}

function syncBoard(): void {
  const last = chess.history({ verbose: true }).at(-1);
  const myTurn = turnColor() === playerColor && !isOver() && !thinking;
  cg.set({
    fen: chess.fen(),
    orientation: cg.state.orientation,
    turnColor: turnColor(),
    lastMove: last ? [last.from, last.to] : undefined,
    check: chess.inCheck() ? turnColor() : false,
    movable: { color: myTurn ? playerColor : undefined, dests: myTurn ? legalDests() : new Map() },
  });
}

function renderMoves(): void {
  const hist = chess.history();
  movesEl.innerHTML = '';
  for (let i = 0; i < hist.length; i += 2) {
    const li = document.createElement('li');
    for (const j of [i, i + 1]) {
      if (j >= hist.length) break;
      const span = document.createElement('span');
      span.textContent = hist[j];
      if (j === hist.length - 1) span.className = 'last';
      li.append(span);
    }
    movesEl.append(li);
  }
  movesEl.parentElement!.scrollTop = movesEl.parentElement!.scrollHeight;
}

function resultText(): { text: string; result: string } | null {
  const winner = (c: Color) => (c === playerColor ? 'Du hast gewonnen' : 'Die KI hat gewonnen');
  if (resigned) return { text: 'Du hast aufgegeben.', result: playerColor === 'white' ? '0-1' : '1-0' };
  if (chess.isCheckmate()) {
    const w: Color = turnColor() === 'white' ? 'black' : 'white';
    return { text: `Schachmatt! ${winner(w)}.`, result: w === 'white' ? '1-0' : '0-1' };
  }
  if (chess.isStalemate()) return { text: 'Remis durch Patt.', result: '1/2-1/2' };
  if (chess.isThreefoldRepetition()) return { text: 'Remis durch dreifache Stellungswiederholung.', result: '1/2-1/2' };
  if (chess.isInsufficientMaterial()) return { text: 'Remis: zu wenig Material zum Mattsetzen.', result: '1/2-1/2' };
  if (chess.isDrawByFiftyMoves()) return { text: 'Remis durch 50-Züge-Regel.', result: '1/2-1/2' };
  if (chess.isDraw()) return { text: 'Remis.', result: '1/2-1/2' };
  return null;
}

function renderStatus(): void {
  const end = resultText();
  statusEl.classList.toggle('over', !!end);
  if (end) statusEl.textContent = end.text;
  else if (thinking) statusEl.textContent = 'KI denkt nach …';
  else if (turnColor() === playerColor) statusEl.textContent = chess.inCheck() ? 'Schach! Du bist am Zug.' : 'Du bist am Zug.';
  else statusEl.textContent = 'KI ist am Zug.';

  const colorName = (c: Color) => (c === 'white' ? 'Weiß' : 'Schwarz');
  const ai: Color = playerColor === 'white' ? 'black' : 'white';
  opponentEl.innerHTML = `<strong>KI</strong> · Stufe ${level} · ${colorName(ai)}`;
  meEl.innerHTML = `<strong>Du</strong> · ${colorName(playerColor)}`;

  $<HTMLButtonElement>('btn-undo').disabled = thinking || !chess.history().some((_, i) => isPlayerPly(i)) || resigned;
  $<HTMLButtonElement>('btn-resign').disabled = isOver();
  $<HTMLButtonElement>('btn-analyse').disabled = chess.history().length === 0;
}

function isPlayerPly(index: number): boolean {
  // Halbzug 0 ist Weiß. Eigene Halbzüge sind gerade (Weiß) bzw. ungerade (Schwarz).
  return (index % 2 === 0) === (playerColor === 'white');
}

function refresh(): void {
  syncBoard();
  renderMoves();
  renderStatus();
  save();
}

// ---------- Züge ----------

function onUserMove(orig: Key, dest: Key): void {
  const piece = chess.get(orig as Square);
  const lastRank = dest[1] === '8' || dest[1] === '1';
  if (piece?.type === 'p' && lastRank) {
    askPromotion(piece.color).then((promotion) => applyMove(orig, dest, promotion));
  } else {
    applyMove(orig, dest);
  }
}

function applyMove(from: string, to: string, promotion?: Promo): void {
  try {
    chess.move({ from, to, promotion });
  } catch {
    syncBoard(); // ungültig – Brett zurücksetzen
    return;
  }
  afterMove();
}

function afterMove(): void {
  if (isOver()) {
    finishGame();
    refresh();
    return;
  }
  refresh();
  if (turnColor() !== playerColor) void aiMove();
}

async function aiMove(): Promise<void> {
  const gen = generation;
  thinking = true;
  refresh();
  await engine.ready;
  const uci = await engine.bestMove(chess.fen(), levelToOptions(level));
  if (gen !== generation) return; // Partie wurde inzwischen geändert
  thinking = false;
  if (uci && uci !== '(none)') {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: (uci[4] as Promo) || undefined });
  }
  afterMove();
}

function askPromotion(color: 'w' | 'b'): Promise<Promo> {
  const glyphs: Record<Promo, string> = color === 'w'
    ? { q: '♕', r: '♖', b: '♗', n: '♘' }
    : { q: '♛', r: '♜', b: '♝', n: '♞' };
  const box = promoEl.querySelector('.promotion-choices')!;
  box.innerHTML = '';
  promoEl.hidden = false;
  return new Promise((resolve) => {
    for (const p of ['q', 'r', 'b', 'n'] as Promo[]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = glyphs[p];
      b.onclick = () => {
        promoEl.hidden = true;
        resolve(p);
      };
      box.append(b);
    }
  });
}

// ---------- Partie-Verwaltung ----------

function startGame(color: Color, lvl: number): void {
  generation++;
  chess = new Chess();
  playerColor = color;
  level = lvl;
  thinking = false;
  resigned = false;
  chess.setHeader('Event', 'Schach-Trainer');
  chess.setHeader('Date', new Date().toISOString().slice(0, 10).replaceAll('-', '.'));
  chess.setHeader('White', color === 'white' ? 'Du' : `KI Stufe ${lvl}`);
  chess.setHeader('Black', color === 'black' ? 'Du' : `KI Stufe ${lvl}`);
  engine.newGame();
  cg.set({ orientation: color });
  refresh();
  if (color === 'black') void aiMove();
}

function finishGame(): void {
  const end = resultText();
  if (!end) return;
  chess.setHeader('Result', end.result);
  addGame({ pgn: chess.pgn(), playerColor, level, date: new Date().toISOString(), result: end.result });
  renderHistory();
}

function renderHistory(): void {
  const games = loadHistory().slice(-15).reverse();
  historyEl.innerHTML = games.length ? '' : '<li class="muted">Noch keine beendeten Partien.</li>';
  for (const g of games) {
    const li = document.createElement('li');
    const won = (g.result === '1-0' && g.playerColor === 'white') || (g.result === '0-1' && g.playerColor === 'black');
    const draw = g.result === '1/2-1/2';
    const resText = draw ? 'Remis' : won ? 'Sieg' : 'Niederlage';
    const date = new Date(g.date).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const info = document.createElement('span');
    info.innerHTML = `<span class="res ${draw ? '' : won ? 'win' : 'loss'}">${resText}</span> · Stufe ${g.level} · ${date}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '📊 Analyse';
    btn.onclick = () => openAnalysis(g.pgn, g.playerColor, `${resText} gegen KI Stufe ${g.level}`, g.date);
    li.append(info, btn);
    historyEl.append(li);
  }
}

/** Öffnet die Analyse. Mit `gameDate` (gespeicherte Partie) wird die Auswertung fürs Profil gleich mitgespeichert. */
function openAnalysis(pgn: string, side: Color, title: string, gameDate?: string, startPly?: number): void {
  generation++; // laufende KI-Antwort verwerfen
  thinking = false;
  playPanel.hidden = true;
  const g = new Chess();
  g.loadPgn(pgn);
  const h = g.getHeaders();
  const white = h.White && h.White !== '?' ? h.White : 'Weiß';
  const black = h.Black && h.Black !== '?' ? h.Black : 'Schwarz';
  const top = side === 'white' ? black : white;
  const bottom = side === 'white' ? white : black;
  opponentEl.innerHTML = `<strong>${escapeHtml(top)}</strong>`;
  meEl.innerHTML = `<strong>${escapeHtml(bottom)}</strong>`;
  void analysis.open(pgn, side, title, startPly).then((review) => {
    const game = gameDate ? loadHistory().find((x) => x.date === gameDate) : undefined;
    if (review && game && !game.stats) updateGameStats(game.date, computeGameStats(review, game.pgn, game.playerColor));
  });
}

const layoutEl = document.querySelector<HTMLElement>('main.layout')!;
const profile = new ProfileView(
  engine,
  () => {
    layoutEl.hidden = false;
    if (!analysis.isActive) {
      refresh();
      if (!isOver() && turnColor() !== playerColor) void aiMove();
    }
  },
  (date, ply) => {
    const g = loadHistory().find((x) => x.date === date);
    if (!g) return;
    profile.close();
    openAnalysis(g.pgn, g.playerColor, `Beispiel aus deinem Profil (Stufe ${g.level})`, g.date, ply);
  },
);

$('btn-profile').addEventListener('click', () => {
  generation++; // laufende KI-Antwort verwerfen, wird beim Zurückkehren neu gestartet
  thinking = false;
  layoutEl.hidden = true;
  void profile.open();
});

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
}

function save(): void {
  const data: SavedGame & { resigned: boolean } = { pgn: chess.pgn(), playerColor, level, resigned };
  localStorage.setItem(STORE_CURRENT, JSON.stringify(data));
}

function restore(): boolean {
  const raw = localStorage.getItem(STORE_CURRENT);
  if (!raw) return false;
  try {
    const data = JSON.parse(raw) as SavedGame & { resigned?: boolean };
    chess = new Chess();
    chess.loadPgn(data.pgn);
    playerColor = data.playerColor;
    level = data.level;
    resigned = !!data.resigned;
    cg.set({ orientation: playerColor });
    refresh();
    if (!isOver() && turnColor() !== playerColor) void aiMove();
    return true;
  } catch {
    return false;
  }
}

// ---------- Bedienelemente ----------

levelInput.addEventListener('input', () => (levelOut.value = levelInput.value));

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const choice = colorSelect.value as Color | 'random';
  const color: Color = choice === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : choice;
  startGame(color, Number(levelInput.value));
});

$('btn-undo').addEventListener('click', () => {
  if (thinking) return;
  generation++;
  // Zurück bis vor den letzten eigenen Zug.
  if (chess.history().length > 0 && !isPlayerPly(chess.history().length - 1)) chess.undo();
  chess.undo();
  refresh();
});

$('btn-flip').addEventListener('click', () => cg.toggleOrientation());

$('btn-resign').addEventListener('click', () => {
  if (isOver() || !confirm('Wirklich aufgeben?')) return;
  generation++;
  thinking = false;
  resigned = true;
  finishGame();
  refresh();
});

$('btn-pgn').addEventListener('click', async () => {
  await navigator.clipboard.writeText(chess.pgn());
  statusEl.textContent = 'PGN in die Zwischenablage kopiert.';
  setTimeout(() => renderStatus(), 1500);
});

$('btn-analyse').addEventListener('click', () => {
  if (chess.history().length === 0) return;
  openAnalysis(chess.pgn(), playerColor, isOver() ? 'Letzte Partie' : 'Aktuelle Partie (unterbrochen)');
});

$('btn-import').addEventListener('click', () => {
  const text = $<HTMLTextAreaElement>('pgn-input').value.trim();
  const errEl = $('import-error');
  errEl.hidden = true;
  const g = new Chess();
  try {
    g.loadPgn(text);
    if (g.history().length === 0) throw new Error('leer');
  } catch {
    errEl.textContent = 'Diese PGN konnte nicht gelesen werden.';
    errEl.hidden = false;
    return;
  }
  const choice = $<HTMLSelectElement>('pgn-side').value;
  const h = g.getHeaders();
  const side: Color = choice === 'white' || choice === 'black' ? choice : h.Black === 'Du' ? 'black' : 'white';
  openAnalysis(g.pgn(), side, `${h.White ?? 'Weiß'} – ${h.Black ?? 'Schwarz'}`);
});

// ---------- Start ----------

engine.ready.then(() => {
  if (!thinking) renderStatus();
});

renderHistory();
if (!restore()) startGame('white', level);
