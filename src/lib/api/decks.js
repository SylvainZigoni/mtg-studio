/* decks.js — /api/decks/* + scraping MTGTop8 (mtgtop8.sqlite, servi à la demande). */
import { apiGet, apiPost, qs } from './client.js';

export const decksMeta = () => apiGet('/api/decks/meta');

/** Autocomplétion : kind = 'card' | 'player', q >= 3 caractères. */
export const decksNames = (kind, q) => apiGet('/api/decks/names' + qs({ kind, q }));

/** Recherche view=events|decks (params : fmt, q, card, dateFrom, dateTo, players, eid, evq, arch, sort, dir, page, limit, afterDate, afterId). */
export const decksSearch = (params) => apiGet('/api/decks/search' + qs(params));

export const decksDeck = (did) => apiGet('/api/decks/deck' + qs({ did }));

export const decksStats = (params) => apiGet('/api/decks/stats' + qs(params));

/** Decks « jouables » vs collection (calcul serveur en worker ; 202 building si pas de cache). */
export const decksPlayable = (params) => apiGet('/api/decks/playable' + qs(params));

/** Cartes agrégées d'un archétype. Passer limit=2000 pour ne rien tronquer. */
export const decksArch = (params) => apiGet('/api/decks/arch' + qs(params));

export const decksTopCards = (params) => apiGet('/api/decks/topcards' + qs(params));

/* ---- scraping (boutons Paramètres) ---- */
export const scrapeStart = (seconds) => apiPost('/api/scrape', { seconds });
export const scrapeOne = (body) => apiPost('/api/scrape/one', body);
export const scrapeStatus = () => apiGet('/api/scrape/status');
export const scrapeGrid = () => apiGet('/api/scrape/grid');
