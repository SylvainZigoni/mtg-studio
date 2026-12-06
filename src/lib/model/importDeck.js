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
		const sec = line.match(/^(sideboard|maybeboard|commandboard|commandzone|command zone|commanders?)\s*:?$/i);
		if (sec) {
			const s = sec[1].toLowerCase().replace(/\s/g, '');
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
			// nettoie les marqueurs Moxfield du n° collecteur : *F* (foil), *E* (etched),
			// étoiles (★ ☆ ⭐ …) — on ne garde que le n° lui-même (ex. « 347★ *F* » -> « 347 »)
			cn = pm[3].replace(/\*[^*]*\*/g, '').replace(/[★☆⭐✦✧✶✷✸✹]/g, '').trim() || null;
		}
		if (!rest) continue;
		const target = board === 'side' ? out.side : board === 'maybe' ? out.maybe : board === 'cmd' ? out.commanders : out.main;
		target.push([rest, qty]);
		if (set) out.arts.push({ name: rest, set, cn });
	}
	return out;
}

/** format Moxfield (ex. "commander", "duel_commander") -> libellé de nos formats perso */
function mapMoxfieldFormat(f) {
	const s = String(f || '').toLowerCase().replace(/[\s-]+/g, '_');
	const map = {
		commander: 'Commander multi',
		edh: 'Commander multi',
		duel_commander: 'Duel Commander',
		duel: 'Duel Commander',
		standard: 'Standard',
		pioneer: 'Pioneer',
		modern: 'Modern',
		legacy: 'Legacy',
		vintage: 'Vintage',
		pauper: 'Pauper',
		peasant: 'Peasant',
		premodern: 'Premodern'
	};
	return map[s] || '';
}

/** lien Moxfield (https://moxfield.com/decks/<slug>) -> deck via le proxy serveur
 *  /api/moxfield/deck (le client ne peut pas appeler api2.moxfield.com : CORS).
 *  Le proxy interroge l'endpoint public /v3/decks/all/<publicId> : réponse avec
 *  boards.<board>.cards = { cle: { quantity, card: { name, scryfall_id, set, cn } } } */
async function fetchMoxfield(url) {
	const raw = String(url || '').trim();
	if (!raw) throw new Error('lien Moxfield invalide');
	const r = await fetch('/api/moxfield/deck?url=' + encodeURIComponent(raw));
	// le proxy renvoie toujours du JSON, mais on ne parse que si c'en est (protection
	// contre un fallback HTML d'un vieux serveur : « JSON.parse: unexpected character »)
	const text = await r.text();
	let j = null;
	if ((r.headers.get('content-type') || '').includes('application/json')) {
		try {
			j = JSON.parse(text);
		} catch {
			j = null;
		}
	}
	if (!j) throw new Error(`réponse non JSON du serveur (HTTP ${r.status}) — serveur à redémarrer ?`);
	if (!r.ok || !j.ok) throw new Error(j.error || `Moxfield répond ${r.status}`);
	const d = j.deck || {};
	const out = {
		name: d.name || null,
		format: mapMoxfieldFormat(d.format),
		main: [],
		side: [],
		maybe: [],
		commanders: [],
		arts: []
	};
	const add = (board, boardName) => {
		const cards = (d.boards && d.boards[boardName] && d.boards[boardName].cards) || {};
		for (const e of Object.values(cards)) {
			const c = e.card || {};
			if (!c.name) continue;
			board.push([c.name, e.quantity || 1]);
			// le scryfall_id Moxfield = l'illustration exacte choisie sur Moxfield (foil comprise)
			if (c.scryfall_id) out.arts.push({ name: c.name, sfid: c.scryfall_id });
			else if (c.set) out.arts.push({ name: c.name, set: String(c.set).toUpperCase(), cn: c.cn || null });
		}
	};
	add(out.main, 'mainboard');
	add(out.side, 'sideboard');
	add(out.maybe, 'maybeboard');
	add(out.commanders, 'commanders');
	return out;
}

export { parseDeckText, fetchMoxfield, mapMoxfieldFormat };
