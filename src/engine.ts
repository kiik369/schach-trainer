// Dünne Hülle um Stockfish (läuft als Web Worker und spricht das UCI-Protokoll).
// Alle Anfragen werden nacheinander abgearbeitet, damit sich Antworten nie vermischen.

export interface EngineLine {
  multipv: number;
  depth: number;
  /** Bewertung aus Sicht der Seite am Zug, in Hundertstel-Bauern. */
  cp?: number;
  /** Matt in n Zügen (negativ = die Seite am Zug wird matt gesetzt). */
  mate?: number;
  /** Hauptvariante als UCI-Züge, z. B. ["e2e4", "e7e5"]. */
  pv: string[];
}

export interface PlayOptions {
  /** Stockfish "Skill Level", 0 (schwach) bis 20 (volle Stärke). */
  skill: number;
  /** Maximale Suchtiefe (optional, macht niedrige Stufen schwächer). */
  depth?: number;
  /** Bedenkzeit in Millisekunden. */
  movetime: number;
}

type Listener = (line: string) => void;

export class Engine {
  private worker: Worker;
  private listeners = new Set<Listener>();
  private queue: Promise<unknown> = Promise.resolve();
  readonly ready: Promise<void>;

  constructor(url: string) {
    this.worker = new Worker(url);
    this.worker.onmessage = (e: MessageEvent) => {
      const line = String(e.data);
      for (const l of this.listeners) l(line);
    };
    this.ready = this.enqueue(async () => {
      await this.request('uci', (l) => l === 'uciok');
      await this.request('isready', (l) => l === 'readyok');
    });
  }

  /** Bester Zug für die KI mit begrenzter Spielstärke. Liefert einen UCI-Zug wie "e2e4". */
  bestMove(fen: string, opts: PlayOptions): Promise<string> {
    return this.enqueue(async () => {
      this.send(`setoption name MultiPV value 1`);
      this.send(`setoption name Skill Level value ${opts.skill}`);
      this.send(`position fen ${fen}`);
      const go = opts.depth ? `go depth ${opts.depth} movetime ${opts.movetime}` : `go movetime ${opts.movetime}`;
      const line = await this.request(go, (l) => l.startsWith('bestmove'));
      return line.split(' ')[1];
    });
  }

  /** Volle Analyse einer Stellung (für die spätere Partieanalyse). */
  analyse(fen: string, depth: number, multipv = 1): Promise<EngineLine[]> {
    return this.enqueue(async () => {
      const lines = new Map<number, EngineLine>();
      this.send(`setoption name Skill Level value 20`);
      this.send(`setoption name MultiPV value ${multipv}`);
      this.send(`position fen ${fen}`);
      await this.request(`go depth ${depth}`, (l) => {
        const info = parseInfo(l);
        if (info) lines.set(info.multipv, info);
        return l.startsWith('bestmove');
      });
      return [...lines.values()].sort((a, b) => a.multipv - b.multipv);
    });
  }

  newGame(): void {
    this.send('stop');
    void this.enqueue(async () => {
      this.send('ucinewgame');
      await this.request('isready', (l) => l === 'readyok');
    });
  }

  private send(cmd: string): void {
    this.worker.postMessage(cmd);
  }

  /** Sendet einen Befehl und wartet, bis eine Zeile `done` erfüllt. */
  private request(cmd: string, done: (line: string) => boolean): Promise<string> {
    return new Promise((resolve) => {
      const listener: Listener = (line) => {
        if (done(line)) {
          this.listeners.delete(listener);
          resolve(line);
        }
      };
      this.listeners.add(listener);
      this.send(cmd);
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function parseInfo(line: string): EngineLine | null {
  if (!line.startsWith('info ') || !line.includes(' pv ')) return null;
  const t = line.split(' ');
  const num = (key: string) => {
    const i = t.indexOf(key);
    return i >= 0 ? Number(t[i + 1]) : undefined;
  };
  const scoreIdx = t.indexOf('score');
  const kind = t[scoreIdx + 1];
  const value = Number(t[scoreIdx + 2]);
  return {
    multipv: num('multipv') ?? 1,
    depth: num('depth') ?? 0,
    cp: kind === 'cp' ? value : undefined,
    mate: kind === 'mate' ? value : undefined,
    pv: t.slice(t.indexOf('pv') + 1),
  };
}

/** Übersetzt die Stufe 1–10 aus der Oberfläche in Engine-Einstellungen. */
export function levelToOptions(level: number): PlayOptions {
  const table: PlayOptions[] = [
    { skill: 0, depth: 1, movetime: 200 },
    { skill: 2, depth: 2, movetime: 250 },
    { skill: 4, depth: 3, movetime: 300 },
    { skill: 6, depth: 4, movetime: 400 },
    { skill: 8, depth: 6, movetime: 500 },
    { skill: 10, depth: 8, movetime: 600 },
    { skill: 13, depth: 10, movetime: 800 },
    { skill: 16, depth: 12, movetime: 1000 },
    { skill: 18, movetime: 1200 },
    { skill: 20, movetime: 1500 },
  ];
  return table[Math.min(Math.max(level, 1), 10) - 1];
}
