# MTG Studio — app de collection, méta et stats Magic

> **Version 2026-12** — serveur Node.js zéro dépendance + client SvelteKit (SPA statique, migration terminée).

## Contenu
- `server/server.js` : le serveur à lancer (Node >= 22.5, zéro dépendance npm : `node:http` + `node:sqlite`). Sert le build du client (`build/`) + `/assets/*` + enregistre vos données dans SQLite
- `server/` : routes (`routes/`), contrôleurs (`controllers/`), middlewares (`middleware/`), utilitaires (`utils/`)
- `src/` : l'application client SvelteKit (routes, composants, stores, `app.html`/`app.css`) ; `static/` copié tel quel dans le build
- `build/` : build statique du client (`npm run build`, gitigné) — c'est ce que le serveur sert sur :3000
- `mtgtop8.sqlite` : base du scraper MTGTop8 (tournois 2026, decks, cartes) ; l'app la lit via `/api/decks/*` (`search`, `deck`, `meta`, `stats`, `playable`, `arch`, `topcards`), servie par le serveur Node
- `scripts/price_seed.py` : construit/met à jour `prices.db` depuis MTGJSON (reste en Python, appelé aussi par le serveur pour les prix du jour)

## Lancer l'app (recommandé)
```
npm run build                # build du client SvelteKit -> build/ (à refaire après chaque modif de src/)
node server/server.js        # ou : npm start
```
Ouvrez http://localhost:3000 (port personnalisable : `node server/server.js 8000`)

En développement, le client peut tourner à part : `npm run dev` → http://localhost:5173
(proxy Vite `/api` + `/assets` vers le serveur Node sur :3000, à lancer à côté).

Le serveur n'a **aucune dépendance** (API standard de Node) et crée
automatiquement dans `data/mtg_data.db` (les 3 BDD vivent dans `data/`) : c'est la base SQLite
où sont enregistrées vos saisies (collection avec éditions/foil/tags,
classeurs-tags, matchs), à chaque modification. Les fichiers `*.db` ne sont
pas servis en HTTP.

Un badge en haut à droite de l'app indique « ✔ sauvegardé dans la BDD ».
En ouvrant la page hors serveur (file://), l'app retombe sur le localStorage
du navigateur et le badge affiche « ⚠ hors serveur ».
La collection n'est jamais téléchargée en bloc au boot : elle est servie page
par page par l'API (`/api/collection?…`, filtres/tri côté serveur) et chaque
modification est enregistrée unitairement (`POST /api/collection/…`) — voir
`API.md` §2. Sans serveur, la collection n'est donc pas consultable (les
matchs, decks perso et tags restent en localStorage).

