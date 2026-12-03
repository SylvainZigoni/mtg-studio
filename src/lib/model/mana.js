/* mana.js — portage de js/core/mana.js : symboles de mana servis localement
   (/assets/icons/mana/<CODE>.svg, visuels uniquement — aucun prix).
   Symboles inconnus : téléchargés à la volée depuis svgs.scryfall.io, mis en cache
   (data URL) en localStorage + persistés dans assets/ via POST /api/mana/symbol. */
import { manaSymbol } from '#lib/api/cards.js';
import { getLocal, setLocal } from '#lib/stores/state.js';

/* codes de fichiers présents dans assets/icons/mana/ (voir price_cache/fetch_symbols.py) */
const MANA_FILES = new Set(
	[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map(String)
		.concat(['W', 'U', 'B', 'R', 'G', 'C', 'X', 'Y', 'Z', 'S', 'P', 'E', 'T', 'Q'])
		.concat(['WU', 'UB', 'BR', 'RG', 'GW', 'WP', 'UP', 'BP', 'RP', 'GP', '2W', '2U', '2B', '2R', '2G'])
);
const CODE_RE = /^[A-Z0-9]{1,4}$/;
const EXTRA_KEY = 'mtg_mana_extra';

/** code -> data URL des symboles téléchargés à la volée */
function extraMap() {
	const v = getLocal(EXTRA_KEY, {});
	return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

/** télécharge un SVG de symbole depuis Scryfall, le met en cache + assets/ ; retourne l'URL (data:) ou null */
async function fetchManaSym(code) {
	if (typeof code !== 'string' || !CODE_RE.test(code)) return null;
	const cached = extraMap()[code];
	if (cached) return cached;
	try {
		const r = await fetch(`https://svgs.scryfall.io/card-symbols/${code}.svg`);
		if (!r.ok) return null;
		const svg = (await r.text()).replace(/\r\n?/g, '\n');
		if (!svg.includes('<svg') || svg.length > 20000) return null;
		const url = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
		const m = extraMap();
		m[code] = url;
		setLocal(EXTRA_KEY, m);
		manaSymbol(code, svg).catch(() => {}); // persistance fire-and-forget
		return url;
	} catch {
		return null;
	}
}

/** "{2}{U}{R}" -> ["2","U","R"] */
function manaTokens(cost) {
	return (String(cost || '').match(/\{[^}]+\}/g) || []).map((t) => t.slice(1, -1));
}

/** couleurs des pips d'un coût : {2W} compte W, {2}/{X} comptent incolore, les hybrides comptent chaque couleur */
function costColorCounts(cost) {
	const c = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
	for (const t of manaTokens(cost)) {
		const parts = t.replace('/', '').toUpperCase();
		const cols = [...parts].filter((p) => 'WUBRG'.includes(p));
		if (cols.length) cols.forEach((p) => c[p]++);
		else c.C++;
	}
	return c;
}

export { MANA_FILES, CODE_RE, manaTokens, costColorCounts, fetchManaSym, extraMap };
