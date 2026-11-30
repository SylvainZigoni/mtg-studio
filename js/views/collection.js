import { $, esc, norm, eur, CONDS, COND_LABEL, LANGS, TYPES_LIST, langFlagHTML } from '../core/util.js';
import { tags, saveTags, setTags,
         collPage, collQtyPairs, collAdd, collPatch, collRemove, collBulk, collImport, collExport } from '../core/model.js';
import { sfAutocomplete, sfArtists, sfPrints, sfSetPrints, getPrintCache, sfSets } from '../core/scryfall.js';
import { cardImgTag, cardImgCDN } from '../core/cardimg.js';
import { openModal, closeModal, priceRangeHTML, wirePriceRange } from '../ui.js';
import { R } from '../core/registry.js';
import { dbFoil, loadLastPrices } from '../core/pricedb.js';

/* ============================================================
   VUE COLLECTION — 100 % pilotée par l'API (/api/collection/*) :
   la collection n'est PAS chargée en mémoire au boot. Le serveur
   renvoie une page filtrée/triée avec les métadonnées+prix joints
   depuis prices.db ; les mutations sont unitaires (entry/patch/
   remove/bulk) puis la page courante est rechargée.
   ============================================================ */
/* état de la vue collection */
let collF = {q:'', tags:[], colors:[], types:[], cmc:'', pmin:'', pmax:'', set:'', artist:'', reserved:false, foil:'', signed:false};
let collSort = '', collView = 'list', collChecked = new Set();
let collPageN = 1, collPageSize = 100;   // pagination serveur
let collResp = null;                     // dernière réponse /api/collection {total,page,limit,pages,filteredValue,stats,rows}
let collErr = null;                      // dernière erreur de fetchCollPage (affichée si le 1er fetch du boot échoue)
function setCollSort(v){ collSort = v; }

/* mêmes tris que la recherche avancée (cf. ADV_SORTS dans browse.js) */
const COLL_SORTS = [
  ['','Par défaut (nom A → Z)'],
  ['name-asc','Nom A → Z'], ['name-desc','Nom Z → A'],
  ['date-asc',"Date d'impression ↑"], ['date-desc',"Date d'impression ↓"],
  ['set-asc',"Nom d'édition A → Z"], ['set-desc',"Nom d'édition Z → A"],
  ['price-asc','Prix croissant'], ['price-desc','Prix décroissant'],
  ['val-asc','Valeur dans la collection ↑'], ['val-desc','Valeur dans la collection ↓'],
  ['type','Type de carte'],
  ['cmc-asc','Coût de mana ↑'], ['cmc-desc','Coût de mana ↓'],
];

const RAR_COLORS = { mythic:'#B94421', rare:'#CCB473', uncommon:'#CECECE', common:'#2B2728' };
function rarityDotHTML(p){
  const rar = (p && p.rarity) || '';
  const isToken = rar === 'token' || /token/i.test((p && p.type_line) || '');
  if(isToken) return `<span class="rarity-dot rarity-token" title="Token">T</span>`;
  if(RAR_COLORS[rar]) return `<span class="rarity-dot" style="background:${RAR_COLORS[rar]};border-color:${RAR_COLORS[rar]}" title="${esc(rar)}"></span>`;
  return '';
}

