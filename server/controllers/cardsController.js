/* GET /api/cards/meta?names=A|B|C — métadonnées de cartes lues dans prices.db (local,
   hors-ligne, AUCUN appel Scryfall) pour résoudre les noms des decks MTGTop8.
   names séparés par |, max 300. Réponse : {ok, n, cards:[{req, scryfall_id, name, set,
   type_line, cmc, colors, rarity, mana_cost, legalities, produced_mana, color_identity}], missing:[...]}.
   - exclut les Art Series (rarity NULL / type_line 'Card') ;
   - "X" matche aussi la face avant d'une carte double "X // Y" (substr + ' // ') ;
   - les cartes splittées écrites "A / B" (MTGTop8) sont aussi cherchées en "A // B".
   GET /api/cards/meta?prints=SET:CN|SET:CN|… (max 300) : même source, résolution PAR
   IMPRESSION (set+cn -> ligne complète) pour hydrater la vue collection en local :
   index cards_setcn d'abord, repli UPPER("set") pour les anciens sets en minuscules. */
import fs from 'node:fs';
import path from 'node:path';
import { sendJson } from '../utils/http.js';
import { getPricesDb, pricesAvailable } from '../utils/pricesDb.js';
import { ROOT } from '../utils/paths.js';

const MAX_NAMES = 300;
const IMG_SIZES = new Set(['small', 'normal', 'large', 'art_crop', 'border_crop']);
const SFID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/* « 1ère impression » : on préfère une extension régulière (core/expansion/draft_innovation/…)
   à toute date, PUIS la released_at min. Sinon les sets récurrents type SLD (date du 1er drop
   2019 pour toutes leurs cartes, ex. Scion of Draco sorti en SLD en 2025) battraient à tort
   les vraies premières impressions (MH2 2021). */
const REGULAR_SETS = ['core','expansion','draft_innovation','commander'];   // masters/FTV/promo/box = reprints ou produits spéciaux : jamais une « 1ère impression »
const REGULAR_SQL = REGULAR_SETS.map(s => `'${s}'`).join(',');
const rankOf = r => (REGULAR_SETS.includes(r.set_type) ? '0' : '1') + '|' + String(r.released_at || '9999');

