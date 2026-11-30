/* ============================================================
   Thèmes de l'interface — js/core/themes.js
   Deux thèmes uniquement : darkmode (défaut) et lightmode.
   Le choix est stocké en localStorage (clé mtg_theme) et posé
   sur <html data-theme="..."> ; les palettes vivent dans css/themes.css.
   Le switch dark/light du header (#theme-toggle) est câblé dans js/main.js.
   ============================================================ */

const THEME_KEY = 'mtg_theme';

const THEMES = [
  { id: 'darkmode',  name: 'Dark mode',  dark: true,  swatch: '#5b8cff' },
  { id: 'lightmode', name: 'Light mode', dark: false, swatch: '#a85600' },
];

/* Anciens ids supprimés -> thème de repli (refreshing-summer devient lightmode,
   tout le reste retombe sur darkmode) */
const LEGACY_THEMES = { 'refreshing-summer': 'lightmode' };

function normalizeTheme(id){
  if(THEMES.some(t => t.id === id)) return id;
  return LEGACY_THEMES[id] || 'darkmode';
}

function currentTheme(){
  try { return normalizeTheme(JSON.parse(localStorage.getItem(THEME_KEY))); }
  catch(e){ return 'darkmode'; }
}

function applyTheme(id){
  id = normalizeTheme(id);
  document.documentElement.dataset.theme = id;
  try { localStorage.setItem(THEME_KEY, JSON.stringify(id)); } catch(e){}
  return id;
}

function toggleTheme(){
  return applyTheme(currentTheme() === 'darkmode' ? 'lightmode' : 'darkmode');
}

export { THEMES, THEME_KEY, normalizeTheme, currentTheme, applyTheme, toggleTheme };
