// Kopiert die Stockfish-Engine (lite, single-threaded) nach public/engine,
// damit sie als statische Datei ausgeliefert wird (funktioniert auf GitHub Pages).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'stockfish');
const dest = join(root, 'public', 'engine');
mkdirSync(dest, { recursive: true });
for (const f of ['bin/stockfish-19-lite-single.js', 'bin/stockfish-19-lite-single.wasm', 'Copying.txt']) {
  copyFileSync(join(src, f), join(dest, f.split('/').pop()));
}
console.log('Stockfish nach public/engine kopiert.');