async function vCollection(app){
  // conserve le focus si on est en train de taper dans une barre de recherche (le re-rendu recrée le DOM)
  const ae = document.activeElement;
  const refocus = ae && (ae.id === 'fq' || ae.id === 'fartist') ? { id: ae.id, pos: ae.selectionStart } : null;
  const firstPaint = !collResp;
  if(firstPaint) await fetchCollPage();   // boot : 1re page dispo AVANT le 1er paint du panneau (évite le layout shift CLS)
  const st = collResp && collResp.stats;
  const tagCounts = (st && st.tagCounts) || {};
  const checked = collChecked;
  app.innerHTML = `
  <div class="panel">
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h3 id="collhead">${st ? `Ma collection — ${st.qty} exemplaires · ${st.distinct} cartes différentes · ${eur(st.value)}${collResp.total!==st.entries?` · ${collResp.total}/${st.entries} groupes affichés`:''}` : 'Ma collection — chargement…'}</h3>
      <div class="row">
        <button class="btn ghost" id="viewbtn">${collView==='list'?'▦ Vue vignettes':'☰ Vue liste'}</button>
        <button class="btn ghost" id="expbtn">Exporter</button>
        <button class="btn ghost" id="impbtn">Importer</button>
        <input type="file" id="impfile" accept=".json" style="display:none">
      </div>
    </div>

    <div class="filterbar">
      <div class="suggbox" style="flex:1;min-width:260px">
        <input type="text" id="fq" placeholder="Nom de carte, toutes langues (Lord of Atlantis, Seigneur de l'Atlantide…)" autocomplete="off" value="${esc(collF.q)}" style="width:100%">
        <div class="suggestions" id="fqsugg" style="display:none"></div>
      </div>
      <div class="suggbox" style="min-width:170px">
        <input type="text" id="fartist" placeholder="Artiste, ex: Rebecca Guay" value="${esc(collF.artist)}" autocomplete="off" style="width:100%">
        <div class="suggestions" id="fartistsugg" style="display:none"></div>
      </div>
      <span class="colorpick" id="fpick-colors">
        ${['W','U','B','R','G'].map(c => `<span data-c="${c}" class="${collF.colors.includes(c)?'on':''}"
          style="color:${({W:'var(--cW)',U:'var(--cU)',B:'var(--cB)',R:'var(--cR)',G:'var(--cG)'})[c]}">${c}</span>`).join('')}
      </span>
      <div class="multisel" id="fpick-types">
        <button class="btn ghost" style="padding:6px 10px">Type : ${collF.types.length||'tous'} ▾</button>
        <div class="opts">${TYPES_LIST.map(t => `<label><input type="checkbox" value="${t}" ${collF.types.includes(t)?'checked':''}> ${t}</label>`).join('')}</div>
      </div>
      <select id="fcmc">
        <option value="">Coût : tous</option>
        ${[0,1,2,3,4,5,6,'7+'].map(v => `<option value="${v}" ${String(collF.cmc)===String(v)?'selected':''}>CMC ${v}${v==='7+'?'+':''}</option>`).join('')}
      </select>
      ${priceRangeHTML()}
      <select id="fset"><option value="">Extension : toutes</option></select>
      <select id="fsort" title="Trier la collection">
        ${COLL_SORTS.map(([v,l]) => `<option value="${v}" ${collSort===v?'selected':''}>Tri : ${l}</option>`).join('')}
      </select>
      <label class="row" style="gap:6px" title="Ne garder que les cartes de la Reserved List">
        <input type="checkbox" id="freserved" ${collF.reserved?'checked':''}> Reserved List
      </label>
      <select id="ffoil" title="Finition foil">
        <option value="0" ${collF.foil==='0'?'selected':''}>Non foil</option>
        <option value="1" ${collF.foil==='1'?'selected':''}>Foil seulement</option>
        <option value="" ${collF.foil===''?'selected':''}>Foil et non foil</option>
      </select>
      <label class="row" style="gap:6px" title="Ne garder que les exemplaires signés">
        <input type="checkbox" id="fsigned" ${collF.signed?'checked':''}> Signée
      </label>
      <button class="btn ghost" id="freset">Réinitialiser</button>
    </div>

    <div class="row" style="margin:8px 0">
      <span class="binderchip ${collF.tags.length?'':'active'}" data-t="__all">Tous${st?` (${st.qty})`:''}</span>
      ${tags.map(t => `<span class="binderchip ${collF.tags.includes(t)?'active':''}" data-t="${esc(t)}" title="Filtrer">${esc(t)} (${tagCounts[t]||0}) <span class="x" data-deltag="${esc(t)}" title="Supprimer ce tag partout">✕</span></span>`).join('')}
      <button class="btn ghost" id="newtag" style="padding:4px 10px">+ tag</button>
    </div>

    ${checked.size ? `<div class="bulkbar">
      <b id="bulkcount">${checked.size} sélectionné(s)</b>
      <button class="btn ghost" id="selall">Tout (dé)sélectionner</button>
      <button class="btn ghost" id="selnone">Aucun</button>
      <select id="bulktags">${tags.map(t=>`<option value="${esc(t)}">${esc(t)}</option>`).join('')}</select>
      <button class="btn" id="bulkadd">+ tag</button>
      <button class="btn ghost" id="bulkdel">− tag</button>
      <button class="btn ghost" id="bulkedit">✏ Modifier</button>
      <button class="btn danger" id="bulkrm">Supprimer de la collection</button>
      ${checked.size === 1 && collResp && collResp.rows.length ? (() => { const e = collResp.rows.find(r => r.id === [...checked][0]); return e ? `
      <span class="hint">·</span>
      <select id="eb-set" title="Édition"></select>
      <select id="eb-lang" title="Langue"></select>
      <select id="eb-cond" title="État">${CONDS.map(([v,l])=>`<option value="${v}" ${v===(e.cond||'NM')?'selected':''}>${v} — ${l}</option>`).join('')}</select>
      <label class="row" style="gap:4px" title="Foil"><input type="checkbox" id="eb-foil" ${e.foil?'checked':''}> Foil</label>
      <label class="row" style="gap:4px" title="Signée"><input type="checkbox" id="eb-signed" ${e.signed?'checked':''}> Signée</label>
      <select id="eb-tags" multiple size="3" style="min-width:130px" title="Tags">${tags.map(t=>`<option ${((e.tags||[]).includes(t))?'selected':''}>${esc(t)}</option>`).join('')}</select>
      <button class="btn" id="eb-save" title="Enregistrer les modifications sur cette carte">💾 Enregistrer</button>` : ''; })() : ''}
    </div>` : ''}

    <div class="row" style="margin:6px 0">
      <label class="row" style="gap:6px;cursor:pointer" title="Cocher toutes les cartes affichées (page courante)">
        <input type="checkbox" id="selallchk"> <span id="selalllab">Sélectionner tout</span>
      </label>
    </div>

    <div id="collrows">${collResp ? (collView === 'grid' ? collGridHTML(collResp.rows) : collTableHTML(collResp.rows)) : `<p class="hint">${collErr ? '⚠ ' + esc(collErr.message) : 'Chargement…'}</p>`}</div>
    <div id="collpager"></div>
    <p class="hint" style="margin-top:10px" id="collvalue">Valeur des cartes affichées : calcul…</p>
  </div>`;
  if(refocus){ const el = app.querySelector('#' + refocus.id); if(el){ el.focus(); if(refocus.pos != null){ try{ el.setSelectionRange(refocus.pos, refocus.pos); }catch(e){} } } }
  bindShell(app);
  if(collResp){ renderRows(app); fillSetSelect(app, collResp); }
  if(!firstPaint || !collResp) loadPage(app);   // hors 1er rendu : re-fetch serveur de la page (données fraîches, comme avant)
}

/* fetch la page courante auprès du serveur (SANS toucher au DOM) et met à jour collResp */
async function fetchCollPage(){
  const params = {
    page: String(collPageN), limit: String(collPageSize), sort: collSort || 'name-asc',
    q: collF.q, tags: collF.tags.join(','), set: collF.set, foil: collF.foil,
    signed: collF.signed ? '1' : '', reserved: collF.reserved ? '1' : '',
    colors: collF.colors.join(','), types: collF.types.join(','), cmc: collF.cmc,
    artist: collF.artist, pmin: collF.pmin, pmax: collF.pmax,
  };
  let j;
  try{ j = await collPage(params); collErr = null; }
  catch(e){ collErr = e; return null; }
  if(j.page > j.pages && j.pages >= 1){ collPageN = j.pages; return fetchCollPage(); }
  collResp = j;
  return j;
}

