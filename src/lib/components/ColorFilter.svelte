<script>
	/* ColorFilter — filtre couleur W U B R G + C (incolore) en vrais symboles de mana
	   (SVG locaux /assets/icons/mana/<CODE>.svg). */
	let { colors = [], onToggle } = $props();

	const ALL = ['W', 'U', 'B', 'R', 'G', 'C'];
	const LABELS = { W: 'Blanc {W}', U: 'Bleu {U}', B: 'Noir {B}', R: 'Rouge {R}', G: 'Vert {G}', C: 'Incolore {C}' };
</script>

<span class="colorpick">
	{#each ALL as c (c)}
		<button type="button" class={colors.includes(c) ? 'on' : ''} title={LABELS[c]} aria-label={LABELS[c]} onclick={() => onToggle(c)}>
			<img class="msym" src="/assets/icons/mana/{c}.svg" alt={'{' + c + '}'} />
		</button>
	{/each}
</span>
