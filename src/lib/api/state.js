/* state.js — endpoints /api/state (santé + petites clés synchronisées).
   La collection (mtg_collection) n'est PLUS une clé synchronisée : servie par /api/collection/*. */
import { apiGet, apiPost, qs } from './client.js';

export const getHealth = () => apiGet('/api/health');

/** @param {string[]} [keys] */
export const getState = (keys) => apiGet('/api/state' + (keys ? qs({ keys: keys.join(',') }) : ''));

/** @param {Record<string, string>} body clés SYNC_KEYS -> JSON brut */
export const postState = (body) => apiPost('/api/state', body);
