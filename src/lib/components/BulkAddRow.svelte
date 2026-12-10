<script>
	/* BulkAddRow — une ligne du mode « Ajout en masse » (browse) : visuel, boule de rareté,
	   nom (anglais), édition + n°, puis langue (dropdown à drapeaux, langues de l'édition),
	   état, foil, signée, quantité +/- et bouton copier.
	   `row` est l'objet $state du parent : les mutations (row.lang, row.qty…) sont réactives. */
	import CardThumb from '#lib/components/CardThumb.svelte';
	import RarityDot from '#lib/components/RarityDot.svelte';
	import LangFlag from '#lib/components/LangFlag.svelte';
	import { showCardInfo } from '#lib/stores/cardinfo.js';
	import { CONDS, COND_LABEL, LANGS } from '#lib/model/util.js';

	let { row, langs, onDelta, onCopy, onFields } = $props();

	let langOpen = $state(false);
	let condOpen = $state(false);
	const c = $derived(row.c);
	const openCard = () => showCardInfo(c.name, { set: c.set, cn: c.collector_number || '', sfid: c.id });
</script>

<div class="bulkrow">
	<button type="button" class="bulkthumb" title="Ouvrir la fiche carte" onclick={openCard}>
		<CardThumb sfid={c.id} size="small" alt={c.name} loading="lazy" zoom />
	</button>
	<RarityDot rarity={c.rarity} type_line={c.type_line} />
	<div class="bulkinfo">
		<button type="button" class="bulkname" title="Ouvrir la fiche carte" onclick={openCard}>{c.name}</button>
		<span class="pill">{(c.set || '').toUpperCase()} · n° {c.collector_number}</span>
	</div>
	<div class="bulkctrl">
		<div class="langdd">
			<button
				type="button"
				class="btn ghost langdd-btn"
				title="Langue de l'exemplaire"
				onclick={() => (langOpen = !langOpen)}
				onblur={() => setTimeout(() => (langOpen = false), 150)}
			>
				<span>{LANGS[row.lang] || row.lang}</span><LangFlag code={row.lang} />
			</button>
			{#if langOpen}
				<div class="langdd-list">
					{#each langs as lg (lg)}
						<button
							type="button"
							class="langdd-item"
							onmousedown={(e) => {
								e.preventDefault();
								row.lang = lg;
								langOpen = false;
								onFields?.(row);
							}}
						>
							<span>{LANGS[lg] || lg}</span><LangFlag code={lg} />
						</button>
					{/each}
				</div>
			{/if}
		</div>
		<div class="langdd condd">
			<button
				type="button"
				class="btn ghost langdd-btn"
				title="État : {row.cond} — {COND_LABEL[row.cond] || ''}"
				onclick={() => (condOpen = !condOpen)}
				onblur={() => setTimeout(() => (condOpen = false), 150)}
			>
				<span class="pill infopill cond-{row.cond}">{row.cond}</span>
			</button>
			{#if condOpen}
				<div class="langdd-list">
					{#each CONDS as [v, l] (v)}
						<button
							type="button"
							class="langdd-item condpick"
							title="{v} — {l}"
							onmousedown={(e) => {
								e.preventDefault();
								row.cond = v;
								condOpen = false;
								onFields?.(row);
							}}
						>
							<span class="pill infopill cond-{v}">{v}</span>
						</button>
					{/each}
				</div>
			{/if}
		</div>
		<button
			type="button"
			class="pill infopill pillbtn bulkic"
			class:on={row.foil}
			title="Foil (cliquer pour activer/désactiver)"
			onclick={() => {
				row.foil = !row.foil;
				onFields?.(row);
			}}><i class="ic ic-foil"></i></button
		>
		<button
			type="button"
			class="pill infopill pillbtn bulkic"
			class:on={row.signed}
			title="Signée (cliquer pour activer/désactiver)"
			onclick={() => {
				row.signed = !row.signed;
				onFields?.(row);
			}}><i class="ic ic-signed"></i></button
		>
		<div class="row" style="gap:4px" title="Quantité de cette itération (+/− ajoutent/retirent 1 exemplaire immédiatement)">
			<button type="button" class="btn ghost bulkqty" title="Retirer 1 exemplaire" onclick={() => onDelta(row, -1)}>−</button>
			<span class="bulkq">{row.qty}</span>
			<button type="button" class="btn ghost bulkqty" title="Ajouter 1 exemplaire" onclick={() => onDelta(row, 1)}>+</button>
		</div>
		<button type="button" class="btn ghost" title="Copier cette ligne juste en dessous (ex. même carte en une autre langue)" onclick={() => onCopy(row)}>Copier</button>
	</div>
</div>

<style>
	.bulkrow {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		padding: 6px 8px;
		border-bottom: 1px solid var(--border);
	}
	.bulkthumb {
		padding: 0;
		border: none;
		background: none;
		cursor: pointer;
		line-height: 0;
	}
	.bulkthumb :global(img) {
		width: 42px;
		height: auto;
		border-radius: 4px;
		display: block;
	}
	.bulkinfo {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		min-width: 200px;
		flex: 1;
	}
	.bulkname {
		padding: 0;
		border: none;
		background: none;
		color: var(--text);
		font-weight: 600;
		cursor: pointer;
		text-align: left;
	}
	.bulkname:hover {
		color: var(--accent);
	}
	.bulkctrl {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.bulkqty {
		min-width: 30px;
		padding: 4px 8px;
	}
	.bulkq {
		min-width: 22px;
		text-align: center;
		font-weight: 700;
	}
	.bulkic {
		margin-left: 0;
		height: 26px;
	}
	.bulkic.on {
		background: var(--accent); /* pill pleine quand sélectionnée */
		border-color: var(--accent);
		color: var(--on-accent); /* l'icône .ic est en currentColor via masque */
	}
	.condpick {
		justify-content: center; /* que la pill dans le dropdown d'état */
	}
	/* pill d'état à la même taille que dans la collection (hauteur 20px, pas étirée par le flex de .langdd-item) */
	.condpick :global(.pill) {
		flex: none;
		height: 20px;
		font-size: 12px;
	}
	/* boutons des dropdowns langue/état de la ligne : sans bordure (comme des pills) */
	.bulkctrl :global(.langdd-btn) {
		border: none;
	}
	/* dropdown d'état : largeur fixe compacte (juste la pill), pas le min-width 190px du dropdown de langue */
	.condd :global(.langdd-list) {
		min-width: 0;
		width: 56px;
		padding: 4px 0;
	}
	.condd :global(.langdd-item) {
		width: 100%;
		padding: 4px 0;
		display: flex;
		justify-content: center;
		align-items: center;
	}
</style>
