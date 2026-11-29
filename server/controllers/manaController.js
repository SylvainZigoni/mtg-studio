/* Contrôleur /api/mana/symbol — persiste dans assets/icons/mana/ un SVG de symbole de mana
   téléchargé à la volée par le client (svgs.scryfall.io = métadonnée/visuel, jamais un prix).
   L'app reste 100 % locale : le fichier écrit est servi ensuite en statique, hors-ligne. */
import fs from 'node:fs';
import path from 'node:path';
import { sendJson } from '../utils/http.js';
import { ROOT } from '../utils/paths.js';

const DIR = path.join(ROOT, 'assets', 'icons', 'mana');
const CODE_RE = /^[A-Z0-9]{1,4}$/;   // ex. W, 2U, WU, WP — jamais de séparateur de chemin
const MAX_SVG = 20000;                // un SVG de symbole fait ~1-2 Ko

export function postManaSymbol(req, res) {
  try {
    if (req.bodyError) {
      const e = new Error(req.bodyError); e.status = 400; throw e;
    }
    const { code, svg } = req.body || {};
    if (typeof code !== 'string' || !CODE_RE.test(code)) {
      return sendJson(res, 400, { ok: false, error: 'code invalide (A-Z0-9, 1-4 caractères)' });
    }
    if (typeof svg !== 'string' || !svg.includes('<svg') || svg.length > MAX_SVG) {
      return sendJson(res, 400, { ok: false, error: 'svg invalide (attendu : contenu <svg…>, ≤ 20 Ko)' });
    }
    const rel = `assets/icons/mana/${code}.svg`;
    const file = path.join(DIR, code + '.svg');   // code validé par CODE_RE : pas de traversal
    if (fs.existsSync(file)) return sendJson(res, 200, { ok: true, saved: false, existed: true, file: rel });
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(file, svg.replace(/\r\n?/g, '\n'), 'utf8');   // projet 100 % LF
    sendJson(res, 200, { ok: true, saved: true, file: rel });
  } catch (e) {
    sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) });
  }
}
