/* Chemins et port — racine du projet (dossier parent de server/) */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/* Les 3 bases SQLite vivent dans data/ (décision DATA-DIR.md) : jamais servies en HTTP,
   jamais commitées (.gitignore). Les sidecars -wal/-shm/-journal déménagent avec leur base. */
export const DB_DIR = path.join(ROOT, 'data');
export const DATA_DB = path.join(DB_DIR, 'mtg_data.db');
export const PRICES_DB = path.join(DB_DIR, 'prices.db');
export const MTGTOP8_DB = path.join(DB_DIR, 'mtgtop8.sqlite');
export const PORT = Number(process.argv[2]) || 3000;
