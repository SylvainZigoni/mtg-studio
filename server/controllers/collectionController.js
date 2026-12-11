/* Contrôleur /api/collection/* — la collection est servie PAR API (paginée, filtrée,
   triée côté serveur, métadonnées + prix joints depuis prices.db) : le client ne charge
   plus les ~12 Mo de mtg_collection au boot ni ne les renvoie en bloc à chaque sauvegarde.
   - GET  /api/collection            ?page&limit&sort&dir&q&tags&set&foil&signed&reserved&colors&types&cmc&artist&pmin&pmax&noset
                                     -> {ok,total,page,limit,pages,stats,rows:[entrée + sfid/rarity/type_line/mv/colors/released_at/artist/reserved/price]}
   - GET  /api/collection/stats      -> mêmes agrégats sans lignes (qty, distinct, value, tagCounts, perSet, topCards, years, noSet)
   - GET  /api/collection/qty        ?names=A|B (max 500 -> {norm:qty})  ou  ?pairs=name|set|cn|name|set|cn (max 500 -> [qty] aligné)
                                     la paire inclut le n° collecteur : deux impressions d'une même édition
                                     (ex. SOS 80 et SOS 324 « Emeritus of Woe // Demonic Tutor ») ont des qty distinctes
   - GET  /api/collection/entries    ?name=X[&set=Y][&cn=Z]  ou  ?noset=1 -> entrées brutes correspondantes
   - GET  /api/collection/ownedterms ?limit=200      -> {total, terms:[!"nom" set:CODE cn:"N°"…]} pour « dans ma collection » (recherche avancée)
   - GET  /api/collection/export     -> {v:2, entries, tags, matches, exported}
   - POST /api/collection/entry      {name,set,cn,foil,signed,cond,lang,qty,tags}  (fusion même clé, comme addEntry client)
   - POST /api/collection/patch      {id, patch:{qty,cond,lang,foil,signed,set,cn,tags}}  (fusion si collision)
   - POST /api/collection/remove     {ids:[…]}
   - POST /api/collection/bulk       {ids:[…], patch?, remove?}
   - POST /api/collection/import     {entries:[…]} (remplace) ou {collection: v1}
   Les écritures passent par saveState (snapshot + mtime WAL -> invalidation des caches
   playable/market qui lisent la collection). Les métadonnées viennent de prices.db
   (index cards_setcn, repli UPPER("set") pour les anciens sets en minuscules). */
import fs from 'node:fs';
import { getDb, dataMtimeMs, normName } from '../utils/db.js';
import { saveState, loadState } from './stateController.js';
import { getPricesDb, pricesAvailable } from '../utils/pricesDb.js';
import { sendJson } from '../utils/http.js';
import { PRICES_DB } from '../utils/paths.js';

/* ---------- cache des entrées parsées (invalidation par mtime WAL de mtg_data.db) ---------- */
let collCache = { mtime: -1, entries: [] };
export function collEntries() {
  const m = dataMtimeMs();
  if (collCache.mtime === m) return collCache.entries;
  let arr = [];
  try {
    const row = getDb().prepare("SELECT v FROM state WHERE k='mtg_collection'").get();
    const p = row ? JSON.parse(row.v) : null;
    arr = Array.isArray(p) ? p : (p && Array.isArray(p.entries) ? p.entries : []);
  } catch {}
  collCache = { mtime: m, entries: arr };
  return arr;
}
export function saveEntries(entries) {
  saveState({ mtg_collection: { v: 2, entries } });
  collCache = { mtime: -1, entries: [] };   // reparse au prochain appel
}

/* ---------- métadonnées prices.db (cache global par mtime prices.db) ---------- */
/* mtime throttlé (≤ 1 recalcul / 500 ms) : appelé dans des boucles de tri (46 k entrées
   × ~15 comparaisons) — 3 statSync à chaque appel rendait /api/collection inutilisable */
let lastPm = { t: 0, v: 0 };
function pricesMtime() {
  const now = Date.now();
  if (now - lastPm.t > 500) {
    let m = 0;
    for (const s of ['', '-wal', '-shm']) { try { m = Math.max(m, fs.statSync(PRICES_DB + s).mtimeMs); } catch {} }
    lastPm = { t: now, v: m };
  }
  return lastPm.v;
}
/* métadonnées par impression, chargées EN UNE FOIS (scan cards LEFT JOIN series, ~111 k lignes,
   mis en cache par mtime prices.db) puis lookup O(1) par (UPPER(set)|cn) — évite 46 k requêtes
   SQL par appel de /api/collection. Anglais préféré par (set,cn). */
