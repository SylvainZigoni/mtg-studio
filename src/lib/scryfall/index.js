/* scryfall/index.js — portage de js/core/scryfall.js : intégration Scryfall client.
   RÈGLE ABSOLUE : Scryfall = métadonnées/recherche avancée uniquement, toujours game:paper,
   JAMAIS pour les prix (prix = prices.db via /api/prices/last). File de requêtes ~9 req/s,
   caches en localStorage. */
import { norm, LANGS } from '#lib/model/util.js';
import { dbPrice } from '#lib/stores/prices.js';

/* ---- cache local persistant (localStorage) ---- */
function lsGet(k, d) {
	try {
		const r = localStorage.getItem(k);
		return r == null ? d : JSON.parse(r) ?? d;
	} catch {
		return d;
	}
}
function lsSet(k, v) {
	try {
		localStorage.setItem(k, JSON.stringify(v));
	} catch {
		/* quota dépassé : cache perdu, pas grave */
	}
}

const sfCache = lsGet('mtg_sf_cache', {});
const saveCache = () => lsSet('mtg_sf_cache', sfCache);

/* on ne s'intéresse qu'aux cartes PAPIER : game:paper exclut online/digital */
const paper = (q) => (q.includes('game:') ? q : q + ' game:paper');

/* ---- file de requêtes (~9 req/s max) ---- */
let sfQueue = [];
let sfBusy = false;
function sfFetch(url) {
	return new Promise((res, rej) => {
		sfQueue.push({ url, res, rej });
		sfPump();
	});
}
function sfPost(url, body) {
	return new Promise((res, rej) => {
		sfQueue.push({ url, body, res, rej });
		sfPump();
	});
}
async function sfPump() {
	if (sfBusy) return;
	sfBusy = true;
	while (sfQueue.length) {
		const { url, body, res, rej } = sfQueue.shift();
		try {
			let r = null;
			for (let tries = 0; ; tries++) {
				r = await fetch(
					url,
					body
						? { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
						: { headers: { Accept: 'application/json' } }
				);
				if (r.ok) break;
				// rate limit Scryfall (429) : on attend (Retry-After, sinon backoff 1s/2s/3s) puis on réessaie
				if (r.status === 429 && tries < 3) {
					const ra = +(r.headers.get('Retry-After') || 0);
					await new Promise((t) => setTimeout(t, (ra > 0 ? ra : tries + 1) * 1000 + 250));
					continue;
				}
				throw new Error(String(r.status));
			}
			res(await r.json());
		} catch (e) {
			rej(e);
		}
		await new Promise((t) => setTimeout(t, 110));
	}
	sfBusy = false;
}

/* impression « memorabilia » (Art Series ex. amh3 « X // X », un-sets…) : jamais une carte à jouer */
function isMemorabiliaPrint(c) {
	return !!c && (c.set_type === 'memorabilia' || c.set_type === 'funny' || /art series/i.test(c.set_name || ''));
}

/* MTGTop8 écrit « Wear / Tear », Scryfall « Wear // Tear » : variante à réessayer si la recherche échoue */
const splitAlt = (name) => (!name.includes('//') && name.includes(' / ') ? name.replace(/ \/ /g, ' // ') : null);

/* sous-ensemble compact d'une carte Scryfall. MDFC/split : face avant (card_faces[0]). */
function subFromCard(c) {
	const face = c.card_faces && c.card_faces[0];
	return {
		name: c.name,
		set: c.set,
		set_name: c.set_name,
		set_type: c.set_type,
		released_at: c.released_at,
		id: c.id,
		image: c.image_uris ? c.image_uris.normal : face && face.image_uris ? face.image_uris.normal : null,
		image_lg: c.image_uris ? c.image_uris.large : face && face.image_uris ? face.image_uris.large : null,
		art: (c.image_uris && c.image_uris.art_crop) || null,
		eur: c.prices ? c.prices.eur || c.prices.eur_foil : null,
		eur_foil: c.prices ? c.prices.eur_foil : null,
		type_line: (face && face.type_line) || c.type_line,
		mv: face && face.cmc != null ? face.cmc : c.cmc,
		colors: (face && face.colors) || c.colors,
		mana_cost: (face && face.mana_cost) || c.mana_cost || '',
		produced_mana: (face && face.produced_mana) || c.produced_mana || null,
		color_identity: c.color_identity || (face && face.colors) || c.colors || [],
		oracle: c.oracle_text || (c.card_faces || []).map((f) => f.oracle_text).join(' // ') || '',
		rarity: c.rarity,
		scryfall_uri: c.scryfall_uri,
		oracle_id: c.oracle_id,
		reserved: !!c.reserved,
		legalities: c.legalities || {}
	};
}

/** adapte une ligne de prices.db (GET /api/cards/meta) à la forme du cache (subFromCard),
 *  pour résoudre les decks 100 % en local / hors-ligne */
function subFromDbRow(r) {
	let colors = [],
		produced = null,
		legalities = {};
	try {
		colors = String(r.colors || '').split(',').filter(Boolean);
	} catch {
		/* ignore */
	}
	try {
		const pm = String(r.produced_mana || '').split(',').filter(Boolean);
		produced = pm.length ? pm : null;
	} catch {
		/* ignore */
	}
	try {
		const lg = JSON.parse(r.legalities || '{}') || {};
		for (const [k, v] of Object.entries(lg)) legalities[k] = String(v).toLowerCase();
	} catch {
		/* ignore */
	}
	let cid = null;
	try {
		const ci = JSON.parse(r.color_identity || 'null');
		// tableau présent (même vide) = identité connue : une carte incolore a une identité
		// VIDE (ex. Command Tower produit WUBRG mais reste incolore : produced_mana ne compte pas)
		if (Array.isArray(ci)) cid = new Set(ci);
	} catch {
		/* ignore */
	}
	if (!cid) cid = new Set(colors); // repli : couleurs seules, jamais produced_mana
	return {
		name: r.name,
		set: r.set,
		set_name: r.set,
		set_type: 'db',
		released_at: null,
		id: r.scryfall_id,
		image: null,
		image_lg: null,
		art: null,
		eur: null,
		eur_foil: null,
		type_line: r.type_line || '',
		mv: r.cmc,
		colors,
		color_identity: [...cid],
		mana_cost: r.mana_cost ?? null, // NULL préservé : '' reste le coût vide légitime (land, suspend)
		produced_mana: produced,
		oracle: '',
		rarity: r.rarity,
		scryfall_uri: null,
		oracle_id: null,
		reserved: false,
		legalities
	};
}

/** printing le plus ancien, hors Art Series/memorabilia */
async function sfCardByName(name) {
	const k = norm(name);
	if (sfCache[k]) return sfCache[k];
	const alts = [name];
	const alt = splitAlt(name);
	if (alt) alts.push(alt);
	for (const nm of alts) {
		let j;
		try {
			j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper('!"' + nm + '"'))}&unique=prints&order=released&dir=asc&include_extras=true`);
		} catch {
			continue; // 404 Scryfall (ex. « Wear / Tear ») -> on essaie la variante « // »
		}
		const data = (j.data || []).filter((x) => !isMemorabiliaPrint(x));
		const pool = data.length ? data : j.data || [];
		const c = pool.find((x) => x.image_status !== 'missing') || pool[0];
		const sub = c && subFromCard(c);
		if (sub) {
			sfCache[k] = sub;
			if (Object.keys(sfCache).length % 25 === 0) saveCache();
			return sub;
		}
	}
	return null;
}

/** POST /cards/collection (≤ 250 noms/requête) — résout un paquet de noms en 1 requête. */
async function sfNamesBatch(names) {
	const out = new Map();
	const ids = [];
	for (const n of names) {
		ids.push({ name: n });
		const a = splitAlt(n);
		if (a) ids.push({ name: a });
	}
	for (let i = 0; i < ids.length; i += 250) {
		const chunk = ids.slice(i, i + 250);
		let j;
		try {
			j = await sfPost('https://api.scryfall.com/cards/collection', { identifiers: chunk });
		} catch {
			continue;
		}
		for (const c of (j && j.data) || []) {
			if (!c || isMemorabiliaPrint(c) || c.digital) continue;
			const k = norm(c.name);
			const prev = out.get(k);
			if (!prev || (c.image_status !== 'missing' && prev.image_status === 'missing')) out.set(k, c);
		}
	}
	return out;
}

/** autocomplétion : anglais d'abord, puis alias connus, puis recherche par langue d'impression */
async function sfAutocomplete(q) {
	const k = norm(q);
	if (!k) return [];
	const alias = lsGet('mtg_name_alias', {});
	const langs = ['fr', 'de', 'es', 'it', 'pt'];
	let list = [];
	try {
		const j = await sfFetch(`https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(q)}`);
		list = j.data || [];
	} catch {
		/* offline */
	}
	if (list.length) return list;
	const hits = Object.keys(alias).filter((a) => a.includes(k)).map((a) => alias[a]);
	if (hits.length) return [...new Set(hits)];
	for (const lg of langs) {
		try {
			const j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper('lang:' + lg + ' !"' + q + '"'))}&unique=prints&order=released&dir=asc&include_extras=true`);
			if (j.data && j.data.length) {
				const names = [...new Set(j.data.map((c) => c.name))];
				if (names.length) {
					// nom anglais de la même carte (via oracle_id) en 1ʳᵉ position : « foudre » -> « Lightning Bolt »
					let en = null;
					const oid = j.data[0].oracle_id;
					if (oid) {
						try {
							const j2 = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper('oracle_id:' + oid + ' lang:en'))}&unique=prints&order=released&dir=asc`);
							if (j2.data && j2.data.length) en = j2.data[0].name;
						} catch {
							/* on garde le nom étranger */
						}
					}
					const out = [...new Set([en, ...names].filter(Boolean))];
					alias[norm(q)] = out[0];
					lsSet('mtg_name_alias', alias);
					return out;
				}
			}
		} catch {
			/* on essaie la langue suivante */
		}
	}
	return [];
}

/* ---- cache des éditions (prints) par carte (LRU 250 entrées) ---- */
const PRINT_CACHE_KEY = 'mtg_sf_prints';
function getPrintCache() {
	const c = lsGet(PRINT_CACHE_KEY, {});
	return typeof c === 'object' && !Array.isArray(c) ? c : {};
}

/** toutes les éditions d'une carte, triées de la plus ancienne */
async function sfPrints(name) {
	const k = norm(name);
	const cache = getPrintCache();
	if (cache[k]) return cache[k];
	const j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper('!"' + name + '"'))}&unique=prints&order=released&dir=asc&include_extras=true`);
	if (!j.data || !j.data.length) return [];
	const prints = j.data.filter((c) => c.image_status !== 'missing').map((c) => ({
		name: c.name,
		set: c.set,
		set_name: c.set_name,
		cn: c.collector_number,
		released_at: c.released_at,
		image: (c.image_uris && c.image_uris.normal) || (c.card_faces && c.card_faces[0].image_uris && c.card_faces[0].image_uris.normal) || null,
		image_lg: (c.image_uris && c.image_uris.large) || (c.card_faces && c.card_faces[0].image_uris && c.card_faces[0].image_uris.large) || null,
		eur: c.prices ? c.prices.eur : null,
		eur_foil: c.prices ? c.prices.eur_foil : null,
		type_line: c.type_line,
		mv: c.cmc,
		colors: c.colors,
		mana_cost: c.mana_cost || (c.card_faces && c.card_faces[0].mana_cost) || '',
		produced_mana: c.produced_mana || (c.card_faces && c.card_faces[0].produced_mana) || null,
		rarity: c.rarity,
		artist: c.artist,
		oracle_id: c.oracle_id,
		id: c.id,
		scryfall_uri: c.scryfall_uri,
		lang: c.lang,
		printed_name: c.printed_name || null,
		finishes: c.finishes || [],
		reserved: !!c.reserved,
		legalities: c.legalities || {},
		oracle: c.oracle_text || (c.card_faces || []).map((f) => f.oracle_text).join(' // ') || ''
	}));
	if (prints.length) {
		delete cache[k];
		cache[k] = prints;
		const keys = Object.keys(cache);
		if (keys.length > 250) delete cache[keys[0]];
		lsSet(PRINT_CACHE_KEY, cache);
	}
	return prints;
}

