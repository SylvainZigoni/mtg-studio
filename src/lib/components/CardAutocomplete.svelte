<script>
	/* CardAutocomplete — champ texte avec suggestions de noms de cartes (autocomplétion
	   Scryfall, métadonnées uniquement, comme la recherche avancée de la vue Browse).
	   bind:value = nom retenu. */
	import { sfAutocomplete } from '#lib/scryfall/index.js';

	let { value = $bindable(''), placeholder = '', onPick = null } = $props();

	let sugg = $state([]);
	let timer = null;

	async function onInput() {
		clearTimeout(timer);
		const q = value.trim();
		if (q.length < 2) {
			sugg = [];
			return;
		}
		timer = setTimeout(async () => {
			try {
				sugg = (await sfAutocomplete(q)).slice(0, 8);
			} catch {
				sugg = [];
			}
		}, 250);
	}

	function pick(n) {
		value = n;
		sugg = [];
		onPick?.(n);
	}
</script>

<div class="ac-wrap">
	<i class="ic ic-card in-ic" aria-hidden="true"></i>
	<input type="text" bind:value={value} oninput={onInput} {placeholder} autocomplete="off" />
	{#if sugg.length}
		<div class="ac-list">
			{#each sugg as s (s)}
				<button type="button" class="ac-item" onclick={() => pick(s)}>{s}</button>
			{/each}
		</div>
	{/if}
</div>

<style>
	.ac-wrap {
		position: relative;
	}
	.ac-wrap input {
		padding-left: calc(9px + var(--ic-in) + 6px);
	}
	.ac-list {
		position: absolute;
		z-index: 5;
		top: 100%;
		left: 0;
		right: 0;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 8px;
		max-height: 220px;
		overflow-y: auto;
	}
	.ac-item {
		display: block;
		width: 100%;
		text-align: left;
		padding: 6px 10px;
		background: none;
		border: none;
		color: var(--text);
		cursor: pointer;
	}
	.ac-item:hover {
		background: var(--panel2);
	}
</style>
