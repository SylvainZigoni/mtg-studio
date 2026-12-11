<script>
	/* Vue Archétypes — profil d'archétype MTGTop8 (portage de js/views/archetypes.js, dev-archetype).
	   Barre de filtres : format + archétype (selects, compteurs via /api/decks/stats sur la période),
	   jauge de dates à 2 curseurs + date pickers (EvRange), bouton « Masquer < 5 % ».
	   Panneau unique : DeckViewer en page — mode agrégé (liste main+side fusionnée, quantités
	   moyennes + taux de présence via /api/decks/arch?limit=2000) ou deck sélectionné dans le
	   tableau de droite (joueur, date, joueurs, position ; pagination 25/page via /api/decks/search). */
	import { onMount } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { page } from '$app/state';
	import { FMT_NAMES, fmtName, frDate, norm, isoOf } from '#lib/model/util.js';
	import { decksMeta, decksStats, decksArch, decksSearch, decksDeck } from '#lib/api/decks.js';
	import { collQtyNames } from '#lib/api/collection.js';
	import { gatherMeta, parseLists, analyzeLists } from '#lib/model/decks.js';
	import DeckViewer from '#lib/components/DeckViewer.svelte';
	import EvRange from '#lib/components/EvRange.svelte';

	const fmtN = (v) => (v || 0).toLocaleString('fr-FR');
	const LOW_TX = 0.05; // seuil du bouton « Masquer < 5 % » (taux de présence)
	const TBL_LIMIT = 25; // decks par page, comme l'onglet Decks MTGTop8

	let bounds = $state({ min: 0, max: 0 }); // bornes en ordinaux de jours (/api/decks/meta)
	let ar = $state({ fmt: 'PAU', arch: null, deck: null, page: 1, low5: false, dateFrom: null, dateTo: null });
	let archOpts = $state({ list: [], total: 0 }); // archétypes du format sur la période courante
	let agg = $state(null); // { rows, total } — cartes agrégées courantes de l'archétype
	let qtyMap = $state(new Map()); // quantités collection des cartes de l'archétype (pastilles)
	let tbl = $state(null); // { rows, total, page, pages } — decks du tableau de droite
	let deckView = $state(null); // { main, side, a } — deck sélectionné dans le tableau
	let loading = $state(false);
	let err = $state(null);

	const edh = $derived(ar.fmt === 'EDH');
	const sideLabel = $derived(edh ? 'Commander' : 'Sideboard');

	async function loadFmtMeta() {
		try {
			const m = await decksMeta();
			if (m.minDate && m.maxDate) bounds = { min: ord(m.minDate), max: ord(m.maxDate) };
		} catch {
			/* mtgtop8.sqlite absent : 503 */
		}
	}
	const ord = (iso) => {
		const p = String(iso).split('-').map(Number);
		return Math.floor(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000) + 719163;
	};

	/* archétypes du format courant + nb de decks, sur la plage de dates courante (top 500) */
	async function archOptions() {
		const q = { fmt: ar.fmt };
		if (ar.dateFrom != null) q.dateFrom = isoOf(ar.dateFrom);
		if (ar.dateTo != null) q.dateTo = isoOf(ar.dateTo);
		try {
			const j = await decksStats(q);
			return { list: j.archetypes || [], total: j.total || 0 };
		} catch {
			return { list: [], total: 0 };
		}
	}

	/* libellé d'option : « Archétype (N decks · P %) » — P = part du metagame sur la période */
	function archOptionLabel(a, total) {
		const pct = total ? (a.n / total) * 100 : 0;
		const ptxt = pct > 0 && pct < 10 ? pct.toFixed(1).replace('.', ',') + ' %' : Math.round(pct) + ' %';
		return `${a.arch} (${a.n.toLocaleString('fr-FR')} decks · ${ptxt})`;
	}

	/* données de l'archétype : cartes agrégées (sideboard toujours inclus, limit=2000 pour des
	   totaux de groupe exacts) + 1ʳᵉ page du tableau des decks */
	async function renderArch() {
		loading = true;
		err = null;
		ar.deck = null;
		deckView = null;
		ar.page = 1;
		const qa = { fmt: ar.fmt, arch: ar.arch, side: '1', limit: '2000' };
		if (ar.dateFrom != null) qa.dateFrom = isoOf(ar.dateFrom);
		if (ar.dateTo != null) qa.dateTo = isoOf(ar.dateTo);
		let ja;
		try {
			ja = await decksArch(qa);
		} catch (e) {
			err = e;
			loading = false;
			return;
		}
		await fetchTable();
		const total = ja.total; // échantillon = nb de decks de l'archétype
		const rows = (ja.cards || [])
			.map((c) => {
				const taux = total ? c.decks / total : 0; // taux de présence global (main ∪ side)
				const tauxMain = total ? c.decksMain / total : 0;
				const tauxSide = total ? c.decksSide / total : 0;
				const moyMain = c.decksMain ? c.qtyMain / c.decksMain : 0; // nb moyen quand listée
				const moySide = c.decksSide ? c.qtySide / c.decksSide : 0;
				const nbMain = tauxMain * moyMain; // nb carte = taux × nombre moyen (= qtyMain/total)
				const nbSide = tauxSide * moySide;
				return { n: c.card, taux, tauxMain, tauxSide, moyMain, moySide, nbMain, nbSide, nb: nbMain + nbSide };
			})
			.sort((a, b) => b.taux - a.taux || b.nb - a.nb);
		agg = { rows, total };
		await gatherMeta([...new Set(rows.map((r) => r.n))]);
		qtyMap = await collQtyNames(rows.map((r) => r.n)); // pastille « possédée » via /api/collection/qty
		loading = false;
	}

	/* page courante du tableau des decks (search paginé, tri date décroissante, filtré par la jauge) */
	async function fetchTable() {
		const q = {
			view: 'decks',
			fmt: ar.fmt,
			arch: ar.arch,
			sort: 'date',
			dir: 'desc',
			page: String(ar.page || 1),
			limit: String(TBL_LIMIT)
		};
		if (ar.dateFrom != null) q.dateFrom = isoOf(ar.dateFrom);
		if (ar.dateTo != null) q.dateTo = isoOf(ar.dateTo);
		const j = await decksSearch(q);
		const total = j.total || 0;
		tbl = { rows: j.rows || [], total, page: j.page || ar.page || 1, pages: Math.max(1, Math.ceil(total / TBL_LIMIT)) };
	}

	/* mode agrégé : listes main/side filtrées (bouton < 5 %), need + cardStats pour le DeckViewer */
	const aggView = $derived.by(() => {
		if (!agg) return null;
		const list = [];
		const sideList = [];
		const need = new SvelteMap();
		const cardStats = new SvelteMap();
		for (const r of agg.rows) {
			if (r.nbMain > 0 && (!ar.low5 || r.tauxMain >= LOW_TX)) list.push([r.n, r.nbMain]);
			if (r.nbSide > 0 && (!ar.low5 || r.tauxSide >= LOW_TX)) sideList.push([r.n, r.nbSide]);
			const k = norm(r.n);
			need.set(k, [r.n, r.nb, Math.min(qtyMap.get(k) || 0, r.nb)]);
			cardStats.set(k, {
				main: { taux: r.tauxMain, moy: r.moyMain, nb: r.nbMain },
				side: { taux: r.tauxSide, moy: r.moySide, nb: r.nbSide }
			});
		}
		return { main: list, side: sideList, a: { need, qtyMap }, cardStats };
	});

	/* vue courante du DeckViewer : deck sélectionné, sinon agrégat */
	const cur = $derived(ar.deck ? deckView : aggView);

	const pageBtns = $derived.by(() => {
		if (!tbl) return [];
		const { page, pages } = tbl;
		const win = 2;
		const btns = [];
		for (let p = 1; p <= pages; p++) {
			if (p === 1 || p === pages || (p >= page - win && p <= page + win)) btns.push({ p, label: String(p) });
			else if (btns.length && btns[btns.length - 1].label !== '…') btns.push({ p: null, label: '…' });
		}
		return btns;
	});

	async function onFmtChange(e) {
		ar.fmt = e.currentTarget.value;
		ar.arch = null;
		ar.deck = null;
		agg = null;
		tbl = null;
		archOpts = await archOptions();
	}
	async function onArchChange(e) {
		ar.arch = e.currentTarget.value || null;
		if (ar.arch) await renderArch();
	}
	async function onRangeCommit() {
		// la plage de dates re-filtre l'archétype (cartes) et le tableau des decks + les compteurs du dropdown
		archOpts = await archOptions();
		if (ar.arch) await renderArch();
	}
	async function gotoPage(p) {
		if (!tbl || p === ar.page || p < 1 || p > tbl.pages) return;
		ar.page = p;
		await fetchTable();
	}
	async function openDeck(did) {
		if (ar.deck && ar.deck[0] === did) return;
		try {
			const j = await decksDeck(did);
			if (!j || !j.deck) return;
			const d = j.deck;
			const { main, side } = parseLists(d[10], d[11]);
			await gatherMeta([...new Set([...main, ...side].map(([n]) => n))]);
			const qm = await collQtyNames([...new Set([...main, ...side].map(([n]) => n))]);
			deckView = { main, side, a: analyzeLists(main, side, true, qm) };
			ar.deck = d;
		} catch {
			/* deck introuvable : ignoré */
		}
	}

	onMount(async () => {
		await loadFmtMeta();
		if (ar.dateFrom === null) {
			ar.dateFrom = bounds.min;
			ar.dateTo = bounds.max;
		}
		// deep-link ?fmt=PAU&arch=Gruul Aggro
		const q = page.url.searchParams;
		if (q.get('fmt') && FMT_NAMES[q.get('fmt')]) ar.fmt = q.get('fmt');
		archOpts = await archOptions();
		if (q.get('arch')) ar.arch = q.get('arch');
		if (ar.arch) await renderArch();
	});
