"use strict";
/* ============================================================
   VUE ARCHÉTYPES (branche dev-archetype)
   - barre de filtres : format + archétype (selects), jauge de
     dates à 2 curseurs (.evrange, bornes = /api/decks/meta via
     loadFmtMeta/t8dateBounds de decks.js) + 2 date pickers calendrier
     (input[type=date]) synchronisés avec la frise
   - panneau unique #archdv : en-tête (dv-head) + visualiseur de
     deck partagé (renderDeckViewer de decks.js)
       · mode agrégat : liste main+sideboard fusionnée (quantités
         moyennes + % d'inclusion), colonne droite = tableau des
         decks de l'archétype (joueur, date, joueurs, position ;
         tri date décroissante, filtré par la jauge, paginé 25/page
         comme l'onglet Decks MTGTop8 : précédent / n° de page / suivant)
       · clic sur une ligne du tableau : la liste du milieu devient
         celle du deck et le titre passe en mode deck (joueur, nom,
         tournoi… via dvHeadT8, comme la popup MTGTop8) ; clic sur
         le nom de l'archétype au-dessus du tableau -> retour à
         l'agrégat dans la liste du milieu
   ============================================================ */
import { FMT_NAMES, esc, norm, fmtName, frDate } from '../core/util.js';
import { collection } from '../core/model.js';
import { ordOf, isoOf } from '../core/pricedb.js';
import { parseLists } from '../core/decks.js';
import { gatherMeta, renderDeckViewer, loadFmtMeta, t8dateBounds, analyzeList, dvHeadT8 } from './decks.js';
import { R } from '../core/registry.js';

/* état conservé entre les visites (comme les filtres de l'onglet Decks) */
let ar = { fmt: 'PAU', arch: null, deck: null, page: 1, low5: false, dateFrom: null, dateTo: null, _rt: null };
const LOW_TX = 0.05;   // seuil du bouton « Masquer < 5 % » (taux de présence)
let agg = null;   // { rows, total } — cartes agrégées courantes de l'archétype
let tbl = null;   // { rows, total, page, pages } — decks du tableau de droite (paginé)
const TBL_LIMIT = 25;   // decks par page, comme l'onglet Decks MTGTop8

/* archétypes du format courant + nb de decks, sur la plage de dates courante (top 500 via /api/decks/stats?fmt=&dateFrom=&dateTo=) */
async function archOptions(){
  const q = new URLSearchParams({ fmt: ar.fmt });
  if(ar.dateFrom != null) q.set('dateFrom', isoOf(ar.dateFrom));
  if(ar.dateTo != null) q.set('dateTo', isoOf(ar.dateTo));
  let j = null;
  try{ j = await (await fetch('/api/decks/stats?' + q.toString())).json(); }catch(e){}
  return { list: (j && j.ok && j.archetypes) ? j.archetypes : [], total: (j && j.ok) ? (j.total || 0) : 0 };
}
/* libellé d'option du dropdown : « Archétype (N decks · P %) » — P = part du metagame sur la période (N / total decks du format) */
function archOptionLabel(a, total){
  const pct = total ? a.n/total*100 : 0;
  const ptxt = (pct > 0 && pct < 10) ? pct.toFixed(1).replace('.', ',') + ' %' : Math.round(pct) + ' %';
  return `${esc(a.arch)} (${a.n.toLocaleString('fr-FR')} decks · ${ptxt})`;
}
/* met à jour les options du select archétype (compteurs dynamiques) sans perdre la sélection ni le handler */
async function refreshArchOptions(app){
  const sel = app.querySelector('#a-arch');
  if(!sel) return;
  const counts = await archOptions();
  sel.innerHTML = '<option value="">Archétype…</option>' +
    counts.list.map(a => `<option value="${esc(a.arch)}" ${a.arch === ar.arch ? 'selected' : ''}>${archOptionLabel(a, counts.total)}</option>`).join('');
}

