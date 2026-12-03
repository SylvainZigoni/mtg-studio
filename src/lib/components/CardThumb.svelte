<script>
	/* CardThumb — image de carte en cache LOCAL d'abord (assets/cards/<size>/<c1>/<c2>/<sfid>.jpg,
	   gitignoré), repli CDN cards.scryfall.io + persistance via POST /api/cards/image.
	   Portage de js/core/cardimg.js. */
	import { cardsImage } from '#lib/api/cards.js';

	const IMG_SIZES = new Set(['small', 'normal', 'large', 'art_crop', 'border_crop']);
	const SFID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

	let { sfid, size = 'normal', alt = '', cls = '', loading = /** @type {'lazy' | 'eager'} */ ('lazy'), style = '', zoom = false } = $props();

	const cardImgCDN = $derived(sfid ? `https://cards.scryfall.io/${size}/front/${sfid[0]}/${sfid[1]}/${sfid}.jpg` : '');
	// zoom : version large LOCALE d'abord (si déjà téléchargée), repli CDN via data-zoom-fb
	const zoomUrl = $derived(zoom && sfid ? `/assets/cards/large/${sfid[0]}/${sfid[1]}/${sfid}.jpg` : null);
	const zoomFallback = $derived(zoom && sfid ? `https://cards.scryfall.io/large/front/${sfid[0]}/${sfid[1]}/${sfid}.jpg` : null);
	const cardImgLocal = $derived(sfid ? `/assets/cards/${size}/${sfid[0]}/${sfid[1]}/${sfid}.jpg` : '');

	let fallback = $state('');
	let busy = $state(false);
	const src = $derived(fallback || (sfid && SFID_RE.test(sfid) && IMG_SIZES.has(size) ? cardImgLocal : ''));

	/** repli : télécharge le JPEG depuis le CDN, le persiste via le serveur, recharge en local */
	async function onError() {
		if (!sfid || !cardImgCDN || busy) return;
		busy = true;
		try {
			const r = await fetch(cardImgCDN);
			if (!r.ok) {
				fallback = cardImgCDN;
				return;
			}
			const buf = new Uint8Array(await r.arrayBuffer());
			if (buf.length < 100 || buf[0] !== 0xFF || buf[1] !== 0xD8) {
				fallback = cardImgCDN; // pas un JPEG
				return;
			}
			let bin = '';
			for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
			const r2 = await cardsImage(sfid, size, btoa(bin)).catch(() => null);
			fallback = r2 ? cardImgLocal : cardImgCDN;
		} catch {
			fallback = cardImgCDN;
		}
	}
</script>

{#if src}
	<img class={cls || null} {src} {alt} {loading} {style} data-zoom={zoomUrl || undefined} data-zoom-fb={zoomFallback || undefined} onerror={onError} />
{/if}