/* recharge la page courante puis réaffiche lignes + pager + KPIs */
async function loadPage(app){
  const rowsEl0 = app.querySelector('#collrows');
  if(rowsEl0) rowsEl0.innerHTML = '<p class="hint">Chargement…</p>';
  const j = await fetchCollPage();
  if(!app.querySelector('#collrows')) return;   // l'utilisateur a changé de vue entre-temps
  if(!j){ const el = app.querySelector('#collrows'); if(el) el.innerHTML = `<p class="hint">⚠ ${esc((collErr && collErr.message) || 'erreur')}</p>`; return; }
  renderRows(app);
  fillSetSelect(app, j);
}

/* select des éditions possédées (depuis stats.perSet, noms via le cache sfSets) */
async function fillSetSelect(app, j){
  const sel = app.querySelector('#fset');
  if(!sel) return;
  let setNames = {};
  try{ for(const s of await sfSets()) setNames[String(s.code).toUpperCase()] = s.name; }catch(e){}
  const codes = Object.keys(j.stats.perSet || {})
    .sort((a,b) => String(setNames[a]||a).localeCompare(String(setNames[b]||b), 'fr', {sensitivity:'base'}));
  sel.innerHTML = `<option value="">Extension : toutes</option>` +
    codes.map(c => `<option value="${esc(c)}" ${String(collF.set).toUpperCase()===c?'selected':''}>${esc(setNames[c] || c)}</option>`).join('');
  sel.onchange = e => { collF.set = e.target.value; collPageN = 1; loadPage(app); };
}

/* vignettes de la collection : lazy MANUEL (IntersectionObserver, rootMargin étroit) —
   le loading="lazy" natif charge ~3 000 px d'avance, ce qui alourdit le Speed Index au boot */
const thumbIO = ('IntersectionObserver' in window) ? new IntersectionObserver(es => {
  for(const en of es){
    if(!en.isIntersecting) continue;
    const im = en.target;
    if(im.dataset.src){ im.src = im.dataset.src; delete im.dataset.src; }
    thumbIO.unobserve(im);
  }
}, { rootMargin: '160px' }) : null;
function armLazyThumbs(box){
  if(!thumbIO || !box) return;
  box.querySelectorAll('img[data-cardimg]').forEach(im => {
    if(im.getAttribute('src') && !im.dataset.src){ im.dataset.src = im.getAttribute('src'); im.removeAttribute('src'); thumbIO.observe(im); }
  });
}

function renderRows(app){
  const j = collResp; if(!j) return;
  const rows = j.rows;
  const head = app.querySelector('#collhead');
  if(head) head.innerHTML = `Ma collection — ${j.stats.qty} exemplaires · ${j.stats.distinct} cartes différentes · ${eur(j.stats.value)}${j.total!==j.stats.entries?` · ${j.total}/${j.stats.entries} groupes affichés`:''}`;
  const rowsEl = app.querySelector('#collrows');
  if(rowsEl){ rowsEl.innerHTML = collView === 'grid' ? collGridHTML(rows) : collTableHTML(rows); armLazyThumbs(rowsEl); }
  const pg = app.querySelector('#collpager');
  if(pg) pg.innerHTML = j.pages > 1 ? `<div class="row" style="margin-top:10px;justify-content:space-between;flex-wrap:wrap;gap:8px">
    <span class="hint">Page ${j.page}/${j.pages} — ${j.total} groupe(s) filtré(s)</span>
    <div class="row" style="gap:6px">
      <button class="btn ghost" id="pgprev" ${j.page<=1?'disabled':''}>‹ Précédente</button>
      <button class="btn ghost" id="pgnext" ${j.page>=j.pages?'disabled':''}>Suivante ›</button>
      <select id="pgsize" title="Groupes par page">${[50,100,200,500].map(n=>`<option value="${n}" ${collPageSize===n?'selected':''}>${n} / page</option>`).join('')}</select>
    </div></div>` : '';
  const lab = app.querySelector('#selalllab');
  if(lab) lab.textContent = `Sélectionner tout (${rows.length} affiché${rows.length>1?'s':''})`;
  const cv = app.querySelector('#collvalue');
  if(cv) cv.textContent = `Valeur des groupes filtrés : ${eur(j.filteredValue)} — page ${j.page}/${j.pages} (${rows.length} lignes)`;
  // bornes de la jauge de prix élargies aux prix de la page (jamais resserrées)
  let pmn = null, pmx = null;
  for(const e of rows){ if(e.price != null){ if(pmn==null || e.price<pmn) pmn=e.price; if(pmx==null || e.price>pmx) pmx=e.price; } }
  wirePriceRange(app, collF, () => { collPageN = 1; loadPage(app); }, (pmx != null && pmx > 0) ? [pmn || 0, pmx] : null);
  const pgprev = app.querySelector('#pgprev'), pgnext = app.querySelector('#pgnext'), pgsize = app.querySelector('#pgsize');
  if(pgprev) pgprev.onclick = () => { if(j.page > 1){ collPageN = j.page - 1; loadPage(app); } };
  if(pgnext) pgnext.onclick = () => { collPageN = j.page + 1; loadPage(app); };
  if(pgsize) pgsize.onchange = e => { collPageSize = +e.target.value || 100; collPageN = 1; loadPage(app); };
  bindRows(app, rows);
}

