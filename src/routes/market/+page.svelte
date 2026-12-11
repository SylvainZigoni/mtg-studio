<script>
	/* Vue Marché — portage de js/views/market.js, branche 9.4 dev-svelte-market.
	   Onglets Cartes / Éditions : évolutions de prix Cardmarket sur une fenêtre [from,to]
	   (jauge à 2 curseurs sur la timeline des jours historisés). Recherche 100 % locale :
	   /api/market/cards + /api/market/sets (prices.db + collection), JAMAIS Scryfall pour
	   les prix. L'état de la vue (filtres, fenêtre, page, tri) est persisté en localStorage
	   (mtg_market), comme le store.get('mtg_market') du vanilla. Clic carte -> showCardInfo. */
	import { onMount } from 'svelte';
	import { priceDays } from '#lib/api/prices.js';
	import { marketCards, marketCardsStatus, marketSets } from '#lib/api/market.js';
	import { sfSets, sfFetch, sfAutocomplete } from '#lib/scryfall/index.js';
	import { getLocal, setLocal } from '#lib/stores/state.js';
	import { showCardInfo } from '#lib/stores/cardinfo.js';
	import { eur, norm, frDate, ordOf } from '#lib/model/util.js';
	import CardThumb from '#lib/components/CardThumb.svelte';
	import Sparkline from '#lib/components/Sparkline.svelte';
	import SparkMini from '#lib/components/SparkMini.svelte';
	import RarityDot from '#lib/components/RarityDot.svelte';
	import ColorFilter from '#lib/components/ColorFilter.svelte';
	import TypeFilter from '#lib/components/TypeFilter.svelte';
	import CmcFilter from '#lib/components/CmcFilter.svelte';
	import ArtistInput from '#lib/components/ArtistInput.svelte';
	import PriceDaterange from '#lib/components/PriceDaterange.svelte';

	let mk = $state(
		Object.assign(
			{
				mode: 'cartes', name: '', artist: '', colors: [], types: [], cmc: '', set: '',
				reserved: false, coll: false, foil: '', sort: 'pct', dir: 'desc', page: 1, limit: 25,
				esort: 'date', edir: 'desc', from: null, to: null
			},
			getLocal('mtg_market', {})
		)
	);
	// migrations (comme le vanilla) : ancien filtre "type" (select unique) -> "types", foil booléen -> '0'/'1'
	if (!Array.isArray(mk.types)) mk.types = mk.type ? [mk.type] : [];
	if (typeof mk.foil === 'boolean') mk.foil = mk.foil ? '1' : '';
	delete mk.type;
	const saveMk = () => setLocal('mtg_market', mk);

	const pctColor = (v) => (v == null ? 'var(--muted)' : v >= 0 ? 'var(--ok)' : 'var(--bad)');
	const fmtPct = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1).replace('.', ',') + '%'); // KPI : déjà en %
	const fmtRowPct = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%'); // lignes : fraction
	const fmtSignedEur = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + eur(v));

	let D = $state(null); // { from, to, days } — /api/prices/days converti en ordinaux
	let sets = $state([]); // catalogue des extensions Scryfall (papier)
	const setNameMap = $derived(Object.fromEntries(sets.filter((s) => s.code && s.name).map((s) => [s.code.toLowerCase(), s.name])));
	const setLabel = (code) => setNameMap[String(code || '').toLowerCase()] || String(code || '').toUpperCase();
	const setOpts = $derived(sets.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '')));

	// derniers résultats mis en cache local : affichés instantanément à l'atterrissage,
	// puis rafraîchis en arrière-plan (la 1ʳᵉ requête non cachée côté serveur peut être longue)
	let res = $state(getLocal('mtg_market_last', null)); // dernière réponse /api/market/cards
	let resErr = $state('');
	let loading = $state(false);
	let loadMsg = $state('');
	let pollTimer = null;

	let setsData = $state(getLocal('mtg_market_last_sets', null)); // { j, rows } — vue Éditions
	let setsErr = $state('');
	let loadingSets = $state(false);

	/* autocomplétion du nom de carte (multilingue, comme la recherche avancée) */
	let nSugg = $state([]);
	let nSuggOpen = $state(false);
	let nT = null;

	function cardsParams() {
		return {
			from: mk.from,
			to: mk.to,
			sort: mk.sort,
			dir: mk.dir,
			page: mk.page,
			limit: mk.limit,
			name: mk.name.trim() || undefined,
			artist: mk.artist.trim() || undefined,
			colors: mk.colors.length ? mk.colors.join(',') : undefined,
			types: mk.types.length ? mk.types.join(',') : undefined,
			cmc: mk.cmc !== '' ? mk.cmc : undefined,
			set: mk.set || undefined,
			reserved: mk.reserved ? '1' : undefined,
			scope: mk.coll ? 'collection' : undefined,
			foil: mk.foil === '1' || mk.foil === '0' ? mk.foil : undefined // '' = foil et non foil
		};
	}

	async function loadCards() {
		if (!D) return;
		if (mk.from == null) mk.from = D.from;
		if (mk.to == null) mk.to = D.to;
		loading = true;
		resErr = '';
		loadMsg = 'Recherche en cours…';
		saveMk();
		clearInterval(pollTimer);
		pollTimer = setInterval(async () => {
			try {
				const s = await marketCardsStatus();
				if (s.running) {
					loadMsg =
						s.phase === 'scryfall'
							? `Recherche Scryfall… page ${s.page} (${(s.cards || 0).toLocaleString('fr-FR')} cartes)`
							: s.phase === 'prices'
								? `Lecture des prix dans prices.db… (${(s.cards || 0).toLocaleString('fr-FR')} cartes)`
								: 'Recherche en cours…';
				}
			} catch {
				/* ignore */
			}
		}, 600);
		try {
			res = await marketCards(cardsParams());
			setLocal('mtg_market_last', res); // cache local : atterrissage instantané la prochaine fois
		} catch (e) {
			// en cas d'erreur on garde l'ancien résultat s'il existe (affiché avec un avertissement)
			resErr = (e && e.message) || 'serveur injoignable';
		} finally {
			clearInterval(pollTimer);
			pollTimer = null;
			loading = false;
		}
	}

	/* "Rechercher" : recherche immédiate avec la saisie (LIKE local sur prices.db, rapide),
	   puis correction différée si aucun résultat : nom localisé (Foudre -> Lightning Bolt)
	   résolu via l'autocomplétion Scryfall — ne bloque pas la recherche (timeout 1,5 s) */
	async function go() {
		mk.page = 1;
		saveMk();
		await loadCards();
		const raw = mk.name.trim();
		if (!raw || /[:()"<=-]/.test(raw) || (res && res.total > 0)) return;
		try {
			const ja = await Promise.race([
				sfFetch('https://api.scryfall.com/cards/autocomplete?q=' + encodeURIComponent(raw)),
				new Promise((r) => setTimeout(() => r(null), 1500))
			]);
			if (ja && (!ja.data || !ja.data.length)) {
				const names = await sfAutocomplete(raw);
				if (names.length) {
					const exact = names.find((n) => norm(n) === norm(raw)) || names.find((n) => !n.includes('//')) || names[0];
					if (norm(exact) !== norm(raw)) {
						mk.name = exact;
						saveMk();
						await loadCards();
					}
				}
			}
		} catch {
			/* ignore */
		}
	}

	function sortBy(k) {
		if (mk.sort === k) mk.dir = mk.dir === 'asc' ? 'desc' : 'asc';
		else {
			mk.sort = k;
			mk.dir = k === 'name' || k === 'set' || k === 'rarity' ? 'asc' : 'desc';
		}
		mk.page = 1;
		loadCards();
	}
	function gotoPage(p) {
		if (!res) return;
		mk.page = Math.max(1, Math.min(res.pages, p));
		loadCards();
	}

	function resetFilters() {
		Object.assign(mk, { name: '', artist: '', colors: [], types: [], cmc: '', set: '', reserved: false, coll: false, foil: '', page: 1 });
		saveMk();
		loadCards();
	}

	function onNameInput() {
		clearTimeout(nT);
		const v = mk.name.trim();
		if (v.length >= 2) {
			nT = setTimeout(async () => {
				try {
					nSugg = await sfAutocomplete(v);
				} catch {
					nSugg = [];
				}
				nSuggOpen = nSugg.length > 0;
			}, 280);
		} else nSuggOpen = false;
	}
	function pickName(n) {
		mk.name = n;
		nSuggOpen = false;
	}

	/* la jauge de dates ne filtre pas en direct en mode Cartes (appliqué au clic sur
	   "Rechercher", comme le vanilla) ; en mode Éditions le tableau est rechargé */
	function onRangeCommit() {
		mk.page = 1;
		saveMk();
		if (mk.mode === 'editions') loadSets();
	}

	function setMode(m) {
		if (mk.mode === m) return;
		mk.mode = m;
		saveMk();
		// le dernier résultat connu reste affiché pendant le rafraîchissement
		if (m === 'cartes') loadCards();
		else loadSets();
	}

	/* ---------- vue Éditions ---------- */

	async function loadSets() {
		if (!D) return;
		if (mk.from == null) mk.from = D.from;
		if (mk.to == null) mk.to = D.to;
		loadingSets = true;
		setsErr = '';
		saveMk();
		try {
			const j = await marketSets({ from: mk.from, to: mk.to });
			const sfList = sets.filter((s) => !s.digital);
			const valMap = Object.fromEntries((j.sets || []).map((r) => [String(r.set || '').toLowerCase(), r]));
			const rows = sfList.map((s) => {
				const key = s.code.toLowerCase();
				const v = valMap[key] || null;
				delete valMap[key];
				return {
					code: s.code, name: s.name, released_at: s.released_at, icon: s.icon, card_count: s.card_count,
					n: v ? v.n : 0, was: v ? v.was : null, now: v ? v.now : null, flat: v ? v.flat : null, pct: v ? v.pct : null, impact: v ? v.impact : null
				};
			});
			// sets connus de prices.db mais absents du catalogue Scryfall
			for (const [code, v] of Object.entries(valMap))
				rows.push({ code, name: String(code).toUpperCase(), released_at: null, icon: null, card_count: null, n: v.n, was: v.was, now: v.now, flat: v.flat, pct: v.pct, impact: v.impact });
			setsData = { j, rows };
			setLocal('mtg_market_last_sets', setsData); // cache local : atterrissage instantané
		} catch (e) {
			setsErr = (e && e.message) || 'serveur injoignable';
		} finally {
			loadingSets = false;
		}
	}

	const setsRows = $derived.by(() => {
		if (!setsData) return [];
		const dir = mk.edir === 'asc' ? 1 : -1;
		const cmp = ({
			name: (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fr'),
			date: (a, b) => String(a.released_at || '').localeCompare(String(b.released_at || '')),
			flat: (a, b) => (a.flat ?? -Infinity) - (b.flat ?? -Infinity),
			pct: (a, b) => (a.pct ?? -Infinity) - (b.pct ?? -Infinity),
			impact: (a, b) => (a.impact ?? -Infinity) - (b.impact ?? -Infinity),
			now: (a, b) => (a.now ?? -Infinity) - (b.now ?? -Infinity) // colonne « Coût du set » = tri sur le coût APRÈS
		})[mk.esort] || ((a, b) => String(a.released_at || '').localeCompare(String(b.released_at || '')));
		return setsData.rows.slice().sort((a, b) => {
			const noA = a.flat == null;
			const noB = b.flat == null;
			if (noA !== noB) return noA ? 1 : -1; // extensions sans prix sur la fenêtre : toujours en dernier
			return cmp(a, b) * dir;
		});
	});

	function sortSets(k) {
		if (mk.esort === k) mk.edir = mk.edir === 'asc' ? 'desc' : 'asc';
		else {
			mk.esort = k;
			mk.edir = k === 'name' || k === 'date' ? 'asc' : 'desc';
		}
		saveMk();
	}

	/* clic sur une édition -> vue Cartes avec cette extension en filtre (les autres filtres remis à zéro) */
	function openSet(code) {
		Object.assign(mk, { mode: 'cartes', name: '', artist: '', colors: [], types: [], cmc: '', set: code, reserved: false, coll: false, foil: '', page: 1 });
		saveMk();
		loadCards();
	}

	onMount(async () => {
		try {
			const j = await priceDays();
			D = { from: ordOf(j.from), to: ordOf(j.to), days: [...j.days].sort((a, b) => a - b) };
		} catch {
			D = null;
		}
		if (D) {
			if (mk.from == null) mk.from = D.from;
			if (mk.to == null) mk.to = D.to;
		}
		saveMk();
		// le catalogue Scryfall (sélecteur d'extension) se charge EN PARALLÈLE :
		// il ne doit pas retarder le 1er chargement des données marché
		sfSets()
			.then((l) => (sets = l))
			.catch(() => {});
		if (mk.mode === 'cartes') loadCards();
		else loadSets();
	});
</script>

{#snippet thCell(k, label, w)}
	<th class="sortable" style={w ? `width:${w}` : ''} onclick={() => sortBy(k)}
		>{label}{#if mk.sort === k}{mk.dir === 'asc' ? ' ▲' : ' ▼'}{/if}</th
	>
{/snippet}

{#snippet podium(list, red)}
	{#if !list || !list.length}
		<div class="hint">—</div>
	{:else}
		{@const order = list.length >= 3 ? [list[1], list[0], list[2]] : list}
		<div class="podium" class:red>
			{#each order as r (r.name + '|' + r.set + '|' + r.cn + '|' + r.foil)}
				{@const rank = list.indexOf(r) + 1}
				{@const setCode = String(r.set || '').toUpperCase()}
				<div class="pslot r{rank}">
					<div
						class="pcard"
						role="button"
						tabindex="0"
						title="{r.name} ({setCode}){r.cn ? ' n°' + r.cn : ''}{r.foil ? ' · foil' : ''} — cliquer pour la fiche carte"
						onclick={() => showCardInfo(r.name, r.set ? { set: r.set, cn: r.cn } : null)}
						onkeydown={(e) => e.key === 'Enter' && showCardInfo(r.name, r.set ? { set: r.set, cn: r.cn } : null)}
					>
						<b>{r.name}</b> ({setCode}){r.foil ? ' ✦' : ''}<br />{r.was != null ? eur(r.was) : '—'} → {r.now != null ? eur(r.now) : '—'}
					</div>
					<div class="pbox">{rank}</div>
				</div>
			{/each}
		</div>
	{/if}
{/snippet}

<div class="panel">
	<div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
		<h3 style="margin:0">Marché — évolutions de prix Cardmarket</h3>
		<div class="row" style="gap:6px">
			<span class="binderchip" class:active={mk.mode === 'cartes'} role="button" tabindex="0" onclick={() => setMode('cartes')} onkeydown={(e) => e.key === 'Enter' && setMode('cartes')}><i class="ic ic-card" aria-hidden="true"></i>Cartes</span>
			<span class="binderchip" class:active={mk.mode === 'editions'} role="button" tabindex="0" onclick={() => setMode('editions')} onkeydown={(e) => e.key === 'Enter' && setMode('editions')}><i class="ic ic-etagere" aria-hidden="true"></i>Éditions</span>
		</div>
	</div>
	<p class="hint" style="margin:6px 0 2px">
		Source : prix retail Cardmarket (EUR) accumulés dans <code>prices.db</code> (MTGJSON via <code>price_seed.py</code>). Les prix affichés dans toute l'app viennent exclusivement de cette base.
	</p>

	{#if mk.mode === 'cartes'}
		<div class="filterbar">
			<div class="suggbox has-ic" style="flex:1;min-width:260px">
				<i class="ic ic-search q-ic" aria-hidden="true"></i>
				<input
					type="text"
					placeholder="Nom de carte (Foudre, bolt, Lightning Bolt…)"
					autocomplete="off"
					style="width:100%"
					bind:value={mk.name}
					oninput={onNameInput}
					onkeydown={(e) => e.key === 'Enter' && go()}
					onblur={() => setTimeout(() => (nSuggOpen = false), 150)}
				/>
				{#if nSuggOpen}
					<div class="suggestions" style="display:block">
						{#each nSugg.slice(0, 8) as n, i (i)}
							<div role="option" aria-selected="false" tabindex="-1" onmousedown={(e) => { e.preventDefault(); pickName(n); }} onkeydown={(e) => e.key === 'Enter' && pickName(n)}><i class="ic ic-card" aria-hidden="true"></i> {n}</div>
						{/each}
					</div>
				{/if}
			</div>
			<ArtistInput bind:value={mk.artist} oncommit={go} autotrigger={false} />
			<ColorFilter colors={mk.colors} onChange={(cs) => (mk.colors = cs)} />
			<TypeFilter types={mk.types} onChange={(ts) => (mk.types = ts)} />
			<CmcFilter cmc={mk.cmc} onChange={(v) => (mk.cmc = v)} />
			<span class="selwrap"><i class="ic ic-etagere sel-ic" aria-hidden="true"></i><select bind:value={mk.set} title="Restreindre à une extension">
				<option value="">Extension : toutes</option>
				{#each setOpts as s (s.code)}
					<option value={s.code}>{s.name} ({s.code.toUpperCase()})</option>
				{/each}
			</select></span>
			<label class="row" style="gap:6px" title="Ne rechercher que les cartes de la Reserved List">
				<input type="checkbox" bind:checked={mk.reserved} /> <i class="ic ic-star" aria-hidden="true"></i> Reserved List
			</label>
			<label class="row" style="gap:6px" title="Ne rechercher que les cartes de ma collection">
				<input type="checkbox" bind:checked={mk.coll} /> <i class="ic ic-collection" aria-hidden="true"></i> Dans collection
			</label>
			<select bind:value={mk.foil} title="Finition foil">
				<option value="0">Non foil</option>
				<option value="1">Foil seulement</option>
				<option value="">Foil et non foil</option>
			</select>
			<button type="button" class="btn" onclick={go}><i class="ic ic-search" aria-hidden="true"></i>Rechercher</button>
			<button type="button" class="btn ghost" onclick={resetFilters}><i class="ic ic-clearfilter" aria-hidden="true"></i>Réinitialiser</button>
		</div>
	{:else}
		<p class="hint" style="margin-top:14px">
			Vue <b>Éditions</b> : évolution du coût de chaque extension sur la période choisie avec les 2 curseurs ci-dessous (chaque impression est valorisée une fois en non foil, plus une fois en foil si un prix foil existe).
		</p>
	{/if}

	{#if D}
		<PriceDaterange min={D.from} max={D.to} days={D.days} bind:from={mk.from} bind:to={mk.to} oncommit={onRangeCommit} />
	{:else}
		<p class="hint" style="margin-top:10px">prices.db indisponible : lancez une mise à jour (Paramètres).</p>
	{/if}

	<div style="margin-top:10px">
		{#if mk.mode === 'cartes'}
			{#if res}
				{#if loading}<p class="hint"><span class="spin spin-sm"></span>Mise à jour en cours…</p>{/if}
				{#if resErr}<p class="hint">⚠ {resErr} — dernier résultat connu affiché</p>{/if}
				{@const k = res.kpi || {}}
				{@const tot = k.tot || {}}
				{@const coll = k.coll || {}}
				<div class="row" style="gap:12px;flex-wrap:wrap;margin:10px 0 4px;align-items:stretch">
					<div class="kpi-box kpi-mid" style="flex:1.6;min-width:380px">
						<div class="kpi-mid-left">
							<h4 class="sub">Evolution totale</h4>
							<div class="kpi-big" style="color:{pctColor(tot.flat)}">{fmtSignedEur(tot.flat)} <span style="font-size:15px">/ {fmtPct(tot.pct)}</span></div>
							<div class="kpi-line" style="color:var(--ok)">▲ {fmtSignedEur(k.upSum)} <span class="hint" style="font-weight:400">{(k.up || 0).toLocaleString('fr-FR')} cartes en hausse</span></div>
							<div class="kpi-line" style="color:var(--bad)">▼ {fmtSignedEur(k.downSum)} <span class="hint" style="font-weight:400">{(k.down || 0).toLocaleString('fr-FR')} cartes en baisse</span></div>
							<div class="hint" style="margin-top:5px">médiane {fmtPct(k.median)} · moyenne {fmtPct(k.avg)} · fenêtre {frDate(res.from)} → {frDate(res.to)}</div>
						</div>
						<div class="kpi-mid-right">
							<div><div class="hint" style="text-align:center;font-weight:700;color:var(--ok)">Top 3</div>{@render podium(k.top3, false)}</div>
							<div><div class="hint" style="text-align:center;font-weight:700;color:var(--bad)">Flop 3</div>{@render podium(k.flop3, true)}</div>
						</div>
					</div>
					<div class="kpi-box" style="flex:1;min-width:250px">
						<h4 class="sub">Impact sur ma collection</h4>
						<div class="kpi-line" style="font-weight:400"><b>{frDate(res.from)}</b> : <b>{eur(coll.was)}</b></div>
						<div class="kpi-line" style="font-weight:400"><b>{frDate(res.to)}</b> : <b>{eur(coll.now)}</b></div>
						<div class="kpi-big" style="color:{pctColor(coll.flat)};margin-top:6px">{fmtSignedEur(coll.flat)} <span style="font-size:15px">/ {fmtPct(coll.pct)}</span></div>
						<div class="hint" style="margin-top:5px">{(coll.n || 0).toLocaleString('fr-FR')} lignes de collection concernées</div>
					</div>
					<div class="kpi-box" style="flex:1 1 100%;min-width:260px">
						<h4 class="sub">Valorisation totale — {(k.n || 0).toLocaleString('fr-FR')} cartes</h4>
						<Sparkline series={[{ pts: res.totalSeries || [] }]} H={120} />
					</div>
				</div>

				<p class="hint">{res.total.toLocaleString('fr-FR')} résultats</p>
				<table id="mk-table">
					<thead>
						<tr>
							<th style="width:86px"></th>
							{@render thCell('name', 'Carte', '')}
							{@render thCell('set', 'Extension', '80')}
							{@render thCell('qty', 'Coll.', '55')}
							{@render thCell('was', 'Avant', '80')}
							{@render thCell('now', 'Maintenant', '95')}
							{@render thCell('pct', 'Évol. %', '85')}
							{@render thCell('flat', 'Évol. €', '85')}
							{@render thCell('impact', 'Impact coll.', '100')}
							<th style="width:120px">Tendance</th>
						</tr>
					</thead>
					<tbody>
						{#each res.rows as r (r.sfid + '|' + r.foil + '|' + r.name + '|' + r.set + '|' + r.cn)}
							<tr>
								<td>
									{#if r.sfid}
										<span role="button" tabindex="0" onclick={() => showCardInfo(r.name, { set: r.set, cn: r.cn, sfid: r.sfid })} onkeydown={(e) => e.key === 'Enter' && showCardInfo(r.name, { set: r.set, cn: r.cn, sfid: r.sfid })}>
											<CardThumb sfid={r.sfid} size="normal" cls="collthumb mkimg" alt={r.name} zoom />
										</span>
									{:else}
										<img class="collthumb mkimg" src={r.img || ''} alt="" />
									{/if}
								</td>
								<td>
									<div class="cellname">
										<RarityDot rarity={r.rarity} type_line="" />
										<span class="link" role="button" tabindex="0" onclick={() => showCardInfo(r.name, { set: r.set, cn: r.cn, sfid: r.sfid })} onkeydown={(e) => e.key === 'Enter' && showCardInfo(r.name, { set: r.set, cn: r.cn, sfid: r.sfid })}>{r.name}</span>
									</div>
									<div class="pillrow">
										{#if r.foil}<span class="pill infopill icpill" title="Foil"><i class="ic ic-foil"></i></span>{/if}
									</div>
								</td>
								<td>
									<div>{setLabel(r.set)}</div>
									{#if r.cn}<div class="hint">n°{r.cn}</div>{/if}
								</td>
								<td>
									{#if r.qty > 0}<span class="pill infopill" title="Exemplaires dans ma collection">×{r.qty}</span>{:else}<span class="hint">—</span>{/if}
								</td>
								<td class="p">{r.was != null ? eur(r.was) : '—'}</td>
								<td class="p">{r.now != null ? eur(r.now) : '—'}</td>
								<td class="p" style="color:{pctColor(r.pct)};font-weight:700">{fmtRowPct(r.pct)}</td>
								<td class="p" style="color:{pctColor(r.flat)};font-weight:700">{r.flat == null ? '—' : (r.flat >= 0 ? '+' : '') + eur(r.flat)}</td>
								<td class="p" style="color:{pctColor(r.impact)};font-weight:700" title="Évolution € × qté possédée">{r.impact == null ? '—' : (r.impact >= 0 ? '+' : '') + eur(r.impact)}</td>
								<td><SparkMini pts={r.spark || []} /></td>
							</tr>
						{/each}
					</tbody>
				</table>
				<div class="row" style="gap:10px;margin-top:10px;flex-wrap:wrap;align-items:center">
					<span class="hint" style="font-weight:600">Page {res.page} / {res.pages}</span>
					<button type="button" class="btn ghost" disabled={res.page <= 1} onclick={() => gotoPage(res.page - 1)}>← Précédent</button>
					<button type="button" class="btn ghost" disabled={res.page >= res.pages} onclick={() => gotoPage(res.page + 1)}>Suivant →</button>
					<span class="row" style="gap:3px;flex-wrap:wrap">
						{#each Array.from({ length: res.pages }, (_, i) => i + 1) as pn (pn)}
							{#if pn === res.page}
								<span class="pagenum cur">{pn}</span>
							{:else}
								<span class="pagenum" role="button" tabindex="0" onclick={() => gotoPage(pn)} onkeydown={(e) => e.key === 'Enter' && gotoPage(pn)}>{pn}</span>
							{/if}
						{/each}
					</span>
				</div>
			{:else if resErr}
				<p class="hint">⚠ {resErr}</p>
			{:else if !loading}
				<p class="hint">Chargement…</p>
			{/if}
		{:else}
			<!-- vue Éditions -->
			{#if setsData}
				{#if loadingSets}<p class="hint"><span class="spin spin-sm"></span>Mise à jour en cours…</p>{/if}
				{#if setsErr}<p class="hint">⚠ {setsErr} — dernier résultat connu affiché</p>{/if}
				<p class="hint">
					{setsRows.length.toLocaleString('fr-FR')} extensions · fenêtre {frDate(setsData.j.from)} → {frDate(setsData.j.to)} · {(setsData.j.n || 0).toLocaleString('fr-FR')} avec prix historisés
				</p>
				<table id="mk-table">
					<thead>
						<tr>
							<th style="width:6%"></th>
							<th class="sortable" style="width:38%" onclick={() => sortSets('name')}>Extension{#if mk.esort === 'name'}{mk.edir === 'asc' ? ' ▲' : ' ▼'}{/if}</th>
							<th class="sortable" style="width:8%" onclick={() => sortSets('date')}>Date{#if mk.esort === 'date'}{mk.edir === 'asc' ? ' ▲' : ' ▼'}{/if}</th>
							<th class="sortable" style="width:20%" onclick={() => sortSets('now')}>Coût du set (avant → après){#if mk.esort === 'now'}{mk.edir === 'asc' ? ' ▲' : ' ▼'}{/if}</th>
							<th class="sortable" style="width:10%" onclick={() => sortSets('flat')}>Évol. €{#if mk.esort === 'flat'}{mk.edir === 'asc' ? ' ▲' : ' ▼'}{/if}</th>
							<th class="sortable" style="width:6%" onclick={() => sortSets('pct')}>Évol. %{#if mk.esort === 'pct'}{mk.edir === 'asc' ? ' ▲' : ' ▼'}{/if}</th>
							<th class="sortable" style="width:12%" onclick={() => sortSets('impact')}>Impact coll.{#if mk.esort === 'impact'}{mk.edir === 'asc' ? ' ▲' : ' ▼'}{/if}</th>
						</tr>
					</thead>
					<tbody>
						{#each setsRows as r (r.code)}
							<tr style="cursor:pointer" title="Basculer sur la vue Cartes avec cette extension en filtre" onclick={() => openSet(r.code)}>
								<td>{#if r.icon}<img class="seticon" src={r.icon} style="width:24px;height:24px" alt="" />{:else}◈{/if}</td>
								<td><b>{r.name}</b> <span class="pill">{String(r.code || '').toUpperCase()}</span></td>
								<td class="hint">{frDate(r.released_at)}</td>
								<td class="p">{r.was != null ? eur(r.was) : '—'} → {r.now != null ? eur(r.now) : '—'}</td>
								<td class="p" style="color:{pctColor(r.flat)};font-weight:700">{r.flat == null ? '—' : (r.flat >= 0 ? '+' : '') + eur(r.flat)}</td>
								<td class="p" style="color:{pctColor(r.pct)};font-weight:700">{r.pct == null ? '—' : (r.pct >= 0 ? '+' : '') + (r.pct * 100).toFixed(1).replace('.', ',') + '%'}</td>
								<td class="p" style="color:{pctColor(r.impact)};font-weight:700" title="Somme des évolutions € de chaque carte de l'édition présente dans ma collection × quantité possédée">{r.impact == null ? '—' : (r.impact >= 0 ? '+' : '') + eur(r.impact)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{:else if setsErr}
				<p class="hint">⚠ {setsErr}</p>
			{:else if !loadingSets}
				<p class="hint">Chargement…</p>
			{/if}
		{/if}
	</div>
</div>

{#if (loading && !res && mk.mode === 'cartes') || (loadingSets && !setsData && mk.mode === 'editions')}
	<div class="mkloading">
		<div class="spin" style="width:48px;height:48px;border-width:4px"></div>
		<p class="hint">{loadMsg || 'Calcul des évolutions par édition…'}</p>
	</div>
{/if}

<style>
	/* styles de la vue Marché absents du app.css global (portés depuis css/app.css) */
	#mk-table {
		table-layout: fixed;
	}
	#mk-table .collthumb {
		width: 70px;
		height: 95px;
		max-width: none;
		margin: 0 auto;
	}
	#mk-table th,
	#mk-table td {
		text-align: center;
	}
	#mk-table th:nth-child(2),
	#mk-table td:nth-child(2) {
		text-align: left;
	}
	th.sortable {
		cursor: pointer;
		user-select: none;
	}
	/* petit spinner en ligne pendant un rafraîchissement (résultat déjà affiché) */
	.spin-sm {
		display: inline-block;
		width: 16px;
		height: 16px;
		border: 2px solid var(--border);
		border-top-color: var(--accent);
		border-radius: 50%;
		margin-right: 7px;
		vertical-align: -3px;
		animation: sp 1s linear infinite;
	}
	/* spinner centré pendant la requête */
	.mkloading {
		position: fixed;
		inset: 0;
		z-index: 80;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 14px;
		background: rgba(10, 12, 18, 0.45);
	}
	/* KPI Marché : 3 blocs (évolution totale + podiums / impact collection / valorisation totale) */
	.kpi-box {
		background: var(--panel2);
		border: 1px solid var(--border);
		border-radius: 10px;
		padding: 10px 12px;
		min-width: 0;
	}
	.kpi-box .sub {
		margin: 0 0 6px;
	}
	.kpi-big {
		font-size: 22px;
		font-weight: 800;
		line-height: 1.15;
		white-space: nowrap;
	}
	.kpi-line {
		font-size: 14px;
		font-weight: 700;
		margin-top: 5px;
	}
	.kpi-mid {
		display: flex;
		gap: 16px;
		flex-wrap: wrap;
	}
	.kpi-mid-left {
		flex: 1;
		min-width: 170px;
	}
	.kpi-mid-right {
		flex: 1.25;
		min-width: 240px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		justify-content: center;
	}
	.podium {
		display: flex;
		align-items: flex-end;
		gap: 6px;
	}
	.pslot {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
	}
	.pcard {
		font-size: 10px;
		line-height: 1.3;
		text-align: center;
		color: var(--muted);
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}
	.pcard b {
		color: var(--text);
	}
	.pcard:hover b {
		color: var(--accent);
	}
	.pbox {
		width: 100%;
		height: 28px;
		display: flex;
		align-items: center;
		justify-content: center;
		font-weight: 800;
		font-size: 14px;
		color: var(--ok);
		border-radius: 6px 6px 0 0;
		background: color-mix(in srgb, var(--ok) 14%, transparent);
	}
	.pslot.r1 .pbox {
		height: 42px;
	}
	.podium.red .pbox {
		color: var(--bad);
		background: color-mix(in srgb, var(--bad) 14%, transparent);
	}
	/* pagination : Page X / Y · Précédent · Suivant · liens 1..X (page courante non cliquable) */
	.pagenum {
		padding: 2px 8px;
		border-radius: 6px;
		border: 1px solid var(--border);
		font-size: 12px;
		color: var(--text);
		cursor: pointer;
		user-select: none;
	}
	.pagenum:hover {
		background: var(--accent-soft);
		color: var(--accent);
		border-color: var(--accent);
	}
	.pagenum.cur,
	.pagenum.cur:hover {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--on-accent);
		font-weight: 700;
		cursor: default;
	}
</style>
