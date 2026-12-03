/* prices.js — portage de js/core/pricedb.js (partie « derniers prix »).
   SOURCE UNIQUE des prix affichés : GET /api/prices/last (prices.db), chargé À LA DEMANDE
   (jamais au boot : ~2,5 Mo gzip plomberait le LCP). Les appels concurrents partagent
   la promesse en cours. */
import { writable } from 'svelte/store';
import { pricesLast } from '#lib/api/prices.js';

/** @type {Record<string, [number, number]> | null} null = pas encore chargé */
let MAP = null;
let LAST_POINT = null;
let LOADING = null;

/** lastPoint courant (réactif) : "YYYY-MM-DD" ou null */
export const lastPoint = writable(/** @type {string | null} */ (null));

export function loadLastPrices() {
	if (MAP !== null) return Promise.resolve(MAP);
	if (LOADING) return LOADING;
	LOADING = (async () => {
		try {
			const j = await pricesLast();
			if (j && j.ok) {
				MAP = j.map || {};
				LAST_POINT = j.lastPoint || null;
				lastPoint.set(LAST_POINT);
			}
		} catch {
			/* hors serveur : pas de prix */
		}
		if (MAP === null) MAP = {};
		LOADING = null;
		return MAP;
	})();
	return LOADING;
}

/** après une mise à jour des prix côté serveur (Paramètres) */
export function reloadLastPrices() {
	MAP = null;
	LOADING = null;
	return loadLastPrices();
}

export function pricesReady() {
	return MAP !== null;
}

/** @param {string} sfid */
export function dbPrices(sfid) {
	return sfid && MAP ? MAP[sfid] || null : null;
}

/** @param {string} sfid @param {boolean} [foil] */
export function dbPrice(sfid, foil) {
	const p = dbPrices(sfid);
	if (!p) return null;
	const v = foil ? p[1] ?? p[0] : p[0] ?? p[1];
	return v == null ? null : v;
}

/** @param {string} sfid */
export function dbFoil(sfid) {
	const p = dbPrices(sfid);
	return p ? p[1] : null;
}
