---
name: frontend-modules
description: "Invoquer dès qu'on modifie le front SvelteKit (src/ : routes, composants, stores) : cohérence routes/composants, échappement, scoping des sélecteurs, images/drapeaux, prix côté client. (Ancien client vanilla index.html+js/ supprimé au cutover 2026-12 — règles ci-dessous historiques.)"
---

# Règles du client — HISTORIQUE vanilla (js/ supprimé au cutover 2026-12)

> Le client actuel est **SvelteKit** (`src/routes`, `src/lib`) : pas de `index.html`, pas de registry
> R/S, pas d'`innerHTML` (les données sont échappées nativement par Svelte), `npm run build` obligatoire
> après toute modif de `src/` avant prod. Règles toujours applicables : prix = `dbPrice()` via
> `GET /api/prices/last` chargé à la demande (`#lib/stores/prices.js`), jamais au boot.

Règles de l'ancien client vanilla (modules ES), conservées pour mémoire :

1. **`index.html` et `js/` toujours modifiés ensemble** (ordre CSS : `reset.css`, `app.css`,
   `themes.css` ; script `<script type="module" src="js/main.js">`). js récent + index ancien
   = boot bloqué (guard dans `js/main.js`).
2. Nouvelle vue : `js/views/<x>.js` + import dans `js/main.js` + enregistrement dans `R.views`.
   Utiliser le registry `R`/`S` (`js/core/registry.js`) pour éviter les imports circulaires.
3. **Tout `innerHTML` / template HTML : `esc()` sur chaque donnée externe** (`esc()` dans `js/core/util.js`).
4. `$`/`$$` sont des `querySelector` globaux → en cas d'id dupliqué entre vues, scoper au
   conteneur (ex. `$('#modal #newtag')`).
5. Dans un template literal HTML, `// ...` entre balises est rendu dans le DOM → ne jamais en mettre.
6. Canvas : `var(--…)` ne résout pas dans `strokeStyle`/`fillStyle` → `getComputedStyle(document.documentElement).getPropertyValue('--accent')`.
7. Images cartes : URL depuis le `scryfall_id` (`https://cards.scryfall.io/<size>/front/<c1>/<c2>/<uuid>.jpg`, 1 caractère par dossier). Drapeaux : `/assets/icons/flags/<code>.svg` via `langFlagHTML(code)`.
8. Prix affichés côté client : toujours `dbPrice(sfid, foil)` depuis `GET /api/prices/last` chargé **à la demande** (`loadLastPrices()` dans `js/core/pricedb.js`, lazy 1× — JAMAIS au boot, la map fait ~2,5 Mo gzip et plomberait le LCP ; `reloadLastPrices()` après une mise à jour serveur des prix). Repli Scryfall UNIQUEMENT pour la valeur de set si `prices.db` absent.
9. `store.set` (`js/core/store.js`) ne fait `pushState` que si `window.__booted`.
