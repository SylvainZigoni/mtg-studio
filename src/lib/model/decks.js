/* decks.js — portage de js/core/decks.js + js/views/decks.js (partie modèle pur) :
   parseLists, analyzeLists, gatherMeta (résolution des noms de decks : local prices.db
   d'abord via /api/cards/meta, puis repli Scryfall en batch), règles de construction,
   courbes/couleurs pour le visualiseur. */
import { norm } from './util.js';
import { sfCache, saveCache, sfCardByName, sfNamesBatch, subFromCard, subFromDbRow, isMemorabiliaPrint } from '#lib/scryfall/index.js';
import { cardsMeta } from '#lib/api/cards.js';
import { getLocal, setLocal } from '#lib/stores/state.js';
import { costColorCounts } from './mana.js';

/* ---------------- analyse collection <-> decks ---------------- */

/** parse une liste "4x Carte||2x Autre" -> [[name, qty], ...] */
function parseLists(mainStr, sideStr) {
	const parse = (s) =>
		s
			? s.split('||').map((x) => {
					const m = x.match(/^(\d+)x (.+)$/);
					return m ? [m[2], +m[1]] : [x, 1];
				})
			: [];
	return { main: parse(mainStr), side: parse(sideStr) };
}

/** % de cartes possédées. qtyMap = Map(norm -> qté) fournie via /api/collection/qty. */
function analyzeLists(main, side, withSide, qtyMap) {
	const qm = qtyMap || new Map();
	const need = new Map();
	const add = (name, qty) => {
		const k = norm(name);
		const cur = need.get(k) || [name, 0, Math.min(qm.get(k) || 0, qty)];
		cur[1] += qty;
		cur[2] = Math.min(qm.get(k) || 0, cur[1]);
		need.set(k, cur);
	};
	main.forEach(([n, q]) => add(n, q));
	if (withSide) side.forEach(([n, q]) => add(n, q));
	let tot = 0,
		own = 0;
	need.forEach((v) => {
		tot += v[1];
		own += v[2];
	});
	return { need, pct: tot ? own / tot : 1, missingQty: tot - own, qtyMap: qm };
}

/* ---------------- métadonnées des noms de deck (gatherMeta) ---------------- */

function metaOf(name) {
	return sfCache[norm(name)] || null;
}

/** résout les métadonnées des noms d'un deck : LOCAL d'abord (prices.db via /api/cards/meta,
 *  paquets de 100, hors-ligne), puis repli Scryfall en 1 requête batch (POST /cards/collection). */
async function gatherMeta(names) {
	const stale = (n) => {
		const c = sfCache[norm(n)];
		if (!c || c.mana_cost == null || c.set_type == null || c.color_identity == null || isMemorabiliaPrint(c)) return true;
		return c.mana_cost === '' && !/land/i.test(c.type_line || '');
	};
	if (getLocal('mtg_sf_cache_v', 0) < 5) {
		// v5 : color_identity ne contient plus jamais produced_mana (terrains incolores type Command Tower)
		for (const k of Object.keys(sfCache)) delete sfCache[k];
		setLocal('mtg_sf_cache_v', 5);
		saveCache();
	}
	const missing = [...new Set(names)].filter(stale);
	if (!missing.length) return;
	// 1) LOCAL : localHit garde l'id de la 1ère impression même si le batch Scryfall écrase après
	const localHit = new Set();
	for (let i = 0; i < missing.length; i += 100) {
		const chunk = missing.slice(i, i + 100);
		try {
			const j = await cardsMeta(chunk);
			for (const r of j.cards || []) {
				const k = norm(r.req);
				localHit.add(k);
				delete sfCache[k];
				sfCache[k] = subFromDbRow(r);
			}
		} catch {
			/* serveur sans prices.db : on passe au repli Scryfall */
		}
	}
	saveCache();
	// 2) repli Scryfall batch
	const todo = missing.filter(stale);
	if (!todo.length) return;
	let batch = new Map();
	try {
		batch = await sfNamesBatch(todo);
	} catch {
		/* hors-ligne */
	}
	const todo2 = [];
	for (const n of todo) {
		const k = norm(n);
		const c = batch.get(k);
		if (c) {
			const sub = subFromCard(c);
			const prev = sfCache[k];
			if (localHit.has(k) && prev) {
				sfCache[k] = {
					...sub,
					id: prev.id,
					set: prev.set,
					name: prev.name,
					image: prev.image,
					image_lg: prev.image_lg,
					art: prev.art,
					mana_cost: prev.mana_cost ?? sub.mana_cost,
					legalities: prev.legalities && Object.keys(prev.legalities).length ? prev.legalities : sub.legalities,
					produced_mana: prev.produced_mana || sub.produced_mana,
					color_identity: prev.color_identity && prev.color_identity.length ? prev.color_identity : sub.color_identity
				};
			} else {
				delete sfCache[k];
				sfCache[k] = sub;
			}
		} else todo2.push(n);
	}
	saveCache();
	for (const n of todo2) {
		try {
			const k = norm(n);
			const prev = sfCache[k];
			const keepId = localHit.has(k) && prev ? prev.id : null;
			delete sfCache[k];
			saveCache();
			await sfCardByName(n);
			if (keepId && sfCache[k]) sfCache[k].id = keepId;
		} catch {
			/* nom introuvable : ignoré */
		}
	}
}

