// E2E deals : le LLM doit citer exactement la liste deals de new_edition_picks (3 runs)
import { findTool } from '../tools.js';

const BASE = `http://localhost:${process.env.TEST_PORT || 3996}/api/agent`;
const j = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return r.json(); };
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

const tool = await findTool('new_edition_picks').run({ since: '2023-12-17', fmt: 'PAU', days: 180 });
const dealNames = tool.deals.map(d => d.name.toLowerCase());
// constantes mises à jour après le comptage des commandants dans new_edition_picks (deals 9->5, avoid 29->33)
ok('deals complet (5 attendus sur ' + tool.nItems + ' items)', tool.deals.length === 5, JSON.stringify(tool.deals.map(d => d.name)));
ok('avoid complet', tool.avoid.length === 33, `avoid=${tool.avoid.length}`);

for (let run = 1; run <= 3; run++) {
  const r0 = await j('/chat/new', {});
  const id = r0.chat_id;
  const r = await j('/chat', { chat_id: id, message: "Appelle new_edition_picks (since=2023-12-17, fmt=PAU, days=180) puis réponds : quelles cartes manquantes valent le coup d'être achetées ? Cite UNIQUEMENT la liste deals renvoyée par l'outil, une carte par ligne, sans commentaire." });
  const rep = String(r.reply || '');
  ok(`run${run} pas d'erreur`, !r.apiError, r.error || '');
  const lines = rep.split('\n').map(l => l.replace(/^[-*#\d.\s]+/, '').replace(/[*_]/g, '').trim().toLowerCase()).filter(l => l.length > 2 && !/^(voici|cartes|liste|aucune|les cartes)/.test(l));
  const cited = lines.filter(l => dealNames.some(d => l === d || l.includes(d) || d.includes(l)));
  const outside = lines.filter(l => !dealNames.some(d => l === d || l.includes(d) || d.includes(l)) && /^[a-z]/.test(l) && l.length > 4);
  console.log(`  run${run}: lignes=${JSON.stringify(lines.slice(0, 12))}`);
  ok(`run${run} cited == deals exact`, cited.length === dealNames.length && dealNames.every(d => cited.some(c => c === d || c.includes(d) || d.includes(c))), `cited=${cited.length}/${dealNames.length}`);
  ok(`run${run} aucune carte hors deals`, outside.length === 0, JSON.stringify(outside.slice(0, 5)));
  await j('/chat/delete', { chat_id: id });
}
console.log(`\n===== E2E-DEALS: ${pass} PASS, ${fail} FAIL =====`);
