<script>
	/* Vue Decks perso — portage de js/views/mydecks.js, branche 8 : AFFICHAGE UNIQUEMENT
	   (le builder édition/ajout de cartes est un MVP post-migration). Liste des decks
	   (store myDecks, clé mtg_decks via /api/state) puis page détail : DeckViewer en page
	   (snippet head avec KPI possédé / cartes manquantes), commentaires et historique
	   en lecture seule. */
	import { myDecks } from '#lib/stores/state.js';
	import { collQtyNames } from '#lib/api/collection.js';
	import { gatherMeta, analyzeLists } from '#lib/model/decks.js';
	import DeckViewer from '#lib/components/DeckViewer.svelte';

	let curId = $state(null); // deck ouvert
	let view = $state(null); // { main, side, a } du deck ouvert
	let loading = $state(false);

	const cur = $derived($myDecks.find((d) => d.id === curId) || null);
	const mainCount = $derived(cur ? (cur.list || []).filter((c) => !c.side).reduce((a, c) => a + c.qty, 0) : 0);
	const sideCount = $derived(cur ? (cur.list || []).filter((c) => c.side).reduce((a, c) => a + c.qty, 0) : 0);

	/* ouverture d'un deck : métadonnées des noms (local puis Scryfall batch) puis
	   quantités collection (pastilles possédé/manquant du visualiseur) */
	async function openDeck(id) {
		curId = id;
		view = null;
		loading = true;
		const d = $myDecks.find((x) => x.id === id);
		if (!d) {
			loading = false;
			return;
		}
		const main = (d.list || []).filter((c) => !c.side).map((c) => [c.name, c.qty]);
		const side = (d.list || []).filter((c) => c.side).map((c) => [c.name, c.qty]);
		const names = [...new Set([...main, ...side].map(([n]) => n))];
		await gatherMeta(names);
		const qtyMap = await collQtyNames(names);
		view = { main, side, a: analyzeLists(main, side, false, qtyMap) };
		loading = false;
	}

	function back() {
		curId = null;
		view = null;
	}
</script>

{#snippet deckHead()}
	<div class="col">
		<h2 class="dv-h2">{cur?.name || ''} <span class="fmt">{cur?.format || ''}</span></h2>
		<p class="hint" style="margin:4px 0 0">
			Créé le {(cur?.createdAt || '').slice(0, 10)} · {mainCount} main + {sideCount} side
		</p>
	</div>
	{#if view}
		<div class="dv-kpi">
			<div class="box"><div class="v{view.a.pct >= 1 ? ' ok' : ''}">{Math.round(view.a.pct * 100)}%</div><div class="l">possédé</div></div>
			<div class="box"><div class="v" style="color:{view.a.missingQty ? 'var(--bad)' : 'var(--ok)'}">{view.a.missingQty || 0}</div><div class="l">cartes manquantes</div></div>
		</div>
	{/if}
{/snippet}

{#if cur}
	<button type="button" class="btn ghost" onclick={back}>← Mes decks</button>
	<div class="panel" style="margin-top:12px">
		{#if loading || !view}
			<p class="hint">Chargement…</p>
		{:else}
			<DeckViewer d={null} main={view.main} side={view.side} a={view.a} head={deckHead} />
		{/if}
	</div>
	<div class="panel" style="margin-top:12px">
		<h4 class="sub">Commentaires sur le deck</h4>
		<textarea rows="4" readonly style="width:100%;background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:8px">{cur.comments || ''}</textarea>
	</div>
	<div class="panel" style="margin-top:12px">
		<h4 class="sub">Historique des modifications</h4>
		{#each cur.changelog || [] as c, i (i)}
			<div class="row" style="gap:10px"><span class="hint" style="min-width:150px">{(c.date || '').slice(0, 10)}</span><span>{c.text}</span></div>
		{:else}
			<p class="hint">Aucune modification enregistrée.</p>
		{/each}
	</div>
{:else}
	<div class="panel">
		<div class="row" style="justify-content:space-between">
			<h3>Mes decks</h3>
		</div>
		{#if $myDecks.length}
			<table>
				<thead><tr><th>Nom</th><th>Format</th><th>Créé le</th><th>Cartes</th></tr></thead>
				<tbody>
					{#each $myDecks as d (d.id)}
						<tr>
							<td><span class="link" role="button" tabindex="0" onkeydown={(e) => { if (e.key === 'Enter') openDeck(d.id); }} onclick={() => openDeck(d.id)}>{d.name}</span></td>
							<td class="hint">{d.format || '—'}</td>
							<td class="hint">{(d.createdAt || '').slice(0, 10)}</td>
							<td>{(d.list || []).filter((c) => !c.side).reduce((a, c) => a + c.qty, 0)} main</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{:else}
			<p class="hint">Aucun deck perso. Créez-en un pour suivre vos listes, commentaires et modifications.</p>
		{/if}
	</div>
{/if}
