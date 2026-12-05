/* cardinfo.js — ouverture de la popup fiche carte (remplace R.showCardInfo du client vanilla).
   Usage : showCardInfo('Llanowar Elves') ou showCardInfo(name, { set, cn }) pour une édition précise. */
import { writable } from 'svelte/store';

/** { name: string, ctx?: { set?: string, cn?: string|number, sfid?: string } } | null
 *  ctx.sfid (fourni par la collection) = impression exacte à afficher ; sinon ctx.set/cn
 *  (matching insensible à la casse). Sans ctx (decks) : 1ʳᵉ impression (prints[0]). */
export const cardInfo = writable(null);

/* retour de modale imbriquée (ex. popup ouverte depuis le visualiseur de deck, branche 6) */
let modalBack = null;
export function setModalBack(fn) {
	modalBack = fn;
}

/** @param {string} name @param {{ set?: string, cn?: string|number, sfid?: string }} [ctx] */
export function showCardInfo(name, ctx) {
	cardInfo.set({ name, ctx: ctx || {} });
}

export function closeCardInfo() {
	if (modalBack) {
		const fn = modalBack;
		modalBack = null;
		fn();
		return;
	}
	cardInfo.set(null);
}
