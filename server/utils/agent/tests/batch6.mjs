import { fileURLToPath } from 'node:url';
// Batterie 6 : shopping_list — vérification exacte vs vérité terrain SQL (mtgtop8 + prices + collection)
import { findTool } from '../tools.js';
import { validateParams } from '../validate.js';
import { DatabaseSync } from 'node:sqlite';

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

const norm = (x) => String(x).toLowerCase().replace(/\s+/g, ' ').replace(/[^a-z0-9 ]/g, '').replace(/ \/\/.*/, '').trim();

// vérité terrain : agrégation identique à l'outil
function truth({ fmt, arch = '', dateFrom = '', dateTo = '', limit_decks = 20, includeSide = true, foil = false }) {
  const f = tdb.prepare('SELECT code, name FROM formats WHERE UPPER(code)=UPPER(?) OR UPPER(name)=UPPER(?)').get(fmt, fmt);
  const dw = ['d.fetched = 1', 'd.format = ?'], args = [f.code];
  if (arch) { dw.push("(d.archetype LIKE ? OR d.deck_name LIKE ?)"); const l = '%' + arch.toLowerCase() + '%'; args.push(l, l); }
  if (dateFrom) { dw.push('e.event_date >= ?'); args.push(dateFrom); }
  if (dateTo) { dw.push('e.event_date <= ?'); args.push(dateTo); }
  const decks = tdb.prepare(`SELECT d.did FROM decks d JOIN events e ON e.eid=d.eid WHERE ${dw.join(' AND ')} ORDER BY e.event_date DESC, d.rank LIMIT ?`).all(...args, limit_decks);
  const dids = decks.map(d => d.did);
  const boards = includeSide ? ['main', 'side'] : ['main'];
  const agg = tdb.prepare(`SELECT card, SUM(qty) qty, COUNT(DISTINCT did) n FROM deck_cards WHERE did IN (${dids.map(() => '?').join(',')}) AND board IN (${boards.map(() => '?').join(',')}) GROUP BY card`).all(...dids, ...boards);
  // meta + légalité (miroir de isLegalIn)
  const FMT_LEGALITY = { PAU: 'pauper', PEA: 'pauper', MO: 'modern', LE: 'legacy', VI: 'vintage', PREM: 'premodern', EDH: 'duel' };
  const metas = new Map();
  for (const a of agg) {
    const rows = pdb.prepare('SELECT scryfall_id, name, rarity, legalities FROM cards WHERE name COLLATE NOCASE = ?').all(a.card);
    metas.set(norm(a.card), rows[0] || null);
  }
  // collection : sfid -> qty
  const coll = JSON.parse(mdb.prepare("SELECT v FROM state WHERE k='mtg_collection'").get().v);
  const arr = Array.isArray(coll) ? coll : coll.entries;
  const sfidQty = new Map(), byNorm = new Map();
  const metaMap = new Map();
  for (const s of pdb.prepare('SELECT UPPER(c."set")||\'|\'||c.cn k, c.scryfall_id FROM cards c').all()) metaMap.set(s.k, s.scryfall_id);
  for (const e of arr) {
    const id = e.set ? metaMap.get(String(e.set).toUpperCase() + '|' + e.cn) : null;
    if (id) sfidQty.set(id, (sfidQty.get(id) || 0) + e.qty);
    const k = e.norm || norm(e.name);
    byNorm.set(k, (byNorm.get(k) || 0) + e.qty);
  }
  const prices = new Map();
  for (const a of agg) {
    let best = null;
    for (const r of pdb.prepare('SELECT s.last_norm, s.last_foil FROM cards c JOIN series s ON s.uuid=c.uuid WHERE c.name COLLATE NOCASE = ?').all(a.card)) {
      const p = foil ? (r.last_foil ?? r.last_norm) : r.last_norm;
      if (p != null && (best == null || p < best)) best = p;
    }
    prices.set(norm(a.card), best);
  }
  const items = [];
  for (const a of agg) {
    const mrows = metas.get(norm(a.card));
    if (!mrows) continue;
    const key = FMT_LEGALITY[f.code] || f.code.toLowerCase();
    let legal = false;
    try { const lg = JSON.parse(mrows.legalities || 'null'); legal = lg && key in lg ? String(lg[key]).toLowerCase() === 'legal' : (f.code === 'PAU' || f.code === 'PEA') && mrows.rarity === 'common'; } catch { legal = (f.code === 'PAU') && mrows.rarity === 'common'; }
    if (!legal) continue;
    const q = Math.min(4, Math.max(1, Math.round(a.qty / Math.max(1, a.n))));
    let have = 0;
    for (const r of pdb.prepare('SELECT scryfall_id FROM cards WHERE name COLLATE NOCASE = ?').all(a.card)) have += sfidQty.get(r.scryfall_id) || 0;
    if (!have) have = byNorm.get(norm(a.card)) || 0;
    const missing = Math.max(0, q - have);
    if (!missing) continue;
    const unit = prices.get(norm(a.card)) ?? null;
    items.push({ name: a.card, qtyNeeded: q, qtyOwned: have, qtyMissing: missing, unitPrice: unit, totalPrice: unit != null ? +(unit * missing).toFixed(2) : null });
  }
  const total = +items.reduce((s, x) => s + (x.totalPrice || 0), 0).toFixed(2);
  return { f, sources: decks.length, items, total };
}

