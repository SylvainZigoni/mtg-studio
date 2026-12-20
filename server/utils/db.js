/* mtg_data.db — base de saisies (state + snapshots + mkm_settings), via node:sqlite */
import fs from 'node:fs';

import { DatabaseSync } from 'node:sqlite';
import { DATA, DB_PATH } from './paths.js';

export const SYNC_KEYS = ['mtg_collection', 'mtg_binders', 'mtg_matches', 'mtg_custom_tags', 'mtg_decks', 'mtg_deck_folders'];
export const MAX_SNAPSHOTS = 100;

let db = null;

export function getDb() {
  if (!db) {
    fs.mkdirSync(DATA, { recursive: true });   // fresh clone : data/ est gitigné, le créer avant d'ouvrir la base
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode=WAL');
    db.exec(`CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at REAL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, v TEXT)`);
    db.exec(`CREATE TABLE IF NOT EXISTS mkm_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    // agent IA (voir server/utils/agent/) : réglages (clé jamais renvoyée en clair), chats,
    // messages, actions write en attente de confirmation, piste d'audit (undo)
    db.exec(`CREATE TABLE IF NOT EXISTS agent_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS agent_chats (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS agent_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT, tool_calls TEXT, tool_call_id TEXT, name TEXT, created_at REAL NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS agent_pending (id TEXT PRIMARY KEY, chat_id INTEGER NOT NULL, tool TEXT NOT NULL, tool_call_id TEXT, params TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at REAL NOT NULL, resolved_at REAL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, tool TEXT NOT NULL, params TEXT, decision TEXT, result TEXT, undo TEXT, undone INTEGER NOT NULL DEFAULT 0)`);
    // migration dev-agent-ia : aperçu détaillé de l'action en attente (ex. liste du deck)
    try { db.exec('ALTER TABLE agent_pending ADD COLUMN detail TEXT'); } catch { /* colonne déjà là */ }
  }
  return db;
}

/* mtime de mtg_data.db EN INCLUANT -wal/-shm : en mode WAL les écritures partent dans
   mtg_data.db-wal et le .db principal ne change pas -> max des mtime des 3 fichiers.
   Sert à invalider les caches qui dépendent de la collection (marché). */
export function dataMtimeMs() {
  let m = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try { m = Math.max(m, fs.statSync(DB_PATH + suffix).mtimeMs); } catch {}
  }
  return m;
}

/* normalisation identique au client js/core/util.js norm() (sans suppression d'accents par NFD :
   le client strippe tout ce qui n'est pas [a-z0-9 ] après lowercasing) */
export function normName(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/[^a-z0-9 ]/g, '').replace(/ \/\/.*/, '').trim();
}

/* collection mtg_data.db -> Map(norm -> qté totale, toutes finitions sommées comme côté client) */
export function collectionQtyMap() {
  let arr = [];
  try {
    const row = getDb().prepare("SELECT v FROM state WHERE k='mtg_collection'").get();
    const p = row ? JSON.parse(row.v) : null;
    arr = Array.isArray(p) ? p : (p && Array.isArray(p.entries) ? p.entries : []);
  } catch {}
  const m = new Map();
  for (const e of arr) {
    if (!e || !e.qty) continue;
    const k = e.norm || normName(e.name);
    m.set(k, (m.get(k) || 0) + (+e.qty || 0));
  }
  return m;
}
