/* prices.js — prix = prices.db UNIQUEMENT (jamais Scryfall pour un prix).
   /api/prices/last (~2,5 Mo gzip) est chargé À LA DEMANDE, jamais au boot. */
import { apiGet, apiPost, qs } from './client.js';

/** Historique d'une carte : {sfid} ou {uuid} ou {set, cn}. */
export const price = (params) => apiGet('/api/price' + qs(params));

/** Map globale des derniers prix {scryfall_id: [last_norm, last_foil]} — source unique des prix affichés. */
export const pricesLast = () => apiGet('/api/prices/last');

/** Jours historisés (timeline). */
export const priceDays = () => apiGet('/api/prices/days');

export const priceStatus = () => apiGet('/api/price/status');

/** @param {'today'|'weekly'|'prices'|'cards'} [mode] */
export const priceSeed = (mode) => apiPost('/api/price/seed', { mode: mode || 'today' });

export const priceToday = () => apiPost('/api/price/today', {});
