/* charts.js — portage des graphiques canvas de js/views/stats.js.
   Un canvas ne résout PAS var(--…) dans fillStyle : couleurs résolues via getComputedStyle. */

/** donut carré (300×300, affiché rond) avec % du 1er segment au centre */
export function chartDonut(cv, vals, labels, colors) {
	const ctx = cv.getContext('2d');
	const S = (cv.width = cv.height = 300); // canvas CARRÉ : affiché rond (boîte CSS 150×150)
	const cx = S / 2,
		cy = S / 2,
		R = S / 2 - 14,
		r = R * 0.6;
	const cs = getComputedStyle(document.documentElement);
	const panel2 = cs.getPropertyValue('--panel2').trim() || '#232838';
	const textC = cs.getPropertyValue('--text').trim() || '#e8eaf0';
	const muted = cs.getPropertyValue('--muted').trim() || '#9aa1b5';
	colors = colors.map((c) => (c.startsWith('var(') ? cs.getPropertyValue(c.slice(4, -1)).trim() || '#888' : c));
	const total = vals.reduce((a, b) => a + b, 0) || 1;
	let ang = -Math.PI / 2;
	vals.forEach((v, i) => {
		const a2 = ang + (v / total) * Math.PI * 2;
		ctx.beginPath();
		ctx.arc(cx, cy, R, ang, a2);
		ctx.arc(cx, cy, r, a2, ang, true);
		ctx.closePath();
		ctx.fillStyle = colors[i];
		ctx.fill();
		ang = a2;
	});
	ctx.fillStyle = panel2;
	ctx.beginPath();
	ctx.arc(cx, cy, r, 0, Math.PI * 2);
	ctx.fill();
	ctx.fillStyle = textC;
	ctx.font = 'bold 26px system-ui';
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	const pct = total ? Math.round((vals[0] / total) * 100) : 0;
	ctx.fillText(pct + '%', cx, cy - 8);
	ctx.font = '12px system-ui';
	ctx.fillStyle = muted;
	ctx.fillText(labels[0], cx, cy + 16);
}

/** barres verticales avec valeur au-dessus de chaque colonne */
export function chartBars(cv, labels, vals, colors, fmtV) {
	const ctx = cv.getContext('2d');
	const W = (cv.width = 560),
		H = (cv.height = 220);
	const cs = getComputedStyle(document.documentElement);
	const muted = cs.getPropertyValue('--muted').trim() || '#9aa1b5';
	const textC = cs.getPropertyValue('--text').trim() || '#e8eaf0';
	colors = colors.map((c) => (c.startsWith('var(') ? cs.getPropertyValue(c.slice(4, -1)).trim() || '#888' : c));
	const max = Math.max(...vals, 1);
	const bw = (W - 40) / vals.length;
	ctx.textAlign = 'center';
	vals.forEach((v, i) => {
		const h = (v / max) * (H - 70);
		ctx.fillStyle = colors[i % colors.length];
		ctx.fillRect(20 + i * bw + bw * 0.15, H - 40 - h, bw * 0.7, h);
		ctx.font = 'bold 13px system-ui';
		ctx.fillStyle = textC;
		ctx.fillText(fmtV ? fmtV(v) : v, 20 + i * bw + bw / 2, H - 46 - h);
		ctx.font = '13px system-ui';
		ctx.fillStyle = muted;
		ctx.fillText(labels[i], 20 + i * bw + bw / 2, H - 20);
	});
}
