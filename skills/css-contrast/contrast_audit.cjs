/* Audit contraste WCAG des thèmes — skills/css-contrast/contrast_audit.cjs
   Usage : node skills/css-contrast/contrast_audit.cjs   (depuis n'importe où dans le dépôt)
   Parse css/themes.css, calcule les ratios des paires sémantiques de chaque thème
   et scanne les couleurs en dur hors thèmes (css/, index.html, js/). */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');

/* ---------- parsing couleurs ---------- */
function lin(c){ c/=255; return c<=0.04045 ? c/12.92 : Math.pow((c+0.055)/1.055, 2.4); }
function lum(r,g,b){ return 0.2126*lin(r)+0.7152*lin(g)+0.0722*lin(b); }
function parseColor(s){
  s = s.trim();
  let m = s.match(/^#([0-9a-fA-F]{3,8})$/);
  if(m){
    let h = m[1];
    if(h.length===3 || h.length===4) h = h.split('').map(c=>c+c).join('');
    const r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
    const a = h.length===8 ? parseInt(h.slice(6,8),16)/255 : 1;
    return {r,g,b,a};
  }
  m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/);
  if(m){
    const a = m[4]==null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4])/100 : parseFloat(m[4]));
    return { r:+m[1], g:+m[2], b:+m[3], a };
  }
  const named = { white:[255,255,255], black:[0,0,0], red:[255,0,0], transparent:[0,0,0,0] };
  if(named[s]){ const n=named[s]; return {r:n[0],g:n[1],b:n[2],a:n.length>3?n[3]:1}; }
  return null;
}
function blend(fg, bg){ // fg rgba sur bg opaque
  const a = fg.a==null?1:fg.a;
  return { r: fg.r*a + bg.r*(1-a), g: fg.g*a + bg.g*(1-a), b: fg.b*a + bg.b*(1-a), a:1 };
}
function contrast(c1, c2){
  const L1 = lum(c1.r,c1.g,c1.b), L2 = lum(c2.r,c2.g,c2.b);
  return (Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05);
}
function hex(c){ return '#'+[c.r,c.g,c.b].map(v=>Math.round(v).toString(16).padStart(2,'0')).join(''); }

