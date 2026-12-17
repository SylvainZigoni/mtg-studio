/* loop.js — boucle ReAct de l’agent : system prompt + historique (agent_messages) -> appel
   Mistral avec les outils -> exécution des outils 'read' -> les outils 'write' créent une
   ligne agent_pending et INTERROMPENT la boucle ; la confirmation (confirmPending) exécute
   l’outil, écrit l’audit_log (undo) puis RELANCE la boucle.
   L’historique est reconstruit depuis la BDD à chaque étape : la boucle survit à un restart.
   - arrêt : stopChat(chatId) aborte l’appel Mistral en cours + un flag fait sortir la boucle
     entre les étapes -> {stopped:true} ; le client a un bouton « Arrêter ».
   - progression : progressOf(chatId) exposé via GET /api/agent/progress (poll client 1 s). */
import crypto from 'node:crypto';
import { SYSTEM_PROMPT, DEFAULT_MODEL } from './prompt.js';
import { TOOLS, findTool, toolSchemasForApi, executeTool } from './tools.js';
import { validateParams } from './validate.js';
import { mistralChat } from './llm.js';
import * as store from './store.js';

const MAX_STEPS = 10;
const busy = new Set();                 // chat_id en cours (409 si re-entry)
const aborts = new Map();               // chat_id -> AbortController (bouton Arrêter)
const progress = new Map();              // chat_id -> {busy, step, maxSteps, lastTool, status}

export function progressOf(chatId) {
  const p = progress.get(chatId);
  return p || { busy: false, step: 0, maxSteps: MAX_STEPS, lastTool: null, status: 'inactif' };
}
function setProgress(chatId, patch) {
  progress.set(chatId, { ...progressOf(chatId), ...patch });
}

/** Arrête un tour en cours (bouton « Arrêter »). Retourne true si un tour était en cours. */
export function stopChat(chatId) {
  const ctrl = aborts.get(chatId);
  if (!ctrl) return false;
  ctrl.abort();
  setProgress(chatId, { status: 'arrêt demandé…' });
  return true;
}

function toApiMessages(chatId) {
  const out = [{ role: 'system', content: SYSTEM_PROMPT }];
  for (const m of store.chatMessages(chatId)) {
    if (m.role === 'assistant' && m.tool_calls) {
      out.push({ role: 'assistant', content: m.content || '', tool_calls: JSON.parse(m.tool_calls) });
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, name: m.name, content: m.content || '' });
    } else {
      out.push({ role: m.role, content: m.content || '' });
    }
  }
  return out;
}

async function loop(chatId, signal) {
  const key = store.getAgentSetting('mistral_api_key');
  if (!key) {
    return { needKey: true, done: true, error: 'Clé API Mistral absente : renseignez-la dans Paramètres → Agent IA (compte gratuit sur console.mistral.ai).' };
  }
  const model = store.getAgentSetting('model') || DEFAULT_MODEL;
  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal && signal.aborted) {
      store.appendMessage(chatId, { role: 'assistant', content: '⏹ Tour interrompu par l’utilisateur.' });
      return { stopped: true, done: true, reply: '⏹ Tour interrompu par l’utilisateur.' };
    }
    setProgress(chatId, { busy: true, step: step + 1, maxSteps: MAX_STEPS, status: 'appel au modèle…', lastTool: progressOf(chatId).lastTool });
    let msg;
    try {
      msg = await mistralChat({ apiKey: key, model, messages: toApiMessages(chatId), tools: toolSchemasForApi(), signal });
    } catch (e) {
      if (signal && signal.aborted) {
        store.appendMessage(chatId, { role: 'assistant', content: '⏹ Tour interrompu par l’utilisateur.' });
        return { stopped: true, done: true, reply: '⏹ Tour interrompu par l’utilisateur.' };
      }
      return { done: true, apiError: true, error: String(e.message || e) };
    }
    if (signal && signal.aborted) {
      store.appendMessage(chatId, { role: 'assistant', content: '⏹ Tour interrompu par l’utilisateur.' });
      return { stopped: true, done: true, reply: '⏹ Tour interrompu par l’utilisateur.' };
    }
    store.appendMessage(chatId, { role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls || null });
    if (!msg.tool_calls || !msg.tool_calls.length) {
      setProgress(chatId, { status: 'terminé' });
      return { done: true, reply: msg.content || '' };
    }

    let pending = null;
    for (let ti = 0; ti < msg.tool_calls.length; ti++) {
      const tc = msg.tool_calls[ti];
      if (signal && signal.aborted) break;
      const tool = findTool(tc.function && tc.function.name);
      let raw = null;
      try { raw = JSON.parse(tc.function.arguments || '{}'); } catch { raw = null; }
      if (!tool || raw === null) {
        store.appendMessage(chatId, { role: 'tool', tool_call_id: tc.id, name: (tc.function && tc.function.name) || '?', content: JSON.stringify({ ok: false, error: 'outil inconnu ou arguments non JSON' }) });
        continue;
      }
      const v = validateParams(tool.parameters, raw);
      if (!v.ok) {
        store.appendMessage(chatId, { role: 'tool', tool_call_id: tc.id, name: tool.name, content: JSON.stringify({ ok: false, error: 'paramètres invalides : ' + v.errors.join('; ') }) });
        continue;
      }
      if (tool.permission === 'write') {
        let summary = tool.describe ? tool.describe(v.value) : tool.name;
        let detail = null;
        if (tool.preview) {
          const pv = await tool.preview(v.value);
          if (pv.summary) summary = pv.summary;
          if (pv.detail) detail = JSON.stringify(pv.detail);
        }
        pending = store.createPending({
          id: crypto.randomUUID(), chatId, tool: tool.name, toolCallId: tc.id,
          params: v.value, summary, detail,
        });
        setProgress(chatId, { status: `confirmation requise : ${tool.name}` });
        // les tool_calls restants de ce message n’auront pas de réponse : on les marque « non exécuté »
        // pour garder un historique valide (sinon l’appel suivant au modèle échoue en 400)
        for (let tj = ti + 1; tj < msg.tool_calls.length; tj++) {
          const rest = msg.tool_calls[tj];
          store.appendMessage(chatId, { role: 'tool', tool_call_id: rest.id, name: (rest.function && rest.function.name) || '?', content: JSON.stringify({ ok: false, error: 'non exécuté : un appel write précédent requiert une confirmation' }) });
        }
        break; // la boucle s’interrompt : confirmation humaine requise
      }
      setProgress(chatId, { status: `outil ${tool.name}…`, lastTool: tool.name });
      const res = await executeTool(tool, v.value);
      // 20000 : les listes récapitulatives complètes (deals/avoid/newCards) passent avant items dans new_edition_picks
      store.appendMessage(chatId, { role: 'tool', tool_call_id: tc.id, name: tool.name, content: JSON.stringify(res).slice(0, 20000) });
    }
    if (signal && signal.aborted) {
      store.appendMessage(chatId, { role: 'assistant', content: '⏹ Tour interrompu par l’utilisateur.' });
      return { stopped: true, done: true, reply: '⏹ Tour interrompu par l’utilisateur.' };
    }
    if (pending) {
      return { pending: { id: pending.id, tool: pending.tool, summary: pending.summary, params: JSON.parse(pending.params), detail: pending.detail || null } };
    }
  }
  setProgress(chatId, { status: 'terminé (limite d’étapes)' });
  return { done: true, reply: '(nombre maximal d’étapes atteint — reformulez votre demande plus précisément)' };
}

