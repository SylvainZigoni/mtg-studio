<script>
	/* ArtistInput — champ artiste avec autocomplétion (catalogue Scryfall sfArtists, mis en cache).
	   Partagé collection / browse. autotrigger=true (défaut) : oncommit est appelé 400 ms après
	   la dernière saisie (comportement de l'onglet collection) ; autotrigger=false : oncommit
	   seulement sur Entrée ou au choix d'une suggestion (recherche avancée : bouton Rechercher). */
	import { sfArtists } from '#lib/scryfall/index.js';

	let { value = $bindable(''), oncommit, autotrigger = true } = $props();

	let items = $state([]);
	let open = $state(false);
	let suggT = null;
	let commitT = null;

	function onInput() {
		clearTimeout(suggT);
		clearTimeout(commitT);
		const v = value.trim().toLowerCase();
		if (v.length >= 2) {
			suggT = setTimeout(async () => {
				try {
					const list = await sfArtists();
					items = list.filter((a) => a.toLowerCase().includes(v)).slice(0, 10);
				} catch {
					items = [];
				}
				open = items.length > 0;
			}, 250);
		} else open = false;
		if (autotrigger) commitT = setTimeout(() => oncommit?.(), 400);
	}

	function pick(i) {
		value = items[i];
		open = false;
		oncommit?.();
	}
</script>

<div class="suggbox" style="min-width:170px">
	<i class="ic ic-painter artist-ic" aria-hidden="true"></i>
	<input
		type="text"
		placeholder="Artiste, ex: Rebecca Guay"
		autocomplete="off"
		style="width:100%"
		bind:value
		oninput={onInput}
		onkeydown={(e) => e.key === 'Enter' && oncommit?.()}
		onblur={() => setTimeout(() => (open = false), 150)}
	/>
	{#if open}
		<div class="suggestions">
			{#each items as a, i (a)}
				<div
					role="option"
					aria-selected="false"
					tabindex="-1"
					onmousedown={(e) => {
						e.preventDefault();
						pick(i);
					}}
					onkeydown={(e) => e.key === 'Enter' && pick(i)}><i class="ic ic-painter" aria-hidden="true"></i> {a}</div
				>
			{/each}
		</div>
	{/if}
</div>

<style>
	/* icône painter à l'intérieur du champ artiste (.suggbox est déjà position:relative) */
	.artist-ic {
		position: absolute;
		left: 9px;
		top: 8px;
		width: 13px;
		height: 13px;
		color: var(--muted);
		pointer-events: none;
	}
	.suggbox input {
		padding-left: 28px;
	}
	.suggestions .ic {
		margin-right: 6px;
		vertical-align: -1px;
	}
</style>
