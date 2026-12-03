<script>
	/* pastille de rareté (partagée collection/marché/popup — ne JAMAIS modifier sa taille globalement,
	   scoper via le parent, ex. `.cp-right h2 .rarity-dot`) */
	const RAR_COLORS = { mythic: '#B94421', rare: '#CCB473', uncommon: '#CECECE', common: '#2B2728' };

	let { rarity, type_line } = $props();
	const rar = $derived((rarity && String(rarity)) || '');
	const isToken = $derived(rar === 'token' || /token/i.test(type_line || ''));
	const color = $derived(RAR_COLORS[rar] || null);
</script>

{#if isToken}
	<span class="rarity-dot rarity-token" title="Token">T</span>
{:else if color}
	<span class="rarity-dot" style="background:{color};border-color:{color}" title={rar}></span>
{/if}
