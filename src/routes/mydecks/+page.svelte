<script>
	/* Vue Decks perso — dossiers imbriqués façon Moxfield (champ parentId, profondeur
	   illimitée ; suppression en cascade avec avertissement), pagination des decks
	   (25/50/100/200 par page), création de deck (nom + format via modale), dates
	   JJ/MM/AAAA (frDate), compteurs main+side, icônes editic/trash de la collection.
	   Stockage : clé mtg_deck_folders = [{id, name, parentId?}] (SYNC_KEYS) + champ
	   folderId sur chaque deck de mtg_decks. Page détail : DeckViewer en page (snippet
	   head avec KPI possédé / cartes manquantes), commentaires et historique en
	   lecture seule. Le builder édition/ajout de cartes reste un MVP post-migration. */
	import { SvelteSet } from 'svelte/reactivity';
	import { myDecks, deckFolders, saveDecks, saveDeckFolders, getLocal, setLocal } from '#lib/stores/state.js';
	import { collQtyNames } from '#lib/api/collection.js';
	import { gatherMeta, analyzeLists, costColors } from '#lib/model/decks.js';
	import { parseDeckText, fetchMoxfield } from '#lib/model/importDeck.js';
	import { frDate, norm } from '#lib/model/util.js';
	import DeckViewer from '#lib/components/DeckViewer.svelte';
	import CardAutocomplete from '#lib/components/CardAutocomplete.svelte';
	import { sfNamesBatch, sfPrintHint } from '#lib/scryfall/index.js';

	const NEW_FORMATS = ['Standard', 'Pioneer', 'Modern', 'Legacy', 'Vintage', 'Pauper', 'Peasant', 'Premodern', 'Duel Commander', 'Commander multi', 'Aucun'].sort((a, b) => a.localeCompare(b, 'fr'));
	const CMD_FORMATS = new Set(['Duel Commander', 'Commander multi']);

	let curId = $state(null); // deck ouvert
	let view = $state(null); // { main, side, a } du deck ouvert
	let loading = $state(false);
	let q = $state(''); // recherche (nom de deck ou de dossier)
	let open = new SvelteSet(); // ids des dossiers dépliés (SvelteSet est déjà réactif)
	let page = $state(1); // page courante (pagination des decks)
	let pageSize = $state(50); // decks par page
	let moveDeck = $state(null); // deck en cours de déplacement (modale de choix de dossier)
	let moveSel = $state(''); // destination choisie dans la modale ('' = sans dossier)
	let moveClosed = new SvelteSet(); // dossiers pliés DANS la modale (tout déplié par défaut)
	let metaTick = $state(0); // bump après gatherMeta pour recalculer les couleurs des decks

	/* résout les métadonnées de tous les decks (local d'abord, batch) pour les pastilles de couleur */
	$effect(() => {
		const names = [...new Set($myDecks.flatMap((d) => (d.list || []).map((c) => c.name)))];
		if (!names.length) return;
		gatherMeta(names).then(() => metaTick++);
	});

	/* couleurs du deck (pastilles façon Moxfield) : couleurs des coûts, ordre W U B R G ;
	   incolore (C) seulement si le deck n'a aucune couleur (les lands comptent C dans costColors) */
	const deckColors = (d) => {
		metaTick; // dépendance : recalcul quand les métadonnées arrivent
		const cc = costColors((d.list || []).map((c) => [c.name, c.qty]));
		const cols = ['W', 'U', 'B', 'R', 'G'].filter((c) => cc[c] > 0);
		if (cols.length) return cols;
		return cc.C > 0 ? ['C'] : [];
	};
	let showNew = $state(false); // modale « Nouveau deck » / « Modifier le deck »
	let editing = $state(null); // id du deck en cours d'édition dans la modale, null = création
	let newName = $state('');
	let newFormat = $state('Standard');
	let newCmd = $state(''); // commandant (formats commander)
	let newCmd2 = $state(''); // second commandant si Partner
	let newFolderSel = $state(''); // emplacement choisi dans la modale ('' = sans dossier)
	let destOpen = $state(false); // popover du browser d'emplacement ouvert
	let newClosed = new SvelteSet(); // dossiers pliés dans le popover d'emplacement
	let partner = $state(false); // le commandant saisi a la capacité Partner
	let addName = $state(''); // champ « Recherche carte » du builder (page détail)
	let addWhere = $state('main'); // main | side | cmd | maybe
	let commentsDraft = $state(''); // brouillon du textarea commentaires
	let showImport = $state(false); // modale « Importer un deck »
	let importMode = $state('text'); // 'link' (Moxfield) | 'text' (copier-coller)
	let importUrl = $state('');
	let importText = $state('');
	let importFormat = $state(''); // format choisi dans la modale d'import

	function openImport() {
		importMode = 'text';
		importUrl = '';
		importText = '';
		importFormat = cur ? cur.format : '';
		showImport = true;
	}

	/* pose les illustrations des éditions précisées dans le texte importé :
	   résolution ciblée set: + n° collecteur (fiable même pour les cartes à très nombreux
	   prints, ex. les basiques, absentes de la 1ʳᵉ page de sfPrints) */
	async function applyImportArts(hints) {
		if (!hints.length) return;
		let arts = getLocal('mtg_deck_art', {});
		for (const h of hints) {
			try {
				// hint direct (import lien Moxfield : scryfall_id exact) ou résolution set:+n°
				const id = h.sfid || (await sfPrintHint(h.name, h.set, h.cn))?.id;
				if (id) arts = { ...arts, [norm(h.name)]: id };
			} catch {
				/* carte inconnue de Scryfall : on ignore */
			}
		}
		setLocal('mtg_deck_art', arts);
	}

	/* OK de la modale d'import : parse (texte ou lien Moxfield), crée/remplace le deck */
	async function confirmImport() {
		let parsed;
		try {
			parsed = importMode === 'link' ? await fetchMoxfield(importUrl) : parseDeckText(importText);
		} catch (e) {
			alert('Import impossible : ' + (e.message || e));
			return;
		}
		const list = [
			...parsed.main.map(([name, qty]) => ({ name, qty })),
			...parsed.side.map(([name, qty]) => ({ name, qty, side: true })),
			...parsed.maybe.map(([name, qty]) => ({ name, qty, maybe: true })),
			...parsed.commanders.map(([name, qty]) => ({ name, qty, side: true }))
		];
		if (!list.length) {
			alert('Aucune carte reconnue.');
			return;
		}
		const now = new Date().toISOString();
		const src = importMode === 'link' ? 'lien Moxfield' : 'copier-coller';
		const fmt = importFormat || parsed.format || ''; // format choisi dans la modale, sinon celui du lien
		if (cur) {
			// page détail : remplacer la liste du deck ouvert
			if (!confirm(`Remplacer la liste de « ${cur.name} » par ${list.length} carte(s) importée(s) ?`)) return;
			saveDecks($myDecks.map((x) => (x.id !== cur.id ? x : { ...x, list, format: fmt, changelog: [...(x.changelog || []), { date: now, text: `Import ${src} (${list.length} cartes)` }] })));
			openDeck(cur.id);
		} else {
			// liste : créer un nouveau deck
			let name = parsed.name || prompt('Nom du deck importé ?', 'Deck importé') || 'Deck importé';
			if ($myDecks.some((d) => d.name.toLowerCase() === name.toLowerCase())) name += ` (${now.slice(0, 10)})`;
			const deck = {
				id: 'd' + Math.random().toString(36).slice(2, 10),
				name,
				format: fmt,
				createdAt: now,
				list,
				comments: '',
				changelog: [{ date: now, text: `Deck importé (${src}, ${list.length} cartes)` }]
			};
			saveDecks([...$myDecks, deck]);
			openDeck(deck.id);
		}
		showImport = false;
		applyImportArts(parsed.arts); // éditions précisées -> illustration choisie
	}

	/* exporte tous les decks perso + dossiers en JSON téléchargé */
	function exportDecks() {
		const data = { v: 1, exported: new Date().toISOString(), decks: $myDecks, folders: $deckFolders };
		const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = `mes-decks_${new Date().toISOString().slice(0, 10)}.json`;
		a.click();
		URL.revokeObjectURL(a.href);
	}

	/* exporte le deck actuellement ouvert (page détail) en JSON téléchargé */
	function exportCurDeck() {
		if (!cur) return;
		const data = { v: 1, exported: new Date().toISOString(), decks: [cur], folders: [] };
		const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = `${cur.name.replace(/[^\w-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}.json`;
		a.click();
		URL.revokeObjectURL(a.href);
	}


	const ADD_LABELS = { main: 'maindeck', side: 'sideboard', cmd: 'commandant', maybe: 'maybeboard' };

	/* détecte Partner sur le commandant saisi : POST /cards/collection renvoie la carte
	   complète (oracle_text) — la résolution locale prices.db ne remplit pas oracle, et
	   sfCardByName court-circuite sur le cache déjà rempli par gatherMeta */
	$effect(() => {
		const n = newCmd.trim();
		partner = false;
		if (!CMD_FORMATS.has(newFormat) || n.length < 3) return;
		let alive = true;
		const t = setTimeout(async () => {
			try {
				const batch = await sfNamesBatch([n]);
				const c = batch.get(norm(n));
				if (alive && c) partner = /\bpartner\b/i.test(c.oracle_text || (c.card_faces || []).map((f) => f.oracle_text || '').join(' // '));
			} catch {
				/* hors-ligne */
			}
		}, 300);
		return () => {
			alive = false;
			clearTimeout(t);
		};
	});

	const cur = $derived($myDecks.find((d) => d.id === curId) || null);
	const isCmdFmt = $derived(cur ? CMD_FORMATS.has(cur.format) : false);
	const mainOf = (d) => (d.list || []).filter((c) => !c.side && !c.maybe).reduce((a, c) => a + c.qty, 0); // maybeboard exclu du compte
	const sideOf = (d) => (d.list || []).filter((c) => c.side && !c.maybe).reduce((a, c) => a + c.qty, 0);
	const mainCount = $derived(cur ? mainOf(cur) : 0);
	const sideCount = $derived(cur ? sideOf(cur) : 0);

	/* ---- arborescence des dossiers ---- */
	const folderById = (id) => $deckFolders.find((f) => f.id === id) || null;
	const childrenOf = (parentId) =>
		$deckFolders
			.filter((f) => (f.parentId || null) === (parentId || null))
			.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
	const subFolderIds = (id) => {
		const out = [id];
		for (const f of childrenOf(id)) out.push(...subFolderIds(f.id));
		return out;
	};
	const subDeckCount = (id) => {
		const ids = new Set(subFolderIds(id));
		return $myDecks.filter((d) => d.folderId && ids.has(d.folderId)).length;
	};
	/* chemin complet d'un dossier « Modern › SQF » (pour la ligne fermée du dropdown) */
	const folderPath = (id) => {
		if (!id) return 'Sans dossier';
		const parts = [];
		let f = folderById(id);
		while (f) {
			parts.unshift(f.name);
			f = f.parentId ? folderById(f.parentId) : null;
		}
		return parts.join(' › ');
	};

	/* ---- recherche : un dossier matche par son nom, un descendant, ou un deck de son sous-arbre ---- */
	const ql = $derived(q.trim().toLowerCase());
	const deckMatches = (d) => {
		if (d.name.toLowerCase().includes(ql)) return true;
		let f = d.folderId ? folderById(d.folderId) : null;
		while (f) {
			if (f.name.toLowerCase().includes(ql)) return true;
			f = f.parentId ? folderById(f.parentId) : null;
		}
		return false;
	};
	const folderMatches = (f) => {
		if (f.name.toLowerCase().includes(ql)) return true;
		if (childrenOf(f.id).some(folderMatches)) return true;
		const ids = new Set(subFolderIds(f.id));
		return $myDecks.some((d) => d.folderId && ids.has(d.folderId) && d.name.toLowerCase().includes(ql));
	};
	const visibleChildren = (parentId) => childrenOf(parentId).filter((f) => !ql || folderMatches(f));
	const visibleRoots = $derived(visibleChildren(null));
	const visibleDecks = $derived(ql ? $myDecks.filter(deckMatches) : $myDecks);
	const visibleFolderIds = $derived.by(() => {
		const s = new Set();
		const walk = (parentId) => {
			for (const f of visibleChildren(parentId)) {
				s.add(f.id);
				walk(f.id);
			}
		};
		walk(null);
		return s;
	});

	/* ---- pagination des decks (les dossiers restent des en-têtes de groupe) ---- */
	const pages = $derived(Math.max(1, Math.ceil(visibleDecks.length / pageSize)));
	const pageClamped = $derived(Math.min(page, pages));
	const pagedDecks = $derived(visibleDecks.slice((pageClamped - 1) * pageSize, pageClamped * pageSize));
	const unfiledPaged = $derived(pagedDecks.filter((d) => !d.folderId || !visibleFolderIds.has(d.folderId)));
	$effect(() => {
		q; // à chaque changement de recherche, retour à la 1ʳᵉ page
		page = 1;
	});

	/* ---- actions dossiers ---- */
	function toggleFolder(id) {
		if (open.has(id)) open.delete(id);
		else open.add(id);
	}

	function newFolder(parentId = null) {
		const name = prompt(parentId ? 'Nom du sous-dossier ?' : 'Nom du dossier ?');
		if (!name || !name.trim()) return null;
		// unicité du nom parmi les dossiers de même parent (pas globale : « Test » dans Modern et dans Legacy est OK)
		if ($deckFolders.some((f) => (f.parentId || null) === (parentId || null) && f.name.toLowerCase() === name.trim().toLowerCase())) return null;
		const f = { id: 'f' + Math.random().toString(36).slice(2, 10), name: name.trim() };
		if (parentId) f.parentId = parentId;
		saveDeckFolders([...$deckFolders, f]);
		if (parentId) open.add(parentId); // déplier le parent dans la liste pour voir le nouveau sous-dossier
		return f.id;
	}

	function renameFolder(f) {
		const name = prompt('Renommer le dossier ?', f.name);
		if (!name || !name.trim() || name.trim() === f.name) return;
		if ($deckFolders.some((x) => x.id !== f.id && (x.parentId || null) === (f.parentId || null) && x.name.toLowerCase() === name.trim().toLowerCase())) return;
		saveDeckFolders($deckFolders.map((x) => (x.id === f.id ? { ...x, name: name.trim() } : x)));
	}

	function delFolder(f) {
		const ids = new Set(subFolderIds(f.id));
		const subs = ids.size - 1;
		const decks = $myDecks.filter((d) => d.folderId && ids.has(d.folderId)).length;
		if (!confirm(`Supprimer le dossier « ${f.name} » et TOUT son contenu (${subs} sous-dossier(s), ${decks} deck(s)) ? Action définitive.`)) return;
		saveDeckFolders($deckFolders.filter((x) => !ids.has(x.id)));
		saveDecks($myDecks.filter((d) => !d.folderId || !ids.has(d.folderId)));
		open.delete(f.id);
	}

	function delDeck(d) {
		if (!confirm(`Supprimer le deck « ${d.name} » ? Action définitive.`)) return;
		saveDecks($myDecks.filter((x) => x.id !== d.id));
		if (curId === d.id) back();
	}

	function openMove(d) {
		moveDeck = d;
		moveSel = d.folderId || '';
	}

	function applyMove() {
		if (moveDeck) setFolder(moveDeck, moveSel || null);
		moveDeck = null;
	}

	function setFolder(d, folderId) {
		saveDecks(
			$myDecks.map((x) => {
				if (x.id !== d.id) return x;
				const c = { ...x };
				if (folderId) c.folderId = folderId;
				else delete c.folderId;
				return c;
			})
		);
	}

	/* ---- nouveau deck : nom + format + commandants + emplacement ----
	   La même modale sert à modifier un deck (editing = id du deck) ---- */
	function newDeck() {
		editing = null;
		newName = '';
		newFormat = 'Standard';
		newCmd = '';
		newCmd2 = '';
		newFolderSel = '';
		destOpen = false;
		newClosed.clear();
		partner = false;
		showNew = true;
	}

	/* ouvre la modale « Nouveau deck » préremplie pour modifier le deck d */
	function editDeck(d) {
		editing = d.id;
		newName = d.name;
		newFormat = d.format || 'Aucun';
		newCmd = d.commander || '';
		newCmd2 = d.commander2 || '';
		newFolderSel = d.folderId || '';
		destOpen = false;
		newClosed.clear();
		showNew = true;
	}

	function confirmNewDeck() {
		const name = newName.trim();
		if (!name) return;
		if ($myDecks.some((d) => d.id !== editing && d.name.toLowerCase() === name.toLowerCase())) {
			alert('Un deck porte déjà ce nom.');
			return;
		}
		const now = new Date().toISOString();
		const format = newFormat === 'Aucun' ? '' : newFormat;
		const cmds = CMD_FORMATS.has(newFormat) ? [newCmd.trim(), partner ? newCmd2.trim() : ''].filter(Boolean) : [];
		if (editing) {
			// édition : renomme, change format/commandants/emplacement, resynchronise la
			// section « Commander » (side) de la liste avec les commandants saisis
			saveDecks(
				$myDecks.map((x) => {
					if (x.id !== editing) return x;
					const oldCmds = [x.commander, x.commander2].filter(Boolean);
					let list = (x.list || []).filter((c) => !(c.side && !c.maybe && oldCmds.some((o) => norm(o) === norm(c.name)) && !cmds.some((n) => norm(n) === norm(c.name))));
					for (const cn of cmds) {
						if (!list.some((c) => c.side && !c.maybe && norm(c.name) === norm(cn))) list = [...list, { name: cn, qty: 1, side: true }];
					}
					const changes = [];
					if (x.name !== name) changes.push(`renommé « ${name} »`);
					if ((x.format || '') !== format) changes.push(`format ${format || 'Aucun'}`);
					if (cmds.join('|') !== oldCmds.join('|')) changes.push(`commandant ${cmds.join(' / ') || 'aucun'}`);
					if ((x.folderId || '') !== (newFolderSel || '')) changes.push('dossier changé');
					return {
						...x,
						name,
						format,
						commander: cmds[0] || undefined,
						commander2: cmds[1] || undefined,
						folderId: newFolderSel || undefined,
						list,
						changelog: [...(x.changelog || []), { date: now, text: `Modifié : ${changes.join(', ') || 'sans changement'}` }]
					};
				})
			);
			showNew = false;
			if (cur && cur.id === editing) openDeck(editing); // refresh si le deck est ouvert
			return;
		}
		const deck = {
			id: 'd' + Math.random().toString(36).slice(2, 10),
			name,
			format,
			createdAt: now,
			list: [],
			comments: '',
			changelog: [{ date: now, text: `Deck créé (${newFormat})` }]
		};
		if (cmds.length) {
			// le(s) commandant(s) partent directement dans la liste, section « Commander » (side)
			for (const cn of cmds) deck.list.push({ name: cn, qty: 1, side: true });
			deck.commander = cmds[0];
			if (cmds[1]) deck.commander2 = cmds[1];
			deck.changelog[0].text += ` — commandant ${cmds.join(' / ')}`;
		}
		if (newFolderSel) deck.folderId = newFolderSel;
		saveDecks([...$myDecks, deck]);
		showNew = false;
		openDeck(deck.id); // ouvre l'écran du deck (création de la liste)
	}

	/* ajoute la carte saisie dans le board choisi (doublon -> qty+1), changelog, puis
	   refresh LOCAL du visualiseur (pas de rechargement de la page) */
	async function addCard() {
		const name = addName.trim();
		if (!cur || !name) return;
		const entry = { name, qty: 1 };
		if (addWhere === 'side' || addWhere === 'cmd') entry.side = true; // « Commandant » = section side
		if (addWhere === 'maybe') entry.maybe = true;
		const list = [...(cur.list || [])];
		const same = list.find((c) => norm(c.name) === norm(name) && !!c.side === !!entry.side && !!c.maybe === !!entry.maybe);
		if (same) same.qty += 1;
		else list.push(entry);
		const now = new Date().toISOString();
		saveDecks(
			$myDecks.map((x) =>
				x.id !== cur.id
					? x
					: { ...x, list, changelog: [...(x.changelog || []), { date: now, text: `+1 ${name} (${ADD_LABELS[addWhere]})` }] }
			)
		);
		addName = '';
		// refresh local : métadonnées du seul nom ajouté + sa qté collection, recalcul d'analyzeLists
		await gatherMeta([name]);
		const qm = await collQtyNames([name]);
		const qtyMap = new Map([...(view?.a?.qtyMap || []), ...qm]);
		const main = list.filter((c) => !c.side && !c.maybe).map((c) => [c.name, c.qty]);
		const side = list.filter((c) => c.side && !c.maybe).map((c) => [c.name, c.qty]);
		const maybe = list.filter((c) => c.maybe).map((c) => [c.name, c.qty]);
		view = { main, side, maybe, a: analyzeLists(main, side, false, qtyMap) };
	}

	/* applique une édition de ligne venant du DeckViewer (boutons +/-/SB/MD) :
	   sauvegarde la liste, changelog, refresh local du visualiseur */
	function applyEdit({ main, side, maybe, label }) {
		if (!cur) return;
		const list = [
			...main.map(([name, qty]) => ({ name, qty })),
			...side.map(([name, qty]) => ({ name, qty, side: true })),
			...maybe.map(([name, qty]) => ({ name, qty, maybe: true }))
		];
		const now = new Date().toISOString();
		saveDecks($myDecks.map((x) => (x.id !== cur.id ? x : { ...x, list, changelog: [...(x.changelog || []), { date: now, text: label }] })));
		view = { main, side, maybe, a: analyzeLists(main, side, false, view?.a?.qtyMap || new Map()) };
	}

	/* sauvegarde les commentaires du deck ouvert (push /api/state déjà debounced à 700 ms) */
	function saveComments() {
		if (!cur || (cur.comments || '') === commentsDraft) return;
		saveDecks($myDecks.map((x) => (x.id !== cur.id ? x : { ...x, comments: commentsDraft })));
	}

	/* ouverture d'un deck : métadonnées des noms (local puis Scryfall batch) puis
	   quantités collection (pastilles possédé/manquant du visualiseur) */
	async function openDeck(id) {
		curId = id;
		view = null;
		loading = true;
		addWhere = 'main';
		const d = $myDecks.find((x) => x.id === id);
		if (!d) {
			loading = false;
			return;
		}
		if (CMD_FORMATS.has(d.format)) addWhere = 'cmd'; // défaut « Commandant » pour les formats commander
		commentsDraft = d.comments || '';
		const main = (d.list || []).filter((c) => !c.side && !c.maybe).map((c) => [c.name, c.qty]);
		const side = (d.list || []).filter((c) => c.side && !c.maybe).map((c) => [c.name, c.qty]);
		const maybe = (d.list || []).filter((c) => c.maybe).map((c) => [c.name, c.qty]);
		const names = [...new Set([...main, ...side, ...maybe].map(([n]) => n))];
		await gatherMeta(names);
		const qtyMap = await collQtyNames(names);
		view = { main, side, maybe, a: analyzeLists(main, side, false, qtyMap) };
		loading = false;
	}

	function back() {
		curId = null;
		view = null;
	}
