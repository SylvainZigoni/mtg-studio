<script>
	/* DeckViewer — visualiseur de deck partagé (modale pour les decks MTGTop8, page pour
	   archétypes/perso). Portage de renderDeckViewer (js/views/decks.js) :
	   aperçu carte survolée, maindeck groupé par type puis CMC, sideboard + légalité +
	   calculateur hypergéométrique, courbe de mana + donuts.
	   Extensions branche 7 (vue archétypes) : snippets `head`/`right` (en-tête et colonne
	   droite sur mesure), `cardStats` (mode agrégé : nb carte = taux × moy, tri par taux),
	   `sideInList`/`sideFirst` (section side dans la liste principale). */
	import { norm, frDate, fmtName } from '#lib/model/util.js';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import {
		metaOf, typeBucket, manaCurve, costColors, landProduces, deckLegalities, LEGAL_FMTS, TYPE_ORDER
	} from '#lib/model/decks.js';
	import { chartBars, chartDonut } from '#lib/model/charts.js';
	import { showCardInfo, setModalBack } from '#lib/stores/cardinfo.js';
	import { getLocal, setLocal } from '#lib/stores/state.js';
	import { sfPrints } from '#lib/scryfall/index.js';
	import { reopenLastDeck } from '#lib/stores/deckviewer.js';
	import CardThumb from './CardThumb.svelte';
	import ManaCost from './ManaCost.svelte';

	let {
		d = null,
		main,
		side = [],
		maybe = [],
		a,
		sideLabel = null,
		isModal = false,
		headExtra = null,
		head = null,
		right = null,
		cardStats = null,
		sideInList = false,
		sideFirst = false,
		editable = false, // decks perso : boutons +/-/SB/MD sur chaque ligne
		onEdit = null // ({main, side, maybe, label}) -> applique la modif côté parent
	} = $props();

	const sideKey = $derived(sideLabel || (d && d[1] === 'EDH' ? 'Commander' : 'Sideboard'));

	/* icône de type devant chaque rubrique (symboles officiels Scryfall + commandant) */
	const TYPE_ICONS = {
		Land: 'ic-type-land',
		Creature: 'ic-type-creature',
		Instant: 'ic-type-instant',
		Sorcery: 'ic-type-sorcery',
		Enchantment: 'ic-type-enchantment',
		Artifact: 'ic-type-artifact',
		Planeswalker: 'ic-type-planeswalker',
		Autre: 'ic-type-multiple',
		Commander: 'ic-type-commander',
		Maybeboard: 'ic-type-maybe'
	};
	const typeIcon = (k) => TYPE_ICONS[k] || null;

	let hovered = $state(null); // nom de la carte survolée
	let menuFor = $state(null); // carte dont le menu ⋮ est ouvert (édition uniquement)
	/* préférence d'illustration au survol (decks perso) : norm(nom) -> scryfall_id du print choisi */
	let arts = $state(getLocal('mtg_deck_art', {}));
	let artFor = $state(null); // carte dont on choisit l'illustration
	let printsList = $state([]);

	async function chooseArt(n) {
		menuFor = null;
		artFor = n;
		printsList = [];
		try {
			printsList = await sfPrints(n);
		} catch {
			printsList = [];
		}
	}
	function pickArt(p) {
		if (!artFor) return;
		arts = { ...arts, [norm(artFor)]: p.id };
		setLocal('mtg_deck_art', arts);
		artFor = null;
	}
	let hoveredQ = $state(0); // quantité affichée de la carte survolée
	let collapsed = new SvelteSet(); // groupes de type pliés
	let hyp = $state({ n: 60, k: 4, d: 7, x: 1 });

	const fmtQty = (q) => (Number.isInteger(q) ? String(q) : q.toFixed(1).replace('.', ','));
	const DV_CNAMES = { W: 'Blanc', U: 'Bleu', B: 'Noir', R: 'Rouge', G: 'Vert', C: 'Incolore' };
	const DV_CCOL = { W: 'var(--cW)', U: 'var(--cU)', B: 'var(--cB)', R: 'var(--cR)', G: 'var(--cG)', C: 'var(--cC)' };

	/* groupes de la liste principale (+ section side dans la liste si sideInList :
	   1ʳᵉ position si sideFirst, sinon juste après le bloc Planeswalker) */
	const groups = $derived.by(() => {
		const g = new SvelteMap();
		const put = (key, n, q) => {
			if (!g.has(key)) g.set(key, []);
			g.get(key).push([n, q]);
		};
		for (const [n, q] of main) put(typeBucket(metaOf(n)), n, q);
		if (sideInList) for (const [n, q] of side) put(sideKey, n, q);
		let keys = TYPE_ORDER.filter((k) => g.has(k)).concat([...g.keys()].filter((k) => !TYPE_ORDER.includes(k)));
		if (sideInList && g.has(sideKey)) {
			keys = keys.filter((k) => k !== sideKey);
			if (sideFirst) keys.unshift(sideKey);
			else {
				let ia = keys.indexOf('Planeswalker');
				if (ia < 0) ia = keys.indexOf('Artifact');
				keys.splice(ia >= 0 ? ia + 1 : keys.length, 0, sideKey);
			}
		}
		keys.forEach((k) => {
			const board = k === sideKey ? 'side' : 'main';
			g.get(k).sort((x, y) => {
				if (cardStats) {
					// mode agrégé archétype : tri par taux de présence décroissant (du board de la section)
					const sa = cardStats.get(norm(x[0]))?.[board];
					const sb = cardStats.get(norm(y[0]))?.[board];
					return ((sb?.taux) || 0) - ((sa?.taux) || 0) || ((sb?.nb) || 0) - ((sa?.nb) || 0) || norm(x[0]).localeCompare(norm(y[0]));
				}
				return ((metaOf(x[0])?.mv ?? 99) - (metaOf(y[0])?.mv ?? 99)) || norm(x[0]).localeCompare(norm(y[0]));
			});
		});
		return keys.map((k) => [k, g.get(k)]);
	});

	/* section side de la colonne droite (absente si `right` sur mesure ou side dans la liste) */
	const sideGroups = $derived(!right && !sideInList && side.length ? [[sideKey, side]] : []);

	const legalities = $derived(deckLegalities(main, side));
	const hoverMeta = $derived(hovered ? metaOf(hovered) : null);

	const hypP = $derived.by(() => {
		const { n: N, k: K, d: n, x: k } = hyp;
		const comb = (nn, r) => {
			r = Math.min(r, nn - r);
			if (r < 0) return 0;
			let x = 1;
			for (let i = 0; i < r; i++) x = (x * (nn - i)) / (i + 1);
			return x;
		};
		if (n > N || k > n) return 0;
		const dd = comb(N, n);
		if (!dd) return 0;
		let p = 0;
		for (let i = Math.max(k, 0); i <= Math.min(K, n); i++) p += (comb(K, i) * comb(N - K, n - i)) / dd;
		return Math.min(Math.max(p, 0), 1);
	});

	let cvCurve, cvPie1, cvPie2;

	$effect(() => {
		// redessine les graphiques quand les données changent (canvas = impératif)
		main;
		const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5b8cff';
		if (cvCurve) chartBars(cvCurve, ['0', '1', '2', '3', '4', '5', '6', '7+'], manaCurve(main), [accent], (v) => v.toFixed(1).replace('.', ','));
		const mk = (obj) => Object.entries(obj).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]);
		for (const [cv, entries] of [
			[cvPie1, mk(costColors(main))],
			[cvPie2, mk(landProduces(main))]
		]) {
			if (cv) chartDonut(cv, entries.map((x) => x[1]), entries.map((x) => DV_CNAMES[x[0]] || x[0]), entries.map((x) => DV_CCOL[x[0]] || '#c8c8c8'));
		}
	});

	function lineState(n, q) {
		const k = norm(n);
		const collQty = (a.qtyMap && a.qtyMap.get(k)) || 0;
		const v = a.need.get(k) || [n, q, Math.min(collQty, q)];
		const need = v[1],
			own = v[2];
		if (collQty === 0) return { cls: 'part', lab: '✘', title: 'Carte absente de la collection' };
		if (own >= need) return { cls: 'full', lab: '✓', title: 'Complet dans la collection' };
		return { cls: 'part', lab: fmtQty(need - own), title: `Il manque ${fmtQty(need - own)} exemplaire(s)` };
	}

	function onNameClick(n) {
		const sfid = arts[norm(n)]; // si l'utilisateur a choisi une autre édition, la fiche s'ouvre dessus
		showCardInfo(n, sfid ? { sfid } : undefined);
		if (isModal) setModalBack(() => {
			// la fermeture de la fiche rouvre le deck
			reopenLastDeck();
		});
	}

	/* ---- édition (decks perso) : +1/-1 sur la ligne, ou déplacement main<->side ---- */
	const boardLabel = (b) => (b === 'side' ? sideKey : b === 'maybe' ? 'Maybeboard' : 'Main deck');
	function editLine(n, board, delta) {
		if (!editable || !onEdit) return;
		const src = board === 'side' ? side : board === 'maybe' ? maybe : main;
		const i = src.findIndex(([nn]) => norm(nn) === norm(n));
		if (i < 0) return;
		const q2 = src[i][1] + delta;
		const newSrc = q2 <= 0 ? src.filter((_, j) => j !== i) : src.map((x, j) => (j === i ? [x[0], q2] : x));
		onEdit({
			main: board === 'main' ? newSrc : main,
			side: board === 'side' ? newSrc : side,
			maybe: board === 'maybe' ? newSrc : maybe,
			label: `${delta > 0 ? '+1' : '−1'} ${n} (${boardLabel(board)})`
		});
	}
	function moveLine(n, board, dest) {
		if (!editable || !onEdit) return;
		const src = board === 'side' ? side : board === 'maybe' ? maybe : main;
		const i = src.findIndex(([nn]) => norm(nn) === norm(n));
		if (i < 0) return;
		const q = src[i][1];
		const newSrc = src.filter((_, j) => j !== i);
		const dst = dest === 'side' ? side : dest === 'maybe' ? maybe : main;
		const j = dst.findIndex(([nn]) => norm(nn) === norm(n));
		const newDst = j >= 0 ? dst.map((x, k) => (k === j ? [x[0], x[1] + q] : x)) : [...dst, [n, q]];
		onEdit({
			main: dest === 'main' ? newDst : board === 'main' ? newSrc : main,
			side: dest === 'side' ? newDst : board === 'side' ? newSrc : side,
			maybe: dest === 'maybe' ? newDst : board === 'maybe' ? newSrc : maybe,
			label: `${q}× ${n} → ${boardLabel(dest)}`
		});
	}
