<script>
	/* GlobalSearch — champ de recherche en haut du menu burger (sidebar).
	   Autocomplétion mixte : noms de cartes (Scryfall /cards/autocomplete, toutes langues
	   via le repli de sfAutocomplete) + artistes (catalogue Scryfall sfArtists, en cache).
	   Choix d'une suggestion -> navigation vers la recherche avancée :
	   - carte   -> /browse?mode=search&card=<nom>   (nom exact : toutes les impressions)
	   - artiste -> /browse?mode=search&artist=<nom>
	   Entrée sans suggestion -> /browse?mode=search&q=<texte libre>.
	   Scryfall = métadonnées uniquement (game:paper), jamais de prix. */
	import { goto } from '$app/navigation';
	import { sfAutocomplete, sfArtists } from '#lib/scryfall/index.js';

	let { onnavigate = null } = $props();

	let value = $state('');
	let cards = $state([]); // suggestions de noms de cartes
	let artists = $state([]); // suggestions d'artistes
	let open = $state(false);
	let hl = $state(-1); // index dans la liste plate des suggestions
	let timer = null;

	/* liste plate des suggestions (cartes d'abord, puis artistes) pour la navigation clavier */
	const items = $derived([
		...cards.map((name) => ({ kind: 'card', name })),
		...artists.map((name) => ({ kind: 'artist', name }))
	]);

	async function onInput() {
		clearTimeout(timer);
		const q = value.trim();
		if (q.length < 2) {
			cards = [];
			artists = [];
			open = false;
			return;
		}
		timer = setTimeout(async () => {
			const [c, a] = await Promise.allSettled([sfAutocomplete(q), sfArtists()]);
			cards = c.status === 'fulfilled' ? c.value.slice(0, 6) : [];
			const list = a.status === 'fulfilled' ? a.value : [];
			const ql = q.toLowerCase();
			artists = list.filter((x) => x.toLowerCase().includes(ql)).slice(0, 6);
			hl = -1;
			open = cards.length + artists.length > 0;
		}, 250);
	}

	function go(url) {
		open = false;
		value = '';
		cards = [];
		artists = [];
		goto(url);
		onnavigate?.(); // fermer le tiroir mobile
	}

	function pick(it) {
		if (it.kind === 'card') go(`/browse?mode=search&card=${encodeURIComponent(it.name)}`);
		else go(`/browse?mode=search&artist=${encodeURIComponent(it.name)}`);
	}

	function submit() {
		const q = value.trim();
		if (q.length >= 2) go(`/browse?mode=search&q=${encodeURIComponent(q)}`);
	}

	function onKey(e) {
		if (e.key === 'ArrowDown' && open) {
			e.preventDefault();
			hl = items.length ? (hl + 1) % items.length : -1;
		} else if (e.key === 'ArrowUp' && open) {
			e.preventDefault();
			hl = items.length ? (hl - 1 + items.length) % items.length : -1;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (open && hl >= 0 && items[hl]) pick(items[hl]);
			else submit();
		} else if (e.key === 'Escape') {
			open = false;
		}
	}
</script>

<div class="side-search">
	<i class="ic ic-search side-search-ic" aria-hidden="true"></i>
	<input
		type="text"
		placeholder="Carte ou artiste…"
		autocomplete="off"
		bind:value
		oninput={onInput}
		onkeydown={onKey}
		onblur={() => setTimeout(() => (open = false), 150)}
	/>
	{#if open && items.length}
		<div class="suggestions">
			{#if cards.length}
				<div class="sughead">Cartes</div>
			{/if}
			{#each cards as n, i (n)}
				<div
					role="option"
					tabindex="-1"
					aria-selected={hl === i}
					class:hl={hl === i}
					onmousedown={(e) => {
						e.preventDefault();
						pick({ kind: 'card', name: n });
					}}
					onmousemove={() => (hl = i)}
				>
					<i class="ic ic-card" aria-hidden="true"></i> {n}<span class="sugkind">Carte</span>
				</div>
			{/each}
			{#if artists.length}
				<div class="sughead">Artistes</div>
			{/if}
			{#each artists as a, i (a)}
				{@const idx = cards.length + i}
				<div
					role="option"
					tabindex="-1"
					aria-selected={hl === idx}
					class:hl={hl === idx}
					onmousedown={(e) => {
						e.preventDefault();
						pick({ kind: 'artist', name: a });
					}}
					onmousemove={() => (hl = idx)}
				>
					<i class="ic ic-painter" aria-hidden="true"></i> {a}<span class="sugkind">Artiste</span>
				</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.side-search {
		position: relative;
		margin-bottom: 8px;
	}
	.side-search input {
		width: 100%;
		min-width: 0;
		box-sizing: border-box;
		font-size: 13px;
		padding: 8px 10px 8px 30px;
	}
	.side-search-ic {
		position: absolute;
		left: 10px;
		top: 9px;
		width: 14px;
		height: 14px;
		color: var(--muted);
		pointer-events: none;
	}
	.side-search .suggestions {
		z-index: 96; /* au-dessus du contenu de la sidebar */
	}
	.side-search .suggestions .ic {
		margin-right: 6px;
		vertical-align: -1px;
	}
	.side-search .sugkind {
		margin-left: auto;
		font-size: 11px;
		color: var(--muted);
	}
	.side-search .suggestions div.hl {
		background: var(--accent);
		color: var(--on-accent);
	}
	.side-search .suggestions div.hl .sugkind {
		color: var(--on-accent);
	}
</style>
