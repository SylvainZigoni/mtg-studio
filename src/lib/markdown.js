/* Rendu markdown des réponses de l'agent IA.
   marked convertit le markdown en HTML, DOMPurify l'assainit avant {@html}
   (le contenu vient du LLM : jamais de HTML brut non filtré).
   - les symboles de mana {U} {2}{W/U}… sont remplacés par les SVG locaux
     /assets/icons/mana/<CODE>.svg (mêmes symboles que ManaCost.svelte) ;
   - les noms de cartes entourés de [[ ]] par l'agent (ex. [[Lightning Bolt]])
     deviennent des <button class="cardlink"> cliquables (hover + fiche carte). */
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { MANA_FILES, CODE_RE, extraMap } from './model/mana.js';

marked.setOptions({ breaks: true, gfm: true });

/** Remplace {CODE} par <img class="msym" …> dans un segment HTML (hors pre/code). */
function manaImgs(part) {
	return part.replace(/\{([A-Za-z0-9/]{1,5})\}/g, (m, raw) => {
		const code = String(raw).replace('/', '').toUpperCase(); // {W/U} -> WU (hybride)
		if (!CODE_RE.test(code)) return m;
		const src = MANA_FILES.has(code) ? `/assets/icons/mana/${code}.svg` : extraMap()[code] || null;
		if (!src) return m; // inconnu hors-ligne : on garde le texte {…}
		return `<img class="msym" src="${src}" alt="{${raw}}" title="{${raw}}" />`;
	});
}

/** [[Nom de carte]] -> <button class="cardlink">Nom</button> (le nom est déjà assaini). */
function cardLinks(part) {
	let out = '';
	let rest = part;
	for (;;) {
		const a = rest.indexOf('[[');
		if (a < 0) return out + rest;
		const b = rest.indexOf(']]', a + 2);
		if (b < 0) return out + rest;
		const name = rest.slice(a + 2, b);
		if (!name.trim() || name.includes('<') || name.includes('\n')) {
			// pas un nom de carte : on laisse tel quel
			out += rest.slice(0, b + 2);
			rest = rest.slice(b + 2);
			continue;
		}
		out += rest.slice(0, a) + '<button type="button" class="cardlink">' + name + '</button>';
		rest = rest.slice(b + 2);
	}
}

/** markdown -> HTML assaini (string sûre pour {@html}) */
export function md(text) {
	if (!text) return '';
	const html = DOMPurify.sanitize(marked.parse(String(text), { async: false }), { USE_PROFILES: { html: true } });
	// hors des blocs <pre>/<code> : symboles de mana + liens cartes [[...]]
	return html
		.split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>)/gi)
		.map((part, i) => (i % 2 === 1 ? part : cardLinks(manaImgs(part))))
		.join('');
}
