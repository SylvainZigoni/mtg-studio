import { fileURLToPath } from 'node:url';
// E2E « naturel » : questions posées comme un utilisateur (sans nommer d'outil),
// vérif : bon outil appelé avec bons params + faits cités issus des résultats d'outils + pas de % inventé.
import { findTool } from '../tools.js';
import { DatabaseSync } from 'node:sqlite';

const BASE = `http://localhost:${process.env.TEST_PORT || 3996}/api/agent`;
let pass = 0, fail = 0;

const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

const j = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return r.json(); };

const direct = async (name, params) => await findTool(name).run(params);

// normalisation : minuscules, sans espaces (incl. espaces fines), virgule -> point
const norm = s => String(s).toLowerCase().replace(/[\s   ]+/g, '').replace(/,/g, '.');

// extrait tous les contenus tool d'un chat
const toolResults = (c) => c.messages.filter(m => m.role === 'tool').map(m => m.content || '');

const toolCallsOf = (c) => c.messages.filter(m => m.role === 'assistant' && m.tool_calls).flatMap(m => JSON.parse(m.tool_calls).map(t => ({ name: t.function.name, args: JSON.parse(t.function.arguments) })));

const unspace = t => String(t).replace(/(\d)[  ](?=\d)/g, '$1'); // « 2 021 » -> « 2021 »
const pctOf = t => [...unspace(t).matchAll(/(\d+(?:[.,]\d+)?)\s?%/g)].map(m => parseFloat(m[1].replace(',', '.')));

// ensemble des vrais noms de cartes (pour ne pas confondre un label gras avec une carte)
const cardDb = new DatabaseSync(fileURLToPath(new URL('../../../../data/prices.db', import.meta.url)), { readOnly: true });
const cardNames = new Set(cardDb.prepare('select lower(name) n from cards').all().map(r => norm(r.n)));

async function scenario(label, q, checks) {
  const r0 = await j('/chat/new', {});
  const id = r0.chat_id;
  const r = await j('/chat', { chat_id: id, message: q });
  const c = await (await fetch(BASE + '/chat?chat_id=' + id)).json();
  const reply = String(r.reply || '');
  if (process.env.DUMP) console.log('--- REPLY', label, '---\n' + reply + '\n---');
  const calls = toolCallsOf(c);
  const results = toolResults(c).join('\n');
  ok(`${label} : pas d'erreur API`, !r.apiError, r.error || '');
  if (checks.tool) {
    const names = Array.isArray(checks.tool) ? checks.tool : [checks.tool];
    const hit = calls.find(t => names.includes(t.name) && (!checks.args || Object.entries(checks.args).every(([k, v]) => JSON.stringify(t.args[k]).includes(v))));
    ok(`${label} : outil ${names.join(' ou ')} appelé${checks.args ? ' avec ' + JSON.stringify(checks.args) : ''}`, !!hit, 'appels=' + calls.map(t => t.name).join(','));
  }
  for (const s of checks.expectReply || []) {
    ok(`${label} : réponse contient « ${String(s).slice(0, 40)} »`, norm(reply).includes(norm(s)), reply.slice(0, 120));
  }
  for (const re of checks.forbidReply || []) {
    ok(`${label} : réponse ne contient PAS ${re}`, !re.test(reply), reply.slice(0, 120));
  }
  // anti-hallucination : tout pourcentage cité doit exister (numériquement) dans un résultat d'outil
  // (en % direct, en nombre brut, en fraction 0-1, ou comme ratio dérivé x/y*100 de deux nombres du résultat)
  const replyPcts = pctOf(reply), resPcts = pctOf(results);
  const resNums = [...unspace(results).matchAll(/(\d+(?:[.,]\d+)?)/g)].map(m => parseFloat(m[1].replace(',', '.')));
  const pctOk = p => resPcts.some(q => Math.abs(q - p) < 0.51)
    || resNums.some(n => Math.abs(n - p) < 0.51)
    || resNums.some(n => Math.abs(n - p / 100) < 0.0051)
    || resNums.some(n => Math.abs(n * 100 - p) < 1.5) // pct stocké en fraction (0.0970 -> « 970 % » non, 9.7 -> « 970 % » oui)
    || resNums.some(x => resNums.some(y => y !== 0 && Math.abs(x / y * 100 - p) < 0.51));
  const badPct = replyPcts.filter(p => !pctOk(p));
  ok(`${label} : aucun % inventé (cités=${replyPcts.join(',') || 'aucun'})`, badPct.length === 0, 'hors résultats: ' + badPct.join(','));
  // anti-hallucination : les noms de cartes cités en gras doivent exister dans les résultats d'outils
  const names = [...reply.matchAll(/\*\*([A-ZÀ-Ü][^*\n]{3,60})\*\*/g)].map(m => m[1].trim());
  const bracketNames = [...reply.matchAll(/\[\[([^\]]+)\]\]/g)].map(m => m[1].trim());
  const nres = norm(results);
  const toolNames = names.filter(n => cardNames.has(norm(n)) && !nres.includes(norm(n)));
  ok(`${label} : aucune carte inventée`, toolNames.length === 0, JSON.stringify(toolNames.slice(0, 5)));
  if (checks.minBold) ok(`${label} : au moins ${checks.minBold} cartes citées`, names.length + bracketNames.length >= checks.minBold, `citées=${names.length + bracketNames.length}`);
  await j('/chat/delete', { chat_id: id });
}

