import { getCardsMeta, postCardImage } from '../controllers/cardsController.js';

export function registerCardsRoutes(app) {
  app.get('/api/cards/meta', getCardsMeta);
  app.post('/api/cards/image', postCardImage);
}
