/* market.js — recherche Marché 100 % locale (prices.db + collection), jamais Scryfall. */
import { apiGet, qs } from './client.js';

/** Top/flop : w=1w|1m|1y|3y|5y|10y|rel, scope=all|collection. */
export const marketTop = (params) => apiGet('/api/market' + qs(params));

/** Recherche de cartes sur une fenêtre [from,to] (ordinals) + filtres/tri/pagination. */
export const marketCards = (params) => apiGet('/api/market/cards' + qs(params));

export const marketCardsStatus = () => apiGet('/api/market/cards/status');

/** Coût par édition sur [from,to]. */
export const marketSets = (params) => apiGet('/api/market/sets' + qs(params));

/** Valeur de la collection maintenant + fenêtres passées. */
export const collValue = () => apiGet('/api/collvalue');

/** Valeur totale par extension. */
export const setValues = () => apiGet('/api/setvalues');

/** Bornes des prix (jauge de filtre). */
export const priceRange = () => apiGet('/api/pricerange');
