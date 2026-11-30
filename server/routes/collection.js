import { apiCollList, apiCollStats, apiCollQty, apiCollEntries, apiCollOwnedTerms, apiCollExport, apiCollEntry, apiCollPatch, apiCollRemove, apiCollBulk, apiCollImport } from '../controllers/collectionController.js';

export function registerCollectionRoutes(app) {
  app.get('/api/collection', apiCollList);
  app.get('/api/collection/stats', apiCollStats);
  app.get('/api/collection/qty', apiCollQty);
  app.get('/api/collection/entries', apiCollEntries);
  app.get('/api/collection/ownedterms', apiCollOwnedTerms);
  app.get('/api/collection/export', apiCollExport);
  app.post('/api/collection/entry', apiCollEntry);
  app.post('/api/collection/patch', apiCollPatch);
  app.post('/api/collection/remove', apiCollRemove);
  app.post('/api/collection/bulk', apiCollBulk);
  app.post('/api/collection/import', apiCollImport);
}