/** résolution d'un indice d'édition (import) : print exact d'une carte dans un set donné.
 *  Requête ciblée `set:` d'abord (fiable même pour les basiques qui ont + de 175 prints,
 *  donc absents de la 1ʳᵉ page de sfPrints), repli sur le scan de sfPrints sinon.
 *  -> { id, set, cn } ou null */
async function sfPrintHint(name, set, cn) {
	const wantSet = String(set || '').toUpperCase();
	try {
		const j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper(`!"${name}" set:${wantSet.toLowerCase()}`))}&unique=prints&include_extras=true`);
		const data = j.data || [];
		const hit = (cn && data.find((c) => c.collector_number === cn)) || data.find((c) => c.image_status !== 'missing') || data[0];
		if (hit) return { id: hit.id, set: hit.set.toUpperCase(), cn: hit.collector_number };
	} catch {
		/* set inconnu de Scryfall -> repli ci-dessous */
	}
	const prints = await sfPrints(name);
	const p = prints.find((x) => x.set.toUpperCase() === wantSet && (!cn || x.cn === cn)) || prints.find((x) => x.set.toUpperCase() === wantSet);
	return p ? { id: p.id, set: p.set, cn: p.cn } : null;
}

/* printings d'une carte DANS une édition précise, toutes langues (requête par langue explicite) */
const ALL_LANGS_Q = Object.keys(LANGS).map((l) => `lang:${l}`).join(' or ');
async function sfSetPrints(name, setCode) {
	let j;
	try {
		j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper(`set:${setCode} (${ALL_LANGS_Q}) !"${name}"`))}&unique=prints&include_extras=true`);
	} catch {
		/* repli sans filtre de langue */
	}
	if (!j || !j.data || !j.data.length) {
		try {
			j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper(`set:${setCode} !"${name}"`))}&unique=prints&include_extras=true`);
		} catch {
			/* offline */
		}
	}
	if (!j || !j.data) return [];
	return j.data.filter((c) => c.image_status !== 'missing').map((c) => ({
		name: c.name,
		printed_name: c.printed_name || null,
		set: c.set,
		set_name: c.set_name,
		cn: c.collector_number,
		released_at: c.released_at,
		image: (c.image_uris && c.image_uris.normal) || (c.card_faces && c.card_faces[0].image_uris && c.card_faces[0].image_uris.normal) || null,
		image_lg: (c.image_uris && c.image_uris.large) || (c.card_faces && c.card_faces[0].image_uris && c.card_faces[0].image_uris.large) || null,
		eur: c.prices ? c.prices.eur : null,
		eur_foil: c.prices ? c.prices.eur_foil : null,
		lang: c.lang,
		finishes: c.finishes || [],
		type_line: c.type_line,
		mv: c.cmc,
		colors: c.colors,
		mana_cost: c.mana_cost || (c.card_faces && c.card_faces[0].mana_cost) || '',
		produced_mana: c.produced_mana || (c.card_faces && c.card_faces[0].produced_mana) || null,
		rarity: c.rarity,
		artist: c.artist,
		oracle_id: c.oracle_id,
		id: c.id,
		scryfall_uri: c.scryfall_uri,
		reserved: !!c.reserved,
		legalities: c.legalities || {},
		oracle: c.oracle_text || (c.card_faces || []).map((f) => f.oracle_text).join(' // ') || ''
	}));
}

/** l'édition possédée, sinon la plus ancienne */
async function printFor(entry) {
	const prints = await sfPrints(entry.name);
	return prints.find((p) => p.set === entry.set && (!entry.cn || p.cn === entry.cn)) || prints.find((p) => p.set === entry.set) || prints[0] || null;
}

/** prix de L'édition possédée (foil si foil) — lu dans prices.db via le scryfall_id du print */
function entryPrice(entry, print) {
	if (!print || !print.id) return null;
	return dbPrice(print.id, entry.foil);
}

function sfSearchUrl(q, page, ord) {
	const o = ord ? `&order=${ord.order}&dir=${ord.dir}` : '&order=released&dir=asc';
	return `https://api.scryfall.com/cards/search?q=${encodeURIComponent(paper(q))}${o}&unique=prints&page=${page}&include_extras=true`;
}
async function sfSearch(q, page = 1, ord) {
	return sfFetch(sfSearchUrl(q, page, ord));
}

