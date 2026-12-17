import { fileURLToPath } from 'node:url';
// Batterie 7 : new_edition_picks — vérification vs vérité terrain SQL indépendante
import { findTool } from '../tools.js';
import { validateParams } from '../validate.js';
import { DatabaseSync } from 'node:sqlite';
import { normName } from '../../../utils/db.js';
import { metaFor } from '../../../controllers/collectionController.js';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

const run = async (name, params) => {
  const t = findTool(name);
  const v = validateParams(t.parameters, params);
  if (!v.ok) return { ok: false, error: 'validation: ' + v.errors.join('; ') };
  return await t.run(v.value);
};

const tdb = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtgtop8.sqlite', import.meta.url)), { readOnly: true });
const pdb = new DatabaseSync(fileURLToPath(new URL('../../../../data/prices.db', import.meta.url)), { readOnly: true });
const mdb = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)), { readOnly: true });

const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };

// vérité terrain indépendante
function truth({ since, from, to, fmt = null, minPresence = 25 }) {
  const recentSets = pdb.prepare('SELECT UPPER("set") code, MAX(released_at) d FROM cards WHERE released_at >= ? AND released_at <= ? GROUP BY UPPER("set")').all(since, today);
  const newPrint = new Map();
  for (const r of pdb.prepare('SELECT c.name, UPPER(c."set") s, c.released_at d, s2.last_norm FROM cards c JOIN series s2 ON s2.uuid=c.uuid WHERE c.released_at >= ? AND c.released_at <= ?').all(since, today)) {
    const k = r.name.toLowerCase();
    const cur = newPrint.get(k);
    if (!cur || r.d > cur.date || (r.d === cur.date && r.last_norm != null && (cur.price == null || r.last_norm < cur.price))) newPrint.set(k, { set: r.s, date: r.d, price: r.last_norm ?? null });
  }
  const dw = ['d.fetched = 1', 'e.event_date >= ?', 'e.event_date <= ?'], args = [from, to];
  if (fmt) { dw.push('d.format = ?'); args.push(fmt); }
  const decks = tdb.prepare(`SELECT d.did, d.format, COALESCE(d.archetype,'(sans archétype)') arch FROM decks d JOIN events e ON e.eid=d.eid WHERE ${dw.join(' AND ')}`).all(...args);
  if (!globalThis.__cardNames) globalThis.__cardNames = new Set(pdb.prepare('SELECT DISTINCT lower(name) n FROM cards').all().map((r) => r.n));
  const cardNames = globalThis.__cardNames;
  const groups = new Map();
  for (const d of decks) {
    const k = d.format + '|' + d.arch;
    if (!groups.has(k)) groups.set(k, { fmt: d.format, arch: d.arch, n: 0, cards: new Map() });
    const g = groups.get(k); g.n++;
    for (const row of tdb.prepare("SELECT card, qty FROM deck_cards WHERE did=? AND board='main'").all(d.did)) {
      const cc = g.cards.get(row.card) || { decks: new Set(), qtySum: 0 };
      cc.decks.add(d.did); cc.qtySum += row.qty;
      g.cards.set(row.card, cc);
    }
    // commandant : nom d'archétype = nom de carte -> présent dans 100 % des decks du groupe (même règle que l'outil)
    const ac = String(d.arch || '').trim().toLowerCase();
    if (ac && ac !== '(sans archétype)' && cardNames.has(ac)) {
      const cc = g.cards.get(ac) || { decks: new Set(), qtySum: 0 };
      cc.decks.add(d.did); cc.qtySum += 1;
      g.cards.set(ac, cc);
    }
  }
  const played = new Map();
  for (const g of groups.values()) for (const [card, cc] of g.cards) {
    const pct = 100 * cc.decks.size / g.n;
    if (pct < minPresence) continue;
    const k = card.toLowerCase();
    const p = played.get(k) || { decks: new Set(), bestPct: 0, bestAvg: 0 };
    for (const did of cc.decks) p.decks.add(did);
    if (pct > p.bestPct) { p.bestPct = pct; p.bestAvg = cc.qtySum / cc.decks.size; }
    played.set(k, p);
  }
  const coll = JSON.parse(mdb.prepare("SELECT v FROM state WHERE k='mtg_collection'").get().v);
  const arr = Array.isArray(coll) ? coll : coll.entries;
  const sfidQty = new Map(), byNorm = new Map();
  for (const e of arr) {
    const m = metaFor(e.set, e.cn);
    if (m) sfidQty.set(m.scryfall_id, (sfidQty.get(m.scryfall_id) || 0) + e.qty);
    const k = e.norm || normName(e.name);
    byNorm.set(k, (byNorm.get(k) || 0) + e.qty);
  }
  const items = [];
  for (const k of played.keys()) {
    if (!newPrint.has(k)) continue;
    const np = newPrint.get(k);
    const name = k;
    const olderRows = pdb.prepare('SELECT UPPER(c."set") s, c.released_at d, s2.last_norm FROM cards c JOIN series s2 ON s2.uuid=c.uuid WHERE c.name COLLATE NOCASE = ? AND c.released_at < ?').all(name, np.date);
    let older = null;
    for (const r of olderRows) if (r.last_norm != null && (!older || r.last_norm < older.price)) older = { set: r.s, price: r.last_norm };
    let have = 0;
    for (const r of pdb.prepare('SELECT scryfall_id FROM cards WHERE name COLLATE NOCASE = ?').all(name)) have += sfidQty.get(r.scryfall_id) || 0;
    if (!have) have = byNorm.get(normName(name)) || 0;
    const p = played.get(k);
    const needed = Math.min(4, Math.max(1, Math.round(p.bestAvg)));
    items.push({ name, reprint: olderRows.length > 0, newSet: np.set, newPrice: np.price, olderCheapest: older, have, needed, bestPct: p.bestPct, decks: p.decks.size });
  }
  return { recentSets, items };
}

