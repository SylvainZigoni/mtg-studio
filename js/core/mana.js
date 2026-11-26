"use strict";
/* ============================================================
   Symboles de mana servis localement : assets/icons/mana/<CODE>.svg
   (SVG officiels Scryfall, téléchargés une fois pour toutes via
   price_cache/fetch_symbols.py — ce sont des visuels/métadonnées,
   aucun prix : les prix restent exclusifs à prices.db).
   ============================================================ */
import { esc } from './util.js';

/* codes de fichiers présents dans assets/icons/mana/ (voir fetch_symbols.py) */
const MANA_FILES = new Set(
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20].map(String)
  .concat(['W','U','B','R','G','C','X','Y','Z','S','P','E','T','Q'])
  .concat(['WU','UB','BR','RG','GW','WP','UP','BP','RP','GP','2W','2U','2B','2R','2G'])
);

/* "{2}{U}{R}" -> ["2","U","R"] */
function manaTokens(cost){
  return (String(cost || '').match(/\{[^}]+\}/g) || []).map(t => t.slice(1, -1));
}
/* un token -> <img> du SVG local, repli texte si le fichier n'existe pas */
function manaSymHTML(tok){
  const code = String(tok).replace('/', '').toUpperCase();
  if(MANA_FILES.has(code)) return `<img class="msym" src="/assets/icons/mana/${code}.svg" alt="{${esc(tok)}}" title="{${esc(tok)}}">`;
  return `<span class="msymt" title="{${esc(tok)}}">{${esc(tok)}}</span>`;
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

export { MANA_FILES, manaTokens, manaSymHTML, manaCostHTML, costColorCounts };