</script>

{#snippet deckHead()}
	<div class="col">
		<h2 class="dv-h2">{cur?.name || ''} <span class="fmt">{cur?.format || ''}</span></h2>
		<p class="hint" style="margin:4px 0 0">
			Créé le {frDate(cur?.createdAt)} · {mainCount} main + {sideCount} side
		</p>
	</div>
	<div class="row md-addbar">
		<CardAutocomplete bind:value={addName} placeholder="Recherche carte…" />
		<select bind:value={addWhere} title="Où ajouter la carte">
			<option value="main">Main deck</option>
			<option value="side" disabled={isCmdFmt}>Sideboard</option>
			<option value="cmd" disabled={!isCmdFmt}>Commandant</option>
			<option value="maybe">Maybeboard</option>
		</select>
		<button type="button" class="btn" onclick={addCard}><i class="ic ic-card" aria-hidden="true"></i>Ajouter une carte</button>
	</div>
	{#if view}
		<div class="dv-kpi">
			<div class="box"><div class="v{view.a.pct >= 1 ? ' ok' : ''}">{Math.round(view.a.pct * 100)}%</div><div class="l">possédé</div></div>
			<div class="box"><div class="v" style="color:{view.a.missingQty ? 'var(--bad)' : 'var(--ok)'}">{view.a.missingQty || 0}</div><div class="l">cartes manquantes</div></div>
		</div>
	{/if}
{/snippet}

{#snippet deckRow(d, depth = 0)}
	{@const indented = depth > 0}
	<div class="row md-deck{indented ? ' indented' : ''}" style:--d={depth} style:padding-left="calc(var(--d) * var(--md-indent))">
		<span class="row md-left">
			<span
				class="link md-name"
				role="button"
				tabindex="0"
				title="Ouvrir le deck"
				onclick={() => openDeck(d.id)}
				onkeydown={(e) => { if (e.key === 'Enter') openDeck(d.id); }}>{d.name}</span>
			<span class="row md-dactions">
				<button type="button" class="md-set" title="Changer de dossier" onclick={() => openMove(d)}></button>
				<button type="button" class="editic" title="Modifier le deck" onclick={() => editDeck(d)}></button>
				<button type="button" class="trash" title="Supprimer le deck" onclick={() => delDeck(d)}></button>
			</span>
		</span>
		<span class="md-colors" title="Couleurs du deck">
			{#each deckColors(d) as c (c)}
				<img class="md-pip" src="/assets/icons/mana/{c}.svg" alt={c} />
			{/each}
		</span>
		<span class="hint md-fmt">{d.format || '—'}</span>
		<span class="hint md-date">{frDate(d.createdAt)}</span>
		<span class="hint md-count">{mainOf(d)} main + {sideOf(d)} side</span>
	</div>
{/snippet}

{#snippet moveNode(f, depth)}
	{@const isOpen = !moveClosed.has(f.id)}
	<div class="md-move-opt" style:padding-left="{depth * 16}px">
		<button type="button" class="md-mchev" title="Plier/déplier" onclick={() => { if (moveClosed.has(f.id)) moveClosed.delete(f.id); else moveClosed.add(f.id); }}>{isOpen ? '▾' : '▸'}</button>
		<label class="row md-move-lab">
			<input type="radio" name="movedest" bind:group={moveSel} value={f.id} />
			<span class="ficon" aria-hidden="true"></span> {f.name}
		</label>
		<button type="button" class="md-add" title="Nouveau sous-dossier ici" onclick={() => { const id = newFolder(f.id); if (id) { moveSel = id; moveClosed.delete(f.id); } }}></button>
	</div>
	{#if isOpen}
		{#each childrenOf(f.id) as k (k.id)}
			{@render moveNode(k, depth + 1)}
		{/each}
	{/if}
{/snippet}

{#snippet newDestNode(f, depth)}
	{@const isOpen = !newClosed.has(f.id)}
	<div class="md-move-opt" style:padding-left="{depth * 16}px">
		<button type="button" class="md-mchev" title="Plier/déplier" onclick={() => { if (newClosed.has(f.id)) newClosed.delete(f.id); else newClosed.add(f.id); }}>{isOpen ? '▾' : '▸'}</button>
		<label class="row md-move-lab">
			<input type="radio" name="newdest" bind:group={newFolderSel} value={f.id} onchange={() => (destOpen = false)} />
			<span class="ficon" aria-hidden="true"></span> {f.name}
		</label>
		<button type="button" class="md-add" title="Nouveau sous-dossier ici" onclick={() => { const id = newFolder(f.id); if (id) { newFolderSel = id; newClosed.delete(f.id); } }}></button>
	</div>
	{#if isOpen}
		{#each childrenOf(f.id) as k (k.id)}
			{@render newDestNode(k, depth + 1)}
		{/each}
	{/if}
{/snippet}

{#snippet folderNode(f, depth)}
	{@const kids = visibleChildren(f.id)}
	{@const decksHere = pagedDecks.filter((d) => d.folderId === f.id)}
	{@const isOpen = ql ? true : open.has(f.id)}
	<div class="md-folder{depth ? '' : ' md-root'}" style:--d={depth} style:padding-left="calc(var(--d) * var(--md-indent))">
		<div class="row md-fhead">
			<button type="button" class="md-ftoggle" title="Plier/déplier ce dossier" onclick={() => toggleFolder(f.id)}>
				<span class="chev">{isOpen ? '▾' : '▸'}</span>
			</button>
			<span
				class="md-fname"
				role="button"
				tabindex="0"
				title="Plier/déplier ce dossier"
				onclick={() => toggleFolder(f.id)}
				onkeydown={(e) => { if (e.key === 'Enter') toggleFolder(f.id); }}>
				<span class="ficon" aria-hidden="true"></span> {f.name} <span class="cnt">({subDeckCount(f.id)})</span>
			</span>
			<span class="row md-factions">
				<button type="button" class="md-add" title="Nouveau sous-dossier" onclick={() => newFolder(f.id)}></button>
				<button type="button" class="editic" title="Renommer le dossier" onclick={() => renameFolder(f)}></button>
				<button type="button" class="trash" title="Supprimer le dossier et tout son contenu" onclick={() => delFolder(f)}></button>
			</span>
		</div>
		{#if isOpen}
			{#each kids as k (k.id)}
				{@render folderNode(k, depth + 1)}
			{/each}
			{#each decksHere as d (d.id)}
				{@render deckRow(d, depth + 1)}
			{/each}
		{/if}
	</div>
{/snippet}

{#if cur}
	<button type="button" class="btn ghost" onclick={back}>← Mes decks</button>
	<button type="button" class="btn ghost" onclick={exportCurDeck} title="Télécharger ce deck en JSON"><span class="bexp" aria-hidden="true"></span>Exporter</button>
	<button type="button" class="btn ghost" onclick={openImport} title="Importer dans ce deck (lien Moxfield ou copier-coller)"><span class="bimp" aria-hidden="true"></span>Importer</button>
	<div class="panel" style="margin-top:12px">
		{#if loading || !view}
			<p class="hint">Chargement…</p>
		{:else}
			<DeckViewer d={null} main={view.main} side={view.side} maybe={view.maybe} a={view.a} head={deckHead} sideLabel={cur && CMD_FORMATS.has(cur.format) ? 'Commander' : null} editable={true} onEdit={applyEdit} />
		{/if}
	</div>
	<div class="panel" style="margin-top:12px">
		<h4 class="sub"><i class="ic ic-listing" aria-hidden="true"></i>Commentaires sur le deck</h4>
		<textarea rows="4" bind:value={commentsDraft} oninput={saveComments} onblur={saveComments} placeholder="Ajouter un commentaire…" style="width:100%;background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:8px"></textarea>
	</div>
	<div class="panel" style="margin-top:12px">
		<h4 class="sub"><i class="ic ic-history" aria-hidden="true"></i>Historique des modifications</h4>
		{#each cur.changelog || [] as c, i (i)}
			<div class="row" style="gap:10px"><span class="hint" style="min-width:150px">{frDate(c.date)}</span><span>{c.text}</span></div>
		{:else}
			<p class="hint">Aucune modification enregistrée.</p>
		{/each}
	</div>
{:else}
	<div class="panel">
		<div class="row md-toolbar">
			<h3>Mes decks</h3>
			<input type="text" placeholder="Rechercher un deck ou un dossier…" autocomplete="off" bind:value={q} />
			<select bind:value={pageSize} onchange={() => (page = 1)} title="Decks par page">
				<option value={25}>25 / page</option>
				<option value={50}>50 / page</option>
				<option value={100}>100 / page</option>
				<option value={200}>200 / page</option>
			</select>
			<button type="button" class="btn" onclick={() => newFolder()}><span class="bficon" aria-hidden="true"></span>Nouveau dossier</button>
			<button type="button" class="btn" onclick={newDeck}><span class="bdeck" aria-hidden="true"></span>Nouveau deck</button>
			<button type="button" class="btn ghost" onclick={exportDecks} title="Télécharger tous mes decks en JSON"><span class="bexp" aria-hidden="true"></span>Exporter</button>
			<button type="button" class="btn ghost" onclick={openImport} title="Importer un deck (lien Moxfield ou copier-coller)"><span class="bimp" aria-hidden="true"></span>Importer</button>
		</div>
		{#if $myDecks.length || $deckFolders.length}
			<div class="md-list">
				{#each visibleRoots as f (f.id)}
					{@render folderNode(f, 0)}
				{/each}
				{#each unfiledPaged as d (d.id)}
					{@render deckRow(d, 0)}
				{/each}
				{#if !visibleRoots.length && !unfiledPaged.length}
					<p class="hint">Aucun résultat pour « {q} ».</p>
				{/if}
			</div>
			{#if pages > 1}
				<div class="row md-pager">
					<button type="button" class="btn ghost" disabled={pageClamped <= 1} onclick={() => (page = pageClamped - 1)}>‹ Précédent</button>
					<span class="hint">Page {pageClamped} / {pages} — {visibleDecks.length} deck(s)</span>
					<button type="button" class="btn ghost" disabled={pageClamped >= pages} onclick={() => (page = pageClamped + 1)}>Suivant ›</button>
				</div>
			{/if}
		{:else}
			<p class="hint">Aucun deck perso. Créez-en un pour suivre vos listes, commentaires et modifications.</p>
		{/if}
	</div>
{/if}

{#if showImport}
	<div class="modal-bg open" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) showImport = false; }} onkeydown={(e) => { if (e.key === 'Escape') showImport = false; }}>
		<div class="modal" style="max-width:560px" role="dialog" aria-label="Importer un deck">
			<button type="button" class="close" onclick={() => (showImport = false)}>✕</button>
			<h3 style="margin-top:0">Importer un deck</h3>
			<div class="col" style="gap:10px">
				<label class="row" style="gap:6px">
					<input type="radio" name="impmode" bind:group={importMode} value="link" /> Lien Moxfield
				</label>
				<input type="text" bind:value={importUrl} placeholder="https://moxfield.com/decks/…" autocomplete="off" onfocus={() => (importMode = 'link')} style:opacity={importMode === 'link' ? 1 : 0.55} />
				<label class="row" style="gap:6px">
					<input type="radio" name="impmode" bind:group={importMode} value="text" /> Champ texte (copier-coller)
				</label>
				<textarea rows="12" bind:value={importText} onfocus={() => (importMode = 'text')} placeholder={'1 Lightning Bolt (M10) 146\n4 Swamp (XLN) 270\nSideboard:\n2 Fatal Push (2XM) 93\nCommander:\n1 Yoshimaru, Ever Faithful (NEO) 30'} style="width:100%;background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:8px;font-family:inherit;opacity:{importMode === 'text' ? 1 : 0.55}"></textarea>
				<p class="hint" style="margin:0">Astuce : le commandant va dans la section « Commander » en le plaçant sous une ligne <b>Commander:</b> (Sideboard: / Maybeboard: fonctionnent pareil). L'édition « (SET) n° » devient l'illustration au survol.</p>
				<label class="col" style="gap:4px">Format du deck
					<select bind:value={importFormat}>
						{#each NEW_FORMATS as f}
							<option value={f}>{f}</option>
						{/each}
					</select>
				</label>
				<div class="row" style="justify-content:flex-end;gap:8px">
					<button type="button" class="btn ghost" onclick={() => (showImport = false)}>Annuler</button>
					<button type="button" class="btn" onclick={confirmImport}>OK</button>
				</div>
			</div>
		</div>
	</div>
{/if}

{#if moveDeck}
	<div class="modal-bg open" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) moveDeck = null; }} onkeydown={(e) => { if (e.key === 'Escape') moveDeck = null; }}>
		<div class="modal" style="max-width:440px" role="dialog" aria-label="Changer de dossier">
			<button type="button" class="close" onclick={() => (moveDeck = null)}>✕</button>
			<h3 style="margin-top:0">Dossier de « {moveDeck.name} »</h3>
			<div class="md-move-list">
				<label class="md-move-opt md-move-lab row">
					<input type="radio" name="movedest" bind:group={moveSel} value="" /> Sans dossier
				</label>
				{#each childrenOf(null) as f (f.id)}
					{@render moveNode(f, 0)}
				{/each}
			</div>
			<button type="button" class="btn ghost" onclick={() => { const parent = moveSel || null; const id = newFolder(parent); if (id) { moveSel = id; if (parent) moveClosed.delete(parent); } }}><span class="bficon" aria-hidden="true"></span>Nouveau dossier</button>
			<div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px">
				<button type="button" class="btn ghost" onclick={() => (moveDeck = null)}>Annuler</button>
				<button type="button" class="btn" onclick={applyMove}>OK</button>
			</div>
		</div>
	</div>
{/if}

{#if showNew}
	<div class="modal-bg open" role="presentation" onclick={(e) => { if (e.target !== e.currentTarget) return; if (destOpen) destOpen = false; else showNew = false; }} onkeydown={(e) => { if (e.key === 'Escape') { if (destOpen) destOpen = false; else showNew = false; } }}>
		<div class="modal" style="max-width:460px" role="dialog" aria-label={editing ? 'Modifier le deck' : 'Nouveau deck'}>
			<button type="button" class="close" onclick={() => (showNew = false)}>✕</button>
			<h3 style="margin-top:0">{editing ? 'Modifier le deck' : 'Nouveau deck'}</h3>
			<div class="col" style="gap:12px">
				<label class="col" style="gap:4px">Nom du deck
					<input type="text" bind:value={newName} placeholder="ex. Burn Modern" autocomplete="off" />
				</label>
				<label class="col" style="gap:4px">Format
					<select bind:value={newFormat}>
						{#each NEW_FORMATS as f}
							<option value={f}>{f}</option>
						{/each}
					</select>
				</label>
				{#if CMD_FORMATS.has(newFormat)}
					<label class="col" style="gap:4px">Commandant
						<CardAutocomplete bind:value={newCmd} placeholder="Nom du commandant…" />
					</label>
					{#if partner}
						<label class="col" style="gap:4px">Second commandant (Partner)
							<CardAutocomplete bind:value={newCmd2} placeholder="Nom du second commandant…" />
						</label>
					{/if}
				{/if}
				<div class="col" style="gap:4px">
					<span class="hint">Emplacement</span>
					<div class="md-dest">
						<button type="button" class="md-dest-field" onclick={() => (destOpen = !destOpen)}>
							<span class="ficon" aria-hidden="true"></span> {folderPath(newFolderSel)}
							<span class="chev">{destOpen ? '▴' : '▾'}</span>
						</button>
						{#if destOpen}
							<div class="md-move-list md-dest-pop">
								<label class="md-move-opt md-move-lab row">
									<input type="radio" name="newdest" bind:group={newFolderSel} value="" onchange={() => (destOpen = false)} /> Sans dossier
								</label>
								{#each childrenOf(null) as f (f.id)}
									{@render newDestNode(f, 0)}
								{/each}
								<button type="button" class="btn ghost md-dest-new" onclick={() => { const parent = newFolderSel || null; const id = newFolder(parent); if (id) { newFolderSel = id; if (parent) newClosed.delete(parent); } }}><span class="bficon" aria-hidden="true"></span>Nouveau dossier</button>
							</div>
						{/if}
					</div>
				</div>
				<div class="row" style="justify-content:flex-end;gap:8px">
					<button type="button" class="btn ghost" onclick={() => (showNew = false)}>Annuler</button>
					<button type="button" class="btn" onclick={confirmNewDeck}>OK</button>
				</div>
			</div>
		</div>
	</div>
{/if}

<style>
	.col {
		display: flex;
		flex-direction: column;
	}
	/* barre d'ajout de carte dans l'en-tête du visualiseur (page détail) :
	   pleine largeur, les 3 éléments remplissent et restent collés côte à côte */
	.md-addbar {
		flex: 1;
		min-width: 0;
		gap: 8px;
	}
	.md-addbar :global(.ac-wrap) {
		flex: 1 1 auto;
		min-width: 0;
	}
	.md-addbar :global(.ac-wrap input) {
		width: 100%;
		min-width: 0;
	}
	.md-addbar select,
	.md-addbar .btn {
		flex: none;
	}
	.md-toolbar {
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}
	.md-toolbar input[type='text'] {
		width: 280px;
		max-width: 100%;
	}
	.md-list {
		--md-indent: 16px; /* pas d'indentation par niveau d'arbre */
		margin-top: 10px;
		display: flex;
		flex-direction: column;
	}
	.md-pager {
		margin-top: 12px;
		justify-content: center;
		gap: 12px;
	}
	.md-fhead {
		position: relative;
		justify-content: flex-start; /* icônes d'action à gauche, devant le nom */
		gap: 4px;
	}
	/* ---- lignes d'arbre (hiérarchie des dossiers) ----
	   chaque élément (dossier/deck) dessine à sa gauche la ligne verticale du niveau
	   PARENT (left = (d-1)*18+8), sur toute sa hauteur ; :last-child la coupe à mi-hauteur
	   de sa 1ʳᵉ ligne. Connecteur horizontal vers son propre contenu. */
	.md-folder {
		position: relative;
	}
	.md-folder:not(.md-root)::before,
	.md-deck.indented::before {
		content: '';
		position: absolute;
		left: calc(var(--d) * var(--md-indent) - 10px);
		top: 0;
		bottom: 0;
		width: 1px;
		background: var(--border);
	}
	.md-folder:not(.md-root):last-child::before,
	.md-deck.indented:last-child::before {
		bottom: auto;
		height: 14px;
	}
	/* connecteur horizontal d'un sous-dossier (jusqu'au chevron) : le fhead démarre déjà
	   à d*18 (padding sur .md-folder), donc left relatif = -10px, indépendant de la profondeur */
	.md-folder:not(.md-root) .md-fhead::before {
		content: '';
		position: absolute;
		left: -10px;
		top: 50%;
		width: 10px;
		height: 1px;
		background: var(--border);
	}
	/* connecteur horizontal vers un deck rangé dans le dossier */
	.md-deck.indented {
		position: relative;
	}
	.md-deck.indented::after {
		content: '';
		position: absolute;
		left: calc(var(--d) * var(--md-indent) - 10px);
		top: 50%;
		width: 10px;
		height: 1px;
		background: var(--border);
	}
	.md-ftoggle {
		all: unset;
		cursor: pointer;
		width: 14px;
		text-align: center;
		padding: 4px 0;
		flex: none;
	}
	.md-ftoggle:hover {
		color: var(--accent);
	}
	.md-fname {
		display: flex;
		align-items: center;
		gap: 4px;
		flex: 0 1 auto; /* icônes juste après le libellé, pas poussées à droite */
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
		padding: 4px 0;
	}
	.md-fname:hover {
		color: var(--accent);
	}
	.md-factions {
		gap: 4px;
	}
	/* mêmes icônes que la collection (classes globales .editic/.trash d'app.css), un peu plus compactes */
	.md-factions :global(.editic),
	.md-factions :global(.trash),
	.md-dactions :global(.editic),
	.md-dactions :global(.trash) {
		width: 13px;
		height: 13px;
	}
	.md-left {
		display: flex;
		align-items: center;
		gap: 4px;
		flex: 1 1 auto; /* absorbe l'espace restant : les colonnes info restent alignées entre lignes */
		min-width: 0;
	}
	.md-dactions {
		gap: 4px;
	}
	/* icône « settings » pour changer de dossier (masque CSS comme .ficon) */
	.md-set {
		all: unset;
		cursor: pointer;
		display: inline-block;
		width: 18px;
		height: 18px;
		border-radius: 6px;
		opacity: 0.75;
		background-color: currentColor;
		-webkit-mask: url('/assets/icons/settings.svg') center/contain no-repeat;
		mask: url('/assets/icons/settings.svg') center/contain no-repeat;
	}
	.md-set:hover {
		opacity: 1;
		color: var(--accent);
	}
	/* icônes en masque CSS (currentColor du SVG ne passerait pas en <img>) */
	.ficon {
		display: inline-block;
		width: 1em;
		height: 1em;
		background-color: currentColor;
		-webkit-mask: url('/assets/icons/folder.svg') center/contain no-repeat;
		mask: url('/assets/icons/folder.svg') center/contain no-repeat;
	}
	.bficon {
		display: inline-block;
		width: 1em;
		height: 1em;
		margin-right: 6px;
		vertical-align: -0.12em;
		background-color: currentColor;
		-webkit-mask: url('/assets/icons/folder-add.svg') center/contain no-repeat;
		mask: url('/assets/icons/folder-add.svg') center/contain no-repeat;
	}
	.bdeck {
		display: inline-block;
		width: 1em;
		height: 1em;
		margin-right: 6px;
		vertical-align: -0.12em;
		background-color: currentColor;
		-webkit-mask: url('/assets/icons/deck.svg') center/contain no-repeat;
		mask: url('/assets/icons/deck.svg') center/contain no-repeat;
	}
	.bexp,
	.bimp {
		display: inline-block;
		width: 1em;
		height: 1em;
		margin-right: 6px;
		vertical-align: -0.12em;
		background-color: currentColor;
	}
	.bexp {
		-webkit-mask: url('/assets/icons/export.svg') center/contain no-repeat;
		mask: url('/assets/icons/export.svg') center/contain no-repeat;
	}
	.bimp {
		-webkit-mask: url('/assets/icons/import.svg') center/contain no-repeat;
		mask: url('/assets/icons/import.svg') center/contain no-repeat;
	}
	.md-add {
		all: unset;
		cursor: pointer;
		display: inline-block; /* sinon width/height ignorés (inline) -> icône invisible */
		width: 18px;
		height: 18px;
		border-radius: 6px;
		opacity: 0.75;
		background-color: currentColor;
		-webkit-mask: url('/assets/icons/folder-add.svg') center/contain no-repeat;
		mask: url('/assets/icons/folder-add.svg') center/contain no-repeat;
	}
	.md-add:hover {
		opacity: 1;
		color: var(--accent);
	}
	.md-deck {
		gap: 18px;
		padding: 4px 0;
		align-items: center;
		justify-content: flex-start; /* .md-left prend l'espace restant, les infos sont en colonnes fixes */
	}
	/* colonnes d'info à largeur fixe -> alignées verticalement d'une ligne de deck à l'autre */
	.md-colors {
		display: flex;
		gap: 3px;
		flex: none;
		width: 92px; /* 5 pastilles max (5*16px + 4*3px) */
		margin-right: 10px; /* espace plus marqué entre les couleurs et le format */
	}
	.md-fmt {
		flex: none;
		width: 140px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.md-date {
		flex: none;
		width: 92px;
	}
	.md-count {
		flex: none;
		width: 140px;
		text-align: right;
	}
	.md-pip {
		width: 16px;
		height: 16px;
	}
	.md-name {
		flex: 0 1 auto;
		max-width: 320px; /* garde-fou pour les très longs noms (45% se résolvait mal contre .md-left) */
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	/* dropdown d'emplacement de la modale « Nouveau deck » : ligne fermée + popover */
	.md-dest {
		position: relative;
	}
	.md-dest-field {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		background: var(--panel2);
		border: 1px solid var(--border);
		color: var(--text);
		padding: 9px 12px;
		border-radius: 8px;
		font-size: 14px;
		cursor: pointer;
		text-align: left;
	}
	.md-dest-field .chev {
		margin-left: auto;
	}
	.md-dest-pop {
		position: absolute;
		top: calc(100% + 4px);
		left: 0;
		right: 0;
		z-index: 6;
		background: var(--panel);
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
	}
	.md-dest-new {
		align-self: flex-start;
		margin: 4px 6px 6px;
	}
	/* modale de déplacement : arborescence à radios */
	.md-move-list {
		max-height: 300px;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin: 8px 0 10px;
		padding: 4px;
		border: 1px solid var(--border);
		border-radius: 8px;
	}
	.md-move-opt {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 3px 6px;
		border-radius: 6px;
	}
	.md-move-opt:hover {
		background: var(--panel2);
	}
	.md-move-opt label {
		display: flex;
		align-items: center;
		gap: 6px;
		cursor: pointer;
	}
	.md-move-lab {
		flex: 1;
		min-width: 0;
	}
	.md-mchev {
		all: unset;
		cursor: pointer;
		width: 14px;
		text-align: center;
		opacity: 0.7;
		flex: none;
	}
	.md-mchev:hover {
		opacity: 1;
		color: var(--accent);
	}
</style>
