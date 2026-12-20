/* Enregistrement de toutes les routes de l'API */
import { registerHealthRoutes } from './health.js';
import { registerStateRoutes } from './state.js';
import { registerPriceRoutes } from './prices.js';
import { registerMkmRoutes } from './mkm.js';
import { registerScrapeRoutes } from './scrape.js';
import { registerDecksRoutes } from './decks.js';
import { registerManaRoutes } from './mana.js';
import { registerCardsRoutes } from './cards.js';
import { registerCollectionRoutes } from './collection.js';
import { registerMoxfieldRoutes } from './moxfield.js';
import { registerAgentRoutes } from './agent.js';

export function registerRoutes(app) {
  registerHealthRoutes(app);
  registerStateRoutes(app);
  registerPriceRoutes(app);
  registerMkmRoutes(app);
  registerScrapeRoutes(app);
  registerDecksRoutes(app);
  registerManaRoutes(app);
  registerCardsRoutes(app);
  registerCollectionRoutes(app);
  registerMoxfieldRoutes(app);
  registerAgentRoutes(app);
}
