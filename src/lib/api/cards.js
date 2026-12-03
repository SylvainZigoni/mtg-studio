/* cards.js — métadonnées locales (prices.db, hors-ligne), images, symboles de mana, proxy MKM.
   Scryfall reste réservé aux métadonnées/recherche avancée (game:paper), jamais aux prix. */
import { apiGet, apiPost } from './client.js';

/** Métadonnées de cartes par noms (batch local, max 300, séparateur |). */
export const cardsMeta = (names) => apiGet('/api/cards/meta?names=' + encodeURIComponent(names.join('|')));

/** Persiste une image de carte téléchargée (cache local, gitignoré). */
export const cardsImage = (sfid, size, b64) => apiPost('/api/cards/image', { sfid, size, b64 });

/** Persiste un symbole de mana téléchargé (visuel uniquement). */
export const manaSymbol = (code, svg) => apiPost('/api/mana/symbol', { code, svg });

/* ---- Cardmarket (proxy signé OAuth 1.0a côté serveur) ---- */
export const mkmSettings = () => apiGet('/api/mkm/settings');
export const mkmSaveSettings = (body) => apiPost('/api/mkm/settings', body);
/** Proxy générique : /api/mkm/test, /vacation, /articles, /find_product… */
export const mkmCall = (name, body) => apiPost('/api/mkm/' + name, body);
