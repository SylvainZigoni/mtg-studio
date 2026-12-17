/* store.js — persistance de l'agent IA dans mtg_data.db (tables créées dans utils/db.js :
   agent_settings, agent_chats, agent_messages, agent_pending, audit_log).
   Règle absolue : la clé API Mistral n'est JAMAIS renvoyée en clair (getAgentSettingsMasked). */
import { getDb } from '../db.js';

/* ---------- réglages ---------- */
export function getAgentSetting(k) {
  const r = getDb().prepare('SELECT v FROM agent_settings WHERE k=?').get(k);
  return r ? r.v : null;
}
export function setAgentSetting(k, v) {
  getDb().prepare('INSERT INTO agent_settings (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v')
    .run(k, v);
}
/** Ce que l'API peut renvoyer au client : jamais la clé. */
export function agentSettingsPublic() {
  return {
    present: !!getAgentSetting('mistral_api_key'),
    model: getAgentSetting('model') || 'mistral-small-latest',
  };
}

/* ---------- chats & messages ---------- */
export const DEFAULT_TITLE = 'Nouveau chat';
export function createChat(title) {
  const now = Date.now() / 1000;
  const r = getDb().prepare('INSERT INTO agent_chats (title, created_at, updated_at) VALUES (?,?,?)')
    .run(String(title || DEFAULT_TITLE).slice(0, 80), now, now);
  return Number(r.lastInsertRowid);
}
export function touchChat(id) {
  getDb().prepare('UPDATE agent_chats SET updated_at=? WHERE id=?').run(Date.now() / 1000, id);
}
export function listChats() {
  return getDb().prepare(
    `SELECT c.id, c.title, c.created_at, c.updated_at,
            (SELECT COUNT(*) FROM agent_messages m WHERE m.chat_id = c.id) AS n
     FROM agent_chats c ORDER BY c.updated_at DESC LIMIT 50`).all();
}
export function getChat(id) {
  return getDb().prepare('SELECT id, title, created_at, updated_at FROM agent_chats WHERE id=?').get(id) || null;
}
export function deleteChat(id) {
  const db = getDb();
  db.prepare('DELETE FROM agent_messages WHERE chat_id=?').run(id);
  db.prepare('DELETE FROM agent_pending WHERE chat_id=?').run(id);
  db.prepare('DELETE FROM agent_chats WHERE id=?').run(id);
}
export function renameChat(id, title) {
  getDb().prepare('UPDATE agent_chats SET title=? WHERE id=?').run(String(title).slice(0, 80), id);
}
export function appendMessage(chatId, m) {
  const now = Date.now() / 1000;
  getDb().prepare(
    `INSERT INTO agent_messages (chat_id, role, content, tool_calls, tool_call_id, name, created_at)
     VALUES (?,?,?,?,?,?,?)`
  ).run(chatId, m.role, m.content ?? null,
        m.tool_calls ? (typeof m.tool_calls === 'string' ? m.tool_calls : JSON.stringify(m.tool_calls)) : null,
        m.tool_call_id ?? null, m.name ?? null, now);
  touchChat(chatId);
}
/** Historique brut (ordre chrono) — converti au format API Mistral par loop.js. */
export function chatMessages(chatId) {
  return getDb().prepare(
    'SELECT role, content, tool_calls, tool_call_id, name FROM agent_messages WHERE chat_id=? ORDER BY id'
  ).all(chatId);
}

/* ---------- actions write en attente de confirmation ---------- */
export function createPending(p) {
  getDb().prepare(
    `INSERT INTO agent_pending (id, chat_id, tool, tool_call_id, params, summary, detail, status, created_at)
     VALUES (?,?,?,?,?,?,?, 'pending', ?)`
  ).run(p.id, p.chatId, p.tool, p.toolCallId ?? null, JSON.stringify(p.params), p.summary, p.detail ?? null, Date.now() / 1000);
  return getPending(p.id);
}
export function getPending(id) {
  return getDb().prepare('SELECT * FROM agent_pending WHERE id=?').get(id) || null;
}
export function pendingForChat(chatId) {
  return getDb().prepare(
    "SELECT * FROM agent_pending WHERE chat_id=? AND status='pending' ORDER BY created_at DESC LIMIT 1"
  ).get(chatId) || null;
}
export function resolvePending(id, status) {
  getDb().prepare('UPDATE agent_pending SET status=?, resolved_at=? WHERE id=?')
    .run(status, Date.now() / 1000, id);
}

/* ---------- piste d'audit (undo des opérations write) ---------- */
export function audit({ tool, params, decision, result, undo }) {
  const r = getDb().prepare(
    'INSERT INTO audit_log (ts, tool, params, decision, result, undo, undone) VALUES (?,?,?,?,?,?,0)'
  ).run(Date.now() / 1000, tool, params ? JSON.stringify(params) : null, decision,
        result ? String(result).slice(0, 4000) : null, undo ? JSON.stringify(undo) : null);
  return Number(r.lastInsertRowid);
}
export function lastAudit() {
  // ne jamais reprendre une entrée undo_last (undo NULL) : cible = dernière action annulable non encore annulée
  return getDb().prepare("SELECT * FROM audit_log WHERE undone=0 AND undo IS NOT NULL AND tool != 'undo_last' ORDER BY id DESC LIMIT 1").get() || null;
}
export function markUndone(id) {
  getDb().prepare('UPDATE audit_log SET undone=1 WHERE id=?').run(id);
}
