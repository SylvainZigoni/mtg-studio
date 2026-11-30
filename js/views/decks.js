import { FMT_NAMES, $, $$, esc, norm, eur, fmtName, frDate, CONDS, COND_LABEL, LANGS } from '../core/util.js';
import { pushState, setSyncBadge, store, SYNC_KEYS, syncTimer } from '../core/store.js';
import { loadEntries, rebuildIndex, addEntry, pullState, OLD_BINDERS, tags, entries, collection, myDecks, matches, saveColl, saveTags, saveMatches, saveDecks } from '../core/model.js';
import { sfFetch, sfPump, sfCardByName, subFromCard, subFromDbRow, sfNamesBatch, isMemorabiliaPrint, sfAutocomplete, getPrintCache, sfPrints, sfSetPrints, printFor, entryPrice, setIcon, sfSearchUrl, sfSearch, sfSets, sfArtists, entryPrintSync, sfCache, saveCache, sfQueue, PRINT_CACHE_KEY, ALL_LANGS_Q, SET_ICONS } from '../core/scryfall.js';
import { parseLists, analyzeLists } from '../core/decks.js';
import { manaCostHTML, costColorCounts } from '../core/mana.js';
import { cardImgTag } from '../core/cardimg.js';
import { chartBars, chartDonut } from './stats.js';
import { ordOf, isoOf } from '../core/pricedb.js';
import { deriveTags, getCustomTags, addCustomTag, removeCustomTag, functionalProfile, similarQuery, similarityLabels, CUSTOM_TAGS, SIGS } from '../core/cards.js';
import { openModal, closeModal, setModalBack } from '../ui.js';
import { R, S } from '../core/registry.js';

/* ============================================================
   VUE TOURNOIS MTGTop8 — recherche de tournois (dev-top8_tournament)
   - filtres haut de page : formats (menu déroulant multi-checkbox,
     aucun coché = tous), nombre de joueurs (choix unique : +19/+49/
     +99/+199 = "plus de N" ; tournois sans nb de joueurs toujours
     visibles), recherche tournoi (bouton Go intégré au champ,
     nom + lieu, insensible casse/accents), champ joueur actif,
     champ carte actif (filtre serveur card= : nom exact, casse
     ignorée — decks contenant la carte ; rendu = mode joueur),
     jauge de dates à 2 curseurs
     (défaut = pleine plage des events)
   - KPI + panneau Archétype calculés sur TOUS les decks filtrés
   - tableau des tournois : colonnes Date 12% / Format 6% / Nom 45% /
     Lieu 25% (sans retour à la ligne) / Nb joueurs 10% / flèche 2%,
     tri par en-têtes cliquables (défaut date décroissante), hauteur
     fixe avec scroll interne (plus de pagination), lignes
     multi-dépliables, contenu du déplié généré au premier clic
   - déplié : decks du tournoi triés rang croissant, égalité de rang
     -> ordre alphabétique du nom du deck ; clic ligne -> showDeck
   ============================================================ */
const fmtN = v => (v || 0).toLocaleString('fr-FR');   // séparateur de milliers (comme dans market.js)
const T8_BUCKETS = [['ALL','Nombre de joueur'],['gt19','+19 joueurs'],['gt49','+49 joueurs'],['gt99','+99 joueurs'],['gt199','+199 joueurs']];
const T8_COLS = [['date','Date'],['fmt','Format'],['name','Nom du tournoi'],['place','Lieu'],['players','Joueurs']];
const T8_COLW = [10, 8, 45, 25, 10, 2];   // % : date, format, nom, lieu, nb joueurs, flèche
const T8_PCOLS = [['player','Nom'],['date','Date'],['fmt','Format'],['evname','Nom du tournoi'],['deck','Deck joué'],['rank','Rang'],['players','Joueurs']];
const T8_PCOLW = [14, 12, 8, 30, 20, 6, 10];   // % : nom, date, format, tournoi, deck, rang, joueurs
const FMT_SHORT = {MO:'MOD', LE:'LEG', VI:'VIN', PAU:'PAU', PEA:'PEA', PREM:'PRE', EDH:'DC'};
let t8 = { mode:'ev', fmts:[], players:'ALL', q:'', arch:null, dateFrom:null, dateTo:null, sortCol:'date', sortDir:'desc', page:1, cursors:[], open:new Set(), _rt:null };
let FMT_META = null;    // [{code,name}] via /api/decks/meta (noms complets des formats)
let t8Bounds = null;    // bornes (ordinaux de jours) des dates d'events
let ddCloseBound = false;

const fmtLabel = c => (FMT_META && FMT_META.find(f => f.code===c)?.name) || FMT_NAMES[c] || c;
const fmtShort = c => FMT_SHORT[c] || String(c||'').slice(0,3).toUpperCase();

async function loadFmtMeta(){
  if(FMT_META !== null) return;
  try{
    const j = await (await fetch('/api/decks/meta')).json();
    if(j.ok && j.formats) FMT_META = j.formats;
    if(j.ok && j.minDate && j.maxDate) t8Bounds = {min: ordOf(j.minDate), max: ordOf(j.maxDate)};
  }catch(e){}
  if(!FMT_META) FMT_META = [];
}

function t8dateBounds(){
  if(t8Bounds) return t8Bounds;
  return {min:0, max:0};
}

/* view=decks dès qu'un archétype est cliqué (même en mode tournoi) -> tableau identique au mode joueur */
const t8IsDecks = () => t8.mode!=='ev' || !!t8.arch;

/* appel paginé à /api/decks/search avec l'état courant des filtres t8 */
async function t8fetch(){
  const q = new URLSearchParams();
  const decks = t8IsDecks();
  q.set('view', decks ? 'decks' : 'events');
  if(t8.fmts.length) q.set('fmt', t8.fmts.join(','));
  if(t8.players && t8.players!=='ALL') q.set('players', t8.players);
  if(t8.mode==='cd'){ if(t8.q) q.set('card', t8.q); }   // recherche par carte : param card= exact (pas q)
  else if(t8.mode==='ev'){ if(t8.q) q.set(decks ? 'evq' : 'q', t8.q); }   // en view=decks, le texte tournoi filtre e.name/place via evq
  else if(t8.q) q.set('q', t8.q);
  if(t8.arch) q.set('arch', t8.arch);   // filtre archétype cliqué dans le panneau Archétype
  if(t8.dateFrom!=null) q.set('dateFrom', isoOf(t8.dateFrom));
  if(t8.dateTo!=null) q.set('dateTo', isoOf(t8.dateTo));
  q.set('sort', t8.sortCol==='deck' ? 'name' : t8.sortCol);
  q.set('dir', t8.sortDir);
  q.set('page', String(t8.page||1));
  q.set('limit', '25');
  if(t8.sortCol==='date'){   // keyset : curseur = dernière ligne de la page précédente
    const cur = t8.cursors[t8.page-2];
    if(cur){ const cp = cur.split('|'); q.set('afterDate', cp[0]); q.set('afterId', cp[1]); }
  }
  const r = await fetch('/api/decks/search?' + q.toString());
  return await r.json();
}

/* decks d'un tournoi (dépliable) chargés à la demande via /api/decks/search?eid= */
async function t8loadEventDecks(eid, td){
  let j;
  try{ j = await (await fetch('/api/decks/search?view=decks&eid=' + encodeURIComponent(eid) + '&sort=rank&dir=asc&limit=50')).json(); }catch(e){ return; }
  if(!j || !j.ok) return;
  td.innerHTML = j.rows.length
    ? `<table class="decksub"><thead><tr><th>#</th><th>Deck</th><th>Archétype</th><th>Joueur</th></tr></thead><tbody>${j.rows.map(d => `<tr class="dkrow" data-did="${d[0]}"><td>#${d[2]}</td><td>${esc(d[3]||'')}</td><td class="arch">${esc(d[4]||'—')}</td><td>${esc(d[5]||'')}</td></tr>`).join('')}</tbody></table>`
    : '<p class="hint">Aucun deck référencé.</p>';
  td.querySelectorAll('tr.dkrow').forEach(r => r.onclick = () => showDeckByDid(+r.dataset.did));
}

