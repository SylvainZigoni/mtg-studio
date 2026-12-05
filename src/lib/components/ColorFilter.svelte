<script>
	/* ColorFilter — filtre couleur W U B R G + C (incolore) en vrais symboles de mana
	   (SVG locaux /assets/icons/mana/<CODE>.svg). Règle d'exclusivité de C : sélectionner C
	   n'envoie que C ; sélectionner une couleur retire C. Partagé collection / browse. */
	let { colors = [], onChange } = $props();

	const ALL = ['W', 'U', 'B', 'R', 'G', 'C'];
	const LABELS = { W: 'Blanc {W}', U: 'Bleu {U}', B: 'Noir {B}', R: 'Rouge {R}', G: 'Vert {G}', C: 'Incolore {C}' };

	function toggle(c) {
		if (c === 'C') onChange(colors.includes('C') ? [] : ['C']);
		else onChange(colors.includes(c) ? colors.filter((x) => x !== c) : [...colors.filter((x) => x !== 'C'), c]);
	}
</script>

<span class="colorpick">
	{#each ALL as c (c)}
		<button type="button" class={colors.includes(c) ? 'on' : ''} title={LABELS[c]} aria-label={LABELS[c]} onclick={() => toggle(c)}>
			<img class="msym" src="/assets/icons/mana/{c}.svg" alt={'{' + c + '}'} />
		</button>
	{/each}
</span>
