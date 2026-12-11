<script>
	/* Vue Paramètres — portage de js/views/settings.js, branche 9.5 dev-svelte-settings.
	   4 panneaux : thème (store #lib/stores/theme.js), réglages Cardmarket MKM
	   (jetons stockés côté serveur, test connexion, vacances, export CSV « a vendre »),
	   scraping MTGTop8 (lancement global + grille format × année + statut polling),
	   mise à jour des prix prices.db (today/weekly + statut polling + timeline des jours).
	   Prix = prices.db uniquement ; aucun endpoint réimplémenté côté client. */
	import { onMount, onDestroy } from 'svelte';
	import { theme, THEMES } from '#lib/stores/theme.js';
	import { mkmSettings, mkmSaveSettings, mkmCall } from '#lib/api/cards.js';
	import { collPage } from '#lib/api/collection.js';
	import { priceStatus, priceSeed, priceDays } from '#lib/api/prices.js';
	import { scrapeStart, scrapeOne, scrapeStatus, scrapeGrid } from '#lib/api/decks.js';
	import { reloadLastPrices } from '#lib/stores/prices.js';
	import { getLocal, setLocal } from '#lib/stores/state.js';
	import { FMT_NAMES, COND_LABEL, LANGS, ordOf } from '#lib/model/util.js';
	import PriceTimeline from '#lib/components/PriceTimeline.svelte';
	import { agentSettingsGet, agentSettingsSave, agentTest } from '#lib/api/agent.js';

	/* ---------- panneau Thème ---------- */
	let themeId = $state($theme);
	function onThemeChange() {
		theme.apply(themeId);
		mkmStatusMsg = 'Thème appliqué ✔';
	}

	/* ---------- panneau Tâches au démarrage ---------- */
	/* mtg_boot_tasks (localStorage, comme le thème) : { price, scrape } — true = auto au
	   démarrage (défaut), false = manuel (boutons des panneaux prix / scraping ci-dessous) */
	let bootTasks = $state({ price: true, scrape: true });
	function saveBootTasks() {
		setLocal('mtg_boot_tasks', bootTasks);
	}

	/* ---------- panneau Cardmarket ---------- */
	let mkm = $state({ username: '', app_token: '', app_secret: '', access_token: '', access_secret: '' });
	let mkmStatusMsg = $state('');
	let mkmInfo = $state("Statut : inconnu (enregistrez d'abord vos jetons).");
	let mkmBusy = $state(false); // spinner pendant save/test/vacation/csv

	async function loadMkmSettings() {
		try {
			const j = await mkmSettings();
			if (j.present) {
				mkm.username = j.username || '';
				mkmInfo = 'Statut : jetons enregistrés ✔';
			}
		} catch {
			mkmStatusMsg = 'Serveur injoignable.';
		}
	}

	async function saveMkm() {
		const p = {
			username: mkm.username.trim(),
			app_token: mkm.app_token.trim(),
			app_secret: mkm.app_secret,
			access_token: mkm.access_token.trim(),
			access_secret: mkm.access_secret
		};
		if (!p.username || !p.app_token || !p.app_secret || !p.access_token || !p.access_secret) {
			mkmStatusMsg = '⚠ Tous les champs sont requis.';
			return;
		}
		mkmBusy = true;
		try {
			await mkmSaveSettings(p);
			mkmStatusMsg = 'Enregistrés ✔';
		} catch (e) {
			mkmStatusMsg = "Échec de l'enregistrement : " + (e.message || e.status);
		} finally {
			mkmBusy = false;
		}
		await loadMkmSettings();
	}

	async function testMkm() {
		mkmBusy = true;
		mkmStatusMsg = 'Test en cours…';
		try {
			const j = await mkmCall('test');
			mkmStatusMsg = j.ok ? `Connexion OK ✔ (compte : ${j.account || '?'})` : `Erreur : ${j.error || 'réponse invalide'}`;
		} catch (e) {
			mkmStatusMsg = 'Serveur injoignable : ' + e.message;
		} finally {
			mkmBusy = false;
		}
	}

	async function setVacation(on) {
		mkmBusy = true;
		mkmStatusMsg = on ? 'Activation des vacances…' : 'Désactivation des vacances…';
		try {
			const j = await mkmCall('vacation', { on });
			mkmStatusMsg = j.ok ? (on ? 'Compte en vacances ✔' : 'Compte de retour de vacances ✔') : `Erreur : ${j.error || 'réponse invalide'}`;
		} catch (e) {
			mkmStatusMsg = 'Serveur injoignable : ' + e.message;
		} finally {
			mkmBusy = false;
		}
	}

	async function exportCsv() {
		mkmBusy = true;
		mkmStatusMsg = 'Export CSV en cours…';
		try {
			const rows = [['ProdID', 'Name', 'Expansion', 'Rarity', 'Foil', 'Signed', 'Language', 'Qty', 'Condition', 'Price', 'Comment']];
			const j = await collPage({ tags: 'a vendre', limit: 'all' }); // collection servie par API (filtrée côté serveur)
			for (const e of j.rows || []) {
				rows.push([
					'',
					e.name,
					(e.set || '').toUpperCase(),
					'',
					e.foil ? 'X' : '',
					e.signed ? 'X' : '',
					LANGS[e.lang] || 'Anglais',
					e.qty,
					COND_LABEL[e.cond || 'NM'],
					'',
					(e.tags || []).join(' ')
				]);
			}
			if (rows.length === 1) {
				mkmStatusMsg = 'Aucune carte taguée « a vendre ».';
				return;
			}
			const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
			const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv' })); // BOM UTF-8 pour Excel
			const a = document.createElement('a');
			a.href = url;
			a.download = 'stock_cardmarket.csv';
			a.click();
			URL.revokeObjectURL(url);
			mkmStatusMsg = 'Export CSV téléchargé ✔';
		} catch (e) {
			mkmStatusMsg = 'Erreur : ' + e.message;
		} finally {
			mkmBusy = false;
		}
	}

	/* ---------- panneau Agent IA (Mistral) ---------- */
	let agentKey = $state('');
	let agentModel = $state('mistral-small-latest');
	let agentClear = $state(false);
	let agentPresent = $state(false);
	let agentMsg = $state('');
	let agentBusy = $state(false);

	async function loadAgentSettings() {
		try {
			const j = await agentSettingsGet();
			agentPresent = !!j.present;
			agentModel = j.model || 'mistral-small-latest';
			agentMsg = j.present ? 'Clé enregistrée ✓ (jamais affichée).' : 'Aucune clé enregistrée.';
		} catch {
			agentMsg = 'Serveur injoignable.';
		}
	}

	async function saveAgent() {
		agentBusy = true;
		agentMsg = 'Enregistrement…';
		try {
			await agentSettingsSave({ apiKey: agentKey.trim(), model: agentModel.trim(), clearKey: agentClear });
			agentKey = '';
			agentClear = false;
			await loadAgentSettings();
			agentMsg = (await agentSettingsGet()).present ? 'Enregistré ✓' : 'Clé supprimée ✓';
		} catch (e) {
			agentMsg = 'Échec : ' + (e.message || e.status);
		} finally {
			agentBusy = false;
		}
	}

	async function testAgent() {
		agentBusy = true;
		agentMsg = 'Test en cours…';
		try {
			const j = await agentTest();
			const models = j.models || [];
			agentMsg = 'Clé valide ✓ — modèles : ' + models.slice(0, 8).join(', ') + (models.length > 8 ? '…' : '');
		} catch (e) {
			agentMsg = 'Échec : ' + (e.message || e.status);
		} finally {
			agentBusy = false;
		}
	}

	/* ---------- panneau Scraping MTGTop8 ---------- */
	let scrapeSecs = $state(3600);
	let scrapeMsg = $state('');
	let scrapeInfo = $state('');
	let scrapeGridData = $state({});
	let scrapeBusy = $state(false); // spinner pendant un lancement
	let scrapeTimer = null;

	const years = $derived.by(() => {
		const cy = new Date().getFullYear();
		const ys = [];
		for (let y = cy; y >= cy - 4; y--) ys.push(y); // en 2027, la colonne 2027 apparaît toute seule
		return ys;
	});

	async function refreshScrape() {
		try {
			const j = await scrapeStatus();
			scrapeMsg = j.running ? `en cours — ${j.phase || ''}` : j.ended ? `dernier run : ${j.phase} (${j.ended})` : 'jamais lancé';
			if (j.stats) {
				const s = j.stats;
				const per = s.formats.length ? ' — ' + s.formats.map((f) => `${f.name} ${f.decksFetched}/${f.decks}`).join(', ') : '';
				scrapeInfo = `Base mtgtop8.sqlite : ${s.eventsFetched}/${s.events} tournois · ${s.decksFetched}/${s.decks} decks · ${s.cards} lignes de cartes${per}`;
			} else {
				scrapeInfo = 'Base de scraping pas encore créée (elle le sera au premier lancement).';
			}
			if (j.error) scrapeInfo += ' — erreur : ' + j.error;
			return !!j.running;
		} catch (e) {
			scrapeMsg = 'Serveur injoignable : ' + e.message;
			return false;
		}
	}

	async function loadGrid() {
		let grid = {};
		try {
			const j = await scrapeGrid();
			grid = j.grid || {};
		} catch {
			/* grille indisponible : cases vides */
		}
		scrapeGridData = grid;
	}

	async function pollScrape() {
		scrapeTimer = null;
		const running = await refreshScrape();
		await loadGrid();
		if (running) scrapeTimer = setTimeout(pollScrape, 5000);
	}

	async function launchScrape() {
		const secs = Math.max(60, Math.floor(Number(scrapeSecs) || 3600));
		scrapeBusy = true;
		scrapeMsg = 'Lancement…';
		try {
			const j = await scrapeStart(secs);
			scrapeMsg = `Scraping lancé (crawl ${secs}s max) ✔`;
		} catch (e) {
			scrapeMsg = 'Erreur : ' + e.message;
		} finally {
			scrapeBusy = false;
		}
		if (scrapeTimer) clearTimeout(scrapeTimer);
		pollScrape();
	}

	async function launchCell(fmt, year) {
		const secs = Math.max(60, Math.floor(Number(scrapeSecs) || 3600));
		scrapeBusy = true;
		try {
			await scrapeOne({ year, format: fmt, seconds: secs, recheck: true });
			scrapeMsg = `Scraping ${fmt} ${year} lancé ✔`;
		} catch (e) {
			scrapeMsg = 'Erreur : ' + e.message;
		} finally {
			scrapeBusy = false;
		}
		if (scrapeTimer) clearTimeout(scrapeTimer);
		pollScrape();
	}

	/* ---------- panneau Prix (prices.db) ---------- */
	let pMsg = $state('');
	let pInfo = $state('');
	let pBusy = $state(false); // spinner pendant today/weekly
	let pTimer = null;
	let D = $state(null); // { from, to, days } — timeline des jours historisés

	async function loadDays() {
		try {
			const j = await priceDays();
			D = { from: ordOf(j.from), to: ordOf(j.to), days: [...j.days].sort((a, b) => a - b) };
		} catch {
			D = null;
		}
	}

	async function refreshPrices() {
		try {
			const j = await priceStatus();
			pMsg = j.run ? `en cours — ${j.run}` : j.todayDone ? `dernier point intégré : ${j.todayDone}` : 'jamais lancé';
			pInfo = `prices.db : ${j.cards} cartes · ${j.series} séries · dernier point ${j.lastPoint || '—'} · today_done=${j.todayDone || '—'} · last_weekly=${j.lastWeekly || '—'} · fichier modifié le ${j.mtime}`;
			if (!j.run) {
				try {
					await reloadLastPrices(); // met à jour la map des prix affichés
					await loadDays(); // + la timeline
				} catch {
					/* hors serveur */
				}
			}
			return !!j.run;
		} catch (e) {
			pMsg = 'Serveur injoignable : ' + e.message;
			return false;
		}
	}

	async function pollPrices() {
		pTimer = null;
		if (await refreshPrices()) pTimer = setTimeout(pollPrices, 3000);
	}

	async function seedPrices(mode) {
		pBusy = true;
		pMsg = `Lancement de price_seed.py ${mode}…`;
		try {
			await priceSeed(mode);
			pMsg = `Mise à jour lancée (${mode}) ✔`;
		} catch (e) {
			pMsg = 'Erreur : ' + e.message;
		} finally {
			pBusy = false;
		}
		if (pTimer) clearTimeout(pTimer);
		pollPrices();
	}

	onMount(() => {
		bootTasks = { price: true, scrape: true, ...getLocal('mtg_boot_tasks', {}) };
		loadMkmSettings();
		loadAgentSettings();
		pollScrape();
		loadDays();
		pollPrices();
	});

	onDestroy(() => {
		if (scrapeTimer) clearTimeout(scrapeTimer);
		if (pTimer) clearTimeout(pTimer);
	});
