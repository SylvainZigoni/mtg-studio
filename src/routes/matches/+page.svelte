<script>
	/* Vue Matchs (saisie) — portage de js/views/matches.js, branche 9.1 dev-svelte-matches.
	   Données : clé SYNC_KEYS mtg_matches (store #lib/stores/state.js, push BDD debounced).
	   Le brouillon du formulaire vit dans des runes $state : aucun re-rendu ne perd les
	   champs (plus besoin du syncMatchDraft du vanilla). mtg_last_fmt reste en localStorage. */
	import { matches, myDecks, saveMatches, getLocal, setLocal } from '#lib/stores/state.js';
	import { FMT_NAMES, fmtName, frDate } from '#lib/model/util.js';

	function defaultDraft() {
		return {
			date: new Date().toISOString().slice(0, 10),
			type: 'amical',
			format: getLocal('mtg_last_fmt', null) || Object.keys(FMT_NAMES)[0] || '',
			toss: '1',
			myDeck: '',
			myArch: '',
			oppName: '',
			oppArch: ''
		};
	}

	let draft = $state(defaultDraft());
	let mullRows = $state([{ won: false, mull: 0 }, { won: false, mull: 0 }]);
	let editingId = $state(null); // id du match en cours de modification (null = nouveau)

	/* suggestions d'autocomplétion : decks perso + historique des matchs */
	const deckOpts = $derived(
		[...new Set([...$myDecks.map((x) => x.name), ...$matches.map((m) => m.myDeck)].filter(Boolean))].sort()
	);
	const archOpts = $derived([...new Set($matches.flatMap((m) => [m.myArch, m.oppArch]).filter(Boolean))].sort());
	const oppOpts = $derived([...new Set($matches.map((m) => m.oppName).filter(Boolean))].sort());
	const oppDkOpts = $derived([...new Set($matches.map((m) => m.oppArch).filter(Boolean))].sort());
	const hist = $derived([...$matches].reverse());

	function addGame() {
		mullRows.push({ won: false, mull: 0 });
	}
	function removeGame(i) {
		mullRows.splice(i, 1);
	}
	function resetForm() {
		draft = defaultDraft();
		mullRows = [{ won: false, mull: 0 }, { won: false, mull: 0 }];
		editingId = null;
	}

	function editMatch(m) {
		editingId = m.id;
		draft = {
			date: m.date || '',
			type: m.type || 'amical',
			format: m.format || '',
			toss: String(m.toss ?? 1),
			myDeck: m.myDeck || '',
			myArch: m.myArch || '',
			oppName: m.oppName || '',
			oppArch: m.oppArch || ''
		};
		const gs = m.games && m.games.length ? m.games : (m.mull || []).map((x) => ({ won: false, mull: x }));
		mullRows = gs.map((g) => ({ won: !!g.won, mull: +g.mull || 0 }));
		if (!mullRows.length) mullRows = [{ won: false, mull: 0 }, { won: false, mull: 0 }];
		window.scrollTo({ top: 0, behavior: 'smooth' });
	}

	function delMatch(id) {
		saveMatches($matches.filter((m) => m.id !== id));
	}

	function save() {
		const games = mullRows.map((g) => ({ won: !!g.won, mull: +g.mull || 0 }));
		if (!games.length) {
			alert('Ajoutez au moins une manche.');
			return;
		}
		const won = games.filter((g) => g.won).length;
		const lost = games.length - won;
		const rec = {
			id: editingId || Date.now(),
			date: draft.date,
			type: draft.type,
			format: draft.format,
			myDeck: draft.myDeck.trim(),
			myArch: draft.myArch.trim(),
			oppName: draft.oppName.trim(),
			oppArch: draft.oppArch.trim(),
			toss: +draft.toss,
			result: won > lost ? 'V' : won < lost ? 'D' : 'N',
			score: `${won}-${lost}`,
			mull: games.map((g) => g.mull),
			games
		};
		if (editingId) {
			const i = $matches.findIndex((m) => m.id === editingId);
			if (i >= 0) saveMatches($matches.map((m) => (m.id === editingId ? rec : m)));
			else saveMatches([...$matches, rec]);
		} else {
			saveMatches([...$matches, rec]);
		}
		setLocal('mtg_last_fmt', draft.format); // le prochain match reprend ce format
		resetForm();
	}

	const badgeCls = (r) => (r === 'V' ? 'b-ok' : r === 'N' ? 'b-null' : 'b-warn');
	const resultLabel = (r) => (r === 'V' ? 'VICTOIRE' : r === 'N' ? 'MATCH NUL' : 'DÉFAITE');
</script>