</script>

{#snippet line(n, q, board)}
	{@const st = lineState(n, q)}
	{@const m = metaOf(n)}
	{@const cs = cardStats?.get(norm(n))}
	{@const s = cs ? cs[board] || cs.main : null}
	{@const bl = board === 'side' ? 'sideboard' : 'maindeck'}
	<div class="cardline dv" role="presentation" onmouseenter={() => { hovered = n; hoveredQ = q; }}>
		{#if s}
			<span class="qty" title="Nb carte = taux de présence × nombre moyen ({bl})">{fmtQty(s.nb)}×</span>
			<button type="button" class="nm" title="Fiche carte (popup)" onclick={() => onNameClick(n)}>{n}</button>
			<span class="st" title="Taux de présence ({bl}) = nb de decks listant la carte / échantillon">{Math.round(s.taux * 100)}%</span>
			<span class="st" title="Nombre moyen ({bl}) = qté totale / nb de decks listant la carte, quand listée">{fmtQty(s.moy)}</span>
		{:else}
			<span class="qty">{fmtQty(q)}×</span>
			<button type="button" class="nm" title="Fiche carte (popup)" onclick={() => onNameClick(n)}>{n}</button>
		{/if}
		<span class="mc">{#if m}<ManaCost cost={m.mana_cost} />{/if}</span>
		{#if editable}
			<span class="dv-editbtns">
				<button type="button" class="dv-eb dv-ic-plus" title="+1 dans {boardLabel(board)}" onclick={() => editLine(n, board, 1)}></button>
				<button type="button" class="dv-eb dv-ic-minus" title="−1 (supprime la ligne à 0)" onclick={() => editLine(n, board, -1)}></button>
				{#if board === 'side'}
					<button type="button" class="dv-eb" title="Tout renvoyer en main deck" onclick={() => moveLine(n, board, 'main')}>MD</button>
				{:else}
					<button type="button" class="dv-eb" title="Tout envoyer en {sideKey}" onclick={() => moveLine(n, board, 'side')}>SB</button>
				{/if}
			</span>
		{/if}
		<span class="own {st.cls}" title={st.title}>{st.lab}</span>
		{#if editable}
			<span class="dv-kebab-wrap">
				<button type="button" class="dv-eb" title="Options de la carte" onclick={() => (menuFor = menuFor === n ? null : n)}>⋮</button>
				{#if menuFor === n}
					<div class="dv-menu">
						<button type="button" onclick={() => chooseArt(n)}>Changer l'illustration…</button>
					</div>
				{/if}
			</span>
		{/if}
	</div>
{/snippet}

{#if head}
	<div class="dv-head">{@render head()}</div>
{:else}
<div class="dv-head">
	<div class="col">
		<h2 class="dv-h2">{d ? d[3] || 'Deck' : ''} <span class="fmt">{d ? fmtName(d[1]) : ''}</span></h2>
		{#if d}
			<p class="hint" style="margin:4px 0 0">
				{d[4] || ''} · <b>{d[5] || ''}</b> · #{d[2]}<br />
				{d[6] || ''} — {d[7] || ''} · {frDate(d[8])}{d[12] != null ? ` · ${d[12]} joueurs` : ''}
			</p>
		{/if}
	</div>
	{#if a}
		<div class="dv-kpi">
			<div class="box"><div class="v{a.pct >= 1 ? ' ok' : ''}">{Math.round(a.pct * 100)}%</div><div class="l">possédé</div></div>
			<div class="box"><div class="v" style="color:{a.missingQty ? 'var(--bad)' : 'var(--ok)'}">{a.missingQty || 0}</div><div class="l">cartes manquantes</div></div>
		</div>
	{/if}
	{#if headExtra}{@render headExtra()}{/if}
</div>
{/if}

<div class="dv-body">
	<aside class="dv-hover">
		{#if hoverMeta}
			{@const artId = hovered ? arts[norm(hovered)] || hoverMeta.id : null}
			{#if artId}
				<div class="cardart"><CardThumb sfid={artId} size="large" alt={hovered} loading="eager" /></div>
			{:else if hoverMeta.image_lg || hoverMeta.image}
			<div class="cardart"><img src={hoverMeta.image_lg || hoverMeta.image} alt={hovered} /></div>
		{:else}
			<div class="cardart empty">{hovered || 'Survolez une carte…'}</div>
		{/if}
		{/if}
		<div style="display:{hovered ? '' : 'none'}">
			<div class="cname">{hovered || ''}</div>
			<div class="ctype">{hoverMeta?.type_line || ''}</div>
			<div class="crow"><span class="hint">Coût</span><span class="mc">{#if hoverMeta}<ManaCost cost={hoverMeta.mana_cost} />{/if}</span></div>
			<div class="crow"><span class="hint">Dans la collection</span><b>{hovered ? (a.qtyMap?.get(norm(hovered)) || 0) : ''}</b></div>
			<div class="crow"><span class="hint">Requis par le deck</span><b>{hovered ? fmtQty(hoveredQ) : ''}</b></div>
		</div>
	</aside>

	<div class="dv-list">
		{#each groups as [type, items] (type)}
			{@const isCol = collapsed.has(type)}
			<div class="dvh-group{isCol ? ' collapsed' : ''}">
				<button type="button" style="all:unset;cursor:pointer;display:block;width:100%" onclick={() => { isCol ? collapsed.delete(type) : collapsed.add(type); }}>
					<h4 title="Plier/déplier ce groupe"><span class="chev">{isCol ? '▸' : '▾'}</span> {#if typeIcon(type)}<i class="ic {typeIcon(type)}" aria-hidden="true"></i>{/if} {type} <span class="cnt">({fmtQty(items.reduce((x, [, q]) => x + q, 0))})</span><span class="rule"></span></h4>
				</button>
				{#if !isCol}
					<div class="dvh-items">
						{#each items as [n, q] (n)}
							{@render line(n, q, type === sideKey ? 'side' : 'main')}
						{/each}
					</div>
				{/if}
			</div>
		{/each}
	</div>

	<div class="dv-right">
		{#if right}
			{@render right()}
		{:else}
		{#each sideGroups as [key, items] (key)}
			{@const isCol = collapsed.has(key)}
			<div class="dvh-group{isCol ? ' collapsed' : ''}">
				<button type="button" style="all:unset;cursor:pointer;display:block;width:100%" onclick={() => { isCol ? collapsed.delete(key) : collapsed.add(key); }}>
					<h4 title="Plier/déplier ce groupe"><span class="chev">{isCol ? '▸' : '▾'}</span> {#if typeIcon(key)}<i class="ic {typeIcon(key)}" aria-hidden="true"></i>{/if} {key} <span class="cnt">({fmtQty(items.reduce((x, [, q]) => x + q, 0))})</span><span class="rule"></span></h4>
				</button>
				{#if !isCol}
					<div class="dvh-items">
						{#each items as [n, q] (n)}
							{@render line(n, q, 'side')}
						{/each}
					</div>
				{/if}
			</div>
		{/each}

		<div class="dv-side">
			<div class="dv-legal">
				<h4>Légalité du deck</h4>
				<div>
					{#each Object.entries(legalities.status) as [k, v] (k)}
						{@const w = (legalities.why[k] || []).join(' ; ')}
						<span class="pill" style="margin:2px;color:{v === 'legal' ? 'var(--ok)' : v === 'not' ? 'var(--bad)' : 'var(--muted)'}" title={w}>{LEGAL_FMTS.find((x) => x[0] === k)?.[1]} : {v === 'legal' ? '✔' : v === 'not' ? '✘' : '?'}</span>
					{/each}
				</div>
			</div>
			<div class="hyp">
				<h4>Calculateur hypergéométrique</h4>
				<div class="hr"><span>Cartes dans le deck (N)</span><input type="number" bind:value={hyp.n} min="10" max="100" /></div>
				<div class="hr"><span>Copies de la carte (K)</span><input type="number" bind:value={hyp.k} min="1" max="15" /></div>
				<div class="hr"><span>Cartes tirées (n)</span><input type="number" bind:value={hyp.d} min="1" max="99" /></div>
				<div class="hr"><span>Minimum voulu (k)</span><input type="number" bind:value={hyp.x} min="1" max="15" /></div>
				<div class="res"><span class="hint">P(tirer au moins k)</span><br /><b>{(hypP * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %</b>
					<div class="rbar"><div style="width:{(hypP * 100).toFixed(1)}%"></div></div>
				</div>
			</div>
		</div>
		{/if}
	</div>
</div>

<div class="dv-stats">
	<div class="stat"><h4>Courbe de mana</h4><canvas class="chart" bind:this={cvCurve}></canvas></div>
	<div class="stat"><h4>Couleurs des coûts</h4>
		<div class="donut-wrap"><canvas class="chart" bind:this={cvPie1} style="width:150px;height:150px"></canvas>
			<div class="dleg">{#each Object.entries(costColors(main)).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]) as [k, v] (k)}<div><i style="background:{DV_CCOL[k]}"></i>{DV_CNAMES[k]} <b>{v.toFixed(1).replace('.', ',')}</b></div>{/each}</div>
		</div>
	</div>
	<div class="stat"><h4>Mana produit par les lands</h4>
		<div class="donut-wrap"><canvas class="chart" bind:this={cvPie2} style="width:150px;height:150px"></canvas>
			<div class="dleg">{#each Object.entries(landProduces(main)).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]) as [k, v] (k)}<div><i style="background:{DV_CCOL[k]}"></i>{DV_CNAMES[k]} <b>{v.toFixed(1).replace('.', ',')}</b></div>{/each}</div>
		</div>
	</div>
</div>

{#if maybe.length}
	<div class="dvh-group" style="margin-top:16px">
		<h4><i class="ic ic-type-maybe" aria-hidden="true"></i>Maybeboard <span class="cnt">({fmtQty(maybe.reduce((x, [, q]) => x + q, 0))})</span><span class="rule"></span></h4>
		<div class="dvh-items">
			{#each maybe as [n, q] (n)}
				{@render line(n, q, 'maybe')}
			{/each}
		</div>
	</div>
{/if}

{#if menuFor}
	<div class="dv-menu-overlay" role="presentation" onclick={() => (menuFor = null)} onkeydown={(e) => { if (e.key === 'Escape') menuFor = null; }}></div>
{/if}

{#if artFor}
	<div class="modal-bg open" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) artFor = null; }} onkeydown={(e) => { if (e.key === 'Escape') artFor = null; }}>
		<div class="modal" style="max-width:460px" role="dialog" aria-label="Choisir l'illustration">
			<button type="button" class="close" onclick={() => (artFor = null)}>✕</button>
			<h3 style="margin-top:0">Illustration de « {artFor} »</h3>
			<p class="hint">Par défaut : 1ʳᵉ édition. Le choix est mémorisé pour les decks perso.</p>
			<div class="dv-prints">
				{#each printsList as p (p.id)}
					<button type="button" class="dv-print{arts[norm(artFor)] === p.id ? ' sel' : ''}" onclick={() => pickArt(p)}>
						{#if p.image}<img src={p.image} alt="" loading="lazy" />{/if}
						<span>{p.set_name || p.set} · {p.set.toUpperCase()} {p.cn}{p.released_at ? ` · ${p.released_at.slice(0, 4)}` : ''}</span>
					</button>
				{:else}
					<p class="hint">Chargement des éditions…</p>
				{/each}
			</div>
		</div>
	</div>
{/if}

<style>
	.dv-kebab-wrap {
		position: relative;
		display: inline-flex;
	}
	.dv-menu {
		position: absolute;
		right: 0;
		top: calc(100% + 2px);
		z-index: 95;
		display: flex;
		flex-direction: column;
		min-width: 140px;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 8px;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
		overflow: hidden;
	}
	.dv-menu button {
		all: unset;
		cursor: pointer;
		padding: 6px 10px;
		color: var(--text);
		font-size: 13px;
		text-align: left;
		white-space: nowrap;
	}
	.dv-menu button:hover {
		background: var(--panel2);
		color: var(--accent);
	}
	.dv-menu-overlay {
		position: fixed;
		inset: 0;
		z-index: 94;
	}
	.dv-kebab-wrap .dv-eb {
		width: 5px;
		min-width: 5px;
		padding: 0;
		border: none; /* pas de cadre autour du ⋮ */
		background: none;
	}
	.dv-prints {
		max-height: 340px;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-top: 8px;
	}
	.dv-print {
		all: unset;
		cursor: pointer;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px 6px;
		border-radius: 6px;
		color: var(--text);
		font-size: 13px;
	}
	.dv-print:hover {
		background: var(--panel2);
	}
	.dv-print.sel {
		outline: 1px solid var(--accent);
	}
	.dv-print img {
		width: 28px;
		height: 39px;
		border-radius: 3px;
	}
	.dv-editbtns {
		display: inline-flex;
		align-items: center; /* icônes +/− (10px) centrées verticalement avec SB/MD (18px) */
		gap: 2px;
		margin: 0 4px;
	}
	.dv-eb {
		all: unset;
		cursor: pointer;
		min-width: 18px;
		height: 18px;
		padding: 0 3px;
		border: 1px solid var(--border);
		border-radius: 5px;
		font-size: 11px;
		line-height: 1;
		text-align: center;
		color: var(--muted);
		opacity: 0.8;
	}
	.dv-eb:hover {
		opacity: 1;
		color: var(--accent);
		border-color: var(--accent);
	}
	/* + et − en icônes SVG (masque CSS, moins de place que du texte) */
	.dv-ic-plus,
	.dv-ic-minus {
		padding: 0;
		width: 10px;
		height: 10px;
		min-width: 10px;
		background-color: currentColor;
		-webkit-mask: center/contain no-repeat;
		mask: center/contain no-repeat;
	}
	.dv-ic-plus {
		-webkit-mask-image: url('/assets/icons/plus.svg');
		mask-image: url('/assets/icons/plus.svg');
	}
	.dv-ic-minus {
		-webkit-mask-image: url('/assets/icons/minus.svg');
		mask-image: url('/assets/icons/minus.svg');
	}
</style>