function collTableHTML(rows){
  if(!rows.length) return `<p class="hint">Aucune carte ne correspond aux filtres. Collection vide ? Ajoutez des cartes depuis une tuile (recherche avancée, extensions…).</p>`;
  return `<table class="coll-list"><thead><tr>
    <th style="width:3%"></th><th style="width:8%"></th><th style="width:18%">Carte</th><th style="width:12%">Édition</th>
    <th style="width:12%">Qté</th><th style="width:12%">Prix</th><th style="width:16%">Valeur</th><th style="width:15%">Tags</th><th style="width:4%"></th>
  </tr></thead><tbody id="collbody">
  ${rows.map(e => {
    const pr = e.price;   // prix de la finition possédée, calculé côté serveur (prices.db)
    const rdot = rarityDotHTML(e);
    return `<tr class="entryrow" data-id="${esc(e.id)}">
      <td><input type="checkbox" class="rowchk" ${collChecked.has(e.id)?'checked':''}></td>
      <td>${e.sfid ? cardImgTag(e.sfid, 'small', 'collthumb cinfo', '', `data-name="${esc(e.name)}" data-set="${esc(e.set||'')}" data-cn="${esc(e.cn??'')}" data-zoom="${cardImgCDN(e.sfid, 'large')}" loading="lazy"`) : '<span class="hint">…</span>'}</td>
      <td><div class="cellname">${rdot}<span class="link cinfo" data-name="${esc(e.name)}" data-set="${esc(e.set||'')}" data-cn="${esc(e.cn??'')}">${esc(e.name)}</span></div><div class="pillrow">${langFlagHTML(e.lang)}<span class="pill infopill cond-${esc(e.cond||'NM')}" title="État : ${esc(COND_LABEL[e.cond]||e.cond||'NM')}">${esc(e.cond||'NM')}</span>${e.foil?'<span class="pill infopill icpill" title="Foil"><i class="ic ic-foil"></i></span>':''}${e.signed?'<span class="pill infopill icpill" title="Signée"><i class="ic ic-signed"></i></span>':''}${e.reserved?'<span class="rl-badge" title="Reserved List">RL</span>':''}</div></td>
      <td class="hint">${e.set ? `${esc(String(e.set).toUpperCase())} <span class="pill">${(e.released_at||'').slice(0,4)||''}</span>` : '…'}</td>
      <td><div class="qty-ctl"><button data-a="dec">−</button><b>${e.qty}</b><button data-a="inc">+</button></div></td>
      <td class="p">${pr!=null?eur(pr):'…'}</td>
      <td class="p" style="font-weight:600">${pr!=null?eur(pr*e.qty):'…'}</td>
      <td style="max-width:150px">${(e.tags||[]).map(t=>`<span class="tagchip filled" data-tag="${esc(t)}">${esc(t)} <span class="x" data-xtag="${esc(t)}" data-xid="${e.id}">✕</span></span>`).join('')||'<span class="hint">—</span>'}
        <button class="btn ghost" data-addtagid="${e.id}" style="padding:0 6px;font-size:12px">+</button></td>
      <td><span class="editic" data-edite="${e.id}" title="Modifier (édition, langue, état, foil, signée, tags)" style="margin-right:14px;margin-bottom:14px"></span><span class="trash" title="Retirer tout ce groupe de la collection"></span></td>
    </tr>`;}).join('')}
  </tbody></table>`;
}
function collGridHTML(rows){
  if(!rows.length) return `<p class="hint">Aucune carte ne correspond aux filtres.</p>`;
  return `<div class="collgrid">${rows.map(e => {
    const pr = e.price;
    const rdot = rarityDotHTML(e);
    return `<div class="colltile" data-id="${esc(e.id)}">
      <span class="qtyb">×${e.qty}${e.foil?' ✦':''}</span>
      <label class="chkb"><input type="checkbox" class="rowchk" ${collChecked.has(e.id)?'checked':''}></label>
      ${e.sfid ? cardImgTag(e.sfid, 'normal', 'gridthumb cinfo', '', `data-name="${esc(e.name)}" data-set="${esc(e.set||'')}" data-cn="${esc(e.cn??'')}" data-zoom="${cardImgCDN(e.sfid, 'large')}" loading="lazy"`) : '<div style="padding:20px" class="hint">chargement…</div>'}
      <div class="info">
        <div class="name cinfo" title="${esc(e.name)}" data-name="${esc(e.name)}" data-set="${esc(e.set||'')}" data-cn="${esc(e.cn??'')}">${rdot}${esc(e.name)}</div>
        <div class="setline">${e.set ? `${esc(String(e.set).toUpperCase())} ${(e.released_at||'').slice(0,4)}` : '…'}</div>
        <div class="pillrow">${langFlagHTML(e.lang)}<span class="pill infopill cond-${esc(e.cond||'NM')}" title="État : ${esc(COND_LABEL[e.cond]||e.cond||'NM')}">${esc(e.cond||'NM')}</span>${e.foil?'<span class="pill infopill icpill" title="Foil"><i class="ic ic-foil"></i></span>':''}${e.signed?'<span class="pill infopill icpill" title="Signée"><i class="ic ic-signed"></i></span>':''}${e.reserved?'<span class="rl-badge">RL</span>':''}</div>
        <div class="pricerow">${pr!=null?`PU : <b>${eur(pr)}</b>`:'…'}</div>
        <div class="pricerow">${pr!=null?`∑ : <b>${eur(pr*e.qty)}</b>`:'…'}</div>
        <div class="tilerow">
          <div class="qty-ctl"><button data-a="dec">−</button><b>${e.qty}</b><button data-a="inc">+</button></div>
          <span class="editic" data-edite="${e.id}" title="Modifier (édition, langue, état, foil, signée, tags)"></span>
          <span class="trash" title="Retirer tout ce groupe de la collection"></span>
        </div>
      </div>
    </div>`;}).join('')}</div>`;
}