let metaCache = { key: '', map: null };
function metaMap() {
  const key = pricesMtime();
  if (metaCache.key === key && metaCache.map) return metaCache.map;
  const map = new Map();
  if (pricesAvailable()) {
    const c = getPricesDb();
    const rows = c.prepare('SELECT c."set" AS st, c.cn, c.lang, c.scryfall_id, c.rarity, c.type_line, c.cmc, c.colors, c.color_identity, c.released_at, c.artist, c.reserved, s.last_norm, s.last_foil ' +
      'FROM cards c LEFT JOIN series s ON s.uuid=c.uuid').all();
    for (const r of rows) {
      const k = String(r.st).toUpperCase() + '|' + String(r.cn);
      const prev = map.get(k);
      if (!prev || (r.lang === 'English' && prev.lang !== 'English')) {
        map.set(k, { scryfall_id: r.scryfall_id, rarity: r.rarity, type_line: r.type_line, cmc: r.cmc, colors: r.colors, color_identity: r.color_identity,
          released_at: r.released_at, artist: r.artist, reserved: !!r.reserved, last_norm: r.last_norm, last_foil: r.last_foil, lang: r.lang });
      }
    }
  }
  metaCache = { key, map };
  return map;
}
export function metaFor(set, cn) {
  if (!set || cn == null) return null;
  return metaMap().get(String(set).toUpperCase() + '|' + String(cn)) || null;
}
export const priceOf = (e, m) => m ? (e.foil ? (m.last_foil ?? m.last_norm) : (m.last_norm ?? m.last_foil)) ?? null : null;

/* ---------- agrégats (cache par mtime mtg_data.db + prices.db) ---------- */
let statsCache = { key: '', stats: null };
export function collStats() {
  const key = dataMtimeMs() + '|' + pricesMtime();
  if (statsCache.key === key) return statsCache.stats;
  const entries = collEntries();
  const stats = { entries: entries.length, qty: 0, distinct: 0, value: 0, noSet: 0, tagCounts: {}, perSet: {}, topCards: [], years: {} };
  const byNorm = new Map();
  for (const e of entries) {
    const qty = +e.qty || 0;
    const k = e.norm || normName(e.name);
    const cur = byNorm.get(k) || (byNorm.set(k, { name: e.name, qty: 0 }), byNorm.get(k));
    cur.qty += qty;
    stats.qty += qty;
    for (const t of (e.tags || [])) stats.tagCounts[t] = (stats.tagCounts[t] || 0) + qty;
    if (!e.set) { stats.noSet++; continue; }
    const set = String(e.set).toUpperCase();
    const ps = stats.perSet[set] || (stats.perSet[set] = { distinct: new Set(), qty: 0, value: 0 });
    ps.distinct.add(k); ps.qty += qty;
    const m = metaFor(e.set, e.cn);
    const p = priceOf(e, m);
    if (p != null) { stats.value += p * qty; ps.value += p * qty; }
    if (m && m.released_at) { const y = String(m.released_at).slice(0, 4); stats.years[y] = (stats.years[y] || 0) + qty; }
  }
  stats.distinct = byNorm.size;
  stats.topCards = [...byNorm.values()].sort((a, b) => b.qty - a.qty).slice(0, 20).map(x => ({ name: x.name, qty: x.qty }));
  for (const ps of Object.values(stats.perSet)) ps.distinct = ps.distinct.size;
  statsCache = { key, stats };
  return stats;
}