const cmp = (label, params) => {
  return run('shopping_list', params).then((r) => {
    const t = truth(params);
    ok(`${label} : ok + sources`, r.ok && r.sources === t.sources, `outil=${r.sources} truth=${t.sources} err=${r.error || ''}`);
    ok(`${label} : nMissing`, r.nMissing === t.items.length, `outil=${r.nMissing} truth=${t.items.length}`);
    ok(`${label} : totalEUR exact`, r.totalEUR === t.total, `outil=${r.totalEUR} truth=${t.total}`);
    const tMap = new Map(t.items.map(i => [norm(i.name), i]));
    let bad = [];
    for (const it of r.items) {
      const tt = tMap.get(norm(it.name));
      if (!tt || tt.qtyMissing !== it.qtyMissing || tt.qtyNeeded !== it.qtyNeeded || tt.unitPrice !== it.unitPrice) bad.push(it.name);
    }
    ok(`${label} : chaque item exact (qty/prix)`, bad.length === 0 && r.items.length === t.items.length, `diff=${bad.join(',') || 'aucune'} (${r.items.length} vs ${t.items.length})`);
    ok(`${label} : tri coût desc`, r.items.every((x, i, a) => i === 0 || (a[i - 1].totalPrice ?? -1) >= (x.totalPrice ?? -1)));
  });
};

console.log('=== shopping_list vs vérité terrain ===');
await cmp('PAU Elves (défaut)', { fmt: 'PAU', arch: 'Elves' });
await cmp('Pauper par nom', { fmt: 'Pauper', arch: 'Elves' });
await cmp('PAU sans arch', { fmt: 'PAU', limit_decks: 10 });
await cmp('MO Burn sans side', { fmt: 'modern', arch: 'Burn', includeSide: false, limit_decks: 15 });
await cmp('PAU Elves foil', { fmt: 'PAU', arch: 'Elves', foil: true });
await cmp('PAU Elves plage dates', { fmt: 'PAU', arch: 'Elves', dateFrom: '2026-10-01', dateTo: '2026-12-31' });

console.log('=== cas limites ===');
let r = await run('shopping_list', { fmt: 'BOGUS' });
ok('fmt inconnu -> erreur + hint', r.ok === false && /format inconnu/.test(r.error) && r.hint === undefined, JSON.stringify(r).slice(0, 150));
r = await run('shopping_list', { fmt: 'PAU', arch: 'Nope999' });
ok('arch inconnu -> erreur + archetypes', r.ok === false && Array.isArray(r.hint && r.hint.archetypes), JSON.stringify(r).slice(0, 150));
r = await run('shopping_list', { fmt: 'PAU', limit_decks: 999 });
ok('limit_decks 999 rejeté (max 50)', r.ok === false && /validation/.test(r.error));
r = await run('shopping_list', {});
ok('sans fmt -> validation', r.ok === false && /fmt/.test(r.error), JSON.stringify(r).slice(0, 80));
r = await run('shopping_list', { fmt: 'PAU', arch: 'Elves', limit: 5 });
ok('limit=5 -> 5 items max', r.ok && r.items.length <= 5 && r.nMissing >= r.items.length, `items=${r.items.length} nMissing=${r.nMissing}`);

console.log(`\n===== BATCH6: ${pass} PASS, ${fail} FAIL =====`);
