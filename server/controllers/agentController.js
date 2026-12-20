/* agentController.js — endpoints /api/agent/* (voir API.md §2 « Agent IA »).
   Conventions : {ok:true,…} / {ok:false,error} ; 400 params, 404 inconnu, 409 déjà en cours,
   502 échec appel Mistral. La clé API n’est JAMAIS renvoyée (settings GET masquée).
   - GET  /api/agent/chats                 -> liste des conversations
   - GET  /api/agent/chat?chat_id=         -> {chat, messages, pending}
   - POST /api/agent/chat {chat_id?, message} -> run tour (crée le chat si besoin)
   - POST /api/agent/chat/delete {chat_id}
   - POST /api/agent/confirm {pending_id, approved} -> exécute/refuse + reprend la boucle
   - GET  /api/agent/settings              -> {present, model} (masqué)
   - POST /api/agent/settings {api_key?, model?}
   - POST /api/agent/test                 -> test de la clé (liste des modèles) */
import { sendJson } from '../utils/http.js';
import * as store from '../utils/agent/store.js';
import { runTurn, confirmPending, stopChat, progressOf } from '../utils/agent/loop.js';
import { mistralTest } from '../utils/agent/llm.js';
import { MAX_MESSAGE } from '../utils/agent/prompt.js';

function badBody(req) { return req.bodyError ? Object.assign(new Error(req.bodyError), { status: 400 }) : null; }

export async function apiAgentChat(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const b = req.body || {};
    const message = String(b.message || '').trim();
    if (!message) return sendJson(res, 400, { ok: false, error: 'message requis' });
    if (message.length > MAX_MESSAGE) return sendJson(res, 400, { ok: false, error: `message trop long (max ${MAX_MESSAGE})` });
    let chatId = b.chat_id ? parseInt(b.chat_id, 10) : null;
    if (chatId != null && !store.getChat(chatId)) return sendJson(res, 404, { ok: false, error: 'chat inconnu' });
    if (!chatId) chatId = store.createChat(message.slice(0, 60));
    const r = await runTurn(chatId, message);
    sendJson(res, 200, { ok: true, chat_id: chatId, ...r, messages: store.chatMessages(chatId), pending: r.pending || store.pendingForChat(chatId) });
  } catch (e) {
    sendJson(res, e.status || 502, { ok: false, error: String(e.message || e) });
  }
}

export async function apiAgentConfirm(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const { pending_id, approved } = req.body || {};
    if (!pending_id || typeof approved !== 'boolean') return sendJson(res, 400, { ok: false, error: 'pending_id et approved (booléen) requis' });
    const r = await confirmPending(String(pending_id), approved);
    sendJson(res, 200, { ok: true, ...r, messages: store.chatMessages(r.chatId), pending: r.pending || store.pendingForChat(r.chatId) });
  } catch (e) {
    sendJson(res, e.status || 502, { ok: false, error: String(e.message || e) });
  }
}

export function apiAgentChats(req, res) {
  sendJson(res, 200, { ok: true, chats: store.listChats() });
}

/** Crée un chat vide (permet au client de poller la progression dès le 1er tour). */
export function apiAgentChatNew(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const title = String((req.body || {}).title || store.DEFAULT_TITLE).slice(0, 80);
    const id = store.createChat(title);
    sendJson(res, 200, { ok: true, chat_id: id });
  } catch (e) {
    sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) });
  }
}

/** Bouton « Arrêter » : aborte le tour en cours sur ce chat. */
export function apiAgentStop(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const id = parseInt((req.body || {}).chat_id || '', 10);
    if (!id || !store.getChat(id)) return sendJson(res, 404, { ok: false, error: 'chat inconnu' });
    sendJson(res, 200, { ok: true, stopped: stopChat(id) });
  } catch (e) {
    sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) });
  }
}

/** Progression du tour en cours (poll client ~1 s) : étape, outil courant, statut, pending. */
export function apiAgentProgress(req, res) {
  const id = parseInt((req.query || {}).chat_id || '', 10);
  if (!id) return sendJson(res, 400, { ok: false, error: 'chat_id requis' });
  const chat = store.getChat(id);
  if (!chat) return sendJson(res, 404, { ok: false, error: 'chat inconnu' });
  sendJson(res, 200, { ok: true, chat_id: id, ...progressOf(id), pending: store.pendingForChat(id) });
}

export function apiAgentChatGet(req, res) {
  const id = parseInt((req.query || {}).chat_id || '', 10);
  if (!id) return sendJson(res, 400, { ok: false, error: 'chat_id requis' });
  const chat = store.getChat(id);
  if (!chat) return sendJson(res, 404, { ok: false, error: 'chat inconnu' });
  sendJson(res, 200, { ok: true, chat, messages: store.chatMessages(id), pending: store.pendingForChat(id) });
}

export function apiAgentChatDelete(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const id = parseInt((req.body || {}).chat_id || '', 10);
    if (!id || !store.getChat(id)) return sendJson(res, 404, { ok: false, error: 'chat inconnu' });
    store.deleteChat(id);
    sendJson(res, 200, { ok: true });
  } catch (e) {
    sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) });
  }
}

/** Renomme une conversation (titre 1..80 cars). */
export function apiAgentChatRename(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const id = parseInt((req.body || {}).chat_id || '', 10);
    const title = String((req.body || {}).title || '').trim().slice(0, 80);
    if (!id || !store.getChat(id)) return sendJson(res, 404, { ok: false, error: 'chat inconnu' });
    if (!title) return sendJson(res, 400, { ok: false, error: 'title requis' });
    store.renameChat(id, title);
    sendJson(res, 200, { ok: true, chat: store.getChat(id) });
  } catch (e) {
    sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) });
  }
}

export function apiAgentSettingsGet(req, res) {
  sendJson(res, 200, { ok: true, ...store.agentSettingsPublic() });
}

export function apiAgentSettingsPost(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const b = req.body || {};
    if (b.clear_key === true) {
      store.setAgentSetting('mistral_api_key', ''); // effacement demandé
    } else if (b.api_key !== undefined && String(b.api_key).trim() !== '') {
      const k = String(b.api_key).trim();
      if (!/^[A-Za-z0-9_-]{8,200}$/.test(k)) return sendJson(res, 400, { ok: false, error: 'format de clé invalide' });
      store.setAgentSetting('mistral_api_key', k);
    } // api_key vide/absent = garder la clé existante
    if (b.model !== undefined) {
      const m = String(b.model || '').trim();
      if (!/^[a-z0-9._-]{1,60}$/i.test(m)) return sendJson(res, 400, { ok: false, error: 'nom de modèle invalide' });
      store.setAgentSetting('model', m);
    }
    sendJson(res, 200, { ok: true, ...store.agentSettingsPublic() });
  } catch (e) {
    sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) });
  }
}

export async function apiAgentTest(req, res) {
  const key = store.getAgentSetting('mistral_api_key');
  if (!key) return sendJson(res, 400, { ok: false, error: 'clé absente — enregistrez-la d’abord', needKey: true });
  try {
    const models = await mistralTest(key);
    sendJson(res, 200, { ok: true, models: models.slice(0, 50) });
  } catch (e) {
    sendJson(res, e.status === 401 ? 400 : 502, { ok: false, error: String(e.message || e) });
  }
}
