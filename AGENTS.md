# MTG Studio — instructions pour l'agent

Application web **locale** de collection Magic: The Gathering + méta MTGTop8 2026.
Serveur Node.js en **stdlib uniquement** (`node:http` + `node:sqlite`, Node ≥ 22.5, **pas de dépendances npm dans `server/`**) :
`node server/server.js [port]` (défaut 3000, `npm start` équivalent) → http://localhost:3000
(Ctrl+F5 pour vider le cache). Windows, machine de Sylvain. Projet perso, 100 % local.

Le **client est en SvelteKit** (migration terminée 2026-12, historique dans `MIGRATION-SVELTEKIT.md`) :
les **dépendances npm sont autorisées** pour le client et son outillage (SvelteKit, Vite, adapter-static),
uniquement hors `server/`. Le serveur Node sert le **build statique** (`build/`, produit par `npm run build`).

## Lecture obligatoire avant toute tâche

1. `gotchas.md` — pièges et règles « ne jamais » (à lire en entier).
2. `API.md` — §0 (les 3 bases, quelle source de données pour quoi) puis §2/§3 (endpoints) avant toute fonctionnalité.
3. `MIGRATION-SVELTEKIT.md` — historique du chantier client SvelteKit (architecture, branches `dev-svelte-*`, cutover terminé) : à lire AVANT toute tâche touchant le front.
4. `skills/<nom>/SKILL.md` (index : `skills/README.md`) — invoquer dès que la tâche correspond à la `description` du skill (git, tests, sécurité, SQLite, endpoints, front, pipelines, fins de ligne, doc, release, packaging).

## Règles absolues (ne jamais violer)

- **LF partout** : dépôt et disque en LF (`.gitattributes` `eol=lf`, `core.autocrlf=false`) — modifier les fichiers directement, jamais de réécriture en CRLF (hook pre-commit anti-`\r`).
- **Prix = `prices.db` uniquement** : jamais de prix ni de recherche Marché via Scryfall (Scryfall = métadonnées/recherche avancée uniquement, toujours `game:paper`). Lire `API.md` §0/§3 avant de choisir une source de données.
- **`*.db` jamais servis en HTTP** ; ne jamais lire/éditer les fichiers `.env` ; l'app n'est jamais exposée publiquement.
- **Grepper avant d'écrire** : jamais de fonction ou d'endpoint parallèle à un existant — réutiliser ou généraliser.
- **Lire un fichier avant de l'éditer** ; diff minimal ; ne toucher que ce qui est demandé.
- **Ne pas coder sans informations suffisantes** : si un détail manque et que deviner changerait matériellement le résultat, poser la question avant d'écrire la moindre ligne — jamais d'hypothèses silencieuses ni de code jetable pour « tester une idée ».
- **Le client servi est le build, pas la source** : après toute modification de `src/`, lancer `npm run build` — le serveur Node sert `build/` (SPA, fallback `200.html`), jamais `src/` en prod. En dev, `npm run dev` (:5173) sert `src/` à la volée.
- **Ne jamais tuer un process node à l'aveugle** (`pkill` n'existe pas en Git Bash ; le serveur de l'utilisateur tourne sur :3000) : tester sur un **port neuf**, tuer ciblé par PID (`netstat -ano | findstr :PORT` + `taskkill //PID <pid> //F`).
- **Jamais `2>nul`** (crée un fichier littéral `nul`) ni `/tmp` pour Python sous Windows → utiliser `price_cache/` (gitigné).
- Ne jamais suggérer `python -m http.server` (pas de POST).
- **Dépendances npm** : autorisées uniquement pour le client et son build (SvelteKit/Vite et plugins). `server/` reste en stdlib Node, **zéro dépendance npm** — ne jamais y ajouter de `require`/`import` npm ni y lancer d'outil de build.

## Commandes

| Action | Commande |
|---|---|
| Lancer l'app (prod) | `npm run build` puis `node server/server.js` (ou `npm start`), port 3000 — sert `build/` |
| Dev SvelteKit (client) | `npm run dev` → http://localhost:5173 (proxy Vite `/api` + `/assets` → :3000 ; serveur Node à lancer à côté) |
| Build client | `npm run build` → `build/` (obligatoire après toute modif de `src/` avant prod) |
| Health check | `curl http://localhost:3000/api/health` |
| Tester un changement | `node server/server.js 3999` + `curl` des endpoints touchés, puis kill par PID |
| Syntaxe JS modifié | `node --check <fichier.js>` ; côté Svelte : `npm run check` (svelte-check) |
| Syntaxe Python modifié | `python -m py_compile <fichier.py>` |
| Prix du jour / fusion hebdo | `python scripts/price_seed.py today` / `weekly` (aussi via `POST /api/price/today`) |
| Scrape MTGTop8 | `python scripts/scrape_run.py`, ou `POST /api/scrape` (status : `GET /api/scrape/status`) ; ciblé : `python scripts/scrape_year.py <annee> <FORMAT> [secs] [--recheck]` ou `POST /api/scrape/one` |

## Arborescence

