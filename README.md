# ♞ Schach-Trainer

Schach gegen eine KI direkt im Browser. Die KI soll sich später an deinen Spielstil anpassen
und gezielt an deinen Schwächen arbeiten. Läuft komplett statisch auf GitHub Pages.

**▶ Spielen:** https://kiik369.github.io/schach-trainer/

## Stand

- [x] **Phase 1:** Brett, Regeln, Stockfish im Browser (Stufe 1–10), Zugrücknahme, PGN, Spielstand bleibt gespeichert
- [x] **Phase 2:** Partieanalyse (Zugbewertung, Genauigkeit, Bewertungskurve, Pfeile, Schlüsselmomente, PGN-Import)
- [x] **Phase 3:** Spielerprofil (Elo-Schätzung, Fehlermotive, Baustellen, Verlauf, Spielphasen)
- [ ] **Phase 4:** Adaptiver Trainer
- [ ] **Phase 5:** Lernaufgaben aus eigenen Fehlern
- [ ] **Phase 6:** Feinschliff, PWA

## Entwickeln

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # Ausgabe in dist/
```

## Veröffentlichen

1. Repo auf GitHub anlegen und den Code auf `main` pushen.
2. Im Repo unter **Settings → Pages → Source** „GitHub Actions“ wählen.
3. Jeder Push auf `main` baut die Seite und veröffentlicht sie unter `https://<name>.github.io/<repo>/`.

## Aufbau

- `src/engine.ts`: Stockfish als Web Worker (UCI), `bestMove()` zum Spielen, `analyse()` für die spätere Analyse
- `src/main.ts`: Spiellogik, Oberfläche, Partienliste und PGN-Import
- `src/analysis.ts`: Partieanalyse (Gewinnchance, Zugkategorien, Genauigkeit, Erklärtexte)
- `src/analysisView.ts`: Analyse-Ansicht (Bewertungsbalken, Kurve, Pfeile, Zugliste)
- `src/profile.ts`: Fehlermotive erkennen und Spielerprofil berechnen
- `src/profileView.ts`: Profil-Seite
- `src/storage.ts`: Speicherung im Browser (Partien, Analysen)
- `scripts/copy-engine.mjs`: kopiert Stockfish (lite, single-threaded) nach `public/engine`

## Lizenz

GPL-3.0-or-later, da Stockfish und chessground unter der GPL stehen.
