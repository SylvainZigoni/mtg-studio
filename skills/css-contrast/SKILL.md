---
name: css-contrast
description: "Invoquer dès qu'on modifie une couleur ou un thème (src/app.css, styles scopés des composants .svelte) : auditer les contrastes WCAG (texte >= 4.5:1), éviter blanc-sur-clair / noir-sur-foncé, et ne jamais mettre de couleur en dur hors exceptions documentées."
---

# Maîtrise des contrastes CSS

## Règle d'or
Toute couleur affichée passe par les variables de thème de `src/app.css` (sélecteurs
`html[data-theme="…"]`, thème posé par le store `#lib/stores/theme.js`). **Jamais de couleur en dur**
hors exceptions volontaires et documentées : pastilles `.cond-*` (fixes par design),
bulles de tooltip canvas (`rgba(20,22,30,.92)` + texte `#fff` — fond sombre dans les deux thèmes),
placeholder image carte (`background:#000`).

## Seuils WCAG
- Texte normal : ratio >= **4.5:1**. Texte large (>= 24 px, ou >= 18,66 px gras) : >= 3:1.
- Graphiques / composants d'UI nécessaires : >= 3:1. Les simples séparateurs
  (`--border` entre panneaux) sont décoratifs : tolérés < 3:1.
- Ratio = (L1 + 0.05) / (L2 + 0.05) sur la luminance relative sRGB (calcul dans le script).

## Audit (obligatoire avant de livrer tout changement de couleur)
```
node skills/css-contrast/contrast_audit.cjs
```
Le script parse chaque thème de l'ancien `css/themes.css` (client vanilla supprimé au
cutover 2026-12 — à repointer sur `src/app.css`), calcule les ratios des paires sémantiques
(texte/fond, muted, accent, on-accent, topbar, chip, lettres de mana, icône du switch…)
et scanne les couleurs en dur hors thèmes.
**Toute paire de texte doit sortir OK (>= 4.5).** Nouvelle paire sémantique → l'ajouter
à la liste `PAIRS` du script.

## Pièges (voir aussi `gotchas.md` → « Client »)
1. **Canvas** : `var(--…)` ne résout pas dans `fillStyle`/`strokeStyle`, et une couleur en dur
   (`#fff`, `rgba(255,255,255,…)`) ne suit pas le thème → blanc illisible sur panel clair en
   lightmode. Toujours `getComputedStyle(document.documentElement).getPropertyValue('--…')`.
2. **`<img src="*.svg">`** : un SVG en `fill="currentColor"` servi via `<img>` rend en noir,
   le CSS `color` ne traverse pas. Pour une icône thémée : masque CSS — élément avec
   `background: var(--text)` + `mask-image: url(…)` (ex. `#theme-toggle .ticon` dans `app.css`).
3. **Styles inline dans les templates JS** (`style="color:#…"`) : utiliser `var(--…)`
   (ex. lettres de mana `var(--cW)`…`var(--cG)`, définies par thème dans `themes.css`).
4. **Même variable, fonds différents** : une couleur lisible sur `--panel` peut être illisible
   sur la topbar (dégradé) → variables dédiées par contexte : `--topbar-text`, `--topbar-muted`,
   `--topbar-accent`, `--topbar-ok/warn`, `--chip-bg/text`.
5. **Changer une palette** : modifier les deux blocs `html[data-theme="darkmode"|"lightmode"]`
   de `themes.css` (les thèmes supprimés migrent via `LEGACY_THEMES` dans `js/core/themes.js`),
   mettre à jour le `swatch` dans `THEMES`, puis lancer l'audit.

## Procédure de livraison
1. Éditer `themes.css` / `app.css` / `js/` (couleurs uniquement via `var(--…)`).
2. `node skills/css-contrast/contrast_audit.cjs` → aucune paire texte en FAIL.
3. `node --check` sur chaque JS modifié ; boot sur un port neuf + curl (skill `test-smoke`).
4. Doc dans le même commit (skill `docs-update`) : nouveau piège → `gotchas.md`.
