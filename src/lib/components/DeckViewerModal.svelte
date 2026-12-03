<script>
	/* DeckViewerModal — modale xl hébergeant le visualiseur de deck MTGTop8
	   (store #lib/stores/deckviewer.js, ouvert via showDeckByDid/showDeckData). */
	import { deckViewer, closeDeckViewer } from '#lib/stores/deckviewer.js';
	import { gatherMeta } from '#lib/model/decks.js';
	import DeckViewer from './DeckViewer.svelte';

	let ready = $state(false);

	$effect(() => {
		const dv = $deckViewer;
		if (!dv) {
			ready = false;
			return;
		}
		ready = false;
		gatherMeta([...new Set([...dv.main, ...dv.side].map(([n]) => n))]).finally(() => {
			if ($deckViewer === dv) ready = true; // le deck n'a pas changé entre-temps
		});
	});

	function onBgClick(e) {
		if (e.target.classList.contains('modal-bg')) closeDeckViewer();
	}
</script>

{#if $deckViewer}
	<div class="modal-bg open" role="presentation" onclick={onBgClick}>
		<div class="modal xl" role="dialog" aria-label="Visualiseur de deck">
			<button class="close" type="button" onclick={closeDeckViewer} aria-label="Fermer">✕</button>
			{#if ready}
				<DeckViewer d={$deckViewer.d} main={$deckViewer.main} side={$deckViewer.side} a={$deckViewer.a} isModal={true} />
			{:else}
				<div class="dv-head"></div>
				<p class="hint" style="margin-top:14px">Chargement des cartes…</p>
			{/if}
		</div>
	</div>
{/if}
