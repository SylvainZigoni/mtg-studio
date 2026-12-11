<script>
	/* Vue Cartes & Extensions (browse) — portage de js/views/browse.js, branche 9.3.
	   Deux modes en onglets (la sidebar Svelte n'a qu'une entrée /browse) : « Par extension »
	   (tableau complétion/valorisation) et « Recherche avancée » (requête Scryfall + filtres),
	   plus le détail d'une extension (set:<code> fixé). Prix = prices.db uniquement (dbPrice) ;
	   valeur des extensions = /api/setvalues (dernier prix connu de prices.db, à l'arrivée sur l'onglet).
	   Clic carte -> popup fiche via showCardInfo(name, {set, cn}). */
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { sfFetch, sfAutocomplete, sfSearch, sfSets, ALL_LANGS_Q } from '#lib/scryfall/index.js';
	import { collStats, collQtyPairs, collOwnedTerms, collAdd, collPatch, collEntriesOf, collEntriesPairs } from '#lib/api/collection.js';
	import { dbPrice, loadLastPrices } from '#lib/stores/prices.js';
	import { getLocal, setLocal } from '#lib/stores/state.js';
	import { showCardInfo } from '#lib/stores/cardinfo.js';
	import { norm, eur, frDate } from '#lib/model/util.js';
	import PriceRange from '#lib/components/PriceRange.svelte';
	import ColorFilter from '#lib/components/ColorFilter.svelte';
	import TypeFilter from '#lib/components/TypeFilter.svelte';
	import CmcFilter from '#lib/components/CmcFilter.svelte';
	import ArtistInput from '#lib/components/ArtistInput.svelte';
	import CardThumb from '#lib/components/CardThumb.svelte';
	import BulkAddRow from '#lib/components/BulkAddRow.svelte';

	// mode et extension courante sont lus DANS l'URL : la sidebar a deux entrées
	// (/browse et /browse?mode=search) et le détail d'une extension ajoute &set=code.
	// Le composant n'est PAS remonté entre ces URLs (même route) : dériver depuis
	// page.url rend la navigation sidebar fiable (sinon « Extensions » ne chargeait
	// rien après être passé par « Recherche avancée »).
	const mode = $derived(page.url.searchParams.get('mode') === 'search' ? 'search' : 'sets'); // 'sets' | 'search'
	const curSet = $derived(page.url.searchParams.get('set') || null); // code de l'extension en détail
	let setsLoaded = false; // liste des extensions chargée (filtre « Extension » de la recherche avancée)
	let setsFullLoaded = false; // + stats collection et valorisations (onglet « Par extension »)

	/* charge la liste des extensions dès l'affichage d'un onglet : la recherche avancée en a besoin
	   pour son filtre « Extension » (sinon le select reste bloqué sur « toutes » en arrivée directe) ;
	   les stats/valorisations ne sont chargées que sur l'onglet « Par extension » */
	$effect(() => {
		if (mode === 'sets' && !curSet) {
			if (!setsFullLoaded) {
				setsFullLoaded = true;
				setsLoaded = true;
				loadSets(); // liste + stats/valorisations
			}
		} else if (!setsLoaded) {
			setsLoaded = true;
			loadSetList(); // recherche avancée / détail d'extension : la liste suffit
		}
	});

	/* changement d'extension via l'URL (détail) -> nouvelle recherche scoping set: */
	let lastSet = null;
	$effect(() => {
		if (curSet !== lastSet) {
			lastSet = curSet;
			if (curSet) {
				pageN = 1;
				doSearch();
			}
		}
	});

	/* recherche lancée depuis le champ du menu burger : l'URL porte card (nom exact de carte),
	   artist (artiste) ou q (requête libre) — la recherche avancée se peuple et s'exécute */
	let lastNavKey = null;
	$effect(() => {
		if (mode !== 'search' || curSet) return;
		const card = page.url.searchParams.get('card');
		const artist = page.url.searchParams.get('artist');
		const q = page.url.searchParams.get('q');
		const key = `${card}\u0001${artist}\u0001${q}`;
		if (key === lastNavKey) return;
		lastNavKey = key;
		if (card) {
			query = `!"${card}"`; // nom exact retenu par l'autocomplétion : toutes ses impressions
			advF.artist = ''; // nouvelle recherche depuis le menu burger : on efface la précédente
			pageN = 1;
			doSearch();
		} else if (artist) {
			query = '';
			advF.artist = artist;
			pageN = 1;
			doSearch();
		} else if (q) {
			query = q;
			advF.artist = '';
			pageN = 1;
			doSearch();
		}
	});

	let pageN = $state(1);
	let query = $state('');
	let advF = $state({ colors: [], types: [], cmc: '', pmin: '', pmax: '', set: '', artist: '', reserved: false, owned: false });
	let advSort = $state('');
	let last = $state(null); // { data, total, q }
	let ownMap = $state(new Map()); // norm(name)|set -> qty possédée (page courante)
	let ownedLocal = $state(false); // repli filtre « collection » local si > 200 termes
	let searching = $state(false);
	let searchMsg = $state('');

	/* mode « Ajout en masse » : toutes les pages de résultats sont chargées et chaque
	   impression est affichée en ligne éditable (composant BulkAddRow) */
	let bulkMode = $state(false);
	let bulkRows = $state([]);
	let bulkLangs = $state(new Map()); // set|norm(name) -> [langs] : toutes les langues imprimées de l'édition
	let bulkEntries = $state(new Map()); // ownKey(name|set|cn) -> entrées collection de cette impression
	let uidSeq = 0;
	const BULK_MAX = 10000; // plafond de sécurité : toutes les pages, mais pas au-delà

	/* onglet extensions */
	let sets = $state([]);
	let owned = $state({}); // CODE -> {distinct, qty, value} (via /api/collection/stats)
	let setFilter = $state('');
	let setSortKey = $state('date');
	let setSortDir = $state(-1);
	let setValsAll = $state(null); // code -> valeur totale du set (stream /api/setvalues, maj au fur et à mesure)
	let setValsAt = $state(null); // date de fin du dernier /api/setvalues
	let setValsLoading = $state(false);
	let loadingSets = $state(true);

	let prRef = $state(null); // PriceRange (setPriceBounds)

	/* autocomplétion du nom de carte (l'artiste a son composant partagé ArtistInput) */
	let qSugg = $state([]);
	let qSuggOpen = $state(false);
	let qt = null;

	/* tri local (prix/val/type) : plafond de résultats pour lequel on récupère toutes les
	   pages Scryfall et on trie globalement côté client (sinon l'ordre casserait entre pages) */
	const LOCAL_SORT_MAX = 3500;

	const ADV_SORTS = [
		['', 'Par défaut (Scryfall)'],
		['name-asc', 'Nom A → Z'],
		['name-desc', 'Nom Z → A'],
		['date-asc', "Date d'impression ↑"],
		['date-desc', "Date d'impression ↓"],
		['set-asc', "Nom d'édition A → Z"],
		['set-desc', "Nom d'édition Z → A"],
		['price-asc', 'Prix croissant'],
		['price-desc', 'Prix décroissant'],
		['val-asc', 'Valeur dans la collection ↑'],
		['val-desc', 'Valeur dans la collection ↓'],
		['type', 'Type de carte'],
		['cmc-asc', 'Coût de mana ↑'],
		['cmc-desc', 'Coût de mana ↓']
	];
	/* ---------- recherche avancée ---------- */

	function buildAdvQuery(nameQ) {
		const q = [];
		if (nameQ) q.push(`!"${nameQ}"`);
		else if (query.trim()) q.push(`(${query.trim()})`);
		if (advF.artist.trim()) q.push(`a:"${advF.artist.trim().replace(/"/g, '')}"`);
		if (advF.colors.length) q.push(`(c:${advF.colors.join(' or c:')})`);
		if (advF.types.length) q.push(`(t:${advF.types.join(' or t:')})`);
		if (advF.cmc !== '') q.push(advF.cmc === '7+' ? 'mv>=7' : `mv=${advF.cmc}`);
		if (curSet) q.push(`set:${curSet}`); // détail d'extension : l'extension courante est fixée
		else if (advF.set) q.push(`set:${advF.set}`);
		if (advF.reserved) q.push('is:reserved');
		// filtre prix pmin/pmax : appliqué LOCALEMENT via dbPrice() (prices.db), jamais envoyé à Scryfall
		return q.length ? q.join(' ') : '';
	}

	/* tri délégué à Scryfall (correct entre les pages) quand le mode le permet ;
	   price/type/val -> tri local via dbPrice / collection (jamais Scryfall pour le prix) */
	function advSortOrder() {
		if (!advSort) return null;
		const dir = advSort.endsWith('-desc') ? 'desc' : 'asc';
		const base = advSort.replace(/-(asc|desc)$/, '');
		const map = { name: 'name', date: 'released', set: 'set', cmc: 'cmc' };
		return map[base] ? { order: map[base], dir } : null;
	}

	const advCardPrice = (c) => dbPrice(c && c.id, false);
	/* clé de quantité possédée = nom|set|n° : deux impressions d'une même édition
	   (ex. SOS 80 et SOS 324) ne partagent pas leur badge ×N */
	const ownKey = (c) => norm(c.name) + '|' + (c.set || '') + '|' + (c.collector_number || '');
	const advCardVal = (c) => {
		const p = advCardPrice(c);
		if (p == null) return null;
		return p * (ownMap.get(ownKey(c)) || 0);
	};

	function sortCards(cards, m) {
		if (!m) return cards;
		const dir = m.endsWith('-desc') ? -1 : 1;
		const base = m.replace(/-(asc|desc)$/, '');
		const keyFns = {
			name: (c) => (c.name || '').toLowerCase(),
			date: (c) => c.released_at || null,
			set: (c) => (c.set_name || '').toLowerCase(),
			price: advCardPrice,
			val: advCardVal,
			type: (c) => (c.type_line || '').toLowerCase(),
			cmc: (c) => c.cmc ?? null
		};
		const kf = keyFns[base] || keyFns.name;
		return cards.slice().sort((a, b) => {
			const ka = kf(a);
			const kb = kf(b);
			if (ka == null && kb == null) return 0;
			if (ka == null) return 1; // valeurs inconnues toujours en dernier
			if (kb == null) return -1;
			const r = typeof ka === 'number' ? ka - kb : String(ka).localeCompare(String(kb));
			if (r !== 0) return r * dir;
			return String(a.name).localeCompare(String(b.name));
		});
	}

	async function doSearch() {
		searching = true;
		searchMsg = '';
		last = null;
		await loadLastPrices(); // filtre/tri prix via dbPrice (noop si déjà chargé) — atteinte aussi depuis l'onglet extensions
		let q = buildAdvQuery();
		// requête libre sans opérateur : si l'autocomplétion anglaise ne trouve rien, on résout
		// un éventuel nom localisé (Foudre -> Lightning Bolt) et on recherche toutes ses impressions
		const raw = query.trim();
		if (raw && !/[:()"<>=\-]/.test(raw)) {
			try {
				const ja = await sfFetch(`https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(raw)}`);
				if (!(ja.data && ja.data.length)) {
					let names = [];
					// !"nom" ne matche les noms imprimés étrangers (printed_name) qu'avec un filtre
					// de langue explicite, d'où le (lang:en or lang:fr or …) = ALL_LANGS_Q
					const j = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent('!"' + raw + '" (' + ALL_LANGS_Q + ')')}&unique=prints&include_extras=true`);
					if (j.data && j.data.length) names = [...new Set(j.data.map((c) => c.name))];
					if (!names.length) names = await sfAutocomplete(raw);
					if (names.length) {
						const exact = names.find((n) => norm(n) === norm(raw)) || names.find((n) => !n.includes('//')) || names[0];
						const alias = getLocal('mtg_name_alias', {});
						alias[norm(raw)] = exact;
						setLocal('mtg_name_alias', alias);
						q = buildAdvQuery(exact);
					}
				}
			} catch {
				/* ignore */
			}
		}
		if (!q) q = '*';
		ownedLocal = false;
		if (advF.owned) {
			// un terme par (carte, édition) possédée : !"nom" set:code — servis par /api/collection/ownedterms
			const ot = await collOwnedTerms(200);
			if (!ot.total) {
				searching = false;
				searchMsg = 'Votre collection est vide : aucun résultat possible avec « Dans ma collection ».';
				return;
			}
			if (ot.total > ot.terms.length) ownedLocal = true; // repli : filtre local par page (URL trop longue)
			else q = q === '*' ? `(${ot.terms.join(' or ')})` : `(${q}) (${ot.terms.join(' or ')})`;
		}
		/* exécute la requête Scryfall : page courante, ou TOUTES les pages en mode masse / tri local.
		   Tri Scryfall délégué = correct sur toutes les pages ; tri LOCAL (prix/val/type via
		   dbPrice/collection, jamais Scryfall) : toutes les pages (plafonné) pour trier GLOBALEMENT
		   côté client — sinon l'ordre casserait entre les pages. */
		async function runQuery(q) {
			const j = await sfSearch(q, bulkMode ? 1 : pageN, advSortOrder());
			const total = j.total_cards || 0;
			let data = j.data || [];
			let all = false;
			let truncated = false;
			if (bulkMode || (advSort && !advSortOrder())) {
				all = true;
				const cap = bulkMode ? BULK_MAX : LOCAL_SORT_MAX;
				const pages = Math.min(Math.ceil(total / 175), Math.ceil(cap / 175));
				truncated = total > cap;
				const rest = await Promise.all(
					Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2).map((p) =>
						sfSearch(q, p, null)
							.then((r) => r.data || [])
							.catch(() => [])
					)
				);
				data = [...data, ...rest.flat()];
			}
			return { data, total, all, truncated };
		}
		let res = null;
		let err = null;
		try {
			res = await runQuery(q);
		} catch (e) {
			err = e;
			// repli nom localisé : la recherche libre 404 (ex. « ombre nantuko » sans valider
			// l'autocomplétion — la recherche libre Scryfall ne matche pas les noms imprimés
			// étrangers) -> on résout !"nom" (qui matche aussi les printed_name) et on réessaie
			if (String(e && e.message) === '404' && raw && !/[:()"<>=\-]/.test(raw)) {
				try {
					// !"nom" + filtre de langues : matche aussi les noms imprimés étrangers (ex. « ombre nantuko »)
					const j2 = await sfFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent('!"' + raw + '" (' + ALL_LANGS_Q + ')')}&unique=prints&include_extras=true`);
					let names = [];
					if (j2.data && j2.data.length) names = [...new Set(j2.data.map((c) => c.name))];
					if (!names.length) names = await sfAutocomplete(raw);
					if (names.length) {
						const exact = names.find((n) => norm(n) === norm(raw)) || names.find((n) => !n.includes('//')) || names[0];
						const alias = getLocal('mtg_name_alias', {});
						alias[norm(raw)] = exact;
						setLocal('mtg_name_alias', alias);
						q = buildAdvQuery(exact);
						res = await runQuery(q);
						err = null;
					}
				} catch (e2) {
					err = e2;
				}
			}
		}
		if (!res) {
			// ApiError porte le path appelé : utile pour repérer un serveur non redémarré (vieille route)
			const detail = err && err.message ? (err.path ? `${err.message} (${err.path})` : err.message) : String(err);
			searchMsg = `Aucun résultat ou erreur (${detail} — vérifiez la requête : "${q}")`;
			searching = false;
			return;
		}
		try {
			last = { ...res, q };
			// resserre la jauge de prix sur les résultats (prix prices.db, jamais Scryfall)
			const ps = last.data.map((c) => dbPrice(c.id, false)).filter((v) => v != null && v > 0);
			if (ps.length && prRef) prRef.setPriceBounds(Math.min(...ps), Math.max(...ps));
			const qs = await collQtyPairs(last.data.map((c) => ({ name: c.name, set: c.set, cn: c.collector_number })));
			ownMap = new Map(last.data.map((c, i) => [ownKey(c), qs[i] || 0]));
			if (bulkMode) {
				// entrées existantes par impression : une ligne par itération réelle de la collection
				const es = await collEntriesPairs(last.data.map((c) => ({ name: c.name, set: c.set, cn: c.collector_number })));
				const m = new Map();
				last.data.forEach((c, i) => {
					if (es[i] && es[i].length) m.set(ownKey(c), es[i]);
				});
				bulkEntries = m;
			} else bulkEntries = new Map();
		} catch (e) {
			const detail = e && e.message ? (e.path ? `${e.message} (${e.path})` : e.message) : String(e);
			searchMsg = `Aucun résultat ou erreur (${detail} — requête : "${q}")`;
		}
		searching = false;
	}

	/* page courante : filtre « collection » local + filtre prix local + tri local si mode non Scryfall */
	/* filtres locaux + tri local sur toutes les données récupérées */
	const filtered = $derived.by(() => {
		if (!last) return [];
		let cards = last.data.slice();
		if (advF.owned && ownedLocal) cards = cards.filter((c) => (ownMap.get(ownKey(c)) || 0) > 0);
		if (advF.pmin !== '') cards = cards.filter((c) => (dbPrice(c.id, false) ?? Infinity) >= +advF.pmin);
		if (advF.pmax !== '') cards = cards.filter((c) => (dbPrice(c.id, false) ?? 0) <= +advF.pmax);
		if (advSort && !advSortOrder()) cards = sortCards(cards, advSort);
		return cards;
	});
	/* si tri local global (last.all) : la page courante est un simple slice, pas de re-requête */
	const viewCards = $derived(bulkMode ? filtered : last?.all ? filtered.slice((pageN - 1) * 175, pageN * 175) : filtered);
	const totalPages = $derived(!last || bulkMode ? 1 : last.all ? Math.max(1, Math.ceil(filtered.length / 175)) : Math.max(1, Math.ceil(last.total / 175)));

	function gotoPage(p) {
		pageN = p;
		if (last?.all) return;
		doSearch();
	}

	/* ---------- mode « Ajout en masse » ---------- */

	function newBulkRow(c) {
		return { uid: ++uidSeq, c, lang: c.lang || 'en', cond: 'NM', foil: false, signed: false, qty: 0 };
	}
	/* rebuild des lignes quand les résultats changent (recherche/filtres/mode) — les saisies
	   de l'utilisateur (qty, foil, langue…) vivent dans les objets row et ne sont pas touchées */
	/* une ligne par itération RÉELLE de la collection (entrée pré-remplie : langue/état/foil/signée/qty),
	   et pour les impressions non possédées une ligne par défaut par (édition, n°) */
	$effect(() => {
		if (!bulkMode) return;
		const rows = [];
		for (const c of filtered) {
			const es = bulkEntries.get(ownKey(c));
			if (es && es.length) {
				for (const e of es)
					rows.push({ uid: ++uidSeq, c, lang: e.lang || c.lang || 'en', cond: e.cond || 'NM', foil: !!e.foil, signed: !!e.signed, qty: +e.qty || 0, entryId: e.id });
			} else rows.push(newBulkRow(c));
		}
		bulkRows = rows;
	});
	/* Langues de chaque édition présente dans les résultats : Scryfall `unique=prints` ne renvoie
	   qu'UNE langue par impression (l'anglais quand plusieurs langues partagent le n° collector,
	   ex. Odyssey) — il faut le filtre explicite (lang:en or lang:fr or …) pour avoir toutes les
	   langues imprimées de l'édition (même astuce que sfSetPrints dans la fiche carte). */
	$effect(() => {
		if (!bulkMode || !last) {
			bulkLangs = new Map();
			return;
		}
		const setCodes = [...new Set(last.data.map((c) => c.set).filter(Boolean))].slice(0, 10);
		let cancelled = false;
		bulkLangs = new Map();
		if (!setCodes.length) return;
		(async () => {
			const m = new Map();
			for (const s of setCodes) {
				const q = `set:${s} (${ALL_LANGS_Q})`;
				try {
					const j0 = await sfSearch(q, 1, null);
					const pages = Math.min(Math.ceil((j0.total_cards || 0) / 175), 60);
					const rest = await Promise.all(
						Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2).map((p) =>
							sfSearch(q, p, null)
								.then((r) => r.data || [])
								.catch(() => [])
						)
					);
					for (const c of [...(j0.data || []), ...rest.flat()]) {
						const k = s + '|' + norm(c.name);
						if (!m.has(k)) m.set(k, new Set());
						m.get(k).add(c.lang || 'en');
					}
				} catch {
					/* set illisible : repli sur cardLangs (langue de l'impression) */
				}
				if (cancelled) return;
				bulkLangs = new Map([...m].map(([k, v]) => [k, [...v]]));
			}
		})();
		return () => {
			cancelled = true;
		};
	});
	function toggleBulk() {
		bulkMode = !bulkMode;
		pageN = 1;
		doSearch();
	}
	/* +/− optimistes : le compteur change IMMÉDIATEMENT, les requêtes partent en file
	   sérialisée par ligne en arrière-plan (chaque save serveur fait un snapshot complet
	   de state ~12 Mo — bloquer l'UI dessus rendait le clic très lent).
	   + = POST /api/collection/entry (fusion qty += côté serveur) ;
	   − = patch qty-1 de l'entrée de même clé (peut retirer un exemplaire préexistant) */
	const bulkQueues = new Map(); // uid -> Promise
	function bulkDelta(row, d) {
		if (d > 0) row.qty += 1;
		else if (row.qty > 0) row.qty -= 1;
		const prev = bulkQueues.get(row.uid) || Promise.resolve();
		bulkQueues.set(
			row.uid,
			prev.catch(() => {}).then(() => bulkDeltaSend(row, d))
		);
	}
	async function bulkDeltaSend(row, d) {
		const c = row.c;
		try {
			if (d > 0) {
				await collAdd({ name: c.name, set: c.set, cn: c.collector_number, foil: row.foil, signed: row.signed, cond: row.cond, lang: row.lang, qty: 1 });
			} else {
				const j = await collEntriesOf(c.name, c.set, c.collector_number);
				const e = (j.entries || []).find(
					(x) => !!x.foil === !!row.foil && !!x.signed === !!row.signed && (x.cond || 'NM') === row.cond && (x.lang || 'en') === row.lang
				);
				if (e && (+e.qty || 0) > 0) await collPatch(e.id, { qty: +e.qty - 1 });
			}
			// met à jour le badge « possédée » localement (évite un rechargement ownMap par delta)
			const k = ownKey(c);
			ownMap.set(k, Math.max(0, (ownMap.get(k) || 0) + d));
			ownMap = new Map(ownMap);
		} catch {
			/* échec réseau : la saisie locale reste affichée telle quelle */
		}
	}
	/* édition des champs d'une ligne reliée à une entrée existante (entryId) : on patch
	   immédiatement (lang/cond/foil/signed). Sur une ligne par défaut (pas d'entrée), rien
	   à patcher : le prochain + créera l'entrée avec ces valeurs. */
	async function bulkPatchFields(row) {
		if (!row.entryId) return;
		try {
			const r = await collPatch(row.entryId, { lang: row.lang, cond: row.cond, foil: !!row.foil, signed: !!row.signed });
			if (r && r.merged) row.entryId = null; // entrée fusionnée dans une autre (collision de clé)
		} catch {
			row.entryId = null; // 404 si l'entrée a disparu entre-temps : la ligne redevient une saisie libre
		}
	}
	/* copie de la ligne, insérée juste en dessous : mêmes langue/état/foil/signée, MAIS
	   entryId null et qty 0 — la copie est une NOUVELLE itération pas encore en collection :
	   sinon le patch des champs (changer la langue en FR) toucherait l'entrée de la ligne
	   d'origine. Le prochain + créera l'entrée via collAdd (fusion sur la clé courante). */
	function bulkCopy(row) {
		const i = bulkRows.indexOf(row);
		if (i < 0) return;
		bulkRows.splice(i + 1, 0, { ...row, uid: ++uidSeq, qty: 0, entryId: null });
	}
	const cardLangs = $derived.by(() => {
		const m = {};
		for (const c of viewCards) {
			const k2 = c.set + '|' + norm(c.name);
			(m[k2] = m[k2] || new Set()).add(c.lang);
		}
		return m;
	});

	function goSearch() {
		pageN = 1;
		doSearch();
	}
	function onQInput() {
		clearTimeout(qt);
		const q = query.trim();
		if (q.length < 2) {
			qSuggOpen = false;
			return;
		}
		qt = setTimeout(async () => {
			try {
				qSugg = await sfAutocomplete(q);
			} catch {
				qSugg = [];
			}
			qSuggOpen = qSugg.length > 0;
		}, 280);
	}
	function pickQSugg(n) {
		query = n;
		qSuggOpen = false;
		goSearch();
	}
	function resetFilters() {
		advF = { colors: [], types: [], cmc: '', pmin: '', pmax: '', set: '', artist: '', reserved: false, owned: false };
		pageN = 1;
	}

	/* ---------- onglet extensions ---------- */

	/* valeur totale de chaque extension, streamée en NDJSON par /api/setvalues (1 ligne par set) :
	   la colonne « Valeur totale du set » se remplit au fur et à mesure, sans bloquer la page */
	async function fetchAllSetValues() {
		if (setValsAll) return setValsAll;
		setValsLoading = true;
		setValsAll = {};
		const res = await fetch('/api/setvalues');
		const reader = res.body.getReader();
		const dec = new TextDecoder();
		let buf = '';
		const values = {};
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buf += dec.decode(value, { stream: true });
			let i;
			while ((i = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, i).trim();
				buf = buf.slice(i + 1);
				if (!line) continue;
				const o = JSON.parse(line);
				if (o.ok === false) throw new Error(o.error || 'setvalues en erreur');
				if (o.set) {
					values[o.set] = o.v;
					setValsAll = { ...values };
				}
			}
		}
		setValsAt = new Date();
		setValsLoading = false;
		return values;
	}

	/* liste des extensions seule (cache localStorage mtg_sf_sets) — alimente le filtre « Extension » */
	async function loadSetList() {
		if (sets.length) return;
		try {
			sets = (await sfSets()).filter((s) => !s.digital).sort((a, b) => (b.released_at || '').localeCompare(a.released_at || ''));
		} catch {
			sets = [];
		}
	}

	async function loadSets() {
		loadingSets = true;
		await loadSetList();
		loadingSets = false; // tableau affiché dès la liste des extensions, sans attendre stats ni valorisations
		try {
			const st = await collStats(); // « Possédées » / « Valeur possédée » arrivent ensuite
			owned = {};
			for (const [code, ps] of Object.entries(st.perSet)) owned[code] = { distinct: ps.distinct, qty: ps.qty, value: ps.value };
		} catch {
			/* stats indisponibles : colonnes possédées vides */
		}
		fetchAllSetValues().catch(() => {
			setValsLoading = false; // prices.db absent : colonne « Valeur totale du set » vide
		});
	}

	const setRows = $derived.by(() => {
		const f = norm(setFilter);
		const rows = sets
			.filter((s) => !f || norm(s.name).includes(f) || s.code.includes(f))
			.map((s) => {
				const o = owned[String(s.code).toUpperCase()];
				const distinct = o ? o.distinct : 0;
				const pct = s.card_count ? Math.min(100, (distinct / s.card_count) * 100) : 0;
				const v = setValsAll ? setValsAll[String(s.code).toUpperCase()] : null; // codes sets en MAJUSCULES côté prices.db, minuscules côté Scryfall
				return { s, o, distinct, pct, vc: v != null ? { v, date: setValsAt } : null };
			});
		const keyVal = (r) => {
			switch (setSortKey) {
				case 'name':
					return (r.s.name || '').toLowerCase();
				case 'date':
					return r.s.released_at || '';
				case 'owned':
					return r.distinct;
				case 'pct':
					return r.pct;
				case 'value':
					return r.o ? r.o.value : null;
				case 'total':
					return r.vc ? r.vc.v : null;
			}
			return null;
		};
		rows.sort((a, b) => {
			const va = keyVal(a);
			const vb = keyVal(b);
			if (va == null && vb == null) return 0;
			if (va == null) return 1; // valeurs inconnues (set non calculé) toujours en dernier
			if (vb == null) return -1;
			const c = typeof va === 'string' ? va.localeCompare(vb, 'fr') : va - vb;
			return c * setSortDir;
		});
		return rows;
	});
	const setCols = $derived([
		['name', 'Extension', 0],
		['date', 'Date', 100],
		['owned', 'Possédées', 110],
		['pct', 'Complétion', 130],
		['value', 'Valeur possédée', 120],
		['total', 'Valeur totale du set', 190]
	]);
	function sortBy(key) {
		if (setSortKey === key) setSortDir *= -1;
		else {
			setSortKey = key;
			setSortDir = 1;
		}
	}
	function openSet(code) {
		pageN = 1;
		goto(`/browse?mode=search&set=${encodeURIComponent(code)}`, { replaceState: true });
	}
	function setMode(m) {
		goto(m === 'search' ? '/browse?mode=search' : '/browse', { replaceState: true });
	}
	function backToSets() {
		pageN = 1;
		setMode('sets');
	}
	function jumpSet(code) {
		if (!code || code === curSet) return;
		pageN = 1;
		goto(`/browse?mode=search&set=${encodeURIComponent(code)}`, { replaceState: true });
	}
	const curSetName = $derived.by(() => {
		const c = sets.find((s) => s.code === curSet);
		return c ? c.name : (curSet || '').toUpperCase();
	});
	const setJumpList = $derived(sets.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '')));
	const setFilterOpts = $derived(setJumpList);

	/* prix chargés à la demande avant tout affichage/filtre de prix (jamais au boot) — l'onglet
	   « Par extension » n'en a pas besoin (valeurs via /api/setvalues), la recherche si (doSearch) */
	onMount(async () => {
		// prix chargés à la demande avant tout affichage/filtre de prix (jamais au boot) ;
		// l'arrivée directe avec une requête (?card=/&artist=/&q= depuis le menu burger)
		// est gérée par l'effet URL ci-dessus
		if (mode === 'search') await loadLastPrices();
	});