/* bindings des lignes de la page courante (re-posés à chaque renderRows) */
function bindRows(app, rows){
  const box = app.querySelector('#collrows'); if(!box) return;
  box.querySelectorAll('.rowchk').forEach(cb => cb.onchange = () => {
    const id = cb.closest('[data-id]').dataset.id;
    cb.checked ? collChecked.add(id) : collChecked.delete(id);
    const lbl = app.querySelector('#bulkcount');
    if(!lbl || collChecked.size === 0) vCollection(app);
    else lbl.textContent = `${collChecked.size} sélectionné(s)`;
  });
  box.querySelectorAll('.qty-ctl button').forEach(b => b.onclick = async () => {
    const host = b.closest('[data-id]'); const row = rows.find(x => x.id === host.dataset.id); if(!row) return;
    const q = b.dataset.a === 'inc' ? row.qty + 1 : row.qty - 1;   // qty <= 0 -> suppression côté serveur
    try{ await collPatch(row.id, { qty: q }); }catch(e){ alert(e.message); return; }
    collChecked.delete(row.id);
    refreshTileOwned(row.name, row.set);
    loadPage(app);
  });
  box.querySelectorAll('.trash').forEach(tr => tr.onclick = async () => {
    const row = rows.find(x => x.id === tr.closest('[data-id]').dataset.id); if(!row) return;
    if(!confirm(`Retirer les ${row.qty} × ${row.name} de la collection ?`)) return;
    try{ await collRemove([row.id]); }catch(e){ alert(e.message); return; }
    collChecked.delete(row.id);
    refreshTileOwned(row.name, row.set);
    loadPage(app);
  });
  box.querySelectorAll('[data-xtag]').forEach(x => x.onclick = async () => {
    const row = rows.find(en => en.id === x.dataset.xid); if(!row) return;
    try{ await collPatch(row.id, { tags: (row.tags||[]).filter(t => t !== x.dataset.xtag) }); }catch(e){ alert(e.message); return; }
    loadPage(app);
  });
  box.querySelectorAll('[data-addtagid]').forEach(bt => bt.onclick = () => {
    const row = rows.find(en => en.id === bt.dataset.addtagid); if(row) promptTagsFor(row, app);
  });
  box.querySelectorAll('.cinfo').forEach(el => el.onclick = () =>
    R.showCardInfo(el.dataset.name, undefined, el.dataset.set ? {set: el.dataset.set, cn: el.dataset.cn} : null));
  box.querySelectorAll('.editic[data-edite]').forEach(el => el.onclick = () => {
    const row = rows.find(x => x.id === el.dataset.edite); if(row) openEntryEditor(row, app);
  });
}