/* ---------- 1. palettes des thèmes ---------- */
const themesCss = fs.readFileSync(path.join(ROOT,'css/themes.css'),'utf8');
const themes = {};
for(const m of themesCss.matchAll(/html\[data-theme="([^"]+)"\]\s*\{([^}]*)\}/g)){
  const vars = {};
  for(const v of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[v[1]] = v[2].trim();
  themes[m[1]] = vars;
}

/* repli CSS var(--x, var(--y)) quand --x n'est pas défini dans le thème */
const FALLBACKS = { '--topbar-accent':'--accent', '--topbar-ok':'--ok', '--topbar-warn':'--warn' };

/* paires sémantiques à auditer : [fg, bg, usage] */
const PAIRS = [
  ['--text','--bg','texte sur fond app'],
  ['--text','--panel','texte sur panel'],
  ['--text','--panel2','texte sur panel2 (boutons, chips inactifs)'],
  ['--muted','--bg','texte secondaire sur fond'],
  ['--muted','--panel','secondaire sur panel'],
  ['--muted','--panel2','secondaire sur panel2'],
  ['--accent','--panel','accent sur panel (liens, titres)'],
  ['--accent','--bg','accent sur fond'],
  ['--accent2','--panel','accent2 sur panel'],
  ['--on-accent','--accent','texte sur bouton accent'],
  ['--topbar-text','--topbar-a','topbar texte sur dégradé (extrémité a)'],
  ['--topbar-text','--topbar-b','topbar texte sur dégradé (extrémité b)'],
  ['--topbar-muted','--topbar-a','topbar atténué sur dégradé (a)'],
  ['--topbar-muted','--topbar-b','topbar atténué sur dégradé (b)'],
  ['--chip-text','--chip-bg','chip texte sur fond chip (sur panel)'],
  ['--ok','--panel','ok sur panel'],
  ['--warn','--panel','warn sur panel'],
  ['--bad','--panel','bad sur panel'],
  ['--ok','--bg','ok sur fond'],
  ['--warn','--bg','warn sur fond'],
  ['--bad','--bg','bad sur fond'],
  ['--border','--panel','bordure sur panel (décorative, seuil indicatif 3:1)'],
  ['--topbar-accent','--topbar-a','logo "Studio" sur topbar (a)'],
  ['--topbar-accent','--topbar-b','logo "Studio" sur topbar (b)'],
  ['--topbar-ok','--topbar-a','syncdot ok sur topbar (a)'],
  ['--topbar-warn','--topbar-a','syncdot off sur topbar (a)'],
  ['--cW','--panel','lettre mana W sur panel'],
  ['--cU','--panel','lettre mana U sur panel'],
  ['--cB','--panel','lettre mana B sur panel'],
  ['--cR','--panel','lettre mana R sur panel'],
  ['--cG','--panel','lettre mana G sur panel'],
  ['--cC','--panel','lettre mana C (incolore) sur panel'],
];

console.log('=== CONTRASTE PAR PAIRE SÉMANTIQUE (WCAG) ===');
console.log('seuils : texte normal AA >= 4.5 | texte large AA >= 3 | graphique >= 3\n');
let fails = 0;
for(const [tid, vars] of Object.entries(themes)){
  console.log('--- thème : ' + tid + ' ---');
  const get = (name, over) => {
    let raw = vars[name];
    if(raw == null && FALLBACKS[name]) raw = vars[FALLBACKS[name]];   // var(--x, var(--y))
    if(!raw) return null;
    let c = parseColor(raw); if(!c) return null;
    if(c.a < 1 && over){ c = blend(c, over); }
    return c;
  };
  for(const [fg, bg, label] of PAIRS){
    const over = bg === '--chip-bg' ? get('--panel') : null;   // chip rgba fondu sur le panel
    const bgC = get(bg, over);
    const fgC = get(fg, null);
    if(!bgC || !fgC){ console.log(`  ? ${label}: var ${fg} / ${bg} non définie dans ce thème`); continue; }
    const r = contrast(fgC, bgC);
    if(label.includes('bordure')){   // séparateur décoratif : indicatif, pas un échec
      console.log(`  INFO ${label.padEnd(51)} ${hex(fgC)} sur ${hex(bgC)}  ratio=${r.toFixed(2)}  (décoratif)`);
      continue;
    }
    const need = 4.5;
    const ok = r >= need;
    if(!ok) fails++;
    console.log(`  ${ok?'OK ':'FAIL'} ${label.padEnd(52)} ${hex(fgC)} sur ${hex(bgC)}  ratio=${r.toFixed(2)}  (requis ${need})`);
  }
  console.log('');
}

/* ---------- 2. scan des couleurs en dur hors thèmes ---------- */
console.log('=== COULEURS EN DUR (hors :root et themes.css) ===');
const files = ['css/app.css','css/reset.css','index.html'];
for(const dir of ['js','js/core','js/views']){
  for(const f of fs.readdirSync(path.join(ROOT,dir))){
    if(f.endsWith('.js')) files.push(dir+'/'+f);
  }
}
const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
const wordRe = /\b(white|black|red|blue|yellow|orange|gray|grey|pink|purple)\b/gi;
for(const f of files){
  const src = fs.readFileSync(path.join(ROOT,f),'utf8');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    if(f === 'css/app.css' && i < 35) return;           // bloc :root
    if(/white-space/.test(line)) return;                // faux positif
    const hits = [];
    for(const m of line.matchAll(hexRe)) hits.push(m[0]);
    for(const m of line.matchAll(wordRe)) hits.push(m[0]);
    if(hits.length && !/data:image|url\(/.test(line)){
      console.log(`  ${f}:${i+1}: ${hits.join(', ')}  | ${line.trim().slice(0,110)}`);
    }
  });
}

console.log('\n=== RÉSUMÉ ===');
console.log(fails === 0 ? 'Aucune paire sémantique en échec.' : fails + ' paire(s) en échec (ratio < seuil).');
