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
	import { showCardInfo } from '#lib/stores/cardinfo.js'; // popup fiche carte (CardInfoModal globale)
	import { cardsMeta } from '#lib/api/cards.js'; // résolution noms de cartes -> scryfall_id
	import CardThumb from '#lib/components/CardThumb.svelte';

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

	/* ---------- noms de cartes cliquables dans les réponses de l'agent ---------- */
	const knownNames = new Map(); // lower -> { name, scryfall_id } | null (null = inconnu)
	let hoverCard = $state(null); // { name, sfid } survolé
	let hoverY = $state(0);

	// candidat = n-gramme de 1 à 8 mots consécutifs commençant par une majuscule (accentuée ou non) ;
	// ponctuation interne conservée (Jace, Multiverse Architect / Raph & Mikey / Fire // Ice / S.H.I.E.L.D.),
	// ponctuation finale retirée (Bolt. -> Bolt), acronyme majuscule aussi testé avec point final (S.H.I.E.L.D.)
	const WORD_RE = /\S+/g;
	const START_OK = /[A-ZÀ-ÖØ-Þ]/;
	const MAX_WORDS = 8;
	const TRAIL_RE = /[^A-Za-zÀ-ÿ0-9]+$/u;
	function wordsOf(text) {
		const words = [];
		WORD_RE.lastIndex = 0;
		let w;
		while ((w = WORD_RE.exec(text))) words.push({ start: w.index, end: w.index + w[0].length });
		return words;
	}
	// tous les candidats possibles d'un texte (n-grammes débutant par une majuscule)
	function candidatesOf(text) {
		const out = new Set();
		const words = wordsOf(text);
		for (let i = 0; i < words.length; i++) {
			if (!START_OK.test(text[words[i].start])) continue;
			for (let len = 1; len <= MAX_WORDS && i + len <= words.length; len++) {
				const cand = text.slice(words[i].start, words[i + len - 1].end).replace(TRAIL_RE, '');
				if (cand.length >= 2) {
					out.add(cand);
					if (/[A-Z]$/.test(cand)) out.add(cand + '.'); // « S.H.I.E.L.D » -> « S.H.I.E.L.D. »
				}
			}
		}
		return out;
	}
	// lookup avec repli point final (acronymes type S.H.I.E.L.D.)
	function lookupName(cand) {
		if (cand.length < 2) return undefined;
		const hit = knownNames.get(cand.toLowerCase());
		if (hit !== undefined) return { hit, len: cand.length };
		if (/[A-Z]$/.test(cand)) {
			const hit2 = knownNames.get((cand + '.').toLowerCase());
			if (hit2) return { hit: hit2, len: cand.length + 1 };
		}
		return undefined;
	}

	async function linkifyCards(root) {
		if (!root) return;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
			acceptNode: (n) => (n.parentElement && n.parentElement.closest('pre, code, a, button, .cardlink')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
		});
		const nodes = [];
		while (walker.nextNode()) nodes.push(walker.currentNode);
		if (!nodes.length) return;
		// candidat·es -> résolution batch via /api/cards/meta (max 300/noms)
		const cands = new Set();
		for (const n of nodes) for (const c of candidatesOf(n.nodeValue)) cands.add(c);
		const unknown = [...cands].filter((c) => !knownNames.has(c.toLowerCase()));
		for (let i = 0; i < unknown.length; i += 250) {
			try {
				const j = await cardsMeta(unknown.slice(i, i + 250));
				for (const c of j.cards || []) knownNames.set(String(c.req || c.name).toLowerCase(), { name: c.name, scryfall_id: c.scryfall_id });
				for (const miss of j.missing || []) knownNames.set(String(miss).toLowerCase(), null);
			} catch { /* hors-ligne : les candidats restent non résolus */ }
		}
		// enveloppe les noms reconnus (n-gramme le plus long d'abord, à chaque début de mot)
		for (const n of nodes) {
			const text = n.nodeValue;
			if (!text || !/[A-ZÀ-ÖØ-Þ]/.test(text)) continue;
			const words = wordsOf(text);
			const found = [];
			for (let i = 0; i < words.length; i++) {
				if (!START_OK.test(text[words[i].start])) continue;
				for (let len = MAX_WORDS; len >= 1 && i + len <= words.length; len--) {
					const cand = text.slice(words[i].start, words[i + len - 1].end).replace(TRAIL_RE, '');
					const r = lookupName(cand);
					if (r && r.hit) { found.push({ start: words[i].start, end: words[i].start + r.len, name: r.hit.name, sfid: r.hit.scryfall_id }); break; }
				}
			}
			// tri par début, on garde la plus longue, on écarte les chevauchements
			found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
			const spans = [];
			for (const s of found) if (!spans.length || s.start >= spans[spans.length - 1].end) spans.push(s);
			if (!spans.length) continue;
			const frag = document.createDocumentFragment();
			let pos = 0;
			for (const s of spans) {
				if (s.start < pos) continue;
				frag.appendChild(document.createTextNode(text.slice(pos, s.start)));
				const b = document.createElement('button');
				b.type = 'button';
				b.className = 'cardlink';
				b.textContent = text.slice(s.start, s.end);
				if (s.sfid) b.dataset.sfid = s.sfid;
				frag.appendChild(b);
				pos = s.end;
			}
			frag.appendChild(document.createTextNode(text.slice(pos)));
			n.parentNode.replaceChild(frag, n);
		}
	}

	// linkifie les bulles assistant à chaque mise à jour des messages (idempotent : .cardlink exclu du parcours)
	$effect(() => {
		if (messages.length && listEl) {
			queueMicrotask(() => {
				for (const el of listEl.querySelectorAll('.bubble.md')) linkifyCards(el);
			});
		}
	});

	function onMsgOver(e) {
		const b = e.target.closest && e.target.closest('.cardlink');
		if (b) { hoverCard = { name: b.textContent, sfid: b.dataset.sfid || null }; hoverY = e.clientY; }
		else hoverCard = null;
	}
	function onMsgClick(e) {
		const b = e.target.closest && e.target.closest('.cardlink');
		if (b) showCardInfo(b.textContent, b.dataset.sfid ? { sfid: b.dataset.sfid } : undefined);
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

		<div
			class="msgs"
			role="presentation"
			bind:this={listEl}
			onmouseover={onMsgOver}
			onmouseleave={() => (hoverCard = null)}
			onfocusin={onMsgOver}
			onfocusout={() => (hoverCard = null)}
			onclick={onMsgClick}
		>
			{#if !messages.length && !busy}
				<div class="empty">Posez une question à l’agent : « quelles cartes ont le plus monté ce mois-ci ? », « ajoute 4 Foudre à ma collection », « compare mes 2 derniers decks »…</div>
			{/if}
			{#each messages as m, i (i)}
				{#if m.role === 'user'}
					<div class="msg user"><div class="bubble md">{@html md(m.content)}</div></div>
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

		{#if hoverCard}
			<div class="card-hover" style="top:{Math.max(8, Math.min(window.innerHeight - 470, hoverY - 210))}px">
				{#if hoverCard.sfid}<CardThumb sfid={hoverCard.sfid} size="large" alt={hoverCard.name} loading="eager" />{/if}
				<div class="ch-name">{hoverCard.name}</div>
			</div>
		{/if}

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
	/* noms de cartes cliquables dans les réponses de l'agent */
	.bubble.md :global(.cardlink) {
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		color: var(--accent);
		cursor: pointer;
		text-decoration: underline dotted;
	}
	.bubble.md :global(.cardlink:hover) {
		text-decoration: underline;
	}
	.msg.user .bubble.md :global(.cardlink) {
		color: var(--on-accent); /* lisible sur le fond accent de la bulle utilisateur */
	}
	.card-hover {
		position: fixed;
		right: 18px;
		width: 300px;
		z-index: 60;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 10px;
		padding: 8px;
		pointer-events: none;
		box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
	}
	.card-hover :global(img) {
		width: 100%;
		border-radius: 6px;
		display: block;
	}
	.ch-name {
		font-size: 12px;
		color: var(--muted);
		margin-top: 4px;
		text-align: center;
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
