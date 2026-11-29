import { postManaSymbol } from '../controllers/manaController.js';

export function registerManaRoutes(app) {
  app.post('/api/mana/symbol', postManaSymbol);
}
