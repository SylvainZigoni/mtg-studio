/* util.js — portage de js/core/util.js (sans les helpers DOM $/$$, remplacés par Svelte) */

const FMT_NAMES = { MO: 'Modern', LE: 'Legacy', VI: 'Vintage', PAU: 'Pauper', PREM: 'Premodern', EDH: 'Duel Commander' };

/** Échappe une chaîne pour un template HTML ({@html}). */
const esc = (s) =>
	String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Clé de normalisation d'un nom de carte (cache, comparaisons). */
const norm = (s) =>
	String(s || '')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.replace(/[^a-z0-9 ]/g, '')
		.replace(/ \/\/.*/, '')
		.trim();

/** Formatage prix : 1234.5 -> "1 234,50 €". */
const eur = (v) =>
	v == null
		? '—'
		: parseFloat(v)
				.toFixed(2)
				.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
				.replace('.', ',') + ' €';

const fmtName = (f) => FMT_NAMES[f] || f;

const CONDS = [
	['MT', 'Mint'],
	['NM', 'Near Mint'],
	['EX', 'Excellent'],
	['GD', 'Good'],
	['LP', 'Light Played'],
	['PL', 'Played'],
	['PO', 'Poor']
];
const COND_LABEL = Object.fromEntries(CONDS);
const LANGS = {
	en: 'Anglais',
	fr: 'Français',
	de: 'Allemand',
	es: 'Espagnol',
	it: 'Italien',
	pt: 'Portugais',
	ja: 'Japonais',
	ko: 'Coréen',
	ru: 'Russe',
	zhs: 'Chinois (simplifié)',
	zht: 'Chinois (traditionnel)',
	ph: 'Phyrexian',
	cs: 'Tchèque'
};
const TYPES_LIST = ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Planeswalker', 'Battle'];

/** date ISO 'YYYY-MM-DD' -> 'JJ/MM/AAAA' (affichage à la française) */
const frDate = (iso) => {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
	return m ? `${m[3]}/${m[2]}/${m[1]}` : iso ? String(iso) : '—';
};

/** ordinal de jour proleptique -> ISO 'YYYY-MM-DD' (inverse de ordOf) */
const isoOf = (o) => new Date((o - 719163) * 86400000).toISOString().slice(0, 10);

/** ISO 'YYYY-MM-DD' -> ordinal de jour proleptique (inverse de isoOf) */
const ordOf = (iso) => {
	const p = String(iso).split('-').map(Number);
	return Math.floor(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000) + 719163;
};

export { FMT_NAMES, esc, norm, eur, fmtName, CONDS, COND_LABEL, LANGS, TYPES_LIST, frDate, isoOf, ordOf };