/* ---------------- visualiseur : groupes, courbes, couleurs ---------------- */

const TYPE_ORDER = ['Land', 'Creature', 'Instant', 'Sorcery', 'Enchantment', 'Artifact', 'Planeswalker', 'Autre'];

function typeBucket(m) {
	const t = (m?.type_line || '').toLowerCase();
	if (t.includes('land')) return 'Land';
	if (t.includes('creature')) return 'Creature';
	if (t.includes('instant')) return 'Instant';
	if (t.includes('sorcery')) return 'Sorcery';
	if (t.includes('enchantment')) return 'Enchantment';
	if (t.includes('artifact')) return 'Artifact';
	if (t.includes('planeswalker')) return 'Planeswalker';
	return 'Autre';
}

function manaCurve(list) {
	const cur = [0, 0, 0, 0, 0, 0, 0, 0];
	for (const [n, q] of list) {
		const m = metaOf(n);
		if (!m) continue;
		if (/land/i.test(m.type_line || '')) continue;
		cur[Math.min(7, m.mv ?? 0)] += q;
	}
	return cur;
}

function costColors(list) {
	const c = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
	for (const [n, q] of list) {
		const m = metaOf(n);
		if (!m) continue;
		if (m.mana_cost) {
			const cc = costColorCounts(m.mana_cost);
			for (const k in c) c[k] += cc[k] * q;
		} else if ((m.colors || []).length) m.colors.forEach((x) => {
			if (c[x] != null) c[x] += q;
		});
		else c.C += q;
	}
	return c;
}

function landProduces(list) {
	const c = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
	for (const [n, q] of list) {
		const m = metaOf(n);
		if (!m || !/land/i.test(m.type_line || '')) continue;
		if (m.produced_mana && m.produced_mana.length) {
			m.produced_mana.forEach((a) => {
				if (c[a] != null) c[a] += q;
			});
			continue;
		}
		const adds = [...(m.oracle || '').matchAll(/Add \{([WUBRGC])\}/gi)].map((x) => x[1].toUpperCase());
		if (!adds.length) {
			if (/any type/i.test(m.oracle || '')) continue;
			c.C += q;
			continue;
		}
		adds.forEach((a) => (c[a] != null ? (c[a] += q) : (c.C += q)));
	}
	return c;
}

/* ---------------- règles de construction ---------------- */

const LEGAL_FMTS = [
	['standard', 'Standard'],
	['pioneer', 'Pioneer'],
	['modern', 'Modern'],
	['legacy', 'Legacy'],
	['vintage', 'Vintage'],
	['pauper', 'Pauper'],
	['premodern', 'Premodern'],
	['duel', 'Duel Commander']
]; // Commander (EDH) volontairement absent (non suivi)

const BASIC_LANDS = new Set(
	[
		'Island', 'Snow-Covered Island', 'Forest', 'Snow-Covered Forest', 'Mountain', 'Snow-Covered Mountain',
		'Swamp', 'Snow-Covered Swamp', 'Plains', 'Snow-Covered Plains', 'Wastes', 'Snow-Covered Wastes'
	].map(norm)
);
const SIXTY_FMTS = new Set(['standard', 'pioneer', 'pauper', 'modern', 'premodern', 'legacy', 'vintage']);

function isBasicLand(n, m) {
	return BASIC_LANDS.has(norm(n)) || (!!m && /basic/i.test(m.type_line || ''));
}

/** identité de couleur d'une carte : JAMAIS de 'C' et JAMAIS produced_mana — une carte
 *  incolore n'a aucune identité (elle peut être dans tous les decks ; ex. Command Tower
 *  produit WUBRG mais reste incolore), contrairement au filtre de recherche « incolore »
 *  (c:C sur les coûts). Source : tableau Scryfall color_identity (autoritaire, même vide) ;
 *  repli : couleurs + symboles de mana de l'oracle, en ne gardant que WUBRG. */
