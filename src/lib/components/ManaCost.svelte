<script>
	/* ManaCost — coût en vrais symboles de mana (SVG locaux /assets/icons/mana/<CODE>.svg ;
	   si le code manque, téléchargement à la volée depuis svgs.scryfall.io + persistance,
	   repli texte {CODE} hors-ligne). Portage de manaSymHTML (js/core/mana.js). */
	import { MANA_FILES, CODE_RE, manaTokens, fetchManaSym, extraMap } from '#lib/model/mana.js';

	let { cost } = $props();

	const toks = $derived(manaTokens(cost));
	// code -> src effectivement affiché (local, data URL, ou null = repli texte)
	let resolved = $state({});

	$effect(() => {
		const out = {};
		for (const tok of toks) {
			const code = String(tok).replace('/', '').toUpperCase();
			if (!CODE_RE.test(code)) continue;
			if (MANA_FILES.has(code)) out[tok] = `/assets/icons/mana/${code}.svg`;
			else out[tok] = extraMap()[code] || null;
		}
		resolved = out;
	});

	async function onSymError(tok) {
		const code = String(tok).replace('/', '').toUpperCase();
		const url = await fetchManaSym(code);
		if (url) resolved = { ...resolved, [tok]: url };
		else resolved = { ...resolved, [tok]: 'text' };
	}
</script>

{#if toks.length}
	{#each toks as tok, i (i)}
		{@const code = String(tok).replace('/', '').toUpperCase()}
		{#if !CODE_RE.test(code) || resolved[tok] === 'text'}
			<span class="msymt" title={'{' + tok + '}'}>{'{' + tok + '}'}</span>
		{:else if resolved[tok]}
			<img class="msym" src={resolved[tok]} alt={'{' + tok + '}'} title={'{' + tok + '}'} />
		{:else}
			<img class="msym" src="/assets/icons/mana/{code}.svg" alt={'{' + tok + '}'} title={'{' + tok + '}'} onerror={() => onSymError(tok)} />
		{/if}
	{/each}
{/if}
<!-- rien affiché si pas de coût (terrains, etc.) -->
