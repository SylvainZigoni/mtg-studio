<script>
	/* Vue Decks perso — portage de js/views/mydecks.js, branche 8.
	   Système de dossiers façon Moxfield (colonne de droite « most viewed/liked/recent"
	   volontairement omise) : dossiers pliables avec compteur, création/renommage/
	   suppression de dossier, rangement d'un deck par select « Sans dossier »/dossier.
	   Stockage : clé mtg_deck_folders = [{id, name}] (SYNC_KEYS) + champ folderId sur
	   chaque deck de mtg_decks. Page détail : DeckViewer en page (snippet head avec KPI
	   possédé / cartes manquantes), commentaires et historique en lecture seule.
	   Le builder édition/ajout de cartes reste un MVP post-migration. */
	import { SvelteSet } from 'svelte/reactivity';
	import { myDecks, deckFolders, saveDecks, saveDeckFolders } from '#lib/stores/state.js';
	import { collQtyNames } from '#lib/api/collection.js';
	import { gatherMeta, analyzeLists } from '#lib/model/decks.js';
	import DeckViewer from '#lib/components/DeckViewer.svelte';

	let curId = $state(null); // deck ouvert
	let view = $state(null); // { main, side, a } du deck ouvert
	let loading = $state(false);
	let q = $state(''); // recherche (nom de deck ou de dossier)
	let open = new SvelteSet(); // ids des dossiers dépliés (SvelteSet est déjà réactif)

	const cur = $derived($myDecks.find((d) => d.id === curId) || null);
	const mainCount = $derived(cur ? (cur.list || []).filter((c) => !c.side).reduce((a, c) => a + c.qty, 0) : 0);
	const sideCount = $derived(cur ? (cur.list || []).filter((c) => c.side).reduce((a, c) => a + c.qty, 0) : 0);

	const ql = $derived(q.trim().toLowerCase());
	const mainOf = (d) => (d.list || []).filter((c) => !c.side).reduce((a, c) => a + c.qty, 0);
	const folderOf = (d) => $deckFolders.find((f) => f.id === d.folderId) || null;

	/* dossiers visibles : tri alpha ; avec une recherche, ceux dont le nom matche ou
	   contenant un deck qui matche (et tous les decks sont alors dépliés) */
	const visibleFolders = $derived.by(() => {
		const list = [...$deckFolders].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
		if (!ql) return list;
		return list.filter(
			(f) => f.name.toLowerCase().includes(ql) || $myDecks.some((d) => d.folderId === f.id && d.name.toLowerCase().includes(ql))
		);
	});
	const visibleDecks = $derived(
		ql
			? $myDecks.filter((d) => d.name.toLowerCase().includes(ql) || (folderOf(d)?.name.toLowerCase().includes(ql) ?? false))
			: $myDecks
	);
	/* decks sans dossier visible (jamais rangés, ou dossier masqué par la recherche) */
	const unfiled = $derived(visibleDecks.filter((d) => !folderOf(d) || !visibleFolders.some((f) => f.id === d.folderId)));

	function toggleFolder(id) {
		if (open.has(id)) open.delete(id);
		else open.add(id);
	}

	function newFolder() {
		const name = prompt('Nom du dossier ?');
		if (!name || !name.trim()) return;
		if ($deckFolders.some((f) => f.name.toLowerCase() === name.trim().toLowerCase())) return;
		saveDeckFolders([...$deckFolders, { id: 'f' + Math.random().toString(36).slice(2, 10), name: name.trim() }]);
	}

	function renameFolder(f) {
		const name = prompt('Renommer le dossier ?', f.name);
		if (!name || !name.trim() || name.trim() === f.name) return;
		if ($deckFolders.some((x) => x.id !== f.id && x.name.toLowerCase() === name.trim().toLowerCase())) return;
		saveDeckFolders($deckFolders.map((x) => (x.id === f.id ? { ...x, name: name.trim() } : x)));
	}

	function delFolder(f) {
		if (!confirm(`Supprimer le dossier « ${f.name} » ? Les decks restent, sans dossier.`)) return;
		saveDeckFolders($deckFolders.filter((x) => x.id !== f.id));
		saveDecks(
			$myDecks.map((d) => {
				if (d.folderId !== f.id) return d;
				const c = { ...d };
				delete c.folderId;
				return c;
			})
		);
	}

	function setFolder(d, folderId) {
		saveDecks(
			$myDecks.map((x) => {
				if (x.id !== d.id) return x;
				const c = { ...x };
				if (folderId) c.folderId = folderId;
				else delete c.folderId;
				return c;
			})
		);
	}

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