// vérités directes pour construire les attentes
const collVal = await direct('collection_value', {});
const stats = await direct('match_stats', {});
const qty = await direct('collection_qty', { names: ['Lightning Bolt'] });
const ci = await direct('card_info', { name: 'Black Lotus' });
const ne = await direct('new_edition_picks', { fmt: 'EDH', since: '2026-01-01', type: 'land' });
const neAll = await direct('new_edition_picks', { since: '2021-12-17', fmt: 'PAU', days: 365 });
const top = await direct('top8_top_cards', { fmt: 'EDH', limit: 200 });
const sewer = top.cards.find(c => c.card === 'Undercity Sewers');
console.log('ground truth: collVal=' + Math.round(collVal.now) + ' stats=' + stats.total + '/' + stats.winrate + ' bolt=' + qty.qty.find(x => x.name === 'Lightning Bolt').qty + ' lotus=' + ci.card.set + '/' + ci.card.last_norm + ' sewer.decks=' + sewer.decks + ' deals0=' + neAll.deals[0].name + ' neLandHasSewer=' + (ne.items || []).some(i => i.name === 'Undercity Sewers'));

console.log('=== P0 : questions naturelles ===');
await scenario('P0 valeur collection', "Combien vaut ma collection actuellement ?", {
  tool: 'collection_value',
  expectReply: [String(collVal.now)],
});
await scenario('P0 mes matchs', "Quel est mon bilan de matchs (total, victoires, winrate) ?", {
  tool: 'match_stats',
  expectReply: [String(stats.total), String(stats.winrate)],
});
await scenario('P0 combien de Bolt', "Combien de Lightning Bolt j'ai dans ma collection ?", {
  tool: 'collection_qty',
  expectReply: [String(qty.qty.find(x => x.name === 'Lightning Bolt').qty)],
});
await scenario('P0 fiche Black Lotus', "Donne-moi la fiche du Black Lotus (édition, prix, légalités)", {
  tool: 'card_info',
  expectReply: [ci.card.set, String(Math.round(ci.card.last_norm))],
});
await scenario('P0 decks top8 jouables', "Quels decks top8 pauper puis-je jouer avec ma collection (les plus complets) ?", {
  tool: 'top8_playable',
});
await scenario('P0 recherche carte FR', "Cherche la carte 'foudre'", {
  tool: 'search_cards',
  expectReply: ['Foudre'],
});
await scenario('P0 archétype elves', "Quelles sont les cartes les plus jouées en Elves pauper ?", {
  tool: 'top8_arch_cards',
});
await scenario('P0 mes decks', "Liste mes decks personnels", {
  tool: 'my_decks_list',
});

console.log('=== P1 : questions naturelles ===');
await scenario('P1 valeur par édition', "Quelle édition de ma collection vaut le plus cher ?", {
  tool: 'collection_set_values',
});
await scenario('P1 bannies modern', "Ai-je des cartes bannies en modern dans ma collection ?", {
  tool: 'collection_banned',
});
await scenario('P1 historique prix', "Donne-moi l'historique de prix sur 1 an du Lightning Bolt", {
  tool: 'price_history',
});
await scenario('P1 hausses marché', "Quelles cartes ont le plus augmenté cette semaine ?", {
  tool: 'market_movers',
});
await scenario('P1 liste d\'achats elves', "Que me manque-t-il pour jouer Elves en pauper et combien ça coûte ?", {
  tool: 'shopping_list',
});

