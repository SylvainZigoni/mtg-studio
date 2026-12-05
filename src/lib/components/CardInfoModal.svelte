<script>
	/* CardInfoModal — chrome de la modale qui héberge la popup fiche carte.
	   S'ouvre quand le store #lib/stores/cardinfo.js est renseigné (showCardInfo). */
	import { cardInfo, closeCardInfo } from '#lib/stores/cardinfo.js';
	import CardInfo from './CardInfo.svelte';

	function onBgClick(e) {
		if (e.target.classList.contains('modal-bg')) closeCardInfo();
	}
	function onKey(e) {
		if (e.key === 'Escape') closeCardInfo();
	}
</script>

{#if $cardInfo}
	<div class="modal-bg open above" role="presentation" onclick={onBgClick} onkeydown={onKey}>
		<div class="modal wide" role="dialog" aria-label="Fiche carte {$cardInfo.name}">
			<button class="close" type="button" onclick={closeCardInfo} aria-label="Fermer">✕</button>
			<CardInfo name={$cardInfo.name} ctx={$cardInfo.ctx} />
		</div>
	</div>
{/if}
