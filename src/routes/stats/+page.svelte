<script>
	/* Vue Stats du joueur — portage de js/views/stats.js (vStats + vMatchups), branche 9.2.
	   Onglets : Global / Par format / Par archétype / Contre mes amis / Matrice des matchups
	   (la matrice est une vue séparée en vanilla, intégrée ici en 5e onglet : la liste des
	   routes SvelteKit du plan ne prévoit pas de route /matchups dédiée).
	   Données : clé SYNC_KEYS mtg_matches. Graphiques canvas via #lib/model/charts.js. */
	import { matches } from '#lib/stores/state.js';
	import { FMT_NAMES } from '#lib/model/util.js';
	import { chartDonut, chartBars } from '#lib/model/charts.js';

	let tab = $state('global'); // global | format | archetype | friends | matchups
	let fmt = $state('ALL');
	let arch = $state('');
	let friend = $state('');
	let muFmt = $state('MO');

	let cvDonut = $state(null);
	let cvMonths = $state(null);

	/* matchs du périmètre de l'onglet courant */
	const ms = $derived.by(() => {
		let list = $matches;
		if (tab === 'format' && fmt !== 'ALL') list = list.filter((m) => m.format === fmt);
		if (tab === 'archetype' && arch) list = list.filter((m) => m.myArch === arch);
		if (tab === 'friends' && friend) list = list.filter((m) => m.oppName === friend);
		return list;
	});

	const games = $derived(ms.flatMap((m) => m.games || []));
	const wins = $derived(ms.filter((m) => m.result === 'V').length);
	const draws = $derived(ms.filter((m) => m.result === 'N').length);
	const losses = $derived(ms.length - wins - draws);
	const wr = $derived(ms.length ? Math.round((wins / ms.length) * 100) : 0);
	const totMull = $derived(games.reduce((a, g) => a + (g.mull || 0), 0));
	const gamesNoMull = $derived(games.filter((g) => !g.mull));
	const gamesMull = $derived(games.filter((g) => !!g.mull));
	const wrm = (arr) => {
		const w = arr.filter((g) => g.won).length;
		return arr.length ? Math.round((w / arr.length) * 100) : null;
	};
	const tossWon = $derived(ms.filter((m) => m.toss == 1));
	const tossLostN = $derived(ms.length - tossWon.length);
	const tossWonWr = $derived(tossWon.length ? Math.round((tossWon.filter((m) => m.result === 'V').length / tossWon.length) * 100) : null);
	const tossLostWr = $derived(
		tossLostN ? Math.round((ms.filter((m) => m.toss != 1 && m.result === 'V').length / tossLostN) * 100) : null
	);
	const months = $derived.by(() => {
		const byMonth = new Map();
		for (const m of ms) {
			const k = (m.date || '').slice(0, 7);
			byMonth.set(k, (byMonth.get(k) || 0) + 1);
		}
		return [...byMonth.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-12);
	});

	const archs = $derived([...new Set($matches.map((m) => m.myArch).filter(Boolean))].sort());
	const friends = $derived([...new Set($matches.map((m) => m.oppName).filter(Boolean))].sort());

	/* matrice des matchups (onglet matchups) */
	const mu = $derived.by(() => {
		const list = $matches.filter((m) => m.format === muFmt && m.myArch && m.oppArch);
		const agg = new Map(); // myArch|oppArch -> {w, n}
		for (const m of list) {
			const k = m.myArch + '|' + m.oppArch;
			const c = agg.get(k) || { w: 0, n: 0 };
			c.n++;
			if (m.result === 'V') c.w++;
			agg.set(k, c);
		}
		return {
			n: list.length,
			agg,
			myArchs: [...new Set(list.map((m) => m.myArch))].sort(),
			oppArchs: [...new Set(list.map((m) => m.oppArch))].sort()
		};
	});
	const heatCol = (wr) => (wr >= 60 ? 'var(--ok)' : wr >= 40 ? 'var(--warn)' : 'var(--bad)');

	/* redessine les canvas quand les données changent (canvas = impératif) */
	$effect(() => {
		if (tab === 'matchups' || ms.length < 2) return;
		if (cvDonut) chartDonut(cvDonut, [wins, draws, losses], ['victoires', 'nuls', 'défaites'], ['var(--ok)', 'var(--muted)', 'var(--bad)']);
		if (cvMonths)
			chartBars(
				cvMonths,
				months.map((x) => x[0].slice(2)),
				months.map((x) => x[1]),
				['var(--accent)']
			);
	});

	const TABS = [
		['global', 'Global', 'dashboard'],
		['format', 'Par format', 'trophy'],
		['archetype', 'Par archétype', 'top8'],
		['friends', 'Contre mes amis', 'users'],
		['matchups', 'Matrice des matchups', 'matrix']
	];
</script>

