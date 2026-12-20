# Plan de continuation — Agent IA (branche `dev-agent-ia`)

Document de reprise du travail depuis une autre machine. Lire d'abord `AGENTS.md`, `gotchas.md`, `API.md` §0/§2/§3 (règles absolues : LF partout, prix = `prices.db` uniquement, `*.db` jamais servis en HTTP, `.env` jamais lus, `server/` en stdlib Node zéro dépendance npm).

## État de la branche

- Branche courante : **`dev-agent-ia`**, **non pushée** (541 commits devant `main`, ne JAMAIS pousser sans demande explicite). Dernier commit : `5261c9b`.
- Derniers commits agent (les plus récents en premier) : `5261c9b` tests dans le dépôt, `0fba562` top8_top_commanders + règle dates, `a00d19a` liens cartes via `[[Nom]]`, `e618e7a` top8_new_commanders, `60606e9` présence archétype + commandants, `85db43c` newCards, `ec8e775` e2e naturels… (liste complète : `git log --oneline main..dev-agent-ia --grep="Agent IA" -i`).
- Working tree propre (vérifier avec `git status`).

## Mise en route (autre machine)

1. `git checkout dev-agent-ia` (récupérer la branche si pas encore fetch : `git fetch origin dev-agent-ia`).
2. Serveur : `node server/server.js` → http://localhost:3000 (build client : `npm run build` après toute modif de `src/`).
3. **Tests agent** : `node server/utils/agent/tests/run-all.mjs` (démarre un serveur sur `TEST_PORT` défaut 3996, joue les 19 fichiers, tue le process). Un seul fichier : `node server/utils/agent/tests/run-all.mjs e2e-natural.mjs`. Ne jamais tuer le port 3000 ; tuer un port de test par PID (`netstat -ano | findstr :3996` + `taskkill //PID <pid> //F`).
4. Tests attendus : tout vert, SAUF `battery-edge.mjs` = 54 PASS / 2 FAIL **acceptés et documentés** (clamp de `limit`, `search_cards{}` vide par design).

## Fait (ne pas refaire)

- 34 outils agent (`server/utils/agent/tools.js`) : collection, matchs, decks perso, top8, prix, `shopping_list`, `new_edition_picks` (deals/avoid/newCards + filtre `type`), `top8_new_commanders`, `top8_top_commanders`.
- Règles prompt clés (`server/utils/agent/prompt.js`) : dates explicites (« en 2024 » → dateFrom/dateTo), présence **au sein de l'archétype** (commandant = 100 % du sien, compté même hors des 99 cartes),fréquence, undo en chaîne, un outil dédié par type de question, anti-hallucination, `[[Nom de carte]]` pour les liens cliquables.
- Front : markdown + symboles mana SVG (`src/lib/markdown.js`), liens cartes UNIQUEMENT via `[[...]]` (`src/routes/agent/+page.svelte`), hover image + clic fiche carte.
- Batterie de tests dans le dépôt : `server/utils/agent/tests/` (voir ci-dessus).

## Reste à faire (par ordre proposé)

1. ~~Tests dans le dépôt~~ FAIT (`5261c9b`).
2. **Nouvelles analyses outillées** (brainstorm initial, à découper brique par brique) :
   - « quelles cartes de ma collection sont les plus jouées en tournoi / ont le plus de valeur » ;
   - « cartes possédées jamais jouées en tournoi » ;
   - « mon deck perso vs la méta » (cartes jouées en top8 que le deck n'a pas) ;
   - évolution d'un archétype dans le temps (présence par fenêtre de dates) ;
   - analyses par artiste (recherche `artist=` déjà dispo dans `search_cards`/`collection_list`).
3. **Hardening continu** : à chaque nouvel outil/prompt, ajouter un scénario dans `e2e-natural.mjs` (question posée sans nommer l'outil + vérif anti-hallucination) et relancer `run-all.mjs` tant qu'un bug apparaît.
4. **Push / PR** vers `developpement` quand demandé (CI verte `smoke` obligatoire, skill `git-workflow`) — ne jamais pousser sans feu vert explicite.

## Méthode actée (leçon des bugs passés)

**Brique par brique** : 1 nouvel outil dédié = 1 petite brique (pas un mega-outil), + 1 règle de routage dans le prompt + 1 scénario e2e sur la question réelle de l'utilisateur, batterie verte, commit. Ne jamais livrer « c'est bon » sans tests.

Pièges déjà rencontrés (voir aussi `gotchas.md`) : troncature des messages tool (budget 20000 car, listes deals/avoid/newCards en tête) ; `since` (sortie édition) ≠ `days` (fenêtre decks) ; `top8_search_decks` a un total tronqué (ne jamais calculer une fréquence dessus) ; un commandant n'est pas dans `deck_cards` ; le LLM invente des types/prix s'ils ne sont pas dans le résultat d'outil (d'où `[[ ]]` et les règles anti-hallucination).