</script>

<div class="panel">
	<div class="tabs" style="margin-bottom:12px">
		<button type="button" class={mode === 'sets' && !curSet ? 'active' : ''} onclick={backToSets}><i class="ic ic-etagere" aria-hidden="true"></i>Par extension</button>
		<button
			type="button"
			class={mode === 'search' && !curSet ? 'active' : ''}
			onclick={() => {
				pageN = 1;
				setMode('search');
				if (query || advSort) doSearch();
			}}><i class="ic ic-search" aria-hidden="true"></i>Recherche avancée</button
		>
	</div>

	{#if mode === 'sets' && !curSet}
		<p class="hint" style="margin-bottom:10px">
			Suivi de complétion et de valorisation de vos extensions. Cliquez sur une extension pour parcourir ses cartes.
			<span class="setfilter-wrap"><i class="ic ic-search setfilter-ic" aria-hidden="true"></i><input type="text" placeholder="Filtrer les extensions…" bind:value={setFilter} /></span>
		</p>
		{#if loadingSets}
			<p class="hint">Chargement des extensions…</p>
		{:else}
			<table>
				<thead>
					<tr>
						<th style="width:60px"></th>
						{#each setCols as [key, label, w] (key)}
							<th style={w ? `width:${w}px` : ''} class="sortable" onclick={() => sortBy(key)}
								>{label}<span class="sarr">{setSortKey === key ? (setSortDir === 1 ? '▲' : '▼') : ''}</span></th
							>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each setRows as r (r.s.code)}
						<tr style="cursor:pointer" onclick={() => openSet(r.s.code)}>
							<td>{#if r.s.icon}<img class="seticon" src={r.s.icon} style="width:24px;height:24px" alt="" />{:else}◈{/if}</td>
							<td><b>{r.s.name}</b> <span class="pill">{r.s.code.toUpperCase()}</span></td>
							<td class="hint">{frDate(r.s.released_at)}</td>
							<td class="hint">{r.o ? `${r.distinct} / ${r.s.card_count}` : `0 / ${r.s.card_count}`}</td>
							<td
								>{#if r.o}<div class="pbar"><div style="width:{r.pct}%"></div></div><span class="pct">{r.pct.toFixed(1)}%</span>{:else}<span class="pct">—</span>{/if}</td
							>
							<td class="hint">{r.o && r.o.value > 0 ? eur(r.o.value) : '—'}</td>
							<td class="hint">
								{#if r.vc}
									{eur(r.vc.v)} <span class="pill">({new Date(r.vc.date).toLocaleDateString('fr-FR')})</span>
								{:else if setValsLoading}…
								{:else}—{/if}
							</td>
						</tr>
					{:else}
						<tr><td colspan="7"><p class="hint">Aucune extension ne correspond.</p></td></tr>
					{/each}
				</tbody>
			</table>
		{/if}
	{:else}
		<!-- recherche avancée / détail d'une extension -->
		{#if curSet}
			<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
				<button type="button" class="btn ghost" onclick={backToSets}>← Toutes les extensions</button>
				<select style="min-width:280px" title="Changer d'extension" value={curSet} onchange={(e) => jumpSet(e.currentTarget.value)}>
					{#each setJumpList as s (s.code)}
						<option value={s.code}>{s.name} ({s.code.toUpperCase()})</option>
					{/each}
				</select>
				<h3 style="margin:0">{curSetName}</h3>
			</div>
		{/if}
		<div class="filterbar">
			<div class="suggbox" style="flex:1;min-width:260px">
				<i class="ic ic-search q-ic" aria-hidden="true"></i>
				<input
					type="text"
					placeholder='Requête Scryfall libre (o:"draw a card" t:instant…) ou nom de carte en français/anglais (Foudre, Lightning Bolt…)'
					autocomplete="off"
					style="width:100%"
					bind:value={query}
					oninput={onQInput}
					onkeydown={(e) => e.key === 'Enter' && goSearch()}
					onblur={() => setTimeout(() => (qSuggOpen = false), 150)}
				/>
				{#if qSuggOpen}
					<div class="suggestions" style="display:block">
						{#each qSugg.slice(0, 8) as n, i (i)}
							<div role="button" tabindex="0" onmousedown={(e) => { e.preventDefault(); pickQSugg(n); }} onkeydown={(e) => e.key === 'Enter' && pickQSugg(n)}><i class="ic ic-card" aria-hidden="true"></i> {n}</div>
						{/each}
					</div>
				{/if}
			</div>
			<ArtistInput bind:value={advF.artist} oncommit={goSearch} autotrigger={false} />
			<ColorFilter colors={advF.colors} onChange={(cs) => (advF.colors = cs)} />
			<TypeFilter types={advF.types} onChange={(ts) => (advF.types = ts)} />
			<CmcFilter cmc={advF.cmc} onChange={(v) => (advF.cmc = v)} />
			<PriceRange bind:f={advF} bind:this={prRef} oncommit={goSearch} />
			{#if !curSet}
				<span class="selwrap"><i class="ic ic-etagere sel-ic" aria-hidden="true"></i><select bind:value={advF.set} title="Restreindre à une extension">
					<option value="">Extension : toutes</option>
					{#each setFilterOpts as s (s.code)}
						<option value={s.code}>{s.name}</option>
					{/each}
				</select></span>
			{/if}
			<select bind:value={advSort} title="Trier les résultats" onchange={goSearch}>
				{#each ADV_SORTS as [v, l] (v)}
					<option value={v}>Tri : {l}</option>
				{/each}
			</select>
			<label class="row" style="gap:6px" title="Ne rechercher que les cartes de la Reserved List (is:reserved)">
				<input type="checkbox" bind:checked={advF.reserved} /> Reserved List
			</label>
			<label class="row" style="gap:6px" title="Intègre les cartes de ma collection à la requête Scryfall : filtrage global sur toutes les pages, tris conservés">
				<input type="checkbox" bind:checked={advF.owned} onchange={goSearch} /> <i class="ic ic-collection" aria-hidden="true"></i> Dans collection
			</label>
			<button type="button" class="btn" onclick={goSearch}><i class="ic ic-search" aria-hidden="true"></i>Rechercher</button>
			<button type="button" class="btn ghost" onclick={resetFilters}><i class="ic ic-clearfilter" aria-hidden="true"></i>Réinitialiser</button>
			<button
				type="button"
				class={bulkMode ? 'btn' : 'btn ghost'}
				title="Afficher tous les résultats en lignes pour ajouter en masse à la collection"
				onclick={toggleBulk}>{#if bulkMode}<i class="ic ic-deck" aria-hidden="true"></i>Retour aux tuiles{:else}<i class="ic ic-deckadd" aria-hidden="true"></i>Ajout en masse{/if}</button
			>
		</div>

		<div style="margin-top:12px">
			{#if searching}
				<p class="hint">Recherche…</p>
			{:else if searchMsg}
				<p class="hint">{searchMsg}</p>
			{:else if last}
				{@const localSort = advSort && !advSortOrder()}
				{@const qShown = last.q.length > 120 ? last.q.slice(0, 120) + '…' : last.q}
				<p class="hint">
					{#if bulkMode}
						{filtered.length} résultat{filtered.length > 1 ? 's' : ''} — mode ajout en masse{last.truncated ? ` (tronqué au plafond ${BULK_MAX})` : ''}
						{advF.owned ? (ownedLocal ? ' · dans ma collection (filtre local)' : ' · dans ma collection (filtré dans la requête)') : ''}
						· requête : "{qShown}"
					{:else}
						{(last.all ? filtered.length : last.total)} résultat{(last.all ? filtered.length : last.total) > 1 ? 's' : ''} au total — page {pageN} / {totalPages}
						{advF.owned ? (ownedLocal ? ' · dans ma collection (filtre local)' : ' · dans ma collection (filtré dans la requête)') : ''}
						· requête : "{qShown}"{localSort && last?.all ? ` · tri local global (prix/type/valeur collection) sur ${last.truncated ? `${filtered.length} premiers résultats (plafond ${LOCAL_SORT_MAX})` : `${last.total} résultats`}` : localSort ? ' · tri local à cette page (prix/type/valeur collection)' : ''}
					{/if}
				</p>
				{#if bulkMode}
					<div class="bulklist">
						{#each bulkRows as r (r.uid)}
							<BulkAddRow
								row={r}
								langs={bulkLangs.get(r.c.set + '|' + norm(r.c.name)) || [...(cardLangs[r.c.set + '|' + norm(r.c.name)] || [r.c.lang])]}
								onDelta={bulkDelta}
								onCopy={bulkCopy}
								onFields={bulkPatchFields}
							/>
						{:else}
							<p class="hint">Aucun résultat.</p>
						{/each}
					</div>
				{:else}
				<div class="cardgrid">
					{#each viewCards as c (c.id)}
						{@const k = norm(c.name)}
						{@const q = ownMap.get(ownKey(c)) || 0}
						{@const price = dbPrice(c.id, false)}
						{@const langs = [...(cardLangs[c.set + '|' + k] || [c.lang])].map((l) => (l || 'en').toUpperCase()).join('/')}
						<div
							class="cardtile"
							role="button"
							tabindex="0"
							title="Cliquez pour ouvrir la fiche carte (édition, prix, collection…)"
							onclick={() => showCardInfo(c.name, { set: c.set, cn: c.collector_number || '', sfid: c.id })}
							onkeydown={(e) => e.key === 'Enter' && showCardInfo(c.name, { set: c.set, cn: c.collector_number || '', sfid: c.id })}
						>
							{#if q}<span class="qtyb">×{q}</span>{/if}
							<CardThumb sfid={c.id} size="normal" alt={c.name} loading="lazy" zoom />
							<div class="info">
								<div class="name">{c.name}</div>
								<div class="pill">{(c.set || '').toUpperCase()} · {c.released_at?.slice(0, 4) || ''} · {c.rarity || ''} · {langs}</div>
								<div class="price">{price ? eur(price) : ''}</div>
							</div>
						</div>
					{:else}
						<p class="hint">Aucun résultat sur cette page.</p>
					{/each}
				</div>
					<div class="row" style="margin-top:12px">
						<button type="button" class="btn ghost" disabled={pageN <= 1} onclick={() => gotoPage(1)}>«</button>
						<button type="button" class="btn ghost" disabled={pageN <= 1} onclick={() => gotoPage(pageN - 1)}>← Précédent</button>
						<span class="hint">Page {pageN} / {totalPages} — {last.all ? filtered.length : last.total} résultats</span>
						<button type="button" class="btn ghost" disabled={pageN >= totalPages} onclick={() => gotoPage(pageN + 1)}>Suivant →</button>
						<button type="button" class="btn ghost" disabled={pageN >= totalPages} onclick={() => gotoPage(totalPages)}>»</button>
					</div>
				{/if}
			{/if}
		</div>
	{/if}
</div>

<style>
	/* styles de la vue browse absents du app.css global (portés depuis css/app.css) */
	.tabs {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.tabs .ic {
		margin-right: 6px;
		vertical-align: -2px;
	}
	/* champ « Filtrer les extensions » avec icône search à l'intérieur */
	.setfilter-wrap {
		position: relative;
		display: inline-flex;
		align-items: center;
		margin-left: 10px;
	}
	.setfilter-ic {
		position: absolute;
		left: 9px;
		width: 13px;
		height: 13px;
		color: var(--muted);
		pointer-events: none;
	}
	.setfilter-wrap input {
		min-width: 220px;
		padding: 6px 10px 6px 28px;
	}
	.suggestions .ic {
		margin-right: 6px;
		vertical-align: -1px;
	}
	/* champ requête Scryfall : icône search à l'intérieur */
	.q-ic {
		position: absolute;
		left: 10px;
		top: 9px;
		width: 14px;
		height: 14px;
		color: var(--muted);
		pointer-events: none;
	}
	.suggbox input {
		padding-left: 30px;
	}
	/* select extension avec icône etagere à l'intérieur */
	.selwrap {
		position: relative;
		display: inline-flex;
		align-items: center;
	}
	.sel-ic {
		position: absolute;
		left: 8px;
		width: 13px;
		height: 13px;
		color: var(--muted);
		pointer-events: none;
	}
	.selwrap select {
		padding-left: 26px;
	}
	.tabs button {
		background: var(--panel2);
		color: var(--muted);
		border: 1px solid var(--border);
		padding: 6px 12px;
		border-radius: 8px;
		cursor: pointer;
		font-size: 13px;
	}
	.tabs button.active {
		color: var(--on-accent);
		border-color: var(--accent);
		background: var(--accent);
	}
	.cardgrid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
		gap: 12px;
	}
	.bulklist {
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--panel2);
		/* PAS de overflow:hidden : le dropdown de langue (.langdd-list, position:absolute)
		   doit pouvoir déborder de la ligne */
	}
	.bulklist :global(.bulkrow:first-child) {
		border-radius: 8px 8px 0 0;
	}
	.bulklist :global(.bulkrow:last-child) {
		border-radius: 0 0 8px 8px;
		border-bottom: none;
	}
	.pct {
		font-size: 11.5px;
		color: var(--muted);
		white-space: nowrap;
	}
	.pbar {
		height: 7px;
		background: var(--panel);
		border-radius: 5px;
		overflow: hidden;
		min-width: 90px;
	}
	.pbar div {
		height: 100%;
		background: linear-gradient(90deg, var(--accent), var(--ok));
	}
	.sarr {
		font-size: 10px;
		margin-left: 4px;
	}
	th.sortable {
		cursor: pointer;
		user-select: none;
	}
</style>