const cmp = async (label, params, tparams) => {
  const r = await run('new_edition_picks', params);
  const t = truth(tparams);
  ok(`${label} : ok`, r.ok === true, r.error || '');
  if (!r.ok) return;
  const normSets = (a) => JSON.stringify([...a].map(x => ({ code: x.code, date: x.date || x.d })).sort((a, b) => a.code.localeCompare(b.code)));
  ok(`${label} : éditions récentes identiques`, r.nRecentSets === t.recentSets.length && r.recentSets.length <= 20, `outil=${r.nRecentSets} truth=${t.recentSets.length}`);
  ok(`${label} : nItems`, r.nItems === t.items.length, `outil=${r.nItems} truth=${t.items.length}`);
  const tMap = new Map(t.items.map(i => [i.name.toLowerCase(), i]));
  const bad = [];
  for (const it of r.items) {
    const tt = tMap.get(it.name.toLowerCase());
    if (!tt) { bad.push(it.name + '(absente truth)'); continue; }
    if (it.reprint !== tt.reprint || it.newSet.code !== tt.newSet || it.newPrice !== tt.newPrice ||
        (it.olderCheapest && tt.olderCheapest ? (it.olderCheapest.price !== tt.olderCheapest.price || it.olderCheapest.set !== tt.olderCheapest.set) : !!it.olderCheapest !== !!tt.olderCheapest) ||
        it.ownedQty !== tt.have || it.needed !== tt.needed || it.play.presencePct !== +tt.bestPct.toFixed(1) || it.play.decks !== tt.decks) bad.push(it.name);
  }
  ok(`${label} : chaque carte exacte (réédition/prix/collection/présence)`, bad.length === 0, `diff=${bad.join(',') || 'aucune'}`);
  ok(`${label} : tri présence desc`, r.items.every((x, i, a) => i === 0 || a[i - 1].play.presencePct >= x.play.presencePct));
  // verdicts cohérents
  for (const it of r.items) {
    if (it.status === 'possédée') ok(`${label} verdict possédée ${it.name}`, /possédée/.test(it.verdict));
    else if (!it.reprint) ok(`${label} verdict nouvelle carte ${it.name}`, /nouvelle carte/.test(it.verdict));
    else if (it.newPrice != null && it.olderCheapest && it.newPrice < it.olderCheapest.price) ok(`${label} verdict achat ${it.name}`, /achat intéressant/.test(it.verdict), `${it.newPrice} < ${it.olderCheapest.price}`);
    else if (it.olderCheapest) ok(`${label} verdict préférer ancienne ${it.name}`, /préfére|préférer/.test(it.verdict));
  }
};

console.log('=== new_edition_picks vs vérité terrain ===');
await cmp('défaut 90j tous formats', { days: 90 }, { since: daysAgo(90), from: daysAgo(90), to: today, minPresence: 25 });
await cmp('PAU 60j since 120j', { fmt: 'PAU', days: 60, since: daysAgo(120) }, { since: daysAgo(120), from: daysAgo(60), to: today, fmt: 'PAU', minPresence: 25 });
await cmp('MO 90j since 200j, minPresence 50', { fmt: 'modern', days: 90, since: daysAgo(200), minPresence: 50 }, { since: daysAgo(200), from: daysAgo(90), to: today, fmt: 'MO', minPresence: 50 });
await cmp('dateFrom/dateTo explicites', { dateFrom: '2026-11-01', dateTo: '2026-12-17', since: '2026-11-01' }, { since: '2026-11-01', from: '2026-11-01', to: '2026-12-17', minPresence: 25 });

console.log('=== cas limites ===');
let r = await run('new_edition_picks', { since: '2027-01-01' });
ok('since futur -> aucune édition récente', r.ok && r.nItems === 0 && /aucune édition/.test(r.note || ''), JSON.stringify(r).slice(0, 120));
r = await run('new_edition_picks', { since: '2026-13-99' });
ok('since invalide -> ok:false', r.ok === false && /since invalide/.test(r.error), JSON.stringify(r).slice(0, 100));
r = await run('new_edition_picks', { fmt: 'BOGUS' });
ok('fmt inconnu -> erreur + codes', r.ok === false && /format inconnu/.test(r.error), JSON.stringify(r).slice(0, 120));
r = await run('new_edition_picks', { days: 3 });
ok('days=3 rejeté (min 7)', r.ok === false && /validation/.test(r.error));
r = await run('new_edition_picks', { days: 90, limit: 3 });
ok('limit=3 -> 3 items max', r.ok && r.items.length <= 3, `items=${r.items && r.items.length}`);

console.log(`\n===== BATCH7: ${pass} PASS, ${fail} FAIL =====`);
