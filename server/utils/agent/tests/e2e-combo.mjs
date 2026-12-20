import { fileURLToPath } from 'node:url';
// E2E combiné : analyse archétype + shopping_list + build_deck + match_add + undo x2, dans un même chat
import { DatabaseSync } from 'node:sqlite';

const BASE = `http://localhost:${process.env.TEST_PORT || 3996}/api/agent`;
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };
const j = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return r.json(); };
const g = async (p) => (await fetch(BASE + p)).json();

const db = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)), { readOnly: true });
const matches = () => JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_matches'").get().v).length;
const decks = () => JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_decks'").get().v || '[]');

const r0 = await j('/chat/new', {});
const id = r0.chat_id;
const ask = async (m) => j('/chat', { chat_id: id, message: m });
const pend = async () => (await g('/chat?chat_id=' + id)).pending;

const nM0 = matches(), nD0 = decks().length;

let r = await ask("Analyse l'archétype Elves en Pauper (top cartes) puis dis-moi ce que je dois acheter et à quel prix (shopping_list).");
ok('étape 1 analyse+shopping sans erreur', !r.apiError, r.error || '');
ok('réponse mentionne un total en €', /€/.test(r.reply || ''), String(r.reply).slice(0, 120));

r = await ask("Maintenant construis-moi le deck Elves pauper complet et enregistre-le sous '[TEST] combo IA' (build_deck, owned_only false).");
let p = r.pending || await pend();
ok('pending build_deck', !!p && p.tool === 'build_deck', JSON.stringify(p && p.tool));
if (p) await j('/confirm', { pending_id: p.id, approved: true });
ok('deck créé', decks().length === nD0 + 1, `${nD0} -> ${decks().length}`);
ok('deck nommé [TEST] combo IA', decks().some(d => /TEST.*combo IA/i.test(d.name)));

r = await ask("J'ai joué ce deck contre Bob (Burn) aujourd'hui, j'ai gagné 2-1 (manches: win, win, loss, 0 mulligan chacune), toss gagné. Enregistre le match (match_add).");
p = r.pending || await pend();
ok('pending match_add', !!p && p.tool === 'match_add', JSON.stringify(p && p.tool));
if (p) await j('/confirm', { pending_id: p.id, approved: true });
ok('match créé', matches() === nM0 + 1, `${nM0} -> ${matches()}`);

r = await ask('Annule la dernière action.'); p = r.pending || await pend();
ok('undo 1 = undo_last', !!p && p.tool === 'undo_last');
if (p && p.tool === 'undo_last') await j('/confirm', { pending_id: p.id, approved: true });
ok('undo 1 -> match supprimé', matches() === nM0, `${matches()} vs ${nM0}`);

r = await ask('Annule encore.'); p = r.pending || await pend();
ok('undo 2 = undo_last', !!p && p.tool === 'undo_last');
if (p && p.tool === 'undo_last') await j('/confirm', { pending_id: p.id, approved: true });
ok('undo 2 -> deck supprimé', decks().length === nD0, `${decks().length} vs ${nD0}`);

r = await ask('Combien de matchs j\'ai au total maintenant ?');
ok('stats cohérentes après undo', !r.apiError && String(r.reply || '').includes(String(nM0)), String(r.reply).slice(0, 80));

await j('/chat/delete', { chat_id: id });
console.log(`\n===== E2E-COMBO: ${pass} PASS, ${fail} FAIL =====`);
