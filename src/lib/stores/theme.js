/* Store thème — portage de js/core/themes.js
   Deux thèmes uniquement : darkmode (défaut) et lightmode.
   Choix stocké en localStorage (clé mtg_theme), posé sur <html data-theme="..."> ;
   les palettes vivent dans app.css. Le script anti-FOUC de app.html pose le thème
   avant le 1er paint. */
import { writable } from 'svelte/store';

const THEME_KEY = 'mtg_theme';

/** Les deux thèmes disponibles (métadonnées pour le sélecteur de la vue Paramètres). */
const THEMES = [
	{ id: 'darkmode', name: 'Dark mode', swatch: '#5b8cff' },
	{ id: 'lightmode', name: 'Light mode', swatch: '#a85600' }
];

/* Anciens ids supprimés -> thème de repli (refreshing-summer devient lightmode,
   tout le reste retombe sur darkmode) */
/** @type {Record<string, string>} */
const LEGACY_THEMES = { 'refreshing-summer': 'lightmode' };

/** @param {string} id */
export function normalizeTheme(id) {
	if (id === 'darkmode' || id === 'lightmode') return id;
	return LEGACY_THEMES[id] || 'darkmode';
}

function readStored() {
	try {
		return normalizeTheme(JSON.parse(localStorage.getItem(THEME_KEY) || '"darkmode"'));
	} catch {
		return 'darkmode';
	}
}

function createTheme() {
	const { subscribe, set } = writable('darkmode');

	/** @param {string} id */
	function apply(id) {
		const t = normalizeTheme(id);
		document.documentElement.dataset.theme = t;
		try {
			localStorage.setItem(THEME_KEY, JSON.stringify(t));
		} catch {
			/* localStorage indisponible : le thème reste en mémoire */
		}
		set(t);
		return t;
	}

	return {
		subscribe,
		/** à appeler au montage du layout (ssr=false : localStorage dispo) */
		init() {
			set(readStored());
			document.documentElement.dataset.theme = readStored();
		},
		/** applique un thème précis (sélecteur de la vue Paramètres) */
		apply,
		toggle() {
			return apply(readStored() === 'darkmode' ? 'lightmode' : 'darkmode');
		}
	};
}

export { THEMES };

export const theme = createTheme();
