import { fileURLToPath } from 'node:url';
// Batterie 3 : outils write + cas limites, avec snapshot/restauration de state (mtg_collection, mtg_decks)
import { findTool, applyUndo } from '../tools.js';
import { validateParams } from '../validate.js';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { if (cond) { pass++; } else { fail++; console.log('  FAIL', name, detail); } };

const db = new DatabaseSync(fileURLToPath(new URL('../../../../data/mtg_data.db', import.meta.url)));
const snap = {};
for (const k of ['mtg_collection', 'mtg_decks']) {
  const row = db.prepare('SELECT v FROM state WHERE k=?').get(k);
  snap[k] = row ? row.v : null;
}
const restore = () => {
  for (const k of Object.keys(snap)) {
    if (snap[k] === null) db.prepare('DELETE FROM state WHERE k=?').run(k);
    else db.prepare('INSERT INTO state (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, snap[k]);
  }
};
process.on('exit', restore);

const run = (name, params) => {
  const t = findTool(name);
  const v = validateParams(t.parameters, params);
  if (!v.ok) return { ok: false, error: 'validation: ' + v.errors.join('; ') };
  return t.run(v.value);
};
const getDecks = () => JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_decks'").get().v || '[]');
const getColl = () => { const v = JSON.parse(db.prepare("SELECT v FROM state WHERE k='mtg_collection'").get().v); return Array.isArray(v) ? v : v.entries; };
const foudreCount = () => getColl().filter(x => (x.norm || String(x.name).toLowerCase()) === 'foudre').reduce((a, e) => a + e.qty, 0);

console.log('=== write: collection_add (détails complets) ===');
let r = await run('collection_add', { cards: [{ name: 'Foudre', qty: 2, set: 'lea', cn: '232', lang: 'en', foil: true, cond: 'NM' }] });
ok('add Foudre foil LEA', r.ok && r.added, JSON.stringify(r).slice(0, 150));
const e = getColl().find(x => x.name === 'Foudre' && String(x.set).toUpperCase() === 'LEA' && x.cn === '232' && x.foil === true);
ok('entrée persistée avec détails', !!e && e.qty === 2 && e.lang === 'en' && (e.cond === 'NM' || e.condition === 'NM'), JSON.stringify(e || null));
r = await run('collection_entries_for_card', { name: 'Foudre' });
ok('entries_for_card voit l’entrée foil', r.ok && r.entries.some(x => x.foil === true && String(x.set).toUpperCase() === 'LEA'), JSON.stringify(r.entries || r).slice(0, 200));

console.log('=== write: collection_add doublon (cumul) ===');
const before = getColl().find(x => x.name === 'Foudre' && String(x.set).toUpperCase() === 'LEA' && x.cn === '232' && x.foil === true).qty;
r = await run('collection_add', { cards: [{ name: 'Foudre', qty: 1, set: 'lea', cn: '232', foil: true }] });
const e2 = getColl().filter(x => x.name === 'Foudre' && String(x.set).toUpperCase() === 'LEA' && x.cn === '232' && x.foil === true);
ok('doublon cumulé', r.ok && e2.length === 1 && e2[0].qty === before + 1, `avant=${before} après=${e2[0] && e2[0].qty}`);

console.log('=== write: collection_remove + undo ===');
const fBefore = foudreCount();
r = await run('collection_remove', { names: ['Foudre'] });
ok('remove Foudre ok', r.ok && r.removed.length > 0, JSON.stringify(r).slice(0, 100));
ok('plus aucune Foudre', foudreCount() === 0, `reste=${foudreCount()}`);
if (r.undo) applyUndo(r.undo);
ok('undo remove restaure', foudreCount() === fBefore, `avant=${fBefore} après=${foudreCount()}`);
r = await run('collection_remove', { names: ['CarteQuiNexistePas123'] });
ok('remove carte inconnue -> ok:false', r.ok === false, JSON.stringify(r).slice(0, 100));

console.log('=== write: mydeck_create / update / delete + undo ===');
r = await run('mydeck_create', { name: 'TEST batch3 deck', format: 'pauper', list: '4 Foudre\nSB: 2 Île\n' });
ok('create deck', r.ok && r.deck, JSON.stringify(r).slice(0, 150));
const did = r.deck && r.deck.id;
let d = getDecks().find(x => x.id === did);
ok('liste multi-lignes parsée (2 entrées)', d && d.list.length === 2, JSON.stringify(d && d.list));
ok('SB: -> flag side', d && d.list.some(c => c.side === true && c.name === 'Île' && c.qty === 2) && d.list.some(c => !c.side && c.name === 'Foudre' && c.qty === 4), JSON.stringify(d && d.list));
r = await run('mydeck_create', { name: 'TEST batch3 deck', format: 'pauper', list: '1x A' });
ok('create nom dupliqué -> refusé', r.ok === false, JSON.stringify(r).slice(0, 100));
r = await run('mydeck_update', { id: did, name: 'TEST batch3 deck v2' });
ok('rename ok', r.ok && getDecks().find(x => x.id === did).name === 'TEST batch3 deck v2', JSON.stringify(r).slice(0, 100));
const existingName = getDecks().find(x => x.id !== did).name;
r = await run('mydeck_update', { id: did, name: existingName });
ok('rename vers nom existant -> refusé', r.ok === false, JSON.stringify(r).slice(0, 120));
ok('nom inchangé après refus', getDecks().find(x => x.id === did).name === 'TEST batch3 deck v2');
r = await run('mydeck_update', { id: 'dnope', name: 'x' });
ok('update id inconnu -> ok:false', r.ok === false, JSON.stringify(r).slice(0, 80));
r = await run('mydeck_set_list', { id: did, list: '4x Foudre\nbogus line!!!\nSB: 1x Île\n' });
d = getDecks().find(x => x.id === did);
ok('set_list multi-lignes + SB', r.ok && d.list.length === 3 && d.list.some(c => c.name === 'Foudre' && c.qty === 4) && d.list.some(c => c.side && c.name === 'Île'), JSON.stringify(d && d.list));
r = await run('mydeck_set_list', { id: did, list: '4x A||SB: 1x B' });
d = getDecks().find(x => x.id === did);
ok('set_list séparateur ||', r.ok && d.list.length === 2 && d.list.some(c => c.side && c.name === 'B'), JSON.stringify(d && d.list));
r = await run('mydeck_delete', { id: did });
ok('delete ok', r.ok && !getDecks().some(x => x.id === did));
if (r.undo) applyUndo(r.undo);
ok('undo delete restaure le deck', getDecks().some(x => x.id === did));

console.log('=== write: build_deck cas limites ===');
r = await run('build_deck', { name: 'TEST batch3 bd', fmt: 'pauper', arch: 'Elves', owned_only: true, limit: 5 });
ok('build_deck owned_only arch', r.ok && r.deck, JSON.stringify(r).slice(0, 200));
if (r.ok) {
  const bd = getDecks().find(x => x.id === r.deck.id);
  ok('build_deck enregistré avec main', bd && Array.isArray(bd.list) && bd.list.length > 0, JSON.stringify(bd && bd.list && bd.list.length));
  if (r.undo) applyUndo(r.undo);
  ok('undo build_deck supprime le deck', !getDecks().some(x => x.id === r.deck.id));
}
r = await run('build_deck', { name: 'TEST batch3 bd', fmt: 'BOGUS' });
ok('build_deck fmt inconnu -> ok:false', r.ok === false && /format/i.test(r.error || ''), JSON.stringify(r).slice(0, 120));
r = await run('build_deck', { name: 'TEST batch3 bd', fmt: 'pauper', arch: 'ArchQuiNexistePas999' });
ok('build_deck arch inconnu -> ok:false', r.ok === false, JSON.stringify(r).slice(0, 150));

console.log('=== read: top8_* cas limites ===');
r = await run('top8_search_decks', { fmt: 'PAU', q: 'elves', limit: 3 });
ok('top8_search decks', r.ok && r.decks.length > 0, JSON.stringify(r).slice(0, 120));
r = await run('top8_search_decks', { fmt: 'PAU', q: '', limit: 3, dateFrom: '2026-01-01', dateTo: '2026-12-31' });
ok('top8_search plage dates', r.ok, JSON.stringify(r).slice(0, 80));
const didTop = r.decks && r.decks[0] && (r.decks[0].did || r.decks[0].id);
if (didTop) {
  r = await run('top8_deck', { did: didTop });
  ok('top8_deck détail', r.ok && (r.main || r.cards || r.deck), JSON.stringify(r).slice(0, 120));
}
r = await run('top8_deck', { did: -999 });
ok('top8_deck did invalide', r.ok === false, JSON.stringify(r).slice(0, 80));
r = await run('top8_stats', { fmt: 'PAU' });
ok('top8_stats', r.ok, JSON.stringify(r).slice(0, 80));
r = await run('top8_top_cards', { fmt: 'PAU', limit: 5 });
ok('top8_top_cards', r.ok && Array.isArray(r.cards) && r.cards.length <= 5, JSON.stringify(r).slice(0, 150));
r = await run('top8_arch_cards', { fmt: 'PAU', arch: 'Elves', limit: 10 });
ok('top8_arch_cards Elves', r.ok && r.cards.length > 0, JSON.stringify(r).slice(0, 150));
r = await run('top8_arch_cards', { fmt: 'PAU', arch: 'Nope999' });
ok('top8_arch_cards arch inconnu', r.ok === false || (r.cards && r.cards.length === 0), JSON.stringify(r).slice(0, 100));
r = await run('top8_meta', { fmt: 'PAU' });
ok('top8_meta', r.ok, JSON.stringify(r).slice(0, 120));

console.log('=== read: divers ===');
r = await run('missing_in_collection', { names: ['Foudre', 'Black Lotus', 'Carte bidon 42'] });
ok('missing_in_collection mixte', r.ok && Array.isArray(r.missing) && Array.isArray(r.present), JSON.stringify(r).slice(0, 150));
r = await run('collection_qty', { names: ['Foudre', 'Lightning Bolt'] });
ok('collection_qty FR+EN', r.ok && r.qty.length === 2, JSON.stringify(r).slice(0, 150));
r = await run('collection_stats', {});
ok('collection_stats', r.ok && r.stats && typeof r.stats.entries === 'number', JSON.stringify(r).slice(0, 100));
r = await run('search_cards', { q: 'elf', set: 'lea', limit: 3 });
ok('search set=lea', r.ok && r.cards.every(c => String(c.set).toUpperCase() === 'LEA'), JSON.stringify(r.cards && r.cards.map(c => c.set)));
r = await run('search_cards', { q: 'bolt', rarity: 'common', limit: 3 });
ok('search rarity=common', r.ok && r.cards.every(c => c.rarity === 'common'), JSON.stringify(r.cards && r.cards.map(c => c.rarity)));
r = await run('search_cards', { q: 'elf', legality: 'pauper', limit: 3 });
ok('search legality=pauper', r.ok && r.cards.length > 0, JSON.stringify(r).slice(0, 100));
r = await run('market_movers', { window: '1w', limit: 5 });
ok('market_movers w1', r.ok && r.window === '1w' && Array.isArray(r.top), JSON.stringify(r).slice(0, 120));
r = await run('price_history', { name: 'Foudre', days: 30 });
ok('price_history FR', r.ok && r.points.length > 0, JSON.stringify(r).slice(0, 80));
r = await run('card_info', { name: 'foudre' });
ok('card_info nom FR via Scryfall', r.ok && r.card.name === 'Lightning Bolt', r.card && r.card.name);
r = await run('card_info', { name: 'xyzzy carte inexistante 99' });
ok('card_info inconnue -> ok:false', r.ok === false, JSON.stringify(r).slice(0, 100));
r = await run('my_decks_list', {});
ok('my_decks_list', r.ok && Array.isArray(r.decks), JSON.stringify(r).slice(0, 80));
r = await run('my_deck_get', { id: getDecks()[0].id });
ok('my_deck_get', r.ok && r.deck, JSON.stringify(r).slice(0, 80));

restore();
console.log(`\n===== BATCH3: ${pass} PASS, ${fail} FAIL =====`);
