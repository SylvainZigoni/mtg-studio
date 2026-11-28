"use strict";
/* ============================================================
   Images de cartes en cache LOCAL : assets/cards/<size>/<c1>/<c2>/<sfid>.jpg
   (gitignoré — jamais commité). Servies en statique ; si absentes, le gestionnaire
   d'erreur global télécharge le JPEG depuis cards.scryfall.io, le persiste via
   POST /api/cards/image, puis recharge depuis le cache local -> hors-ligne
   après la 1re consultation. Même pattern que les symboles de mana.
   ============================================================ */
import { esc } from './util.js';

const IMG_SIZES = new Set(['small', 'normal', 'large', 'art_crop', 'border_crop']);
const SFID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* URL CDN Scryfall (1 caractère par dossier) */
function cardImgCDN(sfid, size){
  return `https://cards.scryfall.io/${size}/front/${sfid[0]}/${sfid[1]}/${sfid}.jpg`;
}
/* chemin servi par le serveur local (statique) */
function cardImgLocal(sfid, size){
  return `/assets/cards/${size}/${sfid[0]}/${sfid[1]}/${sfid}.jpg`;
}
/* <img> en local d'abord ; data-cdn/data-sfid/data-size permettent le repli
   téléchargement + persistance si le fichier local 404 */
function cardImgTag(sfid, size, cls, alt, extra){
  if(!sfid || !SFID_RE.test(sfid) || !IMG_SIZES.has(size)) return '';
  return `<img ${cls ? `class="${esc(cls)}" ` : ''}src="${cardImgLocal(sfid, size)}" data-cdn="${cardImgCDN(sfid, size)}" data-cardimg="1" data-sfid="${sfid}" data-size="${size}" alt="${esc(alt || '')}"${extra || ''}>`;
}
/* télécharge le JPEG depuis le CDN et le persiste dans assets/cards/ via le serveur */
async function persistCardImg(img){
  const sfid = img.dataset.sfid, size = img.dataset.size, cdn = img.dataset.cdn;
  if(!sfid || !size || !cdn || img.dataset.busy) return;
  img.dataset.busy = '1';
  try{
    const r = await fetch(cdn);
    if(!r.ok) return;
    const buf = new Uint8Array(await r.arrayBuffer());
    if(buf.length < 100 || buf[0] !== 0xFF || buf[1] !== 0xD8) return;   // pas un JPEG
    let bin = '';
    for(let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    await fetch('/api/cards/image', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sfid, size, b64: btoa(bin) }) });
    img.src = cardImgLocal(sfid, size);   // recharge depuis le cache local
  }catch(e){}
}
if(typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__cardImgInit){
  window.__cardImgInit = true;
  document.addEventListener('error', e => {
    const im = e.target;
    if(im && im.tagName === 'IMG' && im.dataset && im.dataset.cardimg) persistCardImg(im);
  }, true);
}

export { IMG_SIZES, cardImgCDN, cardImgLocal, cardImgTag };
