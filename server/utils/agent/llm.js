/* llm.js — client API Mistral (seule destination réseau autorisée pour l'agent).
   ALLOWLIST : MISTRAL_BASE est une constante — aucune URL ne vient du client ni du LLM.
   Node >= 22.5 : fetch global, aucune dépendance npm (server/ reste stdlib). */
const MISTRAL_BASE = 'https://api.mistral.ai/v1';
const TIMEOUT_MS = 60000;

/**
 * Appel chat completions avec tools (format function calling compatible Mistral).
 * @param {object} o.signal AbortSignal externe optionnel (bouton « Arrêter » de l'agent)
 * @returns {Promise<object>} message de choices[0] ({role, content, tool_calls?})
 */
export async function mistralChat({ apiKey, model, messages, tools, signal }) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const signals = [ctrl.signal, signal].filter(Boolean);
  const combined = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  try {
    const r = await fetch(MISTRAL_BASE + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages, tools, tool_choice: 'auto', temperature: 0.2 }),
      signal: combined,
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      const err = new Error(`Mistral ${r.status} : ${(j && (j.message || j.error?.message)) || r.statusText}`);
      err.status = r.status;
      throw err;
    }
    const msg = j && j.choices && j.choices[0] && j.choices[0].message;
    if (!msg) throw new Error('réponse Mistral illisible');
    return msg;
  } finally {
    clearTimeout(t);
  }
}

/** Test de clé : liste les modèles visibles. */
export async function mistralTest(apiKey) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(MISTRAL_BASE + '/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctrl.signal,
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      const err = new Error(`Mistral ${r.status} : ${(j && (j.message || j.error?.message)) || r.statusText}`);
      err.status = r.status;
      throw err;
    }
    return (j.data || []).map((m) => m.id);
  } finally {
    clearTimeout(t);
  }
}
