/* GET /api/cards/meta?names=A|B|C — métadonnées de cartes lues dans prices.db (local,
   hors-ligne, AUCUN appel Scryfall) pour résoudre les noms des decks MTGTop8.
   names séparés par |, max 300. Réponse : {ok, n, cards:[{req, scryfall_id, name, set,
   type_line, cmc, colors, rarity, mana_cost, legalities, produced_mana, color_identity}], missing:[...]}.
   - exclut les Art Series (rarity NULL / type_line 'Card') ;
   - "X" matche aussi la face avant d'une carte double "X // Y" (substr + ' // ') ;
   - les cartes splittées écrites "A / B" (MTGTop8) sont aussi cherchées en "A // B". */
import fs from 'node:fs';
import path from 'node:path';
import { sendJson } from '../utils/http.js';
import { getPricesDb, pricesAvailable } from '../utils/pricesDb.js';
import { ROOT } from '../utils/paths.js';

const MAX_NAMES = 300;
const IMG_SIZES = new Set(['small', 'normal', 'large', 'art_crop', 'border_crop']);
const SFID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getCardsMeta(req, res) {
  try {
    if (!pricesAvailable()) {
      return sendJson(res, 503, { ok: false, error: 'prices.db absent — lancer `python price_seed.py cardsmeta`' });
    }
    const names = [...new Set(String(req.query.names || '').split('|').map(s => s.trim()).filter(Boolean))].slice(0, MAX_NAMES);
    if (!names.length) return sendJson(res, 400, { ok: false, error: 'param names requis (noms séparés par |)' });
    const db = getPricesDb();
    const q = db.prepare(
      'SELECT scryfall_id, name, "set", type_line, cmc, colors, rarity, mana_cost, legalities, produced_mana, color_identity ' +
      'FROM cards WHERE rarity IS NOT NULL AND type_line <> \'Card\' ' +
      'AND (name = ? COLLATE NOCASE OR substr(name, 1, length(?)+4) = ? || \' // \') ' +
      'ORDER BY released_at ASC LIMIT 3'
    );
    const cards = [], missing = [];
    for (const n of names) {
      // MTGTop8 écrit les cartes splittées « Wear / Tear » (Scryfall : « Wear // Tear ») : on essaie les 2 formes
      const cands = (n.includes('//') || !n.includes(' / ')) ? [n] : [n, n.replace(/ \/ /g, ' // ')];
      let rows = [];
      for (const c of cands) { rows = q.all(c, c, c); if (rows.length) break; }
      if (rows.length) cards.push({ req: n, ...rows[0] });
      else missing.push(n);
    }
    sendJson(res, 200, { ok: true, n: names.length, cards, missing });
  } catch (e) {
    sendJson(res, 500, { ok: false, error: String(e.message || e) });
  }
}

/* POST /api/cards/image {sfid, size, b64} — persiste un JPEG de carte téléchargé à la
   volée par le client dans assets/cards/<size>/<c1>/<c2>/<sfid>.jpg (gitignoré, servi
   en statique ensuite -> hors-ligne après la 1re consultation). Visuel uniquement. */
export function postCardImage(req, res) {
  try {
    if (req.bodyError) {
      const e = new Error(req.bodyError); e.status = 400; throw e;
    }
    const { sfid, size, b64 } = req.body || {};
    if (typeof sfid !== 'string' || !SFID_RE.test(sfid)) {
      return sendJson(res, 400, { ok: false, error: 'sfid invalide (uuid)' });
    }
    if (typeof size !== 'string' || !IMG_SIZES.has(size)) {
      return sendJson(res, 400, { ok: false, error: 'size invalide (small|normal|large|art_crop|border_crop)' });
    }
    if (typeof b64 !== 'string' || !b64.length || b64.length > 3000000) {
      return sendJson(res, 400, { ok: false, error: 'b64 invalide (≤ ~2,2 Mo)' });
    }
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 100 || buf[0] !== 0xFF || buf[1] !== 0xD8) {
      return sendJson(res, 400, { ok: false, error: 'image invalide (JPEG attendu)' });
    }
    const rel = `assets/cards/${size}/${sfid[0]}/${sfid[1]}/${sfid}.jpg`;   // sfid validé : pas de traversal
    const file = path.join(ROOT, rel);
    if (fs.existsSync(file)) return sendJson(res, 200, { ok: true, saved: false, existed: true, file: rel });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    sendJson(res, 200, { ok: true, saved: true, file: rel });
  } catch (e) {
    sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) });
  }
}
