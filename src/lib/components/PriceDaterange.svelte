<script>
	/* PriceDaterange — timeline des jours historisés (vert = au moins 1 prix, rouge = aucun)
	   avec une jauge à 2 curseurs superposée directement dessus + 2 date pickers synchronisés.
	   Portage de mountPriceTimeline (js/core/pricedb.js) + wireDateGauge (js/views/market.js),
	   utilisé par la vue Marché. Valeurs from/to = ordinaux de jours ; `days` = ordinaux triés
	   des jours AVEC prix (les curseurs snappent dessus). Le commit ne part que au relâchement
	   d'un curseur (change) ou au choix d'une date (comme le vanilla : pas de filtre en direct). */
	import { onMount } from 'svelte';
	import { isoOf, ordOf, frDate } from '#lib/model/util.js';

	let { min = 0, max = 0, days = [], from = $bindable(null), to = $bindable(null), oncommit } = $props();

	let i0 = $state(0); // indice du curseur "début" dans days
	let i1 = $state(0); // indice du curseur "fin"
	let cv = $state(null);
	let hover = $state(null);
	let init = false;

	const nearest = (o) => {
		let bi = 0;
		let bd = Infinity;
		days.forEach((d, i) => {
			const dd = Math.abs(d - o);
			if (dd < bd) {
				bd = dd;
				bi = i;
			}
		});
		return bi;
	};

	/* init une seule fois quand les jours sont là (les curseurs appartiennent ensuite au composant) */
	$effect(() => {
		if (!init && days.length) {
			init = true;
			i0 = from == null ? 0 : nearest(from);
			i1 = to == null ? days.length - 1 : nearest(to);
			i1 = Math.min(days.length - 1, Math.max(i0, i1));
		}
	});

	function draw() {
		if (!cv || !days.length || max < min) return;
		const n = max - min + 1;
		const H = 36;
		const padL = 8;
		const padR = 8;
		const lineY = 22;
		const dpr = window.devicePixelRatio || 1;
		const w = cv.parentElement.clientWidth || 600;
		cv.width = Math.round(w * dpr);
		cv.height = Math.round(H * dpr);
		const ctx = cv.getContext('2d');
		ctx.setTransform(1, 0, 0, 1, 0, 0); // dessin en pixels device : coordonnées entières identiques pour toutes les cases
		const cs = getComputedStyle(document.documentElement); // canvas ne résout pas var(--…)
		const green = cs.getPropertyValue('--ok').trim() || '#3fbf6f';
		const red = cs.getPropertyValue('--bad').trim() || '#e05252';
		const cText = cs.getPropertyValue('--text').trim() || '#e8eaf0';
		const seg = (w - padL - padR) / n;
		const daySet = new Set(days);
		ctx.clearRect(0, 0, cv.width, cv.height);
		const y0 = Math.round(lineY * dpr);
		const bh = Math.round(10 * dpr);
		for (let i = 0; i < n; i++) {
			const x0 = Math.round((padL + i * seg) * dpr);
			const x1 = Math.max(x0 + 1, Math.round((padL + (i + 1) * seg) * dpr));
			ctx.fillStyle = daySet.has(min + i) ? green : red;
			ctx.fillRect(x0, y0, x1 - x0, bh);
		}
		if (hover != null) {
			const i = Math.min(n - 1, Math.max(0, hover - min));
			const x = Math.round((padL + i * seg + seg / 2) * dpr) + 0.5;
			ctx.strokeStyle = cText;
			ctx.lineWidth = Math.max(1, Math.round(1.5 * dpr));
			ctx.beginPath();
			ctx.moveTo(x, Math.round(6 * dpr));
			ctx.lineTo(x, Math.round((lineY + 12) * dpr));
			ctx.stroke();
			const label = frDate(isoOf(hover));
			ctx.font = 'bold ' + Math.round(11 * dpr) + 'px sans-serif';
			const tw = Math.ceil(ctx.measureText(label).width) + Math.round(10 * dpr);
			const lh = Math.round(16 * dpr);
			let bx = Math.round((padL + i * seg + seg / 2 - tw / (2 * dpr)) * dpr);
			bx = Math.min(Math.max(bx, Math.round(2 * dpr)), cv.width - tw - Math.round(2 * dpr));
			ctx.fillStyle = 'rgba(20,22,30,.92)';
			ctx.fillRect(bx, 0, tw, lh);
			ctx.strokeStyle = 'rgba(255,255,255,.35)';
			ctx.strokeRect(bx + 0.5, 0.5, tw - 1, lh - 1);
			ctx.fillStyle = '#fff';
			ctx.textAlign = 'left';
			ctx.fillText(label, bx + Math.round(5 * dpr), Math.round(12 * dpr));
		}
	}

	function onMove(e) {
		if (!days.length) return;
		const n = max - min + 1;
		const r = cv.getBoundingClientRect();
		const seg = (r.width - 16) / n;
		const i = Math.floor((e.clientX - r.left - 8) / seg);
		hover = i >= 0 && i < n ? min + i : null;
		draw();
	}

	function apply() {
		let a = i0;
		let b = i1;
		if (a > b) {
			const t = a;
			a = b;
			b = t;
		}
		i0 = a;
		i1 = b;
		from = days[a];
		to = days[b];
		oncommit?.(from, to);
	}

	function onDfrom(e) {
		if (e.currentTarget.value) i0 = nearest(ordOf(e.currentTarget.value));
		apply();
	}
	function onDto(e) {
		if (e.currentTarget.value) i1 = nearest(ordOf(e.currentTarget.value));
		apply();
	}

	onMount(() => {
		draw();
		const ro = new ResizeObserver(draw);
		ro.observe(cv);
		return () => ro.disconnect();
	});

	$effect(() => {
		days;
		min;
		max;
		draw();
	});
