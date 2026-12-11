<script>
	/* Vue Decks MTGTop8 — recherche de tournois/decks (view=events|decks), panneau
	   archétypes, KPI, lignes dépliables, tri par en-têtes, pagination serveur (keyset date).
	   Portage de vDecks/renderT8Results/renderT8Player (js/views/decks.js).
	   Le clic sur un deck ouvre le DeckViewer partagé en modale (showDeckByDid). */
	import { onMount } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { norm, frDate, FMT_NAMES } from '#lib/model/util.js';
	import { decksMeta, decksSearch, decksNames } from '#lib/api/decks.js';
	import { showDeckByDid } from '#lib/stores/deckviewer.js';
	import EvRange from '#lib/components/EvRange.svelte';

	const fmtN = (v) => (v || 0).toLocaleString('fr-FR');
	const T8_BUCKETS = [['ALL', 'Nombre de joueur'], ['gt19', '+19 joueurs'], ['gt49', '+49 joueurs'], ['gt99', '+99 joueurs'], ['gt199', '+199 joueurs']];
	const T8_COLS = [['date', 'Date'], ['fmt', 'Format'], ['name', 'Nom du tournoi'], ['place', 'Lieu'], ['players', 'Joueurs']];
	const T8_COLW = [10, 8, 45, 25, 10, 2];
	const T8_PCOLS = [['player', 'Nom'], ['date', 'Date'], ['fmt', 'Format'], ['evname', 'Nom du tournoi'], ['deck', 'Deck joué'], ['rank', 'Rang'], ['players', 'Joueurs']];
	const T8_PCOLW = [14, 12, 8, 30, 20, 6, 10];
	const FMT_SHORT = { MO: 'MOD', LE: 'LEG', VI: 'VIN', PAU: 'PAU', PEA: 'PEA', PREM: 'PRE', EDH: 'DC' };
	const fmtShort = (c) => FMT_SHORT[c] || String(c || '').slice(0, 3).toUpperCase();

	let FMT_META = $state(null);
	let bounds = $state({ min: 0, max: 0 }); // bornes en ordinaux de jours
	let t8 = $state({ mode: 'ev', fmts: [], players: 'ALL', q: '', arch: null, dateFrom: null, dateTo: null, sortCol: 'date', sortDir: 'desc', page: 1 });
	let cursors = $state([]);
	let open = new SvelteSet();
	let eventDecks = $state({}); // eid -> rows chargées
	let j = $state(null); // dernière réponse /api/decks/search
	let loading = $state(false);
	let err = $state(null);
	let fmtDdOpen = $state(false);
	let sugg = $state({ items: [], open: false, mode: null });

	const isDecks = $derived(t8.mode !== 'ev' || !!t8.arch);
	const fmtLabel = (c) => (FMT_META && FMT_META.find((f) => f.code === c)?.name) || FMT_NAMES[c] || c;
	const isoOf = (o) => new Date((o - 719163) * 86400000).toISOString().slice(0, 10);
	const ordOf = (iso) => {
		const p = String(iso).split('-').map(Number);
		return Math.floor(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000) + 719163;
	};

	async function loadFmtMeta() {
		if (FMT_META !== null) return;
		try {
			const m = await decksMeta();
			FMT_META = m.formats || [];
			if (m.minDate && m.maxDate) bounds = { min: ordOf(m.minDate), max: ordOf(m.maxDate) };
		} catch {
			/* mtgtop8.sqlite absent : 503 */
		}
		if (!FMT_META) FMT_META = [];
	}

	async function fetchT8() {
		loading = true;
		err = null;
		const q = {};
		q.view = isDecks ? 'decks' : 'events';
		if (t8.fmts.length) q.fmt = t8.fmts.join(',');
		if (t8.players && t8.players !== 'ALL') q.players = t8.players;
		if (t8.mode === 'cd') {
			if (t8.q) q.card = t8.q;
		} else if (t8.mode === 'ev') {
			if (t8.q) q[isDecks ? 'evq' : 'q'] = t8.q;
		} else if (t8.q) q.q = t8.q;
		if (t8.arch) q.arch = t8.arch;
		if (t8.dateFrom != null) q.dateFrom = isoOf(t8.dateFrom);
		if (t8.dateTo != null) q.dateTo = isoOf(t8.dateTo);
		q.sort = t8.sortCol === 'deck' ? 'name' : t8.sortCol;
		q.dir = t8.sortDir;
		q.page = String(t8.page || 1);
		q.limit = '25';
		if (t8.sortCol === 'date') {
			const cur = cursors[t8.page - 2];
			if (cur) {
				const cp = cur.split('|');
				q.afterDate = cp[0];
				q.afterId = cp[1];
			}
		}
		try {
			j = await decksSearch(q);
			// curseur keyset = dernière ligne de la page
			const lr = j.rows[j.rows.length - 1];
			if (lr) {
				cursors[t8.page - 1] = isDecks ? lr[8] + '|' + lr[0] : lr.date + '|' + lr.eid;
				cursors.length = t8.page;
			}
		} catch (e) {
			err = e;
			j = null;
		} finally {
			loading = false;
		}
	}

	async function reload() {
		t8.page = 1;
		cursors = [];
		await fetchT8();
	}

	async function loadEventDecks(eid) {
		if (eventDecks[eid]) return;
		try {
			const r = await decksSearch({ view: 'decks', eid: String(eid), sort: 'rank', dir: 'asc', limit: '50' });
			eventDecks = { ...eventDecks, [eid]: r.rows || [] };
		} catch {
			eventDecks = { ...eventDecks, [eid]: [] };
		}
	}

	function toggleEvent(eid) {
		if (open.has(eid)) open.delete(eid);
		else {
			open.add(eid);
			loadEventDecks(eid);
		}
	}

	function setSort(c) {
		if (t8.sortCol === c) t8.sortDir = t8.sortDir === 'desc' ? 'asc' : 'desc';
		else {
			t8.sortCol = c;
			t8.sortDir = c === 'date' ? 'desc' : 'asc';
		}
		reload();
	}

	/* autocomplétion joueur/carte depuis mtgtop8.sqlite */
	let suggT = null;
	async function onSuggInput(mode, e) {
		const q = e.currentTarget.value.trim();
		clearTimeout(suggT);
		if (q.length < 2) {
			sugg = { items: [], open: false, mode };
			return;
		}
		suggT = setTimeout(async () => {
			try {
				const r = await decksNames(mode === 'cd' ? 'card' : 'player', q);
				sugg = { items: (r.names || []).slice(0, 8), open: true, mode };
			} catch {
				sugg = { items: [], open: false, mode };
			}
		}, 280);
	}
	function pickSugg(name) {
		t8.q = name;
		sugg = { items: [], open: false, mode: null };
		reload();
	}

	/* active un mode de recherche (radio OU clic dans le champ texte : un clic sur
	   l'input disabled remonte au span .gosearch) */
	function setMode(m) {
		if (t8.mode === m) return;
		t8.mode = m;
		t8.q = '';
		t8.arch = null;
		reload();
	}

	function doSearch() {
		reload();
	}

	onMount(async () => {
		await loadFmtMeta();
		if (t8.dateFrom === null) {
			t8.dateFrom = bounds.min;
			t8.dateTo = bounds.max;
		}
		await fetchT8();
	});

	const pages = $derived(j ? Math.max(1, Math.ceil(j.total / 25)) : 1);
	const archList = $derived.by(() => {
		if (!j) return [];
		const am = new SvelteMap();
		for (const x of j.archs || []) {
			const k = x.arch || '(sans archétype)';
			am.set(k, (am.get(k) || 0) + x.n);
		}
		return [...am.entries()].sort((x, y) => y[1] - x[1] || norm(x[0]).localeCompare(norm(y[0])));
	});
