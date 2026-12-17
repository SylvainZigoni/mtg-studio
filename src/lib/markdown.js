/* Rendu markdown des réponses de l'agent IA.
   marked convertit le markdown en HTML, DOMPurify l'assainit avant {@html}
   (le contenu vient du LLM : jamais de HTML brut non filtré).
   Les symboles de mana {U} {2}{W/U}… sont remplacés par les SVG locaux
   /assets/icons/mana/<CODE>.svg (mêmes symboles que ManaCost.svelte). */
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { MANA_FILES, CODE_RE, extraMap } from './model/mana.js';

marked.setOptions({ breaks: true, gfm: true });

/** Remplace {CODE} par <img class="msym" …> hors des blocs <pre>/<code> (déjà assaini en amont). */
function manaImgs(html) {
	return html
		.split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>)/gi)
		.map((part, i) =>
			i % 2 === 1
				? part
				: part.replace(/\{([A-Za-z0-9/]{1,5})\}/g, (m, raw) => {
						const code = String(raw).replace('/', '').toUpperCase(); // {W/U} -> WU (hybride)
						if (!CODE_RE.test(code)) return m;
						const src = MANA_FILES.has(code) ? `/assets/icons/mana/${code}.svg` : extraMap()[code] || null;
						if (!src) return m; // inconnu hors-ligne : on garde le texte {…}
						return `<img class="msym" src="${src}" alt="{${raw}}" title="{${raw}}" />`;
					})
		)
		.join('');
}

/** markdown -> HTML assaini (string sûre pour {@html}) */
export function md(text) {
	if (!text) return '';
	const html = DOMPurify.sanitize(marked.parse(String(text), { async: false }), { USE_PROFILES: { html: true } });
	return manaImgs(html);
}
