/* mtgtop8.sqlite (lecture seule) — base brute du scraper MTGTop8,
   désormais source unique des decks servis à l'app (/api/decks/*). */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { MTGTOP8_DB } from './paths.js';

export const SNAPSHOT_DB = MTGTOP8_DB;

let db = null;

export function snapshotAvailable() {
  return fs.existsSync(SNAPSHOT_DB);
}

export function getSnapshotDb() {
  if (!db) db = new DatabaseSync(SNAPSHOT_DB, { readOnly: true });
  return db;
}