/* bindings du shell (filtres, chips, barre de sélection, export/import) — posés une fois par vCollection */
function bindShell(app){
  app.querySelector('#viewbtn').onclick = () => { collView = collView==='list'?'grid':'list'; app.querySelector('#viewbtn').textContent = collView==='list'?'▦ Vue vignettes':'☰ Vue liste'; renderRows(app); };

  const reload = () => { collPageN = 1; loadPage(app); };
  const fq = app.querySelector('#fq');
  const fsugg = app.querySelector('#fqsugg');
  let fitems = [];
  const applyQ = () => { collF.q = fq.value; reload(); };
  fq.oninput = () => {
    clearTimeout(fq._t); clearTimeout(fq._s);
    const v = fq.value.trim();
    if(v.length >= 2){
      fq._s = setTimeout(async () => {   // autocomplétion multilingue (anglais puis FR/DE/ES/IT/PT)
        try{ fitems = await sfAutocomplete(v); }catch(e){ fitems = []; }
        if(!fitems.length){ fsugg.style.display='none'; return; }
        fsugg.innerHTML = fitems.slice(0,8).map((n,i)=>`<div data-i="${i}">🃏 ${esc(n)}</div>`).join('');
        fsugg.style.display='block';
        fsugg.querySelectorAll('div').forEach(el => el.onmousedown = ev => {
          ev.preventDefault(); fq.value = fitems[el.dataset.i]; fsugg.style.display='none'; applyQ();
        });
      }, 280);
    } else fsugg.style.display='none';
    fq._t = setTimeout(applyQ, 240);
  };
  fq.onkeydown = e => { if(e.key==='Enter'){ e.preventDefault(); fsugg.style.display='none'; applyQ(); } };
  fq.addEventListener('blur', () => setTimeout(() => fsugg.style.display='none', 150));
  const ainp = app.querySelector('#fartist'), asugg = app.querySelector('#fartistsugg');
  ainp.oninput = () => {
    collF.artist = ainp.value;
    clearTimeout(ainp._t); clearTimeout(ainp._s);
    const v = ainp.value.trim().toLowerCase();
    if(v.length >= 2){
      ainp._s = setTimeout(async () => {
        const list = await sfArtists();
        const hits = list.filter(a => a.toLowerCase().includes(v)).slice(0,10);
        if(!hits.length){ asugg.style.display='none'; return; }
        asugg.innerHTML = hits.map((a,i)=>`<div data-i="${i}">🎨 ${esc(a)}</div>`).join('');
        asugg.style.display='block';
        asugg.querySelectorAll('div').forEach(el => el.onmousedown = ev => {
          ev.preventDefault(); ainp.value = hits[el.dataset.i]; collF.artist = ainp.value; asugg.style.display='none'; reload();
        });
      }, 250);
    } else asugg.style.display='none';
    ainp._t = setTimeout(reload, 400);
  };
  ainp.onkeydown = e => { if(e.key==='Enter'){ e.preventDefault(); asugg.style.display='none'; reload(); } };
  ainp.addEventListener('blur', () => setTimeout(() => asugg.style.display='none', 150));
  app.querySelectorAll('#fpick-colors span').forEach(s => s.onclick = () => {
    s.classList.toggle('on');
    collF.colors = [...app.querySelectorAll('#fpick-colors span.on')].map(x => x.dataset.c); reload();
  });
  const ms = app.querySelector('#fpick-types');
  ms.querySelector('button').onclick = e => { e.stopPropagation(); ms.classList.toggle('open'); };
  ms.querySelectorAll('.opts input').forEach(cb => cb.onchange = () => {
    collF.types = [...ms.querySelectorAll('.opts input:checked')].map(x=>x.value); reload();
  });
  document.body.addEventListener('click', ev => { if(!ms.contains(ev.target)) ms.classList.remove('open'); });
  app.querySelector('#fcmc').onchange = e => { collF.cmc = e.target.value; reload(); };
  app.querySelector('#fsort').onchange = e => { collSort = e.target.value; collPageN = 1; loadPage(app); };
  app.querySelector('#freserved').onchange = e => { collF.reserved = e.target.checked; reload(); };
  app.querySelector('#ffoil').onchange = e => { collF.foil = e.target.value; reload(); };
  app.querySelector('#fsigned').onchange = e => { collF.signed = e.target.checked; reload(); };
  app.querySelector('#freset').onclick = () => { collF = {q:'', tags:[], colors:[], types:[], cmc:'', pmin:'', pmax:'', set:'', artist:'', reserved:false, foil:'', signed:false}; vCollection(app); };

  // ---- chips de tags ----
  app.querySelectorAll('.binderchip[data-t]').forEach(ch => ch.onclick = e => {
    if(e.target.dataset.deltag) return;
    const t = ch.dataset.t;
    if(t === '__all') collF.tags = [];
    else collF.tags = collF.tags.includes(t) ? collF.tags.filter(x=>x!==t) : [...collF.tags, t];
    reload();
  });
  app.querySelectorAll('[data-deltag]').forEach(x => x.onclick = async e => {
    e.stopPropagation();
    const t = x.dataset.deltag;
    if(!confirm(`Supprimer le tag « ${t} » de toutes les cartes ?`)) return;
    try{ await collBulk({ tag: t }, { delTag: t }); }catch(err){ alert(err.message); return; }
    setTags(tags.filter(y => y !== t)); saveTags();
    collF.tags = collF.tags.filter(y=>y!==t); vCollection(app);
  });
  app.querySelector('#newtag').onclick = () => {
    const n = prompt('Nom du tag ? (ex: a vendre, staple commander)'); if(!n) return;
    setTags([...new Set([...tags, n.trim()])]); saveTags(); vCollection(app);
  };

  // ---- sélection (page courante) & actions en masse ----
  const selallchk = app.querySelector('#selallchk');
  if(selallchk) selallchk.onchange = () => {
    const rows = (collResp && collResp.rows) || [];
    if(selallchk.checked) rows.forEach(e => collChecked.add(e.id));
    else rows.forEach(e => collChecked.delete(e.id));
    vCollection(app);
  };
  const selall = app.querySelector('#selall');
  if(selall) selall.onclick = () => {
    const rows = (collResp && collResp.rows) || [];
    const allSel = rows.length > 0 && rows.every(e => collChecked.has(e.id));
    rows.forEach(e => allSel ? collChecked.delete(e.id) : collChecked.add(e.id));
    vCollection(app);
  };
  const selnone = app.querySelector('#selnone');
  if(selnone) selnone.onclick = () => { collChecked = new Set(); vCollection(app); };
  const bulkAdd = app.querySelector('#bulkadd');
  if(bulkAdd) bulkAdd.onclick = async () => {
    const t = app.querySelector('#bulktags').value;
    try{ await collBulk([...collChecked], { addTag: t }); }catch(e){ alert(e.message); return; }
    collChecked = new Set(); vCollection(app);
  };
  const bulkDel = app.querySelector('#bulkdel');
  if(bulkDel) bulkDel.onclick = async () => {
    const t = app.querySelector('#bulktags').value;
    try{ await collBulk([...collChecked], { delTag: t }); }catch(e){ alert(e.message); return; }
    collChecked = new Set(); vCollection(app);
  };
  const bulkEdit = app.querySelector('#bulkedit');
  if(bulkEdit) bulkEdit.onclick = () => {
    const rows = ((collResp && collResp.rows) || []).filter(e => collChecked.has(e.id));
    openBulkEditor(rows, app);
  };
  const bulkRm = app.querySelector('#bulkrm');
  if(bulkRm) bulkRm.onclick = async () => {
    if(!confirm(`Supprimer ${collChecked.size} groupe(s) de cartes de la collection ?`)) return;
    try{ await collRemove([...collChecked]); }catch(e){ alert(e.message); return; }
    collChecked = new Set(); vCollection(app);
  };
  // édition inline d'une seule entrée cochée
  const ebSave = app.querySelector('#eb-save');
  if(ebSave && checked.size === 1 && collResp){
    const e = collResp.rows.find(r => r.id === [...checked][0]);
    if(e){
      let pool = null;
      (async () => {
        let prints = getPrintCache()[norm(e.name)] || [];
        if(!prints.length){ try{ prints = await sfPrints(e.name); }catch(err){} }
        pool = prints;
        const setSel = app.querySelector('#eb-set');
        const pairs = [...new Map(prints.map(p=>[p.set, p.set_name||p.set])).entries()].sort((a,b)=>String(a[1]).localeCompare(String(b[1])));
        setSel.innerHTML = '<option value="">Ne pas changer</option>' + pairs.map(([c,n])=>`<option value="${esc(c)}" ${c===(e.set||null)?'selected':''}>${esc(n)} (${esc(c.toUpperCase())})</option>`).join('');
        const fillLangs = async () => {
          const s = setSel.value || e.set;
          if(s){ try{ const sp = await sfSetPrints(e.name, s); if(sp.length) pool = sp; }catch(err){} }
          if(s && !pool.some(x=>x.set===s)) pool = prints.filter(x=>x.set===s);
          let list = [...new Set((pool||prints).map(x=>x.lang).filter(Boolean))];
          if(!list.length) list = ['en'];
          const langSel = app.querySelector('#eb-lang');
          langSel.innerHTML = list.map(lg=>`<option value="${lg}" ${lg===(e.lang||'en')?'selected':''}>${LANGS[lg]||lg}</option>`).join('');
        };
        setSel.onchange = fillLangs;
        fillLangs();
      })();
      ebSave.onclick = async () => {
        const setSel = app.querySelector('#eb-set');
        const patch = {};
        if(setSel.value) patch.set = setSel.value;
        patch.lang = app.querySelector('#eb-lang').value || 'en';
        patch.cond = app.querySelector('#eb-cond').value;
        patch.foil = app.querySelector('#eb-foil').checked;
        patch.signed = app.querySelector('#eb-signed').checked;
        patch.tags = [...app.querySelector('#eb-tags').selectedOptions].map(o=>o.value);
        try{ await collPatch(e.id, patch); }catch(err){ alert(err.message); return; }
        collChecked = new Set(); vCollection(app);
      };
    }
  }

  // ---- export / import (via API) ----
  app.querySelector('#expbtn').onclick = async () => {
    try{
      const j = await collExport();
      const blob = new Blob([JSON.stringify(j, null, 1)], {type:'application/json'});
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download='mtg_studio_export.json'; a.click();
    }catch(e){ alert('Export impossible : ' + e.message); }
  };
  app.querySelector('#impbtn').onclick = () => app.querySelector('#impfile').click();
  app.querySelector('#impfile').onchange = e => {
    const rd = new FileReader();
    rd.onload = async () => { try{
      const j = JSON.parse(rd.result);
      await collImport(j);   // {entries:[…]} ou {collection: v1}
      alert('Import réussi'); vCollection(app);
    }catch(err){ alert('Fichier invalide : ' + err.message); } };
    rd.readAsText(e.target.files[0]);
  };
}

