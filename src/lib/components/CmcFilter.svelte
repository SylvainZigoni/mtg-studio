<script>
	/* CmcFilter — select du coût de mana converti (CMC 0-6, 7+), partagé collection / browse. */
	let { cmc = '', onChange } = $props();
</script>

<select value={cmc} onchange={(e) => onChange(e.currentTarget.value)} title="Coût converti en mana">
	<option value="">Coût : tous</option>
	{#each [0, 1, 2, 3, 4, 5, 6, '7+'] as v (v)}
		<option value={String(v)}>CMC {v}{v === '7+' ? '+' : ''}</option>
	{/each}
</select>
