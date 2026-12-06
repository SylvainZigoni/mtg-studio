/* Contrôleur proxy Moxfield (LECTURE seule) : GET /api/moxfield/deck?url=<lien moxfield>
   Le client ne peut pas appeler api2.moxfield.com directement (CORS -> NetworkError),
   le serveur fait la requête. N'accepte que les hôtes moxfield.com / www.moxfield.com
   (anti-SSRF) ; aucune donnée écrite, aucun prix lu ici.

   Endpoint public réel : GET https://api2.moxfield.com/v3/decks/all/<publicId>
   (l'ancien /v2/decks/<id> renvoie 405/403).
   Cloudflare bloque le fetch Node (undici) par empreinte TLS -> 403, même avec des
   headers navigateur ; on passe donc par curl.exe (présent sous Windows 10/11, sa
   poignée de main TLS est acceptée), avec repli sur fetch si curl est introuvable. */
import { execFile } from 'node:child_process';
import { sendJson } from '../utils/http.js';

const ALLOWED_HOSTS = ['moxfield.com', 'www.moxfield.com'];
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* GET via curl.exe -> { status, body } (status 0 = curl inutilisable/erreur réseau) */
function curlGet(url) {
  return new Promise((resolve) => {
    execFile(
      'curl',
      ['-sS', '--max-time', '20', '-w', '\n%{http_code}', '-H', `User-Agent: ${BROWSER_UA}`, '-H', 'Accept: application/json', url],
      { maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return resolve({ status: 0, body: '', error: String(stderr || err.message || err) });
        const i = String(stdout).lastIndexOf('\n');
        const status = parseInt(String(stdout).slice(i + 1), 10) || 0;
        resolve({ status, body: String(stdout).slice(0, i) });
      }
    );
  });
}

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
    const api = `https://api2.moxfield.com/v3/decks/all/${encodeURIComponent(slug)}`;
    let status = 0;
    let body = '';
    const c = await curlGet(api);
    if (c.status > 0) {
      status = c.status;
      body = c.body;
    } else {
      // repli fetch (curl absent) — risque de 403 Cloudflare selon l'empreinte TLS
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      try {
        const r = await fetch(api, { signal: ctrl.signal, headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' } });
        status = r.status;
        body = await r.text();
      } finally {
        clearTimeout(t);
      }
    }
    if (status === 404) return sendJson(res, 404, { ok: false, error: 'deck Moxfield introuvable (lien invalide ou deck privé)' });
    if (status === 403) return sendJson(res, 502, { ok: false, error: 'Moxfield refuse la requête (403 — Cloudflare)' });
    if (status !== 200) return sendJson(res, 502, { ok: false, error: `Moxfield répond ${status || 'indisponible'}` });
    let j;
    try {
      j = JSON.parse(body);
    } catch {
      return sendJson(res, 502, { ok: false, error: 'réponse Moxfield non JSON' });
    }
    sendJson(res, 200, { ok: true, deck: j });
  } catch (e) {
    sendJson(res, 502, { ok: false, error: String(e.message || e) });
  }
}
