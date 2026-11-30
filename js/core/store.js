import { $ } from './util.js';
/* ---------------- stockage local ----------------
   Seules les PETITES clés d'état sont synchronisées en bloc (localStorage + BDD via
   /api/state) : mtg_collection n'en fait PLUS partie — elle est servie paginée par
   /api/collection/* (charger ~12 Mo au boot rendait l'app inutilisable).
   Les clés SYNC_KEYS sont aussi gardées en mémoire (miroir `mem`) : si le quota
   localStorage est dépassé, un setItem en échec ne doit pas laisser une valeur
   périmée qui écraserait la BDD (source de vérité) au prochain pushState.
   localStorage n'est donc qu'un cache de repli si la page est ouverte hors serveur. */
const SYNC_KEYS = ['mtg_binders','mtg_matches','mtg_custom_tags','mtg_decks'];
const mem = {};
for(const k of SYNC_KEYS){ try{ const raw = localStorage.getItem(k); if(raw != null) mem[k] = raw; }catch(e){} }
function persistRaw(k, raw){
  if(SYNC_KEYS.includes(k)) mem[k] = raw;
  try{ localStorage.setItem(k, raw); return; }catch(e){}
  // quota dépassé : vider le cache scryfall puis retenter
  try{ localStorage.removeItem('mtg_sf_cache'); localStorage.setItem(k, raw); }catch(e2){ /* mémoire seule : la BDD fait foi */ }
}
const store = {
  raw(k){ if(k in mem) return mem[k]; try{ return localStorage.getItem(k); }catch(e){ return null; } },
  get(k, d){ const raw = store.raw(k); if(raw == null) return d; try{ return JSON.parse(raw) ?? d; }catch(e){ return d; } },
  set(k, v){ persistRaw(k, JSON.stringify(v));
    if(window.__booted && SYNC_KEYS.includes(k)) pushState();
  },
};
/* ---------------- synchronisation BDD (serveur Node server/ + SQLite) ----------------
   Toutes les saisies sont poussées vers la base SQLite du serveur
   (mtg_data.db) avec un léger délai de regroupement. */
let syncTimer = null;
export const syncState = { ok: null };
function pushState(){
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try{
      const body = {};
      SYNC_KEYS.forEach(k => { const raw = store.raw(k); if(raw != null) body[k] = raw; });
      const r = await fetch('/api/state', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)});
      syncState.ok = r.ok; setSyncBadge(!!r.ok);
    }catch(e){ syncState.ok = false; setSyncBadge(false); }
  }, 700);
}
function setSyncBadge(up){
  const el = document.getElementById('syncdot');
  if(!el) return;
  el.textContent = up ? '✔ sauvegardé dans la BDD' : '⚠ hors serveur — saisies seulement dans le navigateur';
  el.className = 'syncdot ' + (up ? 'ok' : 'off');
}
export { pushState, setSyncBadge, store, persistRaw as storeRaw, SYNC_KEYS, syncTimer };
