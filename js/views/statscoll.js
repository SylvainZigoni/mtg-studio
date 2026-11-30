import { FMT_NAMES, $, $$, esc, norm, eur, fmtName, CONDS, COND_LABEL, LANGS } from '../core/util.js';
import { pushState, setSyncBadge, store, SYNC_KEYS, syncTimer } from '../core/store.js';
import { collStats, collQtyNames } from '../core/model.js';
import { sfFetch, sfPump, sfCardByName, sfAutocomplete, getPrintCache, sfPrints, sfSetPrints, printFor, entryPrice, setIcon, sfSearchUrl, sfSearch, sfSets, sfArtists, entryPrintSync, sfCache, saveCache, sfQueue, PRINT_CACHE_KEY, ALL_LANGS_Q, SET_ICONS } from '../core/scryfall.js';

import { deriveTags, getCustomTags, addCustomTag, removeCustomTag, allTags, functionalProfile, similarQuery, similarityLabels, CUSTOM_TAGS, SIGS } from '../core/cards.js';
import { openModal, closeModal } from '../ui.js';
import { R, S } from '../core/registry.js';

/* ============================================================
   VUE STATISTIQUES COLLECTION
   ============================================================ */
let scF = {fmt:'MO', from:'', to:'', ntop:24};
async function vStatsColl(app){
  app.innerHTML = `
  <div class="statgrid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr))">
    <div class="panel" style="margin:0"><h3>Vue d'ensemble</h3><div id="scov"><p class="hint">Calcul…</p></div></div>
    <div class="panel" style="margin:0"><h4 class="sub">Cartes par année d'impression</h4><canvas class="chart" id="scyears"></canvas></div>
    <div class="panel" style="margin:0"><h4 class="sub">Extensions les plus représentées</h4><div id="scsets"></div></div>
    <div class="panel" style="margin:0"><h4 class="sub">Cartes les plus possédées</h4><div id="sctop"></div></div>
  </div>
  <div class="panel"><h3>Valorisation de la collection</h3><div id="scval"><p class="hint">Calcul…</p></div></div>
  <div class="panel"><h3>Cartes les plus jouées par format — taux de possession</h3>
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
      <select id="sc-fmt">${Object.entries(FMT_NAMES).map(([k,v]) => `<option value="${k}" ${scF.fmt===k?'selected':''}>${v}</option>`).join('')}</select>
      <label class="hint">du <input type="date" id="sc-from" value="${scF.from}" style="color-scheme:dark"></label>
      <label class="hint">au <input type="date" id="sc-to" value="${scF.to}" style="color-scheme:dark"></label>
      <button class="btn ghost" id="sc-clear">Toutes dates</button>
    </div>
    <div id="scowned"></div>
  </div>`;
  // ---- agrégats côté serveur (/api/collection/stats : mtg_data.db + prices.db joints)
  let st = null;
  try{ st = await collStats(); }catch(e){}
  if(!st){ app.querySelector('#scov').innerHTML = '<p class="hint">⚠ statistiques indisponibles (serveur injoignable ?)</p>'; }
  else{
    const totalQty = st.qty;
    const years = st.years || {};
    const ykeys = Object.keys(years).sort();
    app.querySelector('#scov').innerHTML = `
      <p style="font-size:26px;font-weight:700">${st.entries} groupes · ${totalQty} exemplaires</p>
      <p class="hint">agrégats calculés côté serveur (mtg_data.db + prices.db)</p>`;
    const cy = app.querySelector('#scyears');
    if(ykeys.length) chartBars(cy, ykeys, ykeys.map(k => years[k]), ['var(--accent)']);
    else cy.replaceWith('<p class="hint">Aucune donnée d\'année.</p>');
    // ---- top extensions / top cartes
    const topSets = Object.entries(st.perSet).sort((a,b) => b[1].qty - a[1].qty).slice(0,10);
    app.querySelector('#scsets').innerHTML = topSets.map(([s,ps]) => `<div class="row" style="justify-content:space-between"><span class="link" data-set="${esc(s)}">${esc(s.toUpperCase())}</span><span class="hint">${ps.qty} ex.</span></div>`).join('') || '<p class="hint">—</p>';
    const topCards = (st.topCards || []).slice(0,10);
    app.querySelector('#sctop').innerHTML = topCards.map(e => `<div class="row" style="justify-content:space-between"><span class="link" data-nm="${esc(e.name)}">${esc(e.name)}</span><span class="hint">×${e.qty}</span></div>`).join('') || '<p class="hint">—</p>';
  }
  app.querySelectorAll('[data-set]').forEach(el => el.onclick = () => { R.gotoSets(el.dataset.set); });
  app.querySelectorAll('[data-nm]').forEach(el => el.onclick = () => R.showCardInfo(el.dataset.nm));
  // ---- valorisation via serveur
  fetch('/api/collvalue').then(r => r.json()).then(j => {
    const box = app.querySelector('#scval');
    if(!j.ok){ box.innerHTML = `<p class="hint">⚠ ${esc(j.error||'indisponible')}</p>`; return; }
    const rows = [['Maintenant', j.now]];
    [['w1','il y a 1 semaine'],['m1','il y a 1 mois'],['m3','il y a 3 mois'],['y1','il y a 1 an'],['y3','il y a 3 ans'],['y5','il y a 5 ans'],['y10','il y a 10 ans']]
      .forEach(([k,l]) => { if(j.past[k]) rows.push([l, j.past[k]]); });
    const ref = rows[0][1] || 1;
    box.innerHTML = `
      <p style="font-size:22px;font-weight:700;color:var(--warn)">${eur(j.now)}</p>
      <p class="hint">${j.matched}/${j.total} entrées reconnues dans prices.db</p>
      <table><thead><tr><th>Date</th><th>Valeur</th><th>Évolution</th></tr></thead><tbody>
      ${rows.map(([l,v],i) => `<tr><td>${l}</td><td class="p">${eur(v)}</td>
        <td>${i ? `<span style="color:${v>=ref?'var(--ok)':'var(--bad)'}">${v>=ref?'+':''}${((v/ref-1)*100).toFixed(1)}%</span>` : '<span class="hint">référence</span>'}</td></tr>`).join('')}
      </tbody></table>`;
  }).catch(() => { app.querySelector('#scval').innerHTML = '<p class="hint">Serveur injoignable.</p>'; });
  // ---- cartes les plus jouées par format (données MTGTop8 locales)
  const runOwned = () => {
    const box = app.querySelector('#scowned');
    const f = scF.fmt, from = scF.from, to = scF.to;
    const q = new URLSearchParams({fmt: f, limit: String(+scF.ntop || 24)});
    if(from) q.set('dateFrom', from);
    if(to) q.set('dateTo', to);
    box.innerHTML = '<p class="hint">Chargement…</p>';
    fetch('/api/decks/topcards?' + q.toString()).then(r => r.json()).then(async j => {
      if(!j || !j.ok){ box.innerHTML = '<p class="hint">⚠ indisponible</p>'; return; }
      const top = j.cards.map(c => [c.card, c.qty]);
      const totalDecks = j.totalDecks;
      const qm = await collQtyNames(top.map(([n]) => n));   // quantités possédées via /api/collection/qty
      box.innerHTML = !top.length ? '<p class="hint">Aucun deck sur cette période.</p>' : `
      <p class="hint">${totalDecks} decks ${fmtName(f)}${from||to?` entre ${from||'…'} et ${to||'…'}`:''} — top ${top.length} cartes par nombre d'exemplaires joués.</p>
      <table><thead><tr><th>Carte</th><th>Jouée</th><th>Possédées</th><th>Taux</th></tr></thead><tbody>
      ${top.map(([n,q]) => {
        const own = qm.get(norm(n)) || 0;
        const pct = Math.min(100, Math.round(own/q*100));
        return `<tr><td><span class="link" data-nm="${esc(n)}">${esc(n)}</span></td><td class="hint">${q}</td><td class="${own>=q?'n':'m'}">${own}</td>
          <td><div class="bar" style="min-width:90px"><div style="width:${pct}%;background:${pct>=100?'var(--ok)':pct>=50?'var(--warn)':'var(--bad)'}"></div></div><span class="hint">${pct}%</span></td></tr>`;
      }).join('')}</tbody></table>`;
      box.querySelectorAll('[data-nm]').forEach(el => el.onclick = () => R.showCardInfo(el.dataset.nm));
    }).catch(() => { box.innerHTML = '<p class="hint">Serveur injoignable.</p>'; });
  };
  app.querySelector('#sc-fmt').onchange = e => { scF.fmt = e.target.value; runOwned(); };
  app.querySelector('#sc-from').onchange = e => { scF.from = e.target.value; runOwned(); };
  app.querySelector('#sc-to').onchange = e => { scF.to = e.target.value; runOwned(); };
  app.querySelector('#sc-clear').onclick = () => { scF.from = scF.to = ''; vStatsColl(app); };
  runOwned();
}

R.views.statscoll = vStatsColl;

export { vStatsColl, scF };
