"use strict";
/* ============================================================
   Symboles de mana servis localement : assets/icons/mana/<CODE>.svg
   (SVG officiels Scryfall, téléchargés une fois pour toutes via
   price_cache/fetch_symbols.py — ce sont des visuels/métadonnées,
   aucun prix : les prix restent exclusifs à prices.db).
   ============================================================ */
import { esc } from './util.js';
import { store } from './store.js';

/* codes de fichiers présents dans assets/icons/mana/ (voir fetch_symbols.py) */
const MANA_FILES = new Set(
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20].map(String)
  .concat(['W','U','B','R','G','C','X','Y','Z','S','P','E','T','Q'])
  .concat(['WU','UB','BR','RG','GW','WP','UP','BP','RP','GP','2W','2U','2B','2R','2G'])
);
const CODE_RE = /^[A-Z0-9]{1,4}$/;
/* symboles inconnus du set local, téléchargés à la volée depuis svgs.scryfall.io
   puis mis en cache (data URL) dans localStorage — persistant et hors-ligne ensuite.
   Le serveur les persiste aussi dans assets/icons/mana/ (POST /api/mana/symbol). */
const EXTRA_KEY = 'mtg_mana_extra';
let manaExtra = null;
function extraMap(){
  if(!manaExtra){
    const v = store.get(EXTRA_KEY, {});
    manaExtra = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  }
  return manaExtra;
}
/* télécharge un SVG de symbole depuis Scryfall, le met en cache local + assets/ ; retourne l'URL (data:) ou null */
async function fetchManaSym(code){
  if(typeof code !== 'string' || !CODE_RE.test(code)) return null;
  const cached = extraMap()[code];
  if(cached) return cached;
  try{
    const r = await fetch(`https://svgs.scryfall.io/card-symbols/${code}.svg`);
    if(!r.ok) return null;
    const svg = (await r.text()).replace(/\r\n?/g, '\n');
    if(!svg.includes('<svg') || svg.length > 20000) return null;
    const url = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    const m = extraMap(); m[code] = url; manaExtra = m; store.set(EXTRA_KEY, m);
    // persistance dans assets/icons/mana/ via le serveur local (fire-and-forget, pour commit ultérieur)
    fetch('/api/mana/symbol', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ code, svg }) }).catch(() => {});
    return url;
  }catch(e){ return null; }
}
/* un img.msym inconnu localement 404 -> on tente le téléchargement Scryfall une fois,
   repli texte {CODE} si vraiment introuvable (hors-ligne) */
if(typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__manaDlInit){
  window.__manaDlInit = true;
  document.addEventListener('error', e => {
    const im = e.target;
    if(!im || im.tagName !== 'IMG' || !im.classList || !im.classList.contains('msym') || !im.dataset.msym) return;
    if(im.dataset.msymBusy) return;
    im.dataset.msymBusy = '1';
    const code = im.dataset.msym;
    fetchManaSym(code).then(url => {
      if(url){ im.src = url; return; }
      im.outerHTML = `<span class="msymt" title="{${esc(code)}}">{${esc(code)}}</span>`;
    });
  }, true);
}

/* "{2}{U}{R}" -> ["2","U","R"] */
function manaTokens(cost){
  return (String(cost || '').match(/\{[^}]+\}/g) || []).map(t => t.slice(1, -1));
}
/* un token -> <img> du SVG local ; si le code n'est pas dans le set local, l'img porte
   data-msym=<code> et le gestionnaire d'erreur ci-dessus télécharge le SVG à la volée */
function manaSymHTML(tok){
  const code = String(tok).replace('/', '').toUpperCase();
  if(!CODE_RE.test(code)) return `<span class="msymt" title="{${esc(tok)}}">{${esc(tok)}}</span>`;
  const alt = `alt="{${esc(tok)}}" title="{${esc(tok)}}"`;
  if(MANA_FILES.has(code)) return `<img class="msym" src="/assets/icons/mana/${code}.svg" ${alt}>`;
  const x = extraMap()[code];
  if(x) return `<img class="msym" src="${esc(x)}" ${alt}>`;
  return `<img class="msym" src="/assets/icons/mana/${code}.svg" data-msym="${code}" ${alt}>`;
}
/* coût complet -> HTML de symboles ; coût vide -> tiret */
function manaCostHTML(cost){
  const toks = manaTokens(cost);
  if(!toks.length) return '<span class="hint">—</span>';
  return toks.map(manaSymHTML).join('');
}
/* couleurs des pips d'un coût : {2W} compte W, {2} et {X} comptent incolore,
   les hybrides comptent chaque couleur */
function costColorCounts(cost){
  const c = {W:0,U:0,B:0,R:0,G:0,C:0};
  for(const t of manaTokens(cost)){
    const parts = t.replace('/', '').toUpperCase();
    const cols = [...parts].filter(p => 'WUBRG'.includes(p));
    if(cols.length){ cols.forEach(p => c[p]++); } else c.C++;
  }
  return c;
}

export { MANA_FILES, manaTokens, manaSymHTML, manaCostHTML, costColorCounts, fetchManaSym };
