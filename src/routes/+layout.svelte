<script>
	import '../app.css';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { fade } from 'svelte/transition';
	import { theme } from '#lib/stores/theme.js';
	import { pullState, syncStatus, getLocal } from '#lib/stores/state.js';
	import { priceToday } from '#lib/api/prices.js';
	import { scrapeStart } from '#lib/api/decks.js';
	import CardInfoModal from '#lib/components/CardInfoModal.svelte';
	import DeckViewerModal from '#lib/components/DeckViewerModal.svelte';
	import GlobalSearch from '#lib/components/GlobalSearch.svelte';
	import Zoomer from '#lib/components/Zoomer.svelte';

	let { children } = $props();

	/** @type {any[]} */
	const NAV = [
		{ route: '/collection', label: 'Collection', icon: '🃏' },
		{
			label: 'Decks',
			icon: '🏆',
			group: 'decks',
			children: [
				{ route: '/decks', label: 'Deck MTG Top 8', icon: '🏆' },
				{ route: '/archetypes', label: 'Archétypes', icon: '📊' },
				{ route: '/mydecks', label: 'Deck perso', icon: '📝' }
			]
		},
		{ route: '/market', label: 'Marché', icon: '💶' },
		{ route: '/statscoll', label: 'Statistiques collection', icon: '📊' },
		{
			label: 'Matchs',
			icon: '⚔️',
			group: 'matches',
			children: [
				{ route: '/matches', label: 'Saisir un match', icon: '⚔️' },
				{ route: '/stats', label: 'Statistiques du joueur', icon: '📈' }
			]
		},
		{ route: '/browse?mode=search', label: 'Recherche avancée', icon: '🔎' },
		{ route: '/browse', label: 'Extensions', icon: '📦' },
		{ route: '/settings', label: 'Paramètres', icon: '⚙️' }
	];

	let sideoff = $state(false); // desktop : sidebar masquée
	let sideopen = $state(false); // mobile : sidebar en tiroir
	let openGroups = $state(/** @type {Record<string, boolean>} */ ({ decks: true, matches: true }));
	let isMobile = $state(false);
	let currentTheme = $state('darkmode');

	const unsubscribe = theme.subscribe((/** @type {string} */ t) => (currentTheme = t));

	/* budget crawl du scraping auto au lancement (phase1 tourne toujours en entier ;
	   le crawl des decks est plafonné). Lancer manuel « complet » reste dispo en Paramètres. */
	const BOOT_SCRAPE_SECS = 1800;

	onMount(() => {
		theme.init();
		pullState(); // boot : petites clés SYNC_KEYS depuis /api/state (jamais la collection en bloc)
		// tâches de fond au lancement, fire-and-forget (n'attendent pas le 1er paint) :
		// prix du jour (1×/jour max côté serveur, comme le vanilla js/main.js) +
		// scraping des derniers tournois MTGTop8 (409 ignoré si un scraping tourne déjà).
		// Chacune est « auto » ou « manuel » (Paramètres → Tâches au démarrage, localStorage
		// mtg_boot_tasks ; auto = défaut tant que le réglage n'existe pas)
		const boot = getLocal('mtg_boot_tasks', { price: true, scrape: true });
		if (boot.price !== false) priceToday().catch(() => {});
		if (boot.scrape !== false) scrapeStart(BOOT_SCRAPE_SECS).catch(() => {});
		const mq = window.matchMedia('(max-width:900px)');
		isMobile = mq.matches;
		const onMq = () => (isMobile = mq.matches);
		mq.addEventListener('change', onMq);

		// la sidebar fixed démarre sous la topbar : on mesure sa hauteur réelle
		// (elle wrap sur les fenêtres étroites) pour éviter tout chevauchement
		const tb = document.getElementById('topbar');
		const syncTopbarH = () => {
			if (tb) document.documentElement.style.setProperty('--topbar-h', tb.offsetHeight + 'px');
		};
		syncTopbarH();
		const ro = new ResizeObserver(syncTopbarH);
		if (tb) ro.observe(tb);
		window.addEventListener('resize', syncTopbarH);

		return () => {
			unsubscribe();
			mq.removeEventListener('change', onMq);
			ro.disconnect();
			window.removeEventListener('resize', syncTopbarH);
		};
	});

	function onBurger() {
		if (isMobile) sideopen = !sideopen;
		else sideoff = !sideoff;
	}

	function onNavClick() {
		if (isMobile) sideopen = false;
	}

	const ALL_ROUTES = NAV.flatMap((i) => i.children || [i]).map((i) => i.route);

	/* tous les paramètres d'une query d'entrée de NAV sont présents dans l'URL courante
	   (ex. mode=search matche /browse?mode=search&card=… : l'entrée reste active avec des
	   paramètres supplémentaires issus du menu burger) */
	const hasAllParams = (qs) =>
		qs.split('&').every((kv) => {
			const [k, v] = kv.split('=');
			return page.url.searchParams.get(k) === v;
		});

	/** @param {string} route */
	function isActive(route) {
		const [p, qs] = route.split('?');
		const pathOk = qs ? page.url.pathname === p : page.url.pathname === p || page.url.pathname.startsWith(p + '/');
		if (!pathOk) return false;
		if (qs) return hasAllParams(qs); // entrée avec query (ex. /browse?mode=search)
		// entrée sans query : inactive si une entrée plus spécifique (même path + query) matche
		// -> évite que /browse et /browse?mode=search soient surlignés en même temps
		return !ALL_ROUTES.some((r) => r.includes('?') && r.split('?')[0] === p && hasAllParams(r.split('?')[1]));
	}
