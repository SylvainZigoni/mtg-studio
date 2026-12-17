/* tools.js — définition des outils (tools) exposés au LLM Mistral par l'agent IA.
   Règle d'or : le LLM ne fait JAMAIS de SQL — chaque outil a un handler ici, en requêtes
   préparées/bindées, qui réutilise la logique existante (collectionController, stateController,
   pricesDb, snapshotDb). permission 'read' = exécuté direct ; 'write' = passe par la file de
   confirmation (agent_pending) + audit_log (undo).
   Les outils renvoient {ok:false, error:'…'} quand une base est absente (message avec la
   commande à lancer, comme les endpoints 503 existants) : le LLM le reformule à l'utilisateur. */
import fs from 'node:fs';
import { getDb, normName, dataMtimeMs, collectionQtyMap } from '../db.js';
import { loadState, saveState } from '../../controllers/stateController.js';
import {
  collEntries, saveEntries, keyOf, normEntry, metaFor, priceOf,
  collStats, filterEntries, sortKeyOf, rowOf,
} from '../../controllers/collectionController.js';
import { getPricesDb, pricesAvailable, blobPoints, blobAt, dayStr, todayOrdinal } from '../pricesDb.js';
import { snapshotAvailable, getSnapshotDb } from '../snapshotDb.js';
import { PRICES_DB } from '../paths.js';
import { lastAudit, markUndone } from './store.js';

const escLike = (s) => String(s).replace(/[\\%_]/g, (c) => '\\' + c);
const MISSING_PRICES = "prices.db absente — lancez « python scripts/price_seed.py prices » puis « weekly » (Paramètres → Mise à jour des prix).";
const MISSING_TOP8 = 'mtgtop8.sqlite absente — lancez le scraping (Paramètres → Mise à jour MTGTop8).';

/* ---------- helpers ---------- */

function resolveCard(name) {
  if (!pricesAvailable()) return null;
  const c = getPricesDb();
  const cols = 'scryfall_id, uuid, name, "set", cn, rarity, type_line, cmc, colors, legalities, released_at';
  let r = c.prepare(`SELECT ${cols} FROM cards WHERE name COLLATE NOCASE = ?`).get(String(name));
  let alts = null;
  if (!r) {
    const rows = c.prepare(`SELECT ${cols} FROM cards WHERE name LIKE ? ESCAPE '\\' ORDER BY released_at DESC LIMIT 5`).all('%' + escLike(name) + '%');
    r = rows[0] || null;
    if (rows.length > 1) alts = rows.map((x) => ({ name: x.name, set: x.set, cn: x.cn }));
  }
  if (!r) {
    // dernier repli : 1er mot du nom (tolère une faute sur la suite, ex. « Hogaak, Arisen Necrofauna »)
    const first = String(name).trim().split(/\s+/)[0];
    if (first && first.length >= 3) {
      const rows = c.prepare(`SELECT ${cols} FROM cards WHERE name LIKE ? ESCAPE '\\' ORDER BY released_at DESC LIMIT 5`).all(escLike(first) + '%');
      r = rows[0] || null;
      if (rows.length > 1) alts = rows.map((x) => ({ name: x.name, set: x.set, cn: x.cn }));
    }
  }
  if (!r) return null;
  const s = c.prepare('SELECT normal, foil, last_norm, last_foil, last_date FROM series WHERE uuid=?').get(r.uuid);
  return { scryfall_id: r.scryfall_id, name: r.name, set: String(r.set).toUpperCase(), cn: r.cn, rarity: r.rarity, type_line: r.type_line, cmc: r.cmc, colors: r.colors, legalities: r.legalities, released_at: r.released_at, series: s || null, alts };
}

/** resolveCard + repli nom FRANÇAIS : Scryfall lang:fr (métadonnées game:paper, jamais de prix) -> nom anglais -> prices.db.
 *  Renvoie la ligne anglaise avec `frName` renseigné. */
async function resolveCardAny(name) {
  const r = resolveCard(name);
  if (r) return r;
  const fr = await scryfallSearchFr(String(name), 1);
  if (!fr.length) return null;
  const en = fr[0].en ? resolveCard(fr[0].en) : null;
  if (!en) return null;
  return { ...en, frName: fr[0].name };
}

function pricesMtimeLocal() {
  let m = 0;
  for (const s of ['', '-wal', '-shm']) { try { m = Math.max(m, fs.statSync(PRICES_DB + s).mtimeMs); } catch {} }
  return m;
}

function getMyDecks() {
  try { return JSON.parse(loadState().mtg_decks || '[]'); } catch { return []; }
}
function getMatches() {
  try { const v = JSON.parse(loadState().mtg_matches || '[]'); return Array.isArray(v) ? v : (v.matches || []); } catch { return []; }
}
function saveMatches(matches) { saveState({ mtg_matches: matches }); }
function saveMyDecks(decks) { saveState({ mtg_decks: decks }); }

/** "4x Foudre||1x Eclair", "4x Foudre\n1x Eclair" (sauts de ligne) ou [{name, qty}] -> [{name, qty}]
 *  Accepte un marqueur sideboard « SB: 4x Nom », « 4x SB: Nom » ou « (SB) Nom » -> {name, qty, side:true}. */
const SB_MARK = /^(?:\(\s*)?(?:sb|sideboard)\s*(?:\)\s*)?\s*:?\s*/i;
function parseOneDeckLine(raw) {
  let t = String(raw).trim();
  let side = false;
  if (SB_MARK.test(t)) { side = true; t = t.replace(SB_MARK, ''); }
  const m = t.match(/^(\d{1,2})\s*x?\s+(.+)$/i); // « 4x Nom » ou « 4 Nom » (qty sur 2 chiffres max : « 1996 World Champion » reste un nom)
  let qty = 1, body = t;
  if (m) { qty = parseInt(m[1], 10); body = m[2]; }
  if (SB_MARK.test(body)) { side = true; body = body.replace(SB_MARK, ''); } // « 4x SB: Nom »
  return { name: body.trim(), qty: Math.max(1, qty), ...(side ? { side: true } : {}) };
}
export function parseDeckList(list) {
  if (Array.isArray(list)) {
    return list.filter((x) => x && x.name).map((x) => {
      const it = parseOneDeckLine(x.name);
      return { name: it.name, qty: Math.max(1, parseInt(x.qty, 10) || it.qty), ...(x.side || it.side ? { side: true } : {}), ...(x.maybe ? { maybe: true } : {}) };
    });
  }
  return String(list || '').split(/\r?\n|\|\|/).map((x) => x.trim()).filter(Boolean).map(parseOneDeckLine);
}

/* ---------- top8 : validation des codes format + hints (évite les faux « indisponible ») ---------- */
function validFmt(c, fmt) {
  const v = String(fmt || '').trim();
  return c.prepare('SELECT code, name FROM formats WHERE UPPER(code)=UPPER(?) OR UPPER(name)=UPPER(?)').get(v, v) || null;
}
function fmtError(c, fmt) {
  const codes = c.prepare('SELECT code, name FROM formats ORDER BY code').all();
  return { ok: false, error: `format inconnu "${fmt}" — codes valides : ${codes.map((f) => `${f.code}=${f.name}`).join(', ')}` };
}
function top8Hint(c) {
  const formats = c.prepare('SELECT f.code, f.name, COUNT(d.did) n FROM formats f LEFT JOIN decks d ON d.format=f.code AND d.fetched=1 GROUP BY f.code ORDER BY n DESC').all();
  const dr = c.prepare('SELECT MIN(event_date) a, MAX(event_date) b FROM events WHERE fetched=1').get();
  return { formats, dateMin: dr.a || null, dateMax: dr.b || null };
}

/* ---------- undo (appliqué par l'outil undo_last après confirmation) ---------- */
export function applyUndo(undo) {
  if (!undo || !undo.kind) throw new Error('undo invalide');
  if (undo.kind === 'coll_add') {
    let entries = collEntries();
    const added = new Set(undo.addedIds || []);
    entries = entries.filter((e) => !added.has(e.id));
    for (const p of undo.prev || []) {
      const e = entries.find((x) => x.id === p.id);
      if (e) e.qty = p.qty; // restauration de la quantité d'avant fusion
    }
    saveEntries(entries);
    return 'ajouts annulés';
  }
  if (undo.kind === 'coll_reinsert') {
    saveEntries([...collEntries(), ...(undo.entries || [])]);
    return `${(undo.entries || []).length} entrée(s) restaurée(s)`;
  }
  if (undo.kind === 'deck_remove') {
    const decks = getMyDecks().filter((d) => d.id !== undo.id);
    saveMyDecks(decks);
    return 'deck supprimé';
  }
  if (undo.kind === 'deck_restore') {
    const decks = getMyDecks();
    if (!decks.some((d) => d.id === undo.deck.id)) decks.push(undo.deck);
    saveMyDecks(decks);
    return `deck « ${undo.deck.name} » restauré`;
  }
  if (undo.kind === 'deck_set_list') {
    saveMyDecks(getMyDecks().map((d) => (d.id === undo.id ? { ...d, list: undo.prevList } : d)));
    return 'liste du deck restaurée';
  }
  if (undo.kind === 'match_remove') {
    saveMatches(getMatches().filter((m) => m.id !== undo.id));
    return 'match supprimé';
  }
  throw new Error('kind undo inconnu : ' + undo.kind);
}

/* map (UPPER(set)|cn) -> série de prix, chargée en une fois et cachée (mtime prices.db) */
let seriesMapCache = { key: '', map: null };
function seriesMap() {
  const key = pricesMtimeLocal();
  if (seriesMapCache.key === key && seriesMapCache.map) return seriesMapCache.map;
  const map = new Map();
  if (pricesAvailable()) {
    const c = getPricesDb();
    const rows = c.prepare(`SELECT UPPER(c."set") st, c.cn, c.lang, s.normal, s.foil, s.last_norm, s.last_foil FROM cards c JOIN series s ON s.uuid = c.uuid`).all();
    for (const r of rows) {
      const k = r.st + '|' + String(r.cn);
      const prev = map.get(k);
      if (!prev || (r.lang === 'English' && prev.lang !== 'English')) map.set(k, { normal: r.normal, foil: r.foil, last_norm: r.last_norm, last_foil: r.last_foil, lang: r.lang });
    }
  }
  seriesMapCache = { key, map };
  return map;
}
const seriesOfEntry = (set, cn) => (!set || cn == null) ? null : seriesMap().get(String(set).toUpperCase() + '|' + String(cn)) || null;

/* map nom (lower) -> legalities JSON, cachée par mtime prices.db */
let legalitiesMapCache = { key: '', map: null };

/* ---------- définitions des outils ---------- */
/* fiche Scryfall (métadonnées UNIQUEMENT : stats + oracle_text — jamais de prix) par scryfall_id,
   avec cache 5 min. prices.db ne stocke pas power/toughness/oracle_text. */
const scryfallCache = new Map(); // scryfall_id -> { t, data }
async function scryfallMeta(sfid) {
  const hit = scryfallCache.get(sfid);
  if (hit && Date.now() - hit.t < 300000) return hit.data;
  try {
    const r = await fetch(`https://api.scryfall.com/cards/${encodeURIComponent(sfid)}`, { headers: { 'User-Agent': 'MTG-Studio/2026 (local app)', Accept: 'application/json' } }); // /cards/:id = printings papier (game:paper) ; Scryfall exige un User-Agent
    if (!r.ok) return null;
    const j = await r.json();
    const data = { power: j.power ?? null, toughness: j.toughness ?? null, oracle_text: j.oracle_text ?? null, mana_cost: j.mana_cost ?? null };
    scryfallCache.set(sfid, { t: Date.now(), data });
    if (scryfallCache.size > 500) scryfallCache.delete(scryfallCache.keys().next().value);
    return data;
  } catch {
    return null;
  }
}

/** recherche Scryfall par nom FRANÇAIS (métadonnées game:paper uniquement — jamais de prix) */
async function scryfallSearchFr(q, limit) {
  try {
    const url = 'https://api.scryfall.com/cards/search?q=' + encodeURIComponent(`lang:fr game:paper !"${q}"`) + '&unique=prints';
    const r = await fetch(url, { headers: { 'User-Agent': 'MTG-Studio/2026 (local app)', Accept: 'application/json' } });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.data || []).slice(0, limit).map((x) => ({
      scryfall_id: x.id, name: x.printed_name || x.name, en: x.name, set: String(x.set).toUpperCase(), cn: x.collector_number,
      rarity: x.rarity, type_line: x.type_line, cmc: x.cmc, colors: JSON.stringify(x.colors || []), released_at: x.released_at,
    }));
  } catch {
    return [];
  }
}

/* ---------- construction de deck (outil write build_deck) ---------- */
const BASIC_LANDS = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest', C: 'Wastes' };
const FMT_LEGALITY = { PAU: 'pauper', PEA: 'pauper', MO: 'modern', LE: 'legacy', VI: 'vintage', PREM: 'premodern', EDH: 'duel' };

/** métadonnées prices.db pour une liste de noms (batch, COLLATE NOCASE à gauche pour l'index) */
let cardNamesLowerCache = null;
function allCardNamesLower() {
  if (cardNamesLowerCache) return cardNamesLowerCache;
  const c = getPricesDb();
  cardNamesLowerCache = new Set(c.prepare('SELECT DISTINCT lower(name) n FROM cards').all().map((r) => r.n));
  return cardNamesLowerCache;
}

