/* collection.js — /api/collection/* : la collection est servie PAR API (paginée),
   jamais chargée en bloc côté client. Mutations unitaires (entry/patch/remove/bulk/import). */
import { apiGet, apiPost, qs } from './client.js';

/** Page filtrée/triée, métadonnées + prix joints côté serveur. */
export const collPage = (params) => apiGet('/api/collection' + qs(params));

export const collStats = () => apiGet('/api/collection/stats');

/**
 * Quantités totales par nom -> Map(norm -> qty).
 * Paquets de 500 (le serveur plafonne à 500 noms/requête ; un archétype peut dépasser 600 cartes).
 * @param {string[]} names
 * @returns {Promise<Map<string, number>>}
 */
export async function collQtyNames(names) {
	const uniq = [...new Set((names || []).filter(Boolean))];
	const out = new Map();
	for (let i = 0; i < uniq.length; i += 500) {
		const chunk = uniq.slice(i, i + 500);
		const j = await apiGet('/api/collection/qty?names=' + encodeURIComponent(chunk.join('|')));
		for (const [k, v] of Object.entries(j.qty)) out.set(k, v);
	}
	return out;
}

/**
 * Quantités par triplet {name, set, cn} -> tableau aligné (badges ×N).
 * Le n° collecteur est indispensable : une même édition peut imprimer la même carte
 * sous plusieurs n° (ex. SOS 80 et SOS 324 « Emeritus of Woe // Demonic Tutor »).
 * Paquets de 500 (plafond serveur) : en mode « ajout en masse » toutes les pages sont
 * chargées, il faut pouvoir dépasser 500 paires.
 * @param {{name: string, set?: string, cn?: string}[]} pairs
 * @returns {Promise<number[]>}
 */
export async function collQtyPairs(pairs) {
	const p = (pairs || []).filter(Boolean);
	if (!p.length) return [];
	const out = [];
	// paquets de 64 (pas 500) : l'URL en GET est limitée à ~16 Ko (HTTP 431 côté serveur Node) —
	// avec des noms longs (ex. Star Trek TRK) 500 paires dépassent la request line
	for (let i = 0; i < p.length; i += 64) {
		const chunk = p.slice(i, i + 64);
		const j = await apiGet(
			'/api/collection/qty?pairs=' + encodeURIComponent(chunk.map((x) => x.name + '|' + (x.set || '') + '|' + (x.cn || '')).join('|'))
		);
		out.push(...(j.qty || []));
	}
	return out;
}

/** Entrées brutes d'une carte (toutes éditions, ou une seule si set/cn donnés). */
export const collEntriesOf = (name, set, cn) =>
	apiGet('/api/collection/entries' + qs({ name, set, cn }));

/**
 * Entrées brutes par triplet {name, set, cn} -> tableau aligné de tableaux d'entrées
 * (entries[i] = entrées de la paire i). Paquets de 500 (plafond serveur).
 * @param {{name: string, set?: string, cn?: string}[]} pairs
 * @returns {Promise<object[][]>}
 */
export async function collEntriesPairs(pairs) {
	const p = (pairs || []).filter(Boolean);
	if (!p.length) return [];
	const out = [];
	// paquets de 64 : idem collQtyPairs (limite ~16 Ko de la request line -> HTTP 431 au-delà)
	for (let i = 0; i < p.length; i += 64) {
		const chunk = p.slice(i, i + 64);
		const j = await apiGet(
			'/api/collection/entries?pairs=' + encodeURIComponent(chunk.map((x) => x.name + '|' + (x.set || '') + '|' + (x.cn || '')).join('|'))
		);
		out.push(...(j.entries || []));
	}
	return out;
}

export const collNoSetEntries = () => apiGet('/api/collection/entries?noset=1');

/** Termes Scryfall « dans ma collection » (recherche avancée). */
export const collOwnedTerms = (limit) => apiGet('/api/collection/ownedterms' + qs({ limit: limit || 200 }));

export const collExport = () => apiGet('/api/collection/export');

/* ---- mutations unitaires ---- */
export const collAdd = (o) => apiPost('/api/collection/entry', o);
export const collPatch = (id, patch) => apiPost('/api/collection/patch', { id, patch });
export const collRemove = (ids) => apiPost('/api/collection/remove', { ids: Array.isArray(ids) ? ids : [ids] });

/**
 * @param {{ids?: number[], tag?: string} | number[]} sel
 * @param {any} [patch]
 * @param {boolean} [remove]
 */
export const collBulk = (sel, patch, remove) =>
	apiPost(
		'/api/collection/bulk',
		sel && !Array.isArray(sel) && sel.tag != null
			? { tag: sel.tag, patch, remove: !!remove }
			: { ids: Array.isArray(sel) ? sel : sel.ids || [sel], patch, remove: !!remove }
	);

export const collImport = (body) => apiPost('/api/collection/import', body);
