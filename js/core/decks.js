import { norm } from './util.js';

/* ---------------- analyse collection ↔ decks ---------------- */
/* parse une liste "4x Carte||2x Autre" -> [[name, qty], ...] */
function parseLists(mainStr, sideStr){
  const parse = s => (s ? s.split('||').map(x => {const m = x.match(/^(\d+)x (.+)$/); return m ? [m[2], +m[1]] : [x,1];}) : []);
  return {main: parse(mainStr), side: parse(sideStr)};
}
/* % de cartes possédées pour un main/side donné.
   qtyMap = Map(norm -> qté possédée), fournie par l'appelant via /api/collection/qty
   (la collection n'est plus chargée en mémoire côté client). */
function analyzeLists(main, side, withSide, qtyMap){
  const qm = qtyMap || new Map();
  const need = new Map();
  const add = (name, qty) => {
    const k = norm(name);
    const cur = need.get(k) || [name, 0, Math.min(qm.get(k) || 0, qty)];
    cur[1] += qty;
    cur[2] = Math.min(qm.get(k) || 0, cur[1]);
    need.set(k, cur);
  };
  main.forEach(([n,q]) => add(n,q));
  if(withSide) side.forEach(([n,q]) => add(n,q));
  let tot=0, own=0;
  need.forEach(v => {tot += v[1]; own += v[2];});
  return {need, pct: tot ? own/tot : 1, missingQty: tot-own, qtyMap: qm};
}

export { parseLists, analyzeLists };