function cardMetaMap(names) {
  const map = new Map();
  if (!pricesAvailable() || !names.length) return map;
  const c = getPricesDb();
  for (let i = 0; i < names.length; i += 200) {
    const chunk = names.slice(i, i + 200);
    const ph = chunk.map(() => '?').join(',');
    for (const r of c.prepare(`SELECT scryfall_id, name, colors, mana_cost, rarity, legalities, type_line FROM cards WHERE name COLLATE NOCASE IN (${ph})`).all(...chunk)) {
      const k = String(r.name).toLowerCase();
      const prev = map.get(k);
      if (!prev) { map.set(k, { ...r, sfids: [r.scryfall_id] }); continue; }
      prev.sfids.push(r.scryfall_id); // une carte a plusieurs impressions : on garde tous les scryfall_id
      // métadonnées : préférer l'impression la plus complète (legalities renseignées, rareté connue)
      const score = (x) => (x.legalities ? 2 : 0) + (x.rarity ? 1 : 0);
      if (score(r) > score(prev)) map.set(k, { ...r, sfids: prev.sfids });
    }
  }
  return map;
}
/** légalité dans un format : legalities Scryfall (clé du format) ; repli pauper = rareté common (legalities vides = inconnu) */
function isLegalIn(row, fmtCode) {
  if (!row) return false;
  const key = FMT_LEGALITY[fmtCode] || fmtCode.toLowerCase();
  let lg = null;
  try { lg = JSON.parse(row.legalities || 'null'); } catch { lg = null; }
  if (lg && key in lg) return String(lg[key]).toLowerCase() === 'legal'; // Scryfall écrit "Legal" (capitale)
  if (fmtCode === 'PAU' || fmtCode === 'PEA') return row.rarity === 'common';
  return false;
}

/** prix courant (dernier prix connu) par nom de carte : meilleure impression = MIN(last_norm) sur toutes les
 *  impressions (pour une liste d’achats on prend l’édition la moins chère), repli foil si demandé. */
function priceByNameMap(names, foil = false) {
  const map = new Map();
  if (!pricesAvailable() || !names.length) return map;
  const c = getPricesDb();
  for (let i = 0; i < names.length; i += 200) {
    const chunk = names.slice(i, i + 200);
    const ph = chunk.map(() => '?').join(',');
    for (const r of c.prepare(`SELECT c.name, s.last_norm, s.last_foil FROM cards c JOIN series s ON s.uuid=c.uuid WHERE c.name COLLATE NOCASE IN (${ph})`).all(...chunk)) {
      const k = String(r.name).toLowerCase();
      const p = foil ? (r.last_foil ?? r.last_norm) : r.last_norm;
      if (p == null) continue;
      const prev = map.get(k);
      if (prev == null || p < prev) map.set(k, p);
    }
  }
  return map;
}

/** Calcule un deck depuis les decks top8 du format (sans rien écrire). */
/** couleurs d'une carte : colors d'abord, repli sur les symboles du mana_cost ({U} -> U) */
function pipsOf(m) {
  const out = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  let cols = [];
  try { cols = JSON.parse((m && m.colors) || '[]'); } catch { cols = []; }
  for (const c of cols) if (c in out) out[c]++;
  if (!cols.length && m && m.mana_cost) {
    for (const mm of String(m.mana_cost).matchAll(/\{([WUBRG])\}/g)) out[mm[1]]++;
  }
  return out;
}

/** Ensemble des scryfall_id possédés (via set/cn -> metaFor) + map norm->qty (repli entrées sans set/cn).
 *  Indispensable : la collection peut être saisie en français (« Ombre nantuko ») tandis que les
 *  decks MTGTop8 sont en anglais (« Nantuko Shade ») — comparer les noms échouerait. */
function ownedSets() {
  const sfids = new Set();
  const sfidQty = new Map(); // scryfall_id -> quantité totale possédée (toutes finitions)
  for (const e of collEntries()) {
    const m = metaFor(e.set, e.cn);
    if (m) {
      sfids.add(m.scryfall_id);
      sfidQty.set(m.scryfall_id, (sfidQty.get(m.scryfall_id) || 0) + (+e.qty || 0));
    }
  }
  return { sfids, sfidQty, byNorm: collectionQtyMap() };
}
function isOwned(cardName, meta, owned) {
  if (meta && meta.sfids && meta.sfids.some((id) => owned.sfids.has(id))) return true;
  return (owned.byNorm.get(normName(cardName)) || 0) > 0;
}
/** quantité totale possédée d'une carte (somme sur toutes ses impressions via scryfall_id, repli par nom normalisé) */
function ownedQtyOf(cardName, meta, owned) {
  let q = 0;
  if (meta && meta.sfids) for (const id of meta.sfids) q += owned.sfidQty.get(id) || 0;
  if (!q) q = owned.byNorm.get(normName(cardName)) || 0;
  return q;
}

function computeDeck({ fmt, arch = '', name = '', owned_only = false, limit_decks = 20, dateFrom = '', dateTo = '' }) {
  if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
  const c = getSnapshotDb();
  const f = validFmt(c, fmt);
  if (!f) return fmtError(c, fmt);
  fmt = f.code;
  const dw = ['d.fetched = 1', 'd.format = ?'], dargs = [fmt];
  if (arch) { dw.push("(d.archetype LIKE ? ESCAPE '\\' OR d.deck_name LIKE ? ESCAPE '\\')"); const like = '%' + escLike(arch) + '%'; dargs.push(like, like); }
  if (dateFrom) { dw.push('e.event_date >= ?'); dargs.push(dateFrom); }
  if (dateTo) { dw.push('e.event_date <= ?'); dargs.push(dateTo); }
  const decks = c.prepare(`SELECT d.did, d.archetype FROM decks d JOIN events e ON e.eid = d.eid WHERE ${dw.join(' AND ')} ORDER BY e.event_date DESC, d.rank LIMIT ?`)
    .all(...dargs, limit_decks);
  if (!decks.length) {
    const archs = c.prepare('SELECT d.archetype a, COUNT(*) n FROM decks d WHERE d.fetched=1 AND d.format=? GROUP BY d.archetype ORDER BY n DESC LIMIT 15').all(fmt).map((r) => r.a || '(sans archétype)');
    return { ok: false, error: `aucun deck ${f.name}${arch ? ` « ${arch} »` : ''} dans la base`, hint: { archetypes: archs, ...top8Hint(c) } };
  }
  const dids = decks.map((d) => d.did);
  const agg = c.prepare(`SELECT card, board, SUM(qty) qty, COUNT(DISTINCT did) n FROM deck_cards WHERE did IN (${dids.map(() => '?').join(',')}) GROUP BY card, board`).all(...dids);
  const mainAgg = agg.filter((a) => a.board === 'main').sort((a, b) => b.n - a.n || b.qty - a.qty);
  const sideAgg = agg.filter((a) => a.board === 'side').sort((a, b) => b.n - a.n || b.qty - a.qty);
  const meta = cardMetaMap([...new Set([...mainAgg, ...sideAgg].map((a) => a.card))]);
  const owned = ownedSets();

  const skipped = { illegal: [], notOwned: [], unknown: [] };
  const limited = []; // owned_only : cartes possédées en quantité insuffisante (plafonnées)
  const missingSet = new Set(); // cartes des decks source absentes de la collection (signalées même en decklist complète)
  const check = (card, allowMissing) => {
    const m = meta.get(String(card).toLowerCase());
    if (!m) { skipped.unknown.push(card); return null; }
    if (!isLegalIn(m, fmt)) { skipped.illegal.push(card); return null; }
    if (!isOwned(card, m, owned)) {
      if (owned_only) {
        if (allowMissing) { missingSet.add(card); return m; }
        skipped.notOwned.push(card);
        return null;
      }
      missingSet.add(card); // owned_only=false : decklist complète, la carte est gardée ET signalée manquante
    }
    return m;
  };

  const TARGET_MAIN = 60;
  const LAND_SLOTS = 23;
  const main = [];
  let mainCount = 0;
  const addMain = (a, allowMissing) => {
    if (mainCount >= TARGET_MAIN - LAND_SLOTS) return false;
    if (main.some((x) => x.name === a.card)) return true; // déjà retenu (1re passe) : jamais de doublon en 2e passe
    const m = check(a.card, allowMissing);
    if (!m) return true;
    if (/land/i.test(m.type_line || '')) return true; // lands de base ajoutés séparément selon les couleurs
    const q = Math.min(4, Math.max(1, Math.round(a.qty / Math.max(1, a.n))));
    let add = Math.min(q, TARGET_MAIN - LAND_SLOTS - mainCount);
    if (owned_only) {
      const have = ownedQtyOf(a.card, m, owned);
      if (have < q) limited.push(`${a.card} (${have} possédée(s) au lieu de ${q})`);
      add = Math.min(add, have); // jamais plus que ce que la collection contient
    }
    if (add <= 0) return false;
    main.push({ name: a.card, qty: add });
    mainCount += add;
    return true;
  };
  for (const a of mainAgg) if (!addMain(a, false)) break;
  if (owned_only && mainCount < TARGET_MAIN - LAND_SLOTS) {
    // pas assez de cartes possédées : on complète avec les cartes des decks source (listées dans `missing`)
    for (const a of mainAgg) if (!addMain(a, true)) break;
  }
  // couleurs des sorts retenus -> répartition des terrains de base
  const pips = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  let unknownColors = 0;
  for (const it of main) {
    const m = meta.get(it.name.toLowerCase());
    const p = m ? pipsOf(m) : null;
    if (!m || (!p.W && !p.U && !p.B && !p.R && !p.G)) { unknownColors++; continue; }
    for (const k of Object.keys(pips)) pips[k] += p[k] * it.qty;
  }
  const landSlots = Math.min(LAND_SLOTS, TARGET_MAIN - mainCount); // le pad final complète à 60 en lands de base
  const colorKeys = Object.keys(pips).filter((k) => pips[k] > 0);
  const landPlan = [];
  if (colorKeys.length) {
    const tot = colorKeys.reduce((s, k) => s + pips[k], 0);
    let acc = 0;
    for (const k of colorKeys) {
      const n = k === colorKeys[colorKeys.length - 1] ? landSlots - acc : Math.max(1, Math.round((landSlots * pips[k]) / tot));
      landPlan.push([k, Math.min(n, landSlots - acc)]);
      acc += Math.min(n, landSlots - acc);
    }
  } else {
    landPlan.push(['C', landSlots]);
  }
  for (const [k, n] of landPlan) {
    if (n > 0) main.push({ name: BASIC_LANDS[k], qty: n });
  }
  mainCount = main.reduce((s, x) => s + x.qty, 0);
  // sécurité : jamais moins de 60 cartes main (pad avec le 1er terrain choisi)
  while (mainCount < TARGET_MAIN) {
    const land = main.find((x) => /Plains|Island|Swamp|Mountain|Forest|Wastes/.test(x.name));
    if (land) { land.qty++; mainCount++; } else { main.push({ name: 'Wastes', qty: TARGET_MAIN - mainCount }); mainCount = TARGET_MAIN; }
  }

  const side = [];
  let sideQty = 0; // le sideboard est limité à 15 cartes AU TOTAL (règle MTG), pas 15 types
  for (const a of sideAgg) {
    if (sideQty >= 15) break;
    const m = check(a.card, false);
    if (!m || /land/i.test(m.type_line || '')) continue;
    const q = Math.min(4, Math.max(1, Math.round(a.qty / Math.max(1, a.n))));
    let add = Math.min(q, 15 - sideQty);
    if (owned_only) add = Math.min(add, ownedQtyOf(a.card, m, owned));
    if (add <= 0) break;
    side.push({ name: a.card, qty: add });
    sideQty += add;
  }

  const fmtName = f.name;
  const warnings = [];
  const missing = [...missingSet];
  if (unknownColors) warnings.push(`${unknownColors} carte(s) sans couleur connue (prices.db) -> comptées incolores pour les terrains`);
  if (owned_only && skipped.notOwned.length) warnings.push(`${skipped.notOwned.length} carte(s) des decks source non possédées -> ignorées : ${skipped.notOwned.slice(0, 10).join(', ')}${skipped.notOwned.length > 10 ? '…' : ''}`);
  if (owned_only && limited.length) warnings.push(`${limited.length} carte(s) possédées en quantité insuffisante -> quantité plafonnée : ${limited.slice(0, 10).join(', ')}${limited.length > 10 ? '…' : ''}`);
  if (skipped.illegal.length) warnings.push(`${skipped.illegal.length} carte(s) non légales ${fmtName} -> ignorées`);
  if (missing.length) warnings.push(`${missing.length} carte(s) des decks source te manquent (à acquérir) : ${missing.slice(0, 15).join(', ')}${missing.length > 15 ? '…' : ''}`);
  return {
    ok: true, fmt, fmtName, arch: arch || null, sources: decks.length, dateFrom: dateFrom || null, dateTo: dateTo || null, missing, warnings,
    name: (name || '').trim().slice(0, 100) || `${arch || fmtName} (${fmtName})`,
    main, side, mainCount, sideCount: sideQty, limited,
    skipped,
  };
}