function colorIdentity(m) {
	if (m && Array.isArray(m.color_identity)) return new Set(m.color_identity.filter((c) => 'WUBRG'.includes(c)));
	const s = new Set((m?.colors || []).filter((c) => 'WUBRG'.includes(c)));
	for (const t of (m?.oracle || '').match(/\{[^}]+\}/g) || []) for (const ch of t) if ('WUBRG'.includes(ch)) s.add(ch);
	return s;
}

function canBeCommander(m) {
	const t = (m?.type_line || '').toLowerCase();
	return (/legendary/.test(t) && /creature/.test(t)) || /can be your commander/i.test(m?.oracle || '');
}

/** légalité + règles de construction -> { status, why }. legalities vide = INCONNU, jamais illégal. */
function deckLegalities(main, side) {
	const list = main.concat(side);
	const qty = new Map();
	for (const [n, q] of list) {
		const k = norm(n);
		const e = qty.get(k) || [n, 0];
		e[1] += q;
		qty.set(k, e);
	}
	const mainN = main.reduce((a, [, q]) => a + q, 0);
	const sideN = side.reduce((a, [, q]) => a + q, 0);
	const status = {},
		why = {};
	for (const [fk, fl] of LEGAL_FMTS) {
		let legal = true,
			known = false;
		const reasons = [];
		for (const [n] of list) {
			const lg = metaOf(n)?.legalities;
			if (!lg || !Object.keys(lg).length) continue;
			known = true;
			if (lg[fk] !== 'legal' && lg[fk] !== 'restricted') {
				legal = false;
				reasons.push(`${n} : ${lg[fk] || 'non légal'} en ${fl}`);
				break;
			}
		}
		let construct = true;
		if (SIXTY_FMTS.has(fk)) {
			if (mainN < 60) {
				construct = false;
				reasons.push(`maindeck ${mainN} cartes < 60`);
			}
			if (sideN > 15) {
				construct = false;
				reasons.push(`sideboard ${sideN} cartes > 15`);
			}
			for (const [, [n, q]] of qty) {
				const m = metaOf(n);
				if (q > 4 && !isBasicLand(n, m)) {
					construct = false;
					reasons.push(`${q}x ${n} (max 4)`);
				}
				if (fk === 'vintage' && q > 1 && m?.legalities?.vintage === 'restricted') {
					construct = false;
					reasons.push(`${q}x ${n} (restreint en Vintage : max 1)`);
				}
			}
		} else if (fk === 'duel') {
			if (mainN + sideN !== 100) {
				construct = false;
				reasons.push(`${mainN + sideN} cartes au total (100 requis, commandant inclus)`);
			}
			for (const [, [n, q]] of qty) {
				if (q > 1 && !isBasicLand(n, metaOf(n))) {
					construct = false;
					reasons.push(`${q}x ${n} (singleton)`);
				}
			}
			// commandants = créatures légendaires de la section side (zone commandant) ;
			// repli sur le main si aucune. Partner : l'identité du deck est l'UNION
			// des identités des commandants (Ludevic UR + Yoshimaru W -> WUR).
			let cmds = side.filter(([n]) => canBeCommander(metaOf(n))).map(([n]) => n);
			if (!cmds.length) cmds = main.filter(([n]) => canBeCommander(metaOf(n))).map(([n]) => n);
			if (!cmds.length) {
				construct = false;
				reasons.push('aucun commandant détecté (créature légendaire)');
			} else {
				const id = new Set();
				for (const cn of cmds) for (const c of colorIdentity(metaOf(cn))) id.add(c);
				const bad = list.filter(([n]) => {
					const ci = colorIdentity(metaOf(n));
					return ci.size > 0 && ![...ci].every((c) => id.has(c)); // incolore = toujours OK
				});
				if (bad.length) {
					construct = false;
					const names = bad.map(([n]) => n);
					reasons.push(`hors identité de couleur des commandants (${cmds.join(' + ')}) : ${names.slice(0, 8).join(', ')}${names.length > 8 ? `… (${names.length})` : ''}`);
				}
			}
		}
		status[fk] = !construct ? 'not' : known ? (legal ? 'legal' : 'not') : 'unknown';
		why[fk] = reasons;
	}
	return { status, why };
}

export {
	parseLists, analyzeLists, gatherMeta, metaOf, TYPE_ORDER, typeBucket, manaCurve, costColors, landProduces,
	LEGAL_FMTS, BASIC_LANDS, SIXTY_FMTS, isBasicLand, colorIdentity, canBeCommander, deckLegalities
};