<div class="panel">
	<h3 style="margin-bottom:12px">{editingId ? 'Modifier le match' : 'Nouveau match'}</h3>
	<div class="row">
		<input type="date" bind:value={draft.date} />
		<span class="selwrap"><i class="ic sel-ic {draft.type === 'amical' ? 'ic-amical' : 'ic-trophy'}" aria-hidden="true"></i><select bind:value={draft.type}>
			<option value="amical">Match amical</option>
			<option value="tournoi">Tournoi</option>
		</select></span>
		<select bind:value={draft.format}>
			{#each Object.entries(FMT_NAMES) as [k, v] (k)}
				<option value={k}>{v}</option>
			{/each}
		</select>
		<span class="hint">Toss gagné :</span>
		<span class="selwrap"><i class="ic ic-coinflip sel-ic" aria-hidden="true"></i><select bind:value={draft.toss}>
			<option value="1">Oui</option>
			<option value="0">Non</option>
		</select></span>
	</div>
	<div class="row" style="margin-top:10px">
		<span class="inwrap"><i class="ic ic-deck in-ic" aria-hidden="true"></i><input type="text" list="decklist" bind:value={draft.myDeck} placeholder="Mon deck (nom libre)" style="min-width:220px" /></span>
		<span class="inwrap"><i class="ic ic-top8 in-ic" aria-hidden="true"></i><input type="text" list="archlist" bind:value={draft.myArch} placeholder="Mon archétype" style="min-width:160px" /></span>
		<span class="inwrap"><i class="ic ic-user in-ic" aria-hidden="true"></i><input type="text" list="opplist" bind:value={draft.oppName} placeholder="Adversaire" style="min-width:160px" /></span>
		<span class="inwrap"><i class="ic ic-deck in-ic" aria-hidden="true"></i><input type="text" list="oppdecklist" bind:value={draft.oppArch} placeholder="Deck adverse" style="min-width:160px" /></span>
		<datalist id="decklist">
			{#each deckOpts as x (x)}
				<option value={x}></option>
			{/each}
		</datalist>
		<datalist id="archlist">
			{#each archOpts as x (x)}
				<option value={x}></option>
			{/each}
		</datalist>
		<datalist id="opplist">
			{#each oppOpts as x (x)}
				<option value={x}></option>
			{/each}
		</datalist>
		<datalist id="oppdecklist">
			{#each oppDkOpts as x (x)}
				<option value={x}></option>
			{/each}
		</datalist>
	</div>
	<h4 class="sub">Manches du match (résultat + mulligans)</h4>
	{#each mullRows as g, i (i)}
		<div class="row" style="margin-top:6px">
			<span class="hint">Manche {i + 1} :</span>
			<label class="hint"><input type="checkbox" bind:checked={g.won} /> gagnée</label>
			<label class="hint">mulligans <span class="inwrap"><i class="ic ic-shuffle in-ic" aria-hidden="true"></i><input type="number" min="0" max="7" bind:value={g.mull} style="width:90px" /></span></label>
			<button type="button" class="icbtn" onclick={() => removeGame(i)} aria-label="Supprimer cette manche"><i class="trash" aria-hidden="true"></i></button>
		</div>
	{/each}
	<div class="row" style="margin-top:10px">
		<button type="button" class="btn ghost" onclick={addGame}><i class="ic ic-plus" aria-hidden="true"></i> Manche</button>
		<button type="button" class="btn" onclick={save}><i class="ic ic-save" aria-hidden="true"></i>{editingId ? 'Enregistrer les modifications' : 'Enregistrer le match'}</button>
		{#if editingId}
			<button type="button" class="btn ghost" onclick={resetForm}>Annuler</button>
		{/if}
	</div>
</div>

<div class="panel" style="margin-top:12px">
	<h3 style="margin-bottom:10px"><i class="ic ic-history" aria-hidden="true"></i>Historique ({$matches.length} matchs)</h3>
	{#each hist as m (m.id)}
		<div class="matchline">
			<span class="badge {badgeCls(m.result)}">{#if m.result === 'V'}<i class="ic ic-thumbup" aria-hidden="true"></i>{:else if m.result === 'D'}<i class="ic ic-thumbdown" aria-hidden="true"></i>{/if}{resultLabel(m.result)} {m.score}</span>
			<span class="fmt">{fmtName(m.format)}</span>
			<b>{m.myDeck || m.myArch}</b> vs <b>{m.oppArch || '?'}</b>
			<span class="hint">{m.oppName || 'adversaire'}</span>
			<span class="hint">
				{frDate(m.date)} · {m.type === 'tournoi' ? 'tournoi' : 'amical'} · toss {m.toss == 1 ? 'gagné' : 'perdu'} · mulligans [{(m.mull || []).join(', ')}]
			</span>
			<button type="button" class="icbtn" style="margin-left:auto" title="Modifier ce match" onclick={() => editMatch(m)} aria-label="Modifier ce match"><i class="editic" aria-hidden="true"></i></button>
			<button type="button" class="icbtn" title="Supprimer ce match" onclick={() => delMatch(m.id)} aria-label="Supprimer ce match"><i class="trash" aria-hidden="true"></i></button>
		</div>
	{:else}
		<p class="hint">Aucun match enregistré.</p>
	{/each}
</div>

<style>
	/* styles de la vue matches absents du app.css global (portés depuis css/app.css) */
	.matchline {
		display: flex;
		gap: 10px;
		align-items: center;
		padding: 10px;
		border-bottom: 1px solid var(--border);
		flex-wrap: wrap;
	}
	.badge {
		display: inline-block;
		padding: 2px 8px;
		border-radius: 20px;
		font-size: 12px;
		font-weight: 600;
	}
	.b-ok {
		background: rgba(62, 207, 111, 0.15);
		color: var(--ok);
	}
	.b-warn {
		background: rgba(255, 183, 77, 0.15);
		color: var(--warn);
	}
	.b-null {
		background: rgba(154, 161, 181, 0.18);
		color: var(--muted);
	}
</style>
