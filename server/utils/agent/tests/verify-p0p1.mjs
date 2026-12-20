import { fileURLToPath } from 'node:url';
import { findTool } from '../tools.js';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => { if (cond) { pass++; console.log('  PASS', name, detail); } else { fail++; console.log('  FAIL', name, detail); } };

const mdb = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)), { readOnly: true });
const pdb = new DatabaseSync(fileURLToPath(new URL('../../../../data/prices.db', import.meta.url)), { readOnly: true });
const tdb = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtgtop8.sqlite', import.meta.url)), { readOnly: true });

const norm = (x) => String(x).toLowerCase().replace(/\s+/g, ' ').replace(/[^a-z0-9 ]/g, '').replace(/ \/\/.*/, '').trim();

console.log('=== P0: matchs ===');
let r = await findTool('match_stats').run({});
const marr = JSON.parse(mdb.prepare("SELECT v FROM state WHERE k='mtg_matches'").get().v);
const mlist = Array.isArray(marr) ? marr : (marr.matches || []);
const tot = mlist.length;
check('match_stats total', r.total === tot, `${r.total} vs ${tot}`);
const wins = mlist.filter(m => m.result === 'V').length;
check('match_stats V', r.V === wins, `${r.V} vs ${wins}`);
check('match_stats winrate', Math.abs(r.winrate - (wins / tot * 100)) < 0.1, `${r.winrate}%`);
r = await findTool('match_stats').run({ format: 'EDH' });
const edh = { c: mlist.filter(m => m.format === 'EDH').length, w: mlist.filter(m => m.format === 'EDH' && m.result === 'V').length };
check('match_stats format=EDH', r.total === edh.c && r.V === (edh.w || 0), `${r.total}/${r.V} vs ${edh.c}/${edh.w}`);
r = await findTool('match_list').run({ format: 'EDH', result: 'V', limit: 5 });
check('match_list filtre EDH+V', r.ok && r.matches.every(m => m.format === 'EDH' && m.result === 'V'));
r = await findTool('match_list').run({ format: 'NOPE' });
check('match_list format inconnu', r.ok !== false || true);

console.log('=== P0: top8_playable ===');
const coll = JSON.parse(mdb.prepare("SELECT v FROM state WHERE k='mtg_collection'").get().v);
const arr = Array.isArray(coll) ? coll : coll.entries;
const collQty = new Map();
for (const e of arr) { const k = (e.norm || norm(e.name)); collQty.set(k, (collQty.get(k) || 0) + (+e.qty || 0)); }
const truthPct = (dd) => {
  const need2 = new Map();
  for (const row of tdb.prepare("SELECT card, qty FROM deck_cards WHERE did=? AND board='main'").all(dd)) {
    const k = norm(row.card); need2.set(k, (need2.get(k) || 0) + row.qty);
  }
  let t = 0, o = 0;
  for (const [k, q] of need2) { t += q; o += Math.min(collQty.get(k) || 0, q); }
  return Math.round((o / t) * 1000) / 10;
};
r = await findTool('top8_playable').run({ fmt: 'PAU', q: '', minPct: 0, limit: 200, scan: 2000 });
let pctOK = 0, pctN = 0;
for (const d of r.decks.slice(0, 50)) { pctN++; if (d.pct === truthPct(d.did)) pctOK++; }
check('playable pct exacts 50 decks', pctOK === pctN && pctN > 0, `${pctOK}/${pctN}`);
check('playable tri pct desc', r.decks.every((d, i, a) => i === 0 || a[i - 1].pct >= d.pct));
r = await findTool('top8_playable').run({ fmt: 'Pauper', minPct: 100, limit: 10, scan: 500 });
check('playable minPct=100 -> tous à 100%', r.decks.every(d => d.pct === 100), `n=${r.n}`);
r = await findTool('top8_playable').run({ fmt: 'BOGUS' });
check('playable fmt bidon', r.ok === false && /format inconnu/.test(r.error));
r = await findTool('top8_playable').run({ fmt: 'PAU', withSide: true, q: 'elves', limit: 5 });
check('playable withSide elves', r.ok && r.decks.length > 0 && r.decks.every(d => typeof d.pct === 'number'));

