# Pièges et règles du projet

Lu obligatoirement avant toute tâche (référencé par `AGENTS.md`). Chaque nouveau piège découvert y est documenté dans le même commit (skill `docs-update`).

## À ne jamais faire

Voir **AGENTS.md → « Règles absolues »** (LF partout, prix = `prices.db` uniquement, `*.db` jamais servis, grep avant d'écrire, lire avant d'éditer, cohérence `index.html`/`js/`, test sur port neuf, pas de `2>nul`…).

Spécifique à cette session (Vibe) : ne jamais copier-coller une ancre depuis `read_file` (les guillemets y sont échappés).

## Pièges techniques

### Bases de données (SQLite)

- `"set"` est un mot-clé → toujours quoter `"set"` ; `last_date` a une affinité TEXT.
- Blob de prix (`prices.db.series`) : `uint32 count` puis paires `(int32 jour_ordinal, float32 prix)` little-endian — décoder avec `blobPoints`/`blobAt` (`server/utils/pricesDb.js`).

### Fichiers servis en HTTP

- Le middleware statique bloque les bases par **extension** : `.db`, `.sqlite`, `.sqlite3` + sidecars `-wal`/`-shm`/`-journal` (regex dans `server/middleware/staticFiles.js`). Avant 2026-11-27, seul `.db` était bloqué → `mtgtop8.sqlite` (197 Mo) et `mtg_data.db-wal` étaient servis en clair (200). Tester avec `curl -o /dev/null -w '%{http_code}' http://localhost:PORT/mtgtop8.sqlite` → attendu 404.

### Python sqlite3 (scraper)

- `sqlite3.connect()` ouvre une **transaction implicite** : un `close()` sans `commit()` fait un **ROLLBACK** — un backfill one-shot (ex. `PRAGMA user_version`) exécuté hors scraping est perdu silencieusement (les `executescript` committent, pas les `execute` suivants). Toujours `c.commit()` après un backfill (cf. `db()` dans `scraper.py`).

### Caches & mtime

- Tout cache serveur est invalidé par le **mtime de tous les fichiers lus** : marché = `prices.db` **et** `mtg_data.db` (la collection change les quantités) ; decks = `mtgtop8.sqlite`.
- **Piège WAL** : `mtg_data.db` est en mode WAL — les écritures partent dans `mtg_data.db-wal` et le mtime du `.db` principal ne bouge pas. Pour invalider un cache sur la collection, prendre le max des mtime de `.db` + `-wal` + `-shm` (`dataMtimeMs()` dans `server/utils/db.js`, utilisé par `/api/market/cards` et `/api/market/sets`) ; sinon le cache 12 h ressert les anciens résultats même après un ajout de carte.

### Client (DOM, canvas, images)