</script>

<div class="shell" class:sideoff class:sideopen>
	<div id="topbar">
		<button id="burger" type="button" title="Menu" onclick={onBurger}>☰</button>
		<h1>
			<img class="logo" src="/assets/logo.svg" alt="" />
			MTG&nbsp;<span>Studio</span>
		</h1>
		<span class="tagline">Collection · Decks MTGTop8 2026 · Matchs &amp; Stats · Données en BDD SQLite</span>
		<span
			id="syncdot"
			class="syncdot {$syncStatus === true ? 'ok' : $syncStatus === false ? 'off' : ''}"
			title={$syncStatus === true
				? 'Synchronisé avec la BDD'
				: $syncStatus === false
					? 'Hors serveur — saisies seulement dans le navigateur'
					: 'Synchronisation…'}
		></span>
		<button
			id="theme-toggle"
			type="button"
			title={currentTheme === 'darkmode' ? 'Passer en light mode' : 'Passer en dark mode'}
			aria-label="Basculer entre dark mode et light mode"
			onclick={() => theme.toggle()}
		>
			<span class="tcell" data-ticon="lightmode"><span class="ticon t-sun" role="img" aria-label="Light mode"></span></span>
			<span class="tcell" data-ticon="darkmode"><span class="ticon t-moon" role="img" aria-label="Dark mode"></span></span>
		</button>
	</div>

	<div
		id="scrim"
		role="button"
		tabindex="-1"
		aria-label="Fermer le menu"
		onclick={() => (sideopen = false)}
		onkeydown={(e) => e.key === 'Escape' && (sideopen = false)}
	></div>

	<aside id="sidebar">
		<GlobalSearch onnavigate={onNavClick} />
		{#each NAV as item (item.label)}
			{#if item.children}
				<div class="side-group" class:open={openGroups[item.group]}>
					<button class="side-link grp" type="button" onclick={() => (openGroups[item.group] = !openGroups[item.group])}>
						{item.icon}
						{item.label} <span class="arr">▾</span>
					</button>
					<div class="side-sub">
						{#each item.children as child (child.route)}
							<a class="side-link" class:active={isActive(child.route)} href={resolve(child.route)} onclick={onNavClick} data-sveltekit-preload-code="hover">
								{child.icon}
								{child.label}
							</a>
						{/each}
					</div>
				</div>
			{:else}
				<a class="side-link" class:active={isActive(item.route)} href={resolve(item.route)} onclick={onNavClick} data-sveltekit-preload-code="hover">
					{item.icon}
					{item.label}
				</a>
			{/if}
		{/each}
	</aside>

	<main class="view">
		{#key page.url.pathname}
			<!-- transition de vue : fondu rapide en opacité seule (aucun shift de layout) -->
			<div class="viewfade" transition:fade={{ duration: 140 }}>{@render children()}</div>
		{/key}
	</main>

	<CardInfoModal />
	<DeckViewerModal />
	<Zoomer />
</div>

<style>
	/* fondu de transition entre vues (opacité seule : aucun impact CLS) */
	.viewfade {
		height: 100%;
	}
</style>
