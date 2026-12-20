import { fileURLToPath } from 'node:url';
// E2E match_add via LLM sur :3996 — enregistre un match, vérifie stats, annule
import { DatabaseSync } from 'node:sqlite';

const BASE = `http://localhost:${process.env.TEST_PORT || 3996}/api/agent`;
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };
const j = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return r.json(); };
const g = async (p) => (await fetch(BASE + p)).json();

const db = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)), { readOnly: true });
const matches = () => { const v = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_matches'").get().v || '[]'); return Array.isArray(v) ? v : (v.matches || []); };

let r = await j('/chat/new', {});
const chatId = r.chat_id;
const ask = async (msg) => j('/chat', { chat_id: chatId, message: msg });
const pending = async () => (await g('/chat?chat_id=' + chatId)).pending;

console.log('=== 1. enregistrer un match via le LLM ===');
const n0 = matches().length;
let b = await ask('Enregistre ce match : aujourd’hui, amical, Pauper, mon deck "[Pauper] - Elves IA" (archétype Elves) contre "Bob" qui jouait Burn. J’ai gagné le toss. Manches : gagné sans mulligan, gagné après 1 mulligan, perdu sans mulligan. Utilise l’outil match_add.');
let p = b.pending || await pending();
ok('pending match_add', !!p && p.tool === 'match_add', JSON.stringify(p && p.tool));
if (p) {
  ok('params corrects (format/deck/adversaire/toss/games)', p.params && String(p.params.format).toLowerCase() === 'pauper' && /Elves/.test(p.params.myDeck || '') && p.params.oppName === 'Bob' && p.params.toss === 1 && Array.isArray(p.params.games) && p.params.games.length === 3, JSON.stringify(p.params).slice(0, 250));
  await j('/confirm', { pending_id: p.id, approved: true });
  const ms = matches();
  ok('match persisté (n+1)', ms.length === n0 + 1, `${n0} -> ${ms.length}`);
  const m = ms.find(x => x.oppName === 'Bob' && /Elves/.test(x.myDeck || ''));
  ok('match trouvé avec bons champs', !!m && m.result === 'V' && m.score === '2-1' && m.type === 'amical' && m.toss === 1 && JSON.stringify(m.mull) === '[0,1,0]', JSON.stringify(m).slice(0, 250));
  globalThis.__mid = m && m.id;

  console.log('=== 2. le LLM voit le match dans ses stats ===');
  b = await ask('Combien de matchs ai-je enregistrés au total, et combien de victoires ?');
  ok('stats lues sans erreur', !b.apiError, b.error || '');
  const expectTotal = n0 + 1;
  ok('total cohérent', b.reply && b.reply.includes(String(expectTotal)), `attendu ${expectTotal} dans: ${String(b.reply).slice(0, 120)}`);

  console.log('=== 3. undo du match via le LLM ===');
  b = await ask('Annule la dernière action.');
  p = b.pending || await pending();
  ok('pending undo_last', !!p && p.tool === 'undo_last', JSON.stringify(p && p.tool));
  if (p) {
    await j('/confirm', { pending_id: p.id, approved: true });
    ok('match supprimé par undo', matches().length === n0 && !matches().some(x => x.id === globalThis.__mid), `n=${matches().length} attendu=${n0}`);
  }
}

console.log('=== 4. match nul + date explicite ===');
b = await ask('Enregistre un autre match daté du 2026-12-10, tournoi, format EDH, deck "Yoshi Kraum" contre "Yuu" (Lady Octopus), toss perdu, 2 manches perdues 0-2. Outil match_add.');
p = b.pending || await pending();
ok('pending match_add 2', !!p && p.tool === 'match_add', JSON.stringify(p && p.tool));
if (p) {
  ok('date/type/toss/games transmis', p.params && p.params.date === '2026-12-10' && p.params.type === 'tournoi' && p.params.toss === 0 && p.params.games.length === 2, JSON.stringify(p.params).slice(0, 200));
  await j('/confirm', { pending_id: p.id, approved: true });
  const m = matches().find(x => x.date === '2026-12-10' && x.oppName === 'Yuu');
  ok('match D 0-2 persisté', !!m && m.result === 'D' && m.score === '0-2', JSON.stringify(m).slice(0, 200));
  b = await ask('Annule la dernière action.');
  p = b.pending || await pending();
  if (p && p.tool === 'undo_last') await j('/confirm', { pending_id: p.id, approved: true });
  ok('match 2 supprimé par undo', !matches().some(x => x.date === '2026-12-10' && x.oppName === 'Yuu'));
}

await j('/chat/delete', { chat_id: chatId });
console.log(`\n===== E2E-MATCH: ${pass} PASS, ${fail} FAIL =====`);
