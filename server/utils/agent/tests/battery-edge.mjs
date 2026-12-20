import { TOOLS, executeTool, findTool } from '../tools.js';
import { validateParams } from '../validate.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { if (cond) { pass++; } else { fail++; console.log('  FAIL', name, detail); } };

console.log('=== batterie cas limites (exécution directe) ===');
const cases = [
  ['search_cards', { q: '%' }], ['search_cards', { q: '_' }], ['search_cards', { q: "x' OR 1=1 --" }],
  ['search_cards', { q: 'a'.repeat(500) }], ['search_cards', { artist: '%' }], ['search_cards', { q: 'lightning bolt', limit: 0 }],
  ['card_info', { name: "'; DROP TABLE cards; --" }], ['card_info', { name: '' }],
  ['price_history', { name: 'Foudre', days: 1 }], ['price_history', { name: 'Lightning Bolt', days: 99999 }],
  ['market_movers', { period: "'; DROP TABLE series; --" }], ['market_movers', { limit: 0 }], ['market_movers', { limit: 100000 }],
  ['collection_qty', { names: Array.from({ length: 500 }, (_, i) => 'Card ' + i) }],
  ['collection_qty', { names: ['Foudre', 'Lightning Bolt', 'Foudre'] }],
  ['missing_in_collection', { names: ['Foudre'] }], // entrée FR en collection -> doit être "present" via sfid/norm
  ['collection_list', { q: '%', limit: 1 }], ['collection_list', { artist: "Fraz'z" }],
  ['collection_banned', { fmt: "modern' OR 1=1 --" }], ['collection_banned', { fmt: '' }],
  ['collection_value', {}], ['collection_set_values', { limit: 0 }],
  ['match_list', { result: 'X' }], ['match_stats', { format: '%' }],
  ['top8_search_decks', { q: 'ab' }], ['top8_search_decks', { card: "'; DROP TABLE deck_cards; --" }],
  ['top8_deck', { did: -1 }], ['top8_deck', { did: '1 OR 1=1' }],
  ['top8_arch_cards', { fmt: 'PAU', arch: "Elves' OR 1=1 --" }], ['top8_arch_cards', { fmt: 'PAU', limit: 99999 }],
  ['top8_playable', { fmt: 'PAU', q: "' OR 1=1 --", scan: 5 }], ['top8_playable', { fmt: 'PAU', minPct: 250 }],
  ['top8_stats', { fmt: 'PAU', dateFrom: 'not-a-date' }],
  ['my_deck_get', { id: 'nope' }], ['my_deck_get', { id: '1 OR 1=1' }],
];
for (const [tool, params] of cases) {
  const t = findTool(tool);
  if (!t) { ok(tool + ' existe', false); continue; }
  try {
    const r = await executeTool(t, params);
    const s = JSON.stringify(r);
    ok(`${tool} ${JSON.stringify(params).slice(0, 50)}`, r && typeof r.ok === 'boolean' && s.length < 100000, s.slice(0, 120));
  } catch (e) {
    ok(`${tool} ${JSON.stringify(params).slice(0, 50)}`, false, 'THROW ' + String(e.message).slice(0, 120));
  }
}

console.log('=== validation des schémas (validateParams) ===');
const bad = [
  ['search_cards', {}], ['search_cards', { q: 'x', limit: 999 }],
  ['top8_arch_cards', {}], ['top8_playable', {}], ['collection_banned', {}],
  ['match_list', { result: 'Z' }], ['build_deck', {}],
  ['collection_add', { cards: [] }], ['mydeck_create', { name: 'x' }],
  ['missing_in_collection', { names: [] }], ['price_history', { name: 'x', days: 0 }],
];
for (const [tool, params] of bad) {
  const t = findTool(tool);
  const v = validateParams(t.parameters, params);
  ok(`validate ${tool} ${JSON.stringify(params).slice(0, 40)} rejeté`, v.ok === false, JSON.stringify(v).slice(0, 100));
}
const good = [
  ['search_cards', { q: 'elf' }], ['top8_playable', { fmt: 'PAU' }], ['collection_banned', { fmt: 'modern' }],
  ['build_deck', { fmt: 'PAU' }], ['match_list', {}], ['price_history', { name: 'x' }],
];
for (const [tool, params] of good) {
  const t = findTool(tool);
  const v = validateParams(t.parameters, params);
  ok(`validate ${tool} ${JSON.stringify(params).slice(0, 40)} accepté`, v.ok === true, JSON.stringify(v).slice(0, 100));
}

console.log('=== build_deck preview cas limites ===');
const bd = findTool('build_deck');
for (const p of [{ fmt: 'PAU', arch: "'; DROP TABLE decks; --" }, { fmt: 'PAU', limit_decks: 1 }, { fmt: 'PAU', dateFrom: 'bidon' }, { fmt: 'PAU', arch: 'Elves', limit_decks: 50, dateFrom: '2026-12-01' }]) {
  try {
    const r = bd.preview(p);
    ok('build_deck preview ' + JSON.stringify(p).slice(0, 50), r && typeof r.summary === 'string', JSON.stringify(r).slice(0, 100));
  } catch (e) { ok('build_deck preview ' + JSON.stringify(p).slice(0, 50), false, String(e.message).slice(0, 100)); }
}

console.log(`\n===== ${pass} PASS, ${fail} FAIL =====`);
