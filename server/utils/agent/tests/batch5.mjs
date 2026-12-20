import { fileURLToPath } from 'node:url';
// Batterie 5 : match_add cas avancés — snapshot mtg_matches + mtg_collection
import { findTool, applyUndo } from '../tools.js';
import { validateParams } from '../validate.js';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; } else { fail++; console.log('  FAIL', n, d); } };

const db = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)));
const snap = {};
for (const k of ['mtg_matches', 'mtg_collection']) {
  const row = db.prepare('SELECT v FROM state WHERE k=?').get(k);
  snap[k] = row ? row.v : null;
}
const restore = () => {
  for (const k of Object.keys(snap)) {
    if (snap[k] === null) db.prepare('DELETE FROM state WHERE k=?').run(k);
    else db.prepare('INSERT INTO state (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, snap[k]);
  }
};
process.on('exit', restore);

const run = (name, params) => {
  const t = findTool(name);
  const v = validateParams(t.parameters, params);
  if (!v.ok) return { ok: false, error: 'validation: ' + v.errors.join('; ') };
  return t.run(v.value);
};
const matches = () => { const v = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_matches'").get().v || '[]'); return Array.isArray(v) ? v : (v.matches || []); };

console.log('=== match_add : max manches (30) ===');
let r = await run('match_add', { format: 'PAU', games: Array.from({ length: 30 }, (_, i) => ({ won: i < 20, mull: i % 8 })) });
ok('30 manches accepté', r.ok && r.match.games.length === 30, JSON.stringify(r).slice(0, 80));
ok('score 20-10 V', r.match.result === 'V' && r.match.score === '20-10', `${r.match.result} ${r.match.score}`);
ok('mull 0-7 respecté', r.match.mull.every(m => m >= 0 && m <= 7), JSON.stringify(r.match.mull.slice(0, 10)));
const m30 = r.match.id;

console.log('=== match_add : injection / chaînes longues ===');
r = await run('match_add', { format: "x'; DROP TABLE s;--", oppName: "x' OR 1=1 --", myDeck: 'A'.repeat(500), games: [{ won: true }] });
ok('chaînes longues rejetées (maxLength)', r.ok === false && /validation/.test(r.error), JSON.stringify(r).slice(0, 120));
r = await run('match_add', { format: "x'; DROP TABLE s;--", oppName: "x' OR 1=1 --", games: [{ won: true }] });
ok('injection stockée telle quelle (JSON state, pas de SQL)', r.ok && matches().some(m => m.oppName === "x' OR 1=1 --" && m.format === "x'; DROP TABLE s;--"), JSON.stringify(r.match && { f: r.match.format, o: r.match.oppName }));
ok('table state intacte', db.prepare("SELECT COUNT(*) c FROM state WHERE k='mtg_matches'").get().c === 1);

console.log('=== match_add : match nul 1-1, 2-2 ===');
r = run('match_add', { format: 'MO', games: [{ won: true, mull: 0 }, { won: false, mull: 0 }] });
ok('1-1 -> N', r.match.result === 'N' && r.match.score === '1-1', `${r.match.result} ${r.match.score}`);

console.log('=== match_stats filtre format reflète les matchs de test ===');
let s = await run('match_stats', { format: 'PAU' });
const pau = matches().filter(m => String(m.format).toLowerCase() === 'pau');
ok('stats PAU total = matchs PAU', s.total === pau.length, `${s.total} vs ${pau.length}`);
ok('stats PAU V cohérent', s.V === pau.filter(m => m.result === 'V').length);

console.log('=== chaîne undo multi-outils (match_add + collection_add) ===');
const nM = matches().length;
let c = await run('collection_add', { cards: [{ name: 'Lightning Bolt', qty: 1, set: 'lea', cn: '232' }] });
ok('collection_add ok', c.ok === true, JSON.stringify(c).slice(0, 80));
// simule l'audit comme loop.js : match_add d'abord, puis collection_add
// undo #1 -> collection_add, undo #2 -> match_add (30 manches)
applyUndo(c.undo); // collection_add annul
r = run('match_add', { format: 'VI', myDeck: 'TEST chain', games: [{ won: true, mull: 0 }] });
ok('match_add chain ok', r.ok, JSON.stringify(r).slice(0, 80));
applyUndo(r.undo);
ok('match_add annul -> retour à nM', matches().length === nM, `${matches().length} vs ${nM}`);

console.log('=== id unique / croissant ===');
const ids = matches().map(m => +m.id);
ok('ids numériques uniques', new Set(ids).size === ids.length);

console.log('=== undo_last (outil) sur audit réel ===');
// on rejoue via store.audit pour simuler le flux réel
import('../store.js').then(async (store) => {
  const n0 = matches().length;
  const r1 = run('match_add', { format: 'LE', myDeck: 'TEST audit undo', games: [{ won: true, mull: 0 }] });
  store.audit({ tool: 'match_add', params: { format: 'LE' }, decision: 'approved', result: 'ok', undo: r1.undo });
  const u = await run('undo_last', {});
  ok('undo_last exécute match_remove', u.ok && matches().length === n0, JSON.stringify(u).slice(0, 120));
  restore();
  console.log(`\n===== BATCH5: ${pass} PASS, ${fail} FAIL =====`);
});
