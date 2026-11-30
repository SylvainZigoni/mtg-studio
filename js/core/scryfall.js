import { store } from './store.js';
import { dbPrice } from './pricedb.js';
import { norm, LANGS } from './util.js';
import { cardImgCDN } from './cardimg.js';
/* ---------------- Scryfall (avec file de requêtes) ---------------- */
const sfCache = store.get('mtg_sf_cache', {});

/* on ne s'interesse qu'aux cartes PAPIER : game:paper exclut les cartes online/digital (Scryfall digital=false) */
const paper = q => q.includes('game:') ? q : q + ' game:paper';
const saveCache = () => { try{ localStorage.setItem('mtg_sf_cache', JSON.stringify(sfCache)); }catch(e){} };
let sfQueue = [], sfBusy = false;
function sfFetch(url){
  return new Promise((res, rej) => { sfQueue.push({url, res, rej}); sfPump(); });
}
function sfPost(url, body){
  return new Promise((res, rej) => { sfQueue.push({url, body, res, rej}); sfPump(); });
}
async function sfPump(){
  if(sfBusy) return; sfBusy = true;
  while(sfQueue.length){
    const {url, body, res, rej} = sfQueue.shift();
    try{
      const r = await fetch(url, body
        ? {method:'POST', headers:{'Accept':'application/json','Content-Type':'application/json'}, body: JSON.stringify(body)}
        : {headers:{'Accept':'application/json'}});
      if(!r.ok) throw new Error(r.status);
      res(await r.json());
    }catch(e){ rej(e); }
    await new Promise(t => setTimeout(t, 110)); // ~9 req/s max
  }
  sfBusy = false;
}
/* impression « memorabilia » (Art Series ex. amh3 « X // X », un-sets…) : jamais une
   carte à jouer -> exclue quand on résout un nom de carte (decks, popup carte) */
function isMemorabiliaPrint(c){
  return !!c && (c.set_type === 'memorabilia' || c.set_type === 'funny' || /art series/i.test(c.set_name || ''));
}
/* MTGTop8 écrit les cartes splittées « Wear / Tear » alors que Scryfall les nomme
   « Wear // Tear » : variante à réessayer quand la recherche par nom échoue.
   norm() les ramène de toute façon à la même clé de cache. */
const splitAlt = name => (!name.includes('//') && name.includes(' / ')) ? name.replace(/ \/ /g, ' // ') : null;
/* sous-ensemble compact d'une carte Scryfall, partagé sfCardByName / sfNamesBatch.
   MDFC/split : on garde la face avant (card_faces[0]) pour type/coût/couleurs. */
