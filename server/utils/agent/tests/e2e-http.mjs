import { fileURLToPath } from 'node:url';
// E2E HTTP sur :3996 — endpoints chat + tour LLM read + write avec confirmation + undo_last via LLM
import { DatabaseSync } from 'node:sqlite';

const BASE = `http://localhost:${process.env.TEST_PORT || 3996}/api/agent`;
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { if (cond) { pass++; console.log('  PASS', name, detail); } else { fail++; console.log('  FAIL', name, detail); } };
const j = async (path, body) => {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const g = async (path) => { const r = await fetch(BASE + path); return { status: r.status, body: await r.json().catch(() => null) }; };

const db = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)), { readOnly: true });
const foudreQty = () => {
  const v = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_collection'").get().v);
  const arr = Array.isArray(v) ? v : v.entries;
  return arr.filter(e => (e.norm || String(e.name).toLowerCase()) === 'lightning bolt').reduce((a, e) => a + e.qty, 0);
};

console.log('=== endpoints chat CRUD ===');
let r = await j('/chat/new', {});
ok('chat/new', r.status === 200 && r.body.chat_id, JSON.stringify(r.body).slice(0, 100));
const chatId = r.body.chat_id;
r = await j('/chat/rename', { chat_id: chatId, title: 'TEST e2e http' });
ok('chat/rename', r.status === 200 && r.body.ok !== false, JSON.stringify(r.body).slice(0, 80));
r = await g('/chats');
ok('chats list contient le chat renommé', r.body.chats.some(c => c.id === chatId && c.title === 'TEST e2e http'), JSON.stringify(r.body.chats.filter(c => c.id === chatId)));
r = await g('/chat?chat_id=' + chatId);
ok('chat get', r.status === 200 && r.body.messages, JSON.stringify(r.body).slice(0, 80));

console.log('=== tour LLM read (collection_qty Foudre) ===');
const q0 = foudreQty();
r = await j('/chat', { chat_id: chatId, message: 'Combien de Foudre (Lightning Bolt) est-ce que j\'ai dans ma collection ? Réponds juste par le nombre.' });
ok('tour read répond', r.status === 200 && r.body.reply, JSON.stringify(r.body).slice(0, 150));
const replyHasQty = r.body.reply && String(q0).length > 0 && r.body.reply.includes(String(q0));
ok('réponse contient la quantité', replyHasQty, `attendu ${q0} dans: ${String(r.body.reply).slice(0, 120)}`);

console.log('=== tour LLM write (collection_add) + confirmation + undo ===');
const askWrite = async (msg) => {
  for (let i = 0; i < 3; i++) {
    const r = await j('/chat', { chat_id: chatId, message: msg });
    let p = r.body.pending;
    if (!p) { const c = await g('/chat?chat_id=' + chatId); p = c.body && c.body.pending; }
    if (p) return p;
  }
  return null;
};
r = await j('/chat', { chat_id: chatId, message: 'Ajoute exactement 1x Lightning Bolt, édition LEA numéro 232, anglais, état NM, non foil, non signée, à ma collection.' });
let pending = r.body.pending;
ok('write -> pending', !!pending && pending.tool === 'collection_add', JSON.stringify(r.body).slice(0, 200));
if (pending) {
  r = await j('/confirm', { pending_id: pending.id, approved: true });
  ok('confirm approve', r.status === 200, JSON.stringify(r.body).slice(0, 150));
  ok('qty augmentée de 1', foudreQty() === q0 + 1, `avant=${q0} après=${foudreQty()}`);
  // undo via l'agent
  r = await j('/chat', { chat_id: chatId, message: 'Annule la dernière action (undo).' });
  const p2 = r.body.pending;
  ok('undo_last -> pending', !!p2 && p2.tool === 'undo_last', JSON.stringify(r.body).slice(0, 200));
  if (p2) {
    r = await j('/confirm', { pending_id: p2.id, approved: true });
    ok('undo confirmé', r.status === 200, JSON.stringify(r.body).slice(0, 150));
    ok('qty restaurée', foudreQty() === q0, `attendu=${q0} après=${foudreQty()}`);
  }
}

console.log('=== refus de confirmation ===');
r = await j('/chat', { chat_id: chatId, message: 'Ajoute 1x Black Lotus, édition LEA numéro 232, anglais, état NM, non foil, non signée.' });
pending = r.body.pending;
if (pending) {
  const lotusBefore = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_collection'").get().v);
  r = await j('/confirm', { pending_id: pending.id, approved: false });
  ok('confirm refuse', r.status === 200, JSON.stringify(r.body).slice(0, 120));
  const lotusAfter = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_collection'").get().v);
  ok('collection inchangée après refus', JSON.stringify(lotusBefore) === JSON.stringify(lotusAfter));
} else ok('write lotus -> pending', false, 'keys=' + Object.keys(r.body) + ' pending=' + JSON.stringify(pending && pending.tool));

console.log('=== stop / progress ===');
r = await g('/progress?chat_id=' + chatId);
ok('progress lisible', r.status === 200 && r.body && typeof r.body.busy === 'boolean', JSON.stringify(r.body).slice(0, 80));

console.log('=== nettoyage chat de test ===');
r = await j('/chat/delete', { chat_id: chatId });
ok('chat/delete', r.status === 200, JSON.stringify(r.body).slice(0, 80));
r = await g('/chats');
ok('chat supprimé de la liste', !r.body.chats.some(c => c.id === chatId));

console.log(`\n===== E2E-HTTP: ${pass} PASS, ${fail} FAIL =====`);
