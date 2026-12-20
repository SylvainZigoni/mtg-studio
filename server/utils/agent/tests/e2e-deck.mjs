import { fileURLToPath } from 'node:url';
// E2E orienté decks : analyse archétype + build_deck owned_only + build_deck complet, via LLM sur :3996
import { DatabaseSync } from 'node:sqlite';

const BASE = `http://localhost:${process.env.TEST_PORT || 3996}/api/agent`;
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };
const j = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return r.json(); };
const g = async (p) => (await fetch(BASE + p)).json();

const db = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)), { readOnly: true });
const decks = () => JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_decks'").get().v || '[]');

let r = await j('/chat/new', {});
const chatId = r.chat_id;

const ask = async (msg) => {
  const r = await j('/chat', { chat_id: chatId, message: msg });
  return r.body || r;
};
const getPending = async () => {
  const c = await g('/chat?chat_id=' + chatId);
  return c.body.pending;
};

console.log('=== 1. analyse archétype Elves pauper (outil top8_arch_cards attendu) ===');
let b = await ask('Donne-moi les cartes les plus jouées dans les decks Elves en Pauper sur MTGTop8 (avec quantités moyennes).');
ok('réponse sans erreur', !b.apiError, b.error || '');
ok('réponse mentionne des cartes (Priest of Titania / Llanowar Elves…)', /Priest of Titania|Llanowar Elves|Quirion Ranger|Lead the Stampede/i.test(b.reply || ''), String(b.reply).slice(0, 150));

console.log('=== 2. build_deck owned_only (avec mes cartes) ===');
b = await ask('Construis-moi un deck Elves en Pauper avec uniquement les cartes de ma collection, enregistre-le sous le nom "[TEST] Elves owned IA".');
let p = b.pending || await getPending();
ok('build_deck en pending', !!p && p.tool === 'build_deck', JSON.stringify(p && p.tool));
if (p) {
  ok('param owned_only=true', p.params && p.params.owned_only === true, JSON.stringify(p.params));
  ok('nom demandé transmis', p.params && /TEST.*Elves/i.test(p.params.name || ''), p.params && p.params.name);
  const before = decks().length;
  r = await j('/confirm', { pending_id: p.id, approved: true });
  const after = decks();
  ok('deck créé', after.length === before + 1, `${before} -> ${after.length}`);
  const nd = after.find(d => /TEST.*Elves/i.test(d.name));
  ok('deck trouvé avec le bon nom', !!nd, nd && nd.name);
  if (nd) {
    const main = (nd.list || []).filter(c => !c.side && !c.maybe);
    const tot = main.reduce((a, c) => a + c.qty, 0);
    ok('main >= 60 cartes', tot >= 60, `main=${tot}`);
    console.log('   main:', main.map(c => `${c.qty}x ${c.name}`).join(', ').slice(0, 300));
  }
  // undo pour nettoyer
  b = await ask('Annule la dernière action.');
  p = b.pending || await getPending();
  if (p && p.tool === 'undo_last') { await j('/confirm', { pending_id: p.id, approved: true }); }
  ok('deck supprimé par undo', !decks().some(d => /TEST.*Elves/i.test(d.name)));
}

console.log('=== 3. build_deck complet (owned_only=false, champ missing attendu) ===');
b = await ask('Construis maintenant le deck Elves Pauper complet (toutes les cartes de l\x27archétype, pas seulement ma collection), nom "[TEST] Elves full IA".');
p = b.pending || await getPending();
ok('build_deck pending', !!p && p.tool === 'build_deck', JSON.stringify(p && p.tool));
if (p) {
  ok('owned_only false/absent', !p.params || p.params.owned_only !== true, JSON.stringify(p.params && p.params.owned_only));
  r = await j('/confirm', { pending_id: p.id, approved: true });
  const nd = decks().find(d => /TEST.*Elves full/i.test(d.name));
  ok('deck full créé', !!nd, nd && nd.name);
  if (nd) {
    const main = (nd.list || []).filter(c => !c.side && !c.maybe);
    const tot = main.reduce((a, c) => a + c.qty, 0);
    ok('main ~60', tot >= 55 && tot <= 75, `main=${tot}`);
  }
  b = await ask('Annule la dernière action.');
  p = b.pending || await getPending();
  if (p && p.tool === 'undo_last') { await j('/confirm', { pending_id: p.id, approved: true }); }
}

console.log('=== 4. deck avec liste fournie (mydeck_create, sauts de ligne + SB:) ===');
b = await ask('Crée un deck perso nommé "[TEST] liste IA" en pauper avec exactement cette liste :\n4 Foudre\n3 Île\nSB: 2 Contrefaçon\n');
p = b.pending || await getPending();
ok('mydeck_create pending', !!p && p.tool === 'mydeck_create', JSON.stringify(p && p.tool));
if (p) {
  const list = p.params && p.params.list;
  ok('liste transmise en texte', typeof list === 'string' && list.includes('SB:'), String(list).slice(0, 80));
  r = await j('/confirm', { pending_id: p.id, approved: true });
  const nd = decks().find(d => /TEST.*liste IA/i.test(d.name));
  ok('deck créé', !!nd);
  if (nd) {
    const side = (nd.list || []).filter(c => c.side);
    const main = (nd.list || []).filter(c => !c.side);
    ok('3 entrées main (4 Foudre, 3 Île)', main.length === 2 && main.some(c => c.qty === 4 && /foudre|lightning/i.test(c.name)) && main.some(c => c.qty === 3), JSON.stringify(nd.list));
    ok('SB: 2 Contrefaçon reconnu', side.length === 1 && side[0].qty === 2, JSON.stringify(side));
  }
  b = await ask('Annule la dernière action.');
  p = b.pending || await getPending();
  if (p && p.tool === 'undo_last') { await j('/confirm', { pending_id: p.id, approved: true }); }
  ok('deck liste supprimé par undo', !decks().some(d => /TEST.*liste IA/i.test(d.name)));
}

await j('/chat/delete', { chat_id: chatId });
console.log(`\n===== E2E-DECK: ${pass} PASS, ${fail} FAIL =====`);
