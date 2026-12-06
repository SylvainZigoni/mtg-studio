/* importDeck.js — import de decks perso depuis un copier-coller (format Moxfield :
   « 1 Nom de carte (SET) n° » par ligne, sections Sideboard:/Commander:/Maybeboard:)
   ou depuis un lien Moxfield (API publique api2.moxfield.com, lecture seule).
   Si l'édition (SET) est précisée, on garde un indice {name, set, cn} pour choisir
   l'illustration ; sinon le visuel reste la 1ʳᵉ édition (comportement par défaut). */

/** parse un texte copié (liste Moxfield) -> { main, side, maybe, commanders, arts }
 *  chaque board = [[name, qty]…] ; arts = [{name, set, cn}] pour les éditions précisées */
function parseDeckText(text) {
	const out = { name: null, main: [], side: [], maybe: [], commanders: [], arts: [] };
	let board = 'main';
	for (const raw of String(text || '').split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		const sec = line.match(/^(sideboard|maybeboard|commandboard|commandzone|commander)\s*:?$/i);
		if (sec) {
			const s = sec[1].toLowerCase();
			board = s === 'sideboard' ? 'side' : s === 'maybeboard' ? 'maybe' : 'cmd';
			continue;
		}
		const m = line.match(/^(\d+)\s+(.+)$/);
		if (!m) continue; // ligne non reconnue (ex. nom du deck en 1ʳᵉ ligne) : ignorée
		const qty = +m[1];
		let rest = m[2].trim();
		let set = null,
			cn = null;
		const pm = rest.match(/^(.*?)\s*\(([A-Za-z0-9]+)\)\s*(.*)$/);
		if (pm) {
			rest = pm[1].trim();
			set = pm[2].toUpperCase();
			cn = pm[3].trim() || null;
		}
		if (!rest) continue;
		const target = board === 'side' ? out.side : board === 'maybe' ? out.maybe : board === 'cmd' ? out.commanders : out.main;
		target.push([rest, qty]);
		if (set) out.arts.push({ name: rest, set, cn });
	}
	return out;
}

/** lien Moxfield (https://moxfield.com/decks/<slug>) -> deck via l'API publique v2 */
async function fetchMoxfield(url) {
	const slug = String(url || '')
		.trim()
		.split('?')[0]
		.split('/')
		.filter(Boolean)
		.pop();
	if (!slug) throw new Error('lien Moxfield invalide');
	const r = await fetch(`https://api2.moxfield.com/v2/decks/${encodeURIComponent(slug)}`);
	if (!r.ok) throw new Error(`Moxfield répond ${r.status}`);
	const j = await r.json();
	const out = {
		name: j.name || null,
		format: j.format ? String(j.format) : '',
		main: [],
		side: [],
		maybe: [],
		commanders: [],
		arts: []
	};
	const add = (board, obj) => {
		for (const e of Object.values(obj || {})) {
			const name = e.card && e.card.name;
			if (name) board.push([name, e.quantity || 1]);
		}
	};
	add(out.main, j.mainboard);
	add(out.side, j.sideboard);
	add(out.maybe, j.maybeboard);
	add(out.commanders, j.commanders);
	return out;
}

export { parseDeckText, fetchMoxfield };