/* ---------- filtrage / tri (en mémoire, la page seule est jointe à prices.db) ---------- */
const META_SORTS = new Set(['cmc', 'price', 'date', 'type', 'set', 'val']);
export function sortKeyOf(e, m, base) {
  switch (base) {
    case 'date': return (m && m.released_at) || '';
    case 'set': return String(e.set || '').toUpperCase();
    case 'price': return priceOf(e, m) ?? -1;
    case 'val': return (priceOf(e, m) ?? -1) * (+e.qty || 0);
    case 'cmc': return (m && m.cmc != null) ? m.cmc : 99;
    case 'type': return (m && m.type_line) || 'zzz';
    case 'qty': return +e.qty || 0;
    default: return normName(e.name);   // '' et 'name'
  }
}
export function filterEntries(entries, q) {
  let list = entries;
  const qn = normName(q.q || '');
  if (qn) list = list.filter(e => normName(e.name).includes(qn));
  if (q.tags) { const ts = String(q.tags).split(',').map(s => s.trim()).filter(Boolean); if (ts.length) list = list.filter(e => ts.every(t => (e.tags || []).includes(t))); }
  if (q.set) list = list.filter(e => String(e.set || '').toUpperCase() === String(q.set).toUpperCase());
  if (String(q.foil) === '1') list = list.filter(e => !!e.foil);
  else if (String(q.foil) === '0') list = list.filter(e => !e.foil);
  if (String(q.signed) === '1' || q.signed === 'true') list = list.filter(e => !!e.signed);
  if (String(q.noset) === '1') list = list.filter(e => !e.set);
  const base = String(q.sort || '').replace(/-(asc|desc)$/, '');
  const hasCmc = q.cmc !== undefined && q.cmc !== '';
  const hasP = (q.pmin !== undefined && q.pmin !== '') || (q.pmax !== undefined && q.pmax !== '');
  const needMeta = !!(q.colors || q.types || hasCmc || q.artist || String(q.reserved) === '1' || hasP || META_SORTS.has(base));
  const metaOf = e => metaFor(e.set, e.cn);
  if (q.colors) { const cols = String(q.colors).split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    if (cols.length) { const wantC = cols.includes('C'); const rest = cols.filter(c => c !== 'C');
      list = list.filter(e => { const m = metaOf(e); if (!m) return false;
        // identity (recto+verso) quand dispo — sinon champ colors (vide pour les double face)
        let id = null; try { id = m.color_identity ? JSON.parse(m.color_identity) : null; } catch { id = null; }
        const cs = Array.isArray(id) && id.length ? id.join(',') : String(m.colors || '');
        if (wantC && !/[WUBRG]/.test(cs)) return true; return rest.some(c => cs.includes(c)); }); } }
  if (q.types) { const ts = String(q.types).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (ts.length) list = list.filter(e => { const m = metaOf(e); return m && ts.some(t => String(m.type_line || '').toLowerCase().includes(t)); }); }
  if (hasCmc) list = list.filter(e => { const m = metaOf(e); const mv = m && m.cmc != null ? m.cmc : 0; return String(q.cmc) === '7+' ? mv >= 7 : mv === +q.cmc; });
  if (q.artist) { const a = String(q.artist).trim().toLowerCase(); if (a) list = list.filter(e => { const m = metaOf(e); return m && String(m.artist || '').toLowerCase().includes(a); }); }
  if (String(q.reserved) === '1' || q.reserved === 'true') list = list.filter(e => { const m = metaOf(e); return m && !!m.reserved; });
  if (hasP) { const pmin = q.pmin !== undefined && q.pmin !== '' ? +q.pmin : null, pmax = q.pmax !== undefined && q.pmax !== '' ? +q.pmax : null;
    list = list.filter(e => { const p = priceOf(e, metaOf(e)); if (p == null) return false; if (pmin != null && p < pmin) return false; if (pmax != null && p > pmax) return false; return true; }); }
  return { list, needMeta, base };
}

export function rowOf(e) {
  const m = metaFor(e.set, e.cn);
  return {
    id: e.id, name: e.name, norm: e.norm || normName(e.name), set: e.set ?? null, cn: e.cn ?? null,
    foil: !!e.foil, signed: !!e.signed, cond: e.cond || 'NM', lang: e.lang || 'en', qty: +e.qty || 0,
    tags: e.tags || [], addedAt: e.addedAt || null,
    sfid: (m && m.scryfall_id) || null, rarity: (m && m.rarity) || null, type_line: (m && m.type_line) || null,
    mv: m && m.cmc != null ? m.cmc : null, colors: (m && m.colors) || null, color_identity: (m && m.color_identity) || null, released_at: (m && m.released_at) || null,
    artist: (m && m.artist) || null, reserved: !!(m && m.reserved), price: priceOf(e, m),
  };
}

