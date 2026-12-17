import { fileURLToPath } from 'node:url';
// E2E adversarial match_add sur :3996 — refus, chaîne undo cross-outils, demande ambiguë
import { DatabaseSync } from 'node:sqlite';

const BASE = `http://localhost:${process.env.TEST_PORT || 3996}/api/agent`;
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };
const j = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return r.json(); };
const g = async (p) => (await fetch(BASE + p)).json();

const db = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)), { readOnly: true });
const matches = () => { const v = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_matches'").get().v || '[]'); return Array.isArray(v) ? v : (v.matches || []); };
const collQty = () => { const v = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_collection'").get().v); const a = Array.isArray(v) ? v : v.entries; return a.filter(e => (e.norm || '') === 'lightning bolt').reduce((x, e) => x + e.qty, 0); };

let r = await j('/chat/new', {});
const chatId = r.chat_id;
const ask = async (msg) => j('/chat', { chat_id: chatId, message: msg });
const pending = async () => (await g('/chat?chat_id=' + chatId)).pending;

console.log('=== 1. refus de confirmation match_add ===');
const n0 = matches().length;
let b = await ask('Enregistre un match : aujourd’hui, pauper, Elves vs Burn, gagné 2-0, toss gagné, manches gagnées sans mulligan. Utilise match_add.');
let p = b.pending || await pending();
ok('pending match_add', !!p && p.tool === 'match_add', JSON.stringify(p && p.tool));
if (p) {
  await j('/confirm', { pending_id: p.id, approved: false });
  ok('refus -> aucun match ajouté', matches().length === n0, `${n0} -> ${matches().length}`);
}

console.log('=== 2. chaîne undo cross-outils : match_add puis collection_add, undo x2 ===');
b = await ask('Enregistre un match : aujourd’hui, modern, Burn vs Tron, perdu 1-2 (manches : gagné, perdu, perdu). match_add.');
p = b.pending || await pending();
ok('pending match_add 2', !!p && p.tool === 'match_add');
if (p) await j('/confirm', { pending_id: p.id, approved: true });
const n1 = matches().length;
ok('match ajouté', n1 === n0 + 1, `${n0} -> ${n1}`);
const mid = matches().find(m => String(m.format).toLowerCase() === 'modern' && m.result === 'D' && m.score === '1-2');
ok('match 1-2 D trouvé', !!mid, JSON.stringify(mid).slice(0, 150));

const q0 = collQty();
b = await ask('Ajoute 1x Lightning Bolt LEA 232 anglais NM non foil non signée via collection_add.');
p = b.pending || await pending();
ok('pending collection_add', !!p && p.tool === 'collection_add');
if (p) await j('/confirm', { pending_id: p.id, approved: true });
ok('collection +1', collQty() === q0 + 1, `${q0} -> ${collQty()}`);

b = await ask('Annule la dernière action.');
p = b.pending || await pending();
ok('undo #1 (undo_last)', !!p && p.tool === 'undo_last');
if (p) await j('/confirm', { pending_id: p.id, approved: true });
ok('undo #1 -> collection restaurée', collQty() === q0, `${collQty()} vs ${q0}`);
ok('undo #1 -> match toujours là', matches().length === n1);

b = await ask('Annule encore la dernière action.');
p = b.pending || await pending();
ok('undo #2 (undo_last)', !!p && p.tool === 'undo_last');
if (p) await j('/confirm', { pending_id: p.id, approved: true });
ok('undo #2 -> match supprimé', matches().length === n0, `${matches().length} vs ${n0}`);

console.log('=== 3. demande ambiguë (pas de format ni de score précis) ===');
b = await ask('J’ai joué contre Alice, j’ai gagné. Enregistre le match.');
ok('pas d’erreur API', !b.apiError, b.error || '');
p = b.pending || await pending();
ok('pending match_add malgré le manque d’infos', !!p && p.tool === 'match_add', JSON.stringify(p && { tool: p.tool, params: p.params }));
if (p) {
  const g2 = p.params.games || [];
  ok('games déduit (victoire)', g2.length >= 1 && g2.every(g => g.won === true), JSON.stringify(g2));
  await j('/confirm', { pending_id: p.id, approved: true });
  const m = matches().find(x => x.oppName === 'Alice');
  ok('match Alice persisté V', !!m && m.result === 'V', JSON.stringify(m).slice(0, 150));
  b = await ask('Annule la dernière action.');
  p = b.pending || await pending();
  if (p && p.tool === 'undo_last') await j('/confirm', { pending_id: p.id, approved: true });
  ok('match Alice supprimé par undo', !matches().some(x => x.oppName === 'Alice'));
}

await j('/chat/delete', { chat_id: chatId });
console.log(`\n===== E2E-MATCH2: ${pass} PASS, ${fail} FAIL =====`);
