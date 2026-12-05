<script>
	/* PriceRange — jauge de prix à deux poignées (échelle logarithmique).
	   Portage de priceRangeHTML/wirePriceRange/setPriceBounds (js/ui.js).
	   Bornes initiales : /api/pricerange (min/max de prices.db), repli 0,01 €..1000 €.
	   `bounds` ne fait qu'élargir la plage (cache froid) : jamais de resserrement. */
	import { onMount } from 'svelte';
	import { eur } from '#lib/model/util.js';
	import { priceRange } from '#lib/api/market.js';

	/** { pmin: string, pmax: string } — '' = pas de borne */
	let { f = $bindable(), oncommit } = $props();

	let floor = $state(0.01);
	let top = $state(1000);
	let fullFloor = 0.01;
	let fullTop = 1000;
	let rmin = $state(0);
	let rmax = $state(1000);
	let boundsRequested = null;

	const toT = (v) => Math.max(0, Math.min(1000, Math.round((1000 * Math.log(Math.max(v, floor) / floor)) / Math.log(top / floor))));
	const toV = (t) => floor * Math.pow(top / floor, t / 1000);

	function paint() {
		const a = rmin,
			b = rmax;
		f.pmin = a === 0 ? '' : String(Math.round(toV(a) * 100) / 100);
		f.pmax = b >= 1000 ? '' : String(Math.round(toV(b) * 100) / 100);
	}

	function applyAndCommit() {
		paint();
		oncommit?.();
	}

	/** élargit la plage si besoin (jamais de resserrement) — appelé par la vue après chaque page */
	export function setPriceBounds(mn, mx) {
		if (!(mx > 0) || !(mn >= 0) || mn >= mx) return;
		floor = Math.min(fullFloor, Math.max(0.01, mn));
		top = Math.max(fullTop, mx);
		rmin = f.pmin !== '' ? toT(+f.pmin) : 0;
		rmax = f.pmax !== '' ? toT(+f.pmax) : 1000;
		if (rmin > rmax) rmin = rmax;
		paint();
	}

	onMount(async () => {
		try {
			const j = await priceRange();
			floor = Math.max(0.01, +j.min || 0.01);
			top = Math.max(1, +j.max || 1);
		} catch {
			floor = 0.01;
			top = 1000;
		}
		fullFloor = floor;
		fullTop = top;
		rmin = f.pmin !== '' ? toT(+f.pmin) : 0;
		rmax = f.pmax !== '' ? toT(+f.pmax) : 1000;
		if (boundsRequested) setPriceBounds(boundsRequested[0], boundsRequested[1]);
		paint();
	});
</script>

<div class="pricerange" title="Fourchette de prix (échelle logarithmique)">
	<div class="pr-track"><div class="pr-fill" style="left:{rmin / 10}%;width:{Math.max(0, (rmax - rmin) / 10)}%"></div></div>
	<input
		type="range"
		aria-label="Prix minimum"
		min="0"
		max="1000"
		step="1"
		bind:value={rmin}
		oninput={() => {
			if (rmin > rmax) rmin = rmax;
			paint();
		}}
		onchange={applyAndCommit}
	/>
	<input
		type="range"
		aria-label="Prix maximum"
		min="0"
		max="1000"
		step="1"
		bind:value={rmax}
		style="z-index:{rmin > rmax - 15 ? 5 : 3}"
		oninput={() => {
			if (rmax < rmin) rmax = rmin;
			paint();
		}}
		onchange={applyAndCommit}
	/>
	<div class="pr-labs">
		<span>{rmin === 0 ? '0 €' : eur(toV(rmin))}</span>
		<span>{rmax >= 1000 ? eur(top) : eur(toV(rmax))}</span>
	</div>
</div>
