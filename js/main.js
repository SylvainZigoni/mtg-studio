"use strict";
/* ============================================================
   MTG Studio — point d'entrée (js/main.js)
   Collection + Decks MTGTop8 2026 + Matchs + Stats + Tags
   Version 2026-11-30b (phase 2 : serveur Node zéro-dep dans server/, client en modules ES) */

import { $, esc, norm } from './core/util.js';
import { pullState, myDecks } from './core/model.js';
import { sfAutocomplete } from './core/scryfall.js';
import { loadPriceDays } from './core/pricedb.js';
import { R, S } from './core/registry.js';
import { currentTheme, applyTheme, toggleTheme } from './core/themes.js';
import './views/collection.js';
import './views/browse.js';
import './views/decks.js';
import './views/archetypes.js';
import './views/matches.js';
import './views/stats.js';
import './views/cardinfo.js';
import './views/mydecks.js';
import './views/market.js';
import './views/statscoll.js';
import './views/settings.js';

/* ---------------- garde-fou de démarrage ----------------
   Si index.html et js/main.js ne sont pas de la même version (ou si une erreur
   précoce survient), on l'affiche dans le loader au lieu de tourner dans le vide. */
window.addEventListener('error', e => {
  const m = document.getElementById('loadmsg');
  if(m) m.textContent = '⚠ Erreur au chargement : ' + (e.message || e.type) +
    ' — vérifiez que index.html et js/ sont de la même version (retéléchargez-les ensemble).';
});

/* ============================================================
   ROUTAGE (menu burger latéral)
   ============================================================ */
function setView(v){
  S.view = v;
  document.querySelectorAll('.side-link').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  if(window.matchMedia('(max-width:900px)').matches) document.body.classList.remove('sideopen');
  render();
}
document.querySelectorAll('.side-link').forEach(b => b.onclick = () => {
  if(b.dataset.grp != null) return;           // les titres de groupe ne naviguent pas
  setView(b.dataset.view);
});
document.querySelectorAll('.side-link[data-grp]').forEach(b => b.onclick = () => {
  const g = b.closest('.side-group'); g.classList.toggle('open');
});
$('#burger') && ($('#burger').onclick = () => {
  if(window.matchMedia('(max-width:900px)').matches) document.body.classList.toggle('sideopen');
  else document.body.classList.toggle('sideoff');
});
$('#scrim') && ($('#scrim').onclick = () => document.body.classList.remove('sideopen'));
/* ---- switch dark / light dans le header (icônes sun=lightmode, moon=darkmode) ---- */
applyTheme(currentTheme());   // normalise l'id stocké (ex. refreshing-summer -> lightmode)
const syncThemeToggle = () => {
  const b = $('#theme-toggle'); if(!b) return;
  b.title = currentTheme() === 'darkmode' ? 'Passer en light mode' : 'Passer en dark mode';
};
$('#theme-toggle') && ($('#theme-toggle').onclick = () => { toggleTheme(); syncThemeToggle(); });
syncThemeToggle();
/* la sidebar fixed démarre sous la topbar : on mesure la hauteur réelle de la topbar
   (elle wrap sur les fenêtres étroites) pour éviter tout chevauchement */
