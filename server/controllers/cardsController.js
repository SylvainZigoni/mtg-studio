/* GET /api/cards/meta?names=A|B|C — métadonnées de cartes lues dans prices.db (local,
   hors-ligne, AUCUN appel Scryfall) pour résoudre les noms des decks MTGTop8.
   names séparés par |, max 300. Réponse : {ok, n, cards:[{req, scryfall_id, name, set,
   type_line, cmc, colors, rarity, mana_cost, legalities, produced_mana}], missing:[...]}.
   - exclut les Art Series (rarity NULL / type_line 'Card') ;
   - "X" matche aussi la face avant d'une carte double "X // Y" (substr + ' // '). */
import { sendJson } from '../utils/http.js';
import { getPricesDb, pricesAvailable } from '../utils/pricesDb.js';

const MAX_NAMES = 300;

export function getCardsMeta(req, res) {
  try {
    if (!pricesAvailable()) {
      return sendJson(res, 503, { ok: false, error: 'prices.db absent — lancer `python price_seed.py cardsmeta`' });
    }
    const names = [...new Set(String(req.query.names || '').split('|').map(s => s.trim()).filter(Boolean))].slice(0, MAX_NAMES);
    if (!names.length) return sendJson(res, 400, { ok: false, error: 'param names requis (noms séparés par |)' });
    const db = getPricesDb();
    const q = db.prepare(
      'SELECT scryfall_id, name, "set", type_line, cmc, colors, rarity, mana_cost, legalities, produced_mana ' +
      'FROM cards WHERE rarity IS NOT NULL AND type_line <> \'Card\' ' +
      'AND (name = ? COLLATE NOCASE OR substr(name, 1, length(?)+4) = ? || \' // \') ' +
      'ORDER BY released_at ASC LIMIT 3'
    );
    const cards = [], missing = [];
    for (const n of names) {
      const rows = q.all(n, n, n);
      if (rows.length) cards.push({ req: n, ...rows[0] });
      else missing.push(n);
    }
    sendJson(res, 200, { ok: true, n: names.length, cards, missing });
  } catch (e) {
    sendJson(res, 500, { ok: false, error: String(e.message || e) });
  }
}