export function getCardsMeta(req, res) {
  try {
    if (!pricesAvailable()) {
      return sendJson(res, 503, { ok: false, error: 'prices.db absent — lancer `python price_seed.py cardsmeta`' });
    }
    const db = getPricesDb();
    /* ---- mode prints : résolution batchée PAR IMPRESSION (SET:CN|SET:CN|…, max 300),
       utilisé par la vue collection pour hydrater les métadonnées des entrées
       (set+cn -> scryfall_id, image, rareté…) 100 % en local, sans Scryfall.
       1) correspondance exacte via l'index cards_setcn ; 2) repli insensible à la
       casse (UPPER("set")) pour les anciennes extensions stockées en minuscules (4ed…). */
    const prints = [...new Set(String(req.query.prints || '').split('|').map(s => s.trim()).filter(Boolean))].slice(0, MAX_NAMES);
    if (prints.length) {
      const COLS_P = 'scryfall_id, name, "set", cn, released_at, artist, colors, type_line, cmc, rarity, reserved, lang, mana_cost, legalities, produced_mana, color_identity, set_type';
      const pairs = prints.map(p => { const i = p.indexOf(':'); return i > 0 ? [p.slice(0, i), p.slice(i + 1)] : null; }).filter(Boolean);
      if (!pairs.length) return sendJson(res, 400, { ok: false, error: 'param prints invalide (attendu SET:CN|SET:CN, max 300)' });
      const keyOf = (s, c) => (s + ':' + c).toUpperCase();
      const best = new Map();   // clé normalisée -> ligne ; anglais préféré
      const take = rows => {
        for (const r of rows) {
          const key = keyOf(r.set, r.cn);
          const prev = best.get(key);
          if (!prev || (r.lang === 'English' && prev.lang !== 'English')) best.set(key, r);
        }
      };
      take(db.prepare(`SELECT ${COLS_P} FROM cards WHERE ${pairs.map(() => '("set"=? AND cn=?)').join(' OR ')}`).all(...pairs.flat()));
      const miss = pairs.filter(([s, c]) => !best.has(keyOf(s, c)));
      if (miss.length)   // 1 seul balayage pour les paires non trouvées en exact
        take(db.prepare(`SELECT ${COLS_P} FROM cards WHERE ${miss.map(() => '(UPPER("set")=? AND cn=?)').join(' OR ')}`)
          .all(...miss.flatMap(([s, c]) => [s.toUpperCase(), c])));
      const cards = [...best.values()].map(r => ({ req: r.set + ':' + r.cn, ...r }));
      const got = new Set(cards.map(r => keyOf(r.set, r.cn)));
      return sendJson(res, 200, { ok: true, n: prints.length, cards, missing: prints.filter(p => !got.has(p.toUpperCase())) });
    }
    const names = [...new Set(String(req.query.names || '').split('|').map(s => s.trim()).filter(Boolean))].slice(0, MAX_NAMES);
    if (!names.length) return sendJson(res, 400, { ok: false, error: 'param names requis (noms séparés par |)' });
    const COLS = 'scryfall_id, name, "set", type_line, cmc, colors, rarity, mana_cost, legalities, produced_mana, color_identity, released_at, set_type';
    // MTGTop8 écrit les cartes splittées « Wear / Tear » (Scryfall : « Wear // Tear ») : on essaie les 2 formes
    const candsOf = n => (n.includes('//') || !n.includes(' / ')) ? [n] : [n, n.replace(/ \/ /g, ' // ')];
    const all = [], byLower = new Map();   // nom en minuscules -> nom demandé
    for (const n of names) for (const c of candsOf(n)) { all.push(c); const k = c.toLowerCase(); if (!byLower.has(k)) byLower.set(k, n); }
    const uniq = [...new Set(all)];
    // 1 requête batchée indexée (name COLLATE NOCASE IN (...)) : ~1 ms pour 100 noms, contre
    // ~90 ms/nom en balayage complet avec l'ancien OR substr(...). Le 'COLLATE NOCASE' à gauche
    // est indispensable pour utiliser l'index cards_name_nocase (IN (...) COLLATE NOCASE utiliserait
    // l'index BINARY et raterait les casses différentes).
    const qAll = db.prepare(
      `SELECT ${COLS} FROM cards WHERE rarity IS NOT NULL AND type_line <> 'Card' AND name COLLATE NOCASE IN (${uniq.map(() => '?').join(',')})`
    );
    const best = new Map();   // nom demandé -> ligne (set régulier préféré, puis released_at min)
    for (const r of qAll.all(...uniq)) {
      const req = byLower.get(r.name.toLowerCase());
      if (!req) continue;
      const prev = best.get(req);
      if (!prev || rankOf(r) < rankOf(prev)) best.set(req, r);
    }
    // repli face avant « X // Y » pour les noms non trouvés en exact (LIKE, cas rare)
    const missing = names.filter(n => !best.has(n));
    if (missing.length) {
      const qLike = db.prepare(
        `SELECT ${COLS} FROM cards WHERE rarity IS NOT NULL AND type_line <> 'Card' AND name LIKE ? || ' // %' ORDER BY CASE WHEN set_type IN (${REGULAR_SQL}) THEN 0 ELSE 1 END, released_at ASC LIMIT 1`
      );
      for (const n of missing) for (const c of candsOf(n)) {
        const rows = qLike.all(c);
        if (rows.length) { best.set(n, rows[0]); break; }
      }
    }
    const cards = [];
    for (const n of names) if (best.has(n)) { const { released_at, ...row } = best.get(n); cards.push({ req: n, ...row }); }
    sendJson(res, 200, { ok: true, n: names.length, cards, missing: names.filter(n => !best.has(n)) });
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
