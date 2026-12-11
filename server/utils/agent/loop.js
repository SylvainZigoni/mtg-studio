/* loop.js — boucle ReAct de l’agent : system prompt + historique (agent_messages) -> appel
   Mistral avec les outils -> exécution des outils 'read' -> les outils 'write' créent une
   ligne agent_pending et INTERROMPENT la boucle ; la confirmation (confirmPending) exécute
   l’outil, écrit l’audit_log (undo) puis RELANCE la boucle.
   L’historique est reconstruit depuis la BDD à chaque étape : la boucle survit à un restart. */
import crypto from 'node:crypto';
import { SYSTEM_PROMPT, DEFAULT_MODEL } from './prompt.js';
import { TOOLS, findTool, toolSchemasForApi, executeTool } from './tools.js';
import { validateParams } from './validate.js';
import { mistralChat } from './llm.js';
import * as store from './store.js';

const MAX_STEPS = 10;
const busy = new Set(); // chat_id en cours (409 si re-entry)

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

async function loop(chatId) {
  const key = store.getAgentSetting('mistral_api_key');
  if (!key) {
    return { needKey: true, done: true, error: 'Clé API Mistral absente : renseignez-la dans Paramètres → Agent IA (compte gratuit sur console.mistral.ai).' };
  }
  const model = store.getAgentSetting('model') || DEFAULT_MODEL;
  for (let step = 0; step < MAX_STEPS; step++) {
    let msg;
    try {
      msg = await mistralChat({ apiKey: key, model, messages: toApiMessages(chatId), tools: toolSchemasForApi() });
    } catch (e) {
      return { done: true, apiError: true, error: String(e.message || e) };
    }
    store.appendMessage(chatId, { role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls || null });
    if (!msg.tool_calls || !msg.tool_calls.length) return { done: true, reply: msg.content || '' };

    let pending = null;
    for (const tc of msg.tool_calls) {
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
        pending = store.createPending({
          id: crypto.randomUUID(), chatId, tool: tool.name, toolCallId: tc.id,
          params: v.value, summary: tool.describe ? tool.describe(v.value) : tool.name,
        });
        break; // la boucle s’interrompt : confirmation humaine requise
      }
      const res = await executeTool(tool, v.value);
      store.appendMessage(chatId, { role: 'tool', tool_call_id: tc.id, name: tool.name, content: JSON.stringify(res).slice(0, 8000) });
    }
    if (pending) {
      return { pending: { id: pending.id, tool: pending.tool, summary: pending.summary, params: JSON.parse(pending.params) } };
    }
  }
  return { done: true, reply: '(nombre maximal d’étapes atteint — reformulez votre demande plus précisément)' };
}

/** Nouveau tour utilisateur sur un chat (créé par le contrôleur si besoin). */
export async function runTurn(chatId, userText) {
  if (busy.has(chatId)) { const e = new Error('un tour est déjà en cours pour ce chat'); e.status = 409; throw e; }
  busy.add(chatId);
  try {
    store.appendMessage(chatId, { role: 'user', content: userText });
    return await loop(chatId);
  } finally {
    busy.delete(chatId);
  }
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
  if (busy.has(chatId)) { const e = new Error('un tour est déjà en cours pour ce chat'); e.status = 409; throw e; }
  busy.add(chatId);
  try {
    const r = await loop(chatId);
    return { chatId, ...r };
  } finally {
    busy.delete(chatId);
  }
}