</script>

{#if days.length}
	<div class="daterange">
		<canvas bind:this={cv} onmousemove={onMove} onmouseleave={() => { hover = null; draw(); }}></canvas>
		<input type="range" min="0" max={days.length - 1} step="1" bind:value={i0} style="z-index:{i0 > i1 - 2 ? 5 : 3}" onchange={apply} aria-label="Date de début" />
		<input type="range" min="0" max={days.length - 1} step="1" bind:value={i1} onchange={apply} aria-label="Date de fin" />
	</div>
	<div class="row" style="justify-content:space-between;margin-top:2px">
		<span class="hint" style="font-weight:600">{frDate(isoOf(days[Math.min(i0, i1)]))}</span>
		<span class="hint" style="font-weight:600">{frDate(isoOf(days[Math.max(i0, i1)]))}</span>
	</div>
	<div class="row" style="gap:6px;margin-top:2px">
		<input type="date" min={isoOf(min)} max={isoOf(max)} value={isoOf(days[i0])} onchange={onDfrom} title="Date de début (calendrier)" />
		<span class="hint">→</span>
		<input type="date" min={isoOf(min)} max={isoOf(max)} value={isoOf(days[i1])} onchange={onDto} title="Date de fin (calendrier)" />
	</div>
{:else}
	<p class="hint">Aucun jour historisé dans prices.db : lancez une mise à jour (Paramètres).</p>
{/if}

<style>
	/* jauge de DATES sur la priceline : la timeline vert/rouge + les 2 boules déplaçables
	   superposées directement dessus (porté depuis css/app.css) */
	.daterange {
		position: relative;
		height: 40px;
		margin-top: 10px;
	}
	.daterange canvas {
		position: absolute;
		top: 2px;
		left: 0;
		width: 100%;
		height: 36px;
		display: block;
		cursor: crosshair;
	}
	.daterange input[type='range'] {
		position: absolute;
		top: 21px;
		left: 0;
		width: 100%;
		height: 16px;
		margin: 0;
		-webkit-appearance: none;
		appearance: none;
		background: none;
		pointer-events: none;
	}
	.daterange input[type='range']::-webkit-slider-thumb {
		-webkit-appearance: none;
		appearance: none;
		pointer-events: auto;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: var(--panel);
		border: 2px solid var(--accent);
		cursor: grab;
	}
	.daterange input[type='range']::-moz-range-thumb {
		pointer-events: auto;
		width: 13px;
		height: 13px;
		border-radius: 50%;
		background: var(--panel);
		border: 2px solid var(--accent);
		cursor: grab;
	}
</style>
