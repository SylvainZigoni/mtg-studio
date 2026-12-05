/* Chemins et port — racine du projet (dossier parent de server/) */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/* Les 3 bases vivent dans data/ (les anciens fichiers à la racine étaient des liens durs
   vers les mêmes inodes, supprimés au nettoyage 2026-12) */
export const DATA = path.join(ROOT, 'data');
export const DB_PATH = path.join(DATA, 'mtg_data.db');
export const PRICES_DB = path.join(DATA, 'prices.db');
export const PORT = Number(process.argv[2]) || 3000;
