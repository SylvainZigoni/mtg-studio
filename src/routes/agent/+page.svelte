<script>
	/* Page Agent IA — chat avec l'agent Mistral (tool calling sur les bases locales).
	   - outils 'read' : exécutés direct, la trace apparaît sous le message assistant ;
	   - outils 'write' : carte de confirmation (pending) -> Confirmer/Refuser -> /api/agent/confirm ;
	   - historique persisté serveur (mtg_data.db, table agent_messages). */
	import { onMount, onDestroy } from 'svelte';
	import {
		agentChats, agentChatGet, agentSend, agentConfirm, agentDeleteChat, agentRenameChat,
		agentChatNew, agentStop, agentProgress,
	} from '#lib/api/agent.js';
	import { pullState } from '#lib/stores/state.js'; // refresh des stores (mtg_decks…) après une écriture de l'agent
	import { md } from '#lib/markdown.js'; // markdown assaini (DOMPurify) pour les réponses de l'agent

	let chats = $state([]);
	let chatId = $state(null);
	let messages = $state([]);
	let pending = $state(null);
	let input = $state('');
	let busy = $state(false);
	let error = $state('');
	let needKey = $state(false);
	let listEl = $state(null);
	let inputEl = $state(null); // textarea du composer (auto-hauteur)
	let renamingId = $state(null); // id du chat en cours de renommage
	let renameText = $state('');
	let progress = $state(null); // {busy, step, maxSteps, lastTool, status, pending}
	let pollTimer = $state(null);

	onMount(loadChats);
	onDestroy(stopPoll);

	async function loadChats() {
		try {
			const j = await agentChats();
			chats = j.chats || [];
			if (!chatId && chats.length) await openChat(chats[0].id);
		} catch (e) {
			error = e.message || String(e);
		}
	}

	async function openChat(id) {
		chatId = id;
		error = '';
		needKey = false;
		try {
			const j = await agentChatGet(id);
			messages = j.messages || [];
			pending = j.pending || null;
		} catch (e) {
			error = e.message || String(e);
		}
		scrollBottom();
	}

	async function newChat() {
		stopPoll();
		try {
			const j = await agentChatNew();
			chatId = j.chat_id;
		} catch {
			chatId = null; // créé à l'envoi si l'API a échoué
		}
		messages = [];
		pending = null;
		progress = null;
		error = '';
		needKey = false;
		input = '';
		await loadChats();
	}

	function startPoll() {
		stopPoll();
		pollTimer = setInterval(refreshProgress, 800);
	}
	function stopPoll() {
		if (pollTimer) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
	}
	async function refreshProgress() {
		if (!chatId) return;
		try {
			const j = await agentProgress(chatId);
			progress = j;
			if (j.pending && !pending) pending = j.pending;
		} catch {
			/* chat supprimé entre-temps */
		}
	}
	async function stop() {
		if (!chatId) return;
		try {
			await agentStop(chatId);
		} catch (e) {
			error = e.message || String(e);
		}
	}

	async function send() {
		const text = input.trim();
		if (!text || busy) return;
		input = '';
		autoGrow(); // reset hauteur du textarea
		messages = [...messages, { role: 'user', content: text }]; // écho immédiat : visible pendant que l’agent réfléchit
		scrollBottom();
		busy = true;
		error = '';
		try {
			if (!chatId) {
				const nc = await agentChatNew();
				chatId = nc.chat_id;
			}
			startPoll();
			const j = await agentSend(chatId, text);
			chatId = j.chat_id;
			messages = j.messages || [];
			pending = j.pending || null;
			needKey = !!j.needKey;
			if (j.error && !j.needKey) error = j.error;
			await loadChats();
		} catch (e) {
			error = e.message || String(e);
		} finally {
			busy = false;
			stopPoll();
			if (chatId) refreshProgress();
			scrollBottom();
		}
	}

	async function confirm(approved) {
		if (!pending || busy) return;
		busy = true;
		error = '';
		try {
			const j = await agentConfirm(pending.id, approved);
			if (j.chat_id) chatId = j.chat_id;
			messages = j.messages || [];
			pending = j.pending || null;
			if (j.error && !j.pending) error = j.error;
			await loadChats();
			if (approved) await pullState(); // écriture exécutée -> refresh mtg_decks & co sans Ctrl+F5
		} catch (e) {
			error = e.message || String(e);
		} finally {
			busy = false;
			scrollBottom();
		}
	}

	async function removeChat(id) {
		try {
			await agentDeleteChat(id);
			if (chatId === id) newChat();
			await loadChats();
		} catch (e) {
			error = e.message || String(e);
		}
	}

	function startRename(c) {
		renamingId = c.id;
		renameText = c.title || '';
	}
	async function saveRename() {
		const id = renamingId;
		if (!id) return;
		renamingId = null;
		const title = renameText.trim();
		if (!title) return;
		try {
			await agentRenameChat(id, title);
			await loadChats();
		} catch (e) {
			error = e.message || String(e);
		}
	}

	/* textarea auto-ajustée (max ~6 lignes) */
	function autoGrow() {
		if (!inputEl) return;
		inputEl.style.height = 'auto';
		inputEl.style.height = Math.min(160, inputEl.scrollHeight) + 'px';
	}

	function scrollBottom() {
		setTimeout(() => {
			if (listEl) listEl.scrollTop = listEl.scrollHeight;
		}, 30);
	}

	function fmtDetail(detail) {
		try {
			const d = typeof detail === 'string' ? JSON.parse(detail) : detail;
			if (d && Array.isArray(d.main)) {
				const lines = [`Main (${d.mainCount ?? d.main.length}) :`, ...d.main.map((x) => `${x.qty}x ${x.name}`)];
				if (Array.isArray(d.side) && d.side.length) lines.push(`Side (${d.sideCount ?? d.side.length}) :`, ...d.side.map((x) => `${x.qty}x ${x.name}`));
				if (Array.isArray(d.missing) && d.missing.length) lines.push(`Manquantes : ${d.missing.join(', ')}`);
				if (Array.isArray(d.warnings) && d.warnings.length) lines.push(...d.warnings.map((w) => '⚠ ' + w));
				return lines.join('\n');
			}
			return JSON.stringify(d, null, 2);
		} catch {
			return String(detail);
		}
	}

	function parseTC(m) {
		try {
			return JSON.parse(m.tool_calls || 'null');
		} catch {
			return null;
		}
	}
	function toolResultFor(callId) {
		const m = messages.find((x) => x.role === 'tool' && x.tool_call_id === callId);
		if (!m) return null;
		try {
			return JSON.parse(m.content || '{}');
		} catch {
			return { raw: m.content };
		}
	}
