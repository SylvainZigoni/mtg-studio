import { getCardsMeta } from '../controllers/cardsController.js';

export function registerCardsRoutes(app) {
  app.get('/api/cards/meta', getCardsMeta);
}
