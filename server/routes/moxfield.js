import { apiMoxfieldDeck } from '../controllers/moxfieldController.js';

export function registerMoxfieldRoutes(app) {
  app.get('/api/moxfield/deck', apiMoxfieldDeck);
}