let SET_ICONS = {};

/** catalogue des extensions (mis en cache localStorage) ; alimente aussi SET_ICONS */
async function sfSets() {
	const k = 'mtg_sf_sets';
	let list = lsGet(k, null);
	if (!list) {
		const j = await sfFetch('https://api.scryfall.com/sets');
		list = j.data.map((s) => ({ code: s.code, name: s.name, released_at: s.released_at, icon: s.icon_svg_uri, card_count: s.card_count, digital: s.digital }));
		lsSet(k, list);
	}
	list.forEach((s) => {
		if (!s.digital) SET_ICONS[s.code] = s.icon;
	});
	return list;
}

/** catalogue des noms d'artistes (autocomplétion), mis en cache local */
async function sfArtists() {
	const k = 'mtg_sf_artists';
	let list = lsGet(k, null);
	if (!list) {
		const j = await sfFetch('https://api.scryfall.com/catalog/artist-names');
		list = (j.data || []).slice().sort((a, b) => a.localeCompare(b));
		lsSet(k, list);
	}
	return list;
}

const setIcon = (code) => SET_ICONS[code] || null;

export { sfFetch, sfPost, sfCardByName, subFromCard, subFromDbRow, sfNamesBatch, isMemorabiliaPrint, splitAlt, sfAutocomplete, getPrintCache, sfPrints, sfPrintHint, sfSetPrints, printFor, entryPrice, sfSearchUrl, sfSearch, sfSets, sfArtists, setIcon, sfCache, saveCache, ALL_LANGS_Q };
