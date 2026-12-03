<script>
	/* Zoomer — zoom au survol des images de cartes (portage de la délégation globale
	   de js/ui.js) : toute <img data-zoom="..."> affiche sa version large dans #zoomer. */
	import { onMount } from 'svelte';

	let img;
	let visible = $state(false);

	onMount(() => {
		const z = () => document.getElementById('zoomer');
		const onOver = (e) => {
			const im = e.target;
			if (im && im.tagName === 'IMG' && im.dataset.zoom) {
				// repli CDN si la version large locale est absente (404)
				img.onerror = () => {
					if (im.dataset.zoomFb && img.src !== im.dataset.zoomFb) img.src = im.dataset.zoomFb;
				};
				img.src = im.dataset.zoom;
				visible = true;
			}
		};
		const onOut = (e) => {
			if (e.target && e.target.tagName === 'IMG' && e.target.dataset.zoom) visible = false;
		};
		const onMove = (e) => {
			const el = z();
			if (!el || !visible) return;
			const w = 300,
				h = 420;
			let x = e.clientX + 18,
				y = e.clientY - h / 2;
			if (x + w > innerWidth) x = e.clientX - w - 18;
			y = Math.max(8, Math.min(innerHeight - h - 8, y));
			el.style.left = x + 'px';
			el.style.top = y + 'px';
		};
		document.addEventListener('mouseover', onOver);
		document.addEventListener('mouseout', onOut);
		document.addEventListener('mousemove', onMove);
		return () => {
			document.removeEventListener('mouseover', onOver);
			document.removeEventListener('mouseout', onOut);
			document.removeEventListener('mousemove', onMove);
		};
	});
</script>

<div id="zoomer" style="display:{visible ? 'block' : 'none'}"><img bind:this={img} alt="" /></div>
