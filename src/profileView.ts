// Profil-Seite: Elo-Schätzung, Verlauf, Phasen und die größten Baustellen.

import type { Engine } from './engine';
import { computeProfile, ensureAllStats, MOTIF_INFO, type Motif, type Phase, type Profile } from './profile';
import { makePlan, TEST_INFO } from './trainer';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const PHASE_LABEL: Record<Phase, string> = { opening: 'Eröffnung', middlegame: 'Mittelspiel', endgame: 'Endspiel' };

export class ProfileView {
  private view = $('profile-view');
  private body = $('pr-body');
  private progress = $('pr-progress');
  private progressBar = $('pr-progress-bar');
  private progressText = $('pr-progress-text');
  private token = 0;

  constructor(
    private engine: Engine,
    private onClose: () => void,
    private onExample: (gameDate: string, ply: number) => void,
  ) {
    $('pr-back').addEventListener('click', () => this.close());
  }

  async open(): Promise<void> {
    const token = ++this.token;
    this.view.hidden = false;
    window.scrollTo(0, 0);
    this.render(computeProfile());

    // Fehlende Partien im Hintergrund auswerten, danach neu zeichnen.
    const profile = computeProfile();
    if (profile.analysed < profile.games) {
      this.progress.hidden = false;
      const ok = await ensureAllStats(
        this.engine,
        (gi, gc, d, t) => {
          if (token !== this.token) return;
          const pct = ((gi - 1 + d / t) / gc) * 100;
          this.progressBar.style.width = `${pct}%`;
          this.progressText.textContent = `Werte Partie ${gi} von ${gc} aus … (${d}/${t} Stellungen)`;
        },
        () => token !== this.token,
        () => token === this.token && this.render(computeProfile()),
      );
      if (token !== this.token) return;
      this.progress.hidden = true;
      if (ok) this.render(computeProfile());
    }
  }

  close(): void {
    this.token++;
    this.view.hidden = true;
    this.progress.hidden = true;
    this.onClose();
  }

  // ---------- Darstellung ----------

  private render(p: Profile): void {
    if (p.games === 0) {
      this.body.innerHTML = `<div class="pr-empty">
        <p>Noch keine Partien gespielt.</p>
        <p class="muted">Spiel ein paar Partien gegen die KI – danach siehst du hier, wo deine Stärken und Schwächen liegen.</p>
      </div>`;
      return;
    }
    this.body.innerHTML = `
      ${this.cards(p)}
      ${p.analysed ? this.focus(p) : ''}
      <div class="pr-grid">
        <section class="pr-box"><h2>Verlauf der Genauigkeit</h2>${this.trend(p)}</section>
        <section class="pr-box"><h2>Genauigkeit nach Spielphase</h2>${this.phases(p)}</section>
      </div>
      ${p.analysed ? `<section class="pr-box"><h2>Alle erkannten Fehlermuster</h2>${this.motifTable(p)}</section>` : ''}
    `;
    for (const b of this.body.querySelectorAll<HTMLButtonElement>('[data-game]')) {
      b.onclick = () => this.onExample(b.dataset.game!, Number(b.dataset.ply));
    }
  }

  private cards(p: Profile): string {
    const elo = p.elo === null ? '–' : `~${p.elo}`;
    const acc = p.accuracy === null ? '–' : `${p.accuracy.toFixed(1)} %`;
    return `<div class="pr-cards">
      <div class="pr-card"><div class="pr-val">${elo}</div><div class="pr-lab">Geschätzte Elo</div>
        <div class="pr-sub">Sicherheit: ${p.eloConfidence}</div></div>
      <div class="pr-card"><div class="pr-val">${acc}</div><div class="pr-lab">Genauigkeit</div>
        <div class="pr-sub">Schnitt der letzten ${Math.min(10, p.rated)} Partien</div></div>
      <div class="pr-card"><div class="pr-val"><span class="win">${p.wins}</span> / ${p.draws} / <span class="loss">${p.losses}</span></div>
        <div class="pr-lab">Siege / Remis / Niederlagen</div><div class="pr-sub">${p.games} Partien</div></div>
      ${this.trainerCard()}
    </div>`;
  }

  private trainerCard(): string {
    const plan = makePlan();
    const focus = plan.tests.length ? plan.tests.map((t) => TEST_INFO[t].label).join(', ') : 'Spielstärke';
    return `<div class="pr-card"><div class="pr-val">~${plan.elo}</div><div class="pr-lab">Trainer-Stärke</div>
      <div class="pr-sub">🎯 Übt mit dir: ${focus}</div></div>`;
  }