export const TOOLS = [
  // ===== READ =====
  {
    name: 'search_cards', permission: 'read',
    description: 'Recherche de cartes : par nom partiel (paramètre q, insensible à la casse) OU par artiste (paramètre artist, ex. "Frazetta"). Filtres optionnels : set (code édition ex. LEA), rarity (common/uncommon/rare/mythic), legality (format ex. pauper — carte légale dans ce format). Si le nom n’est pas trouvé en local (ex. nom français), un repli Scryfall lang:fr (métadonnées papier, jamais de prix) tente de le résoudre. Renvoie les impressions avec édition, n° collecteur, rareté, type, coût.',
    parameters: { type: 'object', properties: { q: { type: 'string', minLength: 1, maxLength: 100 }, artist: { type: 'string', minLength: 1, maxLength: 60 }, set: { type: 'string', maxLength: 10 }, rarity: { type: 'string', enum: ['common', 'uncommon', 'rare', 'mythic', 'special', 'bonus'] }, legality: { type: 'string', maxLength: 20 }, limit: { type: 'integer', minimum: 1, maximum: 50 } } },
    async run({ q = '', artist = '', set = '', rarity = '', legality = '', limit = 20 }) {
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      if (!q && !artist) return { ok: false, error: 'passe q (nom) ou artist' };
      const c = getPricesDb();
      const COLS = 'scryfall_id, name, "set", cn, rarity, type_line, cmc, colors, legalities, released_at';
      const post = (rows) => rows
        .filter((r) => !set || String(r.set).toUpperCase() === set.toUpperCase())
        .filter((r) => !rarity || r.rarity === rarity)
        .filter((r) => {
          if (!legality) return true;
          try { const lg = JSON.parse(r.legalities || '{}'); return String(lg[legality.toLowerCase()] || '').toLowerCase() === 'legal'; } catch { return false; }
        })
        .map((r) => ({ ...r, set: String(r.set).toUpperCase() }));
      if (artist) {
        const rows = c.prepare(`SELECT ${COLS} FROM cards WHERE artist LIKE ? ESCAPE '\\' ORDER BY released_at DESC LIMIT ?`)
          .all('%' + escLike(artist) + '%', limit * 4);
        const cards = post(rows).slice(0, limit);
        return { ok: true, n: cards.length, cards };
      }
      const rows = c.prepare(`SELECT ${COLS} FROM cards WHERE name LIKE ? ESCAPE '\\' ORDER BY released_at DESC LIMIT ?`)
        .all('%' + escLike(q) + '%', limit * 4);
      const local = post(rows);
      if (local.length) return { ok: true, n: local.length, cards: local.slice(0, limit) };
      // repli nom français via Scryfall (métadonnées game:paper uniquement)
      const fr = await scryfallSearchFr(q, limit);
      if (fr.length) return { ok: true, n: fr.length, via: 'scryfall-lang-fr', cards: fr };
      return { ok: true, n: 0, cards: [] };
    },
  },
  {
    name: 'card_info', permission: 'read',
    description: 'Fiche d’une carte : métadonnées + stats (power/toughness) + texte d’oracle (via Scryfall, métadonnées papier uniquement) + prix actuel (normal/foil, Cardmarket) + les 30 derniers points de la série de prix. À utiliser pour toute question sur les stats ou l’effet d’une carte — ne jamais réciter de mémoire.',
    parameters: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 100 } }, required: ['name'] },
    async run({ name }) {
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const r = await resolveCardAny(name);
      if (!r) return { ok: false, error: `carte « ${name} » introuvable (ni en local ni via Scryfall lang:fr)` };
      const pts = r.series && r.series.normal ? blobPoints(r.series.normal).slice(-30).map(([d, p]) => [dayStr(d), p]) : [];
      const meta = await scryfallMeta(r.scryfall_id);
      // legalities normalisées : toute clé de format absente = "Not Legal" (évite de lire une absence comme « légal »)
      let lg = {};
      try { lg = JSON.parse(r.legalities || '{}'); } catch {}
      for (const f of ['standard', 'pioneer', 'modern', 'legacy', 'pauper', 'vintage', 'commander', 'duel', 'premodern', 'brawl', 'historic', 'timeless', 'explorer', 'alchemy']) {
        if (!(f in lg)) lg[f] = 'Not Legal';
      }
      return { ok: true, card: { scryfall_id: r.scryfall_id, name: r.name, set: r.set, cn: r.cn, rarity: r.rarity, type_line: r.type_line, cmc: r.cmc, colors: r.colors, legalities: lg, mana_cost: (meta && meta.mana_cost) || null, power: meta?.power ?? null, toughness: meta?.toughness ?? null, oracle_text: meta?.oracle_text ?? null, released_at: r.released_at, last_norm: r.series?.last_norm ?? null, last_foil: r.series?.last_foil ?? null, last_date: r.series ? dayStr(r.series.last_date) : null, alts: r.alts }, last30: pts };
    },
  },
  {
    name: 'price_history', permission: 'read',
    description: 'Historique de prix d’une carte sur les N derniers jours (série Cardmarket, points [date ISO, prix €]). foil=true pour la série foil.',
    parameters: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, days: { type: 'integer', minimum: 1, maximum: 3650 }, foil: { type: 'boolean' } }, required: ['name'] },
    async run({ name, days = 30, foil = false }) {
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const r = await resolveCardAny(name);
      if (!r) return { ok: false, error: `carte « ${name} » introuvable (ni en local ni via Scryfall lang:fr)` };
      const blob = foil ? r.series?.foil : r.series?.normal;
      if (!r.series || !blob) return { ok: false, error: `pas de série de prix ${foil ? 'foil ' : ''}pour « ${r.name} »` };
      const from = todayOrdinal() - days;
      const pts = blobPoints(blob).filter(([d]) => d >= from).map(([d, p]) => [dayStr(d), p]);
      return { ok: true, name: r.name, set: r.set, cn: r.cn, foil, days, points: pts };
    },
  },
  {
    name: 'market_movers', permission: 'read',
    description: 'Cartes dont le prix a le plus monté / baissé sur une fenêtre (1w, 1m, 3m, 1y), d’après les séries de prix locales. scope=collection restreint aux cartes possédées.',
    parameters: {
      type: 'object',
      properties: {
        window: { type: 'string', enum: ['1w', '1m', '3m', '1y'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        scope: { type: 'string', enum: ['all', 'collection'] },
      },
    },
    run({ window = '1m', limit = 10, scope = 'all' }) {
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const days = { '1w': 7, '1m': 30, '3m': 90, '1y': 365 }[window];
      const key = [window, scope, pricesMtimeLocal(), dataMtimeMs()].join('|');
      if (moversCache.key === key && moversCache.data) return { ok: true, cached: true, ...moversCache.data };
      const c = getPricesDb();
      const today = todayOrdinal();
      const from = today - days;
      let owned = null;
      if (scope === 'collection') {
        owned = new Set();
        for (const e of collEntries()) { const m = metaFor(e.set, e.cn); if (m) owned.add(m.scryfall_id); }
      }
      const rows = c.prepare('SELECT c.scryfall_id sfid, c.name, c."set" st, c.cn, c.rarity, s.normal, s.last_norm FROM cards c JOIN series s ON s.uuid=c.uuid WHERE s.last_norm > 0').all();
      const out = [];
      for (const r of rows) {
        if (owned && !owned.has(r.sfid)) continue;
        let was = blobAt(r.normal, from);
        if (was == null || was <= 0) {
          const f = blobPoints(r.normal).find((p) => p[0] >= from && p[0] <= today && p[1] > 0);
          was = f ? f[1] : null;
        }
        if (was == null || was <= 0) continue;
        out.push({ sfid: r.sfid, name: r.name, set: String(r.st).toUpperCase(), cn: r.cn, rarity: r.rarity, now: r.last_norm, was, pct: (r.last_norm - was) / was });
      }
      out.sort((a, b) => b.pct - a.pct);
      const data = { window, scope, from: dayStr(from), to: dayStr(today), n: out.length, top: out.slice(0, limit), flop: out.slice(-limit).reverse() };
      moversCache = { key, data };
      return { ok: true, ...data };
    },
  },
  {
    name: 'collection_stats', permission: 'read',
    description: 'Statistiques globales de la collection de l’utilisateur : nombre d’entrées, quantité totale, cartes distinctes, valeur estimée (prix actuels), top cartes, tags, par édition.',
    parameters: { type: 'object', properties: {} },
    run() {
      const s = collStats();
      return { ok: true, stats: { entries: s.entries, qty: s.qty, distinct: s.distinct, value: s.value, noSet: s.noSet, tagCounts: s.tagCounts, topCards: s.topCards.slice(0, 10), years: s.years, perSet: Object.fromEntries(Object.entries(s.perSet).sort((a, b) => b[1].value - a[1].value).slice(0, 10)) } };
    },
  },
  {
    name: 'collection_list', permission: 'read',
    description: 'Liste paginée/filtrée de la collection (entrées avec métadonnées et prix joints). Filtres : texte, édition, foil, tag, artiste (artist, ex. "Frazetta"). Tris : name, qty, price, val, date, set, cmc.',
    parameters: {
      type: 'object',
      properties: {
        q: { type: 'string', maxLength: 100 }, set: { type: 'string', maxLength: 10 }, tag: { type: 'string', maxLength: 60 },
        artist: { type: 'string', maxLength: 60 },
        foil: { type: 'boolean' },
        sort: { type: 'string', enum: ['name', 'qty', 'price', 'val', 'date', 'set', 'cmc'] },
        order: { type: 'string', enum: ['asc', 'desc'] },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
    },
    run({ q = '', set = '', tag = '', artist = '', foil, sort = 'name', order = 'asc', limit = 50 }) {
      let entries = collEntries();
      entries = filterEntries(entries, { q, set, tags: tag || undefined, artist: artist || undefined, foil: foil === undefined ? undefined : (foil ? '1' : '0') }).list;
      const base = sort;
      entries.sort((a, b) => {
        const ka = sortKeyOf(a, metaFor(a.set, a.cn), base);
        const kb = sortKeyOf(b, metaFor(b.set, b.cn), base);
        return (ka < kb ? -1 : ka > kb ? 1 : 0) * (order === 'desc' ? -1 : 1);
      });
      return { ok: true, total: entries.length, rows: entries.slice(0, limit).map(rowOf) };
    },
  },
  {
    name: 'collection_entries_for_card', permission: 'read',
    description: 'Toutes les entrées de la collection pour une carte (une ligne par édition/finition/langue/condition) avec qty, foil, signed, lang, cond, set, cn, tags, prix. Pour tout détail : « combien sont foil / signées / en anglais / d’édition X ? ».',
    parameters: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 100 } }, required: ['name'] },
    run({ name }) {
      const k = normName(name);
      const entries = collEntries().filter((e) => (e.norm || normName(e.name)) === k).slice(0, 100).map(rowOf);
      return { ok: true, name, qty: entries.reduce((s2, e) => s2 + e.qty, 0), n: entries.length, entries };
    },
  },
  {
    name: 'collection_qty', permission: 'read',
    description: 'Quantité possédée d’une ou plusieurs cartes dans la collection (toutes finitions/éditions sommées). Ex. « combien de Nantuko Shade j’ai ? » → names:["Nantuko Shade"].',
    parameters: { type: 'object', properties: { names: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 100 } } }, required: ['names'] },
    run({ names }) {
      const owned = collectionQtyMap();
      return { ok: true, qty: names.map((n) => ({ name: n, qty: owned.get(normName(n)) || 0 })) };
    },
  },
  {
    name: 'my_decks_list', permission: 'read',
    description: 'Liste des decks personnels de l’utilisateur (clé mtg_decks) avec format, nombre de cartes et quantité totale. Filtre texte optionnel sur le nom.',
    parameters: { type: 'object', properties: { q: { type: 'string', maxLength: 100 } } },
    run({ q = '' }) {
      const qn = normName(q);
      const decks = getMyDecks()
        .filter((d) => !qn || normName(d.name || '').includes(qn))
        .map((d) => ({ id: d.id, name: d.name, format: d.format, cards: (d.list || []).length, qty: (d.list || []).reduce((s, c) => s + (+c.qty || 0), 0), createdAt: d.createdAt || null, folderId: d.folderId ?? null, commander: d.commander || null }));
      return { ok: true, n: decks.length, decks };
    },
  },
  {
    name: 'my_deck_get', permission: 'read',
    description: 'Détail d’un deck personnel : liste complète main/side avec quantités, format, commandant, commentaires.',
    parameters: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 40 } }, required: ['id'] },
    run({ id }) {
      const d = getMyDecks().find((x) => x.id === id);
      if (!d) return { ok: false, error: `deck « ${id} » introuvable` };
      const list = d.list || [];
      return { ok: true, deck: { id: d.id, name: d.name, format: d.format, createdAt: d.createdAt, commander: d.commander || null, commander2: d.commander2 || null, comments: d.comments || '', main: list.filter((c) => !c.side), side: list.filter((c) => c.side), totalQty: list.reduce((s, c) => s + (+c.qty || 0), 0) } };
    },
  },
  {
    name: 'top8_search_decks', permission: 'read',
    description: 'Recherche dans les decks MTGTop8 scrapés (mtgtop8.sqlite) : texte (nom/archetype/joueur), carte exacte (card=), format, plage de dates. Tri date/rank/nom/joueur/players.',
    parameters: {
      type: 'object',
      properties: {
        q: { type: 'string', maxLength: 100 }, card: { type: 'string', maxLength: 100 }, fmt: { type: 'string', maxLength: 10 },
        dateFrom: { type: 'string', maxLength: 10 }, dateTo: { type: 'string', maxLength: 10 },
        sort: { type: 'string', enum: ['date', 'rank', 'name', 'player', 'players'] }, order: { type: 'string', enum: ['asc', 'desc'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
    },
    run({ q = '', card = '', fmt = '', dateFrom = '', dateTo = '', sort = 'date', order = 'desc', limit = 20 }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      const c = getSnapshotDb();
      if (fmt) { const f = validFmt(c, fmt); if (!f) return fmtError(c, fmt); fmt = f.code; }
      const where = ['d.fetched = 1'], args = [];
      if (fmt) { where.push('d.format = ?'); args.push(fmt); }
      if (q) { const like = '%' + escLike(q) + '%'; where.push("(d.deck_name LIKE ? ESCAPE '\\' OR d.player LIKE ? ESCAPE '\\' OR d.archetype LIKE ? ESCAPE '\\')"); args.push(like, like, like); }
      if (card) { where.push('EXISTS (SELECT 1 FROM deck_cards dc WHERE dc.did = d.did AND dc.card = ? COLLATE NOCASE)'); args.push(card); }
      if (dateFrom) { where.push('e.event_date >= ?'); args.push(dateFrom); }
      if (dateTo) { where.push('e.event_date <= ?'); args.push(dateTo); }
      const sortCol = { date: 'e.event_date', rank: 'd.rank', name: 'd.deck_name', player: 'd.player', players: 'e.players' }[sort] || 'e.event_date';
      const rows = c.prepare(`SELECT d.did, d.format, d.rank, d.deck_name, d.archetype, d.player, e.name AS event, e.place, e.event_date, d.eid, e.players FROM decks d JOIN events e ON e.eid = d.eid WHERE ${where.join(' AND ')} ORDER BY ${sortCol} ${order}, d.did ${order} LIMIT ?`).all(...args, limit);
      return { ok: true, n: rows.length, decks: rows, ...(rows.length ? {} : { hint: top8Hint(c) }) };
    },
  },
  {
    name: 'top8_deck', permission: 'read',
    description: 'Deck MTGTop8 complet (did) : 13 champs avec main/side en « 4x Carte||… ».',
    parameters: { type: 'object', properties: { did: { type: 'integer' } }, required: ['did'] },
    run({ did }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      const c = getSnapshotDb();
      const r = c.prepare(`SELECT d.did, d.format, d.rank, d.deck_name, d.archetype, d.player,
         e.name, e.place, e.event_date, d.eid, e.players,
         (SELECT group_concat(qty || 'x ' || card, '||') FROM (SELECT qty, card FROM deck_cards WHERE did = d.did AND board = 'main' ORDER BY qty DESC, card)) AS main,
         (SELECT group_concat(qty || 'x ' || card, '||') FROM (SELECT qty, card FROM deck_cards WHERE did = d.did AND board = 'side' ORDER BY qty DESC, card)) AS side
         FROM decks d JOIN events e ON e.eid = d.eid WHERE d.did = ? AND d.fetched = 1`).get(did);
      if (!r) return { ok: false, error: `deck ${did} introuvable` };
      const parse = (s) => (s ? s.split('||').map((x) => { const m = x.match(/^(\d+)x (.+)$/); return m ? { qty: +m[1], card: m[2] } : { qty: 1, card: x }; }) : []);
      return { ok: true, deck: { did: r.did, format: r.format, rank: r.rank, name: r.deck_name, archetype: r.archetype, player: r.player, event: r.name, place: r.place, date: r.event_date, eid: r.eid, players: r.players, main: parse(r.main), side: parse(r.side) } };
    },
  },
  {
    name: 'top8_stats', permission: 'read',
    description: 'Statistiques des decks MTGTop8 : total, top archétypes et formats, filtre optionnel par format et plage de dates.',
    parameters: { type: 'object', properties: { fmt: { type: 'string', maxLength: 10 }, dateFrom: { type: 'string', maxLength: 10 }, dateTo: { type: 'string', maxLength: 10 } } },
    run({ fmt = '', dateFrom = '', dateTo = '' }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      const c = getSnapshotDb();
      if (fmt) { const f = validFmt(c, fmt); if (!f) return fmtError(c, fmt); fmt = f.code; }
      const w = ['d.fetched = 1'], args = [];
      if (fmt) { w.push('d.format = ?'); args.push(fmt); }
      if (dateFrom) { w.push('e.event_date >= ?'); args.push(dateFrom); }
      if (dateTo) { w.push('e.event_date <= ?'); args.push(dateTo); }
      const from = 'FROM decks d JOIN events e ON e.eid = d.eid WHERE ' + w.join(' AND ');
      const total = c.prepare('SELECT COUNT(*) n ' + from).get(...args).n;
      const archetypes = c.prepare('SELECT d.archetype a, COUNT(*) n ' + from + ' GROUP BY d.archetype ORDER BY n DESC LIMIT 20').all(...args).map((r) => ({ arch: r.a || '(sans archétype)', n: r.n }));
      const formats = c.prepare('SELECT d.format f, COUNT(*) n ' + from + ' GROUP BY d.format ORDER BY n DESC').all(...args).map((r) => ({ code: r.f, n: r.n }));
      return { ok: true, total, archetypes, formats, ...(total ? {} : { hint: top8Hint(c) }) };
    },
  },
  {
    name: 'top8_top_cards', permission: 'read',
    description: 'Cartes les plus jouées (main) dans les decks MTGTop8, filtre format/dates optionnel.',
    parameters: { type: 'object', properties: { fmt: { type: 'string', maxLength: 10 }, dateFrom: { type: 'string', maxLength: 10 }, dateTo: { type: 'string', maxLength: 10 }, limit: { type: 'integer', minimum: 1, maximum: 200 } } },
    run({ fmt = '', dateFrom = '', dateTo = '', limit = 20 }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      const c = getSnapshotDb();
      if (fmt) { const f = validFmt(c, fmt); if (!f) return fmtError(c, fmt); fmt = f.code; }
      const where = ["dc.board = 'main'", 'd.fetched = 1'], args = [];
      if (fmt) { where.push('d.format = ?'); args.push(fmt); }
      if (dateFrom) { where.push('e.event_date >= ?'); args.push(dateFrom); }
      if (dateTo) { where.push('e.event_date <= ?'); args.push(dateTo); }
      const cards = c.prepare('SELECT dc.card card, SUM(dc.qty) qty, COUNT(DISTINCT dc.did) decks FROM deck_cards dc JOIN decks d ON d.did = dc.did JOIN events e ON e.eid = d.eid WHERE ' + where.join(' AND ') + ' GROUP BY dc.card ORDER BY qty DESC LIMIT ?').all(...args, limit);
      return { ok: true, cards, ...(cards.length ? {} : { hint: top8Hint(c) }) };
    },
  },
  {
    name: 'top8_arch_cards', permission: 'read',
    description: 'Analyse d’un archétype MTGTop8 (équivalent à l’onglet Archétypes de l’app) : cartes agrégées sur les decks de l’archétype, calculées côté SQL. Par carte : decks (nb de decks la contenant), presence (% de l’échantillon), qtyMain/avgMain (total et moyenne par deck en main), decksSide/qtySide/avgSide. NE PAS recalculer de moyennes à partir de decks individuels.',
    parameters: {
      type: 'object',
      properties: {
        fmt: { type: 'string', minLength: 1, maxLength: 20, description: 'code ou nom du format (PAU/Pauper, MO/Modern, …)' },
        arch: { type: 'string', maxLength: 60, description: 'archétype (ex. Elves, Infect, RDW) ; vide = tous les decks du format' },
        dateFrom: { type: 'string', maxLength: 10, description: 'inclus, YYYY-MM-DD' },
        dateTo: { type: 'string', maxLength: 10, description: 'inclus, YYYY-MM-DD' },
        side: { type: 'boolean', description: 'inclure le sideboard dans l’agrégat (défaut true)' },
        limit: { type: 'integer', minimum: 1, maximum: 2000, description: 'nb max de cartes renvoyées (défaut 100)' },
      },
      required: ['fmt'],
    },
    run({ fmt, arch = '', dateFrom = '', dateTo = '', side = true, limit = 100 }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      const c = getSnapshotDb();
      const f = validFmt(c, fmt);
      if (!f) return fmtError(c, fmt);
      fmt = f.code;
      let archSql = '', archArgs = [];
      if (arch === '(sans archétype)') archSql = "AND (d.archetype IS NULL OR d.archetype = '')";
      else if (arch) { archSql = 'AND lower(d.archetype) = lower(?)'; archArgs = [arch]; }
      let dateSql = '', dateArgs = [];
      if (dateFrom) { dateSql += ' AND e.event_date >= ?'; dateArgs.push(dateFrom); }
      if (dateTo) { dateSql += ' AND e.event_date <= ?'; dateArgs.push(dateTo); }
      const boards = side ? "('main','side')" : "('main')";
      const total = c.prepare('SELECT COUNT(*) n FROM decks d JOIN events e ON e.eid = d.eid WHERE d.fetched = 1 AND d.format = ? ' + archSql + dateSql).get(fmt, ...archArgs, ...dateArgs).n;
      const lim = Math.min(2000, Math.max(1, parseInt(limit, 10) || 100));
      const cards = c.prepare("SELECT c.card card, COUNT(DISTINCT c.did) decks, COUNT(DISTINCT CASE WHEN c.board = 'main' THEN c.did END) decksMain, SUM(CASE WHEN c.board = 'main' THEN c.qty ELSE 0 END) qtyMain, COUNT(DISTINCT CASE WHEN c.board = 'side' THEN c.did END) decksSide, SUM(CASE WHEN c.board = 'side' THEN c.qty ELSE 0 END) qtySide FROM deck_cards c JOIN decks d ON d.did = c.did JOIN events e ON e.eid = d.eid WHERE d.fetched = 1 AND d.format = ? AND c.board IN " + boards + ' ' + archSql + dateSql + ' GROUP BY c.card ORDER BY decks DESC, qtyMain DESC LIMIT ?')
        .all(fmt, ...archArgs, ...dateArgs, lim)
        .map((r) => ({
          card: r.card, decks: r.decks, presence: total ? +((100 * r.decks) / total).toFixed(1) : 0,
          qtyMain: r.qtyMain || 0, avgMain: r.decksMain ? +(r.qtyMain / r.decksMain).toFixed(2) : 0,
          decksSide: r.decksSide || 0, qtySide: r.qtySide || 0, avgSide: r.decksSide ? +(r.qtySide / r.decksSide).toFixed(2) : 0,
        }));
      // commandant : si le nom de l'archétype est un nom de carte, il est présent dans 100 % des decks de l'archétype
      if (arch && arch !== '(sans archétype)' && total && allCardNamesLower().has(arch.trim().toLowerCase())) {
        cards.unshift({ card: arch, decks: total, presence: 100, qtyMain: total, avgMain: 1, decksSide: 0, qtySide: 0, avgSide: 0, commander: true });
      }
      let hint;
      if (!total) {
        const archs = c.prepare('SELECT d.archetype a, COUNT(*) n FROM decks d WHERE d.fetched=1 AND d.format=? GROUP BY d.archetype ORDER BY n DESC LIMIT 15').all(fmt).map((r) => r.a || '(sans archétype)');
        hint = { archetypes: archs, ...top8Hint(c) };
      }
      return { ok: true, fmt, arch: arch || null, total, cards, ...(hint ? { hint } : {}) };
    },
  },
  {
    name: 'top8_meta', permission: 'read',
    description: 'Métadonnées de la base MTGTop8 locale : formats scrapés (code + nom + compteurs events/decks), plage de dates min/max. À consulter AVANT toute question sur les decks MTGTop8 pour savoir ce qui est disponible (ex. « quels formats/années sont scrapés ? »). Codes de format : ex. MO=Modern, PAU=Pauper.',
    parameters: { type: 'object', properties: {} },
    run() {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      const c = getSnapshotDb();
      const formats = c.prepare(`SELECT f.code, f.name, f.meta_2026,
          (SELECT COUNT(*) FROM events e WHERE e.format=f.code) events,
          (SELECT COUNT(*) FROM decks d WHERE d.format=f.code AND d.fetched=1) decks
        FROM formats f ORDER BY decks DESC`).all();
      const totalDecks = c.prepare('SELECT COUNT(*) n FROM decks WHERE fetched=1').get().n;
      const dr = c.prepare('SELECT MIN(event_date) a, MAX(event_date) b FROM events WHERE fetched=1').get();
      return { ok: true, totalDecks, dateMin: dr.a || null, dateMax: dr.b || null, formats };
    },
  },
  {
    name: 'missing_in_collection', permission: 'read',
    description: 'Parmi une liste de noms de cartes, renvoie celles qui sont ABSENTES de la collection (quantité possédée = 0, toutes finitions confondues). Ex. « lesquelles de ces cartes me manquent ? »',
    parameters: { type: 'object', properties: { names: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'string', minLength: 1, maxLength: 100 } } }, required: ['names'] },
    async run({ names }) {
      const owned = ownedSets();
      const missing = [], present = [];
      for (const n of names) {
        const r = pricesAvailable() ? await resolveCardAny(n) : null;
        const bySfid = r && owned.sfids.has(r.scryfall_id);
        const byName = (owned.byNorm.get(normName(n)) || 0) > 0;
        if (bySfid || byName) present.push(n);
        else missing.push(n);
      }
      return { ok: true, missing, present, nMissing: missing.length };
    },
  },
  {
    name: 'match_list', permission: 'read',
    description: 'Liste des matchs enregistrés (date, type, format, ton deck/archétype, adversaire, toss, résultat V/D/N, score, mulligan). Filtres optionnels : format, result (V/D/N). Tri : date décroissante.',
    parameters: { type: 'object', properties: { format: { type: 'string', maxLength: 20 }, result: { type: 'string', enum: ['V', 'D', 'N'] }, limit: { type: 'integer', minimum: 1, maximum: 200 } } },
    run({ format = '', result = '', limit = 50 }) {
      let arr = [];
      try { const v = JSON.parse(loadState().mtg_matches || '[]'); arr = Array.isArray(v) ? v : (v.matches || []); } catch {}
      if (format) arr = arr.filter((m) => String(m.format || '').toLowerCase() === format.toLowerCase());
      if (result) arr = arr.filter((m) => m.result === result);
      arr = [...arr].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      return { ok: true, n: arr.length, matches: arr.slice(0, Math.min(200, limit || 50)) };
    },
  },
  {
    name: 'match_stats', permission: 'read',
    description: 'Statistiques des matchs enregistrés : total, V/D/N, winrate %, regroupés par format, par deck joué (myDeck) et par archétype adverse (oppArch). Filtre format optionnel.',
    parameters: { type: 'object', properties: { format: { type: 'string', maxLength: 20 } } },
    run({ format = '' }) {
      let arr = [];
      try { const v = JSON.parse(loadState().mtg_matches || '[]'); arr = Array.isArray(v) ? v : (v.matches || []); } catch {}
      if (format) arr = arr.filter((m) => String(m.format || '').toLowerCase() === format.toLowerCase());
      const agg = (keyFn) => {
        const m = new Map();
        for (const x of arr) {
          const k = keyFn(x) || '(inconnu)';
          const cur = m.get(k) || { n: 0, V: 0, D: 0, N: 0 };
          cur.n++; cur[x.result] = (cur[x.result] || 0) + 1;
          m.set(k, cur);
        }
        return [...m.entries()].map(([k, v]) => ({ key: k, n: v.n, V: v.V || 0, D: v.D || 0, N: v.N || 0, winrate: v.n ? +((100 * (v.V || 0)) / v.n).toFixed(1) : 0 })).sort((a, b) => b.n - a.n);
      };
      const V = arr.filter((m) => m.result === 'V').length, D = arr.filter((m) => m.result === 'D').length, N = arr.filter((m) => m.result === 'N').length;
      return {
        ok: true, total: arr.length, V, D, N,
        winrate: arr.length ? +((100 * V) / arr.length).toFixed(1) : 0,
        byFormat: agg((m) => m.format), byDeck: agg((m) => m.myDeck), byOpponentArch: agg((m) => m.oppArch),
      };
    },
  },
  {
    name: 'match_add', permission: 'write',
    description: 'Enregistre un match joué (même modèle que l\'onglet Matchs). games = manches [{won: true/false, mull: nb de mulligans 0-7}] ; result (V/D/N) et score sont calculés automatiquement d\'après les manches. date au format AAAA-MM-JJ (défaut : aujourd\'hui), type = amical|tournoi, toss = 1 si tu as gagné le toss. Ex. « j\'ai gagné 2-1 en EDH avec Yoshi Kraum contre Yuu (Lady Octopus), j\'ai gagné le toss, manches gagnées sans mulligan » → {format:"EDH", myDeck:"Yoshi Kraum", myArch:"Yoshi Kraum", oppName:"Yuu", oppArch:"Lady Octopus", toss:1, games:[{won:true,mull:0},{won:true,mull:0},{won:false,mull:0}]}.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', maxLength: 10, description: 'AAAA-MM-JJ (défaut aujourd\'hui)' },
        type: { type: 'string', enum: ['amical', 'tournoi'] },
        format: { type: 'string', maxLength: 20 },
        myDeck: { type: 'string', maxLength: 100 },
        myArch: { type: 'string', maxLength: 100 },
        oppName: { type: 'string', maxLength: 100 },
        oppArch: { type: 'string', maxLength: 100 },
        toss: { type: 'integer', enum: [0, 1] },
        games: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', properties: { won: { type: 'boolean' }, mull: { type: 'integer', minimum: 0, maximum: 7 } }, required: ['won'] } },
      },
      required: ['games'],
    },
    describe: (p) => {
      const w = (p.games || []).filter((g) => g.won).length;
      return `Enregistrer un match ${p.type || 'amical'} ${p.format || ''} ${p.myDeck || ''} vs ${p.oppName || ''} (${p.oppArch || ''}) — score ${w}-${(p.games || []).length - w}`;
    },
    run({ date = '', type = 'amical', format = '', myDeck = '', myArch = '', oppName = '', oppArch = '', toss = 1, games }) {
      if (!Array.isArray(games) || !games.length) return { ok: false, error: 'games requis (au moins une manche)' };
      const d = String(date || '').trim() || new Date().toISOString().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, error: `date invalide « ${date} » (attendu AAAA-MM-JJ)` };
      const gs = games.map((g) => ({ won: !!g.won, mull: Math.min(7, Math.max(0, parseInt(g.mull, 10) || 0)) }));
      const won = gs.filter((g) => g.won).length;
      const rec = {
        id: Date.now(), date: d, type, format: String(format).trim(), myDeck: String(myDeck).trim(),
        myArch: String(myArch).trim(), oppName: String(oppName).trim(), oppArch: String(oppArch).trim(),
        toss: toss ? 1 : 0, result: won > gs.length - won ? 'V' : won < gs.length - won ? 'D' : 'N',
        score: `${won}-${gs.length - won}`, mull: gs.map((g) => g.mull), games: gs,
      };
      saveMatches([...getMatches(), rec]);
      return { ok: true, match: rec, undo: { kind: 'match_remove', id: rec.id } };
    },
  },
  {
    name: 'top8_playable', permission: 'read',
    description: 'Decks MTGTop8 « jouables » avec TA collection : pour chaque deck récent du format, pourcentage des cartes requises (main ; + sideboard si withSide) que tu possèdes, et la liste des cartes manquantes. Filtres : fmt requis, q (texte deck/joueur/archétype), minPct (0-100), plage de dates. Trie par pct décroissant.',
    parameters: {
      type: 'object',
      properties: {
        fmt: { type: 'string', minLength: 1, maxLength: 20 },
        q: { type: 'string', maxLength: 60 },
        minPct: { type: 'number', minimum: 0, maximum: 100 },
        dateFrom: { type: 'string', maxLength: 10 }, dateTo: { type: 'string', maxLength: 10 },
        withSide: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        scan: { type: 'integer', minimum: 10, maximum: 2000, description: 'nb de decks récents scannés (défaut 300)' },
      },
      required: ['fmt'],
    },
    run({ fmt, q = '', minPct = 0, dateFrom = '', dateTo = '', withSide = false, limit = 50, scan = 300 }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      const c = getSnapshotDb();
      const f = validFmt(c, fmt);
      if (!f) return fmtError(c, fmt);
      fmt = f.code;
      const w = ['d.fetched = 1', 'd.format = ?'], args = [fmt];
      if (q) { w.push("(lower(d.deck_name) LIKE ? OR lower(d.archetype) LIKE ? OR lower(d.player) LIKE ?)"); const l = '%' + String(q).toLowerCase() + '%'; args.push(l, l, l); }
      if (dateFrom) { w.push('e.event_date >= ?'); args.push(dateFrom); }
      if (dateTo) { w.push('e.event_date <= ?'); args.push(dateTo); }
      const rows = c.prepare(`SELECT d.did, d.rank, d.deck_name, d.archetype, d.player, e.name evname, e.place, e.event_date, e.players,
          (SELECT group_concat(qty || 'x ' || card, '||') FROM (SELECT qty, card FROM deck_cards WHERE did = d.did AND board = 'main' ORDER BY qty DESC, card)) main,
          (SELECT group_concat(qty || 'x ' || card, '||') FROM (SELECT qty, card FROM deck_cards WHERE did = d.did AND board = 'side' ORDER BY qty DESC, card)) side
        FROM decks d JOIN events e ON e.eid = d.eid WHERE ${w.join(' AND ')} ORDER BY e.event_date DESC, d.rank LIMIT ?`).all(...args, Math.min(2000, Math.max(10, scan | 0)));
      const coll = collectionQtyMap();
      const parseList = (s) => s ? s.split('||').map((x) => { const m = x.match(/^(\d+)x (.+)$/); return m ? [m[2], +m[1]] : [x, 1]; }) : [];
      const pctOf = (lists) => {
        const need = new Map();
        for (const L of lists) for (const [n, qn] of L) {
          const k = normName(n);
          const cur = need.get(k) || [0, 0];
          cur[0] += qn;
          need.set(k, cur);
        }
        let tot = 0, own = 0; const missingNames = [];
        need.forEach((v, k) => { tot += v[0]; const have = Math.min(coll.get(k) || 0, v[0]); own += have; if (have < v[0]) missingNames.push(k); });
        return { pct: tot ? own / tot : 1, missing: tot - own, missingNames };
      };
      const out = [];
      for (const r of rows) {
        const main = parseList(r.main), side = parseList(r.side);
        const a = pctOf([main]);
        const b = withSide ? pctOf([main, side]) : a;
        const pct = Math.round(b.pct * 1000) / 10;
        if (pct < minPct) continue;
        out.push({ did: r.did, name: r.deck_name, arch: r.archetype || null, player: r.player, rank: r.rank, date: r.event_date, event: r.evname, players: r.players, pct, missing: b.missing, missingNames: b.missingNames.slice(0, 20) });
      }
      out.sort((a, b) => b.pct - a.pct || String(b.date).localeCompare(String(a.date)));
      return { ok: true, fmt, scanned: rows.length, n: out.length, decks: out.slice(0, Math.min(200, limit || 50)) };
    },
  },
  {
    name: 'collection_value', permission: 'read',
    description: 'Valeur totale de la collection en € (prix Cardmarket actuels, finition possédée normal/foil) et aux fenêtres passées w1/m1/m3/y1/y3/y5/y10 grâce à l’historique des prix de prices.db.',
    parameters: { type: 'object', properties: {} },
    run() {
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const windows = { w1: 7, m1: 30, m3: 91, y1: 365, y3: 1095, y5: 1825, y10: 3650 };
      const today = todayOrdinal();
      const sums = Object.fromEntries(Object.keys(windows).map((k) => [k, 0]));
      let nowVal = 0, matched = 0, total = 0;
      for (const e of collEntries()) {
        total++;
        const s = seriesOfEntry(e.set, e.cn);
        if (!s) continue;
        const last = (e.foil ? s.last_foil : s.last_norm) || 0;
        if (!last) continue;
        matched++;
        const qty = +e.qty || 1;
        const blob = e.foil ? s.foil : s.normal;
        nowVal += last * qty;
        for (const [k, d] of Object.entries(windows)) {
          let old = blobAt(blob, today - d);
          if (old == null && blob) { const pts = blobPoints(blob); if (pts.length) old = pts[0][1]; }
          if (old) sums[k] += old * qty;
        }
      }
      const r2 = (x) => Math.round(x * 100) / 100;
      return { ok: true, now: r2(nowVal), matched, total, past: Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, r2(v)])) };
    },
  },
  {
    name: 'collection_set_values', permission: 'read',
    description: 'Valeur de TA collection par édition (set), en €, triée par valeur décroissante. Utile pour « quelles éditions de ma collection valent le plus ? ».',
    parameters: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } } },
    run({ limit = 20 }) {
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const perSet = new Map();
      let noPrice = 0, noSet = 0;
      for (const e of collEntries()) {
        if (!e.set) { noSet++; continue; }
        const s = seriesOfEntry(e.set, e.cn);
        const last = s ? ((e.foil ? s.last_foil : s.last_norm) || 0) : 0;
        if (!last) { noPrice++; continue; }
        const k = String(e.set).toUpperCase();
        perSet.set(k, (perSet.get(k) || 0) + last * (+e.qty || 1));
      }
      const rows = [...perSet.entries()].map(([set, v]) => ({ set, value: Math.round(v * 100) / 100 })).sort((a, b) => b.value - a.value);
      return { ok: true, n: rows.length, noPrice, noSet, sets: rows.slice(0, Math.min(100, limit || 20)) };
    },
  },
  {
    name: 'collection_banned', permission: 'read',
    description: 'Cartes de TA collection qui sont BANNIES (ou non légales) dans un format donné (ex. fmt="modern", "pauper", "legacy"…). Réponse fiable : croisement collection × legalities de prices.db — ne jamais lister de cartes bannies sans cet outil.',
    parameters: { type: 'object', properties: { fmt: { type: 'string', minLength: 2, maxLength: 20, description: 'format Scryfall : modern, pauper, legacy, vintage, commander, pioneer, standard…' } }, required: ['fmt'] },
    run({ fmt }) {
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const key = String(fmt).toLowerCase();
      const c = getPricesDb();
      // map nom (lower) -> legalities, dédupliquée (cache mtime)
      if (!legalitiesMapCache.map || legalitiesMapCache.key !== pricesMtimeLocal()) {
        const map = new Map();
        for (const r of c.prepare('SELECT LOWER(name) ln, legalities FROM cards WHERE legalities IS NOT NULL').all()) {
          if (!map.has(r.ln)) map.set(r.ln, r.legalities);
        }
        legalitiesMapCache = { key: pricesMtimeLocal(), map };
      }
      const lmap = legalitiesMapCache.map;
      const byCard = new Map(); // norm -> {name, qty, status}
      for (const e of collEntries()) {
        const k = e.norm || normName(e.name);
        const cur = byCard.get(k) || { name: e.name, qty: 0 };
        cur.qty += +e.qty || 0;
        byCard.set(k, cur);
      }
      const banned = [], notLegal = [];
      for (const [k, v] of byCard) {
        const lgRaw = lmap.get(k) || lmap.get(normName(v.name));
        if (!lgRaw) continue;
        let lg; try { lg = JSON.parse(lgRaw); } catch { continue; }
        const st = lg[key];
        if (st === 'Banned') banned.push({ name: v.name, qty: v.qty });
        else if (st && String(st).toLowerCase() !== 'legal') notLegal.push({ name: v.name, qty: v.qty, status: st });
      }
      return { ok: true, fmt: key, nBanned: banned.length, banned, nNotLegal: notLegal.length, notLegal: notLegal.slice(0, 50) };
    },
  },


  // ===== WRITE (confirmation requise) =====
  {
    name: 'collection_add', permission: 'write',
    description: 'Ajoute des cartes à la collection de l’utilisateur (fusion par édition/finition si l’entrée existe déjà). Ex. « ajoute 4 Foudre » → cards:[{name:"Foudre", qty:4}].',
    parameters: {
      type: 'object',
      properties: { cards: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, qty: { type: 'integer', minimum: 1, maximum: 1000 }, foil: { type: 'boolean' }, signed: { type: 'boolean' }, set: { type: 'string', maxLength: 10 }, cn: { type: 'string', maxLength: 20 }, cond: { type: 'string', maxLength: 10 }, lang: { type: 'string', maxLength: 4 }, tags: { type: 'array', items: { type: 'string' }, maxItems: 20 } }, required: ['name'] } } },
      required: ['cards'],
    },
    describe: (p) => 'Ajouter à la collection : ' + p.cards.map((c) => {
      const r = pricesAvailable() ? resolveCard(c.name) : null;
      const det = r ? `${r.set} #${r.cn}` : 'édition inconnue';
      const flags = [c.lang || 'en', c.cond || 'NM', c.foil ? 'foil' : 'non foil', c.signed ? 'signée' : 'non signée'].join(', ');
      return `${c.qty || 1}× ${r ? r.name : c.name} [${det} — ${flags}]`;
    }).join(' ; '),
    async run({ cards }) {
      const entries = collEntries();
      const addedIds = [], prev = [], added = [];
      for (const c of cards) {
        const r = pricesAvailable() ? await resolveCardAny(c.name) : null;
        const e = normEntry({
          name: r ? (r.frName ? c.name : r.name) : c.name, qty: c.qty || 1, foil: !!c.foil, signed: !!c.signed,
          set: c.set || (r ? r.set : null), cn: c.cn ?? (r ? r.cn : null),
          cond: c.cond || 'NM', lang: c.lang || 'en', tags: c.tags || [],
        });
        const same = entries.find((x) => keyOf(x) === keyOf(e));
        if (same) { prev.push({ id: same.id, qty: same.qty }); same.qty += e.qty; added.push({ name: e.name, qty: e.qty, merged: true }); }
        else { entries.push(e); addedIds.push(e.id); added.push({ name: e.name, qty: e.qty, set: e.set, cn: e.cn, foil: e.foil }); }
      }
      saveEntries(entries);
      return { ok: true, added, undo: { kind: 'coll_add', prev, addedIds } };
    },
  },
  {
    name: 'collection_remove', permission: 'write',
    description: 'Retire des cartes de la collection (toutes finitions d’un nom donné). Ex. « enlève Foudre de ma collection » → names:["Foudre"].',
    parameters: { type: 'object', properties: { names: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 100 } } }, required: ['names'] },
    describe: (p) => `Retirer de la collection : ${p.names.join(', ')}`,
    run({ names }) {
      const keys = new Set(names.map((n) => normName(n)));
      const entries = collEntries();
      const removed = entries.filter((e) => keys.has(e.norm || normName(e.name)));
      if (!removed.length) return { ok: false, error: 'aucune entrée trouvée pour : ' + names.join(', ') };
      saveEntries(entries.filter((e) => !removed.includes(e)));
      return { ok: true, removed: removed.map((e) => ({ id: e.id, name: e.name, set: e.set, cn: e.cn, qty: e.qty })), undo: { kind: 'coll_reinsert', entries: removed } };
    },
  },
  {
    name: 'mydeck_create', permission: 'write',
    description: 'Crée un deck personnel. list = texte « 4x Carte A||2x Carte B » (séparateurs « || » ou sauts de ligne) ou tableau [{name, qty}]. Sideboard : préfixe « SB: » (« 2x SB: Carte C » ou « SB: 2x Carte C ») ou {name, qty, side:true}.',
    parameters: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, format: { type: 'string', maxLength: 40 }, list: { type: 'string', maxLength: 20000 } }, required: ['name', 'list'] },
    describe: (p) => `Créer le deck « ${p.name} »${p.format ? ` (${p.format})` : ''} avec ${parseDeckList(p.list).length} carte(s) distincte(s)`,
    run({ name, format = 'Aucun', list }) {
      const decks = getMyDecks();
      const dup = decks.find((x) => String(x.name || '').toLowerCase() === String(name).toLowerCase());
      if (dup) return { ok: false, error: `un deck nommé « ${name} » existe déjà (id ${dup.id}) — renomme-le (mydeck_update) ou remplace sa liste (mydeck_set_list)`, existing: { id: dup.id, name: dup.name } };
      const now = new Date().toISOString();
      const deck = { id: 'd' + Math.random().toString(36).slice(2, 10), name, format, createdAt: now, list: parseDeckList(list), comments: '', changelog: [{ date: now, text: 'Deck créé via l’agent IA' }] };
      decks.push(deck);
      saveMyDecks(decks);
      return { ok: true, deck: { id: deck.id, name: deck.name, format: deck.format, cards: deck.list.length }, undo: { kind: 'deck_remove', id: deck.id } };
    },
  },
  {
    name: 'mydeck_update', permission: 'write',
    description: 'Renomme un deck perso et/ou change son format.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string', minLength: 1, maxLength: 100 }, format: { type: 'string', maxLength: 40 } }, required: ['id'] },
    describe: (p) => 'Modifier le deck ' + p.id + ' : ' + [p.name ? 'nom=' + JSON.stringify(p.name) : '', p.format ? 'format=' + JSON.stringify(p.format) : ''].filter(Boolean).join(', '),
    run({ id, name, format }) {
      const decks = getMyDecks();
      const d = decks.find((x) => x.id === id);
      if (!d) return { ok: false, error: `deck « ${id} » introuvable` };
      if (name) {
        const dup = decks.find((x) => x.id !== id && String(x.name || '').toLowerCase() === String(name).toLowerCase());
        if (dup) return { ok: false, error: `un deck nommé « ${name} » existe déjà (id ${dup.id}) — choisis un autre nom`, existing: { id: dup.id, name: dup.name } };
      }
      const prev = { ...d };
      if (name) d.name = name;
      if (format) d.format = format;
      saveMyDecks(decks);
      return { ok: true, deck: { id: d.id, name: d.name, format: d.format }, undo: { kind: 'deck_restore', deck: prev } };
    },
  },
  {
    name: 'mydeck_delete', permission: 'write',
    description: 'Supprime définitivement un deck personnel.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    describe: (p) => `Supprimer le deck ${p.id}`,
    run({ id }) {
      const decks = getMyDecks();
      const d = decks.find((x) => x.id === id);
      if (!d) return { ok: false, error: `deck « ${id} » introuvable` };
      saveMyDecks(decks.filter((x) => x.id !== id));
      return { ok: true, removed: { id: d.id, name: d.name }, undo: { kind: 'deck_restore', deck: d } };
    },
  },
  {
    name: 'mydeck_set_list', permission: 'write',
    description: 'Remplace la liste de cartes d’un deck perso (main+side ; lignes séparées par « || » ou des sauts de ligne, marqueur « SB: » pour le sideboard, ex. « 4x A||SB: 1x B »).',
    parameters: { type: 'object', properties: { id: { type: 'string' }, list: { type: 'string', minLength: 1, maxLength: 20000 } }, required: ['id', 'list'] },
    describe: (p) => `Remplacer la liste du deck ${p.id} (${parseDeckList(p.list).length} carte(s) distincte(s))`,
    run({ id, list }) {
      const decks = getMyDecks();
      const d = decks.find((x) => x.id === id);
      if (!d) return { ok: false, error: `deck « ${id} » introuvable` };
      const prevList = d.list;
      d.list = parseDeckList(list);
      saveMyDecks(decks);
      return { ok: true, deck: { id: d.id, name: d.name, cards: d.list.length }, undo: { kind: 'deck_set_list', id, prevList } };
    },
  },
  {
    name: 'shopping_list', permission: 'read',
    description: 'Liste d’achats : pour construire un archétype (depuis les decks MTGTop8 du format), quelles cartes te manquent dans ta collection, en quelle quantité, et à quel prix (prix Cardmarket local, édition la moins chère ; foil=true pour la finition foil). Quantité visée par carte = quantité moyenne par deck (comme build_deck, plafonnée à 4). Ex. « que me manque-t-il pour jouer Elves en pauper et combien ça coûte ? » → {fmt:"PAU", arch:"Elves"}.',
    parameters: {
      type: 'object',
      properties: {
        fmt: { type: 'string', minLength: 1, maxLength: 20, description: 'code ou nom du format (PAU/Pauper, …)' },
        arch: { type: 'string', maxLength: 60, description: 'archétype cible (ex. Elves, Burn) — filtre sur les decks top8' },
        dateFrom: { type: 'string', maxLength: 10 }, dateTo: { type: 'string', maxLength: 10 },
        limit_decks: { type: 'integer', minimum: 1, maximum: 50, description: 'nb de decks top8 sources (défaut 20)' },
        includeSide: { type: 'boolean', description: 'inclure le sideboard (défaut true)' },
        foil: { type: 'boolean', description: 'prix finition foil (défaut false)' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'nb max de cartes listées (défaut 100, triées par coût décroissant)' },
      },
      required: ['fmt'],
    },
    run({ fmt, arch = '', dateFrom = '', dateTo = '', limit_decks = 20, includeSide = true, foil = false, limit = 100 }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      const c = getSnapshotDb();
      const f = validFmt(c, fmt);
      if (!f) return fmtError(c, fmt);
      fmt = f.code;
      const dw = ['d.fetched = 1', 'd.format = ?'], dargs = [fmt];
      if (arch) { dw.push("(d.archetype LIKE ? ESCAPE '\\' OR d.deck_name LIKE ? ESCAPE '\\')"); const like = '%' + escLike(arch) + '%'; dargs.push(like, like); }
      if (dateFrom) { dw.push('e.event_date >= ?'); dargs.push(dateFrom); }
      if (dateTo) { dw.push('e.event_date <= ?'); dargs.push(dateTo); }
      const decks = c.prepare(`SELECT d.did FROM decks d JOIN events e ON e.eid = d.eid WHERE ${dw.join(' AND ')} ORDER BY e.event_date DESC, d.rank LIMIT ?`).all(...dargs, limit_decks);
      if (!decks.length) {
        const archs = c.prepare('SELECT d.archetype a, COUNT(*) n FROM decks d WHERE d.fetched=1 AND d.format=? GROUP BY d.archetype ORDER BY n DESC LIMIT 15').all(fmt).map((r) => r.a || '(sans archétype)');
        return { ok: false, error: `aucun deck ${f.name}${arch ? ` « ${arch} »` : ''} dans la base`, hint: { archetypes: archs, ...top8Hint(c) } };
      }
      const dids = decks.map((d) => d.did);
      const boards = includeSide ? ['main', 'side'] : ['main'];
      const agg = c.prepare(`SELECT card, SUM(qty) qty, COUNT(DISTINCT did) n FROM deck_cards WHERE did IN (${dids.map(() => '?').join(',')}) AND board IN (${boards.map(() => '?').join(',')}) GROUP BY card`).all(...dids, ...boards);
      const meta = cardMetaMap(agg.map((a) => a.card));
      const prices = priceByNameMap(agg.map((a) => a.card), foil);
      const owned = ownedSets();
      const items = [], skipped = { illegal: [], unknown: [] };
      for (const a of agg) {
        const m = meta.get(String(a.card).toLowerCase());
        if (!m) { skipped.unknown.push(a.card); continue; }
        if (!isLegalIn(m, fmt)) { skipped.illegal.push(a.card); continue; }
        const q = Math.min(4, Math.max(1, Math.round(a.qty / Math.max(1, a.n))));
        const have = ownedQtyOf(a.card, m, owned);
        const missing = Math.max(0, q - have);
        if (!missing) continue;
        const unit = prices.get(String(a.card).toLowerCase()) ?? null;
        items.push({ name: a.card, qtyNeeded: q, qtyOwned: have, qtyMissing: missing, unitPrice: unit, totalPrice: unit != null ? +(unit * missing).toFixed(2) : null, board: includeSide ? 'main+side' : 'main' });
      }
      items.sort((x, y) => (y.totalPrice ?? -1) - (x.totalPrice ?? -1) || y.qtyMissing - x.qtyMissing);
      const total = +items.reduce((s, x) => s + (x.totalPrice || 0), 0).toFixed(2);
      return {
        ok: true, fmt: f.code, fmtName: f.name, arch: arch || null, sources: decks.length, foil,
        nMissing: items.length, totalEUR: total,
        items: items.slice(0, Math.min(200, limit || 100)),
        skipped,
      };
    },
  },
  {
    name: 'new_edition_picks', permission: 'read',
    description: 'Conseiller d’achats de DERNIÈRES ÉDITIONS : cartes des sets récents (released_at >= since, défaut 90 jours) qui sont JOUÉES en tournoi (présentes dans >= minPresence % des decks d’un ARCHÉTYPE d’un format sur la fenêtre top8, défaut 25 % ; le commandant d’un archétype — nom d’archétype égal à un nom de carte — compte comme présent dans 100 % des decks de cet archétype). Pour chaque carte : réédition ou non, édition récente (code/date/prix), ancienne édition la moins chère + écart %, possédée/partielle/manquante vs ta collection, et un verdict d’achat (champ buy : yes/no/new_card/owned ; listes récapitulatives `deals` = buy yes et `avoid` = buy no manquantes, toujours complètes même si `items` est tronqué (`newCards` = buy new_card, NON-rééditions, plafonnée à 100 entrées avec nNew = total) ; paramètre `type` pour filtrer par type de carte, ex. type:"land"). Ex. « quelles cartes des éditions de ces 3 derniers mois sont jouées en pauper et est-ce que je devrais les acheter ? » → {fmt:"PAU", since:"2026-09-17", days:90}.',
    parameters: {
      type: 'object',
      properties: {
        since: { type: 'string', maxLength: 10, description: 'AAAA-MM-JJ : une édition est « récente » si sortie à partir de cette date (défaut = aujourd’hui - 90j)' },
        days: { type: 'integer', minimum: 7, maximum: 365, description: 'fenêtre des decks top8 en jours (défaut 90) ; dateFrom/dateTo priment si fournis' },
        dateFrom: { type: 'string', maxLength: 10 }, dateTo: { type: 'string', maxLength: 10 },
        fmt: { type: 'string', maxLength: 20, description: 'format facultatif (PAU/Pauper…) ; vide = tous formats' },
        minPresence: { type: 'number', minimum: 1, maximum: 100, description: '% de présence mini dans un archétype d’un format (défaut 25)' },
        type: { type: 'string', maxLength: 20, description: 'filtre par type de carte : land, creature, artifact, enchantment, instant, sorcery, planeswalker, battle (« land » matche « Land — Island Swamp ») ; accepte aussi new_card/non_reprint (non-réédition) ou reprint (réédition)' },
        foil: { type: 'boolean', description: 'prix finition foil (défaut false)' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'nb max de cartes (défaut 50, triées par présence décroissante)' },
      },
    },
    run({ since = '', days = 90, dateFrom = '', dateTo = '', fmt = '', minPresence = 25, type = '', foil = false, limit = 50 }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const today = dayStr(todayOrdinal());
      const sinceD = String(since || '').trim() || dayStr(todayOrdinal() - 90);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(sinceD) || Number.isNaN(Date.parse(sinceD))) return { ok: false, error: `since invalide « ${since} » (AAAA-MM-JJ valide requis)` };
      const from = String(dateFrom || '').trim() || dayStr(todayOrdinal() - Math.min(365, Math.max(7, days | 0)));
      const to = String(dateTo || '').trim() || today;

      // 1. éditions récentes (sorties entre since et aujourd’hui)
      const pc = getPricesDb();
      const recentSets = pc.prepare('SELECT UPPER("set") code, MAX(released_at) d FROM cards WHERE released_at IS NOT NULL AND released_at >= ? AND released_at <= ? GROUP BY UPPER("set") ORDER BY d DESC').all(sinceD, today);
      if (!recentSets.length) return { ok: true, since: sinceD, window: { from, to }, recentSets: [], nItems: 0, items: [], note: `aucune édition sortie depuis ${sinceD}` };

      // 2. impression la plus récente par carte parmi ces éditions + prix
      const newPrint = new Map(); // normName -> {set, date, price}
      const rows = pc.prepare(`SELECT c.name, UPPER(c."set") s, c.released_at d, s.last_norm, s.last_foil FROM cards c JOIN series s ON s.uuid=c.uuid
        WHERE c.released_at IS NOT NULL AND c.released_at >= ? AND c.released_at <= ?`).all(sinceD, today);
      for (const r of rows) {
        const k = String(r.name).toLowerCase();
        const price = foil ? (r.last_foil ?? r.last_norm) : r.last_norm;
        const cur = newPrint.get(k);
        if (!cur || r.d > cur.date || (r.d === cur.date && price != null && (cur.price == null || price < cur.price))) {
          newPrint.set(k, { set: r.s, date: r.d, price: price ?? null });
        }
      }
      if (!newPrint.size) return { ok: true, since: sinceD, window: { from, to }, recentSets: recentSets.map((s) => ({ code: s.code, date: s.d })), nItems: 0, items: [], note: 'aucune carte imprimée dans ces éditions' };

      // 3. cartes jouées : présence par groupe format×archétype sur la fenêtre top8
      const c = getSnapshotDb();
      let fCode = null;
      if (fmt) { const f = validFmt(c, fmt); if (!f) return fmtError(c, fmt); fCode = f.code; }
      const dw = ['d.fetched = 1', 'e.event_date >= ?', 'e.event_date <= ?'], dargs = [from, to];
      if (fCode) { dw.push('d.format = ?'); dargs.push(fCode); }
      const decks = c.prepare(`SELECT d.did, d.format, COALESCE(d.archetype,'(sans archétype)') arch FROM decks d JOIN events e ON e.eid=d.eid WHERE ${dw.join(' AND ')}`).all(...dargs);
      const groups = new Map(); // fmt|arch -> {n, cards: Map(card -> {decks:Set, qtySum})}
      const allCardNames = allCardNamesLower(); // pour reconnaître un commandant (nom d'archétype = nom de carte)
      for (const d of decks) {
        const k = d.format + '|' + d.arch;
        if (!groups.has(k)) groups.set(k, { fmt: d.format, arch: d.arch, n: 0, cards: new Map() });
        const g = groups.get(k); g.n++;
        for (const row of c.prepare('SELECT card, qty FROM deck_cards WHERE did=? AND board=\'main\'').all(d.did)) {
          const cc = g.cards.get(row.card) || { decks: new Set(), qtySum: 0 };
          cc.decks.add(d.did); cc.qtySum += row.qty;
          g.cards.set(row.card, cc);
        }
        // commandant : le nom de l'archétype, s'il correspond à une carte, est jouée dans 100 % des decks du groupe
        const archCard = String(d.arch || '').trim().toLowerCase();
        if (archCard && archCard !== '(sans archétype)' && allCardNames.has(archCard)) {
          const cc = g.cards.get(archCard) || { decks: new Set(), qtySum: 0 };
          cc.decks.add(d.did); cc.qtySum += 1;
          g.cards.set(archCard, cc);
        }
      }
      // cartes retenues : présence >= minPresence dans au moins un groupe
      const played = new Map(); // normCard -> {bestPresence, bestGroup, decks:Set, formats:Set, archs:[]}
      for (const g of groups.values()) {
        for (const [card, cc] of g.cards) {
          const pct = (100 * cc.decks.size) / g.n;
          if (pct < minPresence) continue;
          const k = String(card).toLowerCase();
          const p = played.get(k) || { decks: new Set(), formats: new Set(), archs: [], bestPct: 0, bestAvg: 0 };
          for (const did of cc.decks) p.decks.add(did);
          p.formats.add(g.fmt);
          p.archs.push({ format: g.fmt, arch: g.arch, presencePct: +pct.toFixed(1), decks: cc.decks.size, of: g.n, avgQty: +(cc.qtySum / cc.decks.size).toFixed(2) });
          if (pct > p.bestPct) { p.bestPct = pct; p.bestAvg = cc.qtySum / cc.decks.size; }
          played.set(k, p);
        }
      }

      // 4. intersection jouées ∩ éditions récentes + réimpression/prix + collection + verdict
      const names = [...played.keys()].filter((k) => newPrint.has(k));
      const meta = cardMetaMap(names);
      const owned = ownedSets();
      // anciennes impressions (avant la date de la nouvelle édition) : min prix + set
      const items = [];
      for (const k of names) {
        const np = newPrint.get(k);
        const display = (meta.get(k) && meta.get(k).name) || k;
        const olderRows = pc.prepare('SELECT UPPER(c."set") s, c.released_at d, s2.last_norm, s2.last_foil FROM cards c JOIN series s2 ON s2.uuid=c.uuid WHERE c.name COLLATE NOCASE = ? AND c.released_at < ?').all(display, np.date);
        const reprint = olderRows.length > 0;
        // type accepte aussi les pseudo-types de statut : new_card/non_reprint/nouvelle = non-réédition, reprint/réédition = réédition
        const special = { new_card: 'new', non_reprint: 'new', 'non-reprint': 'new', new: 'new', nouvelle: 'new', reprint: 'reprint', réédition: 'reprint', reedition: 'reprint', réimpression: 'reprint' }[String(type).toLowerCase()];
        if (special === 'new' && reprint) continue;
        if (special === 'reprint' && !reprint) continue;
        if (!special && type) {
          const tl = String((meta.get(k) && meta.get(k).type_line) || '').toLowerCase();
          if (!tl.includes(String(type).toLowerCase())) continue; // filtre type (land, creature, …)
        }
        let older = null;
        for (const r of olderRows) {
          const p = foil ? (r.last_foil ?? r.last_norm) : r.last_norm;
          if (p != null && (!older || p < older.price)) older = { set: r.s, price: p };
        }
        const have = ownedQtyOf(display, meta.get(k), owned);
        const needed = Math.min(4, Math.max(1, Math.round(played.get(k).bestAvg)));
        const status = have <= 0 ? 'manquante' : have < needed ? 'partielle' : 'possédée';
        let verdict, buy;
        if (status === 'possédée') { verdict = 'possédée — rien à acheter'; buy = 'owned'; }
        else if (!reprint) { verdict = 'nouvelle carte (pas une réédition) — achat à considérer si jouée et manquante'; buy = 'new_card'; }
        else if (np.price != null && older && np.price < older.price) { verdict = `achat intéressant : réédition ${np.set} à ${np.price} € < ancienne moins chère ${older.set} à ${older.price} €`; buy = 'yes'; }
        else if (np.price != null && older) { verdict = `réédition plus chère de ${+(((np.price - older.price) / older.price) * 100).toFixed(0)} % — préférer ${older.set} à ${older.price} €`; buy = 'no'; }
        else { verdict = 'prix indisponible pour la comparaison'; buy = 'unknown'; }
        const p = played.get(k);
        items.push({
          name: display, reprint,
          type: (meta.get(k) && meta.get(k).type_line) || null,
          newSet: { code: np.set, date: np.date }, newPrice: np.price,
          olderCheapest: older, deltaPct: np.price != null && older ? +(((np.price - older.price) / older.price) * 100).toFixed(1) : null,
          ownedQty: have, needed, status, buy, verdict,
          play: { decks: p.decks.size, formats: [...p.formats], archs: p.archs.sort((a, b) => b.presencePct - a.presencePct).slice(0, 5), presencePct: +p.bestPct.toFixed(1) },
        });
      }
      items.sort((a, b) => b.play.presencePct - a.play.presencePct || b.play.decks - a.play.decks || a.name.localeCompare(b.name));
      // deals/avoid AVANT le slice : le message tool est tronqué à 20000 caractères côté boucle,
      // ces deux listes (courtes) doivent rester visibles même quand items est coupé
      const deals = items.filter((i) => i.buy === 'yes');
      const avoid = items.filter((i) => i.buy === 'no' && i.status !== 'possédée');
      const newCards = items.filter((i) => i.buy === 'new_card');
      return {
        ok: true, since: sinceD, window: { from, to }, foil,
        // deals/avoid en PREMIER et recentSets tronqué : le message tool est limité à 20000 caractères
        // côté boucle — à grande échelle (5 ans = 247 éditions) recentSets seul remplissait le budget
        deals: deals.map((d) => ({ name: d.name, status: d.status, newSet: d.newSet, newPrice: d.newPrice, olderCheapest: d.olderCheapest, verdict: d.verdict, presencePct: d.play.presencePct })),
        avoid: avoid.map((d) => ({ name: d.name, status: d.status, newSet: d.newSet, newPrice: d.newPrice, olderCheapest: d.olderCheapest, verdict: d.verdict, presencePct: d.play.presencePct })),
        // idem : liste complète (avant tronquage) des NON-rééditions — ne pas filtrer reprint soi-même sur items (tronqué)
        nNew: newCards.length,
        newCards: newCards.slice(0, 100).map((d) => ({ name: d.name, type: d.type, status: d.status, set: d.newSet.code, price: d.newPrice, pct: d.play.presencePct, truncated: newCards.length > 100 || undefined })),
        nRecentSets: recentSets.length,
        recentSets: recentSets.slice(0, 20).map((s) => ({ code: s.code, date: s.d })),
        minPresence, type: type || null, nItems: items.length,
        items: items.slice(0, Math.min(200, limit || 50)),
        ...(items.length === 0 ? { note: `0 carte avec ces filtres — essaie sans type, minPresence:10, days:365, et vérifie le format (EDH pour Duel Commander)` } : {}),
      };
    },
  },
  {
    name: 'top8_new_commanders', permission: 'read',
    description: 'Nouveaux COMMANDANTS joués en tournoi : cartes LÉGENDAIRES (type « Legendary Creature » ou « Legendary Planeswalker » — vérifié dans prices.db, jamais deviné) des éditions récentes (released_at >= since) qui apparaissent comme commandant (nom d’archétype = nom de la carte) dans les decks MTGTop8 du format sur la fenêtre. Pour chaque commandant : édition récente (code/date/prix), réédition ou non, possédé/manquant vs ta collection, nb de decks où il est commandant. Ex. « quels sont les nouveaux commandants apparus en 2026 en duel commander ? » → {fmt:"EDH", since:"2026-01-01", days:365}. NE JAMAIS déduire qu’une carte est commandant depuis new_edition_picks ou une autre liste.',
    parameters: {
      type: 'object',
      properties: {
        fmt: { type: 'string', maxLength: 20, description: 'format (défaut EDH = Duel Commander)' },
        since: { type: 'string', maxLength: 10, description: 'AAAA-MM-JJ : édition « récente » si sortie à partir de cette date (défaut = aujourd’hui - 90j)' },
        days: { type: 'integer', minimum: 7, maximum: 365, description: 'fenêtre des decks top8 en jours (défaut 90) ; dateFrom/dateTo priment si fournis' },
        dateFrom: { type: 'string', maxLength: 10 }, dateTo: { type: 'string', maxLength: 10 },
        minDecks: { type: 'integer', minimum: 1, maximum: 1000, description: 'nb min de decks où la carte est commandant (défaut 1)' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'nb max de commandants (défaut 100, triés par decks desc)' },
      },
    },
    run({ fmt = 'EDH', since = '', days = 90, dateFrom = '', dateTo = '', minDecks = 1, limit = 100 }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const c = getSnapshotDb();
      const f = validFmt(c, fmt || 'EDH');
      if (!f) return fmtError(c, fmt);
      const today = dayStr(todayOrdinal());
      const sinceD = String(since || '').trim() || dayStr(todayOrdinal() - 90);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(sinceD) || Number.isNaN(Date.parse(sinceD))) return { ok: false, error: `since invalide « ${since} » (AAAA-MM-JJ valide requis)` };
      const from = String(dateFrom || '').trim() || dayStr(todayOrdinal() - Math.min(365, Math.max(7, days | 0)));
      const to = String(dateTo || '').trim() || today;
      const pc = getPricesDb();
      // impressions récentes (même règle que new_edition_picks) : nom -> {set, date, price}
      const newPrint = new Map();
      for (const r of pc.prepare('SELECT c.name, UPPER(c."set") s, c.released_at d, s.last_norm FROM cards c JOIN series s ON s.uuid=c.uuid WHERE c.released_at IS NOT NULL AND c.released_at >= ? AND c.released_at <= ?').all(sinceD, today)) {
        const k = String(r.name).toLowerCase();
        const cur = newPrint.get(k);
        if (!cur || r.d > cur.date || (r.d === cur.date && r.last_norm != null && (cur.price == null || r.last_norm < cur.price))) newPrint.set(k, { set: r.s, date: r.d, price: r.last_norm ?? null });
      }
      // archétypes du format sur la fenêtre : un archétype = un commandant joué
      const archCounts = c.prepare(`SELECT COALESCE(d.archetype,'') a, COUNT(*) n FROM decks d JOIN events e ON e.eid=d.eid WHERE d.fetched=1 AND d.format=? AND e.event_date >= ? AND e.event_date <= ? AND d.archetype IS NOT NULL AND d.archetype <> '' GROUP BY d.archetype`).all(f.code, from, to);
      const candidates = archCounts.filter((r) => r.n >= (minDecks | 0) && newPrint.has(String(r.a).toLowerCase())).map((r) => String(r.a).toLowerCase());
      const meta = cardMetaMap([...new Set(candidates)]);
      const owned = ownedSets();
      const out = [];
      for (const k of candidates) {
        const m = meta.get(k);
        const tl = String((m && m.type_line) || '').toLowerCase();
        if (!tl.includes('legendary') || (!tl.includes('creature') && !tl.includes('planeswalker'))) continue; // vrai commandant = légendaire creature/planeswalker
        const np = newPrint.get(k);
        const display = (m && m.name) || k;
        const olderRows = pc.prepare('SELECT UPPER(c."set") s, c.released_at d, s2.last_norm FROM cards c JOIN series s2 ON s2.uuid=c.uuid WHERE c.name COLLATE NOCASE = ? AND c.released_at < ?').all(display, np.date);
        const reprint = olderRows.length > 0;
        let older = null;
        for (const r of olderRows) if (r.last_norm != null && (!older || r.last_norm < older.price)) older = { set: r.s, price: r.last_norm };
        const have = ownedQtyOf(display, m, owned);
        const n = archCounts.find((r) => String(r.a).toLowerCase() === k).n;
        out.push({
          name: display, type: (m && m.type_line) || null, reprint,
          newSet: { code: np.set, date: np.date }, newPrice: np.price,
          olderCheapest: older, ownedQty: have, status: have <= 0 ? 'manquante' : 'possédée',
          commanderDecks: n,
        });
      }
      out.sort((a, b) => b.commanderDecks - a.commanderDecks || a.name.localeCompare(b.name));
      return { ok: true, fmt: f.code, since: sinceD, window: { from, to }, minDecks: minDecks | 0, nCommanders: out.length, commanders: out.slice(0, Math.min(200, limit || 100)) };
    },
  },
  {
    name: 'top8_top_commanders', permission: 'read',
    description: 'TOP des commandants les plus joués en tournoi sur une période : archétypes (= commandants en EDH/Duel) classés par nb de decks MTGTop8 du format sur la fenêtre. Pour chaque commandant : nom, type (vérifié légendaire Creature/Planeswalker), nb de decks, % du format, possédé/manquant. Ex. « les 20 commandants les plus joués en 2024 en duel commander » → {fmt:"EDH", dateFrom:"2024-01-01", dateTo:"2024-12-31", limit:20}. Ne PAS confondre avec top8_new_commanders (qui ne liste que les commandants des éditions RÉCENTES).',
    parameters: {
      type: 'object',
      properties: {
        fmt: { type: 'string', maxLength: 20, description: 'format (défaut EDH = Duel Commander)' },
        dateFrom: { type: 'string', maxLength: 10, description: 'inclus, YYYY-MM-DD (ex. 2024-01-01 pour « en 2024 »)' },
        dateTo: { type: 'string', maxLength: 10, description: 'inclus, YYYY-MM-DD (ex. 2024-12-31)' },
        days: { type: 'integer', minimum: 7, maximum: 3650, description: 'fenêtre en jours si dateFrom/dateTo absents (défaut 365)' },
        minDecks: { type: 'integer', minimum: 1, maximum: 100000, description: 'nb min de decks du commandant (défaut 1)' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'nb max de commandants (défaut 20)' },
      },
    },
    run({ fmt = 'EDH', dateFrom = '', dateTo = '', days = 365, minDecks = 1, limit = 20 }) {
      if (!snapshotAvailable()) return { ok: false, error: MISSING_TOP8 };
      if (!pricesAvailable()) return { ok: false, error: MISSING_PRICES };
      const c = getSnapshotDb();
      const f = validFmt(c, fmt || 'EDH');
      if (!f) return fmtError(c, fmt);
      const today = dayStr(todayOrdinal());
      const from = String(dateFrom || '').trim() || dayStr(todayOrdinal() - Math.min(3650, Math.max(7, days | 0)));
      const to = String(dateTo || '').trim() || today;
      const total = c.prepare('SELECT COUNT(*) n FROM decks d JOIN events e ON e.eid=d.eid WHERE d.fetched=1 AND d.format=? AND e.event_date >= ? AND e.event_date <= ?').get(f.code, from, to).n;
      const rows = c.prepare(`SELECT COALESCE(d.archetype,'') a, COUNT(*) n FROM decks d JOIN events e ON e.eid=d.eid WHERE d.fetched=1 AND d.format=? AND e.event_date >= ? AND e.event_date <= ? AND d.archetype IS NOT NULL AND d.archetype <> '' GROUP BY d.archetype HAVING n >= ? ORDER BY n DESC LIMIT ?`).all(f.code, from, to, minDecks | 0, Math.min(200, limit || 20));
      const meta = cardMetaMap(rows.map((r) => r.a));
      const owned = ownedSets();
      const out = [];
      for (const r of rows) {
        const k = String(r.a).toLowerCase();
        const m = meta.get(k);
        const tl = String((m && m.type_line) || '').toLowerCase();
        if (!tl.includes('legendary') || (!tl.includes('creature') && !tl.includes('planeswalker'))) continue; // un commandant est une carte légendaire
        const have = ownedQtyOf(r.a, m, owned);
        out.push({ name: (m && m.name) || r.a, type: (m && m.type_line) || null, decks: r.n, pctOfFormat: total ? +((100 * r.n) / total).toFixed(1) : 0, ownedQty: have, status: have <= 0 ? 'manquante' : 'possédée' });
      }
      return { ok: true, fmt: f.code, window: { from, to }, totalDecks: total, nCommanders: out.length, commanders: out };
    },
  },
  {
    name: 'build_deck', permission: 'write',
    description: 'Construit un deck LÉGAL pour un format à partir des decks MTGTop8 scrapés (agrégation des cartes des decks récents du format, filtre par archétype optionnel) : filtre légalité du format (prices.db), cartes possédées si owned_only, minimum 60 cartes en main avec terrains de base adaptés aux couleurs du deck, sideboard jusqu’à 15 cartes. Le deck perso est créé après confirmation. Ex. « construis-moi un deck RDW en pauper avec mes cartes » → {fmt:"PAU"|"Pauper", arch:"RDW", owned_only:true}. NE JAMAIS assembler une liste de deck à la main : toujours utiliser cet outil.',
    parameters: {
      type: 'object',
      properties: {
        fmt: { type: 'string', minLength: 1, maxLength: 20, description: 'code ou nom du format (PAU/Pauper, MO/Modern, …)' },
        name: { type: 'string', maxLength: 100, description: 'nom du deck créé (optionnel) — ex. « [Pauper] - Mono U aggro IA ». Défaut : « <archétype> (<format>) »' },
        arch: { type: 'string', maxLength: 60, description: 'archétype cible (ex. RDW, Burn, Tron) — filtre sur les decks top8' },
        owned_only: { type: 'boolean', description: 'true UNIQUEMENT si l’utilisateur demande explicitement d’utiliser ses cartes (« avec mes cartes », « ce que je possède ») : filtre les cartes non possédées (skipped.notOwned) ET plafonne chaque quantité à ce que la collection contient réellement (champ limited). Défaut false : decklist complète de l’archétype, les cartes non possédées sont listées dans missing.' },
        limit_decks: { type: 'integer', minimum: 1, maximum: 50, description: 'nb de decks top8 sources (défaut 20)' },
        dateFrom: { type: 'string', maxLength: 10, description: 'inclus, format YYYY-MM-DD (ex. il y a 4 semaines)' },
        dateTo: { type: 'string', maxLength: 10, description: 'inclus, format YYYY-MM-DD (ex. aujourd’hui)' },
      },
      required: ['fmt'],
    },
    describe: (p) => `Créer le deck « ${p.name || '(sans nom)'} »${p.fmt ? ` (${p.fmt})` : ''} depuis les decks MTGTop8${p.arch ? ` « ${p.arch} »` : ''} (60+ main, sideboard, cartes ${p.owned_only === false ? 'toutes' : 'possédées'}, légales)`,
    preview: (p) => {
      const r = computeDeck(p);
      if (!r.ok) return { summary: r.error };
      const top = r.main.slice(0, 8).map((x) => `${x.qty}x ${x.name}`).join(', ');
      return { summary: `Créer « ${r.name} » : ${r.mainCount} main + ${r.sideCount} side, depuis ${r.sources} decks top8 ${r.fmtName}. Aperçu main : ${top}… Cartes sautées : ${r.skipped.illegal.length} non légales, ${r.skipped.notOwned.length} non possédées, ${r.skipped.unknown.length} inconnues.`, detail: r };
    },
    run(p) {
      const r = computeDeck(p);
      if (!r.ok) return r;
      const decks = getMyDecks();
      const dup = decks.find((x) => String(x.name || '').toLowerCase() === String(r.name).toLowerCase());
      if (dup) return { ok: false, error: `un deck nommé « ${r.name} » existe déjà (id ${dup.id}) — renomme-le (mydeck_update) ou remplace sa liste (mydeck_set_list)`, existing: { id: dup.id, name: dup.name } };
      const now = new Date().toISOString();
      const deck = {
        id: 'd' + Math.random().toString(36).slice(2, 10),
        name: r.name, format: r.fmtName, createdAt: now,
        list: [...r.main.map((x) => ({ name: x.name, qty: x.qty })), ...r.side.map((x) => ({ name: x.name, qty: x.qty, side: true }))],
        comments: `Généré par l’agent IA depuis ${r.sources} decks MTGTop8 ${r.fmt}${r.arch ? ` (archétype ${r.arch})` : ''} — ${r.mainCount} main + ${r.sideCount} side. Cartes sautées : ${r.skipped.illegal.length} non légales, ${r.skipped.notOwned.length} non possédées.`,
        changelog: [{ date: now, text: `Deck généré via l’agent IA (${r.fmtName}, ${r.mainCount}+${r.sideCount})` }],
      };
      decks.push(deck);
      saveMyDecks(decks);
      return { ok: true, deck: { id: deck.id, name: deck.name, format: deck.format, main: r.main, side: r.side, mainCount: r.mainCount, sideCount: r.sideCount, skipped: r.skipped, missing: r.missing, warnings: r.warnings }, undo: { kind: 'deck_remove', id: deck.id } };
    },
  },
  {
    name: 'undo_last', permission: 'write',
    description: 'Annule la dernière action d’écriture journalisée (audit_log). Toujours soumis à confirmation.',
    parameters: { type: 'object', properties: {} },
    describe: () => { const a = lastAudit(); return a ? `Annuler la dernière action : ${a.tool}` : 'Rien à annuler'; },
    run() {
      const a = lastAudit();
      if (!a) return { ok: false, error: 'aucune action à annuler' };
      const undo = a.undo ? JSON.parse(a.undo) : null;
      const detail = undo ? applyUndo(undo) : '(aucun état restaurable)';
      markUndone(a.id);
      return { ok: true, undone: { tool: a.tool, detail } };
    },
  },
];

let moversCache = { key: '', data: null };

export function findTool(name) { return TOOLS.find((t) => t.name === name) || null; }

/** Schémas envoyés à l’API Mistral (format OpenAI-compatible tool calling). */
export function toolSchemasForApi() {
  return TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

/**
 * Exécute un outil après validation (jamais appelé directement avec des params bruts du LLM
 * sans validateParams). Retourne le résultat brut du handler (write : contient `undo`).
 */
export async function executeTool(tool, params) {
  try {
    return await tool.run(params);
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}