async function vArchetypes(app){
  await loadFmtMeta();
  const b = t8dateBounds();
  if(ar.dateFrom === null || ar.dateTo === null){ ar.dateFrom = b.min; ar.dateTo = b.max; }
  const counts = await archOptions();
  const archs = counts.list;
  app.innerHTML = `
  <div class="panel ar-filters">
    <div class="row ar-frow">
      <select id="a-fmt" title="Format">${Object.entries(FMT_NAMES).map(([k,v]) => `<option value="${k}" ${k===ar.fmt?'selected':''}>${esc(v)}</option>`).join('')}</select>
      <select id="a-arch" title="Archétype">
        <option value="">Archétype…</option>
        ${archs.map(a => `<option value="${esc(a.arch)}" ${a.arch===ar.arch?'selected':''}>${archOptionLabel(a, counts.total)}</option>`).join('')}
      </select>
      <button type="button" class="btn ghost${ar.low5 ? ' active' : ''}" id="a-low5" title="Masquer les cartes dont l’intégration est inférieure à 5 %">Masquer les cartes dont l’intégration est inférieure à 5 %</button>
    </div>
    <div class="row" style="margin-top:12px">
      <span class="hint">Date :</span>
      <div class="evrange">
        <div class="ev-track"><div class="ev-fill" id="a-evfill"></div></div>
        <input type="range" id="a-evmin" min="${b.min}" max="${b.max}" step="1" value="${ar.dateFrom}">
        <input type="range" id="a-evmax" min="${b.min}" max="${b.max}" step="1" value="${ar.dateTo}">
        <div class="ev-labs"><span id="a-evlabmin">${frDate(isoOf(ar.dateFrom))}</span><span id="a-evlabmax">${frDate(isoOf(ar.dateTo))}</span></div>
      </div>
      <input type="date" id="a-dfrom" min="${isoOf(b.min)}" max="${isoOf(b.max)}" value="${isoOf(ar.dateFrom)}" title="Date de début (calendrier)">
      <span class="hint">→</span>
      <input type="date" id="a-dto" min="${isoOf(b.min)}" max="${isoOf(b.max)}" value="${isoOf(ar.dateTo)}" title="Date de fin (calendrier)">
    </div>
  </div>
  <div id="a-body">${ar.arch ? '<div class="panel" id="archdv"><p class="hint">Chargement…</p></div>'
    : `<div class="panel"><p class="hint">Choisissez un archétype dans le menu ci-dessus (${archs.length} archétypes en ${esc(fmtName(ar.fmt))} · ${counts.total.toLocaleString('fr-FR')} decks sur la période).</p></div>`}</div>`;
  app.querySelector('#a-fmt').onchange = e => { ar.fmt = e.target.value; ar.arch = null; ar.deck = null; vArchetypes(app); };
  app.querySelector('#a-arch').onchange = e => { ar.arch = e.target.value || null; ar.deck = null; if(ar.arch) renderArch(app); };
  app.querySelector('#a-low5').onclick = e => {   // bouton bascule : masquer les cartes à taux de présence < 5 %
    ar.low5 = !ar.low5;
    e.currentTarget.classList.toggle('active', ar.low5);
    if(ar.arch && !ar.deck) renderDV(app);
  };
  /* jauge de dates + date pickers calendrier : synchronisés dans les deux sens
     (même logique que l'onglet Decks : clamp, labels, debounce 250 ms) */
  const evmin = app.querySelector('#a-evmin'), evmax = app.querySelector('#a-evmax');
  const dfrom = app.querySelector('#a-dfrom'), dto = app.querySelector('#a-dto');
  const labs = () => {
    app.querySelector('#a-evlabmin').textContent = frDate(isoOf(+evmin.value));
    app.querySelector('#a-evlabmax').textContent = frDate(isoOf(+evmax.value));
    if(dfrom) dfrom.value = isoOf(+evmin.value);   // la frise met à jour les date pickers
    if(dto) dto.value = isoOf(+evmax.value);
    const f = app.querySelector('#a-evfill'), mn = +evmin.min, mx = +evmax.max;
    if(mx > mn){
      f.style.left  = ((+evmin.value - mn) / (mx - mn) * 100) + '%';
      f.style.right = (100 - (+evmax.value - mn) / (mx - mn) * 100) + '%';
    }
  };
  const commit = () => {
    clearTimeout(ar._rt);
    ar._rt = setTimeout(() => {
      ar.dateFrom = +evmin.value; ar.dateTo = +evmax.value;
      if(ar.arch) renderArch(app);   // la plage de dates re-filtre l'archétype (cartes) et le tableau des decks
      refreshArchOptions(app);       // compteurs du dropdown archétype mis à jour sur la période
    }, 250);
  };
  const onrange = () => {
    evmin.max = evmax.value; evmax.min = evmin.value;
    labs(); commit();
  };
  evmin.oninput = onrange; evmax.oninput = onrange;
  /* date picker -> curseurs de la frise */
  const ondate = () => {
    if(dfrom.value) evmin.value = String(Math.max(b.min, Math.min(b.max, ordOf(dfrom.value))));
    if(dto.value) evmax.value = String(Math.max(b.min, Math.min(b.max, ordOf(dto.value))));
    evmin.max = evmax.value; evmax.min = evmin.value;
    labs(); commit();
  };
  if(dfrom) dfrom.onchange = ondate;
  if(dto) dto.onchange = ondate;
  labs();
  if(ar.arch) await renderArch(app);
}

