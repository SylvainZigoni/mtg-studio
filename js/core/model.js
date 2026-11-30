import { store, SYNC_KEYS, pushState, setSyncBadge, syncState, storeRaw } from './store.js';
/* ---------------- modèle ----------------
   Petites clés d'état (tags, matchs, decks perso) : localStorage (miroir mem) + BDD,
   synchronisées en bloc via /api/state (au boot : GET /api/state?keys=<petites clés>).

   COLLECTION : jamais chargée en bloc côté client — servie par API paginée/filtrée
   (/api/collection/*), mutations unitaires. Les helpers coll* ci-dessous remplacent
   l'ancien modèle `entries` en mémoire (qui téléchargeait ~12 Mo au boot). */

/* migration classeurs v1 -> tags */
const OLD_BINDERS = store.get('mtg_binders', null);
let tags = (() => {
  let b = OLD_BINDERS && OLD_BINDERS.length ? OLD_BINDERS : ['Général'];
  if(b.length && typeof b[0] === 'object') b = b.map(x => x.name);   // migration classeurs v1 -> tags
  b = [...new Set(b)];
  store.set('mtg_binders', b);
  return b;
})();
let myDecks = store.get('mtg_decks', []);   // decks perso : {id,name,format,createdAt,comments,list:[{name,qty,side}],changelog:[]}
let matches = store.get('mtg_matches', []);
const saveTags = () => store.set('mtg_binders', tags);
const saveMatches = () => store.set('mtg_matches', matches);
const saveDecks = () => store.set('mtg_decks', myDecks);
const setTags = v => { tags = v; };
const setMatches = v => { matches = v; };
const setMyDecks = v => { myDecks = v; };

async function pullState(){
  // au démarrage : la BDD fait foi — petites clés seules (?keys=), la collection reste côté serveur
  try{
    const r = await fetch('/api/state?keys=' + SYNC_KEYS.join(','));
    if(!r.ok) throw 0;
    const j = await r.json();
    const st = j.state || {};
    try{ localStorage.removeItem('mtg_collection'); }catch(e){}   // migration : plus de cache local de la collection
    if(Object.keys(st).length){
      SYNC_KEYS.forEach(k => {
        if(k in st) storeRaw(k, typeof st[k] === 'string' ? st[k] : JSON.stringify(st[k]));
      });
      matches = store.get('mtg_matches', []);
      myDecks = store.get('mtg_decks', []);
    }else{
      // BDD vide : on y envoie les données locales existantes (première utilisation)
      const hasLocal = SYNC_KEYS.some(k => { const v = store.raw(k); return v != null && v !== '{}' && v !== '[]'; });
      if(hasLocal) pushState();
    }
    syncState.ok = true;
  }catch(e){ syncState.ok = false; }
  setSyncBadge(syncState.ok === true);
}

/* ---------- collection via API (/api/collection/*) ---------- */
async function apiGet(path){
  const r = await fetch(path);
  const j = await r.json();
  if(!j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
  return j;
}
async function apiPost(path, body){
  const r = await fetch(path, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
  const j = await r.json();
  if(!j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
  return j;
}
/* page filtrée/triée de la collection, métadonnées+prix joints côté serveur */
const collPage = params => apiGet('/api/collection?' + new URLSearchParams(params).toString());
const collStats = () => apiGet('/api/collection/stats');
/* qté totale par nom de carte -> Map(norm -> qty) (analyse des decks, badges « possédées »).
   Paquets de 500 côté client (le serveur plafonne à 500 noms/requête) : un archétype
   peut dépasser 600 cartes. */
const collQtyNames = async names => {
  const uniq = [...new Set((names || []).filter(Boolean))];
  const out = new Map();
  for(let i = 0; i < uniq.length; i += 500){
    const chunk = uniq.slice(i, i + 500);
    const j = await apiGet('/api/collection/qty?names=' + encodeURIComponent(chunk.join('|')));
    for(const [k, v] of Object.entries(j.qty)) out.set(k, v);
  }
  return out;
};
/* qté par paire {name, set} -> tableau aligné (badges ×N des tuiles carte+édition) */
const collQtyPairs = async pairs => {
  const p = (pairs || []).slice(0, 500);
  if(!p.length) return [];
  const j = await apiGet('/api/collection/qty?pairs=' + encodeURIComponent(p.map(x => x.name + '|' + (x.set || '')).join('|')));
  return j.qty;
};
/* entrées brutes d'une carte (toutes éditions, ou une édition si set donné) */
const collEntriesOf = (name, set) => apiGet('/api/collection/entries?name=' + encodeURIComponent(name) + (set ? '&set=' + encodeURIComponent(set) : ''));
const collNoSetEntries = () => apiGet('/api/collection/entries?noset=1');
/* termes Scryfall « dans ma collection » (max limit, + total) */
const collOwnedTerms = limit => apiGet('/api/collection/ownedterms?limit=' + (limit || 200));
const collExport = () => apiGet('/api/collection/export');
/* mutations unitaires */
const collAdd = o => apiPost('/api/collection/entry', o);
const collPatch = (id, patch) => apiPost('/api/collection/patch', { id, patch });
const collRemove = ids => apiPost('/api/collection/remove', { ids: Array.isArray(ids) ? ids : [ids] });
const collBulk = (sel, patch, remove) => apiPost('/api/collection/bulk', sel.tag != null ? { tag: sel.tag, patch, remove: !!remove } : { ids: sel.ids || (Array.isArray(sel) ? sel : [sel]), patch, remove: !!remove });
const collImport = b => apiPost('/api/collection/import', b);

export { pullState, OLD_BINDERS, tags, myDecks, matches, saveTags, saveMatches, saveDecks, setTags, setMatches, setMyDecks,
  collPage, collStats, collQtyNames, collQtyPairs, collEntriesOf, collNoSetEntries, collOwnedTerms, collExport,
  collAdd, collPatch, collRemove, collBulk, collImport };
