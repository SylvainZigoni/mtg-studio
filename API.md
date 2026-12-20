# API.md — source de vérité des endpoints et des sources de données

Serveur : `node server/server.js [port]` (défaut **3000**, Node ≥ 22.5, **zéro dépendance npm**).
Routes enregistrées dans `server/routes/index.js` (une `register*Routes(app)` par fichier dans `server/routes/`) → contrôleurs dans `server/controllers/`.

**Rôle** : source de vérité des endpoints et des sources de données — tout endpoint ajouté/modifié/supprimé est documenté ici (§2 + §3) dans le même commit que le code (skills `api-design` + `docs-update`).

**Règle d'or** : toute donnée affichée dans l'app provient d'une des 3 bases locales ci-dessous
(ou de l'API Scryfall, côté client uniquement, pour les métadonnées). Ne jamais « recoder avec une
autre source » : lire cette table avant toute nouvelle fonctionnalité.

---

## 0. Les 3 bases de données (où sont les données)

| Fichier | Rôle | Alimentation | Servie en HTTP ? |
|---|---|---|---|
| `data/mtg_data.db` | état de l'app : collection, classeurs, matchs, tags, decks perso, réglages MKM | POST `/api/state` (app) | **NON** (`*.db` bloqués par le middleware statique) |
| `data/prices.db` | **prix Cardmarket de TOUTES les cartes papier** + métadonnées cartes (`cards`) + séries temporelles (`series`) | `scripts/price_seed.py` depuis MTGJSON (`today` quotidien, `weekly` fusion 3 mois) | NON, mais exposée via les endpoints `/api/price*` ci-dessous |
| `data/mtgtop8.sqlite` | tournois/decks MTGTop8 2026 (papier uniquement) | `scripts/scraper.py` / `scripts/scrape_run.py` / `scripts/scrape_year.py` | NON, exposée via `/api/decks*` |

> Les 3 BDD vivent dans **`data/`** (chemins centralisés : `server/utils/paths.js` → `DB_PATH`/`PRICES_DB`, `server/utils/snapshotDb.js` → `SNAPSHOT_DB`, `scripts/price_seed.py` → `DB_PATH`, `scripts/scraper.py` → `DB`).

Schémas :

- `mtg_data.db` : `state(k PK, v JSON, updated_at)` — clés synchronisées `SYNC_KEYS` = `mtg_collection`, `mtg_binders`, `mtg_matches`, `mtg_custom_tags`, `mtg_decks`, `mtg_deck_folders` (dossiers des decks perso `[{id,name}]`, le deck porte `folderId`) ; `snapshots` (garde-fou des sauvegardes) ; `mkm_settings` ; + tables agent IA (2026-12, voir §2 « Agent IA ») : `agent_settings` (clé Mistral, masquée côté API), `agent_chats`, `agent_messages`, `agent_pending` (actions write en attente de confirmation), `audit_log` (undo).
- `prices.db` :
  - `cards(scryfall_id PK, uuid, name, "set", cn, released_at, artist, colors, color_identity (JSON, identité recto+verso), type_line, cmc, rarity, image, reserved, lang, mana_cost, legalities, produced_mana, set_type)` — 100 % **papier** (> 110 000 cartes), `reserved` seedé via Scryfall `is:reserved` (MTGJSON v5 n'a plus le champ). `mana_cost`/`legalities`/`produced_mana` sont remplis par `scripts/price_seed.py cardsmeta` (NULL avant la prochaine exécution).
  - `series(uuid PK, normal BLOB, foil BLOB, last_norm, last_foil, last_date)` — lien `cards.uuid = series.uuid`.
  - `meta(k, v)` — `today_done`, `last_weekly`, `run` (pid en cours).
  - **Blob de prix** : `uint32 count` (little-endian) puis `count` paires `(int32 jour_ordinal, float32 prix)` triées par jour. Décodage Node : `server/utils/pricesDb.js` (`blobPoints`, `blobAt`).
  - Pièges SQLite (`"set"` à quoter, `last_date` TEXT) : voir `gotchas.md` → « Bases de données ».
- `mtgtop8.sqlite` : `formats`, `events(eid PK, …, fetched)`, `decks(did PK, eid, …, fetched)`, `deck_cards(did, board, card, qty)`, + recherche par carte : index `ix_cards_card` (utilisé par le filtre `card=` exact) ; `cards(card PK)` + `cards_fts` (FTS5 trigram) + triggers `cards_ai`/`cards_fts_ai` = dictionnaire des noms maintenu pour une future autocomplétion — migration one-shot `PRAGMA user_version=2` (backfill dans `db()` de `scripts/scraper.py`, **commit explicite** requis).

**Jours** : ordinals proleptiques (ex. 739939 = 2026-11-19) ; conversion `dayStr()` côté serveur, `ordOf()/isoOf()` côté client (`#lib/model/util.js`). Décalage de publication MTGJSON (1 jour) : `gotchas.md` → « Données externes ».

**Source de vérité côté client pour les prix affichés** : `GET /api/prices/last` → map `scryfall_id -> [last_norm, last_foil]`, chargée **à la demande** (lazy, une seule fois) par les vues qui affichent des prix — `loadLastPrices()` dans `#lib/stores/prices.js` (`dbPrice(sfid, foil)`), jamais au boot. Repli Scryfall UNIQUEMENT pour le calcul de valeur de set si `prices.db` absent.

**Images** : dérivées du `scryfall_id` — `https://cards.scryfall.io/<size>/front/<c1>/<c2>/<uuid>.jpg` (1 caractère par dossier, testé 200 en HEAD). **Drapeaux de langue** : `/assets/icons/flags/<code>.svg` (statique, composant `LangFlag.svelte`). **Symboles de mana** : `/assets/icons/mana/<CODE>.svg` (statiques, composant `ManaCost.svelte`) — un code absent du set local est téléchargé à la volée depuis `svgs.scryfall.io`, mis en cache localStorage, puis persisté dans `assets/icons/mana/` via `POST /api/mana/symbol`.

**Scryfall (API externe, client uniquement)** : métadonnées, recherche avancée, autocomplétion — toujours avec `game:paper` (`#lib/scryfall/index.js`). Ne JAMAIS scanner Scryfall pour les prix ou la recherche Marché (trop lent) : tout est dans `prices.db`.

---

## 1. Conventions

- Réponses JSON : `{ ok: true, … }` ; erreurs `{ ok: false, error }` avec 400 (params), 404 (inconnu), 409 (déjà en cours), 500 (erreur interne), 501 (non implémenté), 502 (calcul en échec), 503 (base absente — message dit quoi lancer).
- Caches serveur : TTL 12 h (`MARKET_TTL`), invalidés par le **mtime des fichiers lus** (`prices.db` + `mtg_data.db` pour le marché, `mtgtop8.sqlite` pour les decks) — piège WAL (mtime `-wal`/`-shm`, `dataMtimeMs()`) : `gotchas.md` → « Caches & mtime ».
- Fichiers statiques : `/` → `build/index.html` (`Cache-Control: no-cache`), routes client inconnues → fallback SPA `build/200.html`, `/assets/*` et `/_app/immutable/*` servis `immutable` 1 an depuis la racine/build, autres fichiers avec `Last-Modified` + `304` ; **les `*.db` ne sont jamais servis**.

---

## 2. Endpoints

### Santé & état

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/health` | — | `{ok:true}` | — |
| `GET /api/state` | `?keys=a,b` optionnel (sinon toutes les clés) | `{ok, state:{…}}` — avec `keys`, seules ces clés (le client boot avec `?keys=` des petites clés, sans `mtg_collection`) | `mtg_data.db.state` |
| `POST /api/state` | body `{clé: valeur}` (clés limitées à `SYNC_KEYS`) | `{ok:true}` ; chaque save est snapshotée | `mtg_data.db.state` + `snapshots` |

### Collection — servie PAR API (jamais chargée en bloc côté client)

`mtg_collection` (~12 Mo pour 46 k entrées) n'est plus synchronisée en bloc : le client la lit page par page et mute par appels unitaires. Source : `mtg_data.db.state.mtg_collection` + jointure métadonnées/prix `prices.db` (map `(UPPER(set)|cn)` préchargée en un scan, anglais préféré ; cache invalidé par mtime).

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/collection` | `page` (défaut 1), `limit` (1–500, défaut 100, `all` = tout filtré), `sort` (`name\|date\|set\|price\|val\|type\|cmc\|qty` + `-asc\|-desc`, défaut `name-asc`) + filtres `q, tags(CSV), set, foil=0\|1, signed=1, reserved=1, colors=W,U,…` (`C` = incolore, union ; filtrage sur `color_identity` quand dispo, sinon `colors`), types, cmc, artist, pmin, pmax` | `{ok, total, page, limit, pages, filteredValue, stats:{entries,qty,distinct,value,noSet,tagCounts,perSet:CODE->{distinct,qty,value},topCards:[{name,qty}],years}, rows:[{id,name,norm,set,cn,foil,signed,cond,lang,qty,tags,addedAt, sfid,rarity,type_line,mv,colors,released_at,artist,reserved,price}]}` — `price` = prix de la finition possédée (normal/foil) | `mtg_data.db` + `prices.db` |
| `GET /api/collection/stats` | — | `{ok, …stats}` (idem ci-dessus, sans lignes) | idem (cache mtime) |
| `GET /api/collection/qty` | `names=A\|B` (≤500) → `{ok, qty:{norm:qty}}` ; ou `pairs=name\|set\|cn\|…` (≤500) → `{ok, qty:[n…]}` aligné — le n° collecteur distingue les impressions d'une même édition (ex. SOS 80 vs SOS 324 « Emeritus of Woe // Demonic Tutor ») | quantités possédées (badges ×N des tuiles, analyse « possédé » des decks) | `mtg_data.db` |
| `GET /api/collection/entries` | `name=X[&set=Y][&cn=Z]` ou `noset=1` (≤500) ; ou `pairs=name\|set\|cn\|…` (≤500 triplets, même convention que `qty?pairs=`) | `{ok, n, entries:[…]}` entrées brutes ; avec `pairs=` : `entries[i]` = **tableau aligné** des entrées de la paire i (mode « ajout en masse » de browse : une ligne par itération réelle) | idem |
| `GET /api/collection/ownedterms` | `limit` (défaut 200, max 500) | `{ok, total, terms:["!\"nom\" set:CODE cn:"N°"",…]}` — clause « dans ma collection » de la recherche avancée (avec cn = impression exacte) | idem |
| `GET /api/collection/export` | — | `{ok, v:2, entries, tags, matches, exported}` | `mtg_data.db` |
| `POST /api/collection/entry` | body `{name,set,cn,foil,signed,cond,lang,qty,tags}` | `{ok, entry}` — fusion même (norm,set,cn,foil,signed,cond,lang,tags) → `qty +=` | écrit via `saveState` (snapshot + mtime WAL) |
| `POST /api/collection/patch` | `{id, patch:{qty,cond,lang,foil,signed,set,cn,tags,addTag,delTag}}` — resync du `cn` si set/lang change (prices.db), fusion si collision, `qty<=0` = suppression | `{ok, merged}` (404 si id inconnu, 400 si params) | idem |
| `POST /api/collection/remove` | `{ids:[…]}` | `{ok, removed}` | idem |
| `POST /api/collection/bulk` | `{ids:[…]}` **ou** `{tag:T}` + `patch:{…}` ou `remove:true` | `{ok, n, removed?}` — dédoublonnage par clé après patch | idem |
| `POST /api/collection/import` | `{entries:[…]}` (remplace tout) ou `{collection: v1}` | `{ok, n}` (+ `tags`/`matches` optionnels) | idem |

### Prix — historique d'une carte

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/price` | `?sfid=` **ou** `?uuid=` **ou** `?set=&cn=` | `{ok, uuid, normal:[["YYYY-MM-DD", prix]…], foil:[[…]…], last, last_date}` (404 si carte/série inconnue) | `prices.db` `cards`+`series` |

### Prix — maps globales (chargement lazy côté client, PAS au boot)

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/prices/last` | — | `{ok, lastPoint:"YYYY-MM-DD", n, map:{scryfall_id:[last_norm, last_foil]}}` — **SOURCE UNIQUE des prix affichés** (`js/core/pricedb.js`) | `prices.db` `series.last_*`, cache mtime |
| `GET /api/prices/days` | — | `{ok, from, to, n, days:[ordinal…]}` — jours historisés (timeline vert/rouge + jauge de dates) | union des jours des blobs `series` |

### Marché

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/market` | `?w=1w\|1m\|1y\|3y\|5y\|10y\|rel` (défaut 1m), `&scope=all\|collection`, `&limit=` (≤50, défaut 20) | `{ok, w, scope, n, top:[{name,set,cn,now,was,pct,qty,foil,sfid}]…, flop:[…]}` ; `rel` = 1er point de la série | `prices.db` + collection (`mtg_data.db`) si scope=collection ; cache 12 h clé `scope\|w` |
| `GET /api/market/cards` | `from`,`to` (ordinals, requis) + filtres `name, artist, set, colors=W,U,B,R,G,C` (`C` = incolore, union comme `/api/collection`), `types`, `cmc` (`7+` ok), `reserved=1`, `scope=collection`, `foil=0\|1` (défaut tous), tri `sort=name\|set\|rarity\|qty\|was\|now\|pct\|flat\|impact\|foil` + `dir=asc\|desc`, `page`, `limit` (5–100, défaut 25) | `{ok, from, to, total, page, pages, limit, kpi:{n,up,down,flat,median,avg, tot:{was,flat,pct}, upSum,downSum, top3[], flop3[], coll:{n,was,now,flat,pct}}, hist:[{lo,hi,n}], index:[[iso,val]], totalSeries:[[iso,€]], rows:[{sfid,name,set,cn,rarity,lang,img,img_lg,foil,qty,was,now,pct,flat,impact,spark:[[iso,€]]}]}` — **1 ligne par finition ayant un blob de prix** ; recherche 100 % locale | `prices.db.cards` LEFT JOIN `series` ; qté collection résolue par `(set,cn,foil)` → `scryfall_id` (`resolveCollSfid`) ; cache 12 h invalidé par mtime `prices.db` **et** `mtg_data.db` + `-wal`/`-shm` (WAL, `dataMtimeMs()`) |
| `GET /api/market/cards/status` | — | `{ok, running, phase, page, cards, since}` (poll pendant le calcul) | mémoire serveur |
| `GET /api/market/sets` | `from`,`to` (ordinals, requis) | `{ok, from, to, n, sets:[{set,n,was,now,flat,pct,impact}]}` — coût d'une édition = somme des prix à `from` (« avant ») puis `to` (« après »), **1 valorisation par impression et par finition** — normal + foil si prix foil dispo (même dédup \`(LOWER(name),\"set\",cn)\` que \`/api/market/cards\`, anglais préféré ; une carte imprimée en plusieurs langues n'est comptée qu'une fois par finition) ; `was` = `blobAt(from)`, repli 1er prix valide dans `[from,to]` ; `impact` = Σ (flat × qté) des entrées collection de l'édition, flat sur la **finition possédée** (résolue par `(set,cn)` → scryfall_id) — cohérent avec le KPI impact de la vue Cartes ; `pct` en fraction | `prices.db` + collection (`mtg_data.db`) ; cache 12 h invalidé par mtime `prices.db` **et** `mtg_data.db` + `-wal`/`-shm` (WAL, `dataMtimeMs()`) |
| `GET /api/collvalue` | — | `{ok, now, past:{w1,m1,m3,y1,y3,y5,y10}, matched, total}` — valeur de la collection maintenant et aux fenêtres passées | `prices.db` + `mtg_data.db` |
| `GET /api/setvalues` | — | **NDJSON streamé** : 1 ligne `{"ok":true,"n":N}` puis 1 ligne `{"set":"CODE","v":€}` par extension au fur et à mesure du calcul — **même règle que `/api/market/sets`** : dédup `(LOWER(name),"set",cn)` (anglais préféré), normal + foil comptés séparément au dernier prix connu (`last_norm`/`last_foil`) ; cache 12 h (mtime `prices.db`) : au 2e appel toutes les lignes sont renvoyées d'un coup | `prices.db` (cache 12 h) |
| `GET /api/pricerange` | — | `{ok, min, max}` — bornes des prix (jauge de filtre) | `prices.db` `series` (cache 12 h) |

Seuils « aberrant » : `gotchas.md` → « Prix » (`<= 0 €` ignoré, vrais prix bas 0,02–0,09 € comptés). Si aucun prix valide à `from`, « avant » = 1er prix valide dans `[from, to]`.

### Mise à jour de prices.db (boutons Paramètres)

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/price/status` | — | `{ok, cards, series, lastPoint, todayDone, lastWeekly, run, mtime}` | `prices.db` `meta` + compteurs |
| `POST /api/price/seed` | body `{mode: today\|weekly\|prices\|cards}` (défaut today) | `{ok, started, mode}` ; spawn `python scripts/price_seed.py <mode>` en arrière-plan (409 si déjà en cours, lu dans `meta.run`) | MTGJSON via `scripts/price_seed.py`, log `price_seed.log` |
| `GET\|POST /api/price/today` | — | `{ok, started:true}` ; spawn `scripts/price_seed.py today` (point quotidien AllPricesToday) | MTGJSON |

### Symboles de mana (assets locaux)

| Route | Params | Réponse | Source |
|---|---|---|---|
| `POST /api/mana/symbol` | body `{code, svg}` — `code` = `[A-Z0-9]{1,4}` (pas de séparateur de chemin), `svg` = contenu `<svg…` ≤ 20 Ko | `{ok:true, saved, existed?, file:"assets/icons/mana/<CODE>.svg"}` — écrit le fichier (LF) s'il n'existe pas, servi ensuite en statique ; 400 si params invalides | métadonnée/visuel Scryfall envoyé par le client (`svgs.scryfall.io`) — **jamais un prix** |

### Cartes — métadonnées locales (prices.db, hors-ligne)

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/cards/meta` | `names` (requis, noms séparés par `\|`, max 300) | `{ok, n, cards:[{req, scryfall_id, name, set, type_line, cmc, colors, rarity, mana_cost, legalities, produced_mana}], missing:[...]}` — résout les noms de decks **sans appel Scryfall** ; exclut les Art Series (`rarity NULL` / `type_line 'Card'`) ; « X » matche aussi la face avant de « X // Y » ; 400 si `names` vide, 503 si `prices.db` absent | `prices.db.cards` (readOnly) |
| `POST /api/cards/image` | body `{sfid, size, b64}` — `sfid` = uuid, `size` ∈ small\|normal\|large\|art_crop\|border_crop, `b64` ≤ ~2,2 Mo et JPEG valide (FFD8) | `{ok:true, saved, existed?, file:"assets/cards/<size>/<c1>/<c2>/<sfid>.jpg"}` — persiste l'image (gitignoré, servie en statique ensuite) ; 400 si params invalides | visuel uniquement, persisté par le client (`js/core/cardimg.js`) |

### Decks MTGTop8

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/decks/meta` | — | `{ok, decks, events, cards, maxDate, minDate, formats:[{code,name,events,decks}]}` — compteurs (loader + panneau scraping) | `mtgtop8.sqlite` |
| `GET /api/decks/names` | `kind=card\|player` (requis, 400 sinon), `q` (≥ 3 cars → FTS5 trigram `cards_fts`/`decks_fts`, sinon LIKE sur `cards`/`decks`) | `{ok, kind, names:[…]}` (max 12) — autocomplétion des recherches joueur/carte : uniquement des valeurs présentes dans la base (cartes de `deck_cards`, joueurs de `decks`) | `mtgtop8.sqlite` ; 503 si absente |
| `GET /api/decks/search` | `view=events\|decks` (défaut events), `fmt` (CSV), `q` (≥ 3 cars → FTS5 trigram `decks_fts`, sinon LIKE), `card` (**view=decks uniquement** : nom exact, casse ignorée — `card = ? COLLATE NOCASE` sur `deck_cards` via `ix_cards_card` ; nom inconnu = 0 deck), `dateFrom`, `dateTo`, `players=gt19\|gt49\|gt99\|gt199`, `eid`, `evq` (**view=decks** : recherche texte tournoi nom+lieu, appliquée sur `e.name`/`e.place` — utilisée quand le mode tournoi passe en view=decks via le filtre archétype), `arch` (« (sans archétype) » accepté ; filtre aussi en **view=events** : tournois ayant au moins un deck de l'archétype), `sort` (decks : date\|rank\|name\|arch\|player\|players\|fmt\|evname ; events : date\|players\|name\|place\|fmt), `dir=asc\|desc`, `page` (défaut 1), `limit` (1–200, défaut 25), keyset `afterDate`+`afterId` (tri date) | `{ok, view, total, eventsTotal\|decksTotal, archs:[{fmt,arch,n}], page, limit, rows}` — **`archs` = répartition calculée SANS le filtre `arch`** (panneau cliquable qui filtre `rows`/`total`) ; view=decks : rows = tableaux 13 champs (main/side vides) ; view=events : rows = `{eid,fmt,name,place,date,players,decks}`. **`total`/`decksTotal`/`eventsTotal`/`archs` portent sur l'ENSEMBLE des résultats** (le curseur keyset `afterDate`/`afterId` n'y entre pas — il ne filtre que les `rows`). Cache des COUNT invalidé par version de la base (`COUNT\|MAX(did)`) | `mtgtop8.sqlite` (`fetched=1`) ; 503 si absente |
| `GET /api/decks/deck` | `did` (requis ; 400 sinon) | `{ok, deck:[13 champs avec main/side]}` — 404 si introuvable. Index 13 champs : d[0]=did, d[1]=format, d[2]=rank, d[3]=deck_name, d[4]=archetype, d[5]=player, d[6]=event, d[7]=place, d[8]=event_date, d[9]=eid, d[10]=main, d[11]=side, d[12]=players | `mtgtop8.sqlite` |
| `GET /api/decks/stats` | `fmt` (optionnel), `dateFrom`/`dateTo` (YYYY-MM-DD, via `events.event_date`) | `{ok, fmt, total, dateFrom, dateTo, archetypes:[{arch,n}] (top 500), formats:[{code,n}]}` — `total` et `archetypes` portent sur la période si `dateFrom`/`dateTo` sont passés | `mtgtop8.sqlite` |
| `GET /api/decks/playable` | `fmt=ALL\|CODE`, `minPct=0..100`, `q=`, `withSide=1`, `sort=pct\|date\|players`, `page`, `limit` (1–500, défaut 200) | decks « jouables » vs collection, calculés côté serveur en **worker** ; cache clé = version snapshot + mtime collection (`dataMtimeMs()`). `{ok, total, page, limit, cached, stale, builtAt, rows:[{did, pct, missing, d:[13 champs]}]}` ; **202 `{ok:false, building:true}`** si aucun cache (le client réessaie) | `mtgtop8.sqlite` + `mtg_data.db` |
| `GET /api/decks/arch` | `fmt` (requis ; 400 sinon), `arch`, `side=1`, `limit` (défaut 200, max 2000 = toutes les cartes d'un archétype), `dateFrom`/`dateTo` (YYYY-MM-DD, via `events.event_date`) | `{ok, fmt, arch, side, total, limit, dateFrom, dateTo, cards:[{card, decks, qty, decksMain, qtyMain, decksSide, qtySide}]}` — cartes agrégées de l'archétype sur la période, triées decks desc (board main, + side si `side=1`) ; `total` = échantillon (nb de decks de l'archétype sur la période) ; `decks`/`qty` = agrégat des boards inclus ; `decksMain`/`qtyMain`/`decksSide`/`qtySide` = répartition par board (COUNT DISTINCT did / SUM qty), pour taux de présence et nombre moyen main vs sideboard | `mtgtop8.sqlite` |
| `GET /api/decks/topcards` | `fmt`, `dateFrom`, `dateTo`, `limit` (défaut 24, max 200) | `{ok, totalDecks, cards:[{card, qty}]}` — cartes les plus jouées (main) sur la période | `mtgtop8.sqlite` |

### Scraping MTGTop8 (boutons Paramètres)

| Route | Params | Réponse | Source |
|---|---|---|---|
| `POST /api/scrape` | body `{seconds}` (défaut 3600, min 60) | `{ok, started, seconds}` ; spawn `scripts/scrape_run.py` (409 si déjà en cours) | `mtgtop8.sqlite`, log `scrape.log` |
| `POST /api/scrape/one` | body `{year, format: MO\|LE\|VI\|PAU\|PEA\|PREM\|EDH, seconds, recheck}` | `{ok, started, year, format, seconds, recheck}` ; spawn `scripts/scrape_year.py <year> <FORMAT> <secs> [--recheck]` | idem |
| `GET /api/scrape/status` | — | `{ok, running, pid, phase, …}` lu dans `scrape_status.json` | fichier de statut |
| `GET /api/scrape/grid` | — | `{ok, grid:{FORMAT:{année:{total, fetched}}}}` — nb de decks scrapés par format × année | `mtgtop8.sqlite` |

### Moxfield — proxy lecture seule

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/moxfield/deck` | `url` (requis) = lien `https://moxfield.com/decks/<slug>` | `{ok, deck}` (JSON brut du deck Moxfield v3 : name, format, `boards.mainboard/sideboard/maybeboard/commanders.cards` avec `scryfall_id`) ; 400 si url invalide ou hors moxfield.com (anti-SSRF), 404 si deck introuvable/privé, 502 si Moxfield en échec | `https://api2.moxfield.com/v3/decks/all/<slug>` via **curl.exe** (Cloudflare 403 le fetch Node/undici par empreinte TLS ; repli fetch si curl absent), timeout 20 s |

> Utilisé par l'import de decks perso (bouton Importer → lien Moxfield). Lecture seule, aucune donnée écrite, aucun prix.

### Cardmarket (MKM) — proxy signé OAuth 1.0a

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/mkm/settings` | — | `{ok, present:{appToken,appSecret,accessToken,accessSecret}, username}` (les secrets ne sont jamais renvoyés en clair) | `mtg_data.db.mkm_settings` |
| `POST /api/mkm/settings` | body = réglages (app token, secret, …) | `{ok:true}` | `mtg_data.db.mkm_settings` |
| `POST /api/mkm/*` | body JSON proxifié tel quel (`/api/mkm/test`, `/vacation`, `/articles`, `/find_product`, …) | réponse Cardmarket relayée | `https://api.cardmarket.com` via signature HMAC-SHA1 (`server/utils/oauth.js`) |

### Agent IA — Mistral (tool calling sur les bases locales)

Tests : `server/utils/agent/tests/` (stdlib Node uniquement) — `node server/utils/agent/tests/run-all.mjs [fichier.mjs…]` démarre le serveur sur `TEST_PORT` (défaut 3996, jamais 3000), exécute la batterie (outils vs vérité SQL, e2e LLM « questions naturelles » avec vérif anti-hallucination) et tue le serveur de test.

L'agent (page `/agent`) parle à `https://api.mistral.ai/v1` (**seule destination autorisée**, constante `MISTRAL_BASE` dans `server/utils/agent/llm.js` — jamais d'URL fournie par le client/LLM). Outils définis dans `server/utils/agent/tools.js` : `read` exécutés direct, `write` interrompent la boucle et attendent une confirmation (`agent_pending`) ; exécution alors journalisée dans `audit_log` (undo via outil `undo_last`). Le LLM ne fait jamais de SQL : handlers en requêtes préparées/bindées.

| Route | Params | Réponse | Source |
|---|---|---|---|
| `GET /api/agent/chats` | — | `{ok, chats:[{id,title,created_at,updated_at,n}]}` | `mtg_data.db.agent_chats` |
| `GET /api/agent/chat?chat_id=` | `chat_id` requis | `{ok, chat, messages:[{role,content,tool_calls,tool_call_id,name}], pending?}` (400/404) | `agent_messages`/`agent_pending` |
| `POST /api/agent/chat` | `{chat_id?, message}` (≤4000 cars) | `{ok, chat_id, done?, reply?, pending?, needKey?, apiError?, error?, messages, pending}` — crée le chat si `chat_id` absent ; 409 si tour en cours | Mistral + `mtg_data.db` |
| `POST /api/agent/chat/delete` | `{chat_id}` | `{ok:true}` (404 si inconnu) | idem |
| `POST /api/agent/chat/rename` | `{chat_id, title}` (titre 1..80 cars) | `{ok, chat}` (400/404) | `agent_chats` |
| `POST /api/agent/confirm` | `{pending_id, approved:boolean}` | `{ok, chat_id, …, messages, pending}` — exécute (audit_log + undo) ou refuse, puis reprend la boucle (404/409) | idem |
| `GET /api/agent/settings` | — | `{ok, present, model}` — **la clé n'est jamais renvoyée** | `agent_settings` |
| `POST /api/agent/settings` | `{api_key?, model?, clear_key?}` | `{ok, present, model}` — `api_key` vide/absent = garder ; `clear_key:true` = effacer ; format clé validé (400) | idem |
| `POST /api/agent/test` | — | `{ok, models:[…]}` ; 400 si clé absente/invalide (401 Mistral), 502 si réseau | Mistral `GET /v1/models` |
| `POST /api/agent/chat/new` | `{title?}` | `{ok, chat_id}` — chat vide (permet de poller la progression dès le 1er tour) | `agent_chats` |
| `POST /api/agent/stop` | `{chat_id}` | `{ok, stopped}` — aborte l’appel Mistral en cours + flag de sortie de boucle (bouton « Arrêter ») ; 404 si chat inconnu | mémoire serveur |
| `GET /api/agent/progress?chat_id=` | `chat_id` requis | `{ok, chat_id, busy, step, maxSteps, lastTool, status, pending}` — poll client ~1 s pour la barre de progression ; 400/404 | mémoire serveur |

Outils v1 (read) : `search_cards` (q ou artist=, filtres optionnels set/rarity/legality, repli Scryfall lang:fr si nom FR absent ; card_info/price_history/missing_in_collection/collection_add résolvent aussi un nom FR via ce repli), `card_info` (métadonnées + legalities + stats/oracle via Scryfall + prix), `price_history` (`foil=true` pour la série foil), `market_movers`, `collection_stats`, `collection_list` (filtres dont `artist`), `collection_qty`, `collection_entries_for_card`, `missing_in_collection`, `collection_banned`, `collection_value` (valeur now + past w1/m1/m3/y1/y3/y5/y10), `collection_set_values` (valeur par édition), `my_decks_list`, `my_deck_get`, `top8_meta`, `top8_search_decks`, `top8_deck`, `top8_stats`, `top8_top_cards`, `top8_arch_cards` (agrégation archétype façon onglet Archétypes), `top8_playable` (decks top8 jouables vs collection : pct + manquantes), `shopping_list` (liste d’achats d’un archétype top8 : cartes manquantes vs collection, quantités, prix unitaire/total en €, édition la moins chère, foil optionnel), `new_edition_picks` (cartes des éditions récentes jouées en top8 : réédition ou non, possédée/manquante, prix neuf vs ancienne moins chère, verdict d’achat, filtre `type` land/creature/…, listes `deals`/`avoid` toujours complètes) (les outils top8 valident le code format et renvoient un hint quand 0 résultat). Outils v1 (write, confirmation) : `collection_add`, `collection_remove`, `mydeck_create`, `mydeck_update`, `mydeck_delete`, `mydeck_set_list`, `build_deck` (construit un deck légal depuis les decks top8 : légalité, cartes possédées avec quantités plafonnées, 60 min, sideboard 15 max, paramètre `name`), `match_add` (enregistre un match, result/score calculés depuis les manches `games:[{won,mull}]`), `undo_last`.

---

## 3. Qui lit quoi côté client (anti «mauvaise source»)

| Donnée | Endpoint / module client | À NE PAS faire |
|---|---|---|
| Prix affiché (tuiles, popup, collection) | `/api/prices/last` → `#lib/stores/prices.js` `dbPrice(sfid, foil)` | ne pas appeler Scryfall pour un prix |
| Timeline jours historisés + jauge dates | `/api/prices/days` → `priceDays()` (`#lib/api/prices.js`) / `PriceTimeline.svelte`, `PriceDaterange.svelte`, `EvRange.svelte` | — |
| Historique/sparkline d'une carte (popup fiche) | `/api/price?sfid=` → `Sparkline.svelte` (normal+foil) ; marché : `SparkMini.svelte` | — |
| Recherche Marché (cartes) | `/api/market/cards` (100 % `prices.db`) | ne pas paginer Scryfall |
| Recherche Marché (éditions) | `/api/market/sets` (100 % `prices.db` + collection `mtg_data.db`) | ne pas paginer Scryfall |
| Top/flop, valeur collection, valeur par set | `/api/market`, `/api/collvalue`, `/api/setvalues` | — |
| Decks metagame | `/api/decks/search` (params `q`, `card`, `fmt`, `dateFrom`/`dateTo`, `players`, `sort`…) \| `/api/decks/names?kind=card\|player` (autocomplétion) \| `/api/decks/deck` \| `/api/decks/meta` \| `/api/decks/stats` \| `/api/decks/playable` \| `/api/decks/arch` \| `/api/decks/topcards` | ne pas relire `decks.json.gz` (abandonné) ; plus de dataset complet servi |
| Collection (liste paginée, stats, quantités, mutations) | `/api/collection`, `/api/collection/stats`, `/api/collection/qty`, `/api/collection/entries`, `/api/collection/ownedterms`, `/api/collection/export`, `POST /api/collection/entry\|patch\|remove\|bulk\|import` → helpers `coll*` dans `#lib/api/collection.js` | ne plus charger `mtg_collection` en bloc au boot : `GET /api/state?keys=` sans la collection, plus de POST global de 12 Mo |
| Decks perso / dossiers de decks / matchs / tags | `/api/state` (petites SYNC_KEYS) → `#lib/stores/state.js` | — |
| Import deck perso par lien Moxfield | `/api/moxfield/deck?url=` (proxy serveur, lecture seule) → `fetchMoxfield` (`#lib/model/importDeck.js`) ; la modale d'import propose aussi un dropdown de format | ne pas appeler api2.moxfield.com depuis le client (CORS) ; le proxy passe par `/v3/decks/all/<publicId>` via curl.exe |
| Métadonnées carte, recherche avancée, autocomplete | API Scryfall **avec `game:paper`** (`#lib/scryfall/index.js`) — exclure les impressions `memorabilia`/Art Series et prendre la face avant des MDFC | ne pas s'en servir pour les prix |
| Images de cartes (vignettes recherche avancée/collection/marché/cartes similaires, popup carte, aperçu deck) | d'abord le cache local `/assets/cards/<size>/<c1>/<c2>/<sfid>.jpg` (gitignoré), repli CDN `cards.scryfall.io` + persistance `POST /api/cards/image` (`CardThumb.svelte`) partout ; le zoom au survol reste sur le CDN `large` | — |
| Symboles de mana (coûts) | `/assets/icons/mana/<CODE>.svg` (statiques) ; repli à la volée `svgs.scryfall.io` + cache localStorage + persistance `POST /api/mana/symbol` (`ManaCost.svelte`) | idem — visuel uniquement, aucun prix |
| Métadonnées des decks (résolution des noms) | d'abord `GET /api/cards/meta?names=…` (`prices.db`, local/hors-ligne), repli Scryfall batch `POST /cards/collection` puis recherche par nom (`gatherMeta`, `#lib/scryfall/index.js`) | le repli Scryfall reste métadonnées uniquement |
| Vignettes | URL `cards.scryfall.io` construite depuis `scryfall_id` | `cards.image` est NULL pour certaines lignes |
| Chat agent IA | `/api/agent/*` → `#lib/api/agent.js` → page `src/routes/agent/` ; clé Mistral dans Paramètres (jamais côté client en clair) | ne jamais appeler api.mistral.ai depuis le client |

*Dernière revue : 2026-12-12.*