/* modal : modifier une entrée (édition, langue, état, foil, signée, tags) — patch unitaire API */
async function openEntryEditor(e, app){
  await loadLastPrices();   // dbFoil() ci-dessous lit prices.db — chargement à la demande, jamais au boot
  let prints = getPrintCache()[norm(e.name)] || [];
  if(!prints.length){ try{ prints = await sfPrints(e.name); }catch(err){} }
  if(!prints.length){ alert('Métadonnées indisponibles pour cette carte.'); return; }
  const sets = [...new Map(prints.map(p => [p.set, p.set_name || p.set])).entries()]
    .sort((a,b) => String(a[1]).localeCompare(String(b[1])));
  let curSet = e.set || (prints.find(p => p.lang === (e.lang||'en')) || prints[0]).set;
  let langVal = e.lang || 'en';
  let pool = prints;
  const foilOk = p => (p.finishes||[]).includes('foil') || dbFoil(p && p.id) != null;
  const curPrint = () => pool.find(p => p.set === curSet && p.lang === langVal)
    || pool.find(p => p.set === curSet) || prints[0];
  openModal(`
  <button class="close" id="mclose">✕</button>
  <h3 style="margin-bottom:4px">${esc(e.name)} — ${e.qty} ex.</h3>
  <p class="hint">Choisissez l'édition, la langue (limitée à celles existant dans cette édition), l'état, le foil et la signature. Le n° collecteur est resynchronisé côté serveur.</p>
  <div class="row" style="margin-top:12px;flex-wrap:wrap;gap:10px">
    <label class="row" style="gap:6px"><b>Édition :</b>
      <select id="ec-set">
        ${sets.map(([code,name]) => `<option value="${esc(code)}" ${code===curSet?'selected':''}>${esc(name)} (${esc(code.toUpperCase())})</option>`).join('')}
      </select></label>
    <label class="row" style="gap:6px"><b>Langue :</b>
      <select id="ec-lang" title="Langues disponibles pour cette carte dans l'édition sélectionnée"></select></label>
    <label class="row" style="gap:6px"><b>État :</b>
      <select id="ec-cond">${CONDS.map(([v,l])=>`<option value="${v}" ${v===(e.cond||'NM')?'selected':''}>${v} — ${l}</option>`).join('')}</select>
    </label>
    <label class="row" id="ec-foilwrap" style="gap:6px"><input type="checkbox" id="ec-foil" ${e.foil?'checked':''}> Foil</label>
    <label class="row" style="gap:6px"><input type="checkbox" id="ec-signed" ${e.signed?'checked':''}> Signée</label>
    <label class="row" style="gap:6px"><b>Tags :</b>
      <select id="ec-tags" multiple size="${Math.min(6, Math.max(3, tags.length))}" style="min-width:160px">
        ${tags.map(t=>`<option ${((e.tags||[]).includes(t))?'selected':''}>${esc(t)}</option>`).join('')}
      </select></label>
    <button class="btn ghost" id="ec-newtag">+ tag</button>
    <button class="btn" id="ec-ok">Enregistrer</button>
  </div>`);
  $('#mclose').onclick = closeModal;
  const langSel = $('#ec-lang');
  const refreshLangs = async () => {
    try{ const sp = await sfSetPrints(e.name, curSet); if(sp.length) pool = sp; }catch(err){}
    if(!pool.some(x => x.set === curSet)) pool = prints.filter(x => x.set === curSet);
    let list = [...new Set(pool.map(x => x.lang).filter(Boolean))];
    if(!list.length) list = [...new Set(prints.map(x => x.lang).filter(Boolean))];
    if(!list.length) list = ['en'];
    if(!list.includes(langVal)) langVal = list.includes('en') ? 'en' : (list[0] || 'en');
    langSel.innerHTML = list.map(lg=>`<option value="${lg}" ${lg===langVal?'selected':''}>${LANGS[lg]||lg}</option>`).join('');
    langSel.value = langVal;
    const ok = foilOk(curPrint());
    const cb = $('#ec-foil');
    cb.disabled = !ok; if(!ok) cb.checked = false;
    $('#ec-foilwrap').style.opacity = ok ? 1 : .45;
    $('#ec-foilwrap').title = ok ? 'Cette impression existe en foil' : 'Cette impression n\'existe pas en foil';
  };
  $('#ec-set').onchange = ev => { curSet = ev.target.value; refreshLangs(); };
  langSel.onchange = () => { langVal = langSel.value; refreshLangs(); };
  $('#ec-newtag').onclick = () => { const n = prompt('Nom du tag ?');
    if(n && n.trim()){ const t = n.trim(); setTags([...new Set([...tags, t])]); saveTags();
      $('#ec-tags').innerHTML += `<option selected>${esc(t)}</option>`; } };
  refreshLangs();
  $('#ec-ok').onclick = async () => {
    const patch = { set: curSet, lang: langVal, cond: $('#ec-cond').value,
      foil: !$('#ec-foil').disabled && $('#ec-foil').checked,
      signed: $('#ec-signed').checked,
      tags: [...$('#ec-tags').selectedOptions].map(o=>o.value) };
    try{ await collPatch(e.id, patch); }catch(err){ alert(err.message); return; }
    closeModal(); vCollection(app || $('#app'));
  };
}