function subFromCard(c){
  const face = c.card_faces && c.card_faces[0];
  return {
    name: c.name, set: c.set, set_name: c.set_name, set_type: c.set_type, released_at: c.released_at,
    id: c.id,
    image: c.image_uris ? c.image_uris.normal : (face && face.image_uris ? face.image_uris.normal : null),
    image_lg: c.image_uris ? c.image_uris.large : (face && face.image_uris ? face.image_uris.large : null),
    art: (c.image_uris && c.image_uris.art_crop) || null,
    eur: c.prices ? (c.prices.eur || c.prices.eur_foil) : null,
    eur_foil: c.prices ? c.prices.eur_foil : null,
    type_line: (face && face.type_line) || c.type_line,
    mv: (face && face.cmc != null) ? face.cmc : c.cmc,
    colors: (face && face.colors) || c.colors,
    mana_cost: (face && face.mana_cost) || c.mana_cost || '',
    produced_mana: (face && face.produced_mana) || c.produced_mana || null,
    color_identity: c.color_identity || (face && face.colors) || c.colors || [],   // champ Scryfall (autoritaire) : l'oracle brut sur-compte (« Add {W}, {U}, {B}, {R}, or {G} »)
    oracle: (c.oracle_text || (c.card_faces||[]).map(f=>f.oracle_text).join(' // ')) || '',
    rarity: c.rarity, scryfall_uri: c.scryfall_uri, oracle_id: c.oracle_id,
    reserved: !!c.reserved, legalities: c.legalities || {},
  };
}
async function sfCardByName(name){       // printing le plus ancien, hors Art Series/memorabilia
  const k = norm(name);
  if(sfCache[k]) return sfCache[k];
  const alts = [name]; const alt = splitAlt(name); if(alt) alts.push(alt);
  for(const nm of alts){
    let j = null;
    try{ j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper('!"'+nm+'"'))}&unique=prints&order=released&dir=asc&include_extras=true`); }
    catch(e){ continue; }   // 404 Scryfall (ex. « Wear / Tear ») -> on essaie la variante « // »
    const data = (j.data || []).filter(x => !isMemorabiliaPrint(x));
    const pool = data.length ? data : (j.data || []);
    const c = pool.find(x => x.image_status !== 'missing') || pool[0];
    const sub = c && subFromCard(c);
    if(sub){ sfCache[k] = sub; if(Object.keys(sfCache).length % 25 === 0) saveCache(); return sub; }
  }
  return null;
}
/* adapte une ligne de prices.db (GET /api/cards/meta) à la forme du cache (subFromCard),
   pour résoudre les decks 100 % en local / hors-ligne */
function subFromDbRow(r){
  let colors = [], produced = null, legalities = {};
  try{ colors = String(r.colors || '').split(',').filter(Boolean); }catch(e){}
  try{
    const pm = String(r.produced_mana || '').split(',').filter(Boolean);
    produced = pm.length ? pm : null;
  }catch(e){}
  try{
    const lg = JSON.parse(r.legalities || '{}') || {};
    for(const [k, v] of Object.entries(lg)) legalities[k] = String(v).toLowerCase();   // MTGJSON "Legal" -> Scryfall "legal"
  }catch(e){}
  // identité de couleur depuis prices.db : colonne color_identity (MTGJSON colorIdentity, JSON)
  // si remplie, sinon repli couleurs + produced_mana (pas d'oracle en base)
  let cid = null;
  try{
    const ci = JSON.parse(r.color_identity || 'null');
    if(Array.isArray(ci) && ci.length) cid = new Set(ci);
  }catch(e){}
  if(!cid){
    cid = new Set(colors);
    for(const p of produced || []) if('WUBRG'.includes(p)) cid.add(p);
  }
  return {
    name: r.name, set: r.set, set_name: r.set, set_type: 'db', released_at: null,
    id: r.scryfall_id, image: null, image_lg: null, art: null, eur: null, eur_foil: null,
    type_line: r.type_line || '', mv: r.cmc, colors,
    color_identity: [...cid],
    mana_cost: r.mana_cost ?? null, produced_mana: produced,   // NULL préservé : gatherMeta traite null comme « stale » et bascule sur Scryfall ('' = coût vide légitime, ex. land)
    oracle: '', rarity: r.rarity, scryfall_uri: null, oracle_id: null,
    reserved: false, legalities,
  };
}
/* nom d'édition depuis le cache sfSets (codes Scryfall en minuscules, codes MTGJSON
   parfois en capitales : comparaison insensible à la casse) */
function setNameOf(code){
  const list = store.get('mtg_sf_sets', null);
  if(Array.isArray(list)){
    const s = list.find(x => String(x.code).toLowerCase() === String(code).toLowerCase());
    if(s) return s.name;
  }
  return code;
}
/* print (forme subFromCard) construit depuis une ligne prices.db, avec les champs propres
   à la collection (cn, artiste, reserved, released_at) et les URL d'image CDN dérivées du
   scryfall_id — hydratation de la collection 100 % en local, sans appel Scryfall */
function printFromDbRow(r){
  const sub = subFromDbRow(r);
  const id = r.scryfall_id || null;
  return { ...sub,
    set_name: setNameOf(r.set),
    cn: r.cn != null ? String(r.cn) : null,
    artist: r.artist || null,
    reserved: !!r.reserved,
    released_at: r.released_at || null,
    image: id ? cardImgCDN(id, 'normal') : null,
    image_lg: id ? cardImgCDN(id, 'large') : null };
}
/* injecte une ligne prices.db dans le cache des prints (clé norm(name)) en remplaçant
   l'éventuel print de même (set, cn) : rend entryPrintSync(e) fonctionnel hors-ligne */
function cacheDbPrint(r){
  const k = norm(r.name);
  const cache = getPrintCache();
  const arr = cache[k] || (cache[k] = []);
  const pr = printFromDbRow(r);
  const i = arr.findIndex(p => p.set === r.set && String(p.cn) === String(r.cn));
  if(i >= 0) arr[i] = pr; else arr.push(pr);
  return pr;
}
/* POST /cards/collection (≤ 250 noms par requête) : résout un paquet de noms en
   1 requête — utilisé par gatherMeta pour charger tout un deck d'un coup.
   Retourne Map norm(name) -> carte brute ; memorabilia/digital ignorés, les noms
   absents (not_found) restent à résoudre individuellement (sfCardByName). */
async function sfNamesBatch(names){
  const out = new Map();
  const ids = [];
  for(const n of names){ ids.push({ name: n }); const a = splitAlt(n); if(a) ids.push({ name: a }); }   // « Wear / Tear » -> aussi « Wear // Tear »
  for(let i = 0; i < ids.length; i += 250){
    const chunk = ids.slice(i, i + 250);
    let j = null;
    try{
      j = await sfPost('https://api.scryfall.com/cards/collection', { identifiers: chunk });
    }catch(e){ continue; }
    for(const c of (j && j.data) || []){
      if(!c || isMemorabiliaPrint(c) || c.digital) continue;
      const k = norm(c.name);
      const prev = out.get(k);
      if(!prev || (c.image_status !== 'missing' && prev.image_status === 'missing')) out.set(k, c);
    }
  }
  return out;
}
async function sfAutocomplete(q){       // anglais d'abord, puis FR/DE/ES/IT/PT (cache des alias)
  const k = norm(q); if(!k) return [];
  const alias = store.get('mtg_name_alias', {});   // alias -> nom anglais
  const langs = ['fr','de','es','it','pt'];
  // 1. autocomplétion anglaise native
  let list = [];
  try{ const j = await sfFetch(`https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(q)}`);
    list = j.data || []; }catch(e){}
  if(list.length) return list;
  // 2. alias déjà connu ?
  const hits = Object.keys(alias).filter(a => a.includes(k)).map(a => alias[a]);
  if(hits.length) return [...new Set(hits)];
  // 3. recherche par langue d'impression (les noms localisés sont indexés)
  for(const lg of langs){
    try{
      const j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper('lang:'+lg+' !"'+q+'"'))}&unique=prints&order=released&dir=asc&include_extras=true`);
      if(j.data && j.data.length){
        const names = [...new Set(j.data.map(c => c.name))];
        if(names.length){ alias[norm(q)] = names[0]; store.set('mtg_name_alias', alias); return names; }
      }
    }catch(e){}
  }
  return [];
}
/* ---- cache des éditions (prints) par carte ---- */
const PRINT_CACHE_KEY = 'mtg_sf_prints';
function getPrintCache(){ const c = store.get(PRINT_CACHE_KEY, {}); return (typeof c === 'object' && !Array.isArray(c)) ? c : {}; }
async function sfPrints(name){   // toutes les éditions d'une carte, triées de la plus ancienne
  const k = norm(name); const cache = getPrintCache();
  if(cache[k]) return cache[k];
  const j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper('!"'+name+'"'))}&unique=prints&order=released&dir=asc&include_extras=true`);
  if(!j.data || !j.data.length) return [];
  const prints = j.data.filter(c => c.image_status !== 'missing').map(c => ({
    name:c.name, set:c.set, set_name:c.set_name, cn:c.collector_number, released_at:c.released_at,
    image:(c.image_uris && c.image_uris.normal) || (c.card_faces && c.card_faces[0].image_uris && c.card_faces[0].image_uris.normal) || null,
    image_lg:(c.image_uris && c.image_uris.large) || (c.card_faces && c.card_faces[0].image_uris && c.card_faces[0].image_uris.large) || null,
    eur:c.prices ? c.prices.eur : null, eur_foil:c.prices ? c.prices.eur_foil : null,
    type_line:c.type_line, mv:c.cmc, colors:c.colors, mana_cost:c.mana_cost || (c.card_faces && c.card_faces[0].mana_cost) || '', produced_mana:c.produced_mana || (c.card_faces && c.card_faces[0].produced_mana) || null, rarity:c.rarity, artist:c.artist,
    oracle_id:c.oracle_id, id:c.id, scryfall_uri:c.scryfall_uri, lang:c.lang, printed_name:c.printed_name || null,
    finishes:c.finishes || [], reserved:!!c.reserved, legalities:c.legalities || {},
    oracle:(c.oracle_text || (c.card_faces||[]).map(f=>f.oracle_text).join(' // ')) || '',
  }));
  if(prints.length){
    delete cache[k]; cache[k] = prints;   // rafraîchit la position (LRU par ordre d'insertion)
    const keys = Object.keys(cache);
    if(keys.length > 250) delete cache[keys[0]];
    store.set(PRINT_CACHE_KEY, cache);
  }
  return prints;
}
/* printings d'une carte DANS une édition précise, toutes langues confondues.
   unique=prints déduplique par (set, n°) et masque les langues partageant le même n°
   -> on interroge explicitement chaque langue (OR combiné) pour avoir lang / n° / finishes exacts */
const ALL_LANGS_Q = Object.keys(LANGS).map(l => `lang:${l}`).join(' or ');
async function sfSetPrints(name, setCode){
  let j = null;
  try{
    j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper(`set:${setCode} (${ALL_LANGS_Q}) !"${name}"`))}&unique=prints&include_extras=true`);
  }catch(e){}
  if(!j || !j.data || !j.data.length){
    try{
      j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper(`set:${setCode} !"${name}"`))}&unique=prints&include_extras=true`);
    }catch(e){}
  }
  if(!j || !j.data) return [];
  return j.data.filter(c => c.image_status !== 'missing').map(c => ({
    name:c.name, printed_name:c.printed_name || null, set:c.set, set_name:c.set_name, cn:c.collector_number,
    released_at:c.released_at,
    image:(c.image_uris && c.image_uris.normal) || (c.card_faces && c.card_faces[0].image_uris && c.card_faces[0].image_uris.normal) || null,
    image_lg:(c.image_uris && c.image_uris.large) || (c.card_faces && c.card_faces[0].image_uris && c.card_faces[0].image_uris.large) || null,
    eur:c.prices ? c.prices.eur : null, eur_foil:c.prices ? c.prices.eur_foil : null,
    lang:c.lang, finishes:c.finishes || [], type_line:c.type_line, mv:c.cmc, colors:c.colors, mana_cost:c.mana_cost || (c.card_faces && c.card_faces[0].mana_cost) || '', produced_mana:c.produced_mana || (c.card_faces && c.card_faces[0].produced_mana) || null, rarity:c.rarity, artist:c.artist,
    oracle_id:c.oracle_id, id:c.id, scryfall_uri:c.scryfall_uri, reserved:!!c.reserved, legalities:c.legalities || {},
    oracle:(c.oracle_text || (c.card_faces||[]).map(f=>f.oracle_text).join(' // ')) || '',
  }));
}
async function printFor(entry){  // l'édition possédée, sinon la plus ancienne
  const prints = await sfPrints(entry.name);
  return prints.find(p => p.set === entry.set && (!entry.cn || p.cn === entry.cn))
      || prints.find(p => p.set === entry.set)
      || prints[0] || null;
}
function entryPrice(entry, print){   // prix de L'édition possédée (foil si foil) — lu dans prices.db via le scryfall_id du print
  if(!print || !print.id) return null;
  return dbPrice(print.id, entry.foil);
}
function setIcon(code){ return SET_ICONS[code] || null; }
let SET_ICONS = {};   // code -> url svg (rempli par sfSets)
function sfSearchUrl(q, page, ord){
  // ord = {order, dir} : tri délégué à Scryfall -> globalement correct entre les pages
  const o = ord ? `&order=${ord.order}&dir=${ord.dir}` : '&order=released&dir=asc';
  return `https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper(q))}${o}&unique=prints&page=${page}&include_extras=true`;
}
async function sfSearch(q, page=1, ord){
  return sfFetch(sfSearchUrl(q, page, ord));
}
async function sfSets(){
  const k = 'mtg_sf_sets';
  let list = store.get(k);
  if(!list){
    const j = await sfFetch('https://api.scryfall.com/sets');
    list = j.data.map(s => ({code:s.code, name:s.name, released_at:s.released_at, icon:s.icon_svg_uri, card_count:s.card_count, digital:s.digital}));
    store.set(k, list);
  }
  list.forEach(s => { if(!s.digital) SET_ICONS[s.code] = s.icon; });
  return list;
}
async function sfArtists(){   // catalogue des noms d'artistes (autocomplétion), mis en cache local
  const k = 'mtg_sf_artists';
  let list = store.get(k);
  if(!list){
    const j = await sfFetch('https://api.scryfall.com/catalog/artist-names');
    list = (j.data || []).slice().sort((a,b) => a.localeCompare(b));
    store.set(k, list);
  }
  return list;
}

/* métadonnées d'une entrée depuis le cache des prints (sync, null si pas encore connu) */
function entryPrintSync(e){
  const prints = getPrintCache()[e.norm];
  if(!prints) return null;
  return prints.find(p => p.set === e.set && (!e.cn || p.cn === e.cn))
      || prints.find(p => p.set === e.set) || prints[0] || null;
}
export { sfFetch, sfPost, sfPump, sfCardByName, subFromCard, subFromDbRow, printFromDbRow, cacheDbPrint, setNameOf, sfNamesBatch, isMemorabiliaPrint, splitAlt, sfAutocomplete, getPrintCache, sfPrints, sfSetPrints, printFor, entryPrice, setIcon, sfSearchUrl, sfSearch, sfSets, sfArtists, entryPrintSync, sfCache, saveCache, sfQueue, PRINT_CACHE_KEY, ALL_LANGS_Q, SET_ICONS };