export function apiCollList(req, res) {
  try {
    const q = req.query || {};
    const { list, needMeta, base } = filterEntries(collEntries(), q);
    const dir = /-desc$/.test(String(q.sort || '')) ? -1 : 1;
    const metaOf = e => metaFor(e.set, e.cn);
    // clés de tri précalculées UNE fois par entrée (46 k entrées : pas dans le comparateur)
    const keyed = list.map(e => [sortKeyOf(e, needMeta ? metaOf(e) : null, base), normName(e.name), e]);
    keyed.sort((a, b) => {
      const r = typeof a[0] === 'string' ? a[0].localeCompare(b[0]) : a[0] - b[0];
      return (r || a[1].localeCompare(b[1])) * dir;
    });
    const sorted = keyed.map(x => x[2]);
    const total = sorted.length;
    let limit = Math.min(500, Math.max(1, parseInt(q.limit, 10) || 100));
    if (String(q.limit).toLowerCase() === 'all') limit = Math.min(100000, Math.max(1, total));   // export CSV…
    const page = Math.max(1, parseInt(q.page, 10) || 1);
    const pages = Math.max(1, Math.ceil(total / limit));
    const rows = sorted.slice((page - 1) * limit, page * limit).map(rowOf);
    let filteredValue = 0;
    for (const e of sorted) filteredValue += (priceOf(e, metaFor(e.set, e.cn)) ?? 0) * (+e.qty || 0);
    sendJson(res, 200, { ok: true, total, page, limit, pages, filteredValue: Math.round(filteredValue * 100) / 100, stats: collStats(), rows });
  } catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
}

export function apiCollStats(req, res) {
  try { sendJson(res, 200, { ok: true, ...collStats() }); }
  catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
}

export function apiCollQty(req, res) {
  try {
    const q = req.query || {};
    const entries = collEntries();
    if (q.names != null) {
      const names = [...new Set(String(q.names).split('|').map(s => s.trim()).filter(Boolean))].slice(0, 500);
      const qty = {};
      for (const n of names) qty[normName(n)] = 0;
      for (const e of entries) { const k = e.norm || normName(e.name); if (k in qty) qty[k] += (+e.qty || 0); }
      return sendJson(res, 200, { ok: true, qty });
    }
    if (q.pairs != null) {
      // triplets nom|set|cn : le n° collecteur distingue les impressions d'une même édition
      // (ex. « Emeritus of Woe // Demonic Tutor » existe en SOS 80 ET SOS 324)
      const parts = String(q.pairs).split('|').slice(0, 1500);
      const want = new Map(); const out = [];
      for (let i = 0; i + 2 < parts.length; i += 3) {
        const k = normName(parts[i]) + '|' + String(parts[i + 1] || '').toUpperCase() + '|' + String(parts[i + 2] || '').toUpperCase();
        if (!want.has(k)) { want.set(k, []); }
        want.get(k).push(out.length); out.push(0);
      }
      for (const e of entries) {
        const k = (e.norm || normName(e.name)) + '|' + String(e.set || '').toUpperCase() + '|' + String(e.cn ?? '').toUpperCase();
        const idxs = want.get(k);
        if (idxs) for (const i of idxs) out[i] += (+e.qty || 0);
      }
      return sendJson(res, 200, { ok: true, qty: out });
    }
    sendJson(res, 400, { ok: false, error: 'param names= (A|B) ou pairs= (nom|set|cn|nom|set|cn) requis' });
  } catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
}

export function apiCollEntries(req, res) {
  try {
    const q = req.query || {};
    const entries = collEntries();
    // pairs=name|set|cn|name|set|cn|… (≤500 triplets, même convention que qty?pairs=) :
    // réponse ALIGNÉE -> entries[i] = entrées de la paire i (mode « ajout en masse » de browse)
    if (q.pairs) {
      const parts = String(q.pairs).split('|');
      const trips = [];
      for (let i = 0; i + 2 < parts.length; i += 3) trips.push({ name: parts[i], set: parts[i + 1], cn: parts[i + 2] });
      const byNorm = new Map();
      for (const e of entries) {
        const k = e.norm || normName(e.name);
        if (!byNorm.has(k)) byNorm.set(k, []);
        byNorm.get(k).push(e);
      }
      const out = trips.slice(0, 500).map((t) => {
        const cand = byNorm.get(normName(t.name)) || [];
        return cand.filter(
          (e) =>
            (!t.set || String(e.set || '').toUpperCase() === t.set.toUpperCase()) &&
            (t.cn === '' || String(e.cn ?? '').toUpperCase() === t.cn.toUpperCase())
        );
      });
      return sendJson(res, 200, { ok: true, n: out.length, entries: out });
    }
    let list;
    if (String(q.noset) === '1') list = entries.filter(e => !e.set).slice(0, 500);
    else {
      const k = normName(q.name || '');
      if (!k) return sendJson(res, 400, { ok: false, error: 'param name requis (ou noset=1)' });
      list = entries.filter(e => (e.norm || normName(e.name)) === k);
      if (q.set) list = list.filter(e => String(e.set || '').toUpperCase() === String(q.set).toUpperCase());
      if (q.cn) list = list.filter(e => String(e.cn ?? '').toUpperCase() === String(q.cn).toUpperCase());
    }
    sendJson(res, 200, { ok: true, n: list.length, entries: list });
  } catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
}

