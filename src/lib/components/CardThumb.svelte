<script>
	/* CardThumb — image de carte en cache LOCAL d'abord (assets/cards/<size>/<c1>/<c2>/<sfid>.jpg,
	   gitignoré), repli CDN cards.scryfall.io + persistance via POST /api/cards/image.
	   Portage de js/core/cardimg.js. */
	import { cardsImage } from '#lib/api/cards.js';

	const IMG_SIZES = new Set(['small', 'normal', 'large', 'art_crop', 'border_crop']);
	const SFID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

	let { sfid, size = 'normal', alt = '', cls = '', loading = /** @type {'lazy' | 'eager'} */ ('lazy'), style = '', zoom = false } = $props();

	const localUrl = (/** @type {string} */ id) => `/assets/cards/${size}/${id[0]}/${id[1]}/${id}.jpg`;
	const cdnUrl = (/** @type {string} */ id) => `https://cards.scryfall.io/${size}/front/${id[0]}/${id[1]}/${id}.jpg`;
	// zoom : version large LOCALE d'abord (si déjà téléchargée), repli CDN via data-zoom-fb
	const zoomUrl = $derived(zoom && sfid ? `/assets/cards/large/${sfid[0]}/${sfid[1]}/${sfid}.jpg` : null);
	const zoomFallback = $derived(zoom && sfid ? `https://cards.scryfall.io/large/front/${sfid[0]}/${sfid[1]}/${sfid}.jpg` : null);

	/* repli clé par sfid : un changement de carte (survol rapide dans le visualiseur) ne doit
	   ni hériter du fallback d'une autre carte, ni bloquer les prochains replis (busy latched) */
	let resolved = $state(/** @type {{ sfid: string, url: string } | null} */ (null)); // repli CDN (ou local après persistance)
	let inFlight = $state(''); // sfid en cours de téléchargement CDN
	const src = $derived.by(() => {
		if (!sfid || !SFID_RE.test(sfid) || !IMG_SIZES.has(size)) return '';
		if (resolved && resolved.sfid === sfid) return resolved.url;
		return localUrl(sfid); // cache LOCAL d'abord
	});

	/** repli : télécharge le JPEG depuis le CDN, le persiste via le serveur, recharge en local */
	async function onError() {
		const id = sfid;
		if (!id || inFlight === id) return;
		inFlight = id;
		try {
			const r = await fetch(cdnUrl(id));
			let url = cdnUrl(id);
			if (r.ok) {
				const buf = new Uint8Array(await r.arrayBuffer());
				if (buf.length >= 100 && buf[0] === 0xFF && buf[1] === 0xD8) {
					let bin = '';
					for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
					const r2 = await cardsImage(id, size, btoa(bin)).catch(() => null);
					// persistée : on recharge en local AVEC un query-param — sinon l'URL est
					// identique au src courant et Svelte ne réécrit pas l'attribut : l'image
					// reste cassée (barre noire) bien que le fichier existe désormais
					if (r2) url = localUrl(id) + '?v=1';
				}
			}
			if (sfid === id) resolved = { sfid: id, url }; // ne pas écraser si l'utilisateur a déjà survolé une autre carte
		} catch {
			if (sfid === id) resolved = { sfid: id, url: cdnUrl(id) };
		} finally {
			if (inFlight === id) inFlight = '';
		}
	}
</script>

{#if src}
	<img class={cls || null} {src} {alt} {loading} {style} data-zoom={zoomUrl || undefined} data-zoom-fb={zoomFallback || undefined} onerror={onError} />
{/if}