<div class="panel">
	<div class="tabs">
		{#each TABS as [id, label, ic] (id)}
			<button type="button" class={tab === id ? 'active' : ''} onclick={() => (tab = id)}><i class="ic ic-{ic}" aria-hidden="true"></i>{label}</button>
		{/each}
	</div>
	<div class="row">
		{#if tab === 'format'}
			<span class="selwrap"><i class="ic ic-trophy sel-ic" aria-hidden="true"></i><select bind:value={fmt}>
				<option value="ALL">Tous</option>
				{#each Object.entries(FMT_NAMES) as [k, v] (k)}
					<option value={k}>{v}</option>
				{/each}
			</select></span>
		{:else if tab === 'archetype'}
			<span class="selwrap"><i class="ic ic-top8 sel-ic" aria-hidden="true"></i><select bind:value={arch}>
				<option value="">— choisir —</option>
				{#each archs as a (a)}
					<option value={a}>{a}</option>
				{/each}
			</select></span>
		{:else if tab === 'friends'}
			<span class="selwrap"><i class="ic ic-user sel-ic" aria-hidden="true"></i><select bind:value={friend}>
				<option value="">— choisir —</option>
				{#each friends as f (f)}
					<option value={f}>{f}</option>
				{/each}
			</select></span>
		{:else if tab === 'matchups'}
			<span class="selwrap"><i class="ic ic-trophy sel-ic" aria-hidden="true"></i><select bind:value={muFmt}>
				{#each Object.entries(FMT_NAMES) as [k, v] (k)}
					<option value={k}>{v}</option>
				{/each}
			</select></span>
			<span class="hint">{mu.n} matchs exploitables (il faut l'archétype des deux decks)</span>
		{/if}
	</div>
</div>

{#if tab === 'matchups'}
	{#if !mu.n}
		<div class="panel" style="margin-top:12px">
			<p class="hint">Pas encore de matchs complets sur ce format. Enregistrez vos matchs avec les archétypes remplis pour construire la matrice.</p>
		</div>
	{:else}
		<div class="panel" style="margin-top:12px">
			<div style="overflow:auto">
				<table class="matrix">
					<thead>
						<tr>
							<th>Mon archétype ↓ / Adversaire →</th>
							{#each mu.oppArchs as oa (oa)}
								<th>{oa}</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each mu.myArchs as ma (ma)}
							<tr>
								<th>{ma}</th>
								{#each mu.oppArchs as oa (oa)}
									{@const c = mu.agg.get(ma + '|' + oa)}
									{#if !c}
										<td class="heat" style="opacity:.25">·</td>
									{:else}
										{@const w = Math.round((c.w / c.n) * 100)}
										<td class="heat"><b style="color:{heatCol(w)}">{w}%</b><br /><span class="pill">{c.n} m.</span></td>
									{/if}
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	{/if}
{:else}
	<div class="kpis" style="margin-top:12px">
		<div class="kpi"><i class="ic ic-rencontre" aria-hidden="true"></i><div class="v">{ms.length}</div><div class="l">matchs</div></div>
		<div class="kpi"><i class="ic ic-card" aria-hidden="true"></i><div class="v">{games.length}</div><div class="l">manches</div></div>
		<div class="kpi"><i class="ic ic-thumbup" aria-hidden="true"></i><div class="v">{wr}%</div><div class="l">winrate match</div></div>
		<div class="kpi"><i class="ic ic-listing" aria-hidden="true"></i><div class="v">{wins} / {draws} / {losses}</div><div class="l">V / N / D</div></div>
		<div class="kpi"><i class="ic ic-shuffle" aria-hidden="true"></i><div class="v">{totMull}</div><div class="l">mulligans totaux</div></div>
	</div>
	{#if ms.length < 2}
		<div class="panel">
			<p class="hint">Enregistrez des matchs (onglet <i class="ic ic-rencontre" aria-hidden="true"></i>) pour voir les statistiques se construire.</p>
		</div>
	{:else}
		<div class="statgrid">
			<div class="panel">
				<h4 class="sub"><i class="ic ic-chart" aria-hidden="true"></i>Winrate global</h4>
				<canvas class="chart" bind:this={cvDonut}></canvas>
				<div class="hint" style="text-align:center">
					<span style="color:var(--ok)">victoires</span> · <span style="color:var(--muted)">nuls</span> · <span style="color:var(--bad)">défaites</span>
				</div>
			</div>
			<div class="panel">
				<h4 class="sub"><i class="ic ic-shuffle" aria-hidden="true"></i>Impact des mulligans (winrate par manche)</h4>
				<table>
					<tbody>
						<tr><td>Manche sans mulligan</td><td><b>{wrm(gamesNoMull) ?? '—'}%</b> ({gamesNoMull.length})</td></tr>
						<tr><td>Manche avec mulligan(s)</td><td><b>{wrm(gamesMull) ?? '—'}%</b> ({gamesMull.length})</td></tr>
					</tbody>
				</table>
			</div>
			<div class="panel">
				<h4 class="sub"><i class="ic ic-coinflip" aria-hidden="true"></i>Winrate selon le toss (matchs)</h4>
				<table>
					<tbody>
						<tr><td>Toss gagné</td><td><b>{tossWonWr ?? '—'}%</b> ({tossWon.length})</td></tr>
						<tr><td>Toss perdu</td><td><b>{tossLostWr ?? '—'}%</b> ({tossLostN})</td></tr>
					</tbody>
				</table>
			</div>
			<div class="panel">
				<h4 class="sub"><i class="ic ic-dashboard" aria-hidden="true"></i>Matchs par mois</h4>
				<canvas class="chart" bind:this={cvMonths}></canvas>
			</div>
		</div>
	{/if}
{/if}

<style>
	/* styles de la vue stats absents du app.css global (portés depuis css/app.css) */
	.tabs {
		display: flex;
		gap: 6px;
		margin-bottom: 12px;
		flex-wrap: wrap;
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
	.kpis {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 12px;
		margin-bottom: 16px;
	}
	.kpi {
		background: var(--panel2);
		border-radius: var(--radius);
		padding: 14px;
		text-align: center;
	}
	.kpi .ic {
		width: 20px;
		height: 20px;
		color: var(--accent);
		margin-bottom: 4px;
	}
	.kpi .v {
		font-size: 26px;
		font-weight: 700;
		color: var(--accent);
	}
	.kpi .l {
		color: var(--muted);
		font-size: 12px;
	}
	canvas.chart {
		max-width: 100%;
		background: var(--panel2);
		border-radius: 10px;
		margin: 6px 0;
		display: block;
	}
	.matrix td.heat {
		background: var(--accent-soft);
		text-align: center;
	}
	.matrix td.heat b {
		font-size: 13px;
	}
</style>