export function apiCollOwnedTerms(req, res) {
  try {
    const limit = Math.min(500, Math.max(1, parseInt((req.query || {}).limit, 10) || 200));
    const seen = new Set(); const terms = []; let total = 0;
    for (const e of collEntries()) {
      if ((+e.qty || 0) <= 0) continue;
      // clé par impression (nom|set|cn) : deux n° d'une même édition ne sont pas la même carte possédée
      const key = (e.norm || normName(e.name)) + '|' + (e.set || '') + '|' + (e.cn ?? '');
      if (seen.has(key)) continue;
      seen.add(key); total++;
      if (terms.length < limit) {
        const n = `!"${String(e.name).replace(/"/g, '')}"`;
        let t = n;
        if (e.set) t += ` set:${e.set}`;
        if (e.set && e.cn != null && e.cn !== '') t += ` cn:"${String(e.cn).replace(/"/g, '')}"`;
        terms.push(t);
      }
    }
    sendJson(res, 200, { ok: true, total, terms });
  } catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
}

export function apiCollExport(req, res) {
  try {
    const st = loadState();
    const parse = k => { try { return JSON.parse(st[k] || '[]'); } catch { return []; } };
    sendJson(res, 200, { ok: true, v: 2, entries: collEntries(), tags: parse('mtg_binders'), matches: parse('mtg_matches'), exported: new Date().toISOString() });
  } catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
}

/* ---------- mutations (unitaires) ---------- */
export const keyOf = e => [e.norm || normName(e.name), e.set || null, e.cn ?? null, !!e.foil, !!e.signed, e.cond || 'NM', e.lang || 'en', JSON.stringify([...(e.tags || [])].sort())].join('|');
export const normEntry = o => ({
  id: o.id || ('e' + Math.random().toString(36).slice(2, 10)),
  name: String(o.name || ''), norm: normName(o.name),
  set: o.set ?? null, cn: o.cn ?? null, foil: !!o.foil, signed: !!o.signed,
  cond: o.cond || 'NM', lang: o.lang || 'en', qty: +o.qty || 1,
  tags: Array.isArray(o.tags) ? o.tags : [], addedAt: o.addedAt || new Date().toISOString().slice(0, 10),
});
const badBody = req => req.bodyError ? Object.assign(new Error(req.bodyError), { status: 400 }) : null;

export function apiCollEntry(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const b = req.body || {};
    if (!b.name) return sendJson(res, 400, { ok: false, error: 'name requis' });
    const entries = collEntries();
    const e = normEntry(b);
    const same = entries.find(x => keyOf(x) === keyOf(e));
    if (same) { same.qty += e.qty; saveEntries(entries); return sendJson(res, 200, { ok: true, entry: same }); }
    entries.push(e); saveEntries(entries);
    sendJson(res, 200, { ok: true, entry: e });
  } catch (e) { sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) }); }
}

