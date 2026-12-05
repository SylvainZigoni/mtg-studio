# MIGRATION-SVELTEKIT.md — plan de la migration du client vers SvelteKit — **TERMINÉE (2026-12-05)**

Décision actée le 2026-12-01 par Sylvain. Branche de travail : `dev-migrationSvelteKit` (créée depuis `developpement`, SHA 68fdb80).
Ce fichier est la **référence complète et autonome** du chantier : toute personne ou agent (y compris sans historique de conversation) reprend ici.
**Statut : migration terminée** — étapes 1–11 livrées, cutover effectué (branche `dev-svelte-cutover`), client vanilla (`index.html` + `js/` + `css/`) supprimé, `build/` servi par le serveur Node sur :3000. Ce fichier est désormais un **historique de décision**.

## 1. Architecture cible (choices figés, ne pas rouvrir sans demande)

- **SPA, pas de SSR** : `export const ssr = false` + `adapter-static` avec `fallback` (app locale, zéro besoin SEO).
- **Le serveur Node actuel reste la seule source de vérité** : aucun endpoint `/api/*` n'est réimplémenté dans SvelteKit (règle « jamais de logique parallèle » conservée). `server/` reste en **stdlib Node, zéro dépendance npm**.
- **Dépendances npm autorisées uniquement hors `server/`** (SvelteKit, Vite, plugins). Voir AGENTS.md → Règles absolues.
- **Ports** : dev = client SvelteKit sur **:5173** (port Vite par défaut) avec proxy Vite `/api` → `http://localhost:3000` (le serveur Node doit tourner à côté). Prod = build statique servi par le serveur Node sur **:3000**, un seul process, `node server/server.js` inchangé.
- **Transitoire (résolu au cutover)** : le client vanilla (`index.html` + `js/` + `css/`) a servi de référence de parité jusqu'à la branche 11, puis a été supprimé ; `build/` est servi par le serveur Node sur :3000.

## 2. Structure SvelteKit (conventions officielles)

```
src/
├── app.css                      # styles globaux (variables de thème portées depuis css/themes.css)
├── app.html                     # template racine (remplacera index.html)
├── routes/
│   ├── +layout.svelte           # shell : topbar, sidebar, burger, toggle thème
│   ├── +layout.js               # ssr = false, prerender SPA
│   ├── +page.svelte             # redirection par défaut → /collection
│   ├── collection/+page.svelte
│   ├── decks/+page.svelte       # decks MTGTop8
│   ├── archetypes/+page.svelte
│   ├── mydecks/+page.svelte
│   ├── matches/+page.svelte
│   ├── stats/+page.svelte
│   ├── statscoll/+page.svelte
│   ├── market/+page.svelte
│   ├── browse/+page.svelte
│   └── settings/+page.svelte
├── lib/                         # importé via l'alias #lib (package.json "imports" ; $lib supprimé en SvelteKit 3)
│   ├── api/                     # client typé de l'API (collection.js, decks.js, prices.js, state.js…)
│   ├── stores/                  # stores Svelte : SYNC_KEYS via /api/state, sélection, thème
│   ├── components/              # CardInfo.svelte (popup fiche carte), DeckViewer.svelte (visualiseur
│   │                            # partagé modale/page), CardThumb.svelte (lazy), Sparkline.svelte,
│   │                            # RarityDot.svelte, ManaCost.svelte
│   ├── model/                   # JS pur réutilisé depuis js/ : deckLegalities, colorIdentity,
│   │                            # BASIC_LANDS, deckRules, norm()
│   └── scryfall/                # intégration Scryfall client (sfNamesBatch, gatherMeta, autocomplete)
static/                          # favicon, assets non traités par Vite
vite.config.js                   # config SvelteKit (adapter-static, fallback SPA) + server.proxy: '/api' → http://localhost:3000
                                 # (SvelteKit 3 : plus de svelte.config.js)
```

