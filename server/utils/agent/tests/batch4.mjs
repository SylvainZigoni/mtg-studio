import { fileURLToPath } from 'node:url';
// Batterie 4 : outil write match_add + undo + cohérence match_stats/match_list (snapshot mtg_matches)
import { findTool, applyUndo } from '../tools.js';
import { validateParams } from '../validate.js';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; } else { fail++; console.log('  FAIL', n, d); } };

const db = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)));
const row = db.prepare("SELECT v FROM state WHERE k='mtg_matches'").get();
const snap = row ? row.v : null;
const restore = () => {
  if (snap === null) db.prepare("DELETE FROM state WHERE k='mtg_matches'").run();
  else db.prepare("INSERT INTO state (k,v) VALUES ('mtg_matches',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(snap);
};
process.on('exit', restore);

const run = (name, params) => {
  const t = findTool(name);
  const v = validateParams(t.parameters, params);
  if (!v.ok) return { ok: false, error: 'validation: ' + v.errors.join('; ') };
  return t.run(v.value);
};
const matches = () => { const v = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_matches'").get().v || '[]'); return Array.isArray(v) ? v : (v.matches || []); };

console.log('=== match_add : cas nominaux ===');
const n0 = matches().length;
let r = run('match_add', { format: 'PAU', myDeck: 'TEST deck', myArch: 'Elves', oppName: 'TEST opp', oppArch: 'Burn', toss: 1, games: [{ won: true, mull: 0 }, { won: true, mull: 1 }, { won: false, mull: 0 }] });
ok('match_add ok', r.ok && r.match, JSON.stringify(r).slice(0, 150));
ok('result V score 2-1', r.match && r.match.result === 'V' && r.match.score === '2-1', r.match && `${r.match.result} ${r.match.score}`);
ok('mull conservé', r.match && JSON.stringify(r.match.mull) === '[0,1,0]', JSON.stringify(r.match && r.match.mull));
ok('défauts date=aujourd’hui, type=amical, toss=1', r.match && r.match.type === 'amical' && r.match.toss === 1 && /^\d{4}-\d{2}-\d{2}$/.test(r.match.date), JSON.stringify(r.match && { date: r.match.date, type: r.match.type, toss: r.match.toss }));
ok('persisté (n+1)', matches().length === n0 + 1);
const mid = r.match.id;

r = run('match_add', { date: '2026-12-15', type: 'tournoi', format: 'EDH', myDeck: 'Yoshi Kraum', oppName: 'Yuu', toss: 0, games: [{ won: false, mull: 2 }, { won: true, mull: 0 }] });
ok('défaite -> D 1-1? non: 1-1 = N', r.match && r.match.result === 'N' && r.match.score === '1-1', r.match && `${r.match.result} ${r.match.score}`);
ok('date/type/toss=0 respectés', r.match && r.match.date === '2026-12-15' && r.match.type === 'tournoi' && r.match.toss === 0);

r = run('match_add', { format: 'MO', games: [{ won: false, mull: 0 }] });
ok('défaite nette -> D 0-1', r.match && r.match.result === 'D' && r.match.score === '0-1', r.match && `${r.match.result} ${r.match.score}`);
ok('champs vides -> ""', r.match && r.match.myDeck === '' && r.match.oppName === '');

console.log('=== match_add : cas limites / validation ===');
r = run('match_add', { games: [] });
ok('games vide rejeté', r.ok === false, JSON.stringify(r).slice(0, 80));
r = run('match_add', { games: [{ won: true }] });
ok('games sans mull -> mull 0', r.ok && r.match.games[0].mull === 0, JSON.stringify(r.match && r.match.games));
r = run('match_add', { date: '15/12/2026', games: [{ won: true }] });
ok('date invalide -> ok:false', r.ok === false && /date invalide/.test(r.error), JSON.stringify(r).slice(0, 100));
r = run('match_add', { games: [{ won: true, mull: 99 }] });
ok('mull 99 rejeté par validation (max 7)', r.ok === false && /validation/.test(r.error), JSON.stringify(r).slice(0, 100));
r = run('match_add', { type: 'ranked', games: [{ won: true }] });
ok('type invalide rejeté par validation', r.ok === false && /validation/.test(r.error), JSON.stringify(r).slice(0, 80));
r = run('match_add', { toss: 2, games: [{ won: true }] });
ok('toss=2 rejeté', r.ok === false && /validation/.test(r.error));
r = run('match_add', { games: Array.from({ length: 31 }, () => ({ won: true })) });
ok('31 manches rejeté', r.ok === false && /validation/.test(r.error), JSON.stringify(r).slice(0, 80));
r = run('match_add', { games: [{ won: true, mull: -3 }] });
ok('mull négatif rejeté par validation', r.ok === false && /validation/.test(r.error));
r = run('match_add', {});
ok('sans games -> validation', r.ok === false && /games/.test(r.error), JSON.stringify(r).slice(0, 80));

console.log('=== cohérence match_stats / match_list ===');
let s = run('match_stats', {});
ok('stats total = n0+4 (3 manches + games-sans-mull)', s.total === n0 + 4, `${s.total} vs ${n0 + 4}`);
ok('stats V = V0+1', s.V === matches().filter(m => m.result === 'V').length);
let l = run('match_list', { format: 'PAU', limit: 5 });
ok('match_list retrouve le match PAU', l.ok && l.matches.some(m => m.id === mid && m.myDeck === 'TEST deck'), JSON.stringify(l.matches && l.matches[0]).slice(0, 120));
l = run('match_list', { result: 'N', limit: 200 });
ok('match_list filtre N', l.ok && l.matches.every(m => m.result === 'N') && l.matches.length >= 1);

console.log('=== undo match_remove + chaîne undo_last ===');
r = run('match_add', { format: 'LE', myDeck: 'TEST undo', games: [{ won: true, mull: 0 }, { won: true, mull: 0 }] });
ok('match undo ok', r.ok && r.match.result === 'V', JSON.stringify(r).slice(0, 80));
const nBefore = matches().length;
applyUndo(r.undo);
ok('applyUndo match_remove supprime', matches().length === nBefore - 1 && !matches().some(m => m.id === r.match.id));

// undo_last (outil) doit cibler le dernier match_add
r = run('match_add', { format: 'LE', myDeck: 'TEST undo2', games: [{ won: false, mull: 0 }] });
const u = run('undo_last', {}); // sans audit récent ciblé, ne doit pas toucher aux matchs
ok('undo_last sans audit ne supprime rien', matches().length === nBefore, `n=${matches().length} attendu=${nBefore}`);
applyUndo(r.undo);

restore();
console.log(`\n===== BATCH4: ${pass} PASS, ${fail} FAIL =====`);
