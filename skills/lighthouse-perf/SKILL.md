---
name: lighthouse-perf
description: "Invoquer dès qu'on travaille sur le score Lighthouse performance (rapport JSON posté, objectif 100) : lancer Lighthouse en local hors dépôt sur un port neuf, lire le JSON (métriques pondérées, coupables CLS/LCP, waterfall, long tasks), appliquer la checklist d'optimisations du boot."
---

# Lighthouse performance — mesure locale et optimisation du boot

## 1. Lancer Lighthouse en local SANS polluer le dépôt

Harnais hors repo (réutiliser s'il existe déjà) :

```bash
npm install --prefix /c/Users/sylzi/lh-run lighthouse --no-fund --no-audit
```

Serveur de test sur port neuf (jamais 3000) + run desktop + kill par PID :

```bash
node server/server.js 3999 &            # puis curl http://localhost:3999/api/health
CHROME_PATH="/c/Program Files/Google/Chrome/Application/chrome.exe" \
  node /c/Users/sylzi/lh-run/node_modules/lighthouse/cli/index.js \
  http://localhost:3999/ --preset=desktop --output=json \
  --output-path=/c/Users/sylzi/lh-run/run.json \
  --chrome-flags="--headless=new --no-sandbox --disable-gpu" \
  --only-categories=performance --quiet
netstat -ano | findstr :3999            # puis taskkill //PID <pid> //F (jamais pkill)
```

Pièges : le CLI LH v13 est **mobile par défaut** (412×823) — pour un run desktop utiliser `--preset=desktop` (`--form-factor=desktop` seul échoue à la validation `screenEmulation.mobile`). Le rapport DevTools de l'utilisateur (UA desktop Mac) correspond au preset desktop.

## 2. Lire le JSON du rapport

Sous Git Bash, `require('/c/...')` échoue → `JSON.parse(fs.readFileSync('run.json','utf8'))` avec chemin relatif.

- **Score perf = moyenne pondérée** : FCP 10, LCP 25, TBT 30, CLS 25, SI 10 (TTI poids 0). 100 affiché = ≥ 99,5 pondéré.
- **Seuils pratiques pour viser le score 1** : LCP ≤ ~0,45 s, TBT ≤ ~90 ms, SI ≤ ~0,6 s, CLS ≈ 0 (≤ ~0,05 donne déjà ≥ 0,98).
- Audits à inspecter :
  - `cls-culprits-insight` → éléments qui shiftent + boundingRect (le total = métrique CLS).
  - `lcp-breakdown-insight` → élément LCP (selector) + `elementRenderDelay` (souvent = boot bloqué sur une grosse réponse).
  - `network-requests` → `networkEndTime`/`transferSize` par requête : identifier ce qui bloque le 1er rendu (ex. `/api/prices/last` 2,5 Mo gzip).
  - `long-tasks` + `mainthread-work-breakdown` → d'où vient le TBT (parse JSON de plusieurs Mo, rendu de 100 lignes…).
  - `errors-in-console`, requêtes en status ≥ 400.
- `runWarnings` « page loaded too slowly… results may be incomplete » = trace tronqué : SI/TBT peuvent paraître artificiellement parfaits (fenêtre courte) — ne pas s'y fier, préférer un run CLI complet.
- Les audits **poids 0** (total-byte-weight, image-delivery-insight, unminified-*, cache-insight) et les catégories a11y/SEO n'entrent pas dans le score perf : ne pas les traiter pour un objectif de score.

## 3. Checklist optimisations du boot (appliquée 2026-11-30, score 0.85 → 1.00)

1. **Le 1er rendu n'attend aucune grosse réponse JSON** : boot = `GET /api/state?keys=…` + 1re page de la vue, puis `await render()`, puis loader masqué. Les gros payloads (ex. `/api/prices/last` ~5 Mo raw / 2,5 Mo gzip pour 111 k cartes) passent en **lazy** : `loadLastPrices()` avec promesse partagée, appelé par les vues qui consomment `dbPrice()` (null-safe tant que la map n'est pas arrivée), `reloadLastPrices()` après mise à jour serveur. Ne jamais remettre un `await loadLastPrices()` dans le boot de `js/main.js`.
2. **Prix de la collection côté serveur** (`e.price` joint depuis prices.db dans `/api/collection`) : pas de `dbPrice()` au 1er rendu.
3. **Images** : variante la plus petite suffisante (vignettes 70×95 → `small` 146×204, pas `normal` 251×680) + **lazy manuel** `IntersectionObserver` rootMargin ~160px (le `loading="lazy"` natif charge ~3 000 px d'avance et plombe le Speed Index).
4. **CLS au boot** : `html{overflow-y:scroll}` (scrollbar réservée, pas de shift horizontal quand le contenu grandit) ; variables CSS qui pilotent la mise en page (`--topbar-h`) mesurées **avant le 1er paint** par un script inline placé juste après l'élément concerné dans `index.html` ; 1re vue attend sa 1re réponse API avant le 1er `innerHTML` (voir gotchas.md « CLS au boot »).
5. **Statiques** : `Cache-Control` différencié + gzip à la volée des textes ≥ 1 Ko (déjà en place — voir gotchas.md « Cache + compression des statiques »).

## 4. Workflow attendu

L'utilisateur poste le JSON Lighthouse après Ctrl+F5 sur :3000 → diagnostiquer avec la §2, corriger avec la §3, revérifier avec un run local §1, documenter dans `gotchas.md` (pièges) dans le même commit.