/* données de l'archétype : cartes agrégées (sideboard toujours inclus) + 1ʳᵉ page du tableau des decks */
async function renderArch(app){
  const body = app.querySelector('#a-body');
  if(!body) return;
  body.innerHTML = '<div class="panel" id="archdv"><p class="hint">Chargement…</p></div>';
  bindArchDv(app);
  ar.page = 1;
  const qa = new URLSearchParams({ fmt: ar.fmt, arch: ar.arch, side: '1', limit: '2000' });   // limit=2000 : toutes les cartes de l'archétype, pour des totaux de groupe exacts
  if(ar.dateFrom != null) qa.set('dateFrom', isoOf(ar.dateFrom));   // la jauge de dates filtre aussi l'échantillon de l'archétype
  if(ar.dateTo != null) qa.set('dateTo', isoOf(ar.dateTo));
  let ja = null;
  try{
    ja = await (await fetch('/api/decks/arch?' + qa.toString())).json();
  }catch(e){}
  if(!ja || !ja.ok){ body.innerHTML = '<div class="panel" id="archdv"><p class="hint">⚠ Analyse indisponible (GET /api/decks/arch).</p></div>'; return; }
  await fetchTable();
  const total = ja.total;   // échantillon = nb de decks de l'archétype
  const rows = (ja.cards || []).map(c => {
    const taux = total ? c.decks/total : 0;                    // taux de présence global (main ∪ side)
    const tauxMain = total ? c.decksMain/total : 0;            // decks listant la carte / échantillon
    const tauxSide = total ? c.decksSide/total : 0;
    const moyMain = c.decksMain ? c.qtyMain/c.decksMain : 0;   // nombre moyen quand listée : qté totale / nb de decks listés
    const moySide = c.decksSide ? c.qtySide/c.decksSide : 0;
    const nbMain = tauxMain*moyMain;                           // nb carte = taux × nombre moyen (= qtyMain/total)
    const nbSide = tauxSide*moySide;
    return { n: c.card, taux, tauxMain, tauxSide, moyMain, moySide, nbMain, nbSide, nb: nbMain + nbSide };
  }).sort((a,b) => b.taux - a.taux || b.nb - a.nb);
  agg = { rows, total };
  await gatherMeta([...new Set(rows.map(r => r.n))]);
  await renderDV(app);
}

/* page courante du tableau des decks (search paginé, tri date décroissante, filtré par la jauge) */
async function fetchTable(){
  const q = new URLSearchParams({ view: 'decks', fmt: ar.fmt, arch: ar.arch, sort: 'date', dir: 'desc', page: String(ar.page || 1), limit: String(TBL_LIMIT) });
  if(ar.dateFrom != null) q.set('dateFrom', isoOf(ar.dateFrom));
  if(ar.dateTo != null) q.set('dateTo', isoOf(ar.dateTo));
  let j = null;
  try{ j = await (await fetch('/api/decks/search?' + q.toString())).json(); }catch(e){}
  const total = (j && j.ok) ? j.total : 0;
  tbl = { rows: (j && j.ok) ? j.rows : [], total, page: (j && j.ok) ? j.page : (ar.page || 1), pages: Math.max(1, Math.ceil(total / TBL_LIMIT)) };
}

/* tableau des decks + pagination (précédent / n° de page / suivant), comme l'onglet Decks MTGTop8 */
function tableHTML(){
  const rows = tbl.rows.map(d => `<tr data-did="${d[0]}" class="${ar.deck && ar.deck[0] === d[0] ? 'active' : ''}">
        <td class="c-nom" title="${esc(d[3]||'')} — ${esc(d[5]||'')}">${esc(d[5]||'—')}</td>
        <td class="c-date">${frDate(d[8])}</td>
        <td class="c-nb">${d[12] == null ? '—' : d[12]}</td>
        <td class="c-pos">#${d[2]}</td>
      </tr>`).join('') || '<tr><td colspan="4" class="hint">Aucun deck.</td></tr>';
  const page = tbl.page, pages = tbl.pages, win = 2;
  const btns = [];
  for(let p = 1; p <= pages; p++){
    if(p === 1 || p === pages || (p >= page - win && p <= page + win))
      btns.push(`<button type="button" class="btn ghost pg${p === page ? ' active' : ''}" data-page="${p}">${p}</button>`);
    else if(btns.length && !btns[btns.length-1].includes('…')) btns.push('<span class="hint">…</span>');
  }
  return `<div class="archdecks"><table>
      <thead><tr><th class="c-nom">Joueur</th><th class="c-date">Date</th><th class="c-nb">Joueurs</th><th class="c-pos">Pos</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="row archpg">
      <button type="button" class="btn ghost" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Précédent</button>
      ${btns.join('')}
      <button type="button" class="btn ghost" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>Suivant</button>
      <span class="hint">Page ${page}/${pages} - ${tbl.total.toLocaleString('fr-FR')} decks</span>
    </div>`;
}

