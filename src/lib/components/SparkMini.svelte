<script>
	/* SparkMini — petite sparkline d'une ligne du tableau Marché (portage de drawSpark
	   js/views/market.js, courbe seule 110x30) : survol -> date + prix. Couleurs résolues
	   via getComputedStyle (un canvas ne résout pas var(--…) dans strokeStyle). */
	import { onMount } from 'svelte';
	import { eur, frDate } from '#lib/model/util.js';

	let { pts = [], W = 110, H = 30 } = $props();

	let cv = $state(null);
	let hover = $state(null); // indice du point survolé
	let hoverX = $state(0); // position du pointeur dans le canvas (pour la fenêtre de hover)
	let hoverY = $state(0);

	function draw() {
		if (!cv) return;
		const dpr = window.devicePixelRatio || 1;
		const cs = getComputedStyle(document.documentElement);
		const accent = cs.getPropertyValue('--accent').trim() || '#5b8cff';
		const cMuted = cs.getPropertyValue('--muted').trim() || 'rgba(255,255,255,.75)';
		const cText = cs.getPropertyValue('--text').trim() || '#e8eaf0';
		cv.width = W * dpr;
		cv.height = H * dpr;
		cv.style.width = W + 'px';
		cv.style.height = H + 'px';
		const ctx = cv.getContext('2d');
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, W, H);
		if (!pts.length) return;
		const vals = pts.map((p) => p[1]);
		const lo = Math.min(...vals);
		const hi = Math.max(...vals);
		const span = Math.max(1e-9, hi - lo);
		const X = (i) => 2 + ((W - 4) * i) / (pts.length - 1 || 1);
		const Y = (v) => H - 4 - ((H - 8) * (v - lo)) / span;
		ctx.strokeStyle = accent;
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		pts.forEach((p, i) => {
			const x = X(i);
			const y = Y(p[1]);
			i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
		});
		ctx.stroke();
		if (hover != null) {
			const p = pts[Math.max(0, Math.min(pts.length - 1, hover))];
			const txt = `${frDate(p[0])} · ${eur(p[1])}`;
			ctx.fillStyle = cText;
			ctx.beginPath();
			ctx.arc(X(hover), Y(p[1]), 2.5, 0, Math.PI * 2);
			ctx.fill();
			ctx.font = 'bold 10px sans-serif';
			const tw = ctx.measureText(txt).width + 8;
			const th = 17;
			const bx = Math.min(Math.max(hoverX - tw / 2, 0), W - tw);
			const by = Math.min(hoverY + 12, H - th - 2); // fenêtre de hover SOUS le pointeur
			ctx.fillStyle = 'rgba(20,22,30,.92)';
			ctx.fillRect(bx, by, tw, th);
			ctx.fillStyle = cMuted;
			ctx.textAlign = 'left';
			ctx.fillText(txt, bx + 4, by + 11);
		}
	}

	function onMove(e) {
		if (!pts.length) return;
		const r = cv.getBoundingClientRect();
		const i = Math.round(((e.clientX - r.left - 2) / (r.width - 4)) * (pts.length - 1 || 0));
		hover = Math.max(0, Math.min(pts.length - 1, i));
		hoverX = e.clientX - r.left;
		hoverY = e.clientY - r.top;
		draw();
	}

	onMount(() => {
		draw();
	});

	$effect(() => {
		pts;
		draw();
	});
</script>

<canvas bind:this={cv} onmousemove={onMove} onmouseleave={() => { hover = null; draw(); }}></canvas>
