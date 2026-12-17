/* Rendu markdown des réponses de l'agent IA.
   marked convertit le markdown en HTML, DOMPurify l'assainit avant {@html}
   (le contenu vient du LLM : jamais de HTML brut non filtré). */
import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({ breaks: true, gfm: true });

/** markdown -> HTML assaini (string sûre pour {@html}) */
export function md(text) {
	if (!text) return '';
	const html = marked.parse(String(text), { async: false });
	return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
}