</script>

<div class="panel">
	<h3><i class="ic ic-sun" aria-hidden="true"></i>Thème de l'interface</h3>
	<p class="hint">Choisissez l'ambiance visuelle de l'application : le thème est appliqué immédiatement et mémorisé pour vos prochaines visites.</p>
	<div class="row" style="margin-top:8px">
		<label style="min-width:280px;flex:1;max-width:420px"
			>Thème
			<select bind:value={themeId} onchange={onThemeChange} style="width:100%">
				{#each THEMES as t (t.id)}
					<option value={t.id}>{t.name}</option>
				{/each}
			</select>
		</label>
		<span class="row" style="gap:6px">
			{#each THEMES as t (t.id)}
				<button
					type="button"
					title={t.name}
					aria-label={t.name}
					style="width:18px;height:18px;border-radius:50%;background:{t.swatch};border:2px solid {t.id === themeId ? 'var(--accent)' : 'var(--border)'};cursor:pointer;padding:0"
					onclick={() => {
						themeId = t.id;
						onThemeChange();
					}}
				></button>
			{/each}
		</span>
	</div>
</div>

<div class="panel">
	<h3><i class="ic ic-listing" aria-hidden="true"></i>Tâches au démarrage</h3>
	<p class="hint">Choisissez quelles tâches se lancent <b>automatiquement à l'ouverture de l'app</b>. En <b>manuel</b>, la tâche ne se lance plus au démarrage : lancez-la depuis les boutons des panneaux « Mise à jour des prix » et « Mise à jour MTGTop8 » ci-dessous.</p>
	<div class="row" style="margin-top:8px;flex-direction:column;align-items:flex-start;gap:8px">
		<label class="row" style="gap:6px" title="POST /api/price/today au chargement de l'app (1×/jour max côté serveur)">
			<input type="checkbox" bind:checked={bootTasks.price} onchange={saveBootTasks} />
			<span><i class="ic ic-chart" aria-hidden="true"></i> <b>Prix du jour</b> (<code>price_seed.py today</code>) — automatique au démarrage</span>
		</label>
		<label class="row" style="gap:6px" title="POST /api/scrape au chargement de l'app (crawl plafonné à 1800 s, ignoré si un scraping tourne déjà)">
			<input type="checkbox" bind:checked={bootTasks.scrape} onchange={saveBootTasks} />
			<span><i class="ic ic-scrapping" aria-hidden="true"></i> <b>Scraping MTGTop8</b> des derniers tournois — automatique au démarrage</span>
		</label>
	</div>
</div>

<div class="panel">
	<h3><i class="ic ic-user" aria-hidden="true"></i>Paramètres Cardmarket</h3>
	<p class="hint">Renseignez vos jetons de l'API Cardmarket (https://apiv2.cardmarket.com/ws/documentation). Ils sont stockés côté serveur (BDD) et servent à piloter votre compte : mise en vente, prix, vacances… Les appels passent par le serveur local, qui signe les requêtes OAuth 1.0a.</p>
	<div class="statgrid" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">
		<label>Nom d'utilisateur MKM<input type="text" bind:value={mkm.username} style="width:100%" /></label>
		<label>App Token<input type="text" bind:value={mkm.app_token} style="width:100%" /></label>
		<label>App Secret<input type="password" bind:value={mkm.app_secret} style="width:100%" /></label>
		<label>Access Token<input type="text" bind:value={mkm.access_token} style="width:100%" /></label>
		<label>Access Token Secret<input type="password" bind:value={mkm.access_secret} style="width:100%" /></label>
	</div>
	<div class="row" style="margin-top:10px;flex-wrap:wrap">
		<button class="btn" onclick={saveMkm}><i class="ic ic-save" aria-hidden="true"></i>Enregistrer</button>
		<button class="btn ghost" onclick={testMkm}><i class="ic ic-connection" aria-hidden="true"></i>Tester la connexion</button>
		<button class="btn ghost" onclick={() => setVacation(true)}><i class="ic ic-vacation" aria-hidden="true"></i>Vacances ON</button>
		<button class="btn ghost" onclick={() => setVacation(false)}><i class="ic ic-vacation" aria-hidden="true"></i>Vacances OFF</button>
		<button class="btn ghost" onclick={exportCsv}><i class="ic ic-export" aria-hidden="true"></i>Export CSV « a vendre »</button>
		<span class="hint">
			{#if mkmBusy}<span class="spin spin-sm"></span>{/if}
			{mkmStatusMsg}
		</span>
	</div>
	<p class="hint" style="margin-top:8px">{mkmInfo}</p>
</div>

<div class="panel">
	<h3><i class="ic ic-agent" aria-hidden="true"></i>Agent IA (Mistral)</h3>
	<p class="hint">Clé API de <a href="https://console.mistral.ai" target="_blank" rel="noreferrer">La Plateforme Mistral</a> (compte gratuit), utilisée par la page <b>Agent IA</b> pour interroger <b>tes données locales uniquement</b> (collection, decks perso, prix, decks MTGTop8) via des outils dédiés. La clé est stockée côté serveur (mtg_data.db), <b>jamais renvoyée ni affichée</b>, et envoyée uniquement à <code>api.mistral.ai</code>. Les lectures sont automatiques ; toute écriture (ajout/suppression/modification) demande ta confirmation dans le chat.</p>
	<div class="row" style="margin-top:10px;flex-wrap:wrap;align-items:flex-end">
		<label>Clé API Mistral
			<input type="password" bind:value={agentKey} autocomplete="off" style="width:320px"
				placeholder={agentPresent ? '••• enregistrée — laissez vide pour la garder' : 'collez votre clé ici'} />
		</label>
		<label>Modèle
			<select bind:value={agentModel}>
				<option value="mistral-small-latest">mistral-small-latest (rapide, économique)</option>
				<option value="mistral-medium-latest">mistral-medium-latest</option>
				<option value="mistral-large-latest">mistral-large-latest (le plus costaud)</option>
			</select>
		</label>
		<button class="btn" onclick={saveAgent}><i class="ic ic-save" aria-hidden="true"></i>Enregistrer</button>
		<button class="btn ghost" onclick={testAgent}><i class="ic ic-connection" aria-hidden="true"></i>Tester la clé</button>
		<label class="hint"><input type="checkbox" bind:checked={agentClear} /> supprimer la clé enregistrée</label>
		<span class="hint">
			{#if agentBusy}<span class="spin spin-sm"></span>{/if}
			{agentMsg}
		</span>
	</div>
</div>

<div class="panel">
	<h3><i class="ic ic-top8" aria-hidden="true"></i>Mise à jour MTGTop8 (scraping)</h3>
	<p class="hint">Lance <code>scraper.py phase1</code> (nouveaux tournois 2026) puis <code>crawl.py</code> (decks + cartes) en arrière-plan ; résultat dans <code>mtgtop8.sqlite</code>, journal dans <code>scrape.log</code> — l'appli lit les decks à la demande dans cette base via <code>/api/decks/*</code> (search, deck, meta, stats, playable, arch, topcards). Relancer est sans danger : tournois et decks déjà présents ne sont pas doublés (clés primaires + <code>INSERT OR IGNORE</code>).</p>
	<div class="row" style="margin-top:10px;flex-wrap:wrap">
		<label>Durée max du crawl (s)<input type="number" bind:value={scrapeSecs} min="60" step="60" style="width:110px" /></label>
		<button class="btn" onclick={launchScrape}><i class="ic ic-scrapping" aria-hidden="true"></i>Lancer le scraping</button>
		<span class="hint">
			{#if scrapeBusy}<span class="spin spin-sm"></span>{/if}
			{scrapeMsg}
		</span>
	</div>
	<p class="hint" style="margin-top:8px">{scrapeInfo}</p>
	{#if years.length}
		<table class="scrape-grid">
			<thead>
				<tr>
					<th>Format / année</th>
					{#each years as y (y)}<th>{y}</th>{/each}
				</tr>
			</thead>
			<tbody>
				{#each Object.entries(FMT_NAMES) as [code, name] (code)}
					<tr>
						<td>{name}</td>
						{#each years as y (y)}
							{@const cell = (scrapeGridData[code] || {})[String(y)] || { total: 0, fetched: 0 }}
							<td>
								{#if cell.fetched > 0}
									<button
										class="grid-ok"
										title="{cell.fetched}/{cell.total} decks scrapés pour {name} {y} — cliquer relance en mode recheck (complète sans doublon)"
										onclick={() => launchCell(code, y)}>{cell.fetched}</button
									>
								{:else}
									<button class="grid-todo" title="Aucun deck scrapé pour {name} {y}" onclick={() => launchCell(code, y)}
										>Lancer le scraping</button
									>
								{/if}
							</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</div>

<div class="panel">
	<h3><i class="ic ic-chart" aria-hidden="true"></i>Mise à jour des prix (prices.db ← MTGJSON)</h3>
	<p class="hint">Les prix affichés dans l'app viennent <b>uniquement</b> de <code>prices.db</code> (historique Cardmarket lu dans MTGJSON par <code>price_seed.py</code>). Mise à jour hebdo (fusion) ; le prix du jour se lance au chargement de l'app <b>si « automatique » est coché dans « Tâches au démarrage »</b>, sinon via le bouton ci-dessous. Journal dans <code>price_seed.log</code>.</p>
	<div class="row" style="margin-top:10px;flex-wrap:wrap">
		<button class="btn" onclick={() => seedPrices('today')}><i class="ic ic-chart" aria-hidden="true"></i>Prix du jour (today)</button>
		<button class="btn ghost" onclick={() => seedPrices('weekly')}><i class="ic ic-fusion" aria-hidden="true"></i>Fusion hebdomadaire (weekly)</button>
		<span class="hint">
			{#if pBusy}<span class="spin spin-sm"></span>{/if}
			{pMsg}
		</span>
	</div>
	<p class="hint" style="margin-top:8px">{pInfo}</p>
	<div class="row" style="margin-top:6px">
		<div style="flex:1">
			{#if D}<PriceTimeline from={D.from} to={D.to} days={D.days} />{/if}
		</div>
	</div>
</div>

<style>
	/* petit spinner en ligne pendant un traitement (défini dans app.css : .spin + @keyframes sp) */
	.spin-sm {
		display: inline-block;
		width: 14px;
		height: 14px;
		border-width: 2px;
		vertical-align: -2px;
		margin-right: 4px;
	}

	/* tableau scraping formats × années (porté depuis css/app.css) */
	.scrape-grid {
		border-collapse: collapse;
		margin-top: 12px;
	}
	.scrape-grid th,
	.scrape-grid td {
		border: 1px solid var(--border);
		padding: 4px;
		text-align: center;
		font-size: 12px;
	}
	.scrape-grid td:first-child {
		text-align: left;
		font-weight: 600;
		white-space: nowrap;
	}
	.scrape-grid button {
		min-width: 96px;
		padding: 5px 8px;
		border-radius: 8px;
		border: none;
		cursor: pointer;
		font-size: 12px;
		color: #fff;
	}
	.scrape-grid button.grid-ok {
		background: var(--ok, #3ecf6f);
	}
	.scrape-grid button.grid-todo {
		background: var(--bad, #ff5b6a);
	}
	.scrape-grid button.grid-todo:hover {
		filter: brightness(1.15);
	}
	.scrape-grid button:disabled {
		opacity: 0.6;
		cursor: wait;
	}
</style>