</script>

<div class="panel">
	<div class="row t8f">
		<div class="dd" class:open={fmtDdOpen}>
			<button type="button" class="btn ghost" onclick={() => (fmtDdOpen = !fmtDdOpen)}>
				<i class="ic ic-trophy" aria-hidden="true"></i>{t8.fmts.length ? `Format · ${t8.fmts.length} coché${t8.fmts.length > 1 ? 's' : ''} ▾` : 'Format ▾'}
			</button>
			{#if fmtDdOpen}
				<div class="ddmenu">
					<label><input type="checkbox" checked={t8.fmts.length === 0} onchange={(e) => { if (e.currentTarget.checked) { t8.fmts = []; reload(); } }} /> Tous les formats</label>
					{#each [...(FMT_META || []).map((f) => f.code)].sort((x, y) => fmtLabel(x).localeCompare(fmtLabel(y))) as f (f)}
						<label><input type="checkbox" class="fmtchk" value={f} checked={t8.fmts.includes(f)} onchange={(e) => { t8.fmts = e.currentTarget.checked ? [...t8.fmts, f] : t8.fmts.filter((x) => x !== f); reload(); }} /> {fmtLabel(f)}</label>
					{/each}
				</div>
			{/if}
		</div>
		<span class="selwrap"><i class="ic ic-users sel-ic" aria-hidden="true"></i><select value={t8.players} onchange={(e) => { t8.players = e.currentTarget.value; reload(); }}>
			{#each T8_BUCKETS as [v, l] (v)}
				<option value={v}>{l}</option>
			{/each}
		</select></span>
		{#each [['ev', 'Rechercher un tournoi'], ['pl', 'Rechercher un joueur'], ['cd', 'Rechercher une carte']] as [m, ph] (m)}
			<span class="gosearch-wrap">
				<input type="radio" name="t8mode" value={m} class="t8radio" checked={t8.mode === m} title="Recherche : {ph.replace('Rechercher un ', '')}" onchange={() => setMode(m)} />
				<span class="gosearch">
					<i class="ic mode-ic {m === 'ev' ? 'ic-listing' : m === 'pl' ? 'ic-user' : 'ic-card'}" aria-hidden="true"></i>
					<input type="text" id="t8q-{m}" placeholder={ph} value={t8.mode === m ? t8.q : ''} readonly={t8.mode !== m} onfocus={() => setMode(m)}
						oninput={(e) => { t8.q = e.currentTarget.value; if (m === 'pl' || m === 'cd') onSuggInput(m, e); }}
						onkeydown={(e) => { if (e.key === 'Enter') doSearch(); }}
						onblur={() => setTimeout(() => { if (sugg.mode === m) sugg = { items: [], open: false, mode: null }; }, 150)} />
					<button type="button" class="btn" disabled={t8.mode !== m} title="Lancer la recherche" onclick={doSearch}>Go</button>
					{#if (m === 'cd' || m === 'pl') && sugg.open && sugg.mode === m}
						<div class="suggestions">
							{#each sugg.items as n (n)}
								<div role="option" aria-selected="false" tabindex="-1" onmousedown={(e) => { e.preventDefault(); pickSugg(n); }} onkeydown={(e) => { if (e.key === 'Enter') pickSugg(n); }}><i class="ic {m === 'cd' ? 'ic-card' : 'ic-user'}" aria-hidden="true"></i> {n}</div>
							{/each}
						</div>
					{/if}
				</span>
			</span>
		{/each}
	</div>
	<EvRange min={bounds.min} max={bounds.max} bind:from={t8.dateFrom} bind:to={t8.dateTo} oncommit={() => reload()} />
</div>

<div class="t8grid">
	<div>
		<div class="panel t8kpi">
			{#if loading && !j}
				<div class="t8loading"><div class="spin"></div></div>
			{:else if j}
				<div class="big">{fmtN(j.total)} {isDecks ? (j.total > 1 ? 'decks trouvés' : 'deck trouvé') : (j.total > 1 ? 'tournois trouvés' : 'tournoi trouvé')}</div>
				<div class="big2">{fmtN(j.decksTotal || j.eventsTotal || 0)} {isDecks ? 'tournois' : 'decks'}{#if t8.mode === 'cd' && t8.q}&nbsp;· « {t8.q} »{/if}{#if t8.mode === 'ev' && t8.arch}&nbsp;· {t8.arch}{/if}</div>
			{:else}
				<div class="big">—</div>
			{/if}
		</div>
		<div class="panel archpanel">
			<h3 class="sub" style="margin-top:0"><i class="ic ic-top8" aria-hidden="true"></i>Archétype</h3>
			<div class="archlist">
				{#if archList.length}
					{#each archList as [aName, n] (aName)}
						<div class="arch-item{t8.arch === aName ? ' active' : ''}" role="button" tabindex="0" title="Filtrer sur cet archétype" onclick={() => { t8.arch = t8.arch === aName ? null : aName; reload(); }} onkeydown={(e) => { if (e.key === 'Enter') { t8.arch = t8.arch === aName ? null : aName; reload(); } }}>
							<span>{aName}</span><span class="hint">{fmtN(n)} deck{n > 1 ? 's' : ''} · {j && (j.decksTotal || j.total) ? Math.round((n / (j.decksTotal || j.total)) * 100) : 0}%</span>
						</div>
					{/each}
				{:else}
					<p class="hint">Aucun deck dans les résultats filtrés.</p>
				{/if}
			</div>
		</div>
	</div>
	<div class="panel">
		<h3 class="sub" style="margin-top:0">{isDecks ? (t8.mode === 'ev' ? 'Decks de l’archétype' : 'Liste des decks') : 'Liste des tournois'}</h3>
		<div class="t8results">
			{#if loading}
				<div class="t8loading"><div class="spin"></div><p class="hint" style="margin:0">Recherche en cours…</p></div>
			{:else if err}
				<p class="hint">⚠ {err.message}{err.status === 503 ? ' (mtgtop8.sqlite absent : lancez le scraping depuis Paramètres)' : ''}</p>
			{:else if !j || !j.rows || !j.rows.length}
				<p class="hint">Aucun résultat ne correspond aux filtres.</p>
			{:else if !isDecks}
				<div class="evscroll">
					<table class="evtable">
						<colgroup>{#each T8_COLW as w, i (i)}<col style="width:{w}%" />{/each}</colgroup>
						<thead>
							<tr>
								{#each T8_COLS as [c, label] (c)}
									<th class="c-{c}" style="text-align:center"><button type="button" style="all:unset;cursor:pointer" onclick={() => setSort(c)}>{#if c === 'players'}<i class="ic ic-users" aria-hidden="true"></i>{:else}{label}{/if}{#if t8.sortCol === c}&nbsp;<span class="arr">{t8.sortDir === 'desc' ? '▼' : '▲'}</span>{/if}</button></th>
								{/each}
								<th class="c-chev" style="text-align:center"></th>
							</tr>
						</thead>
						<tbody>
							{#each j.rows as e (e.eid)}
								<tr class="evrow{open.has(e.eid) ? ' open' : ''}" onclick={() => toggleEvent(e.eid)}>
									<td class="c-date" style="text-align:center">{frDate(e.date)}</td>
									<td class="c-fmt" style="text-align:center"><span class="fmt">{fmtShort(e.fmt)}</span></td>
									<td class="c-name">{e.name || ''}</td>
									<td class="c-place" title={e.place || ''}>{e.place || '—'}</td>
									<td class="c-players" style="text-align:center">{e.players == null ? '—' : e.players}</td>
									<td class="c-chev" style="text-align:center"><span class="chev">▸</span></td>
								</tr>
								{#if open.has(e.eid)}
									<tr class="evdetail"><td colspan="6">
										{#if eventDecks[e.eid]}
											{#if eventDecks[e.eid].length}
												<table class="decksub">
													<thead><tr><th>#</th><th>Deck</th><th>Archétype</th><th>Joueur</th></tr></thead>
													<tbody>
														{#each eventDecks[e.eid] as d (d[0])}
																<tr class="dkrow" onclick={() => showDeckByDid(+d[0])}><td>#{d[2]}</td><td>{d[3] || ''}</td><td class="arch">{d[4] || '—'}</td><td>{d[5] || ''}</td></tr>
														{/each}
													</tbody>
												</table>
											{:else}
												<p class="hint">Aucun deck référencé.</p>
											{/if}
										{:else}
											<p class="hint">Chargement…</p>
										{/if}
									</td></tr>
								{/if}
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<div class="evscroll">
					<table class="evtable ptable">
						<colgroup>{#each T8_PCOLW as w, i (i)}<col style="width:{w}%" />{/each}</colgroup>
						<thead>
							<tr>
								{#each T8_PCOLS as [c, label] (c)}
									<th class="c-{c}" style="text-align:center"><button type="button" style="all:unset;cursor:pointer" onclick={() => setSort(c)}>{#if c === 'players'}<i class="ic ic-users" aria-hidden="true"></i>{:else}{label}{/if}{#if t8.sortCol === c}&nbsp;<span class="arr">{t8.sortDir === 'desc' ? '▼' : '▲'}</span>{/if}</button></th>
								{/each}
							</tr>
						</thead>
						<tbody>
							{#each j.rows as d (d[0])}
								<tr class="dkrow2" onclick={() => showDeckByDid(+d[0])}>
									<td class="c-player">{d[5] || ''}</td>
									<td class="c-date" style="text-align:center">{frDate(d[8])}</td>
									<td class="c-fmt" style="text-align:center"><span class="fmt">{fmtShort(d[1])}</span></td>
									<td class="c-evname">{d[6] || ''}</td>
									<td class="c-deck">{d[3] || ''}</td>
									<td class="c-rank" style="text-align:center">#{d[2]}</td>
									<td class="c-players" style="text-align:center">{d[12] == null ? '—' : d[12]}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
			{#if j}
				<div class="row" style="justify-content:space-between;margin-top:8px">
					<button class="btn ghost" disabled={t8.page <= 1 || loading} onclick={() => { t8.page--; fetchT8(); }}>← Précédent</button>
					<span class="hint">Page {j.page}/{pages} · {j.total} résultats</span>
					<button class="btn ghost" disabled={t8.page >= pages || loading} onclick={() => { t8.page++; fetchT8(); }}>Suivant →</button>
				</div>
			{/if}
		</div>
	</div>
</div>