/* re-rendu du seul tableau (changement de page) sans toucher au reste du panneau */
function patchTable(app){
  const box = app.querySelector('#archdv #archtbl');
  if(box) box.innerHTML = tableHTML();
}

/* (re)rendu du panneau #archdv : mode agrégat, ou deck sélectionné dans le tableau */
async function renderDV(app){
  const root = app.querySelector('#archdv');
  if(!root || !agg || !tbl) return;
  root.innerHTML = '<p class="hint">Chargement…</p>';
  const edh = ar.fmt === 'EDH';   // Duel Commander : la section side s'appelle « Commander » et passe avant les lands
  let headHTML, list, sideList = [], need, cardStats = null;
  if(ar.deck){
    const d = ar.deck;
    const { main, side } = parseLists(d[10], d[11]);
    await gatherMeta([...new Set(main.concat(side).map(([n]) => n))]);
    const a = analyzeList(main, side, true);
    headHTML = dvHeadT8(d, a);          // titre mode deck : nom, joueur, tournoi… (comme la popup MTGTop8)
    list = main; sideList = side;       // sideboard en section dédiée de la liste (colonne droite = tableau des decks)
    need = a.need;
  }else{
    list = []; sideList = [];
    agg.rows.forEach(r => {
      // Nb carte maindeck (valeur exacte ; l'arrondi à 0,1 n'est fait qu'à l'affichage via fmtQty) ; bouton « Masquer < 5 % » : taux du board de la ligne
      if(r.nbMain > 0 && (!ar.low5 || r.tauxMain >= LOW_TX)) list.push([r.n, r.nbMain]);
      if(r.nbSide > 0 && (!ar.low5 || r.tauxSide >= LOW_TX)) sideList.push([r.n, r.nbSide]);   // Nb carte sideboard
    });
    need = new Map();
    cardStats = new Map();
    agg.rows.forEach(r => {
      const k = norm(r.n);   // nb carte total (main + side) pour la pastille collection
      need.set(k, [r.n, r.nb, Math.min(collection[k]?.qty||0, r.nb)]);
      cardStats.set(k, { main: { taux: r.tauxMain, moy: r.moyMain, nb: r.nbMain },
                         side: { taux: r.tauxSide, moy: r.moySide, nb: r.nbSide } });
    });
    headHTML = `<div class="col"><h2 class="dv-h2"><span class="ar-prefix">Archétype :</span> ${esc(ar.arch)} <span class="fmt">${esc(fmtName(ar.fmt))}</span></h2>
      <p class="hint" style="margin:4px 0 0">${tbl.total.toLocaleString('fr-FR')} decks · ${agg.rows.length} cartes suivies (main + ${edh ? 'commander' : 'sideboard'}) · quantités moyennes</p></div>
      <div class="dv-kpi">
        <div class="box"><div class="v warn">${tbl.total.toLocaleString('fr-FR')}</div><div class="l">decks</div></div>
      </div>`;
  }
  /* colonne droite : nom de l'archétype (clic = retour à l'agrégat) + tableau des decks paginé */
  const rightHTML = `
    <div class="dvh-group"><h4><span class="link" data-archback title="Retour à l’archétype (liste agrégée)">${esc(ar.arch)}</span> <span class="cnt">(${tbl.total.toLocaleString('fr-FR')} decks)</span><span class="rule"></span></h4>
    <div id="archtbl">${tableHTML()}</div>
    </div>`;
  renderDeckViewer(root, { headHTML, main: list, side: sideList, need, cardStats, sideInList: true,
    sideLabel: edh ? 'Commander' : 'Sideboard', sideFirst: edh, rightHTML });
}

/* clic délégué sur #archdv (le panneau persiste, seul son innerHTML est remplacé) :
   bouton de page -> nouvelle page du tableau ; ligne du tableau -> affiche le deck ;
   nom d'archétype -> retour à l'agrégat */
function bindArchDv(app){
  const root = app.querySelector('#archdv');
  if(!root || root.dataset.bound) return;
  root.dataset.bound = '1';
  root.addEventListener('click', async e => {
    if(e.target.closest('[data-archback]')){ ar.deck = null; renderDV(app); return; }
    const pg = e.target.closest('[data-page]');
    if(pg && !pg.disabled){
      const p = +pg.dataset.page;
      if(tbl && p !== ar.page && p >= 1 && p <= tbl.pages){ ar.page = p; await fetchTable(); patchTable(app); }
      return;
    }
    const tr = e.target.closest('tr[data-did]');
    if(!tr) return;
    const did = +tr.dataset.did;
    if(ar.deck && ar.deck[0] === did) return;
    let j = null;
    try{ j = await (await fetch('/api/decks/deck?did=' + did)).json(); }catch(e){}
    if(j && j.ok && j.deck){ ar.deck = j.deck; renderDV(app); }
  });
}

R.views.archetypes = vArchetypes;

export { vArchetypes };
