import { fileURLToPath } from 'node:url';
// Batterie 8 : new_edition_picks avec since = 5 ans (2021-12-17) — vérif vs vérité terrain SQL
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
const SINCE3Y = '2021-12-17';
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };

function truth({ since, from, to, fmt = null, minPresence = 25, foil = false }) {
  const recentSets = pdb.prepare('SELECT UPPER("set") code, MAX(released_at) d FROM cards WHERE released_at >= ? AND released_at <= ? GROUP BY UPPER("set") ORDER BY d DESC').all(since, today);
  const newPrint = new Map();
  for (const r of pdb.prepare('SELECT c.name, UPPER(c."set") s, c.released_at d, s2.last_norm, s2.last_foil FROM cards c JOIN series s2 ON s2.uuid=c.uuid WHERE c.released_at >= ? AND c.released_at <= ?').all(since, today)) {
    const k = r.name.toLowerCase();
    const cur = newPrint.get(k);
    const pr = foil ? (r.last_foil ?? r.last_norm) : r.last_norm;
    if (!cur || r.d > cur.date || (r.d === cur.date && pr != null && (cur.price == null || pr < cur.price))) newPrint.set(k, { set: r.s, date: r.d, price: pr ?? null });
  }
  const dw = ['d.fetched = 1', 'e.event_date >= ?', 'e.event_date <= ?'], args = [from, to];
  if (fmt) { dw.push('d.format = ?'); args.push(fmt); }
  const decks = tdb.prepare(`SELECT d.did, d.format, COALESCE(d.archetype,'(sans archétype)') arch FROM decks d JOIN events e ON e.eid=d.eid WHERE ${dw.join(' AND ')}`).all(...args);
  if (!globalThis.__cardNames9) globalThis.__cardNames9 = new Set(pdb.prepare('SELECT DISTINCT lower(name) n FROM cards').all().map((r) => r.n));
  const cardNames = globalThis.__cardNames9;
  const groups = new Map();
  for (const d of decks) {
    const k = d.format + '|' + d.arch;
    if (!groups.has(k)) groups.set(k, { n: 0, cards: new Map() });
    const g = groups.get(k); g.n++;
    for (const row of tdb.prepare("SELECT card, qty FROM deck_cards WHERE did=? AND board='main'").all(d.did)) {
      const cc = g.cards.get(row.card) || { decks: new Set(), qtySum: 0 };
      cc.decks.add(d.did); cc.qtySum += row.qty; g.cards.set(row.card, cc);
    }
    // commandant : nom d'archétype = nom de carte -> présent dans 100 % des decks du groupe (même règle que l'outil)
    const ac = String(d.arch || '').trim().toLowerCase();
    if (ac && ac !== '(sans archétype)' && cardNames.has(ac)) {
      const cc = g.cards.get(ac) || { decks: new Set(), qtySum: 0 };
      cc.decks.add(d.did); cc.qtySum += 1; g.cards.set(ac, cc);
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
    const olderRows = pdb.prepare('SELECT UPPER(c."set") s, c.released_at d, s2.last_norm, s2.last_foil FROM cards c JOIN series s2 ON s2.uuid=c.uuid WHERE c.name COLLATE NOCASE = ? AND c.released_at < ?').all(k, np.date);
    let older = null;
    for (const r of olderRows) { const pr = foil ? (r.last_foil ?? r.last_norm) : r.last_norm; if (pr != null && (!older || pr < older.price)) older = { set: r.s, price: pr }; }
    let have = 0;
    for (const r of pdb.prepare('SELECT scryfall_id FROM cards WHERE name COLLATE NOCASE = ?').all(k)) have += sfidQty.get(r.scryfall_id) || 0;
    if (!have) have = byNorm.get(normName(k)) || 0;
    const p = played.get(k);
    const needed = Math.min(4, Math.max(1, Math.round(p.bestAvg)));
    items.push({ name: k, reprint: olderRows.length > 0, newSet: np.set, newPrice: np.price, olderCheapest: older, have, needed, bestPct: +p.bestPct.toFixed(1), decks: p.decks.size });
  }
  return { recentSets, items };
}

const cmp = async (label, params, tparams) => {
  const r = await run('new_edition_picks', params);
  const t = truth(tparams);
  ok(`${label} : ok`, r.ok === true, r.error || '');
  if (!r.ok) return;
  ok(`${label} : nItems (${r.nItems})`, r.nItems === t.items.length, `outil=${r.nItems} truth=${t.items.length}`);
  ok(`${label} : nb éditions récentes (${r.nRecentSets})`, r.nRecentSets === t.recentSets.length && r.recentSets.length <= 20);
  const tMap = new Map(t.items.map(i => [i.name, i]));
  const bad = [];
  for (const it of r.items) {
    const tt = tMap.get(it.name.toLowerCase());
    if (!tt) { bad.push(it.name + '(absente)'); continue; }
    const olderSame = (it.olderCheapest && tt.olderCheapest) ? (it.olderCheapest.price === tt.olderCheapest.price && it.olderCheapest.set === tt.olderCheapest.set) : (!it.olderCheapest === !tt.olderCheapest);
    if (it.reprint !== tt.reprint || it.newSet.code !== tt.newSet || it.newPrice !== tt.newPrice || !olderSame || it.ownedQty !== tt.have || it.needed !== tt.needed || it.play.presencePct !== tt.bestPct || it.play.decks !== tt.decks) bad.push(it.name);
  }
  ok(`${label} : chaque carte exacte`, bad.length === 0, `diff=${bad.slice(0, 5).join(',') || 'aucune'} (${bad.length}/${r.items.length})`);
  ok(`${label} : tri présence desc`, r.items.every((x, i, a) => i === 0 || a[i - 1].play.presencePct >= x.play.presencePct));
  // cohérence verdict vs règle
  let vBad = 0;
  for (const it of r.items) {
    if (it.status === 'possédée' && !/possédée/.test(it.verdict)) vBad++;
    if (it.status !== 'possédée' && !it.reprint && !/nouvelle carte/.test(it.verdict)) vBad++;
    if (it.status !== 'possédée' && it.reprint && it.newPrice != null && it.olderCheapest) {
      if (it.newPrice < it.olderCheapest.price && !/achat intéressant/.test(it.verdict)) vBad++;
      if (it.newPrice >= it.olderCheapest.price && !/préfére|préférer/.test(it.verdict)) vBad++;
    }
  }
  ok(`${label} : verdicts conformes à la règle`, vBad === 0, `vBad=${vBad}`);
};

console.log('=== new_edition_picks since=2021-12-17 (5 ans) ===');
await cmp('5 ans, tous formats, 90j de decks', { since: SINCE3Y, days: 90 }, { since: SINCE3Y, from: daysAgo(90), to: today, minPresence: 25 });
await cmp('5 ans, tous formats, 365j de decks', { since: SINCE3Y, days: 365 }, { since: SINCE3Y, from: daysAgo(365), to: today, minPresence: 25 });
await cmp('5 ans, PAU, 180j', { since: SINCE3Y, fmt: 'PAU', days: 180 }, { since: SINCE3Y, from: daysAgo(180), to: today, fmt: 'PAU', minPresence: 25 });
await cmp('5 ans, MO, seuil 50%, 90j', { since: SINCE3Y, fmt: 'MO', days: 90, minPresence: 50 }, { since: SINCE3Y, from: daysAgo(90), to: today, fmt: 'MO', minPresence: 50 });
await cmp('5 ans, EDH, 90j', { since: SINCE3Y, fmt: 'EDH', days: 90 }, { since: SINCE3Y, from: daysAgo(90), to: today, fmt: 'EDH', minPresence: 25 });
await cmp('5 ans, dates explicites 2026', { since: SINCE3Y, dateFrom: '2026-01-01', dateTo: '2026-12-17' }, { since: SINCE3Y, from: '2026-01-01', to: '2026-12-17', minPresence: 25 });
await cmp('5 ans, foil', { since: SINCE3Y, days: 90, foil: true }, { since: SINCE3Y, from: daysAgo(90), to: today, minPresence: 25, foil: true });

console.log('=== stats globales 5 ans ===');
const r = await run('new_edition_picks', { since: SINCE3Y, days: 365, limit: 200 });
ok('ok 5 ans/365j', r.ok, r.error || '');
if (r.ok) {
  const nReprint = r.items.filter(i => i.reprint).length;
  const nMissing = r.items.filter(i => i.status === 'manquante').length;
  const nPartial = r.items.filter(i => i.status === 'partielle').length;
  const nDeal = r.items.filter(i => /achat intéressant/.test(i.verdict)).length;
  const nSkip = r.items.filter(i => /préfére|préférer/.test(i.verdict)).length;
  console.log(`  5 ans, 365j, tous formats: ${r.nItems} cartes, ${r.recentSets.length} éditions, réimpressions=${nReprint}, manquantes=${nMissing}, partielles=${nPartial}, deals=${nDeal}, à éviter=${nSkip}`);
  ok('cohérence statuts', nMissing + nPartial + r.items.filter(i => i.status === 'possédée').length === r.items.length, `items=${r.items.length} nItems=${r.nItems}`);
  ok('cohérence verdicts', nDeal + nSkip + r.items.filter(i => /nouvelle carte|possédée|indisponible/.test(i.verdict)).length === r.items.length, `deals=${nDeal} skip=${nSkip} items=${r.items.length}`);
}

console.log('=== cas limites 5 ans ===');
let r2 = await run('new_edition_picks', { since: '2018-01-01', days: 365 });
ok('since 2020 (8 ans) accepté', r2.ok === true, r2.error || '');
r2 = await run('new_edition_picks', { since: SINCE3Y, days: 365, limit: 10 });
ok('limit=10 -> 10 items', r2.ok && r2.items.length === 10 && r2.nItems >= 10, `items=${r2.items && r2.items.length} nItems=${r2.nItems}`);
r2 = await run('new_edition_picks', { since: '2021-12-17', fmt: 'BOGUS' });
ok('fmt inconnu -> erreur', r2.ok === false && /format inconnu/.test(r2.error));

console.log(`\n===== BATCH9: ${pass} PASS, ${fail} FAIL =====`);