## Sauvegarde et sécurité des données
- `data/mtg_data.db` est un simple fichier : copiez-le pour le sauvegarder (avec son sidecar `-wal` s'il existe — serveur arrêté de préférence, sinon des écritures récentes peuvent manquer).
- À chaque enregistrement, le serveur garde aussi un **snapshot** des 100
  dernières versions (table `snapshots`) : en cas de fausse manipulation,
  l'historique est récupérable.
- La BDD fait foi : au démarrage, l'app restaure depuis `data/mtg_data.db`.
- Les boutons Exporter/Importer (JSON) restent disponibles.

## Fonctionnalités clés
- **Agent IA** : page dédiée « Agent IA » (menu latéral) — chat avec un agent Mistral qui interroge **tes données locales uniquement** (collection, decks perso, prix, decks MTGTop8) via des outils dédiés. Les lectures sont automatiques ; toute écriture (ajout/suppression de cartes, création/modification de deck) demande une **confirmation** dans le chat et est journalisée (annulable). Clé API gratuite à renseigner dans Paramètres → Agent IA. Le tour en cours peut être interrompu (bouton « ⏹ Arrêter ») et une barre de progression indique l’étape en cours (N/10 + outil courant). L’agent peut aussi générer un deck légal depuis les decks MTGTop8 (outil build_deck : légalité du format, tes cartes, 60 cartes min, sideboard).
- **Recherche multilingue** : tapez les noms en anglais, français, allemand,
  espagnol, italien ou portugais (noms complets pour les langues non
  anglaises) ; l'affichage reste toujours en anglais.
- **Collection par édition** : chaque groupe de cartes mémorise son édition,
  son numéro collector, son statut foil, sa quantité et ses tags. Visuel,
  symbole d'extension et prix (EUR Cardmarket) suivent l'édition possédée.
- **Tags** (ex-classeurs) : un même exemplaire peut porter plusieurs tags ;
  3 Lightning Bolt peuvent être 2 « a vendre » + 1 « staple commander ».
- **Filtres et tri** : tag, couleur, type, coût de mana, fourchette de prix,
  extension ; tri par tag, couleur, type, CMC, prix, nom, date de parution.
- **Vue liste ou vignettes**, zoom du visuel au survol, modification en
  masse via les checkboxes (ajout/retrait de tag, suppression).
- **Suivi des extensions** : complétion (possédées/total), taux, valeur
  possédée et valeur totale calculable à la demande (cache 30 jours).
- **Recherche avancée** : filtres identiques à la collection + recherche par
  artiste + requête Scryfall libre. Bouton **« Ajout en masse »** (aussi depuis le
  détail d'une extension) : tous les résultats passent en lignes (visuel, rareté,
  nom, édition + n°) avec langue (drapeaux des langues de l'édition), état, foil,
  signée et quantités +/- — chaque clic ajoute/retire immédiatement 1 exemplaire
  dans la collection ; « Copier » duplique la ligne en dessous (ex. 1× anglais +
  1× français).
- **Cartes similaires** : basées sur ce que fait la carte (texte d'oracle),
  pas seulement type/coût/couleur.
- **Navigation latérale sans header** : un seul panneau à gauche de l'écran, qui
  pousse le contenu (pas de modale). Replié = bande de 56 px avec une icône par
  onglet ; le bouton ☰ (dans le panneau, à gauche du titre **MTG Studio** visible
  seulement déplié) déplie le menu à 250 px : titre, champ de recherche globale
  (autocomplétion **cartes** toutes langues + **artistes** ; le choix ouvre la
  **recherche avancée** pré-remplie : `/browse?mode=search&card=…` pour une carte —
  nom exact, toutes impressions — `&artist=…` pour un artiste, `&q=…` en texte
  libre), onglets à plat (pas de sous-menus), et le switch dark/light en bas, sous
  « Paramètres ».
- **Decks perso** : création (nom + format demandé à la création), dossiers
  imbriqués à volonté (sous-dossier via le bouton « + », suppression en cascade
  avec avertissement), liste paginée (25/50/100/200 decks par page, tient dans
  l'écran), dates JJ/MM/AAAA, compteurs main+side, pastilles de couleurs,
  commentaires éditables, historique automatique des modifications (changelog
  daté), comparaison avec votre collection, **import** (lien Moxfield ou
  copier-coller « 1 Nom (SET) n° » — l'édition précisée devient l'illustration
  au survol, sinon 1ʳᵉ édition) et **export JSON** (liste entière ou deck
  courant), édition des quantités (+/−/SB/MD par ligne) et choix de
  l'illustration au survol (menu ⋮).
- **Archétypes (MTGTop8)** : par format, liste des archétypes (nb de decks) ;
  fiche archétype avec filtres (format, archétype, plage de dates) : liste des
  cartes agrégées main+sideboard avec **taux de présence**, **nombre moyen** et
  **nb carte** (= taux × nombre moyen), distingués maindeck/sideboard (section
  « Commander » en première position en Duel Commander), groupes de type
  pliables, bouton « Masquer < 5 % », pastille collection (✘ = absente) ;
  colonne droite = tableau des decks de l'archétype paginé (joueur, date,
  joueurs, position ; clic = le deck s'affiche dans le visualiseur, clic sur le
  nom de l'archétype = retour à l'agrégat).
- **Visualiseur de decks** (MTGTop8, perso et archétype) : grande fenêtre en
  3 colonnes — aperçu de la carte survolée (clic sur le nom = fiche carte, même
  popup que la collection ; depuis la popup deck, fermer la fiche revient au deck),
  maindeck groupé par type puis coût de mana avec les vrais symboles de mana
  (servis localement, hors-ligne ; un nouveau symbole est téléchargé à la volée
  depuis Scryfall puis persisté dans `assets/icons/mana/`), sideboard + légalité par format +
  calculateur hypergéométrique ; en-tête avec % possédé et cartes manquantes ;
  statistiques en dessous (courbe de mana, couleurs des coûts, mana produit
  par les lands). En édition (deck perso),
  chaque ligne a des boutons − / + / 🗑.
- **État, langue, signature** : à l'ajout d'une carte, choisissez l'état
  (Near Mint par défaut), la langue (EN par défaut, FR, ou une autre langue
  disponible), foil et signée. Badges dans la collection ; badge **RL** pour
  les cartes de la Reserved List.
- **Cardmarket (onglet Paramètres)** : renseignez vos jetons de l'API
  officielle (https://apiv2.cardmarket.com/ws/documentation) ; test de
  connexion, mode vacances ON/OFF, export CSV du stock « a vendre »
  (format tableau MKM). Les requêtes sont signées OAuth 1.0a par le serveur
  (l'API Cardmarket interdit les appels directs depuis un navigateur).
  Les jetons sont stockés dans la BDD, jamais dans le navigateur.

## Fonctionnalités livrées
- Page **Marché** : top/flop des évolutions de prix (1 semaine, 1 mois, 1 an,
  3/5/10 ans, depuis la sortie), toutes cartes ou restreint à votre collection.
- Page **Marché**, onglet **Éditions** : évolution du coût de chaque extension sur la période choisie (2 curseurs sur la timeline) — coût avant → après (normal + foil, 1 valorisation par impression), évol. € / %, impact sur votre collection ; tableau triable (nom, date, coût après, évolutions, impact) ; un clic sur une ligne ouvre la vue Cartes filtrée sur cette extension.
- **Statistiques de collection** : vue d'ensemble, histogramme par année,
  top extensions, cartes les plus possédées, valorisation actuelle et passée,
  taux de possession des cartes les plus jouées par format (filtre de dates).
- **Historique de prix** dans la fiche carte : courbe normal + foil (Cardmarket).

### Activer le marché (le plus simple)
Téléchargez directement `prices.db` (déjà construit, mis à jour chaque lundi
par une tâche planifiée) et déposez-le dans `data/`. Sinon, construisez-le :
```
python3 scripts/price_seed.py prices   # télécharge AllPrices.json.gz (~150 Mo), construit prices.db (~2 min)
python3 scripts/price_seed.py cards    # télécharge les extensions MTGJSON : noms + ids Scryfall (~2 min)
```
Puis relancez le serveur Node : la page Marché, les statistiques et la courbe de
prix fonctionnent.

### Tenir prices.db à jour
- **Automatique (app)** : à chaque ouverture de l'app, le serveur intègre les
  prix du jour (AllPricesToday, ~6 Mo, 1 fois/jour max) — granularité
  quotidienne tant que l'app est ouverte. L'ouverture de l'app lance aussi
  un scraping MTGTop8 en arrière-plan (voir « Mise à jour des decks »).
  Chaque tâche peut être passée en **manuel** (Paramètres → « Tâches au
  démarrage ») : elle ne se lance alors plus au démarrage, relancez-la avec
  le bouton du panneau « Mise à jour des prix ».
- **Automatique (cron local, recommandé)** : `python3 scripts/price_seed.py weekly`
  fusionne la fenêtre des 3 derniers mois et **comble tout trou** jusqu'à
  3 mois d'absence. Une exécution par semaine suffit à ne rien perdre :
  ```
  # Linux/macOS (crontab -e) : chaque lundi à 9 h
  0 9 * * 1  cd /chemin/vers/mtg-studio && python3 scripts/price_seed.py weekly
  ```
  Sous Windows : Planificateur de tâches → hebdomadaire, lundi, action
  `python scripts/price_seed.py weekly` dans le dossier de l'app.
- **Important** : MTGJSON ne fournit qu'environ 3 mois de recul initial ;
  les fenêtres du Marché plus larges comparent au plus ancien prix connu,
  et l'historique s'allonge au fil des mises à jour.
- `price_cache/` : téléchargements MTGJSON mis en cache (peut être vidé).
- `prices.db` : historique de prix compact (binaire) ; sauvegardez-le.

## Mise à jour des decks
- **Automatique (app)** : à chaque ouverture de l'app, un scraping des derniers
  tournois MTGTop8 est lancé en arrière-plan (`scripts/scrape_run.py`, crawl plafonné à
  1800 s ; ignoré si un scraping tourne déjà) — désactivable (Paramètres →
  « Tâches au démarrage » → manuel, puis bouton « Lancer le scraping »).
- La tâche planifiée du lundi 9 h (`0 9 * * 1`) met à jour la base SQLite du scraper
  et fusionne les prix (`scripts/price_seed.py weekly`).
- Depuis l'app : Paramètres → panneau « Mise à jour MTGTop8 » → « Lancer le scraping »
  (`scripts/scraper.py phase1` + `scripts/crawl.py 3600`, base `mtgtop8.sqlite`).
  En ligne de commande : `python scripts/scraper.py phase1` puis `python scripts/crawl.py 3600`.
- L'appli lit les decks **à la demande dans la base SQLite** via `/api/decks/search`,
  `/api/decks/deck`, `/api/decks/meta`, `/api/decks/stats`, `/api/decks/playable`,
  `/api/decks/arch`, `/api/decks/topcards` (paginé, recherche FTS5, caches invalidés
  automatiquement quand la base change). Rechargez ensuite la page (Ctrl+F5).
- **Contrôle d'exhaustivité** (outil de dev, non publié dans le client) :
  `python scripts/check_scrape.py [FORMAT] [ANNEE] [--decks] [--max-events N]` compare le site
  à `mtgtop8.sqlite` (events, puis decks did par did avec `--decks`) et écrit
  `check_report.json`. Ex : `python scripts/check_scrape.py PREM 2022 --decks`.
- Le panneau affiche aussi un **tableau formats x années** (année en cours + 4
  précédentes, générées automatiquement) : case verte avec le nombre de decks
  scrapés (lu dans la base via `GET /api/scrape/grid`), ou rouge « Lancer le
  scraping » qui lance `python scripts/scrape_year.py <année> <FORMAT> <s> --recheck` pour cette case.
  Le mode `--recheck` remet d'abord les events du couple à `fetched=0` pour re-lister leurs
  decks : utile après un fix de parsing pour compléter sans doublon (les decks déjà présents
  ne sont pas re-téléchargés). En CLI : `python scripts/scrape_year.py 2022 PREM 3600 --recheck`.

## Sources externes
- Visuels et métadonnées (toutes extensions) : API publique Scryfall, appelée
  directement par le navigateur avec un cache local. **Prix (EUR Cardmarket) :
  `prices.db` uniquement**, jamais Scryfall.

## Mode hors-ligne (sans Internet)
- **Fonctionnent 100 % en local** : collection, classeurs, matchs, stats, tags,
  decks perso ; marché (prix, évolutions, sparklines, valeur collection/sets —
  `prices.db`) ; decks MTGTop8 déjà scrapés + visualiseur complet (les noms sont
  résolus d'abord dans `prices.db` via `/api/cards/meta`, repli Scryfall sinon) ;
  symboles de mana (`assets/icons/mana/` locaux).
- **Inaccessibles hors-ligne** (appellent Internet) :
  - images des cartes **pas encore vues** (CDN `cards.scryfall.io`) — les images
    déjà consultées sont en cache local (`assets/cards/`, gitignoré) et restent
    disponibles hors-ligne ;
  - recherche avancée, autocomplétion, liste des éditions d'une carte, cartes
    similaires (API Scryfall) ;
  - scraping MTGTop8 (nouveaux tournois) et mises à jour de prix
    (`scripts/price_seed.py` → MTGJSON) ;
  - API Cardmarket (MKM) ;
  - téléchargement d'un symbole de mana encore inconnu du set local.