</script>

{#snippet archHead()}
	<div class="col">
		<h2 class="dv-h2"><i class="ic ic-top8" aria-hidden="true"></i><span class="ar-prefix">Archétype :</span> {ar.arch} <span class="fmt">{fmtName(ar.fmt)}</span></h2>
		<p class="hint" style="margin:4px 0 0">
			{fmtN(tbl?.total || 0)} decks · {agg?.rows.length || 0} cartes suivies (main + {edh ? 'commander' : 'sideboard'}) ·
			quantités moyennes
		</p>
	</div>
{/snippet}

{#snippet decksTable()}
	<div class="dvh-group">
		<h4>
			<span
				class="link"
				role="button"
				tabindex="0"
				title="Retour à l’archétype (liste agrégée)"
				onclick={() => { ar.deck = null; }}
				onkeydown={(e) => { if (e.key === 'Enter') ar.deck = null; }}
			>{ar.arch}</span>
			<span class="cnt">({fmtN(tbl?.total || 0)} decks)</span><span class="rule"></span>
		</h4>
		<div class="archdecks">
			<table>
				<thead><tr><th class="c-nom">Joueur</th><th class="c-date">Date</th><th class="c-nb">Joueurs</th><th class="c-pos">Pos</th></tr></thead>
				<tbody>
					{#each tbl?.rows || [] as d (d[0])}
						<tr data-did={d[0]} class={ar.deck && ar.deck[0] === d[0] ? 'active' : ''} onclick={() => openDeck(d[0])}>
							<td class="c-nom" title="{d[3] || ''} — {d[5] || ''}">{d[5] || '—'}</td>
							<td class="c-date">{frDate(d[8])}</td>
							<td class="c-nb">{d[12] == null ? '—' : d[12]}</td>
							<td class="c-pos">#{d[2]}</td>
						</tr>
					{:else}
						<tr><td colspan="4" class="hint">Aucun deck.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
		<div class="row archpg">
			<button type="button" class="btn ghost" disabled={!tbl || tbl.page <= 1} onclick={() => gotoPage(tbl.page - 1)}>Précédent</button>
			{#each pageBtns as b, i (i)}
				{#if b.p === null}
					<span class="hint">…</span>
				{:else}
					<button type="button" class="btn ghost pg{b.p === tbl.page ? ' active' : ''}" onclick={() => gotoPage(b.p)}>{b.label}</button>
				{/if}
			{/each}
			<button type="button" class="btn ghost" disabled={!tbl || tbl.page >= tbl.pages} onclick={() => gotoPage(tbl.page + 1)}>Suivant</button>
			<span class="hint">Page {tbl?.page || 1}/{tbl?.pages || 1} - {fmtN(tbl?.total || 0)} decks</span>
		</div>
	</div>
{/snippet}

<div class="panel ar-filters">
	<div class="row ar-frow">
		<span class="selwrap"><i class="ic ic-trophy sel-ic" aria-hidden="true"></i><select id="a-fmt" title="Format" value={ar.fmt} onchange={onFmtChange}>
			{#each Object.entries(FMT_NAMES) as [k, v] (k)}
				<option value={k}>{v}</option>
			{/each}
		</select></span>
		<span class="selwrap"><i class="ic ic-top8 sel-ic" aria-hidden="true"></i><select id="a-arch" title="Archétype" value={ar.arch || ''} onchange={onArchChange}>
			<option value="">Archétype…</option>
			{#each archOpts.list as a (a.arch)}
				<option value={a.arch}>{archOptionLabel(a, archOpts.total)}</option>
			{/each}
		</select></span>
		<button
			type="button"
			class="btn ghost{ar.low5 ? ' active' : ''}"
			id="a-low5"
			title="Masquer les cartes dont l’intégration est inférieure à 5 %"
			onclick={() => (ar.low5 = !ar.low5)}
		><i class="ic ic-eyeoff" aria-hidden="true"></i>Masquer les cartes dont l’intégration est inférieure à 5 %</button>
	</div>
	<EvRange min={bounds.min} max={bounds.max} bind:from={ar.dateFrom} bind:to={ar.dateTo} oncommit={onRangeCommit} />
</div>

<div id="a-body">
	{#if ar.arch}
		<div class="panel" id="archdv">
			{#if loading && !cur}
				<p class="hint">Chargement…</p>
			{:else if err}
				<p class="hint">⚠ Analyse indisponible (GET /api/decks/arch){err.status === 503 ? ' (mtgtop8.sqlite absent : lancez le scraping depuis Paramètres)' : ''}.</p>
			{:else if cur}
				<DeckViewer
					d={ar.deck || null}
					main={cur.main}
					side={cur.side}
					a={cur.a}
					cardStats={ar.deck ? null : cur.cardStats}
					sideInList
					sideFirst={edh}
					{sideLabel}
					head={ar.deck ? null : archHead}
					right={decksTable}
				/>
			{/if}
		</div>
	{:else}
		<div class="panel">
			<p class="hint">
				Choisissez un archétype dans le menu ci-dessus ({archOpts.list.length} archétypes en {fmtName(ar.fmt)} ·
				{fmtN(archOpts.total)} decks sur la période).
			</p>
		</div>
	{/if}
</div>
