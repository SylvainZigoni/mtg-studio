/* Contrôleur proxy Moxfield (LECTURE seule) : GET /api/moxfield/deck?url=<lien moxfield>
   Le client ne peut pas appeler api2.moxfield.com directement (CORS -> NetworkError),
   le serveur fait le fetch. N'accepte que les hôtes moxfield.com / www.moxfield.com
   (anti-SSRF) ; aucune donnée écrite, aucun prix lu ici. */
import { sendJson } from '../utils/http.js';

const ALLOWED_HOSTS = ['moxfield.com', 'www.moxfield.com'];

export async function apiMoxfieldDeck(req, res) {
  try {
    const raw = String((req.query && req.query.url) || '').trim();
    let host, slug;
    try {
      const u = new URL(raw.startsWith('http') ? raw : 'https://' + raw);
      host = u.hostname.toLowerCase();
      slug = u.pathname.split('/').filter(Boolean).pop() || '';
    } catch {
      return sendJson(res, 400, { ok: false, error: 'url invalide' });
    }
    if (!ALLOWED_HOSTS.includes(host) || !slug)
      return sendJson(res, 400, { ok: false, error: 'lien Moxfield invalide (attendu https://moxfield.com/decks/<slug>)' });
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    let r;
    try {
      r = await fetch(`https://api2.moxfield.com/v2/decks/${encodeURIComponent(slug)}`, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'mtg-studio-local' }
      });
    } finally {
      clearTimeout(t);
    }
    if (!r.ok) return sendJson(res, 502, { ok: false, error: `Moxfield répond ${r.status}` });
    const j = await r.json();
    sendJson(res, 200, { ok: true, deck: j });
  } catch (e) {
    sendJson(res, 502, { ok: false, error: String(e.message || e) });
  }
}