async function promptTagsFor(e, app){
  const t = prompt(`Tags pour ${e.qty} × ${e.name} (séparez par des virgules).\nTags existants : ${tags.join(', ')}\nVide = retirer tous les tags`, (e.tags||[]).join(', '));
  if(t === null) return;
  const chosen = t.split(',').map(s=>s.trim()).filter(Boolean);
  chosen.forEach(c => { if(!tags.includes(c)) tags.push(c); }); saveTags();
  try{ await collPatch(e.id, { tags: [...new Set(chosen)] }); }catch(err){ alert(err.message); return; }
  vCollection(app || $('#app'));
}

/* modale : modifier en masse les entrées cochées (édition/langue/état/foil/signée) — bulk API */
function openBulkEditor(sel, app){
  if(!sel.length) return;
  if(sel.length === 1){ openEntryEditor(sel[0], app); return; }
  const setsPairs = [...new Set(sel.map(e => e.set).filter(Boolean).map(s => [s, s]))]
    .sort((a,b) => String(a[1]).localeCompare(String(b[1])));
  const langs = [...new Set(sel.map(e => e.lang).filter(Boolean))].sort();
  openModal(`
  <button class="close" id="mclose">✕</button>
  <h3 style="margin-bottom:4px">Modifier ${sel.length} groupe(s)</h3>
  <p class="hint">« Ne pas changer » laisse le champ tel quel. Édition/langue resynchronisent le n° collecteur côté serveur. Les tags se gèrent avec les boutons + tag / − tag de la barre de sélection.</p>
  <div class="row" style="margin-top:12px;flex-wrap:wrap;gap:10px">
    <label class="row" style="gap:6px"><b>Édition :</b>
      <select id="be-set"><option value="">Ne pas changer</option>${setsPairs.map(([c,n])=>`<option value="${esc(c)}">${esc(n.toUpperCase())}</option>`).join('')}</select></label>
    <label class="row" style="gap:6px"><b>Langue :</b>
      <select id="be-lang"><option value="">Ne pas changer</option>${langs.map(l=>`<option value="${l}">${LANGS[l]||l}</option>`).join('')}</select></label>
    <label class="row" style="gap:6px"><b>État :</b>
      <select id="be-cond"><option value="">Ne pas changer</option>${CONDS.map(([v,l])=>`<option value="${v}">${v} — ${l}</option>`).join('')}</select></label>
    <label class="row" style="gap:6px"><b>Foil :</b>
      <select id="be-foil"><option value="">Ne pas changer</option><option value="1">Foil</option><option value="0">Non foil</option></select></label>
    <label class="row" style="gap:6px"><b>Signée :</b>
      <select id="be-signed"><option value="">Ne pas changer</option><option value="1">Signée</option><option value="0">Non signée</option></select></label>
    <button class="btn" id="be-ok">Enregistrer</button>
  </div>`);
  $('#mclose').onclick = closeModal;
  $('#be-ok').onclick = async () => {
    const patch = {};
    const set = $('#be-set').value, lang = $('#be-lang').value, cond = $('#be-cond').value;
    const foil = $('#be-foil').value, signed = $('#be-signed').value;
    if(set) patch.set = set;
    if(lang) patch.lang = lang;
    if(cond) patch.cond = cond;
    if(foil !== '') patch.foil = foil === '1';
    if(signed !== '') patch.signed = signed === '1';
    try{ await collBulk(sel.map(e => e.id), patch); }catch(e){ alert(e.message); return; }
    collChecked = new Set(); closeModal(); vCollection(app || $('#app'));
  };
}

/* met à jour le badge ×N des tuiles d'une carte+édition (qty servie par /api/collection/qty?pairs=) */
async function refreshTileOwned(name, set){
  const s = set || '';
  const k = norm(name);
  let q = 0;
  try{ const qs = await collQtyPairs([{ name, set: s }]); q = qs[0] || 0; }catch(e){}
  document.querySelectorAll('.cardtile').forEach(tl => {
    if(tl.dataset.set !== s || !tl.dataset.name || norm(tl.dataset.name) !== k) return;   // tuiles sans data-name (ex. cartes similaires de la popup) : ignorées
    let b = tl.querySelector('.qtyb');
    if(q>0){ if(!b){ b = document.createElement('span'); b.className='qtyb'; tl.prepend(b); } b.textContent = '×'+q; }
    else if(b) b.remove();
  });
}
R.views.collection = vCollection; R.vCollection = vCollection;
R.openEntryEditor = openEntryEditor; R.refreshTileOwned = refreshTileOwned;

export { vCollection, collTableHTML, collGridHTML, renderRows, loadPage, bindShell, bindRows, openEntryEditor, openBulkEditor, promptTagsFor, refreshTileOwned, collF, collSort, setCollSort, TYPES_LIST };
