# DATA-DIR.md — plan de rangement des bases de données dans `data/`

Décision actée le 2026-12-01 par Sylvain. Branche : `dev-data-dir` (créée depuis `developpement`, SHA 68fdb80).
**Chantier indépendant de la migration SvelteKit** (`dev-migrationSvelteKit`) : changement 100 % serveur + scripts Python, à merger dans `developpement` pour bénéficier aux deux clients (vanilla et Svelte). Faire ce chantier AVANT `dev-svelte-init` si possible.

## Objectif

Déplacer les 3 bases SQLite de la racine du projet vers un dossier `data/` :
`mtg_data.db`, `prices.db`, `mtgtop8.sqlite` (+ sidecars `-wal`/`-shm`/`-journal` associés).

## Étapes (dans l'ordre)

1. **Centraliser les chemins AVANT de déplacer** : créer `server/utils/paths.js` exportant `DB_DIR`, `DATA_DB`, `PRICES_DB`, `MTGTOP8_DB` ; remplacer tous les chemins en dur de `server/` par ces constantes (grep : `mtg_data.db`, `prices.db`, `mtgtop8.sqlite` dans `server/`). Côté Python : une constante `DB_DIR` partagée (ou en tête de `price_seed.py`, `scraper.py`, `crawl.py`, `scrape_run.py`, `scrape_year.py`, `check_scrape.py`).
2. **Déplacer les fichiers à l'ARRÊT** : serveur Node éteint, aucun script Python en cours. Déplacer chaque `.db` AVEC ses sidecars `-wal`/`-shm` (un WAL détaché de sa base = données perdues). Cible : `data/`.
3. **`.gitignore`** : conserver les règles `*.db` + sidecars, ajouter `data/` en garde-fou global (jamais de base commitée).
4. **Vérifier le blocage statique** : `data/` n'est pas un dossier servi par `middleware/staticFiles.js` et le blocage par extension (`.db`, `.sqlite`, sidecars) reste en place. Test : `curl -o /dev/null -w '%{http_code}' http://localhost:PORT/mtgtop8.sqlite` → **404 attendu** (idem `data/prices.db`).
5. **Caches mtime** : `dataMtimeMs()` (`utils/db.js`) et `pricesMtimeMs()` doivent pointer sur les NOUVEAUX chemins via `paths.js` (mtg_data.db + `-wal`/`-shm`). Le piège WAL de `gotchas.md` reste valable tel quel.
6. **Docs dans le MÊME commit** (skill `docs-update`) : arborescence de `AGENTS.md`, `API.md` §0 (chemins des 3 bases), `gotchas.md` (passages citant les fichiers en racine), `README-APP.md` si chemins mentionnés. `MIGRATION-SVELTEKIT.md` (branche `dev-migrationSvelteKit`) cite aussi les bases en racine au §5 : à ajuster au moment du merge des deux branches.
7. **Smoke de bout en bout sur un PORT NEUF** (boot `node server/server.js 3999`), pas seulement le health check :
    - `curl /api/health` puis `/api/collection?page=1` (lecture mtg_data.db), `/api/decks/search?q=…` (mtgtop8.sqlite), `/api/prices/last` (prices.db) ;
    - **ajout d'une carte à la collection** (écriture + invalidation de cache WAL + relecture) ;
    - **`python price_seed.py today`** (script Python + écriture prices.db + caches) ;
    - vérifier que la collection existe toujours après redémarrage (rien de perdu au déplacement).

## Points d'attention

- `data/` ne doit PAS être placé dans un dossier balayé par le middleware statique.
- Ne pas déplacer les bases pendant que le serveur ou un script tourne (WAL détaché, verrous SQLite).
- Les chemins apparaissent aussi dans les scripts `price_cache/` (gitignés) : les vérifier au passage.
- Après le merge dans `developpement`, mettre à jour ce fichier (statut « terminé ») et le garder comme historique de décision.

## Statut

terminé
