// E2E new_edition_picks via LLM sur :3996
import { findTool } from '../tools.js';

const BASE = `http://localhost:${process.env.TEST_PORT || 3996}/api/agent`;
const j = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return r.json(); };
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

const sl = await findTool('new_edition_picks').run({ fmt: 'PAU', days: 90 });
console.log('vérité outil PAU: nItems=', sl.nItems, 'recentSets:', sl.recentSets.map(s => s.code).join(','));
const manquantes = sl.items.filter(i => i.status !== 'possédée');
console.log('manquantes/partielles:', manquantes.slice(0, 8).map(i => `${i.name} [${i.status}] ${i.verdict.slice(0, 70)}`).join('\n  '));

const r0 = await j('/chat/new', {});
const id = r0.chat_id;
let r = await j('/chat', { chat_id: id, message: "Quelles cartes des éditions sorties ces 90 derniers jours sont jouées en Pauper (présent dans au moins 25% des decks d'un archétype) ? Pour celles qui me manquent, est-ce que la réédition vaut le coup d'être achetée par rapport aux anciennes versions ? Utilise l'outil new_edition_picks avec fmt=PAU." });
ok("pas d'erreur API", !r.apiError, r.error || '');
const rep = String(r.reply || '');
ok('réponse cite des éditions récentes', sl.recentSets.slice(0, 3).some(s => rep.includes(s.code)), rep.slice(0, 150));
if (manquantes.length) {
  const m0 = manquantes[0];
  ok('réponse cite une carte manquante du top', rep.toLowerCase().includes(m0.name.toLowerCase()), `attendu ${m0.name}: ${rep.slice(0, 250)}`);
} else ok('au moins une carte manquante existe (sinon test vide)', false, 'aucune manquante');
ok('réponse contient un verdict d’achat', /achat intéressant|préfére|nouvelle carte|moins chère/i.test(rep), rep.slice(0, 150));

r = await j('/chat', { chat_id: id, message: 'Pareil pour le Modern, éditions récentes depuis 120 jours.' });
const slM = await findTool('new_edition_picks').run({ fmt: 'MO', days: 90, since: '2026-08-19' });
ok('run2 Modern sans erreur', !r.apiError && slM.ok, `nItems MO=${slM.nItems} | ${String(r.reply).slice(0, 100)}`);

await j('/chat/delete', { chat_id: id });
console.log(`\n===== E2E-NEWEDITION: ${pass} PASS, ${fail} FAIL =====`);