const t8fmtBtnLabel = () => t8.fmts.length ? `Format · ${t8.fmts.length} coché${t8.fmts.length>1?'s':''} ▾` : 'Format ▾';

async function vDecks(app){
  await loadFmtMeta();
  const b = t8dateBounds();
  if(t8.dateFrom===null){ t8.dateFrom = b.min; t8.dateTo = b.max; }
  const fmts = FMT_META.map(f => f.code).sort((x,y) => fmtLabel(x).localeCompare(fmtLabel(y)));
  app.innerHTML = `
  <div class="panel">
    <div class="row t8f">
      <div class="dd" id="fmtdd">
        <button type="button" class="btn ghost" id="fmtbtn">${t8fmtBtnLabel()}</button>
        <div class="ddmenu" id="fmtmenu">
          <label><input type="checkbox" id="fmtall" ${t8.fmts.length===0?'checked':''}> Tous les formats</label>
          ${fmts.map(f => `<label><input type="checkbox" class="fmtchk" value="${esc(f)}" ${t8.fmts.includes(f)?'checked':''}> ${esc(fmtLabel(f))}</label>`).join('')}
        </div>
      </div>
      <select id="t8players">${T8_BUCKETS.map(([v,l]) => `<option value="${v}" ${t8.players===v?'selected':''}>${l}</option>`).join('')}</select>
      ${[['ev','Rechercher un tournoi'],['pl','Rechercher un joueur'],['cd','Rechercher une carte']].map(([m,ph]) => {
        const active = t8.mode===m;
        return `<span class="gosearch-wrap"><input type="radio" name="t8mode" value="${m}" class="t8radio" ${active?'checked':''} title="Recherche : ${ph.replace('Rechercher un ','')}"><span class="gosearch"><input type="text" id="t8q-${m}" placeholder="${ph}" value="${esc(t8.q)}"${active?'':' disabled'}><button type="button" class="btn" id="t8go-${m}"${active?'':' disabled'} title="Lancer la recherche">Go</button>${(m==='cd'||m==='pl') ? `<div class="suggestions" id="t8sugg-${m}" style="display:none"></div>` : ''}</span></span>`;
      }).join('')}
    </div>
    <div class="row" style="margin-top:12px">
      <span class="hint">Date :</span>
      <div class="evrange">
        <div class="ev-track"><div class="ev-fill" id="evfill"></div></div>
        <input type="range" id="evmin" min="${b.min}" max="${b.max}" step="1" value="${t8.dateFrom}">
        <input type="range" id="evmax" min="${b.min}" max="${b.max}" step="1" value="${t8.dateTo}">
        <div class="ev-labs"><span id="evlabmin">${frDate(isoOf(t8.dateFrom))}</span><span id="evlabmax">${frDate(isoOf(t8.dateTo))}</span></div>
      </div>
    </div>
  </div>
  <div class="t8grid">
    <div>
      <div class="panel t8kpi" id="t8kpi"></div>
      <div class="panel archpanel"><h3 class="sub" style="margin-top:0">Archétype</h3><div class="archlist" id="t8arch"></div></div>
    </div>
    <div class="panel"><h3 class="sub" style="margin-top:0" id="t8title">Liste des tournois</h3><div id="t8results"></div></div>
  </div>`;
  if(!ddCloseBound){
    ddCloseBound = true;
    document.addEventListener('click', e => { if(!e.target.closest('.dd')) $$('.dd.open').forEach(d => d.classList.remove('open')); });
  }
  const dd = app.querySelector('#fmtdd');
  app.querySelector('#fmtbtn').onclick = () => dd.classList.toggle('open');
  const fmtall = app.querySelector('#fmtall');
  const syncFmt = () => { fmtall.checked = t8.fmts.length===0; app.querySelector('#fmtbtn').textContent = t8fmtBtnLabel(); };
  fmtall.onchange = () => {
    if(!fmtall.checked) return;
    t8.fmts = [];
    app.querySelectorAll('.fmtchk').forEach(c => c.checked = false);
    syncFmt(); t8.page = 1; t8.cursors = []; renderT8Results(app);
  };
  app.querySelectorAll('.fmtchk').forEach(c => c.onchange = () => {
    t8.fmts = [...app.querySelectorAll('.fmtchk:checked')].map(x => x.value);
    syncFmt(); t8.page = 1; t8.cursors = []; renderT8Results(app);
  });
  app.querySelector('#t8players').onchange = e => { t8.players = e.target.value; t8.page = 1; t8.cursors = []; renderT8Results(app); };
  app.querySelectorAll('.t8radio').forEach(r => r.onchange = () => { t8.mode = r.value; t8.q = ''; t8.arch = null; vDecks(app); });
  ['ev','pl','cd'].forEach(m => {
    const inp = app.querySelector('#t8q-'+m), go = app.querySelector('#t8go-'+m);
    if(!inp || !go) return;
    const doQ = () => { t8.q = inp.value.trim(); t8.page = 1; t8.cursors = []; renderT8Results(app); };
    go.onclick = doQ;
    inp.onkeydown = e => { if(e.key==='Enter') doQ(); };
  });
  // autocomplétion des recherches joueur/carte : suggestions depuis mtgtop8.sqlite (/api/decks/names?kind=…)
  const wireT8Sugg = (m, kind) => {
    const inp = app.querySelector('#t8q-'+m), sugg = app.querySelector('#t8sugg-'+m);
    if(!inp || !sugg) return;
    const icn = kind === 'card' ? '🃏' : '👤';
    let st = null, items = [];
    inp.oninput = () => {
      clearTimeout(st);
      const q = inp.value.trim();
      if(q.length < 2){ sugg.style.display = 'none'; return; }
      st = setTimeout(async () => {
        try{
          const j = await (await fetch('/api/decks/names?kind=' + kind + '&q=' + encodeURIComponent(q))).json();
          items = (j && j.ok && j.names) ? j.names : [];
        }catch(e){ items = []; }
        if(!items.length){ sugg.style.display = 'none'; return; }
        sugg.innerHTML = items.slice(0,8).map((n,i) => `<div data-i="${i}">${icn} ${esc(n)}</div>`).join('');
        sugg.style.display = 'block';
        sugg.querySelectorAll('div').forEach(el => el.onmousedown = e => {
          e.preventDefault();
          inp.value = items[+el.dataset.i];
          sugg.style.display = 'none';
          t8.q = inp.value.trim(); t8.page = 1; t8.cursors = []; renderT8Results(app);
        });
      }, 280);
    };
    inp.addEventListener('blur', () => setTimeout(() => sugg.style.display = 'none', 150));
  };
  wireT8Sugg('cd', 'card');
  wireT8Sugg('pl', 'player');
  const evmin = app.querySelector('#evmin'), evmax = app.querySelector('#evmax');
  const labs = () => {
    app.querySelector('#evlabmin').textContent = frDate(isoOf(+evmin.value));
    app.querySelector('#evlabmax').textContent = frDate(isoOf(+evmax.value));
    const f = app.querySelector('#evfill'), mn = +evmin.min, mx = +evmax.max;
    f.style.left  = ((+evmin.value - mn) / (mx - mn) * 100) + '%';
    f.style.right = (100 - (+evmax.value - mn) / (mx - mn) * 100) + '%';
  };
  const onrange = () => {
    evmin.max = evmax.value; evmax.min = evmin.value;
    labs();
    clearTimeout(t8._rt);
    t8._rt = setTimeout(() => { t8.dateFrom = +evmin.value; t8.dateTo = +evmax.value; t8.page = 1; t8.cursors = []; renderT8Results(app); }, 250);
  };
  evmin.oninput = onrange; evmax.oninput = onrange;
  labs();
  renderT8Results(app);
}

/* spinner pendant la requête /api/decks/search (réutilise la roue .spin du loader global) */
const t8spinHTML = label => `<div class="t8loading"><div class="spin"></div>${label ? `<p class="hint" style="margin:0">${label}</p>` : ''}</div>`;

