<script>
	import { LANGS } from '#lib/model/util.js';

	/** petit drapeau d'une langue (SVG /assets/icons/flags/<code>.svg) */
	let { code } = $props();
	const c = $derived(String(code || 'en').toLowerCase());
</script>

<img class="langflag" src="/assets/icons/flags/{c}.svg" alt={c.toUpperCase()} title={LANGS[c] || c} />
