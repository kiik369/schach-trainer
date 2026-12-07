// Alles, was im Browser gespeichert wird (localStorage).

import type { GameReview } from './analysis';
import type { GameStats } from './profile';

export type Color = 'white' | 'black';

export interface FinishedGame {
  pgn: string;
  playerColor: Color;
  level: number;
  /** ISO-Zeitstempel, dient auch als eindeutige ID. */
  date: string;
  result: string;
  /** 'trainer' = adaptiver Trainer, sonst feste Stufe (ältere Partien haben kein Feld). */
  mode?: 'trainer' | 'fixed';
  /** Stärke des Trainers in dieser Partie. */
  aiElo?: number;
  /** Halbzüge, in denen der Trainer gezielt eine Baustelle geprüft hat. */
  tests?: { ply: number; kind: string }[];
  /** Kompakte Auswertung für das Spielerprofil (fehlt, solange nicht analysiert). */
  stats?: GameStats;
}

const STORE_HISTORY = 'schach.games';
const STORE_REVIEWS = 'schach.reviews';
/** Volle Analysen sind groß, deshalb werden nur die letzten behalten. Das Profil nutzt die kompakten `stats`. */
const MAX_STORED_REVIEWS = 30;

function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '') as T;
  } catch {
    return fallback;
  }
}

// ---------- Partien ----------

export function loadHistory(): FinishedGame[] {
  return read<FinishedGame[]>(STORE_HISTORY, []);
}

export function addGame(game: FinishedGame): void {
  const all = loadHistory();
  all.push(game);
  localStorage.setItem(STORE_HISTORY, JSON.stringify(all));
}

export function updateGameStats(date: string, stats: GameStats): void {
  const all = loadHistory();
  const g = all.find((x) => x.date === date);
  if (!g) return;
  g.stats = stats;
  localStorage.setItem(STORE_HISTORY, JSON.stringify(all));
}

// ---------- Analysen ----------

export function loadReview(key: string): GameReview | null {
  return read<GameReview[]>(STORE_REVIEWS, []).find((r) => r.key === key) ?? null;
}

export function storeReview(review: GameReview): void {
  const rest = read<GameReview[]>(STORE_REVIEWS, []).filter((r) => r.key !== review.key);
  rest.push(review);
  try {
    localStorage.setItem(STORE_REVIEWS, JSON.stringify(rest.slice(-MAX_STORED_REVIEWS)));
  } catch {
    /* Speicher voll – Analyse wird dann beim nächsten Mal neu berechnet */
  }
}