- Un `<canvas>` ne résout pas `var(--…)` dans `strokeStyle`/`fillStyle` (affectation ignorée, couleur parasite héritée) : résoudre la couleur via `getComputedStyle(document.documentElement).getPropertyValue('--accent')` (et ne JAMAIS écrire `fillStyle = 'var(--…)'`, pattern interdit par la CI). Ne pas hardcoder non plus les couleurs du thème sombre (`#e8eaf0`, `#232838`…) : en thème clair elles deviennent illisibles — toujours passer par `--text`/`--muted`/`--panel2` résolus.
- Un `<canvas>` est étiré si ses attributs `width`/`height` n'ont pas le même ratio que sa boîte CSS : un donut dessiné en 320×200 puis affiché dans une boîte 150×150 ressort en ellipse. `chartDonut` dessine donc dans un canvas **carré** (300×300) ; ne pas y remettre un ratio 16:10.
- Image d'une carte depuis son `scryfall_id` : `https://cards.scryfall.io/<size>/front/<c1>/<c2>/<uuid>.jpg` avec **1 seul caractère par dossier** (`cards.image` est NULL pour certaines lignes).
- Dans un template literal HTML (js/views), `// ...` n'est PAS un commentaire JS : c'est du texte rendu dans le DOM — ne jamais en placer entre des balises.
- `index.html` et `js/` doivent rester cohérents (js récent + index ancien = boot bloqué avant tout fetch ; guard dans `js/main.js`).
- `$`/`$$` (`js/core/util.js`) sont des `querySelector` **globaux** : si un même id existe dans deux vues (ex. `#newtag` dans la vue collection ET dans la popup carte), le binding se pose sur le mauvais élément → toujours scoper au conteneur (`$('#modal #newtag')`).
- `sfSetPrints` doit renvoyer le print **complet** (id, oracle, image_lg, scryfall_uri…) comme `sfPrints` : sinon prix (`dbPrices(cur.id)`), sparkline (`/api/price?sfid=`) et oracle de la popup carte tombent silencieusement.
- Les `<option>` d'un `<select>` natif ne rendent pas les `<img>` → pour un choix « langue + drapeau », passer par un dropdown custom (`.langdd` dans la popup carte).
- `.rarity-dot` est partagée (collection, marché, popup) : ne jamais modifier sa taille globalement → scoper (ex. `.cp-right h2 .rarity-dot` dans la popup).
- **Cache local d'images de cartes** : `assets/cards/<size>/<c1>/<c2>/<sfid>.jpg` est **gitignoré** (`.gitignore` : `assets/cards/`, vérifié avec `git check-ignore`) — jamais commité. Le client sert le local d'abord, repli CDN + persistance `POST /api/cards/image` (`js/core/cardimg.js`) ; hors-ligne OK après la 1re consultation. Ne JAMAIS retirer la règle `assets/cards/` du `.gitignore`. **Après un pull avec de nouvelles routes API, REDÉMARRER le process Node** (js/statiques = disque, routes = process) : sinon le POST 404 et rien n'est persisté — le client retombe alors sur le CDN (image affichée, non persistée).
- **Symboles de mana servis localement** : `/assets/icons/mana/<CODE>.svg` (SVG officiels Scryfall, téléchargés via `price_cache/fetch_symbols.py` — métadonnées/visuels uniquement, **aucun prix**). Si un nouveau code apparaît dans un coût, le client le télécharge à la volée (`svgs.scryfall.io`, `fetchManaSym` dans `js/core/mana.js` : cache localStorage en data URL + persistance dans `assets/` via `POST /api/mana/symbol`) ; repli texte `{CODE}` si introuvable (hors-ligne). Les fichiers ainsi ajoutés sont à committer. Le cache scryfall antérieur à l'ajout de `mana_cost` est rechargé une fois dans `gatherMeta` (`js/views/decks.js`).
- **Visualiseur de deck partagé** (`renderDeckViewer(root, ctx)`, `js/views/decks.js`) : modale `.xl` pour les decks MTGTop8, rendu en page pour decks perso / archétypes. Sélecteurs toujours scopés au conteneur (`root.querySelector`), jamais de `$` global sur les id/attributes du visualiseur (`data-hv`, `data-hp`, `data-ch`…).
- **Modales imbriquées** : `setModalBack(fn)` (`js/ui.js`) — `closeModal()` (bouton ✕ ou clic sur le fond) exécute `fn` au lieu de fermer si un retour est posé. Utilisé par le visualiseur de deck en modale : clic sur une carte → `R.showCardInfo`, et la fermeture de la fiche ré-ouvre le deck (`showDeckData(dvLastDeck)`).

### Données externes (MTGJSON / Scryfall)