async function renderT8Results(app){
  if(t8IsDecks()) return renderT8Player(app);   // modes joueur/carte, et mode tournoi avec un archétype cliqué : mêmes colonnes/rendu
  const kpi = app.querySelector('#t8kpi'), arch = app.querySelector('#t8arch'), box = app.querySelector('#t8results');
  if(!box) return;
  { const tt = app.querySelector('#t8title'); if(tt) tt.textContent = 'Liste des tournois'; }
  kpi.innerHTML = t8spinHTML(); arch.innerHTML = t8spinHTML(); box.innerHTML = t8spinHTML('Recherche en cours…');
  let j;
  try{ j = await t8fetch(); }
  catch(e){ box.innerHTML = '<p class="hint">Erreur réseau (GET /api/decks/search).</p>'; return; }
  if(!j || !j.ok){ box.innerHTML = `<p class="hint">${esc((j && j.error) || 'Erreur inconnue.')}</p>`; return; }
  const total = j.total, pages = Math.max(1, Math.ceil(total / 25)), dt = j.decksTotal || 0;
  kpi.innerHTML = `<div class="big">${fmtN(total)} tournoi${total>1?'s trouvés':' trouvé'}</div><div class="big2">${fmtN(dt)} decks</div>`;
  const am = new Map();
  (j.archs || []).forEach(a => { const k = a.arch || '(sans archétype)'; am.set(k, (am.get(k) || 0) + a.n); });
  const al = [...am.entries()].sort((x,y) => y[1]-x[1] || norm(x[0]).localeCompare(norm(y[0])));
  arch.innerHTML = al.length
    ? al.map(([a,n]) => `<div class="arch-item${t8.arch===a?' active':''}" data-arch="${esc(a)}" title="Filtrer sur cet archétype"><span>${esc(a)}</span><span class="hint">${fmtN(n)} deck${n>1?'s':''} · ${dt ? Math.round(n/dt*100) : 0}%</span></div>`).join('')
    : '<p class="hint">Aucun deck dans les tournois filtrés.</p>';
  arch.querySelectorAll('.arch-item').forEach(el => el.onclick = () => {
    const a = el.dataset.arch;
    t8.arch = (t8.arch === a) ? null : a;   // clic = filtre, re-clic = enlève le filtre
    t8.page = 1; t8.cursors = [];
    renderT8Results(app);
  });
  const th = c => `<th data-col="${c}" class="c-${c}" style="text-align:center">${T8_COLS.find(x => x[0]===c)[1]}${t8.sortCol===c ? `<span class="arr">${t8.sortDir==='desc'?'▼':'▲'}</span>` : ''}</th>`;
  const rows = j.rows.map(e => {
    const open = t8.open.has(e.eid);
    return `<tr class="evrow${open?' open':''}" data-eid="${e.eid}"><td class="c-date" style="text-align:center">${frDate(e.date)}</td><td class="c-fmt" style="text-align:center"><span class="fmt">${esc(fmtShort(e.fmt))}</span></td><td class="c-name">${esc(e.name||'')}</td><td class="c-place" title="${esc(e.place||'')}">${esc(e.place||'—')}</td><td class="c-players" style="text-align:center">${e.players==null?'—':e.players}</td><td class="c-chev" style="text-align:center"><span class="chev">▸</span></td></tr>` +
      `<tr class="evdetail" data-eid="${esc(e.eid)}"${open?'':' style="display:none"'}><td colspan="6">${open ? '<p class="hint">Chargement…</p>' : ''}</td></tr>`;
  }).join('');
  box.innerHTML = `<div class="evscroll"><table class="evtable"><colgroup>${T8_COLW.map(w => `<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${T8_COLS.map(([c]) => th(c)).join('')}<th class="c-chev" style="text-align:center"></th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="hint">Aucun tournoi ne correspond aux filtres.</td></tr>'}</tbody></table></div>
  <div class="row" style="justify-content:space-between;margin-top:8px">
    <button class="btn ghost" id="pgprev" ${j.page<=1?'disabled':''}>← Précédent</button>
    <span class="hint">Page ${j.page}/${pages} · ${total} résultats</span>
    <button class="btn ghost" id="pgnext" ${j.page>=pages?'disabled':''}>Suivant →</button>
  </div>`;
  { const lr = j.rows[j.rows.length-1];   // curseur keyset = dernière ligne de la page
    if(lr){ t8.cursors[t8.page-1] = t8IsDecks() ? (lr[8]+'|'+lr[0]) : (lr.date+'|'+lr.eid); t8.cursors.length = t8.page; } }
  box.querySelectorAll('th[data-col]').forEach(h => h.onclick = () => {
    const c = h.dataset.col;
    if(t8.sortCol===c) t8.sortDir = t8.sortDir==='desc' ? 'asc' : 'desc';
    else { t8.sortCol = c; t8.sortDir = c==='date' ? 'desc' : 'asc'; }
    t8.page = 1; t8.cursors = []; renderT8Results(app);
  });
  const pgp = box.querySelector('#pgprev'), pgn = box.querySelector('#pgnext');
  if(pgp) pgp.onclick = () => { if(t8.page > 1){ t8.page--; renderT8Results(app); } };
  if(pgn) pgn.onclick = () => { if(t8.page < pages){ t8.page++; renderT8Results(app); } };
  box.querySelectorAll('tr.evrow').forEach(r => r.onclick = () => {
    const eid = +r.dataset.eid, det = box.querySelector(`tr.evdetail[data-eid="${eid}"]`);
    const open = r.classList.toggle('open');
    if(open){
      t8.open.add(eid);
      if(det){
        det.style.display = '';
        const td = det.firstElementChild;
        if(!td.dataset.loaded){ td.dataset.loaded = '1'; t8loadEventDecks(eid, td); }
      }
    } else { t8.open.delete(eid); if(det) det.style.display = 'none'; }
  });
  // ré-ouvrir les détails déjà ouverts (changement de page / re-rendu)
  box.querySelectorAll('tr.evdetail').forEach(det => {
    const eid = +det.dataset.eid;
    if(t8.open.has(eid) && det.style.display !== 'none'){
      const td = det.firstElementChild;
      if(!td.dataset.loaded){ td.dataset.loaded = '1'; t8loadEventDecks(eid, td); }
    }
  });
}


/* mode 'pl' : tableau des decks (joueur) paginé côté serveur + archétypes groupés par format + KPI */
async function renderT8Player(app){
  const kpi = app.querySelector('#t8kpi'), arch = app.querySelector('#t8arch'), box = app.querySelector('#t8results');
  if(!box) return;
  kpi.innerHTML = t8spinHTML(); arch.innerHTML = t8spinHTML(); box.innerHTML = t8spinHTML('Recherche en cours…');
  let j;
  try{ j = await t8fetch(); }
  catch(e){ box.innerHTML = '<p class="hint">Erreur réseau (GET /api/decks/search).</p>'; return; }
  if(!j || !j.ok){ box.innerHTML = `<p class="hint">${esc((j && j.error) || 'Erreur inconnue.')}</p>`; return; }
  const total = j.total, pages = Math.max(1, Math.ceil(total / 25)), et = j.eventsTotal || 0;
  { const tt = app.querySelector('#t8title'); if(tt) tt.textContent = t8.mode==='ev' ? 'Decks de l’archétype' : 'Liste des decks'; }
  kpi.innerHTML = `<div class="big">${fmtN(total)} deck${total>1?'s trouvés':' trouvé'}</div><div class="big2">${fmtN(et)} tournoi${et>1?'s':''}${t8.mode==='cd' ? ` · « ${esc(t8.q)} »` : ''}${t8.mode==='ev' && t8.arch ? ` · ${esc(t8.arch)}` : ''}</div>`;
  const byFmt = new Map();
  (j.archs || []).forEach(a => {
    const f = fmtShort(a.fmt), an = a.arch || '(sans archétype)';
    if(!byFmt.has(f)) byFmt.set(f, new Map());
    const m = byFmt.get(f);
    m.set(an, (m.get(an) || 0) + a.n);
  });
  const fmts = [...byFmt.keys()].sort();
  let ahtml = '';
  for(const f of fmts){
    const m = byFmt.get(f);
    const items = [...m.entries()].sort((x,y) => y[1]-x[1] || norm(x[0]).localeCompare(norm(y[0])));
    ahtml += `<div class="arch-fmt">${esc(f)}</div>` + items.map(([a,n]) =>
      `<div class="arch-item${t8.arch===a?' active':''}" data-arch="${esc(a)}" data-fmt="${esc(f)}" title="Filtrer sur cet archétype"><span>${esc(a)}</span><span class="hint">${fmtN(n)} deck${n>1?'s':''} · ${total ? Math.round(n/total*100) : 0}%</span></div>`).join('');
  }
  arch.innerHTML = ahtml || '<p class="hint">Aucun deck ne correspond aux filtres.</p>';
  arch.querySelectorAll('.arch-item').forEach(el => el.onclick = () => {
    const a = el.dataset.arch;
    t8.arch = (t8.arch === a) ? null : a;   // clic = filtre, re-clic = enlève le filtre
    t8.page = 1; t8.cursors = [];
    renderT8Results(app);
  });
  const th = c => `<th data-col="${c}" class="c-${c}" style="text-align:center">${T8_PCOLS.find(x => x[0]===c)[1]}${t8.sortCol===c ? `<span class="arr">${t8.sortDir==='desc'?'▼':'▲'}</span>` : ''}</th>`;
  const rows = j.rows.map(d =>
    `<tr class="dkrow2" data-did="${d[0]}"><td class="c-player">${esc(d[5]||'')}</td><td class="c-date" style="text-align:center">${frDate(d[8])}</td><td class="c-fmt" style="text-align:center"><span class="fmt">${esc(fmtShort(d[1]))}</span></td><td class="c-evname">${esc(d[6]||'')}</td><td class="c-deck">${esc(d[3]||'')}</td><td class="c-rank" style="text-align:center">#${d[2]}</td><td class="c-players" style="text-align:center">${d[12]==null?'—':d[12]}</td></tr>`).join('');
  box.innerHTML = `<div class="evscroll"><table class="evtable ptable"><colgroup>${T8_PCOLW.map(w => `<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${T8_PCOLS.map(([c]) => th(c)).join('')}</tr></thead><tbody>${rows || '<tr><td colspan="7" class="hint">Aucun deck ne correspond aux filtres.</td></tr>'}</tbody></table></div>
  <div class="row" style="justify-content:space-between;margin-top:8px">
    <button class="btn ghost" id="pgprev" ${j.page<=1?'disabled':''}>← Précédent</button>
    <span class="hint">Page ${j.page}/${pages} · ${total} résultats</span>
    <button class="btn ghost" id="pgnext" ${j.page>=pages?'disabled':''}>Suivant →</button>
  </div>`;
  { const lr = j.rows[j.rows.length-1];   // curseur keyset = dernière ligne de la page
    if(lr){ t8.cursors[t8.page-1] = t8IsDecks() ? (lr[8]+'|'+lr[0]) : (lr.date+'|'+lr.eid); t8.cursors.length = t8.page; } }
  box.querySelectorAll('th[data-col]').forEach(h => h.onclick = () => {
    const c = h.dataset.col;
    if(t8.sortCol===c) t8.sortDir = t8.sortDir==='desc' ? 'asc' : 'desc';
    else { t8.sortCol = c; t8.sortDir = c==='date' ? 'desc' : 'asc'; }
    t8.page = 1; t8.cursors = []; renderT8Results(app);
  });
  const pgp = box.querySelector('#pgprev'), pgn = box.querySelector('#pgnext');
  if(pgp) pgp.onclick = () => { if(t8.page > 1){ t8.page--; renderT8Results(app); } };
  if(pgn) pgn.onclick = () => { if(t8.page < pages){ t8.page++; renderT8Results(app); } };
  box.querySelectorAll('tr.dkrow2').forEach(r => r.onclick = () => openDeckPage(+r.dataset.did));
}

function openDeckPage(did){
  // TODO : page dédiée "deck joué par un joueur" (à coder plus tard).
  // En attendant, le clic ouvre le visualiseur de deck existant (chargé via /api/decks/deck).
  showDeckByDid(did);
}
R.openDeckPage = openDeckPage;   // hook exposé pour la future page

/* ---- visualiseur de deck (dev-showDeck) : en-tête KPI, 3 colonnes
   (aperçu carte survolée | maindeck groupé par type puis CMC | sideboard
   + légalité + calculateur hypergéométrique), rangée de statistiques ---- */
function analyzeList(main, side, withSide){
  const need = new Map();
  const add = (name, qty) => {
    const k = norm(name);
    const cur = need.get(k) || [name, 0, Math.min(collection[k]?.qty||0, qty)];
    cur[1] += qty;
    cur[2] = Math.min(collection[k]?.qty||0, cur[1]);
    need.set(k, cur);
  };
  main.forEach(([n,q]) => add(n,q));
  if(withSide) side.forEach(([n,q]) => add(n,q));
  let tot=0, own=0;
  need.forEach(v => {tot += v[1]; own += v[2];});
  return {need, pct: tot ? own/tot : 1, missingQty: tot-own};
}
async function gatherMeta(names){
  const stale = n => {
    const c = sfCache[norm(n)];
    // entrées du cache d'avant mana_cost/set_type, ou print "memorabilia" (Art Series) : rechargées une fois
    if(!c || c.mana_cost == null || c.set_type == null || c.color_identity == null || isMemorabiliaPrint(c)) return true;   // color_identity ajouté après coup : entrées sans le champ rechargées une fois
    // '' sur une non-land = entrée empoisonnée par l'ancien subFromDbRow (NULL -> '') : à recharger
    // (les vraies cartes sans coût — lands, suspend — ont un type_line Land ou sont rares : on les garde)
    return c.mana_cost === '' && !/land/i.test(c.type_line || '');
  };
  // bump de version : les entrées cachées d'avant le backfill de cards.released_at peuvent
  // porter l'id d'une impression quelconque -> on force un re-résolve local une fois
  // (ensuite set_type 'db' + released_at min = 1ère impression, et ce n'est plus stale)
  if(store.get('mtg_sf_cache_v', 0) < 4){ for(const k of Object.keys(sfCache)) delete sfCache[k]; store.set('mtg_sf_cache_v', 4); saveCache(); }   // v4 : re-résolve local une fois (rankOf set régulier + released_at corrigé côté serveur)
  const missing = [...new Set(names)].filter(stale);
  if(!missing.length) return;
  // 1) LOCAL d'abord : prices.db via /api/cards/meta (hors-ligne, 1 requête par paquet de 100)
  //    localHit = noms résolus en local : leur impression (released_at min = 1ère impression)
  //    est conservée quoi qu'il arrive -> l'image du survol reste celle de la 1ère impression.
  const localHit = new Set();
  for(let i = 0; i < missing.length; i += 100){
    const chunk = missing.slice(i, i + 100);
    try{
      const j = await (await fetch('/api/cards/meta?names=' + encodeURIComponent(chunk.join('|')))).json();
      if(j && j.ok) for(const r of j.cards || []){ const k = norm(r.req); localHit.add(k); delete sfCache[k]; sfCache[k] = subFromDbRow(r); }
    }catch(e){}
  }
  saveCache();
  // 2) repli Scryfall (batch POST /cards/collection) pour les noms encore sans meta correcte
  const todo = missing.filter(stale);
  if(!todo.length) return;
  let batch = new Map();
  try{ batch = await sfNamesBatch(todo); }catch(e){}
  const todo2 = [];
  for(const n of todo){
    const k = norm(n), c = batch.get(k);
    if(c){
      const sub = subFromCard(c);
      const prev = sfCache[k];
      if(localHit.has(k) && prev){
        // hit local : garde l'id (1ère impression) et ne complète que les champs manquants
        sfCache[k] = { ...sub, id: prev.id, set: prev.set, name: prev.name,
          image: prev.image, image_lg: prev.image_lg, art: prev.art,
          mana_cost: prev.mana_cost ?? sub.mana_cost,
          legalities: (prev.legalities && Object.keys(prev.legalities).length) ? prev.legalities : sub.legalities,
          produced_mana: prev.produced_mana || sub.produced_mana,
          color_identity: (prev.color_identity && prev.color_identity.length) ? prev.color_identity : sub.color_identity };
      }else{ delete sfCache[k]; sfCache[k] = sub; }
    }
    else todo2.push(n);
  }
  saveCache();
  for(const n of todo2){
    try{
      const k = norm(n), prev = sfCache[k], keepId = (localHit.has(k) && prev) ? prev.id : null;
      delete sfCache[k]; saveCache(); await sfCardByName(n);
      if(keepId && sfCache[k]) sfCache[k].id = keepId;   // idem : l'image du survol reste la 1ère impression locale
    }catch(e){}
  }
}
function metaOf(name){ return sfCache[norm(name)] || null; }
const TYPE_ORDER = ['Land','Creature','Instant','Sorcery','Enchantment','Artifact','Planeswalker','Autre'];
function typeBucket(m){
  const t = (m?.type_line||'').toLowerCase();
  if(t.includes('land')) return 'Land';
  if(t.includes('creature')) return 'Creature';
  if(t.includes('instant')) return 'Instant';
  if(t.includes('sorcery')) return 'Sorcery';
  if(t.includes('enchantment')) return 'Enchantment';
  if(t.includes('artifact')) return 'Artifact';
  if(t.includes('planeswalker')) return 'Planeswalker';
  return 'Autre';
}
const fmtQty = q => Number.isInteger(q) ? String(q) : q.toFixed(1).replace('.', ',');
const DV_CNAMES = {W:'Blanc',U:'Bleu',B:'Noir',R:'Rouge',G:'Vert',C:'Incolore'};
const DV_CCOL = {W:'#f4e8a6',U:'#6db3f2',B:'#b5a6f4',R:'#f26a6a',G:'#7ec97e',C:'#c8c8c8'};
/* [[name,qty]] → groupé par type (TYPE_ORDER) puis CMC croissant puis nom */
const dvCollapsed = new Set();   // groupes de type pliés (Land, Instant, …, Sideboard), persistant entre les rendus
function dvGroups(list, ctx){
  const sideKey = (ctx && ctx.sideLabel) || 'Sideboard';   // « Commander » en Duel Commander (ctx.sideLabel)
  const g = new Map();
  const put = (key, n, q) => { if(!g.has(key)) g.set(key, []); g.get(key).push([n,q]); };
  for(const [n,q] of list) put(typeBucket(metaOf(n)), n, q);
  if(ctx && ctx.sideInList && ctx.side) for(const [n,q] of ctx.side) put(sideKey, n, q);   // section side dans la liste
  let keys = TYPE_ORDER.filter(k => g.has(k)).concat([...g.keys()].filter(k => !TYPE_ORDER.includes(k)));
  if(g.has(sideKey)){
    keys = keys.filter(k => k !== sideKey);
    if(ctx && ctx.sideFirst) keys.unshift(sideKey);   // ex. Duel Commander : le commandant en 1re position, avant les lands
    else {
      let ia = keys.indexOf('Planeswalker');          // sinon la section est placée juste après le bloc Planeswalker
      if(ia < 0) ia = keys.indexOf('Artifact');
      keys.splice(ia >= 0 ? ia + 1 : keys.length, 0, sideKey);
    }
  }
  keys.forEach(k => g.get(k).sort((a,b) => {
    if(ctx && ctx.cardStats){   // mode agrégé archétype : tri par taux de présence décroissant (du board de la section)
      const board = k === sideKey ? 'side' : 'main';
      const sa = ctx.cardStats.get(norm(a[0])), sb = ctx.cardStats.get(norm(b[0]));
      const va = sa && sa[board], vb = sb && sb[board];
      return ((vb && vb.taux) || 0) - ((va && va.taux) || 0) || ((vb && vb.nb) || 0) - ((va && va.nb) || 0) || norm(a[0]).localeCompare(norm(b[0]));
    }
    const ma = metaOf(a[0]), mb = metaOf(b[0]);
    return ((ma && ma.mv) ?? 99) - ((mb && mb.mv) ?? 99) || norm(a[0]).localeCompare(norm(b[0]));
  }));
  return keys.map(k => [k, g.get(k)]);
}
/* une ligne de carte : qty, nom (clic = zoom), coût en vrais symboles, pastille collection.
   Mode agrégé archétype (ctx.cardStats) : le Nb carte (taux × nombre moyen) en préfixe gras
   devant le nom (comme un deck classique), puis taux de présence et nombre moyen du board
   de la ligne (maindeck, ou sideboard pour la section Sideboard). */
function dvLineHTML(ctx, n, q, board){
  const k = norm(n);
  const collQty = collection[k]?.qty || 0;
  const v = ctx.need.get(k) || [n, q, Math.min(collQty, q)];
  const need = v[1], own = v[2];
  let cls, lab, title;
  if(collQty === 0){ cls = 'part'; lab = '✘'; title = 'Carte absente de la collection'; }   // absente de la collection -> ✘, même si nb carte = 0
  else if(own >= need){ cls = 'full'; lab = '✓'; title = 'Complet dans la collection'; }
  else { cls = 'part'; lab = fmtQty(need - own); title = `Il manque ${fmtQty(need-own)} exemplaire(s)`; }
  const m = metaOf(n);
  const st = ctx.cardStats ? ctx.cardStats.get(k) : null;
  const s = st ? (st[board === 'side' ? 'side' : 'main'] || st.main) : null;
  const bl = board === 'side' ? 'sideboard' : 'maindeck';
  const head = s
    ? `<span class="qty" title="Nb carte = taux de présence × nombre moyen (${bl})">${fmtQty(s.nb)}×</span>`
      + `<span class="nm" data-ci="${esc(n)}" title="Fiche carte (popup collection)">${esc(n)}</span>`
      + `<span class="st" title="Taux de présence (${bl}) = nb de decks listant la carte / échantillon">${Math.round(s.taux*100)}%</span>`
      + `<span class="st" title="Nombre moyen (${bl}) = qté totale / nb de decks listant la carte, quand listée">${fmtQty(s.moy)}</span>`
    : `<span class="qty">${fmtQty(q)}×</span>`
      + `<span class="nm" data-ci="${esc(n)}" title="Fiche carte (popup collection)">${esc(n)}</span>`;
  return `<div class="cardline dv" data-n="${esc(n)}" data-q="${q}" data-own="${collQty}" data-board="${board}">
    ${head}
    <span class="mc">${m ? manaCostHTML(m.mana_cost) : ''}</span>
    <span class="own ${cls}" title="${esc(title)}">${lab}</span>
    ${ctx.editable ? `<span class="row" style="gap:4px"><button class="btn ghost dv-mq" data-mq="dec" title="Retirer 1">−</button><button class="btn ghost dv-mq" data-mq="inc" title="Ajouter 1">+</button><span class="trash dv-rm" title="Retirer la carte">🗑</span></span>` : ''}
  </div>`;
}
function dvListHTML(ctx, list){
  const sideKey = (ctx && ctx.sideLabel) || 'Sideboard';
  return dvGroups(list, ctx).map(([type, items]) => {
    const tot = items.reduce((a,[,q]) => a+q, 0);
    const collapsed = dvCollapsed.has(type);
    return `<div class="dvh-group${collapsed ? ' collapsed' : ''}" data-grp="${esc(type)}"><h4 title="Plier/déplier ce groupe"><span class="chev">${collapsed ? '▸' : '▾'}</span> ${esc(type)} <span class="cnt">(${fmtQty(tot)})</span><span class="rule"></span></h4>` +
      `<div class="dvh-items"${collapsed ? ' style="display:none"' : ''}>` +
      items.map(([n,q]) => dvLineHTML(ctx, n, q, type === sideKey ? 'side' : 'main')).join('') + '</div></div>';
  }).join('');
}
function manaCurve(list){            // nb de cartes par CMC (main uniquement, terrains exclus)
  const cur = [0,0,0,0,0,0,0,0];
  for(const [n,q] of list){
    const m = metaOf(n); if(!m) continue;
    if(/land/i.test(m.type_line||'')) continue;
    cur[Math.min(7, m.mv ?? 0)] += q;
  }
  return cur;
}
function costColors(list){          // couleurs des pips de coût (mana_cost), repli couleurs de la carte
  const c = {W:0,U:0,B:0,R:0,G:0,C:0};
  for(const [n,q] of list){
    const m = metaOf(n); if(!m) continue;
    if(m.mana_cost){ const cc = costColorCounts(m.mana_cost); for(const k in c) c[k] += cc[k]*q; }
    else if((m.colors||[]).length){ m.colors.forEach(x => { if(c[x] != null) c[x] += q; }); }
    else c.C += q;
  }
  return c;
}
function landProduces(list){        // couleurs produites par les lands (produced_mana, repli parse oracle)
  const c = {W:0,U:0,B:0,R:0,G:0,C:0};
  for(const [n,q] of list){
    const m = metaOf(n); if(!m || !/land/i.test(m.type_line||'')) continue;
    if(m.produced_mana && m.produced_mana.length){ m.produced_mana.forEach(a => { if(c[a] != null) c[a] += q; }); continue; }
    const adds = [...(m.oracle||'').matchAll(/Add \{([WUBRGC])\}/gi)].map(x => x[1].toUpperCase());
    if(!adds.length){ if(/any type/i.test(m.oracle||'')) continue; c.C += q; continue; }
    adds.forEach(a => c[a] != null ? c[a] += q : c.C += q);
  }
  return c;
}
const LEGAL_FMTS = [['standard','Standard'],['pioneer','Pioneer'],['modern','Modern'],['legacy','Legacy'],
  ['vintage','Vintage'],['pauper','Pauper'],['premodern','Premodern'],['duel','Duel Commander']];   // Commander volontairement absent (non suivi)
/* ---- règles de construction des decks ----
   - lands de base (y compris snow-covered et Wastes) : nombre illimité ;
   - formats 60 cartes (standard, pioneer, pauper, modern, premodern, legacy, vintage) :
     main >= 60, sideboard <= 15, max 4 copies d'une carte (main + side confondus) hors lands de base ;
   - vintage : les cartes « restricted » (legalities.vintage === 'restricted', liste Scryfall)
     sont limitées à 1 exemplaire ;
   - duel commander : 100 cartes au total (commandant inclus), singleton hors lands de base,
     cartes légales en 'duel', et identité de couleur du commandant respectée ;
   - commander (EDH) : volontairement NON implémenté (légalité carte seule). */
const BASIC_LANDS = new Set(['Island','Snow-Covered Island','Forest','Snow-Covered Forest','Mountain','Snow-Covered Mountain',
  'Swamp','Snow-Covered Swamp','Plains','Snow-Covered Plains','Wastes','Snow-Covered Wastes'].map(norm));
const SIXTY_FMTS = new Set(['standard','pioneer','pauper','modern','premodern','legacy','vintage']);
function isBasicLand(n, m){ return BASIC_LANDS.has(norm(n)) || (!!m && /basic/i.test(m.type_line || '')); }
/* identité de couleur d'une carte : champ Scryfall color_identity quand présent (autoritaire) ;
   sinon repli = couleurs + symboles de mana de l'oracle + produced_mana. Ne PAS se fier à
   l'oracle seul : « Add {W}, {U}, {B}, {R}, or {G} » (Birds of Paradise) ferait croire 5 couleurs. */
function colorIdentity(m){
  if(m && m.color_identity) return new Set(m.color_identity);
  const s = new Set(m?.colors || []);
  for(const t of (m?.oracle || '').match(/\{[^}]+\}/g) || []) for(const ch of t) if('WUBRG'.includes(ch)) s.add(ch);
  for(const p of m?.produced_mana || []) if('WUBRG'.includes(p)) s.add(p);
  return s;
}
function canBeCommander(m){
  const t = (m?.type_line || '').toLowerCase();
  return /legendary/.test(t) && /creature/.test(t) || /can be your commander/i.test(m?.oracle || '');
}
function deckLegalities(main, side){
  const list = main.concat(side);
  const qty = new Map();   // norm(nom) -> [nom, total main+side]
  for(const [n,q] of list){ const k = norm(n); const e = qty.get(k) || [n, 0]; e[1] += q; qty.set(k, e); }
  const mainN = main.reduce((a,[,q]) => a+q, 0);
  const sideN = side.reduce((a,[,q]) => a+q, 0);
  const status = {}, why = {};
  for(const [fk, fl] of LEGAL_FMTS){
    let legal = true, known = false;
    const reasons = [];
    for(const [n] of list){
      const lg = metaOf(n)?.legalities;
      if(!lg || !Object.keys(lg).length) continue;   // legalities vide (cardsmeta pas encore relancé) = inconnu, PAS illégal
      known = true;
      if(lg[fk] !== 'legal' && lg[fk] !== 'restricted'){ legal = false; reasons.push(`${n} : ${lg[fk] || 'non légal'} en ${fl}`); break; }
    }
    let construct = true;
    if(SIXTY_FMTS.has(fk)){
      if(mainN < 60){ construct = false; reasons.push(`maindeck ${mainN} cartes < 60`); }
      if(sideN > 15){ construct = false; reasons.push(`sideboard ${sideN} cartes > 15`); }
      for(const [, [n, q]] of qty){
        const m = metaOf(n);
        if(q > 4 && !isBasicLand(n, m)){ construct = false; reasons.push(`${q}x ${n} (max 4)`); }
        if(fk === 'vintage' && q > 1 && m?.legalities?.vintage === 'restricted'){ construct = false; reasons.push(`${q}x ${n} (restreint en Vintage : max 1)`); }
      }
    }else if(fk === 'duel'){
      if(mainN + sideN !== 100){ construct = false; reasons.push(`${mainN + sideN} cartes au total (100 requis, commandant inclus)`); }
      for(const [, [n, q]] of qty){
        if(q > 1 && !isBasicLand(n, metaOf(n))){ construct = false; reasons.push(`${q}x ${n} (singleton)`); }
      }
      // identité de couleur : chaque carte doit être dans l'identité du commandant
      const cmds = list.filter(([n]) => canBeCommander(metaOf(n))).map(([n]) => n);
      if(!cmds.length){ construct = false; reasons.push('aucun commandant détecté (créature légendaire)'); }
      else{
        const okId = cmds.some(cn => {
          const id = colorIdentity(metaOf(cn));
          return list.every(([n]) => [...colorIdentity(metaOf(n))].every(c => id.has(c)));
        });
        if(!okId){ construct = false; reasons.push(`hors identité de couleur du commandant (${cmds.join(', ')})`); }
      }
    }
    status[fk] = !construct ? 'not' : (known ? (legal ? 'legal' : 'not') : 'unknown');
    why[fk] = reasons;
  }
  return { status, why };
}
/* ---- colonne droite : sideboard + légalité + calculateur hypergéométrique ---- */
function hypHTML(){
  return `<div class="hyp"><h4>Calculateur hypergéométrique</h4>
    <div class="hr"><span>Cartes dans le deck (N)</span><input type="number" data-hp="n" value="60" min="10" max="100"></div>
    <div class="hr"><span>Copies de la carte (K)</span><input type="number" data-hp="k" value="4" min="1" max="15"></div>
    <div class="hr"><span>Cartes tirées (n)</span><input type="number" data-hp="d" value="7" min="1" max="99"></div>
    <div class="hr"><span>Minimum voulu (k)</span><input type="number" data-hp="x" value="1" min="1" max="15"></div>
    <div class="res"><span class="hint">P(tirer au moins k)</span><br><b data-hp="p">—</b>
      <div class="rbar"><div data-hp="bar"></div></div></div></div>`;
}
function dvSideHTML(ctx){
  const tot = ctx.side.reduce((a,[,q]) => a+q, 0);
  const { status: lg, why } = deckLegalities(ctx.main, ctx.side);
  const legal = Object.entries(lg).map(([k,v]) => {
    const w = (why[k] || []).join(' ; ');
    return `<span class="pill" style="margin:2px;color:${v==='legal'?'var(--ok)':v==='not'?'var(--bad)':'var(--muted)'}"${w ? ` title="${esc(w)}"` : ''}>${LEGAL_FMTS.find(x=>x[0]===k)[1]} : ${v==='legal'?'✔':v==='not'?'✘':'?'}</span>`;
  }).join('');
  const sideKey = (ctx && ctx.sideLabel) || 'Sideboard';
  const sc = dvCollapsed.has(sideKey);
  return `<div class="dvh-group${sc ? ' collapsed' : ''}" data-grp="${esc(sideKey)}"><h4 title="Plier/déplier ce groupe"><span class="chev">${sc ? '▸' : '▾'}</span> ${esc(sideKey)} <span class="cnt">(${fmtQty(tot)})</span><span class="rule"></span></h4>
    <div class="dvh-items"${sc ? ' style="display:none"' : ''}>${ctx.side.map(([n,q]) => dvLineHTML(ctx, n, q, 'side')).join('')}</div></div>
    <div class="dv-side"><div class="dv-legal"><h4>Légalité du deck</h4><div>${legal}</div></div>
    ${hypHTML()}</div>`;
}
/* ---- encart gauche : dernière carte survolée ---- */
function dvHoverHTML(){
  return `<aside class="dv-hover">
    <div class="cardart empty" data-hv="art">Survolez une carte…</div>
    <div data-hv="info" style="display:none">
      <div class="cname" data-hv="name"></div>
      <div class="ctype" data-hv="type"></div>
      <div class="crow"><span class="hint">Coût</span><span class="mc" data-hv="cost"></span></div>
      <div class="crow"><span class="hint">Dans la collection</span><b data-hv="own"></b></div>
      <div class="crow"><span class="hint">Requis par le deck</span><b data-hv="need"></b></div>
    </div></aside>`;
}
function bindHover(root){
  const hv = t => root.querySelector(`[data-hv="${t}"]`);
  root.querySelectorAll('.cardline.dv').forEach(l => l.addEventListener('mouseenter', () => {
    const n = l.dataset.n, q = +l.dataset.q, own = +l.dataset.own;
    const m = metaOf(n);
    const art = hv('art');
    if(m && m.id){ art.className = 'cardart'; art.innerHTML = cardImgTag(m.id, 'large', '', n); }   // cache local d'abord, CDN + persistance sinon
    else if(m && (m.image_lg || m.image)){ art.className = 'cardart'; art.innerHTML = `<img src="${esc(m.image_lg || m.image)}" alt="${esc(n)}">`; }
    else { art.className = 'cardart empty'; art.textContent = n; }
    hv('name').textContent = n;
    hv('type').textContent = m ? (m.type_line || '') : '';
    hv('cost').innerHTML = m ? manaCostHTML(m.mana_cost) : '';
    hv('own').textContent = own;
    hv('need').textContent = fmtQty(q);
    hv('info').style.display = '';
  }));
}
/* ---- rangée de statistiques ---- */
function dvStatsHTML(ctx){
  return `<div class="dv-stats">
    <div class="stat"><h4>Courbe de mana</h4><canvas class="chart" data-ch="curve"></canvas></div>
    <div class="stat"><h4>Couleurs des coûts</h4><div class="donut-wrap"><canvas class="chart" data-ch="pie1" style="width:150px;height:150px"></canvas><div class="dleg" data-leg="pie1"></div></div></div>
    <div class="stat"><h4>Mana produit par les lands</h4><div class="donut-wrap"><canvas class="chart" data-ch="pie2" style="width:150px;height:150px"></canvas><div class="dleg" data-leg="pie2"></div></div></div>
  </div>`;
}
/* ---- hypergéométrique ---- */
function comb(n,r){ r = Math.min(r, n-r); if(r < 0) return 0; let x = 1; for(let i=0;i<r;i++) x = x*(n-i)/(i+1); return x; }
function hypergeo(N,K,n,k){
  if(n > N || k > n) return 0;
  const d = comb(N,n); if(!d) return 0;
  let p = 0;
  for(let i = Math.max(k,0); i <= Math.min(K,n); i++) p += comb(K,i)*comb(N-K,n-i)/d;
  return Math.min(Math.max(p,0),1);
}
function bindHyp(root){
  const inp = t => root.querySelector(`[data-hp="${t}"]`);
  if(!inp('n')) return;   // pas de calculateur hypergéométrique (vue archétypes, ctx.noRules)
  const upd = () => {
    const p = hypergeo(+inp('n').value, +inp('k').value, +inp('d').value, +inp('x').value);
    inp('p').textContent = (p*100).toLocaleString('fr-FR', {maximumFractionDigits:1}) + ' %';
    inp('bar').style.width = (p*100).toFixed(1) + '%';
  };
  ['n','k','d','x'].forEach(t => inp(t).addEventListener('input', upd));
  upd();
}
/* ---- assemblage du visualiseur ---- */
function dvHeadT8(d, a){
  return `<div class="col"><h2 class="dv-h2">${esc(d[3]||'Deck')} <span class="fmt">${esc(fmtName(d[1]))}</span></h2>
    <p class="hint" style="margin:4px 0 0">${esc(d[4]||'')} · <b>${esc(d[5]||'')}</b> · #${d[2]}<br>
      ${esc(d[6]||'')} — ${esc(d[7]||'')} · ${frDate(d[8])}${d[12]!=null ? ` · ${d[12]} joueurs` : ''}</p></div>
    <div class="dv-kpi">
      <div class="box"><div class="v${a.pct>=1?' ok':''}">${Math.round(a.pct*100)}%</div><div class="l">possédé</div></div>
      <div class="box"><div class="v" style="color:${a.missingQty?'var(--bad)':'var(--ok)'}">${a.missingQty||0}</div><div class="l">cartes manquantes</div></div>

    </div>`;
}
function renderDeckViewer(root, ctx){
  root.innerHTML = `<div class="dv-head">${ctx.headHTML}</div>
    <div class="dv-body">
      ${dvHoverHTML()}
      <div class="dv-list">${dvListHTML(ctx, ctx.main)}</div>
      <div class="dv-right">${ctx.rightHTML != null ? ctx.rightHTML : dvSideHTML(ctx)}</div>
    </div>
    ${dvStatsHTML(ctx)}`;
  bindDeckViewer(root, ctx);
}
function drawDvCharts(root, main){
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5b8cff';
  const cv = s => root.querySelector(`canvas[data-ch="${s}"]`);
  const a = cv('curve');
  if(a) chartBars(a, ['0','1','2','3','4','5','6','7+'], manaCurve(main), [accent], v => v.toFixed(1).replace('.', ','));   // 1 chiffre après la virgule
  const mk = obj => Object.entries(obj).filter(([,v]) => v>0).sort((x,y) => y[1]-x[1]);
  for(const [ch, entries] of [['pie1', mk(costColors(main))], ['pie2', mk(landProduces(main))]]){
    const c = cv(ch); if(!c) continue;
    chartDonut(c, entries.map(x=>x[1]), entries.map(x=>DV_CNAMES[x[0]]||x[0]), entries.map(x=>DV_CCOL[x[0]]||'#c8c8c8'));
    const leg = root.querySelector(`[data-leg="${ch}"]`);
    if(leg) leg.innerHTML = entries.length
      ? entries.map(([k,v]) => `<div><i style="background:${DV_CCOL[k]}"></i>${DV_CNAMES[k]} <b>${v.toFixed(1).replace('.', ',')}</b></div>`).join('')
      : '<span class="hint">—</span>';
  }
}
function bindDeckViewer(root, ctx){
  bindHover(root);
  // groupes de type pliables : clic sur le h4
  root.querySelectorAll('.dvh-group > h4').forEach(h => h.addEventListener('click', () => {
    const g = h.closest('.dvh-group'), items = g.querySelector('.dvh-items');
    const collapsed = g.classList.toggle('collapsed');
    if(items) items.style.display = collapsed ? 'none' : '';
    const chev = h.querySelector('.chev'); if(chev) chev.textContent = collapsed ? '▸' : '▾';
    if(collapsed) dvCollapsed.add(g.dataset.grp); else dvCollapsed.delete(g.dataset.grp);
  }));
  // clic sur le nom -> popup fiche carte (identique collection / recherche avancée) ;
  // depuis la modale deck, la fermeture de la fiche restaure le deck (setModalBack)
  root.querySelectorAll('.cardline .nm').forEach(el => el.addEventListener('click', () => {
    R.showCardInfo(el.dataset.ci);   // openModal est appelé en tête de showCardInfo (synchrone)
    if(ctx.isModal) setModalBack(() => { closeModal(); if(dvLastDeck) showDeckData(dvLastDeck); });
  }));
  if(ctx.editable){
    root.querySelectorAll('.dv-mq').forEach(b => b.addEventListener('click', () => {
      const l = b.closest('.cardline');
      ctx.editable.onEdit(l.dataset.n, l.dataset.board, b.dataset.mq === 'inc' ? 1 : -1);
    }));
    root.querySelectorAll('.dv-rm').forEach(b => b.addEventListener('click', () => {
      const l = b.closest('.cardline');
      ctx.editable.onEdit(l.dataset.n, l.dataset.board, 0);
    }));
  }
  bindHyp(root);
  drawDvCharts(root, ctx.main);
}
async function showDeckByDid(did){
  let j;
  try{ j = await (await fetch('/api/decks/deck?did=' + encodeURIComponent(did))).json(); }catch(e){ return; }
  if(j && j.ok && j.deck) showDeckData(j.deck);
}
let dvLastDeck = null;   // dernier deck MTGTop8 ouvert en modale (retour depuis la popup carte)
async function showDeckData(d){
  dvLastDeck = d;
  const {main, side} = parseLists(d[10], d[11]);
  const a = analyzeLists(main, side, true);
  const headHTML = dvHeadT8(d, a);
  // en-tête (nom/tournoi/KPI) affiché tout de suite, le corps arrive après le chargement des cartes
  openModal(`<button class="close" id="mclose2">✕</button><div id="dvroot"><div class="dv-head">${headHTML}</div><p class="hint" style="margin-top:14px">Chargement des cartes…</p></div>`, 'xl');
  $('#mclose2').onclick = closeModal;
  await gatherMeta([...new Set(main.concat(side).map(([n]) => n))]);
  renderDeckViewer($('#dvroot'), { headHTML, main, side, need: a.need, isModal: true, sideLabel: d[1] === 'EDH' ? 'Commander' : 'Sideboard' });
}

/* ============================================================
   VUE DECKS JOUABLES
   ============================================================ */
let pf = {fmt:'ALL', withSide:false, minPct:100, q:'', sort:'pct'};
function vPlayable(app){
  app.innerHTML = `
  <div class="panel"><div class="row">
    <select id="p-fmt"><option value="ALL">Tous les formats</option>
      ${Object.entries(FMT_NAMES).map(([k,v])=>`<option value="${k}" ${pf.fmt===k?'selected':''}>${v}</option>`).join('')}</select>
    <select id="p-sort"><option value="pct" ${pf.sort==='pct'?'selected':''}>Tri : complétude</option>
      <option value="date" ${pf.sort==='date'?'selected':''}>Tri : date</option>
      <option value="players" ${pf.sort==='players'?'selected':''}>Tri : taille du tournoi</option></select>
    <label class="hint"><input type="checkbox" id="p-side" ${pf.withSide?'checked':''}> Compter le sideboard</label>
    <input type="range" id="p-pct" min="0" max="100" value="${pf.minPct}">
    <span class="hint" id="p-pctlab">Complétude ≥ ${pf.minPct}%</span>
    <input type="text" id="p-q" placeholder="Deck / archétype / joueur…" value="${esc(pf.q)}">
  </div></div>
  <div id="pres"><p class="hint">Analyse…</p></div>`;
  const bind = (id, key) => { const el = app.querySelector(id);
    el.onchange = el.oninput = () => { pf[key] = el.type==='checkbox'?el.checked:el.value;
      if(key==='minPct') app.querySelector('#p-pctlab').textContent = `Complétude ≥ ${el.value}%`;
      clearTimeout(pf._t); pf._t = setTimeout(()=>runPlayable(app), 200); }; };
  bind('#p-fmt','fmt'); bind('#p-sort','sort'); bind('#p-side','withSide'); bind('#p-pct','minPct'); bind('#p-q','q');
  runPlayable(app);
}
async function runPlayable(app){
  const box = app.querySelector('#pres');
  box.innerHTML = '<p class="hint">Analyse…</p>';
  const params = new URLSearchParams({fmt: pf.fmt, minPct: String(pf.minPct), q: pf.q,
    withSide: pf.withSide ? '1' : '0', sort: pf.sort, page: '1', limit: '200'});
  let j;
  try{ j = await (await fetch('/api/decks/playable?' + params.toString())).json(); }
  catch(e){ box.innerHTML = '<p class="hint">Erreur réseau (GET /api/decks/playable).</p>'; return; }
  if(!j || !j.ok){
    if(j && j.building){ box.innerHTML = '<p class="hint">Calcul de l\'analyse côté serveur en cours…</p>'; clearTimeout(pf._rt); pf._rt = setTimeout(() => runPlayable(app), 3000); return; }
    box.innerHTML = `<p class="hint">${esc((j && j.error) || 'Erreur inconnue.')}</p>`; return;
  }
  const out = j.rows;   // [{did, pct, missing, d:[13 champs]}]
  const n100 = out.filter(o => Math.round(o.pct*100) === 100).length;
  box.innerHTML = `
  <p class="hint" style="margin-bottom:12px"><b>${j.total}</b> decks · dont <b>${n100}</b> jouables à 100%${j.cached ? '' : ' (recalcul en cours côté serveur…)'}</p>
  <div class="deck-list">${out.map(o => {
    const d = o.d, pct = Math.round(o.pct*100);
    return `<div class="deck" data-did="${esc(o.did)}">
      <h3>${esc(d[3])} ${pct===100?'✅':''}</h3>
      <div class="meta"><span class="fmt">${fmtName(d[1])}</span> ${esc(d[4]||'')} · ${esc(d[5]||'')} · #${d[2]}<br>
        ${esc(d[6])} · ${esc(d[8])}</div>
      <div class="bar"><div style="width:${pct}%;background:${pct>=95?'var(--ok)':pct>=70?'var(--warn)':'var(--bad)'}"></div></div>
      <div class="row" style="justify-content:space-between">
        <b style="color:${pct===100?'var(--ok)':pct>=70?'var(--warn)':'var(--accent)'}">${pct}%</b>
        <span class="missing">${o.missing} manquantes</span></div>
    </div>`;}).join('')}</div>
  ${j.total > out.length ? `<p class="hint" style="margin-top:10px">${out.length} meilleurs résultats affichés sur ${j.total}.</p>` : ''}`;
  box.querySelectorAll('.deck').forEach(el => el.onclick = () => showDeckByDid(+el.dataset.did));
}

R.views.decks = vDecks;   // le burger rouvre la liste des tournois (état des filtres conservé)
R.views.playable = vPlayable;
R.showDeckByDid = showDeckByDid;

export { vDecks, analyzeList, gatherMeta, metaOf, typeBucket, manaCurve, costColors, landProduces, deckLegalities, renderDeckViewer, showDeckByDid, showDeckData, vPlayable, runPlayable, loadFmtMeta, t8dateBounds, dvHeadT8, TYPE_ORDER, LEGAL_FMTS, pf };