const PATCHABLE = ['qty', 'cond', 'lang', 'foil', 'signed', 'set', 'cn', 'tags'];
const LANG_NAME = { en: 'English', fr: 'French', de: 'German', es: 'Spanish', it: 'Italian', pt: 'Portuguese', ja: 'Japanese', ko: 'Korean', ru: 'Russian', zhs: 'Chinese Simplified', zht: 'Chinese Traditional', ph: 'Phyrexian', cs: 'Czech' };
let psCn = null;
/* resynchronise le n° collecteur après un changement d'édition/langue (comme l'ancien éditeur client) */
function resyncCn(e) {
  if (!pricesAvailable() || !e.set || !e.name) return;
  const c = getPricesDb();
  if (!psCn) psCn = c.prepare('SELECT cn FROM cards WHERE UPPER("set")=? AND LOWER(name)=LOWER(?) ORDER BY (LOWER(lang)=LOWER(?)) DESC, (lang=\'English\') DESC LIMIT 1');
  const r = psCn.get(String(e.set).toUpperCase(), e.name, LANG_NAME[e.lang || 'en'] || 'English');
  if (r) e.cn = r.cn;
}
export function applyPatch(e, patch) {
  for (const k of PATCHABLE) if (k in patch) e[k] = k === 'tags' ? (Array.isArray(patch.tags) ? patch.tags : e.tags) : patch[k];
  if ('addTag' in patch) e.tags = [...new Set([...(e.tags || []), String(patch.addTag)])];
  if ('delTag' in patch) e.tags = (e.tags || []).filter(t => t !== String(patch.delTag));
  if ('qty' in patch) e.qty = +patch.qty || 0;
  if (('set' in patch || 'lang' in patch) && e.set) resyncCn(e);
}
export function apiCollPatch(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const { id, patch } = req.body || {};
    if (!id || !patch || typeof patch !== 'object') return sendJson(res, 400, { ok: false, error: 'id et patch requis' });
    const entries = collEntries();
    const e = entries.find(x => x.id === id);
    if (!e) return sendJson(res, 404, { ok: false, error: 'entrée introuvable' });
    applyPatch(e, patch);
    let merged = false;
    if (e.qty <= 0) { /* qty 0 -> suppression */ }
    const dup = entries.find(x => x.id !== e.id && keyOf(x) === keyOf(e));
    if (dup) { dup.qty += e.qty; entries.splice(entries.indexOf(e), 1); merged = true; }
    if (e.qty <= 0 && !dup) entries.splice(entries.indexOf(e), 1);
    saveEntries(entries);
    sendJson(res, 200, { ok: true, merged });
  } catch (e) { sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) }); }
}

export function apiCollRemove(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const ids = new Set((req.body || {}).ids || []);
    if (!ids.size) return sendJson(res, 400, { ok: false, error: 'ids requis' });
    const entries = collEntries();
    const kept = entries.filter(e => !ids.has(e.id));
    saveEntries(kept);
    sendJson(res, 200, { ok: true, removed: entries.length - kept.length });
  } catch (e) { sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) }); }
}

export function apiCollBulk(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const b = req.body || {};
    let ids = b.ids;
    if (ids == null && b.tag != null)   // sélection par tag : toutes les entrées portant ce tag
      ids = collEntries().filter(e => (e.tags || []).includes(b.tag)).map(e => e.id);
    const set = new Set(ids || []);
    if (!set.size) return sendJson(res, 400, { ok: false, error: 'ids (ou tag) requis' });
    let entries = collEntries();
    if (b.remove) {
      const kept = entries.filter(e => !set.has(e.id));
      saveEntries(kept);
      return sendJson(res, 200, { ok: true, n: entries.length - kept.length, removed: true });
    }
    const patch = b.patch;
    if (!patch || typeof patch !== 'object') return sendJson(res, 400, { ok: false, error: 'patch requis (ou remove:true)' });
    for (const e of entries) {
      if (!set.has(e.id)) continue;
      applyPatch(e, patch);
    }
    // fusion des doublons créés par l'édition en masse
    const map = new Map();
    for (const e of entries) {
      const k = keyOf(e);
      if (map.has(k)) map.get(k).qty += e.qty; else map.set(k, e);
    }
    entries = [...map.values()];
    saveEntries(entries);
    sendJson(res, 200, { ok: true, n: set.size });
  } catch (e) { sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) }); }
}

export function apiCollImport(req, res) {
  try {
    const err = badBody(req); if (err) throw err;
    const b = req.body || {};
    let entries = null;
    if (Array.isArray(b.entries)) entries = b.entries.map(normEntry);
    else if (b.collection && typeof b.collection === 'object') {
      // import v1 : {norm:{name,qty,binders:[ids]}} -> entrées v2
      const binders = (() => { try { return JSON.parse(loadState().mtg_binders || '[]'); } catch { return []; } })();
      const nameOf = id => (Array.isArray(binders) && binders.find(x => x && x.id === id))?.name || null;
      entries = Object.entries(b.collection).filter(([, c]) => c && c.qty).map(([k, c]) => normEntry({
        name: c.name || k, qty: c.qty, tags: [...new Set((c.binders || []).map(nameOf).filter(Boolean))],
      }));
    }
    if (!entries) return sendJson(res, 400, { ok: false, error: 'body {entries:[…]} ou {collection: v1} requis' });
    saveEntries(entries);
    if (Array.isArray(b.tags)) saveState({ mtg_binders: [...new Set(b.tags)] });
    if (Array.isArray(b.matches)) saveState({ mtg_matches: b.matches });
    sendJson(res, 200, { ok: true, n: entries.length });
  } catch (e) { sendJson(res, e.status || 500, { ok: false, error: String(e.message || e) }); }
}
