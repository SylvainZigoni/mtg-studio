/* client.js — couche HTTP unique du client SvelteKit.
   Toutes les requêtes API passent par ici : gestion d'erreurs unifiée.
   Le serveur Node (server/, stdlib) reste la seule source de vérité :
   aucun endpoint /api/* n'est réimplémenté côté client. */

export class ApiError extends Error {
	/**
	 * @param {string} message message d'erreur (préférence au champ `error` du serveur)
	 * @param {number} status code HTTP
	 * @param {string} path chemin appelé
	 */
	constructor(message, status, path) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		this.path = path;
	}
}

/**
 * GET JSON. Lève ApiError si la réponse n'est pas ok ou si `body.ok === false`.
 * @param {string} path
 * @returns {Promise<any>}
 */
export async function apiGet(path) {
	const r = await fetch(path);
	let j;
	try {
		j = await r.json();
	} catch {
		throw new ApiError('Réponse non JSON (HTTP ' + r.status + ')', r.status, path);
	}
	if (!r.ok || !j || j.ok === false) {
		throw new ApiError((j && j.error) || ('HTTP ' + r.status), r.status, path);
	}
	return j;
}

/**
 * POST JSON. Même gestion d'erreurs que apiGet.
 * @param {string} path
 * @param {any} body
 * @returns {Promise<any>}
 */
export async function apiPost(path, body) {
	const r = await fetch(path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body ?? {})
	});
	let j;
	try {
		j = await r.json();
	} catch {
		throw new ApiError('Réponse non JSON (HTTP ' + r.status + ')', r.status, path);
	}
	if (!r.ok || !j || j.ok === false) {
		throw new ApiError((j && j.error) || ('HTTP ' + r.status), r.status, path);
	}
	return j;
}

/** Construit une query string à partir d'un objet (entrées null/undefined ignorées). */
export function qs(params) {
	const usp = new URLSearchParams();
	for (const [k, v] of Object.entries(params || {})) {
		if (v == null || v === '') continue;
		usp.set(k, String(v));
	}
	const s = usp.toString();
	return s ? '?' + s : '';
}
