// Oberfläche der Partieanalyse: Fortschritt, Zusammenfassung, Bewertungskurve,
// Bewertungsbalken, Pfeile auf dem Brett und klickbare Zugliste.

import type { Api } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import {
  analyseGame,
  CATEGORY_INFO,
  CATEGORY_ORDER,
  keyMoments,
  reviewKey,
  winPercent,
  type Category,
  type GameReview,
  type Side,
} from './analysis';
import type { Engine } from './engine';
import { Chess } from 'chess.js';

const STORE_REVIEWS = 'schach.reviews';
const MAX_STORED_REVIEWS = 30;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Eigene Pinsel für die Pfeile auf dem Brett, je Kategorie eine Farbe. */
export function categoryBrushes() {
  const brushes: Record<string, { key: string; color: string; opacity: number; lineWidth: number }> = {
    best: { key: 'best', color: '#4caf50', opacity: 0.85, lineWidth: 10 },
  };
  for (const c of CATEGORY_ORDER) {
    brushes[`cat-${c}`] = { key: `cat-${c}`, color: CATEGORY_INFO[c].color, opacity: 0.85, lineWidth: 10 };
  }
  return brushes;
}

function badgeSvg(c: Category): string {
  const { symbol, color } = CATEGORY_INFO[c];
  const size = symbol.length > 1 ? 44 : 52;
  return `<g transform="translate(71 -12) scale(0.4)">
    <circle cx="50" cy="50" r="50" fill="${color}" stroke="#fff" stroke-width="6"/>
    <text x="50" y="${50 + size * 0.36}" font-size="${size}" font-weight="700" text-anchor="middle"
      fill="#fff" font-family="system-ui, sans-serif">${symbol}</text></g>`;
}

export class AnalysisView {
  private review: GameReview | null = null;
  private current = 0; // Index der angezeigten Stellung (0 = Ausgangsstellung)
  private player: Side = 'white';
  private token = 0;
  private active = false;

  private panel = $('analysis-panel');
  private progressEl = $('an-progress');
  private progressBar = $('an-progress-bar');
  private progressText = $('an-progress-text');
  private contentEl = $('an-content');
  private titleEl = $('an-title');
  private summaryEl = $('an-summary');
  private graphEl = $('an-graph');
  private commentEl = $('an-comment');
  private movesEl = $('an-moves');
  private momentsEl = $('an-moments');
  private evalbar = $('evalbar');
  private evalFill = $('evalbar-fill');
  private evalLabel = $('evalbar-label');