{#snippet deckRow(d, indented)}
	<div class="row md-deck{indented ? ' indented' : ''}">
		<span
			class="link md-name"
			role="button"
			tabindex="0"
			title="Ouvrir le deck"
			onclick={() => openDeck(d.id)}
			onkeydown={(e) => { if (e.key === 'Enter') openDeck(d.id); }}>{d.name}</span>
		<span class="hint">{d.format || '—'}</span>
		<span class="hint">{(d.createdAt || '').slice(0, 10)}</span>
		<span class="hint">{mainOf(d)} main</span>
		<select class="md-fsel" title="Dossier" value={d.folderId || ''} onchange={(e) => setFolder(d, e.currentTarget.value)}>
			<option value="">Sans dossier</option>
			{#each $deckFolders as f (f.id)}
				<option value={f.id}>{f.name}</option>
			{/each}
		</select>
	</div>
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
		<div class="row md-toolbar">
			<h3>Mes decks</h3>
			<input type="text" placeholder="Rechercher un deck ou un dossier…" autocomplete="off" bind:value={q} />
			<button type="button" class="btn" onclick={newFolder}>+ Nouveau dossier</button>
		</div>
		{#if $myDecks.length || $deckFolders.length}
			<div class="md-list">
				{#each visibleFolders as f (f.id)}
					{@const n = $myDecks.filter((d) => d.folderId === f.id).length}
					{@const isOpen = ql ? true : open.has(f.id)}
					<div class="md-folder">
						<div class="row md-fhead">
							<button type="button" class="md-ftoggle" title="Plier/déplier ce dossier" onclick={() => toggleFolder(f.id)}>
								<span class="chev">{isOpen ? '▾' : '▸'}</span> 📁 {f.name} <span class="cnt">({n})</span>
							</button>
							<span class="row md-factions">
								<button type="button" class="md-icon" title="Renommer le dossier" onclick={() => renameFolder(f)}>✏️</button>
								<button type="button" class="md-icon trash" title="Supprimer le dossier (les decks restent, sans dossier)" onclick={() => delFolder(f)}>🗑</button>
							</span>
						</div>
						{#if isOpen}
							{#each visibleDecks.filter((d) => d.folderId === f.id) as d (d.id)}
								{@render deckRow(d, true)}
							{/each}
						{/if}
					</div>
				{/each}
				{#each unfiled as d (d.id)}
					{@render deckRow(d, false)}
				{/each}
				{#if !visibleFolders.length && !unfiled.length}
					<p class="hint">Aucun résultat pour « {q} ».</p>
				{/if}
			</div>
		{:else}
			<p class="hint">Aucun deck perso. Créez-en un pour suivre vos listes, commentaires et modifications.</p>
		{/if}
	</div>
{/if}

<style>
	.md-toolbar {
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}
	.md-toolbar input[type='text'] {
		width: 280px;
		max-width: 100%;
	}
	.md-list {
		margin-top: 10px;
		display: flex;
		flex-direction: column;
	}
	.md-fhead {
		justify-content: space-between;
		gap: 8px;
	}
	.md-ftoggle {
		all: unset;
		cursor: pointer;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 4px 0;
	}
	.md-ftoggle:hover {
		color: var(--accent);
	}
	.md-factions {
		gap: 4px;
	}
	.md-icon {
		all: unset;
		cursor: pointer;
		padding: 2px 6px;
		border-radius: 6px;
		opacity: 0.75;
	}
	.md-icon:hover {
		opacity: 1;
		background: var(--panel2);
	}
	.md-deck {
		gap: 12px;
		padding: 4px 0;
		align-items: center;
	}
	.md-deck.indented {
		padding-left: 26px;
	}
	.md-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.md-fsel {
		max-width: 160px;
	}
</style>