const syncTopbarH = () => {
  const tb = $('#topbar');
  if(tb) document.documentElement.style.setProperty('--topbar-h', tb.offsetHeight + 'px');
};
syncTopbarH();
window.addEventListener('resize', syncTopbarH);
if(window.ResizeObserver && $('#topbar')) new ResizeObserver(syncTopbarH).observe($('#topbar'));
function render(){
  const app = $('#app');
  document.querySelectorAll('.side-link').forEach(b => b.classList.toggle('active', !b.dataset.grp && b.dataset.view === S.view));
  return (R.views[S.view] || R.views.collection)(app);   // promesse si la vue est async (await au boot)
}
/* ---- recherche globale (sidebar) : cartes, decks MTGTop8, archétypes, decks perso ---- */
if($('#globsearch') && $('#gsugg')){
const inp = $('#globsearch'), sugg = $('#gsugg');
  let t = null, mode = null, hits = [];
  inp.addEventListener('input', () => {
    clearTimeout(t);
    const q = inp.value.trim();
    if(!q){ sugg.style.display='none'; return; }
    t = setTimeout(async () => {
      const k = norm(q);
      // 1. decks perso
      const mine = myDecks.filter(d => norm(d.name).includes(k) || norm(d.format).includes(k));
      // 2. decks MTGTop8 (nom, archétype, joueur) — max 8, via le serveur
      let t8 = [];
      try{
        const rj = await (await fetch('/api/decks/search?view=decks&q=' + encodeURIComponent(q) + '&limit=8')).json();
        if(rj.ok) t8 = rj.rows;
      }catch(e){}
      // 3. cartes (autocomplétion multilingue)
      let cards = [];
      try{ cards = await sfAutocomplete(q); }catch(e){}
      cards = cards.slice(0, 8);
      hits = {mine, t8, cards};
      mode = mine.length || t8.length ? 'mixed' : 'cards';
      sugg.innerHTML = `
        ${mine.length ? `<div class="sughead">Decks perso</div>` + mine.map(d =>
          `<div class="sug" data-kind="mydeck" data-id="${d.id}">🧩 ${esc(d.name)} <span class="hint">${esc(d.format)}</span></div>`).join('') : ''}
        ${t8.length ? `<div class="sughead">Decks MTGTop8</div>` + t8.map(d =>
          `<div class="sug" data-kind="t8deck" data-id="${esc(d[0])}">🏆 ${esc(d[3]||'')} <span class="hint">${esc(d[4]||'')}</span></div>`).join('') : ''}
        ${cards.length ? `<div class="sughead">Cartes</div>` + cards.map(n =>
          `<div class="sug" data-kind="card" data-id="${esc(n)}">🃏 ${esc(n)}</div>`).join('') : ''}
        ${!mine.length && !t8.length && !cards.length ? `<div class="sug hint">Aucun résultat</div>` : ''}`;
      sugg.style.display='block';
    }, 220);
  });
  sugg.addEventListener('mousedown', async e => {
    const it = e.target.closest('.sug'); if(!it) return;
    inp.value=''; sugg.style.display='none';
    if(it.dataset.kind === 'card'){
      // résultat carte -> popup fiche carte (1re impression)
      R.showCardInfo(it.dataset.id);
    }
    else if(it.dataset.kind === 't8deck') R.showDeckByDid(+it.dataset.id);
    else if(it.dataset.kind === 'mydeck'){ R.setView('mydecks'); R.openMyDeck(it.dataset.id); }
  });
}
if(!$('#sidebar') || !$('#burger')){
  const m = document.getElementById('loadmsg');
  if(m) m.textContent = '⚠ index.html et js/main.js ne sont pas de la même version : retéléchargez les deux derniers fichiers publiés et remplacez-les ensemble.';
}


R.setView = setView;
window.__booted = true;

pullState().then(async () => {
  loadPriceDays();   // jours historisés (timeline) : réponse minuscule, hors impact
  // 1er rendu APRÈS la 1re page de la vue : le panneau n'est peint qu'une fois, avec ses
  // données (évite le layout shift CLS au boot). Decks MTGTop8 servis à la demande.
  // PAS de /api/prices/last au boot (~2,5 Mo gzip) : la map des prix est chargée à la
  // demande par les vues qui en ont besoin (loadLastPrices) — le 1er paint (LCP) n'attend
  // plus dessus, et la vue collection tient de toute façon ses prix du serveur (e.price).
  await render();
  const l = document.getElementById('loader');
  if(l) l.style.display = 'none';
});
// mise à jour quotidienne des prix (AllPricesToday → prices.db), 1×/jour côté serveur
fetch('/api/price/today', {method:'POST'}).catch(() => {});

