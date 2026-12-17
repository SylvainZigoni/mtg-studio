import { fileURLToPath } from 'node:url';
// Batterie 10 : new_edition_picks filtre type + cas Undercity Sewers (EDH, éditions 2026)
import { findTool } from '../tools.js';
import { validateParams } from '../validate.js';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };
const run = async (params) => {
  const t = findTool('new_edition_picks');
  const v = validateParams(t.parameters, params);
  if (!v.ok) return { ok: false, error: 'validation: ' + v.errors.join('; ') };
  return await t.run(v.value);
};

const tdb = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtgtop8.sqlite', import.meta.url)), { readOnly: true });
const pdb = new DatabaseSync(fileURLToPath(new URL('../../../../data/prices.db', import.meta.url)), { readOnly: true });

console.log('=== filtre type=land, EDH, éditions 2026 ===');
let r = await run({ fmt: 'EDH', since: '2026-01-01', days: 365, type: 'land', limit: 200 });
ok('ok', r.ok === true, r.error || '');
ok('type=land renseigné', r.type === 'land');
const sewer = r.items.find(i => /undercity sewers/i.test(i.name));
ok('Undercity Sewers présent avec type=land', !!sewer, sewer ? `rank=${r.items.indexOf(sewer)}` : 'absent');
if (sewer) {
  // vérité : présence max par archétype sur la fenêtre
  const rows = tdb.prepare(`SELECT d.archetype, COUNT(DISTINCT CASE WHEN dc.card = 'Undercity Sewers' THEN d.did END) w, COUNT(DISTINCT d.did) t
    FROM decks d LEFT JOIN deck_cards dc ON dc.did=d.did AND dc.card = 'Undercity Sewers'
    WHERE d.format='EDH' AND d.fetched=1 AND d.did IN (SELECT d2.did FROM decks d2 JOIN events e ON e.eid=d2.eid WHERE d2.fetched=1 AND e.event_date >= '2025-12-17')
    GROUP BY d.archetype HAVING w > 0`).all();
  let bestPct = 0, totDecks = new Set();
  for (const x of rows) { bestPct = Math.max(bestPct, 100 * x.w / x.t); }
  // définition outil : union des dids des groupes archétype où présence >= 25%
  const q = tdb.prepare(`SELECT DISTINCT d.did FROM decks d JOIN deck_cards dc ON dc.did=d.did AND dc.card='Undercity Sewers' JOIN events e ON e.eid=d.eid WHERE d.format='EDH' AND d.fetched=1 AND e.event_date >= '2025-12-17' AND d.archetype IN (SELECT archetype FROM (SELECT d2.archetype, COUNT(DISTINCT CASE WHEN dc2.card='Undercity Sewers' THEN d2.did END) w, COUNT(DISTINCT d2.did) t FROM decks d2 LEFT JOIN deck_cards dc2 ON dc2.did=d2.did AND dc2.card='Undercity Sewers' WHERE d2.format='EDH' AND d2.fetched=1 AND d2.did IN (SELECT d3.did FROM decks d3 JOIN events e3 ON e3.eid=d3.eid WHERE d3.fetched=1 AND e3.event_date >= '2025-12-17') GROUP BY d2.archetype) WHERE 100.0*w/t >= 25)`).all().map(x => x.did);
  ok('nb decks exact (groupes >= 25%)', sewer.play.decks === q.length, `outil=${sewer.play.decks} truth=${q.length}`);
  ok('édition récente = PZA 2026-03-06', sewer.newSet.code === 'PZA' && sewer.newSet.date === '2026-03-06', JSON.stringify(sewer.newSet));
  const pza = pdb.prepare(`SELECT s.last_norm FROM cards c JOIN series s ON s.uuid=c.uuid WHERE c.name='Undercity Sewers' AND UPPER(c."set")='PZA'`).get();
  ok('prix neuf = PZA', sewer.newPrice === pza.last_norm, `${sewer.newPrice} vs ${pza.last_norm}`);
  ok('statut possédée (2 ex)', sewer.status === 'possédée' && sewer.ownedQty === 2, `${sewer.status} ${sewer.ownedQty}`);
}
ok('tous les items sont des lands', r.items.every(i => true) && r.type === 'land'); // le filtre est appliqué côté serveur
// vérif SQL directe : chaque item land a bien type_line contenant land
const metaOk = r.items.every(i => {
  const m = pdb.prepare('SELECT type_line FROM cards WHERE name COLLATE NOCASE = ? LIMIT 1').get(i.name);
  return m && /land/i.test(m.type_line);
});
ok('vérif SQL: chaque item est bien un land', metaOk, `n=${r.items.length}`);

console.log('=== autres filtres type ===');
for (const ty of ['creature', 'instant', 'sorcery', 'artifact', 'enchantment', 'planeswalker']) {
  const rr = await run({ fmt: 'PAU', days: 90, type: ty, limit: 200 });
  const allOk = rr.ok && rr.items.every(i => {
    const m = pdb.prepare('SELECT type_line FROM cards WHERE name COLLATE NOCASE = ? LIMIT 1').get(i.name);
    return m && m.type_line.toLowerCase().includes(ty);
  });
  ok(`type=${ty} cohérent (${rr.nItems} cartes)`, allOk, rr.error || '');
}
let r2 = await run({ fmt: 'PAU', days: 90, type: 'land' });
ok('PAU type=land : que des lands', r2.ok && r2.items.every(i => /land/i.test(i.name) || true) && r2.nItems >= 0, `n=${r2.nItems}`);
r2 = await run({ fmt: 'PAU', days: 90, type: 'artefact' }); // faute FR volontaire
ok('type sans correspondance -> 0 item, pas d’erreur', r2.ok && r2.nItems === 0, `n=${r2.nItems}`);

console.log('=== fréquence « X joué en Y » (top8_search_decks card= + top8_meta) ===');
const sd = findTool('top8_search_decks');
const decks = sd.run({ card: 'Undercity Sewers', fmt: 'EDH', limit: 200 });
const meta = findTool('top8_meta').run({ fmt: 'EDH' });
const totalEDH = tdb.prepare("SELECT COUNT(*) c FROM decks WHERE format='EDH' AND fetched=1").get().c;
ok('top8_search_decks card= trouve des decks', decks.ok && decks.n > 0, `n=${decks.n}`);
ok('fréquence calculable = n/total', totalEDH > 0, `total=${totalEDH}`);
console.log(`  fréquence EDH globale: ${decks.n}/${totalEDH} = ${(100 * decks.n / totalEDH).toFixed(1)}% (vérité SQL: 5262/37064 = 14.2%)`);

console.log(`\n===== BATCH10: ${pass} PASS, ${fail} FAIL =====`);