- Ne jamais chercher un prix ou la liste des cartes sur Scryfall : les prix affichés viennent exclusivement de `prices.db` (`/api/prices/last` → `dbPrice()`), la recherche Marché est 100 % locale (`/api/market/cards`). Scryfall = métadonnées/recherche avancée uniquement, toujours avec `game:paper`. Lire `API.md` §0/§3 avant de choisir une source de données.
- MTGJSON publie avec 1 jour de décalage ; `reserved` n'existe plus dans AllPrintings v5 (seed via Scryfall `is:reserved`) ; **papier uniquement** : `availability` contient `"paper"` (set : `isOnlineOnly` dans SetList/{SET}.json), côté Scryfall `digital=false` / `game:paper`.
- **Piège Art Series (memorabilia)** : la recherche Scryfall par nom renvoie aussi les impressions « Art Series » (ex. `amh3`, set_type `memorabilia`, nom « Witch Enchanter // Witch Enchanter ») — jamais des cartes à jouer. `sfCardByName` les exclut (`isMemorabiliaPrint`, `js/core/scryfall.js`) et prend la **face avant** (`card_faces[0]`) pour type/coût/couleurs des MDFC/split ; `gatherMeta` recharge une fois les entrées de cache empoisonnées (ou d'avant `set_type`). Conséquence : catégorie, légalité, image de zoom et comparaison collection des decks partent du bon print.
- **Ne jamais résoudre les noms d'un deck un par un en série** (1 requête Scryfall par carte + temporisation 110 ms = très lent) : `gatherMeta` essaie d'abord **en local** `GET /api/cards/meta?names=…` (`prices.db.cards`, hors-ligne, paquets de 100), puis repli Scryfall en **1 requête batch** `POST /cards/collection` (`sfNamesBatch`, ≤ 250 noms, repli individuel `sfCardByName` si `not_found`/memorabilia). **Image du survol = 1ère impression** : un nom résolu en local garde toujours son `id` (released_at min choisi par la base) même quand le batch Scryfall (qui renvoie une impression quelconque) écrase les champs manquants — `localHit` dans `gatherMeta`. La popup deck affiche son en-tête immédiatement avant le corps. Tant que `price_seed.py cardsmeta` n'a pas été relancé, `cards.mana_cost` est NULL → le client traite la carte comme « stale » et bascule sur le repli Scryfall.
- **Cartes splittées : MTGTop8 écrit « Wear / Tear », Scryfall « Wear // Tear »** — la recherche exacte `!"Wear / Tear"` renvoie 404. Toujours réessayer avec la variante ` // ` (`splitAlt` dans `js/core/scryfall.js`, appliqué à `sfCardByName`, `sfNamesBatch` et `GET /api/cards/meta`). `norm()` ramène les deux formes à la même clé de cache.
- **`cards.released_at` vient du SET, pas de la carte** : dans AllPrintings.json.gz (et les fichiers par set), `releaseDate` est au niveau de l'extension, jamais sur la carte — `c.get("releaseDate")` est toujours None côté carte. `price_seed.py` retombe sur `set_rel`/`data.get("releaseDate")` ; backfill fait une fois depuis `SetList.json.gz` (`price_cache/backfill_released.py`). Sans ça, « 1ère impression » (ORDER BY released_at / min en JS) tombe sur une ligne au hasard (NULL), ex. Misty Rainforest en MH2 au lieu de ZEN. Un bump `mtg_sf_cache_v` dans `gatherMeta` force le re-résolve local une fois après le backfill.
- **Index NOCASE obligatoire pour les lookups de noms dans prices.db** : `GET /api/cards/meta` fait un `name COLLATE NOCASE IN (...)` batché (1 requête pour ≤ 300 noms, ~1 ms/100 noms). Le `COLLATE NOCASE` doit être **à gauche** (`name COLLATE NOCASE IN (...)` → index `cards_name_nocase`) : `IN (...) COLLATE NOCASE` utiliserait l'index BINARY `cards_name` et raterait les casses différentes. Sans index NOCASE (ou avec un `OR substr(...)` dans le WHERE), chaque nom = SCAN de 111k lignes (~90 ms × 100 noms = 8 s par deck non caché). L'index est créé dans `init_db` (`price_seed.py`). Le repli face-avant « X // Y » reste en `LIKE ? || ' // %'` par nom manquant (scan, cas rare).
- **Légalité d'un deck : `legalities` vide = INCONNU, jamais illégal** — tant que `price_seed.py cardsmeta` n'a pas rempli `cards.legalities`, `subFromDbRow` produit `{}` ; `deckLegalities` (`js/views/decks.js`) doit ignorer ces entrées (`!Object.keys(lg).length → continue`), sinon un deck 100 % legal est affiché ✘ dans tous les formats. Ne marquer « not » que si au moins une légalité est connue et que le format vaut `banned`/`not_legal`/absent.
- **Règles de construction** (`deckLegalities(main, side)` → `{status, why}`, pastilles ✔/✘/? avec `title` des raisons) : lands de base illimités (`BASIC_LANDS` = 10 basiques + snow-covered + Wastes/Snow-Covered Wastes — Wastes n'a PAS le supertype « Basic » côté Scryfall, seule la liste de noms le couvre — plus repli `type_line` contient « Basic ») ; formats 60 cartes (standard/pioneer/pauper/modern/premodern/legacy/vintage : main ≥ 60, side ≤ 15, max 4 copies main+side hors basiques) ; Vintage : `legalities.vintage === 'restricted'` = max 1 exemplaire (liste Scryfall déjà dans les données, pas de fetch séparé) ; Duel Commander : 100 cartes au total (commandant inclus), singleton hors basiques, légalité `duel`, et **identité de couleur** (`colorIdentity` = champ Scryfall `color_identity` quand présent — **autoritaire** — sinon repli couleurs + symboles oracle + produced_mana ; ne JAMAIS prendre l'oracle brut : « Add {W}, {U}, {B}, {R}, or {G} » de Birds of Paradise ferait croire 5 couleurs alors que son identité est {G}. `subFromCard` propage `color_identity`, `subFromDbRow` le reconstruit depuis colors+produced_mana, les entrées de cache sans le champ sont rechargées une fois via `stale()`. Commandant détecté via `canBeCommander` = créature légendaire ou oracle « can be your commander » ; carte hors identité → « not »). Commander (EDH) : volontairement aucune règle de construction (légalité carte seule). Une violation de construction rend le format « not » même si toutes les legalities sont inconnues.
- **NULL vs `''` pour `cards.mana_cost` (prices.db)** : `subFromDbRow` doit préserver le NULL (`r.mana_cost ?? null`, PAS `|| ''`). `gatherMeta` (`stale()`) ne considère comme « à recharger » que `mana_cost == null` : avec `''`, une carte sourced en local alors que la colonne n'est pas encore seedée n'est jamais envoyée au repli Scryfall et son coût reste figé à « — » dans le visualiseur de deck. `''` reste le coût vide légitime (lands, suspend ex. Ancestral Vision) — ne pas « corriger » en mettant null à la place.

### Prix

- Point de prix « aberrant » = `<= 0 €` uniquement ; les vrais prix bas (0,02–0,09 €) doivent calculer une évolution (flat, %).

## Avant de coder

- Rechercher dans le code existant si la fonction ou l'endpoint demandé existe déjà (grep sur le nom, la route, la ressource) avant d'en écrire un nouveau ; si une fonction proche existe, la réutiliser ou la généraliser, jamais de parallèle. Lire `API.md` pour savoir quelle base/endpoint fournit la donnée.
- Ne jamais passer un gros script de patch en heredoc bash (tronqué silencieusement) : l'écrire via `write_file` dans `price_cache/` puis `python price_cache/patch_x.py`.

Avant de livrer : voir **AGENTS.md → « Avant de livrer (definition of done) »** + skill `test-smoke` — `node --check` sur chaque JS modifié, test live des endpoints sur un port neuf (`curl` + parsing JSON), puis commit sur la branche courante `dev-<sujet>` (base `developpement`, voir skill `git-workflow`).
