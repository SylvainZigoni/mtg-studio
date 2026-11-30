import { $, eur, frDate } from './core/util.js';
import { ordOf, isoOf } from './core/pricedb.js';
/* retour de modale imbriquée (ex. popup carte ouverte depuis le visualiseur de
   deck) : setModalBack(fn) ; closeModal exécute fn au lieu de fermer si posé */
let modalBack = null;
function setModalBack(fn){ modalBack = fn; }
function openModal(html, cls){
  const m = $('#modal'); m.classList.remove('wide'); m.classList.remove('xl');
  if(cls) cls.split(' ').forEach(c => c && m.classList.add(c));
  m.innerHTML = html;
  $('#modalbg').classList.add('open');
  $('#modalbg').onclick = e => { if(e.target.id==='modalbg') closeModal(); };
}
function closeModal(){
  if(modalBack){ const fn = modalBack; modalBack = null; fn(); return; }
  $('#modalbg').classList.remove('open'); $('#modal').classList.remove('wide'); $('#modal').classList.remove('xl');
}

/* ---- jauge de prix à deux poignées (échelle logarithmique) ----
   Bornes initiales : /api/pricerange (min/max de prices.db), repli 0,01 €..1000 €.
   setPriceBounds(min,max) ne fait qu'élargir la plage si besoin (cache froid) : l'échelle reste stable,
   les poignées restent déplaçables sur toute la plage et affichent toujours la vraie valeur.
   F.pmin / F.pmax : '' = pas de borne (poignée à l'extrémité). */
let priceRangeCache = null;
async function fetchPriceRange(){
  if(priceRangeCache) return priceRangeCache;
  try{
    const r = await fetch('/api/pricerange');
    const j = await r.json();
    if(r.ok && j.ok) priceRangeCache = { min: Math.max(0.01, +j.min || 0.01), max: Math.max(1, +j.max || 1) };
  }catch(e){}
  return priceRangeCache || { min: 0.01, max: 1000 };
}
function priceRangeHTML(){
  return `<div class="pricerange" id="pricerange" title="Fourchette de prix (échelle logarithmique)">
    <div class="pr-track"><div class="pr-fill" id="prfill"></div></div>
    <input type="range" id="prmin" min="0" max="1000" step="1" value="0">
    <input type="range" id="prmax" min="0" max="1000" step="1" value="1000">
    <div class="pr-labs"><span id="prminlab"></span><span id="prmaxlab"></span></div>
  </div>`;
}
let activeGauge = null;
/* branche la jauge sur F.pmin/F.pmax ; onSearch appelé au relâchement d'une poignée.
   Synchrone si le cache de bornes est chaud (pour que setPriceBounds juste après fonctionne). */
function wirePriceRange(app, F, onSearch, bounds){
  const box = app.querySelector('#pricerange'); if(!box) return;
  const wire = range => {
    const g = { F, floor: range.min, top: range.max };
    g.fullFloor = range.min; g.fullTop = range.max;   // plage complète, ne se resserre jamais
    if(bounds && bounds[1] > 0){ let ba = Math.max(0.01, +bounds[0] || 0), bb = +bounds[1]; if(bb <= ba) bb = ba + Math.max(0.01, ba * 0.01); g.floor = Math.min(g.floor, ba); g.top = Math.max(g.top, bb); }   // élargissement seul (cache froid), jamais de resserrement
    g.toT = v => Math.max(0, Math.min(1000, Math.round(1000 * Math.log(Math.max(v, g.floor) / g.floor) / Math.log(g.top / g.floor))));
    g.toV = t => g.floor * Math.pow(g.top / g.floor, t / 1000);
    g.rmin = box.querySelector('#prmin'); g.rmax = box.querySelector('#prmax');
    g.fill = box.querySelector('#prfill'); g.lmin = box.querySelector('#prminlab'); g.lmax = box.querySelector('#prmaxlab');
    g.rmin.value = F.pmin !== '' ? g.toT(+F.pmin) : 0;
    g.rmax.value = F.pmax !== '' ? g.toT(+F.pmax) : 1000;
    g.paint = () => {
      const a = +g.rmin.value, b = +g.rmax.value;
      g.fill.style.left = (a / 10) + '%';
      g.fill.style.width = Math.max(0, (b - a) / 10) + '%';
      g.lmin.textContent = a === 0 ? '0 €' : eur(g.toV(a));
      g.lmax.textContent = b >= 1000 ? eur(g.top) : eur(g.toV(b));
      g.rmin.style.zIndex = a > b - 15 ? 5 : 3;   // poignée du dessus quand elles se croisent
    };
    g.apply = () => {
      const a = +g.rmin.value, b = +g.rmax.value;
      F.pmin = a === 0 ? '' : String(Math.round(g.toV(a) * 100) / 100);
      F.pmax = b >= 1000 ? '' : String(Math.round(g.toV(b) * 100) / 100);
      g.paint();
    };
    g.rmin.addEventListener('input', () => { if(+g.rmin.value > +g.rmax.value) g.rmin.value = g.rmax.value; g.apply(); });
    g.rmax.addEventListener('input', () => { if(+g.rmax.value < +g.rmin.value) g.rmax.value = g.rmin.value; g.apply(); });
    g.rmin.addEventListener('change', () => onSearch && onSearch());
    g.rmax.addEventListener('change', () => onSearch && onSearch());
    activeGauge = g;
    g.paint();
  };
  if(priceRangeCache) wire(priceRangeCache);
  else fetchPriceRange().then(wire);
}
/* resserre la jauge active sur [mn, mx] (ex : prix min/max des cartes correspondant aux filtres actifs) */
function setPriceBounds(mn, mx){
  const g = activeGauge; if(!g) return;
  if(!(mx > 0) || !(mn >= 0) || mn >= mx) return;
  g.floor = Math.min(g.fullFloor || 0.01, Math.max(0.01, mn));   // jamais sous la plage complète : poignées toujours remises à fond
  g.top = Math.max(g.fullTop || 1000, mx);
  g.rmin.value = g.F.pmin !== '' ? g.toT(+g.F.pmin) : 0;
  g.rmax.value = g.F.pmax !== '' ? g.toT(+g.F.pmax) : 1000;
  if(+g.rmin.value > +g.rmax.value) g.rmin.value = g.rmax.value;   // poignées jamais croisées
  g.paint();
}

