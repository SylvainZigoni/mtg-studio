<script>
	/* PriceTimeline — timeline des jours historisés (vert = au moins 1 prix, rouge = aucun),
	   en LECTURE SEULE avec croix de survol + date. Portage de mountPriceTimeline
	   (js/core/pricedb.js), utilisée par la vue Paramètres (contrairement à PriceDaterange,
	   pas de jauge à curseurs ici). from/to/days = ordinaux de jours proleptiques. */
	import { onMount } from 'svelte';
	import { isoOf, frDate } from '#lib/model/util.js';

	let { from = 0, to = 0, days = [] } = $props();

	let cv = $state(null);
	let hover = $state(null);

	function draw() {
		if (!cv || !days.length || to < from) return;
		const n = to - from + 1;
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
			ctx.fillStyle = daySet.has(from + i) ? green : red;
			ctx.fillRect(x0, y0, x1 - x0, bh);
		}
		if (hover != null) {
			const i = Math.min(n - 1, Math.max(0, hover - from));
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
		const n = to - from + 1;
		const r = cv.getBoundingClientRect();
		const seg = (r.width - 16) / n;
		const i = Math.floor((e.clientX - r.left - 8) / seg);
		hover = i >= 0 && i < n ? from + i : null;
		draw();
	}

	onMount(() => {
		draw();
		const ro = new ResizeObserver(draw);
		ro.observe(cv);
		return () => ro.disconnect();
	});

	$effect(() => {
		from;
		to;
		days;
		draw();
	});
</script>

{#if days.length}
	<canvas
		bind:this={cv}
		style="width:100%;height:36px;display:block;cursor:crosshair"
		onmousemove={onMove}
		onmouseleave={() => {
			hover = null;
			draw();
		}}
	></canvas>
{:else}
	<p class="hint">Aucun jour historisé dans prices.db : lancez une mise à jour ci-dessus.</p>
{/if}