/** Enveloppe d’exécution d’un tour avec gestion busy/abort/progress. */
async function runLoop(chatId, fn) {
  if (busy.has(chatId)) { const e = new Error('un tour est déjà en cours pour ce chat'); e.status = 409; throw e; }
  const ctrl = new AbortController();
  busy.add(chatId);
  aborts.set(chatId, ctrl);
  setProgress(chatId, { busy: true, step: 0, maxSteps: MAX_STEPS, status: 'démarrage…', lastTool: null });
  try {
    return await fn(ctrl.signal);
  } finally {
    busy.delete(chatId);
    aborts.delete(chatId);
    setProgress(chatId, { busy: false });
  }
}

/** Nouveau tour utilisateur sur un chat (créé par le contrôleur si besoin). */
export async function runTurn(chatId, userText) {
  // un pending encore ouvert = abandonné par l’utilisateur (nouveau message) : on le résout et on
  // ajoute la réponse tool manquante AVANT le message user, sinon l’appel au modèle échoue (400 Mistral)
  const openPending = store.pendingForChat(chatId);
  if (openPending && openPending.status === 'pending') {
    store.resolvePending(openPending.id, 'superseded');
    store.appendMessage(chatId, { role: 'tool', tool_call_id: openPending.tool_call_id, name: openPending.tool, content: JSON.stringify({ ok: false, refused: true, error: 'action non confirmée (remplacée par un nouveau message)' }) });
  }
  store.appendMessage(chatId, { role: 'user', content: userText });
  // renommage auto : si le chat a encore le titre par défaut, le premier message devient le titre
  const chat = store.getChat(chatId);
  if (chat && (!chat.title || chat.title === store.DEFAULT_TITLE)) {
    const t = String(userText).trim().replace(/\s+/g, ' ').slice(0, 80);
    if (t && t !== store.DEFAULT_TITLE) store.renameChat(chatId, t);
  }
  return runLoop(chatId, (signal) => loop(chatId, signal));
}

/** Confirmation (ou refus) d’une action write en attente, puis reprise de la boucle. */
export async function confirmPending(pendingId, approved) {
  const p = store.getPending(pendingId);
  if (!p) { const e = new Error('action inconnue'); e.status = 404; throw e; }
  if (p.status !== 'pending') { const e = new Error('action déjà résolue'); e.status = 409; throw e; }
  store.resolvePending(pendingId, approved ? 'approved' : 'refused');
  const chatId = p.chat_id;
  const tool = findTool(p.tool);
  const params = JSON.parse(p.params);
  if (approved && tool) {
    const v = validateParams(tool.parameters, params);
    const res = v.ok ? await executeTool(tool, v.value) : { ok: false, error: 'paramètres invalides : ' + v.errors.join('; ') };
    const { undo, ...result } = res;
    if (res.ok) store.audit({ tool: p.tool, params, decision: 'approved', result: JSON.stringify(result).slice(0, 4000), undo: undo || null });
    store.appendMessage(chatId, { role: 'tool', tool_call_id: p.tool_call_id, name: p.tool, content: JSON.stringify({ ok: res.ok, ...result, error: res.error }).slice(0, 8000) });
  } else {
    store.appendMessage(chatId, { role: 'tool', tool_call_id: p.tool_call_id, name: p.tool, content: JSON.stringify({ ok: false, refused: true, error: 'action refusée par l’utilisateur' }) });
  }
  const r = await runLoop(chatId, (signal) => loop(chatId, signal));
  return { chatId, ...r };
}