Points de conformité : routage par fichiers (`src/routes`), alias `#lib` (SvelteKit 3 ; `$lib` n'existe plus), styles globaux dans `app.css` + `<style>` scopé par composant (résout nativement les pièges de sélecteurs globaux `$` et `.rarity-dot` partagé — voir gotchas.md → Client).

## 3. Découpage en branches (créées depuis et mergées dans `dev-migrationSvelteKit`)

> Statut : branche 1 `dev-svelte-init` livrée (SvelteKit 3 + Vite 8 + adapter-static fallback `200.html`, `ssr=false`, proxy `/api`→:3000, svelte-check + ESLint, `npm run build` OK). Branche 2 `dev-svelte-shell` livrée (layout topbar+sidebar+burger, 10 routes placeholder, toggle thème dark/light + anti-FOUC, portage reset/app.css/themes.css dans `src/app.css`, store `#lib/stores/theme.js`). Branche 3 `dev-svelte-api` livrée : client API typé `#lib/api/{client,state,collection,prices,decks,market,cards}.js` (erreur unifiée `ApiError`, `apiGet`/`apiPost`/`qs`), store `#lib/stores/state.js` (SYNC_KEYS via `/api/state`, push debounced 700 ms, `pullState()` au boot du layout, voyant `#syncdot`). Branche 4 `dev-svelte-cardinfo` livrée : popup fiche carte `CardInfo.svelte` + `CardInfoModal.svelte` (ouverte via `showCardInfo(name, ctx)` du store `#lib/stores/cardinfo.js`), avec portages `#lib/model/util.js`, `#lib/model/cards.js` (tags + similarité), `#lib/scryfall/index.js` (file requêtes ~9 req/s, caches localStorage), `#lib/stores/prices.js` (prix lazy `/api/prices/last`), composants `CardThumb` (cache local images + repli CDN + persistance), `Sparkline` (canvas), `RarityDot`, `LangFlag`). Branche 5 `dev-svelte-collection` livrée : vue collection Svelte complète (pagination serveur, filtres/tri/jauge de prix, tags, sélection + actions bulk, mutations unitaires sans rechargement de page, éditeurs entrée/masse, export/import, vignettes lazy) appelant la popup via showCardInfo ; + `PriceRange.svelte`, `sfSets`/`sfArtists` dans `#lib/scryfall`. Branche 6 `dev-svelte-decks` livrée : recherche decks MTGTop8 (modes tournoi/joueur/carte, filtres formats/joueurs/dates, tri en-têtes, pagination keyset, lignes tournoi dépliables, panneau archétypes cliquable) + `DeckViewer.svelte` partagé (modale via `showDeckByDid`, réutilisé en page par la branche 7) avec `gatherMeta` (local `/api/cards/meta` puis batch Scryfall), légalité, hypergéométrique, courbes/donuts ; + `#lib/model/{decks,mana,charts}.js`, `ManaCost.svelte`. Spécificités SvelteKit 3 découvertes : config dans `vite.config.js` (plus de `svelte.config.js`), `jsconfig.json` étend `$app/tsconfig`, alias `#lib` via `package.json "imports"` (`$lib` supprimé) — voir gotchas.md → « Client SvelteKit ». Branche 7 `dev-svelte-archetypes` livrée : vue Archétypes complète (selects format/archétype avec compteurs `/api/decks/stats` sur la période, jauge de dates `EvRange`, bouton « Masquer < 5 % », profil d'archétype `/api/decks/arch?limit=2000` rendu en page via `DeckViewer.svelte` étendu — snippets `head`/`right`, `cardStats` (nb carte = taux × moy, tri par taux), `sideInList`/`sideFirst` — + tableau des decks de l'archétype paginé 25/page, deep-link `?fmt=&arch=`). Branche 8 `dev-svelte-mydecks` livrée : vue Decks perso avec **système de dossiers façon Moxfield** (nouvelle clé `mtg_deck_folders` `[{id,name}]` + champ `folderId` sur chaque deck : dossiers pliables avec compteur, création/renommage/suppression, rangement par select, recherche ; la colonne « most viewed/liked/recent » de Moxfield est volontairement omise) + page détail avec `DeckViewer.svelte` rendu en page (snippet `head` avec KPI possédé / cartes manquantes via `analyzeLists` + `/api/collection/qty`, commentaires et historique en lecture seule ; le builder édition/ajout de cartes reste un MVP post-migration).

