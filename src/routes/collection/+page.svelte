<script>
	/* Vue Collection — 100 % pilotée par l'API (/api/collection/*) : pagination serveur,
	   filtres/tri, sélection, mutations unitaires SANS rechargement de page (stores Svelte).
	   Portage de js/views/collection.js. */
	import { onMount } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { norm, eur, CONDS, COND_LABEL, LANGS } from '#lib/model/util.js';
	import { collPage, collQtyNames, collPatch, collRemove, collBulk, collImport, collExport } from '#lib/api/collection.js';
	import { tags, saveTags, getLocal, setLocal } from '#lib/stores/state.js';
	import { sfAutocomplete, sfPrints, sfSetPrints, sfSets, getPrintCache } from '#lib/scryfall/index.js';
	import { loadLastPrices, dbFoil } from '#lib/stores/prices.js';
	import { showCardInfo } from '#lib/stores/cardinfo.js';
	import CardThumb from '#lib/components/CardThumb.svelte';
	import LangFlag from '#lib/components/LangFlag.svelte';
	import RarityDot from '#lib/components/RarityDot.svelte';
	import PriceRange from '#lib/components/PriceRange.svelte';
	import ColorFilter from '#lib/components/ColorFilter.svelte';
	import TypeFilter from '#lib/components/TypeFilter.svelte';
	import CmcFilter from '#lib/components/CmcFilter.svelte';
	import ArtistInput from '#lib/components/ArtistInput.svelte';

	const COLL_SORTS = [
		['', 'Par défaut (nom A → Z)'],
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

	let f = $state({ q: '', tags: [], colors: [], types: [], cmc: '', pmin: '', pmax: '', set: '', artist: '', reserved: false, foil: '', signed: false });
	let sort = $state('');
	let view = $state('list');
	let pageN = $state(1);
	let pageSize = $state(100);
	let resp = $state(null);
	let err = $state(null);
	let loaded = $state(false); // 1er paint APRÈS la 1re réponse API (anti-CLS au boot)
	let checked = new SvelteSet();
	let setNames = $state({});
	let bulkOpen = $state(false);
	let qtyAll = $state(new Map()); // norm -> qté totale de la carte, toutes impressions confondues (badge cp-qall des vignettes)

	// autocomplétion nom de carte (l'autocomplétion artiste est dans ArtistInput)
	let fqItems = $state([]);
	let fqSuggOpen = $state(false);

	const st = $derived(resp && resp.stats);
	const tagCounts = $derived((st && st.tagCounts) || {});
	const rows = $derived((resp && resp.rows) || []);

	function currentParams() {
		return {
			page: String(pageN),
			limit: String(pageSize),
			sort: sort || 'name-asc',
			q: f.q,
			tags: f.tags.join(','),
			set: f.set,
			foil: f.foil,
			signed: f.signed ? '1' : '',
			reserved: f.reserved ? '1' : '',
			colors: f.colors.join(','),
			types: f.types.join(','),
			cmc: f.cmc,
			artist: f.artist,
			pmin: f.pmin,
			pmax: f.pmax
		};
	}

	async function fetchPage() {
		const params = currentParams();
		try {
			let j = await collPage(params);
			if (j.page > j.pages && j.pages >= 1) {
				pageN = j.pages;
				j = await collPage(params);
			}
			resp = j;
			loadQtyAll(j.rows); // badges « total » des vignettes (toutes impressions confondues)
			setLocal('mtg_coll_last', { params, resp: j }); // cache : retour instantané sur cette page
			err = null;
			// noms des extensions possédées (cache sfSets)
			try {
				for (const s of await sfSets()) setNames[String(s.code).toUpperCase()] = s.name;
			} catch {
				/* offline : codes bruts */
			}
			// bornes de la jauge élargies aux prix de la page (jamais resserrées)
			let pmn = null,
				pmx = null;
			for (const e of j.rows) {
				if (e.price != null) {
					if (pmn == null || e.price < pmn) pmn = e.price;
					if (pmx == null || e.price > pmx) pmx = e.price;
				}
			}
			if (pmx != null && pmx > 0) prRef?.setPriceBounds(pmn || 0, pmx);
		} catch (e) {
			err = e;
		}
	}

	let prRef = $state(null);

	/* qté totale par carte (toutes éditions) pour le badge cp-qall des vignettes */
	async function loadQtyAll(rowsList) {
		try {
			qtyAll = await collQtyNames((rowsList || []).map((r) => r.name));
		} catch {
			qtyAll = new Map();
		}
	}

	async function reload() {
		pageN = 1;
		await fetchPage();
	}

	onMount(() => {
		// boot : 1re page dispo AVANT le 1er paint du panneau (évite le layout shift CLS).
		// Si la même requête est en cache local, on peint tout de suite puis on rafraîchit.
		const cached = getLocal('mtg_coll_last', null);
		if (cached && cached.resp && JSON.stringify(cached.params) === JSON.stringify(currentParams())) {
			resp = cached.resp;
			loadQtyAll(cached.resp.rows);
			loaded = true;
		}
		fetchPage().finally(() => (loaded = true));
	});

	/* ---- recherche avec autocomplétion ---- */
	let fqT = null,
		fqS = null;
	function onFqInput(e) {
		f.q = e.currentTarget.value;
		clearTimeout(fqT);
		clearTimeout(fqS);
		const v = f.q.trim();
		if (v.length >= 2) {
			fqS = setTimeout(async () => {
				try {
					fqItems = await sfAutocomplete(v);
				} catch {
					fqItems = [];
				}
				fqSuggOpen = fqItems.length > 0;
			}, 280);
		} else fqSuggOpen = false;
		fqT = setTimeout(reload, 240);
	}
	function onFqKey(e) {
		if (e.key === 'Enter') {
			e.preventDefault();
			fqSuggOpen = false;
			reload();
		}
	}
	function pickFq(i) {
		f.q = fqItems[i];
		fqSuggOpen = false;
		reload();
	}

	function resetFilters() {
		f = { q: '', tags: [], colors: [], types: [], cmc: '', pmin: '', pmax: '', set: '', artist: '', reserved: false, foil: '', signed: false };
		reload();
	}

	/* ---- chips de tags ---- */
	function chipClick(t) {
		if (t === '__all') f.tags = [];
		else f.tags = f.tags.includes(t) ? f.tags.filter((x) => x !== t) : [...f.tags, t];
		reload();
	}
	async function delTagEverywhere(t) {
		if (!window.confirm(`Supprimer le tag « ${t} » de toutes les cartes ?`)) return;
		try {
			await collBulk({ tag: t }, { delTag: t });
		} catch (e) {
			window.alert(e.message);
			return;
		}
		saveTags($tags.filter((y) => y !== t));
		f.tags = f.tags.filter((y) => y !== t);
		await reload();
	}
	function newTag() {
		const n = window.prompt('Nom du tag ? (ex: a vendre, staple commander)');
		if (!n) return;
		saveTags([...new Set([...$tags, n.trim()])]);
	}

	/* ---- sélection & actions en masse ---- */
	function toggleRow(id, on) {
		if (on) checked.add(id);
		else checked.delete(id);
	}
	function toggleAllPage() {
		const allSel = rows.length > 0 && rows.every((e) => checked.has(e.id));
		for (const e of rows) allSel ? checked.delete(e.id) : checked.add(e.id);
	}
	async function bulkTag(add) {
		const sel = /** @type {HTMLSelectElement} */ (document.getElementById('bulktags'));
		const t = sel ? sel.value : $tags[0];
		try {
			await collBulk([...checked], add ? { addTag: t } : { delTag: t });
		} catch (e) {
			window.alert(e.message);
			return;
		}
		checked.clear();
		await reload();
	}
	async function bulkRemove() {
		if (!window.confirm(`Supprimer ${checked.size} groupe(s) de cartes de la collection ?`)) return;
		try {
			await collRemove([...checked]);
		} catch (e) {
			window.alert(e.message);
			return;
		}
		checked.clear();
		await reload();
	}

	/* ---- mutations unitaires sur une ligne ---- */
	async function qtyStep(row, dir) {
		const q = dir === 'inc' ? row.qty + 1 : row.qty - 1; // qty <= 0 -> suppression côté serveur
		try {
			await collPatch(row.id, { qty: q });
		} catch (e) {
			window.alert(e.message);
			return;
		}
		checked.delete(row.id);
		await reload();
	}
	async function removeRow(row) {
		if (!window.confirm(`Retirer les ${row.qty} × ${row.name} de la collection ?`)) return;
		try {
			await collRemove([row.id]);
		} catch (e) {
			window.alert(e.message);
			return;
		}
		checked.delete(row.id);
		await reload();
	}
	async function removeRowTag(row, t) {
		try {
			await collPatch(row.id, { tags: (row.tags || []).filter((x) => x !== t) });
		} catch (e) {
			window.alert(e.message);
			return;
		}
		await reload();
	}
	async function promptTagsFor(row) {
		const t = window.prompt(
			`Tags pour ${row.qty} × ${row.name} (séparez par des virgules).\nTags existants : ${$tags.join(', ')}\nVide = retirer tous les tags`,
			(row.tags || []).join(', ')
		);
		if (t === null) return;
		const chosen = t.split(',').map((s) => s.trim()).filter(Boolean);
		chosen.forEach((c) => {
			if (!$tags.includes(c)) saveTags([...$tags, c]);
		});
		try {
			await collPatch(row.id, { tags: [...new Set(chosen)] });
		} catch (e) {
			window.alert(e.message);
			return;
		}
		await reload();
	}

	/* ---- export / import ---- */
	async function onExport() {
		try {
			const j = await collExport();
			const blob = new Blob([JSON.stringify(j, null, 1)], { type: 'application/json' });
			const a = document.createElement('a');
			a.href = URL.createObjectURL(blob);
			a.download = 'mtg_studio_export.json';
			a.click();
		} catch (e) {
			window.alert('Export impossible : ' + e.message);
		}
	}
	function onImportFile(e) {
		const file = e.currentTarget.files[0];
		if (!file) return;
		const rd = new FileReader();
		rd.onload = async () => {
			try {
				await collImport(JSON.parse(String(rd.result)));
				window.alert('Import réussi');
				await reload();
			} catch (err) {
				window.alert('Fichier invalide : ' + err.message);
			}
		};
		rd.readAsText(file);
		e.currentTarget.value = '';
	}

	/* ---- éditeur d'entrée (modale) ---- */
	let ed = $state(null); // { e, prints, curSet, langVal, pool }
	async function openEntryEditor(row) {
		await loadLastPrices();
		let prints = getPrintCache()[norm(row.name)] || [];
		if (!prints.length) {
			try {
				prints = await sfPrints(row.name);
			} catch {
				/* offline */
			}
		}
		if (!prints.length) {
			window.alert('Métadonnées indisponibles pour cette carte.');
			return;
		}
		const curSet = row.set || (prints.find((p) => p.lang === (row.lang || 'en')) || prints[0]).set;
		ed = { e: row, prints, curSet, langVal: row.lang || 'en', pool: prints, langs: [] };
		await refreshEdLangs();
	}
	async function refreshEdLangs() {
		if (!ed) return;
		try {
			const sp = await sfSetPrints(ed.e.name, ed.curSet);
			if (sp.length) ed.pool = sp;
		} catch {
			/* garde pool */
		}
		if (!ed.pool.some((x) => x.set === ed.curSet)) ed.pool = ed.prints.filter((x) => x.set === ed.curSet);
		let list = [...new Set(ed.pool.map((x) => x.lang).filter(Boolean))];
		if (!list.length) list = [...new Set(ed.prints.map((x) => x.lang).filter(Boolean))];
		if (!list.length) list = ['en'];
		if (!list.includes(ed.langVal)) ed.langVal = list.includes('en') ? 'en' : list[0];
		ed.langs = list;
	}
	const edFoilOk = $derived(
		ed
			? (() => {
					const p = ed.pool.find((x) => x.set === ed.curSet && x.lang === ed.langVal) || ed.pool.find((x) => x.set === ed.curSet) || ed.prints[0];
					return (p.finishes || []).includes('foil') || (p.id && dbFoil(p.id) != null);
				})()
			: false
	);
	async function saveEditor() {
		if (!ed) return;
		const cond = /** @type {HTMLSelectElement} */ (document.getElementById('ec-cond'));
		const foil = /** @type {HTMLInputElement} */ (document.getElementById('ec-foil'));
		const signed = /** @type {HTMLInputElement} */ (document.getElementById('ec-signed'));
		const tagsSel = /** @type {HTMLSelectElement} */ (document.getElementById('ec-tags'));
		const patch = {
			set: ed.curSet,
			lang: ed.langVal,
			cond: cond?.value || 'NM',
			foil: !foil?.disabled && !!foil?.checked,
			signed: !!signed?.checked,
			tags: [...(tagsSel?.selectedOptions || [])].map((o) => o.value)
		};
		try {
			await collPatch(ed.e.id, patch);
		} catch (e) {
			window.alert(e.message);
			return;
		}
		ed = null;
		checked.clear();
		await reload();
	}

	/* ---- éditeur en masse ---- */
	const bulkSets = $derived([...new Set(rows.filter((e) => checked.has(e.id)).map((e) => e.set).filter(Boolean))].sort());
	const bulkLangs = $derived([...new Set(rows.filter((e) => checked.has(e.id)).map((e) => e.lang).filter(Boolean))].sort());
	async function saveBulk() {
		/** @param {string} id */
		const g = (id) => /** @type {HTMLSelectElement} */ (document.getElementById(id))?.value;
		const patch = {};
		if (g('be-set')) patch.set = g('be-set');
		if (g('be-lang')) patch.lang = g('be-lang');
		if (g('be-cond')) patch.cond = g('be-cond');
		if (g('be-foil') !== '') patch.foil = g('be-foil') === '1';
		if (g('be-signed') !== '') patch.signed = g('be-signed') === '1';
		try {
			await collBulk([...checked], patch);
		} catch (e) {
			window.alert(e.message);
			return;
		}
		checked.clear();
		bulkOpen = false;
		await reload();
	}
</script>

<div class="panel">
	<div class="row" style="justify-content:space-between;margin-bottom:6px">
		<h2>
			{#if st}Ma collection — {st.qty} exemplaires · {st.distinct} cartes différentes · {eur(st.value)}{#if resp.total !== st.entries}&nbsp;· {resp.total}/{st.entries} groupes affichés{/if}{:else}Ma collection — chargement…{/if}
		</h2>
		<div class="row">
			<button class="btn ghost" type="button" onclick={() => (view = view === 'list' ? 'grid' : 'list')}>
				{view === 'list' ? '▦ Vue vignettes' : '☰ Vue liste'}
			</button>
			<button class="btn ghost" type="button" onclick={onExport}><i class="ic ic-export" aria-hidden="true"></i>Exporter</button>
			<button class="btn ghost" type="button" onclick={() => document.getElementById('impfile')?.click()}><i class="ic ic-import" aria-hidden="true"></i>Importer</button>
			<input type="file" id="impfile" accept=".json" style="display:none" onchange={onImportFile} />
		</div>
	</div>

	<div class="filterbar">
		<div class="suggbox has-ic" style="flex:1;min-width:260px">
			<i class="ic ic-card in-ic" aria-hidden="true"></i>
			<input type="text" aria-label="Rechercher une carte par nom" placeholder="Nom de carte, toutes langues (Lord of Atlantis, Seigneur de l'Atlantide…)" autocomplete="off" value={f.q} oninput={onFqInput} onkeydown={onFqKey} onblur={() => setTimeout(() => (fqSuggOpen = false), 150)} style="width:100%" />
			{#if fqSuggOpen}
				<div class="suggestions">
					{#each fqItems.slice(0, 8) as n, i (n)}
						<div role="option" aria-selected="false" tabindex="-1" onmousedown={(e) => { e.preventDefault(); pickFq(i); }} onkeydown={(e) => e.key === 'Enter' && pickFq(i)}><i class="ic ic-card" aria-hidden="true"></i> {n}</div>
					{/each}
				</div>
			{/if}
		</div>
		<ArtistInput bind:value={f.artist} oncommit={reload} />
		<ColorFilter colors={f.colors} onChange={(cs) => { f.colors = cs; reload(); }} />
		<TypeFilter types={f.types} onChange={(ts) => { f.types = ts; reload(); }} />
		<CmcFilter cmc={f.cmc} onChange={(v) => { f.cmc = v; reload(); }} />
		<PriceRange bind:f bind:this={prRef} oncommit={() => { pageN = 1; fetchPage(); }} />
		<span class="selwrap"><i class="ic ic-etagere sel-ic" aria-hidden="true"></i><select aria-label="Filtrer par extension" value={f.set} onchange={(e) => { f.set = e.currentTarget.value; reload(); }}>
			<option value="">Extension : toutes</option>
			{#each Object.keys((st && st.perSet) || {}).sort((a, b) => String(setNames[a] || a).localeCompare(String(setNames[b] || b), 'fr', { sensitivity: 'base' })) as c (c)}
				<option value={c}>{setNames[c] || c}</option>
			{/each}
		</select></span>
		<select title="Trier la collection" value={sort} onchange={(e) => { sort = e.currentTarget.value; pageN = 1; fetchPage(); }}>
			{#each COLL_SORTS as [v, l] (v)}
				<option value={v}>Tri : {l}</option>
			{/each}
		</select>
		<label class="row" style="gap:6px" title="Ne garder que les cartes de la Reserved List">
			<input type="checkbox" checked={f.reserved} onchange={(e) => { f.reserved = e.currentTarget.checked; reload(); }} /> Reserved List
		</label>
		<select title="Finition foil" value={f.foil} onchange={(e) => { f.foil = e.currentTarget.value; reload(); }}>
			<option value="0">Non foil</option>
			<option value="1">Foil seulement</option>
			<option value="">Foil et non foil</option>
		</select>
		<label class="row" style="gap:6px" title="Ne garder que les exemplaires signés">
			<input type="checkbox" checked={f.signed} onchange={(e) => { f.signed = e.currentTarget.checked; reload(); }} /> Signée
		</label>
		<button class="btn ghost" type="button" onclick={resetFilters}><i class="ic ic-clearfilter" aria-hidden="true"></i>Réinitialiser</button>
	</div>

	<div class="row" style="margin:8px 0">
		<button type="button" class="binderchip {f.tags.length ? '' : 'active'}" onclick={() => chipClick('__all')}>
			Tous{#if st}&nbsp;({st.qty}){/if}
		</button>
		{#each $tags as t (t)}
			<span class="binderchip {f.tags.includes(t) ? 'active' : ''}" title="Filtrer">
				<button type="button" style="all:unset;cursor:pointer" onclick={() => chipClick(t)}>{t} ({tagCounts[t] || 0})</button>
				<button type="button" class="x" title="Supprimer ce tag partout" onclick={() => delTagEverywhere(t)}>✕</button>
			</span>
		{/each}
		<button class="btn ghost" type="button" style="padding:4px 10px" onclick={newTag}><i class="ic ic-tag" aria-hidden="true"></i> tag</button>
	</div>

	{#if checked.size}
		<div class="bulkbar">
			<b>{checked.size} sélectionné(s)</b>
			<button class="btn ghost" type="button" onclick={toggleAllPage}>Tout (dé)sélectionner</button>
			<button class="btn ghost" type="button" onclick={() => checked.clear()}>Aucun</button>
			<select id="bulktags">
				{#each $tags as t (t)}
					<option value={t}>{t}</option>
				{/each}
			</select>
			<button class="btn" type="button" onclick={() => bulkTag(true)}><i class="ic ic-tag" aria-hidden="true"></i> tag</button>
			<button class="btn ghost" type="button" onclick={() => bulkTag(false)}><i class="ic ic-minus" aria-hidden="true"></i> tag</button>
			<button class="btn ghost" type="button" onclick={() => { const sel = rows.filter((e) => checked.has(e.id)); if (sel.length === 1) openEntryEditor(sel[0]); else bulkOpen = true; }}><i class="editic" aria-hidden="true"></i> Modifier</button>
			<button class="btn danger" type="button" onclick={bulkRemove}>Supprimer de la collection</button>
		</div>
	{/if}

	<div class="row" style="margin:6px 0">
		<label class="row" style="gap:6px;cursor:pointer" title="Cocher toutes les cartes affichées (page courante)">
			<input type="checkbox" checked={rows.length > 0 && rows.every((e) => checked.has(e.id))} onchange={toggleAllPage} />
			<span>Sélectionner tout ({rows.length} affiché{rows.length > 1 ? 's' : ''})</span>
		</label>
	</div>

	{#if !loaded}
		{#if err}
			<p class="hint">⚠ {err.message}</p>
		{:else}
			<!-- squelette : même grille que le résultat (pas de shift au chargement) -->
			<div class="collgrid" aria-hidden="true">
				{#each Array(24) as _, i (i)}
					<div class="colltile">
						<div class="skel skelimg"></div>
						<div class="info">
							<div class="skel skelline"></div>
							<div class="skel skelline short"></div>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	{:else if rows.length === 0}
		<p class="hint">Aucune carte ne correspond aux filtres. Collection vide ? Ajoutez des cartes depuis une tuile (recherche avancée, extensions…).</p>
	{:else if view === 'grid'}
		<div class="collgrid">
			{#each rows as e (e.id)}
				<div class="colltile" data-id={e.id}>
					<span class="qtyb">×{e.qty}{e.foil ? ' ✦' : ''}</span>
					<span class="qtyb cp-qall" title="{qtyAll.get(norm(e.name)) || 0} toutes éditions confondues dans la collection"><i class="ic ic-couche" aria-hidden="true"></i>×{qtyAll.get(norm(e.name)) || 0}</span>
					<label class="chkb"><input type="checkbox" class="rowchk" aria-label="Sélectionner {e.name}" checked={checked.has(e.id)} onchange={(ev) => toggleRow(e.id, ev.currentTarget.checked)} /></label>
					{#if e.sfid}
						<button type="button" style="all:unset;cursor:pointer;display:block" onclick={() => showCardInfo(e.name, e.set ? { set: e.set, cn: e.cn, sfid: e.sfid } : undefined)} title={e.name}>
							<CardThumb sfid={e.sfid} size="normal" cls="gridthumb cinfo" alt={e.name} loading="lazy" zoom />
						</button>
					{:else}
						<div style="padding:20px" class="hint">chargement…</div>
					{/if}
					<div class="info">
						<button type="button" style="all:unset;cursor:pointer" class="name cinfo" title={e.name} onclick={() => showCardInfo(e.name, e.set ? { set: e.set, cn: e.cn, sfid: e.sfid } : undefined)}>
							<RarityDot rarity={e.rarity} type_line={e.type_line} />{e.name}
						</button>
						<div class="setline">{e.set ? `${String(e.set).toUpperCase()} ${(e.released_at || '').slice(0, 4)}` : '…'}</div>
						<div class="pillrow">
							<LangFlag code={e.lang} />
							<span class="pill infopill cond-{e.cond || 'NM'}" title="État : {COND_LABEL[e.cond] || e.cond || 'NM'}">{e.cond || 'NM'}</span>
							{#if e.foil}<span class="pill infopill icpill" title="Foil"><i class="ic ic-foil"></i></span>{/if}
							{#if e.signed}<span class="pill infopill icpill" title="Signée"><i class="ic ic-signed"></i></span>{/if}
							{#if e.reserved}<span class="rl-badge">RL</span>{/if}
						</div>
						<div class="pricerow">{#if e.price != null}PU : <b>{eur(e.price)}</b>{:else}…{/if}</div>
						<div class="pricerow">{#if e.price != null}∑ : <b>{eur(e.price * e.qty)}</b>{:else}…{/if}</div>
						<div class="tilerow">
							<div class="qty-ctl">
								<button type="button" onclick={() => qtyStep(e, 'dec')} aria-label="Retirer 1 exemplaire"><i class="ic ic-minus" aria-hidden="true"></i></button><b>{e.qty}</b><button type="button" onclick={() => qtyStep(e, 'inc')} aria-label="Ajouter 1 exemplaire"><i class="ic ic-plus" aria-hidden="true"></i></button>
							</div>
							<button type="button" class="editic" title="Modifier (édition, langue, état, foil, signée, tags)" onclick={() => openEntryEditor(e)}></button>
							<button type="button" class="trash" title="Retirer tout ce groupe de la collection" onclick={() => removeRow(e)}></button>
						</div>
					</div>
				</div>
			{/each}
		</div>
	{:else}
		<table class="coll-list">
			<thead>
				<tr>
					<th scope="col" style="width:3%" aria-label="Sélection"></th><th scope="col" style="width:8%" aria-label="Visuel"></th><th scope="col" style="width:18%">Carte</th><th scope="col" style="width:12%">Édition</th>
					<th scope="col" style="width:12%">Qté</th><th scope="col" style="width:12%">Prix</th><th scope="col" style="width:16%">Valeur</th><th scope="col" style="width:15%">Tags</th><th scope="col" style="width:4%" aria-label="Actions"></th>
				</tr>
			</thead>
			<tbody>
				{#each rows as e (e.id)}
					<tr class="entryrow">
						<td><input type="checkbox" class="rowchk" aria-label="Sélectionner {e.name}" checked={checked.has(e.id)} onchange={(ev) => toggleRow(e.id, ev.currentTarget.checked)} /></td>
						<td>
							{#if e.sfid}
								<button type="button" style="all:unset;cursor:pointer" onclick={() => showCardInfo(e.name, e.set ? { set: e.set, cn: e.cn, sfid: e.sfid } : undefined)}>
									<CardThumb sfid={e.sfid} size="small" cls="collthumb cinfo" alt={e.name} loading="lazy" zoom />
								</button>
							{:else}<span class="hint">…</span>{/if}
						</td>
						<td>
							<div class="cellname">
								<RarityDot rarity={e.rarity} type_line={e.type_line} />
								<button type="button" style="all:unset;cursor:pointer" class="link cinfo" onclick={() => showCardInfo(e.name, e.set ? { set: e.set, cn: e.cn, sfid: e.sfid } : undefined)}>{e.name}</button>
							</div>
							<div class="pillrow">
								<LangFlag code={e.lang} />
								<span class="pill infopill cond-{e.cond || 'NM'}" title="État : {COND_LABEL[e.cond] || e.cond || 'NM'}">{e.cond || 'NM'}</span>
								{#if e.foil}<span class="pill infopill icpill" title="Foil"><i class="ic ic-foil"></i></span>{/if}
								{#if e.signed}<span class="pill infopill icpill" title="Signée"><i class="ic ic-signed"></i></span>{/if}
								{#if e.reserved}<span class="rl-badge" title="Reserved List">RL</span>{/if}
							</div>
						</td>
						<td class="hint">{#if e.set}{String(e.set).toUpperCase()} <span class="pill">{(e.released_at || '').slice(0, 4) || ''}</span>{:else}…{/if}</td>
						<td>
							<div class="qty-ctl">
								<button type="button" onclick={() => qtyStep(e, 'dec')} aria-label="Retirer 1 exemplaire"><i class="ic ic-minus" aria-hidden="true"></i></button><b>{e.qty}</b><button type="button" onclick={() => qtyStep(e, 'inc')} aria-label="Ajouter 1 exemplaire"><i class="ic ic-plus" aria-hidden="true"></i></button>
							</div>
						</td>
						<td class="p">{e.price != null ? eur(e.price) : '…'}</td>
						<td class="p" style="font-weight:600">{e.price != null ? eur(e.price * e.qty) : '…'}</td>
						<td style="max-width:150px">
							{#each e.tags || [] as t (t)}
								<span class="tagchip filled">{t} <button type="button" class="x" title="Retirer ce tag" onclick={() => removeRowTag(e, t)}>✕</button></span>
							{/each}
							{#if !(e.tags || []).length}<span class="hint">—</span>{/if}
							<button class="btn ghost" type="button" style="padding:0 6px;font-size:12px" onclick={() => promptTagsFor(e)} aria-label="Ajouter un tag"><i class="ic ic-plus" aria-hidden="true"></i></button>
						</td>
						<td>
							<button type="button" class="editic" title="Modifier (édition, langue, état, foil, signée, tags)" style="margin-right:14px;margin-bottom:14px" onclick={() => openEntryEditor(e)}></button>
							<button type="button" class="trash" title="Retirer tout ce groupe de la collection" onclick={() => removeRow(e)}></button>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}

	{#if resp && resp.pages > 1}
		<div class="row" style="margin-top:10px;justify-content:space-between;flex-wrap:wrap;gap:8px">
			<span class="hint">Page {resp.page}/{resp.pages} — {resp.total} groupe(s) filtré(s)</span>
			<div class="row" style="gap:6px">
				<button class="btn ghost" type="button" disabled={resp.page <= 1} onclick={() => { pageN = resp.page - 1; fetchPage(); }}>‹ Précédente</button>
				<button class="btn ghost" type="button" disabled={resp.page >= resp.pages} onclick={() => { pageN = resp.page + 1; fetchPage(); }}>Suivante ›</button>
				<select title="Groupes par page" value={String(pageSize)} onchange={(e) => { pageSize = +e.currentTarget.value || 100; pageN = 1; fetchPage(); }}>
					{#each [50, 100, 200, 500] as n (n)}
						<option value={String(n)}>{n} / page</option>
					{/each}
				</select>
			</div>
		</div>
	{/if}
	<p class="hint" style="margin-top:10px">
		{#if resp}Valeur des groupes filtrés : {eur(resp.filteredValue)} — page {resp.page}/{resp.pages} ({rows.length} lignes){:else}Valeur des cartes affichées : calcul…{/if}
	</p>
</div>

{#if ed}
	{@const e = ed.e}
	<div class="modal-bg open" role="presentation" onclick={(ev) => { if (/** @type {HTMLElement} */ (ev.target).classList.contains('modal-bg')) ed = null; }}>
		<div class="modal" role="dialog" aria-label="Modifier {e.name}">
			<button class="close" type="button" onclick={() => (ed = null)} aria-label="Fermer">✕</button>
			<h3 style="margin-bottom:4px">{e.name} — {e.qty} ex.</h3>
			<p class="hint">Choisissez l'édition, la langue (limitée à celles existant dans cette édition), l'état, le foil et la signature. Le n° collecteur est resynchronisé côté serveur.</p>
			<div class="row" style="margin-top:12px;flex-wrap:wrap;gap:10px">
				<label class="row" style="gap:6px"><b>Édition :</b>
					<select value={ed.curSet} onchange={(ev) => { ed.curSet = ev.currentTarget.value; refreshEdLangs(); }}>
						{#each [...new Map(ed.prints.map((p) => [p.set, p])).values()].sort((a, b) => String(a.set_name || a.set).localeCompare(String(b.set_name || b.set))) as p (p.set)}
							{@const code = p.set}
							{@const name = p.set_name || p.set}
							<option value={code}>{name} ({code.toUpperCase()})</option>
						{/each}
					</select>
				</label>
				<label class="row" style="gap:6px"><b>Langue :</b>
					<select id="ec-lang" value={ed.langVal} onchange={(ev) => { ed.langVal = ev.currentTarget.value; refreshEdLangs(); }} title="Langues disponibles pour cette carte dans l'édition sélectionnée">
						{#each ed.langs as lg (lg)}
							<option value={lg}>{LANGS[lg] || lg}</option>
						{/each}
					</select>
				</label>
				<label class="row" style="gap:6px"><b>État :</b>
					<select id="ec-cond">
						{#each CONDS as [v, l] (v)}
							<option value={v} selected={v === (e.cond || 'NM')}>{v} — {l}</option>
						{/each}
					</select>
				</label>
				<label class="row" style="gap:6px;opacity:{edFoilOk ? 1 : 0.45}" title={edFoilOk ? 'Cette impression existe en foil' : "Cette impression n'existe pas en foil"}>
					<input type="checkbox" id="ec-foil" disabled={!edFoilOk} checked={e.foil} /> Foil
				</label>
				<label class="row" style="gap:6px"><input type="checkbox" id="ec-signed" checked={e.signed} /> Signée</label>
				<label class="row" style="gap:6px"><b>Tags :</b>
					<select id="ec-tags" multiple size={Math.min(6, Math.max(3, $tags.length))} style="min-width:160px">
						{#each $tags as t (t)}
							<option selected={(e.tags || []).includes(t)}>{t}</option>
						{/each}
					</select>
				</label>
				<button class="btn ghost" type="button" onclick={() => { const n = window.prompt('Nom du tag ?'); if (n && n.trim()) saveTags([...new Set([...$tags, n.trim()])]); }}><i class="ic ic-tag" aria-hidden="true"></i> tag</button>
				<button class="btn" type="button" onclick={saveEditor}>Enregistrer</button>
			</div>
		</div>
	</div>
{/if}

{#if bulkOpen}
	<div class="modal-bg open" role="presentation" onclick={(ev) => { if (/** @type {HTMLElement} */ (ev.target).classList.contains('modal-bg')) bulkOpen = false; }}>
		<div class="modal" role="dialog" aria-label="Modifier en masse">
			<button class="close" type="button" onclick={() => (bulkOpen = false)} aria-label="Fermer">✕</button>
			<h3 style="margin-bottom:4px">Modifier {checked.size} groupe(s)</h3>
			<p class="hint">« Ne pas changer » laisse le champ tel quel. Édition/langue resynchronisent le n° collecteur côté serveur.</p>
			<div class="row" style="margin-top:12px;flex-wrap:wrap;gap:10px">
				<label class="row" style="gap:6px"><b>Édition :</b>
					<select id="be-set"><option value="">Ne pas changer</option>{#each bulkSets as c (c)}<option value={c}>{c.toUpperCase()}</option>{/each}</select>
				</label>
				<label class="row" style="gap:6px"><b>Langue :</b>
					<select id="be-lang"><option value="">Ne pas changer</option>{#each bulkLangs as l (l)}<option value={l}>{LANGS[l] || l}</option>{/each}</select>
				</label>
				<label class="row" style="gap:6px"><b>État :</b>
					<select id="be-cond"><option value="">Ne pas changer</option>{#each CONDS as [v, l] (v)}<option value={v}>{v} — {l}</option>{/each}</select>
				</label>
				<label class="row" style="gap:6px"><b>Foil :</b>
					<select id="be-foil"><option value="">Ne pas changer</option><option value="1">Foil</option><option value="0">Non foil</option></select>
				</label>
				<label class="row" style="gap:6px"><b>Signée :</b>
					<select id="be-signed"><option value="">Ne pas changer</option><option value="1">Signée</option><option value="0">Non signée</option></select>
				</label>
				<button class="btn" type="button" onclick={saveBulk}>Enregistrer</button>
			</div>
		</div>
	</div>
{/if}

<style>
	/* squelette de chargement de la grille (gabarit identique aux tuiles réelles) */
	.skelimg {
		width: 100%;
		aspect-ratio: 488 / 680; /* même ratio que .gridthumb */
		border-radius: 8px 8px 0 0;
	}
	.skelline {
		height: 12px;
		margin-top: 6px;
	}
	.skelline.short {
		width: 60%;
	}
</style>