</script>

<div class="agent-page">
	<aside class="chats">
		<button class="btn newchat" onclick={newChat}>＋ Nouveau chat</button>
		{#each chats as c (c.id)}
			<div class="chat-item" class:active={c.id === chatId}>
				{#if renamingId === c.id}
					<input
						class="chat-rename"
						bind:value={renameText}
						maxlength="80"
						onkeydown={(e) => {
							if (e.key === 'Enter') { e.preventDefault(); saveRename(); }
							if (e.key === 'Escape') renamingId = null;
						}}
						onblur={saveRename}
					/>
				{:else}
					<button class="chat-open" onclick={() => openChat(c.id)} title={c.title}>
						<span class="chat-title">{c.title || 'Sans titre'}</span>
						<span class="chat-n">{c.n}</span>
					</button>
					<button class="chat-ico" title="Renommer cette conversation" onclick={() => startRename(c)}>✎</button>
					<button class="chat-del" title="Supprimer cette conversation" onclick={() => removeChat(c.id)}>✕</button>
				{/if}
			</div>
		{/each}
	</aside>

	<main class="convo">
		{#if needKey}
			<div class="banner">Aucune clé API Mistral enregistrée — ajoutez-la dans <a href="/settings">Paramètres → Agent IA</a> (compte gratuit sur console.mistral.ai).</div>
		{/if}
		{#if error}
			<div class="banner err">{error}</div>
		{/if}

		{#if busy && progress}
			<div class="progress">
				<div class="pbar"><div class="pfill" style="width:{Math.min(100, Math.round((progress.step / progress.maxSteps) * 100))}%"></div></div>
				<div class="plabel">Étape {progress.step}/{progress.maxSteps} — {progress.status}{#if progress.lastTool} · dernier outil : {progress.lastTool}{/if}</div>
			</div>
		{:else if pending}
			<div class="progress">
				<div class="pbar"><div class="pfill wait" style="width:100%"></div></div>
				<div class="plabel">En attente de ta confirmation…</div>
			</div>
		{/if}

		<div class="msgs" bind:this={listEl}>
			{#if !messages.length && !busy}
				<div class="empty">Posez une question à l’agent : « quelles cartes ont le plus monté ce mois-ci ? », « ajoute 4 Foudre à ma collection », « compare mes 2 derniers decks »…</div>
			{/if}
			{#each messages as m, i (i)}
				{#if m.role === 'user'}
					<div class="msg user"><div class="bubble">{m.content}</div></div>
				{:else if m.role === 'assistant'}
					<div class="msg agent">
						<div class="bubble md">
							{#if m.content}{@html md(m.content)}{/if}
							{#if parseTC(m)?.length}
								<details class="trace">
									<summary>⚙ {parseTC(m).length} appel(s) d’outil</summary>
									{#each parseTC(m) as tc (tc.id)}
										{@const res = toolResultFor(tc.id)}
										<div class="tc">
											<code>{tc.function?.name}</code>
											<span class="args">{tc.function?.arguments}</span>
											{#if res}<span class="res" class:bad={res.ok === false}>→ {JSON.stringify(res.ok === false ? { error: res.error } : res).slice(0, 400)}</span>{/if}
										</div>
									{/each}
								</details>
							{/if}
						</div>
					</div>
				{:else if m.role === 'tool'}
					<!-- résultats d'outils déjà rendus dans le <details> de l'assistant -->
				{/if}
			{/each}
			{#if busy}
				<div class="msg agent"><div class="bubble muted">L’agent réfléchit… <span class="spin spin-sm"></span></div></div>
			{/if}

			{#if pending}
				<div class="msg agent">
					<div class="bubble confirm">
						<div class="ctitle">⚠ Confirmation requise</div>
						<div class="csummary">{pending.summary}</div>
						{#if pending.detail}
							<details class="trace"><summary>aperçu complet</summary><pre>{fmtDetail(pending.detail)}</pre></details>
						{/if}
						<details class="trace"><summary>paramètres</summary><pre>{JSON.stringify(pending.params, null, 2)}</pre></details>
						<div class="cbtns">
							<button class="btn ok" onclick={() => confirm(true)}>Confirmer</button>
							<button class="btn ghost" onclick={() => confirm(false)}>Refuser</button>
						</div>
					</div>
				</div>
			{/if}
		</div>

		<div class="composer">
			<textarea
				bind:this={inputEl}
				bind:value={input}
				rows="1"
				placeholder="Écrivez à l’agent… (Entrée = envoyer, Maj+Entrée = nouvelle ligne)"
				maxlength="4000"
				oninput={autoGrow}
				onkeydown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), send())}
			></textarea>
			{#if busy}
				<button class="btn ghost stop" onclick={stop} title="Arrêter le tour en cours">⏹ Arrêter</button>
			{/if}
			<button class="btn send" onclick={send} disabled={busy || !input.trim()}>Envoyer</button>
		</div>
	</main>
</div>

<style>
	.agent-page {
		display: flex;
		gap: 16px;
		height: calc(100vh - 120px);
		min-height: 480px;
	}
	.chats {
		width: 240px;
		flex: none;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.newchat {
		width: 100%;
		margin-bottom: 4px;
	}
	.chat-item {
		display: flex;
		align-items: center;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--panel);
	}
	.chat-item.active {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.chat-open {
		flex: 1;
		min-width: 0; /* item flex : sans ça, min-width:auto empêche le rétrécissement et le titre déborde sur les icônes */
		overflow: hidden;
		display: flex;
		gap: 8px;
		align-items: center;
		background: none;
		border: none;
		color: var(--text);
		padding: 8px 10px;
		text-align: left;
		font-size: 13px;
	}
	.chat-title {
		flex: 1;
		min-width: 0; /* indispensable pour que l’ellipsis (…) fonctionne dans un flex */
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.chat-n {
		color: var(--muted);
		font-size: 11px;
		flex: none;
	}
	.chat-ico {
		background: none;
		border: none;
		color: var(--muted);
		padding: 0 6px;
		font-size: 12px;
		flex: none;
	}
	.chat-ico:hover {
		color: var(--accent);
	}
	.chat-del {
		background: none;
		border: none;
		color: var(--muted);
		padding: 0 10px;
		font-size: 12px;
		flex: none;
	}
	.chat-del:hover {
		color: var(--bad);
	}
	.chat-rename {
		flex: 1;
		min-width: 0;
		background: var(--bg);
		border: 1px solid var(--accent);
		border-radius: 6px;
		color: var(--text);
		padding: 6px 8px;
		font-size: 13px;
		margin: 4px;
	}
	.chat-rename:focus {
		outline: none;
	}
	.chat-del:hover {
		color: var(--bad);
	}

	.convo {
		flex: 1;
		display: flex;
		flex-direction: column;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--panel);
		overflow: hidden;
	}
	.banner {
		padding: 8px 14px;
		background: var(--accent-soft);
		color: var(--text);
		font-size: 13px;
		border-bottom: 1px solid var(--border);
	}
	.banner.err {
		background: rgba(255, 91, 106, 0.12);
		color: var(--bad);
	}
	.progress {
		padding: 6px 14px 0;
	}
	.pbar {
		height: 6px;
		border-radius: 4px;
		background: var(--bg);
		border: 1px solid var(--border);
		overflow: hidden;
	}
	.pfill {
		height: 100%;
		background: var(--accent);
		transition: width 0.4s ease;
	}
	.pfill.wait {
		background: var(--warn);
		opacity: 0.7;
	}
	.plabel {
		font-size: 11px;
		color: var(--muted);
		margin-top: 3px;
	}
	.stop {
		border: 1px solid var(--bad);
		color: var(--bad);
		border-radius: 10px;
		padding: 0 14px;
		background: none;
		font-weight: 600;
	}
	.msgs {
		flex: 1;
		overflow-y: auto;
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.empty {
		color: var(--muted);
		margin: auto;
		max-width: 520px;
		text-align: center;
		font-size: 14px;
	}
	.msg {
		display: flex;
	}
	.msg.user {
		justify-content: flex-end;
	}
	.bubble {
		max-width: 78%;
		padding: 9px 12px;
		border-radius: 12px;
		font-size: 14px;
		line-height: 1.5;
		white-space: pre-wrap;
		overflow-wrap: break-word;
	}
	.msg.user .bubble {
		background: var(--accent);
		color: var(--on-accent);
		border-bottom-right-radius: 4px;
	}
	.msg.agent .bubble {
		background: var(--panel2);
		border: 1px solid var(--border);
		border-bottom-left-radius: 4px;
	}
	.bubble.muted {
		color: var(--muted);
	}
	/* markdown des réponses de l'agent (HTML assaini via DOMPurify) */
	.bubble.md {
		white-space: normal;
	}
	.bubble.md :global(p) {
		margin: 0 0 8px;
	}
	.bubble.md :global(p:last-child) {
		margin-bottom: 0;
	}
	.bubble.md :global(ul),
	.bubble.md :global(ol) {
		margin: 0 0 8px;
		padding-left: 20px;
	}
	.bubble.md :global(li) {
		margin-bottom: 2px;
	}
	.bubble.md :global(h1),
	.bubble.md :global(h2),
	.bubble.md :global(h3),
	.bubble.md :global(h4) {
		margin: 10px 0 6px;
		font-size: 1.05em;
	}
	.bubble.md :global(a) {
		color: var(--accent);
	}
	.bubble.md :global(code) {
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 5px;
		padding: 1px 5px;
		font-size: 0.88em;
		font-family: ui-monospace, monospace;
	}
	.bubble.md :global(pre) {
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 8px 10px;
		margin: 0 0 8px;
		overflow-x: auto;
	}
	.bubble.md :global(pre code) {
		background: none;
		border: none;
		padding: 0;
	}
	.bubble.md :global(blockquote) {
		margin: 0 0 8px;
		padding: 2px 10px;
		border-left: 3px solid var(--accent);
		color: var(--muted);
	}
	.bubble.md :global(table) {
		border-collapse: collapse;
		margin: 0 0 8px;
		font-size: 13px;
	}
	.bubble.md :global(th),
	.bubble.md :global(td) {
		border: 1px solid var(--border);
		padding: 4px 8px;
	}
	.bubble.md :global(th) {
		background: var(--bg);
	}
	.bubble.md :global(hr) {
		border: none;
		border-top: 1px solid var(--border);
		margin: 8px 0;
	}
	.bubble.md :global(img) {
		max-width: 100%;
	}
	.trace {
		margin-top: 6px;
		font-size: 12px;
	}
	.trace summary {
		cursor: pointer;
		color: var(--muted);
	}
	.trace pre {
		background: var(--bg);
		border: 1px dashed var(--border);
		border-radius: 8px;
		padding: 6px 8px;
		font-size: 11px;
		overflow-x: auto;
		white-space: pre-wrap;
	}
	.tc {
		margin-top: 4px;
		font-family: ui-monospace, monospace;
		font-size: 11px;
	}
	.tc .args {
		color: var(--muted);
		display: block;
	}
	.tc .res {
		color: var(--ok);
		display: block;
	}
	.tc .res.bad {
		color: var(--bad);
	}
	.confirm {
		border: 1px solid var(--warn) !important;
	}
	.ctitle {
		color: var(--warn);
		font-weight: 600;
	}
	.csummary {
		margin-top: 4px;
		font-weight: 600;
	}
	.cbtns {
		display: flex;
		gap: 8px;
		margin-top: 8px;
	}
	.btn.ok {
		background: var(--ok);
		color: #08130c;
		border: none;
		border-radius: 8px;
		padding: 6px 16px;
		font-weight: 600;
	}
	.btn.ghost {
		background: none;
		border: 1px solid var(--border);
		color: var(--text);
		border-radius: 8px;
		padding: 6px 16px;
	}
	.composer {
		display: flex;
		gap: 8px;
		padding: 10px;
		border-top: 1px solid var(--border);
	}
	.composer textarea {
		flex: 1;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 10px;
		color: var(--text);
		padding: 10px 12px;
		font-size: 14px;
		font-family: inherit;
		resize: none; /* hauteur auto via autoGrow() */
		overflow-y: auto;
		max-height: 160px;
	}
	.composer textarea:focus {
		outline: none;
		border-color: var(--accent);
	}
	.send {
		border: none;
		border-radius: 10px;
		background: var(--accent);
		color: var(--on-accent);
		padding: 0 18px;
		font-weight: 600;
	}
	.send:disabled {
		opacity: 0.5;
	}
</style>
