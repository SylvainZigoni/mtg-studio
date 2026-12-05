/* deckviewer.js — ouverture du visualiseur de deck MTGTop8 en modale (portage de
   showDeckByDid/showDeckData de js/views/decks.js). La vue archétypes (branche 7)
   réutilisera le même composant en page. */
import { writable } from 'svelte/store';
import { decksDeck } from '#lib/api/decks.js';
import { collQtyNames } from '#lib/api/collection.js';
import { parseLists, analyzeLists } from '#lib/model/decks.js';

/** { d: 13 champs, main, side, a: analyse } | null */
export const deckViewer = writable(null);

let lastDeck = null; // dernier deck ouvert (retour depuis la popup carte imbriquée)

export async function showDeckByDid(did) {
	const j = await decksDeck(did);
	if (j && j.deck) await showDeckData(j.deck);
}

export async function showDeckData(d) {
	lastDeck = d;
	const { main, side } = parseLists(d[10], d[11]);
	const qtyMap = await collQtyNames([...new Set([...main, ...side].map(([n]) => n))]);
	const a = analyzeLists(main, side, true, qtyMap);
	deckViewer.set({ d, main, side, a });
}

export function closeDeckViewer() {
	deckViewer.set(null);
}

/** rappel : dernier deck, pour rouvrir la modale après la popup carte imbriquée */
export function reopenLastDeck() {
	if (lastDeck) return showDeckData(lastDeck);
	return Promise.resolve();
}