| # | Branche | Contenu | Demo à la fin ? |
|---|---|---|---|
| 1 | `dev-svelte-init` | Scaffolding SvelteKit, vite.config (proxy), adapter-static, ssr=false, svelte-check + ESLint Svelte, structure `src/lib/*`, `npm run build` | Page d'accueil SvelteKit |
| 2 | `dev-svelte-shell` | Layout + sidebar + topbar + routage (vues placeholders), toggle thème, portage themes.css/app.css, burger mobile | Navigation complète |
| 3 | `dev-svelte-api` | Client API typé (`src/lib/api/`), stores SYNC_KEYS via /api/state, gestion d'erreurs unifiée | Oui |
| 4 | `dev-svelte-cardinfo` | Composant fiche carte (popup), le plus partagé — AVANT les vues qui l'appellent | Oui |
| 5 | `dev-svelte-collection` | Vue collection : pagination serveur, filtres/tri, sélection, lazy images, mutations SANS rechargement de page (stores) | Oui |
| 6 | `dev-svelte-decks` | Decks MTGTop8 : recherche, DeckViewer partagé (modale/page), gatherMeta | Oui |
| 7 | `dev-svelte-archetypes` | Archétypes + profil d'archétype | Oui |
| 8 | `dev-svelte-mydecks` | Decks perso : affichage uniquement (le builder est un MVP post-migration) | Oui |
| 9 | `dev-svelte-misc-views` | matches, stats, browse, market, settings — découpé en sous-branches 9.1 → 9.5 (voir tableau ci-dessous) ; `statscoll` reste en placeholder | Oui |
| 10 | `dev-svelte-perf` | Transitions entre vues (fondu 140 ms en opacité seule, `{#key}` sur le pathname), préchargement des chunks de route au survol des liens (`data-sveltekit-preload-code="hover"`), squelette de la grille collection (tuiles factices même gabarit + shimmer `.skel` en `var(--…)`), cache localStorage de la dernière page collection (`mtg_coll_last`, peinture instantanée au retour), `preview.proxy` dans vite.config. Re-check Lighthouse (build preview :4173) : perf 68 → 78, CLS 0,125 → 0,047, LCP 2,4 s → 2,0 s, TBT 1050 → 830 ms | livrée |
| 11 | `dev-svelte-cutover` | Parité vérifiée (10/10 routes), suppression de index.html + js/ + css/, `build/` servi par le serveur Node (fallback SPA 200.html, /assets/* depuis la racine), docs réécrites (AGENTS.md, API.md, gotchas.md, README-APP.md), CI smoke avec `npm run build` | **livrée** — app finale |

Sous-étapes de la branche 9 (décision 2026-12 : `dev-svelte-misc-views` découpée en 5 sous-branches `dev-svelte-*`, toutes créées depuis `dev-migrationSvelteKit` au SHA de la PR32 `a19a17a`) :

| Sous-étape | Branche | Vue | Statut |
|---|---|---|---|
| 9.1 | `dev-svelte-matches` | matches (saisie + historique : formulaire manches/mulligans, édition/suppression, autocomplétion decks perso & historique, `mtg_last_fmt` en localStorage) | livrée |
| 9.2 | `dev-svelte-stats` | stats (onglets Global / Par format / Par archétype / Contre mes amis + matrice des matchups en 5e onglet ; KPI, donut winrate, barres par mois, impact mulligans/toss via `#lib/model/charts.js`) | livrée |
| 9.3 | `dev-svelte-browse` | browse (onglets Par extension / Recherche avancée + détail d'extension : tableau sets triable complétion/valorisation via `/api/setvalues`, requête Scryfall + filtres avancés + jauge prix `PriceRange`, pager 175, tuiles `CardThumb` -> `showCardInfo`, autocomplétions nom/artiste, alias noms localisés) | livrée |
| 9.4 | `dev-svelte-market` | market (Marché MKM) : onglets Cartes/Éditions, filtres + jauge de dates à 2 curseurs sur la timeline (`PriceDaterange`), KPI (évolution totale + podiums top/flop, impact collection, valorisation totale `Sparkline`), tableau trié côté serveur + pagination, sparklines `SparkMini`, vue Éditions (coût par extension, tri local, clic -> filtre set en vue Cartes) | livrée |
| 9.5 | `dev-svelte-settings` | settings (réglages) : thème (select + swatches via store `#lib/stores/theme.js`), réglages Cardmarket MKM (jetons, test connexion, vacances, export CSV « a vendre »), scraping MTGTop8 (lancement + grille format × année + statut polling) et mise à jour des prix prices.db (today/weekly + statut polling + timeline des jours via `PriceTimeline.svelte`) | livrée |
| — | — | `statscoll` (stats collection) | **placeholder conservé**, hors scope de l'étape 9 pour l'instant |

Règles de flux :
- Ordre obligatoire : 1 → 2 → 3 séquentiels ; 4 avant 5-8 ; 5-9 parallélisables.
- Une branche = 1-3 jours, testable ; merge dans `dev-migrationSvelteKit` seulement si l'app boote et que le smoke des routes touchées passe.
- À la fin : merge `dev-migrationSvelteKit` → `developpement` (jamais main directement).

## 4. Après la migration : MVP (décision 2026-12-01, l'agent AI embarqué N'EST PAS un MVP)

- `dev-mvp-buildable` : vue « decks MTGTop8 / archétypes constructibles avec ma collection » — la partie serveur EXISTE DÉJÀ, ne créer que la vue Svelte.
- `dev-mvp-deckbuilder` : construction des decks utilisateur + affichage (réutiliser `src/lib/model/deckRules`).

## 5. Ce qui est conservé tel quel

- `server/` entier (routes, contrôleurs, middleware, utils), les 3 bases (`mtg_data.db`, `prices.db`, `mtgtop8.sqlite`), les scripts Python (`scripts/price_seed.py`, `scripts/scraper.py`…), `skills/`.
- Les règles non-client de AGENTS.md/gotchas.md restent valables : LF partout, prix = prices.db uniquement, `.db` jamais servis ni commités, grep avant d'écrire, skill docs-update dans le même commit.

## 6. Points d'attention de la migration (issus de gotchas.md)

- CLS : le pattern « 1re vue attend sa 1re réponse API avant le 1er paint » ne s'applique qu'au boot ; ensuite squelettes/remplacement partiel.
- `npm run dev` sur :5173, le serveur sur :3000 à lancer séparément ; Ctrl+F5 sur :5173 pour le cache Vite.
- Cutover effectué (2026-12-05) : ce fichier est à jour (statut « terminé ») et conservé comme historique de décision. Après chaque modif de `src/` en prod : `npm run build` (le serveur sert `build/`, jamais `src/`).