```
MTG Studio/                  racine du dépôt
├── server/                  serveur HTTP (stdlib Node, pas de npm) : server.js, app.js + routes/ controllers/ middleware/ utils/
│   └── utils/agent/         agent IA Mistral : tools.js (outils read/write + handlers SQL bindés),
│                              llm.js (fetch api.mistral.ai, allowlist MISTRAL_BASE), prompt.js, loop.js (ReAct),
│                              validate.js, store.js (tables agent_* + audit_log)
│                              tests/ : batterie e2e (stdlib Node, zéro dépendance) — lancer `node server/utils/agent/tests/run-all.mjs`
│                              (démarre un serveur sur TEST_PORT=3996 par défaut, joue tous les tests, tue le process) ;
│                            Sert aussi le build statique : build/ (SPA, fallback 200.html) + /assets/* depuis la racine
├── src/                     client SvelteKit (routes/ dont agent/, lib/ dont api/agent.js, app.html, app.css) — tout le front est ici
├── static/                  fichiers copiés tels quels dans build/ (favicon.svg)
├── build/                   build statique du client (npm run build, gitigné) — servi par le serveur Node sur :3000
├── assets/                  icônes + cache local des images de cartes (assets/cards/ gitigné) — servi en /assets/*
├── skills/                  skills réutilisables (index dans skills/README.md)
├── data/                    les 3 BDD (jamais servies en HTTP, gitignées) :
│   ├── mtg_data.db          état app (collection, classeurs, matchs, tags, decks perso, réglages MKM) — WAL
│   ├── prices.db            prix Cardmarket + métadonnées cartes + séries temporelles (scripts/price_seed.py / MTGJSON)
│   └── mtgtop8.sqlite       tournois/decks MTGTop8 2026 — exposés via /api/decks/*
├── scripts/                 scripts Python stdlib : price_seed.py (seed/màj prices.db : today, weekly, cards, cardsmeta, prices),
│                            scraper.py + crawl.py + scrape_run.py + scrape_year.py (scraping MTGTop8), check_scrape.py (contrôle lecture seule)
├── API.md                   source de vérité des endpoints + schémas des 3 BDD
├── README-APP.md            mode d'emploi humain (3 niveaux de mise à jour)
├── gotchas.md               pièges du projet — à lire avant toute tâche
└── AGENTS.md                ce fichier
```

## Contexte par zone (AGENTS.md imbriqués)

Vibe charge automatiquement l'AGENTS.md du dossier touché (découverte lazy) :

- `server/AGENTS.md` — serveur : routage, conventions de réponse, caches mtime/WAL, pièges SQLite
- Communs : `API.md` (endpoints + schémas des 3 BDD), `gotchas.md` (pièges, lu avant toute tâche), `skills/` (procédures)

Invariants clés : 3 bases = `mtg_data.db` (état, `SYNC_KEYS`) / `prices.db` (prix + métas) / `mtgtop8.sqlite` (decks) ; prix affichés côté client = `GET /api/prices/last` → `dbPrice()` ; decks servis à la demande via `/api/decks/search|deck|meta|stats|playable|arch|topcards` (`decks.json.gz` abandonné) ; MTGJSON ~3 mois d'historique → `scripts/price_seed.py today` quotidien + `weekly`.

## Git

Base de travail = `developpement` (jamais `main` directement), une branche `dev-<sujet>` par tâche, PR avec CI verte (`smoke`) obligatoire — procédure complète dans le **skill `git-workflow`**. Ne jamais pousser sur `developpement`/`main` sans demande explicite. La migration SvelteKit est terminée : `dev-migrationSvelteKit` a été mergée dans `developpement` (les branches `dev-svelte-*` n'existent plus).

## Avant de livrer (definition of done)

1. `node --check` sur chaque JS modifié (côté Svelte : `npm run check`), `python -m py_compile` sur chaque Python modifié.
2. Boot sur un **port neuf** + `curl` des endpoints touchés (JSON parsé).
3. Skill `test-smoke` ; documentation à jour dans le **même commit** (skill `docs-update` : `README-APP.md` / `API.md` / `AGENTS.md` / `gotchas.md` selon le cas).

## Décisions actées (ne pas rouvrir sans demande)

- **Migration SvelteKit (2026-12-01, terminée en décembre 2026)** : le client est 100 % SvelteKit (`src/`, SPA `ssr=false`, adapter-static fallback `200.html`). Dépendances npm autorisées côté client/build uniquement ; `server/` reste en stdlib Node. Dev : client sur :5173 (proxy Vite `/api` + `/assets` → :3000). Prod : `npm run build` puis le serveur Node sert `build/` sur :3000, un seul process. L'ancien client vanilla (`index.html` + `css/` + `js/`) a été supprimé au cutover (branche `dev-svelte-cutover`) — historique dans `MIGRATION-SVELTEKIT.md`.
- Decks MTGTop8 servis depuis `mtgtop8.sqlite` via `/api/decks` (décision 2026-11-17, remplace `decks.json.gz`).
- L'app reste locale ; pas d'exposition publique.
- Mise à jour hebdo des prix/decks gérée via `scripts/price_seed.py weekly` + Planificateur de tâches Windows (`0 9 * * 1` recommandé).
- Thèmes UI : uniquement `darkmode` (défaut) et `lightmode` (ex « Refreshing Summer fun »), switch dans la topbar (`#theme-toggle` dans `src/routes/+layout.svelte`, icônes `assets/sun.svg` = lightmode / `assets/moon.svg` = darkmode, store `#lib/stores/theme.js`) ; les anciens ids localStorage sont migrés (`refreshing-summer` → `lightmode`, autres → `darkmode`).
- La popup carte unique (`CardInfoModal`) est le seul point d'entrée fiche carte.
- **Agent IA (2026-12, branche `dev-agent-ia`)** : page `/agent` (menu « Agent IA »), chat Mistral en tool-calling. Outils `read` auto, `write` avec confirmation (`agent_pending`) + `audit_log` (undo). Clé API stockée dans `mtg_data.db.agent_settings`, jamais renvoyée en clair (GET masquée), envoyée uniquement à `https://api.mistral.ai` (allowlist `MISTRAL_BASE` — aucune URL du client/LLM). Le LLM ne fait jamais de SQL (handlers bindés dans `server/utils/agent/tools.js`). UX : bouton « Arrêter » (`POST /api/agent/stop`) + barre de progression (`GET /api/agent/progress`, poll 1 s). Voir `API.md` §2 « Agent IA ».