  private focus(p: Profile): string {
    if (p.focus.length === 0) {
      return `<section class="pr-box"><h2>Deine Baustellen</h2>
        <p class="muted">Noch kein Fehlermuster, das sich wiederholt. Spiel weitere Partien, damit das Profil genauer wird.</p></section>`;
    }
    const cards = p.focus
      .map((m, i) => {
        const s = p.motifs.find((x) => x.motif === m)!;
        const info = MOTIF_INFO[m];
        const examples = s.examples
          .slice(0, 3)
          .map((e) => `<button type="button" class="pr-ex" data-game="${e.date}" data-ply="${e.ply}">${moveLabel(e.ply, e.san)}</button>`)
          .join('');
        return `<div class="pr-focus">
          <div class="pr-focus-head"><span class="pr-rank">${i + 1}</span>
            <div><strong>${info.label}</strong><div class="muted">${info.group} · ${s.count}× in ${Math.round(s.gameShare * 100)} % der Partien</div></div></div>
          <p>${info.tip}</p>
          <div class="pr-examples"><span class="muted">Beispiele:</span>${examples}</div>
        </div>`;
      })
      .join('');
    return `<section class="pr-box"><h2>Deine Baustellen</h2><div class="pr-focus-list">${cards}</div></section>`;
  }

  private trend(p: Profile): string {
    const t = p.trend;
    if (t.length < 2) return '<p class="muted">Ab zwei ausgewerteten Partien siehst du hier deine Entwicklung.</p>';
    const W = 320;
    const H = 110;
    const pad = 8;
    const x = (i: number) => pad + (i / (t.length - 1)) * (W - 2 * pad);
    const y = (acc: number) => H - pad - (acc / 100) * (H - 2 * pad);
    const line = t.map((g, i) => `${x(i).toFixed(1)},${y(g.accuracy).toFixed(1)}`).join(' ');
    const color = { win: '#8bc96f', draw: '#9aa0a8', loss: '#e0524d' };
    const dots = t
      .map(
        (g, i) =>
          `<circle cx="${x(i)}" cy="${y(g.accuracy)}" r="4" fill="${color[g.result]}"><title>${new Date(g.date).toLocaleDateString('de-DE')} · ${g.accuracy.toFixed(1)} % · Stufe ${g.level}</title></circle>`,
      )
      .join('');
    const grid = [50, 75, 100]
      .map((v) => `<line x1="${pad}" x2="${W - pad}" y1="${y(v)}" y2="${y(v)}" stroke="#ffffff1a"/><text x="${W - pad}" y="${y(v) - 2}" fill="#9aa0a8" font-size="8" text-anchor="end">${v} %</text>`)
      .join('');
    return `<svg viewBox="0 0 ${W} ${H}" class="pr-trend">${grid}
      <polyline points="${line}" fill="none" stroke="#6aa84f" stroke-width="2"/>${dots}</svg>
      <div class="pr-legend"><span><i style="background:#8bc96f"></i>Sieg</span><span><i style="background:#9aa0a8"></i>Remis</span><span><i style="background:#e0524d"></i>Niederlage</span></div>`;
  }

  private phases(p: Profile): string {
    const rows = (Object.keys(PHASE_LABEL) as Phase[])
      .map((k) => {
        const ph = p.phase[k];
        if (!ph.n) return `<div class="pr-phase"><span>${PHASE_LABEL[k]}</span><div class="pr-bar"></div><span class="muted">–</span></div>`;
        const hue = Math.max(0, Math.min(120, (ph.acc - 50) * 2.4));
        return `<div class="pr-phase"><span>${PHASE_LABEL[k]}</span>
          <div class="pr-bar"><div style="width:${ph.acc}%;background:hsl(${hue} 55% 50%)"></div></div>
          <span>${ph.acc.toFixed(0)} %</span></div>`;
      })
      .join('');
    const weakest = (Object.keys(PHASE_LABEL) as Phase[]).filter((k) => p.phase[k].n >= 5).sort((a, b) => p.phase[a].acc - p.phase[b].acc)[0];
    const hint = weakest ? `<p class="muted">Am meisten Luft nach oben: <strong>${PHASE_LABEL[weakest]}</strong>.</p>` : '';
    return rows + hint;
  }

  private motifTable(p: Profile): string {
    if (p.motifs.length === 0) return '<p class="muted">Keine Fehler gefunden – stark!</p>';
    const max = p.motifs[0].count;
    return `<table class="pr-table"><tbody>${p.motifs
      .map((s) => {
        const info = MOTIF_INFO[s.motif as Motif];
        const ex = s.examples[0];
        return `<tr>
          <td>${info.label}<div class="muted small">${info.group}</div></td>
          <td class="pr-count"><div class="pr-mini"><div style="width:${(s.count / max) * 100}%"></div></div>${s.count}×</td>
          <td><button type="button" class="pr-ex" data-game="${ex.date}" data-ply="${ex.ply}">${moveLabel(ex.ply, ex.san)}</button></td>
        </tr>`;
      })
      .join('')}</tbody></table>`;
  }
}

function moveLabel(ply: number, san: string): string {
  return `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? '.' : '…'} ${san}`;
}
