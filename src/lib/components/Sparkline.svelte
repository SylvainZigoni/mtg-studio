<script>
	/* Sparkline — courbe d'historique de prix (canvas), portage du design de drawTotal
	   (js/views/market.js) : aire sous la courbe, axe des prix, axe des dates, légende,
	   infobulle au survol. Les couleurs viennent de var(--…) résolues via getComputedStyle
	   (un canvas ne résout pas var(--…) dans fillStyle). */
	import { onMount } from 'svelte';
	import { eur, frDate } from '#lib/model/util.js';

	/** series = [{ label, pts: [["YYYY-MM-DD", prix]…], color? }] */
	let { series = [], H = 120 } = $props();

	let cv;
	let hover = $state(null);

	function draw() {
		if (!cv) return;
		const allPts = series.flatMap((s) => s.pts || []);
		const main = series.find((s) => s.pts && s.pts.length) || { pts: [] };
		const dpr = window.devicePixelRatio || 1;
		const cs = getComputedStyle(document.documentElement);
		const accent = cs.getPropertyValue('--accent').trim() || '#5b8cff';
		const cSoft = cs.getPropertyValue('--accent-soft').trim() || 'rgba(91,140,255,.10)';
		const cMuted = cs.getPropertyValue('--muted').trim() || 'rgba(255,255,255,.55)';
		const cText = cs.getPropertyValue('--text').trim() || '#e8eaf0';
		const w = cv.clientWidth || cv.parentElement.clientWidth || 400;
		cv.width = Math.round(w * dpr);
		cv.height = Math.round(H * dpr);
		cv.style.height = H + 'px';
		const ctx = cv.getContext('2d');
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		const vals = allPts.map((p) => p[1]);
		const lo = vals.length ? Math.min(...vals) : 0;
		const hi = vals.length ? Math.max(...vals) : 1;
		const span = Math.max(1e-9, hi - lo);
		ctx.font = '10px sans-serif';
		let padL = 4;
		for (let g = 0; g <= 4; g++) padL = Math.max(padL, ctx.measureText(eur(lo + (span * g) / 4)).width + 8);
		const Y = (v) => H - 18 - ((H - 32) * (v - lo)) / span;
		const paint = (hov) => {
			ctx.clearRect(0, 0, w, H);
			if (!allPts.length) {
				ctx.fillStyle = cMuted;
				ctx.font = '11px sans-serif';
				ctx.textAlign = 'left';
				ctx.fillText('Aucun prix historisé sur la période.', 4, H / 2);
				return;
			}
			for (let g = 0; g <= 4; g++) {
				const v = lo + (span * g) / 4;
				const y = Y(v);
				ctx.strokeStyle = cMuted;
				ctx.globalAlpha = 0.25;
				ctx.lineWidth = 1;
				ctx.beginPath();
				ctx.moveTo(padL, y);
				ctx.lineTo(w - 4, y);
				ctx.stroke();
				ctx.globalAlpha = 1;
				ctx.fillStyle = cMuted;
				ctx.font = '10px sans-serif';
				ctx.textAlign = 'right';
				ctx.fillText(eur(v), padL - 4, y + 3);
			}
			ctx.textAlign = 'left';
			for (const s of series) {
				if (!s.pts || !s.pts.length) continue;
				const n = s.pts.length;
				const X = (i) => padL + ((w - padL - 4) * i) / (n - 1 || 1);
				ctx.beginPath();
				ctx.moveTo(X(0), H - 14);
				s.pts.forEach((p, i) => ctx.lineTo(X(i), Y(p[1])));
				ctx.lineTo(X(n - 1), H - 14);
				ctx.closePath();
				if (s.color) {
					ctx.globalAlpha = 0.12;
					ctx.fillStyle = s.color;
					ctx.fill();
					ctx.globalAlpha = 1;
				} else {
					ctx.fillStyle = cSoft;
					ctx.fill();
				}
				ctx.strokeStyle = s.color || accent;
				ctx.lineWidth = 2;
				ctx.beginPath();
				s.pts.forEach((p, i) => {
					const x = X(i);
					const y = Y(p[1]);
					i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
				});
				ctx.stroke();
			}
			ctx.fillStyle = cMuted;
			ctx.font = '10px sans-serif';
			ctx.textAlign = 'left';
			if (main.pts.length) {
				ctx.fillText(frDate(main.pts[0][0]), padL, H - 4);
				ctx.textAlign = 'right';
				ctx.fillText(frDate(main.pts[main.pts.length - 1][0]) + ' - ' + eur(main.pts[main.pts.length - 1][1]), w - 4, H - 4);
			}
			const hasLegend = series.some((s) => s.label);
			if (hasLegend) {
				let lx = padL;
				ctx.textAlign = 'left';
				for (const s of series) {
					if (!s.label || !s.pts || !s.pts.length) continue;
					ctx.fillStyle = s.color || accent;
					ctx.fillRect(lx, 3, 8, 3);
					ctx.fillStyle = cMuted;
					ctx.fillText(s.label, lx + 12, 9);
					lx += 12 + ctx.measureText(s.label).width + 14;
				}
			}
			if (hov != null && main.pts.length) {
				const i = Math.max(0, Math.min(main.pts.length - 1, hov));
				const n = main.pts.length;
				const x = padL + ((w - padL - 4) * i) / (n - 1 || 1);
				const y = Y(main.pts[i][1]);
				ctx.strokeStyle = cText;
				ctx.globalAlpha = 0.5;
				ctx.beginPath();
				ctx.moveTo(x, 12);
				ctx.lineTo(x, H - 14);
				ctx.stroke();
				ctx.globalAlpha = 1;
				ctx.fillStyle = cText;
				ctx.beginPath();
				ctx.arc(x, y, 3, 0, Math.PI * 2);
				ctx.fill();
				const label = frDate(main.pts[i][0]) + ' — ' + eur(main.pts[i][1]);
				ctx.font = 'bold 10px sans-serif';
				const tw = ctx.measureText(label).width + 10;
				let bx = Math.min(Math.max(x - tw / 2, 2), w - tw - 2);
				ctx.fillStyle = 'rgba(20,22,30,.92)';
				ctx.fillRect(bx, 14, tw, 15);
				ctx.fillStyle = '#fff';
				ctx.textAlign = 'left';
				ctx.fillText(label, bx + 5, 25);
			}
		};
		paint(hover);
	}

	function onMove(e) {
		const main = series.find((s) => s.pts && s.pts.length);
		if (!main || !main.pts.length) return;
		const r = cv.getBoundingClientRect();
		const w = r.width;
		const padL = 40;
		const n = main.pts.length;
		const i = Math.round(((e.clientX - r.left - padL) / (w - padL - 4)) * (n - 1 || 0));
		hover = Math.max(0, Math.min(n - 1, i));
		draw();
	}

	onMount(() => {
		draw();
		const ro = new ResizeObserver(draw);
		ro.observe(cv);
		return () => ro.disconnect();
	});

	$effect(() => {
		series;
		draw();
	});
</script>

<canvas class="spark" style="width:100%" bind:this={cv} onmousemove={onMove} onmouseleave={() => { hover = null; draw(); }}></canvas>