/* ---- frise de dates à 2 curseurs (.evrange) + 2 date pickers calendrier synchronisés ----
   p = préfixe des ids (ex. 'ev' -> #evmin/#evmax/#evfill/#evlabmin/#evlabmax/#evdfrom/#evdto) */
function evRangeHTML(p, b, from, to){
  return `<div class="row" style="margin-top:12px">
    <span class="hint">Date :</span>
    <div class="evrange">
      <div class="ev-track"><div class="ev-fill" id="${p}fill"></div></div>
      <input type="range" id="${p}min" min="${b.min}" max="${b.max}" step="1" value="${from}">
      <input type="range" id="${p}max" min="${b.min}" max="${b.max}" step="1" value="${to}">
      <div class="ev-labs"><span id="${p}labmin">${frDate(isoOf(from))}</span><span id="${p}labmax">${frDate(isoOf(to))}</span></div>
    </div>
    <input type="date" id="${p}dfrom" min="${isoOf(b.min)}" max="${isoOf(b.max)}" value="${isoOf(from)}" title="Date de début (calendrier)">
    <span class="hint">→</span>
    <input type="date" id="${p}dto" min="${isoOf(b.min)}" max="${isoOf(b.max)}" value="${isoOf(to)}" title="Date de fin (calendrier)">
  </div>`;
}
/* branche la frise + les pickers : curseur -> labels/fill/pickers, debounce 250 ms -> onCommit(from,to) ;
   date picker -> positionne le curseur (clampé aux bornes), même debounce */
function wireEvRange(app, o){
  const evmin = app.querySelector('#' + o.p + 'min'), evmax = app.querySelector('#' + o.p + 'max');
  if(!evmin || !evmax) return;
  const dfrom = app.querySelector('#' + o.p + 'dfrom'), dto = app.querySelector('#' + o.p + 'dto');
  let rt = null;
  const labs = () => {
    const lmin = app.querySelector('#' + o.p + 'labmin'), lmax = app.querySelector('#' + o.p + 'labmax');
    if(lmin) lmin.textContent = frDate(isoOf(+evmin.value));
    if(lmax) lmax.textContent = frDate(isoOf(+evmax.value));
    if(dfrom) dfrom.value = isoOf(+evmin.value);   // la frise met à jour les date pickers
    if(dto) dto.value = isoOf(+evmax.value);
    const f = app.querySelector('#' + o.p + 'fill'), mn = +evmin.min, mx = +evmax.max;
    if(f && mx > mn){
      f.style.left  = ((+evmin.value - mn) / (mx - mn) * 100) + '%';
      f.style.right = (100 - (+evmax.value - mn) / (mx - mn) * 100) + '%';
    }
  };
  const commit = () => { clearTimeout(rt); rt = setTimeout(() => o.onCommit(+evmin.value, +evmax.value), 250); };
  const onrange = () => { evmin.max = evmax.value; evmax.min = evmin.value; labs(); commit(); };
  evmin.oninput = onrange; evmax.oninput = onrange;
  if(dfrom) dfrom.onchange = () => { if(dfrom.value) evmin.value = String(Math.max(o.min, Math.min(o.max, ordOf(dfrom.value)))); onrange(); };
  if(dto)   dto.onchange   = () => { if(dto.value)   evmax.value = String(Math.max(o.min, Math.min(o.max, ordOf(dto.value))));   onrange(); };
  labs();
}

/* ---- zoom au survol des visuels (délégation globale, une seule fois) ---- */
if(!window.__zoomInit){
  window.__zoomInit = true;
  const z = () => document.getElementById('zoomer');
  document.addEventListener('mouseover', e => {
    const im = e.target;
    if(im && im.tagName === 'IMG' && im.dataset.zoom){
      const el = z(); el.querySelector('img').src = im.dataset.zoom; el.style.display = 'block';
    }
  });
  document.addEventListener('mouseout', e => {
    if(e.target && e.target.tagName === 'IMG' && e.target.dataset.zoom){ const el = z(); if(el) el.style.display = 'none'; }
  });
  document.addEventListener('mousemove', e => {
    const el = z(); if(!el || el.style.display !== 'block') return;
    const w = 300, h = 420;
    let x = e.clientX + 18, y = e.clientY - h/2;
    if(x + w > innerWidth) x = e.clientX - w - 18;
    y = Math.max(8, Math.min(innerHeight - h - 8, y));
    el.style.left = x + 'px'; el.style.top = y + 'px';
  });
}

export { openModal, closeModal, setModalBack, priceRangeHTML, wirePriceRange, fetchPriceRange, setPriceBounds, evRangeHTML, wireEvRange };
