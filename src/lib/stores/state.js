/* state.js — store Svelte des petites clés d'état (portage de js/core/store.js + js/core/model.js).
   Seules les PETITES clés SYNC_KEYS sont synchronisées en bloc (localStorage miroir `mem` + BDD
   via /api/state) : mtg_collection n'en fait PLUS partie — servie paginée par /api/collection/*.
   localStorage n'est qu'un cache de repli hors serveur ; la BDD fait foi au boot (pullState). */
import { writable } from 'svelte/store';
import { getState } from '#lib/api/state.js';

export const SYNC_KEYS = ['mtg_binders', 'mtg_matches', 'mtg_custom_tags', 'mtg_decks', 'mtg_deck_folders'];

/** @type {Record<string, string>} miroir mémoire (protection quota localStorage) */
const mem = {};
for (const k of SYNC_KEYS) {
	try {
		const raw = localStorage.getItem(k);
		if (raw != null) mem[k] = raw;
	} catch {
		/* localStorage indisponible */
	}
}

/** @param {string} k @param {string} raw */
export function persistRaw(k, raw) {
	if (SYNC_KEYS.includes(k)) mem[k] = raw;
	try {
		localStorage.setItem(k, raw);
		return;
	} catch {
		/* quota dépassé : vider le cache scryfall puis retenter */
		try {
			localStorage.removeItem('mtg_sf_cache');
			localStorage.setItem(k, raw);
		} catch {
			/* mémoire seule : la BDD fait foi */
		}
	}
}

/** @param {string} k */
export function raw(k) {
	if (k in mem) return mem[k];
	try {
		return localStorage.getItem(k);
	} catch {
		return null;
	}
}

/** @param {string} k @param {any} d */
export function getLocal(k, d) {
	const r = raw(k);
	if (r == null) return d;
	try {
		return JSON.parse(r) ?? d;
	} catch {
		return d;
	}
}

/** @param {string} k @param {any} v */
export function setLocal(k, v) {
	persistRaw(k, JSON.stringify(v));
	if (SYNC_KEYS.includes(k)) pushState();
}

/* ---- stores réactifs ---- */
export const syncStatus = writable(/** @type {boolean | null} */ (null)); // null = inconnu, true = BDD ok, false = hors serveur
export const tags = writable(/** @type {string[]} */ ([]));
export const matches = writable(/** @type {any[]} */ ([]));
export const myDecks = writable(/** @type {any[]} */ ([]));
export const deckFolders = writable(/** @type {{id: string, name: string, parentId?: string}[]} */ ([]));

/* migration classeurs v1 -> tags (objets {name} -> noms) */
function migrateTags() {
	let b = getLocal('mtg_binders', null);
	b = b && b.length ? b : ['Général'];
	if (b.length && typeof b[0] === 'object') b = b.map((x) => x.name);
	b = [...new Set(b)];
	setLocal('mtg_binders', b);
	tags.set(b);
}

/* ---- synchro BDD (push debounced 700 ms, comme le client vanilla) ---- */
let syncTimer = null;

export function pushState() {
	clearTimeout(syncTimer);
	syncTimer = setTimeout(async () => {
		try {
			/** @type {Record<string, string>} */
			const body = {};
			SYNC_KEYS.forEach((k) => {
				const r = raw(k);
				if (r != null) body[k] = r;
			});
			const r = await fetch('/api/state', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});
			syncStatus.set(r.ok);
		} catch {
			syncStatus.set(false);
		}
	}, 700);
}

/** Boot : la BDD fait foi — GET /api/state?keys=<petites clés> (jamais la collection). */
export async function pullState() {
	try {
		const j = await getState(SYNC_KEYS);
		const st = j.state || {};
		try {
			localStorage.removeItem('mtg_collection'); // migration : plus de cache local de la collection
		} catch {
			/* ignore */
		}
		if (Object.keys(st).length) {
			SYNC_KEYS.forEach((k) => {
				if (k in st) persistRaw(k, typeof st[k] === 'string' ? st[k] : JSON.stringify(st[k]));
			});
			migrateTags();
			matches.set(getLocal('mtg_matches', []));
			myDecks.set(getLocal('mtg_decks', []));
			deckFolders.set(getLocal('mtg_deck_folders', []));
		} else {
			// BDD vide : on y pousse les données locales existantes (première utilisation)
			const hasLocal = SYNC_KEYS.some((k) => {
				const v = raw(k);
				return v != null && v !== '{}' && v !== '[]';
			});
			if (hasLocal) pushState();
			migrateTags();
		}
		syncStatus.set(true);
	} catch {
		syncStatus.set(false);
		migrateTags();
	}
}

/* ---- sauvegardes unitaires (mettent à jour le store + localStorage + push BDD) ---- */
export const saveTags = (v) => {
	tags.set(v);
	setLocal('mtg_binders', v);
};
export const saveMatches = (v) => {
	matches.set(v);
	setLocal('mtg_matches', v);
};
export const saveDecks = (v) => {
	myDecks.set(v);
	setLocal('mtg_decks', v);
};
export const saveDeckFolders = (v) => {
	deckFolders.set(v);
	setLocal('mtg_deck_folders', v);
};