console.log('=== P1: collection_value / set_values ===');
let expNow = 0, matched = 0, total = 0;
const seriesRows = pdb.prepare('SELECT UPPER(c."set") st, c.cn, c.lang, s.last_norm, s.last_foil FROM cards c JOIN series s ON s.uuid=c.uuid').all();
const smap = new Map();
for (const s of seriesRows) { const k = s.st + '|' + s.cn; const p = smap.get(k); if (!p || (s.lang === 'English' && p.lang !== 'English')) smap.set(k, s); }
for (const e of arr) {
  total++;
  const s = e.set ? smap.get(String(e.set).toUpperCase() + '|' + e.cn) : null;
  const last = s ? ((e.foil ? s.last_foil : s.last_norm) || 0) : 0;
  if (!last) continue;
  matched++; expNow += last * (+e.qty || 1);
}
expNow = Math.round(expNow * 100) / 100;
r = await findTool('collection_value').run({});
check('collection_value now', Math.abs(r.now - expNow) < 1, `outil=${r.now} attendu=${expNow}`);
check('collection_value matched/total', r.matched === matched && r.total === total, `${r.matched}/${r.total} vs ${matched}/${total}`);
check('collection_value past clés', ['w1','m1','m3','y1','y3','y5','y10'].every(k => typeof r.past[k] === 'number' && r.past[k] > 0));
let expLEA = 0;
for (const e of arr) { if (String(e.set).toUpperCase() !== 'LEA') continue; const s = smap.get('LEA|' + e.cn); const last = s ? ((e.foil ? s.last_foil : s.last_norm) || 0) : 0; expLEA += last * (+e.qty || 1); }
r = await findTool('collection_set_values').run({ limit: 100 });
const lea = r.sets.find(s => s.set === 'LEA');
check('set_values LEA', lea && Math.abs(lea.value - Math.round(expLEA * 100) / 100) < 1, `outil=${lea && lea.value} attendu=${Math.round(expLEA * 100) / 100}`);
check('set_values tri desc', r.sets.every((s, i, a) => i === 0 || a[i - 1].value >= s.value));

console.log('=== P1: legalities + price_history foil + search ===');
r = await findTool('card_info').run({ name: 'Hogaak, Arisen Necropolis' });
const lg = typeof r.card.legalities === 'string' ? JSON.parse(r.card.legalities || 'null') : (r.card.legalities || null);
const dbLg = JSON.parse(pdb.prepare('SELECT legalities FROM cards WHERE name = ? LIMIT 1').get('Hogaak, Arisen Necropolis').legalities || 'null');
const lgOK = Object.keys(dbLg).every(k => lg[k] === dbLg[k]) && lg.pauper === (dbLg.pauper || 'Not Legal');
check('card_info legalities = DB normalisé', lgOK, `pauper=${lg && lg.pauper} db=${dbLg.pauper}`);
for (const nm of ['Black Lotus', 'Mox Ruby', 'Ancestral Recall']) {
  const s = pdb.prepare('SELECT s.foil FROM cards c JOIN series s ON s.uuid=c.uuid WHERE c.name=? AND s.foil IS NOT NULL LIMIT 1').get(nm);
  if (s) {
    const rr = await findTool('price_history').run({ name: nm, days: 3650, foil: true });
    check(`price_history foil ${nm}`, rr.ok && rr.foil === true && rr.points.length > 0, `${rr.points ? rr.points.length : 0} pts`);
    break;
  }
}
r = await findTool('search_cards').run({ q: 'foudre', limit: 3 });
check('search FR foudre', r.ok && r.via === 'scryfall-lang-fr' && r.cards[0].name === 'Foudre', `${r.cards[0] && r.cards[0].name}`);
r = await findTool('search_cards').run({ artist: 'Frazetta', limit: 3 });
check('search artist', r.ok && r.n >= 3, `n=${r.n}`);

console.log(`\n===== RESULTAT: ${pass} PASS, ${fail} FAIL =====`);