console.log('=== éditions récentes (partie new_edition_picks) ===');
await scenario('ED lands 2026 EDH (deals complets)', "Parmi les lands sortis en 2026 et joués en duel commander, lesquels vaut-il mieux acheter (réédition moins chère que l'ancienne édition) ?", {
  tool: 'new_edition_picks', args: { type: 'land', since: '2026-01-01' },
  expectReply: [...(ne.deals || []).map(d => d.name)],
});
await scenario('NEW Undercity Sewers 2026 en EDH', "Est-ce que Undercity Sewers (sortie en 2026) est jouée en duel commander, et est-ce que je l'ai dans ma collection ?", {
  tool: ['new_edition_picks', 'top8_top_cards', 'top8_search_decks', 'top8_arch_cards', 'collection_qty'],
  expectReply: ['Undercity Sewers'],
});
await scenario('NEW fréquence Undercity Sewers EDH', "Undercity Sewers est joué en duel commander à quelle fréquence ?", {
  tool: 'top8_top_cards',
  expectReply: [String(sewer.decks)],
  forbidReply: [/sur 100/, /100\s?%/],
});
await scenario('NEW deals 5 ans pauper', "Quelles cartes des éditions sorties depuis 5 ans jouées en pauper valent le coup d'être achetées ?", {
  tool: 'new_edition_picks',
  expectReply: [neAll.deals[0].name],
});
await scenario('NEW question vague défauts', "Quelles sont les cartes des dernières éditions qui sont jouées ?", {
  tool: 'new_edition_picks',
});
const neNew = await direct('new_edition_picks', { fmt: 'EDH', since: '2026-01-01', minPresence: 10, days: 365, limit: 200 });
const neRaph = (neNew.items || []).find(x => /Raph & Mikey/.test(x.name));
ok('ground truth: Raph & Mikey présent dans new_edition_picks avec présence archétype 100 %', !!neRaph && neRaph.play.presencePct === 100, JSON.stringify(neRaph && { pct: neRaph.play.presencePct, buy: neRaph.buy }));
const archRaph = await direct('top8_arch_cards', { fmt: 'EDH', arch: 'Raph & Mikey, Troublemakers', limit: 5 });
ok('ground truth: top8_arch_cards compte le commandant à 100 %', (archRaph.cards || []).some(c => /Raph & Mikey/.test(c.card) && c.presence === 100 && c.commander === true));
await scenario('NEW non-rééditions 2026 EDH (chat 330)', "Dans les éditions sorties en 2026 donne moi les cartes qui ne sont pas des réédition qui sont jouées en Duel commander", {
  tool: 'new_edition_picks',
  expectReply: [...neNew.newCards.slice(0, 3).map(c => c.name)],
  forbidReply: [/aucune carte/i],
  minBold: 10,
});
await scenario('NEW fréquence Raph & Mikey EDH (archétype, pas format)', "Est-ce que Raph & Mikey, Troublemakers (édition TMT 2026) est jouée en duel commander ? À quelle fréquence ?", {
  tool: ['top8_arch_cards', 'new_edition_picks', 'top8_search_decks', 'top8_top_commanders', 'top8_new_commanders'],
  expectReply: ['Raph'],
});
const top2024 = await direct('top8_top_commanders', { fmt: 'EDH', dateFrom: '2024-01-01', dateTo: '2024-12-31', limit: 20 });
ok('ground truth: top8_top_commanders 2024 = Slimefoot en tête, tous légendaires', top2024.commanders[0].name.includes('Slimefoot') && top2024.commanders.every(c => /legendary/i.test(c.type || '')), top2024.commanders[0].name + ' ' + top2024.commanders[0].decks);
await scenario('NEW top 20 commandants 2024 EDH (dates explicites)', "Donne moi les 20 commandant les plus joué en 2024 en Duel commander", {
  tool: 'top8_top_commanders', args: { dateFrom: '2024-01-01', dateTo: '2024-12-31' },
  expectReply: [top2024.commanders[0].name, '2024'],
  forbidReply: [/Spider-Man 2099/],
});
const ncmd = await direct('top8_new_commanders', { fmt: 'EDH', since: '2026-01-01', days: 365 });
ok('ground truth: top8_new_commanders ne renvoie que des légendaires creature/planeswalker', (ncmd.commanders || []).length > 0 && (ncmd.commanders || []).every(c => /legendary/i.test(c.type || '') && /creature|planeswalker/i.test(c.type || '')), 'n=' + ncmd.nCommanders);
await scenario('NEW nouveaux commandants 2026 EDH (chat 634)', "Quels sont les nouveaux commandant en duel commander qui sont apparu dans de nouvelles editions en 2026?", {
  tool: 'top8_new_commanders',
  expectReply: ['Raph & Mikey'],
  forbidReply: [/Hexing Squelcher/],
  minBold: 3,
});

console.log(`\n===== E2E-NATUREL: ${pass} PASS, ${fail} FAIL =====`);