  constructor(
    private cg: Api,
    private engine: Engine,
    private onExit: () => void,
  ) {
    $('an-back').addEventListener('click', () => this.close());
    $('an-first').addEventListener('click', () => this.go(0));
    $('an-prev').addEventListener('click', () => this.go(this.current - 1));
    $('an-next').addEventListener('click', () => this.go(this.current + 1));
    $('an-last').addEventListener('click', () => this.go(this.review ? this.review.positions.length - 1 : 0));
    $('an-flip').addEventListener('click', () => {
      this.cg.toggleOrientation();
      if (this.review) this.renderEvalBar();
    });
    document.addEventListener('keydown', (e) => {
      if (!this.active || !this.review || (e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.key === 'ArrowLeft') this.go(this.current - 1);
      else if (e.key === 'ArrowRight') this.go(this.current + 1);
      else if (e.key === 'Home') this.go(0);
      else if (e.key === 'End') this.go(this.review.positions.length - 1);
      else return;
      e.preventDefault();
    });
  }

  get isActive(): boolean {
    return this.active;
  }

  async open(pgn: string, player: Side, title: string): Promise<void> {
    const token = ++this.token;
    this.active = true;
    this.player = player;
    this.review = null;
    this.panel.hidden = false;
    this.evalbar.hidden = false;
    this.titleEl.textContent = title;
    this.contentEl.hidden = true;
    this.progressEl.hidden = false;
    this.setProgress(0, 1);
    this.cg.set({ orientation: player, movable: { color: undefined, dests: new Map() } });

    const moves = new Chess();
    moves.loadPgn(pgn);
    const key = reviewKey(moves.history());
    const cached = loadReview(key);
    this.cg.set({ fen: moves.fen() });

    const review =
      cached ??
      (await analyseGame(
        this.engine,
        pgn,
        (done, total) => token === this.token && this.setProgress(done, total),
        () => token !== this.token,
      ));
    if (!review || token !== this.token) return;
    if (!cached) storeReview(review);

    this.review = review;
    this.progressEl.hidden = true;
    this.contentEl.hidden = false;
    this.renderSummary();
    this.renderMoves();
    this.renderMoments();
    this.go(review.positions.length - 1);
  }

  close(): void {
    this.token++;
    this.active = false;
    this.panel.hidden = true;
    this.evalbar.hidden = true;
    this.cg.setAutoShapes([]);
    this.onExit();
  }

  private setProgress(done: number, total: number): void {
    const pct = Math.round((done / total) * 100);
    this.progressBar.style.width = `${pct}%`;
    this.progressText.textContent = `Stockfish analysiert … ${done} / ${total} Stellungen`;
  }

  // ---------- Navigation ----------

  private go(index: number): void {
    const r = this.review;
    if (!r) return;
    this.current = Math.max(0, Math.min(index, r.positions.length - 1));
    const pos = r.positions[this.current];
    const move = this.current > 0 ? r.moves[this.current - 1] : undefined;
    const c = new Chess(pos.fen);

    this.cg.set({
      fen: pos.fen,
      turnColor: c.turn() === 'w' ? 'white' : 'black',
      lastMove: move ? [move.from, move.to] : undefined,
      check: c.inCheck() ? (c.turn() === 'w' ? 'white' : 'black') : false,
      movable: { color: undefined, dests: new Map() },
    });

    const shapes: DrawShape[] = [];
    if (move) {
      const showBest = move.bestUci && move.bestUci !== move.uci && !['best', 'brilliant', 'great'].includes(move.category);
      if (showBest) {
        shapes.push({ orig: move.bestUci!.slice(0, 2) as Key, dest: move.bestUci!.slice(2, 4) as Key, brush: 'best' });
      }
      shapes.push({ orig: move.to, customSvg: { html: badgeSvg(move.category) } });
    }
    this.cg.setAutoShapes(shapes);

    this.renderEvalBar();
    this.renderComment();
    this.renderGraph();
    this.highlightMove();
  }

  // ---------- Darstellung ----------

  private renderEvalBar(): void {
    const pos = this.review!.positions[this.current];
    const w = winPercent(pos.cp);
    // Balken zeigt Weiß von unten (bei Brett aus Sicht von Schwarz gespiegelt).
    const flipped = this.cg.state.orientation === 'black';
    this.evalbar.classList.toggle('flipped', flipped);
    this.evalFill.style.height = `${w}%`;
    let label: string;
    if (pos.mate !== undefined) label = pos.mate === 0 ? '#' : `M${Math.abs(pos.mate)}`;
    else label = (Math.abs(pos.cp) / 100).toFixed(1);
    this.evalLabel.textContent = label;
    this.evalLabel.className = `evalbar-label ${pos.cp >= 0 ? 'white-side' : 'black-side'}`;
  }

  private renderSummary(): void {
    const r = this.review!;
    const col = (side: Side) => {
      const s = r.summary[side];
      const you = side === this.player ? ' (Du)' : ' (KI)';
      return `<div class="sum-col ${side}">
        <div class="sum-name">${side === 'white' ? 'Weiß' : 'Schwarz'}${you}</div>
        <div class="sum-acc">${s.accuracy.toFixed(1)}<small>%</small></div>
        <div class="sum-acc-label">Genauigkeit</div>
      </div>`;
    };
    const rows = CATEGORY_ORDER.map((c) => {
      const info = CATEGORY_INFO[c];
      return `<tr>
        <td class="num">${r.summary.white.counts[c]}</td>
        <td><span class="badge" style="background:${info.color}">${info.symbol}</span> ${info.label}</td>
        <td class="num">${r.summary.black.counts[c]}</td>
      </tr>`;
    }).join('');
    this.summaryEl.innerHTML = `<div class="sum-head">${col('white')}${col('black')}</div>
      <table class="sum-table"><tbody>${rows}</tbody></table>`;
  }

  private renderGraph(): void {
    const r = this.review!;
    const n = r.positions.length - 1;
    const W = 300;
    const H = 80;
    const x = (i: number) => (n === 0 ? 0 : (i / n) * W);
    const y = (cp: number) => H - (winPercent(cp) / 100) * H;
    const pts = r.positions.map((p, i) => `${x(i).toFixed(1)},${y(p.cp).toFixed(1)}`);
    const area = `M0,${H} L${pts.join(' L')} L${W},${H} Z`;
    const dots = r.moves
      .filter((m) => ['blunder', 'mistake', 'miss', 'brilliant'].includes(m.category))
      .map((m) => {
        const i = m.ply + 1;
        return `<circle cx="${x(i)}" cy="${y(r.positions[i].cp)}" r="3.5" fill="${CATEGORY_INFO[m.category].color}" stroke="#1d1f23" stroke-width="1"/>`;
      })
      .join('');
    this.graphEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="graph">
      <rect width="${W}" height="${H}" fill="#2b2b2b"/>
      <path d="${area}" fill="#e8e6e3"/>
      <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#888" stroke-width="0.6" stroke-dasharray="3 3"/>
      <line x1="${x(this.current)}" x2="${x(this.current)}" y1="0" y2="${H}" stroke="#6aa84f" stroke-width="2"/>
      ${dots}
    </svg>`;
    const svg = this.graphEl.querySelector('svg')!;
    svg.onclick = (e) => {
      const rect = svg.getBoundingClientRect();
      this.go(Math.round(((e.clientX - rect.left) / rect.width) * n));
    };
  }

  private renderComment(): void {
    const r = this.review!;
    if (this.current === 0) {
      this.commentEl.innerHTML = '<p>Ausgangsstellung. Klicke auf einen Zug oder nutze ← →.</p>';
      return;
    }
    const m = r.moves[this.current - 1];
    const info = CATEGORY_INFO[m.category];
    const before = r.positions[this.current - 1];
    const pvBest = before.pvSan.length ? numberedLine(before.fen, before.pvSan) : '';
    const showPv = !['best', 'brilliant'].includes(m.category) && pvBest;
    this.commentEl.innerHTML = `
      <div class="comment-head"><span class="badge" style="background:${info.color}">${info.symbol}</span>
        <strong>${info.label}</strong></div>
      <p>${escapeHtml(m.comment)}</p>
      ${showPv ? `<p class="pv"><span>Beste Fortsetzung:</span> ${escapeHtml(pvBest)}</p>` : ''}`;
  }

  private renderMoves(): void {
    const r = this.review!;
    this.movesEl.innerHTML = '';
    for (let i = 0; i < r.moves.length; i += 2) {
      const li = document.createElement('li');
      for (const m of [r.moves[i], r.moves[i + 1]]) {
        if (!m) break;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'an-move';
        b.dataset.ply = String(m.ply);
        const info = CATEGORY_INFO[m.category];
        const mark = ['good', 'great'].includes(m.category) ? '' : `<span class="mark" style="color:${info.color}">${info.symbol}</span>`;
        b.innerHTML = `${escapeHtml(m.san)}${mark}`;
        b.title = info.label;
        b.onclick = () => this.go(m.ply + 1);
        li.append(b);
      }
      this.movesEl.append(li);
    }
  }

  private highlightMove(): void {
    for (const b of this.movesEl.querySelectorAll<HTMLButtonElement>('.an-move')) {
      const active = Number(b.dataset.ply) === this.current - 1;
      b.classList.toggle('active', active);
      if (active) {
        // Nur die Zugliste scrollen, nicht die ganze Seite.
        const box = this.movesEl.parentElement!;
        const top = b.offsetTop;
        if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - b.offsetHeight) {
          box.scrollTop = top - box.clientHeight / 2;
        }
      }
    }
  }

  private renderMoments(): void {
    const moments = keyMoments(this.review!, this.player);
    if (moments.length === 0) {
      this.momentsEl.innerHTML = '<p class="muted">Keine größeren Fehler – stark gespielt!</p>';
      return;
    }
    this.momentsEl.innerHTML = '';
    for (const m of moments) {
      const info = CATEGORY_INFO[m.category];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'moment';
      const num = `${Math.floor(m.ply / 2) + 1}${m.side === 'white' ? '.' : '…'}`;
      b.innerHTML = `<span class="badge" style="background:${info.color}">${info.symbol}</span>
        <span><strong>${num} ${escapeHtml(m.san)}</strong> – ${info.label}${m.bestSan ? `, besser ${escapeHtml(m.bestSan)}` : ''}</span>`;
      b.onclick = () => this.go(m.ply + 1);
      this.momentsEl.append(b);
    }
  }
}

function numberedLine(fen: string, sans: string[]): string {
  const [, turn, , , , full] = fen.split(' ');
  let moveNo = Number(full);
  let white = turn === 'w';
  const out: string[] = [];
  sans.forEach((s, i) => {
    if (white) out.push(`${moveNo}. ${s}`);
    else out.push(i === 0 ? `${moveNo}… ${s}` : s);
    if (!white) moveNo++;
    white = !white;
  });
  return out.join(' ');
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
}

// ---------- Zwischenspeicher für fertige Analysen ----------

function loadReview(key: string): GameReview | null {
  const all: GameReview[] = JSON.parse(localStorage.getItem(STORE_REVIEWS) ?? '[]');
  return all.find((r) => r.key === key) ?? null;
}

function storeReview(review: GameReview): void {
  const all: GameReview[] = JSON.parse(localStorage.getItem(STORE_REVIEWS) ?? '[]');
  const rest = all.filter((r) => r.key !== review.key);
  rest.push(review);
  try {
    localStorage.setItem(STORE_REVIEWS, JSON.stringify(rest.slice(-MAX_STORED_REVIEWS)));
  } catch {
    /* Speicher voll – Analyse wird dann beim nächsten Mal neu berechnet */
  }
}

/** Liefert alle gespeicherten Analysen (für das spätere Spielerprofil). */
export function allReviews(): GameReview[] {
  return JSON.parse(localStorage.getItem(STORE_REVIEWS) ?? '[]');
}
