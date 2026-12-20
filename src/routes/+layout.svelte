<script>
	import '../app.css';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { fade } from 'svelte/transition';
	import { theme } from '#lib/stores/theme.js';
	import { pullState, getLocal } from '#lib/stores/state.js';
	import { priceToday } from '#lib/api/prices.js';
	import { scrapeStart } from '#lib/api/decks.js';
	import CardInfoModal from '#lib/components/CardInfoModal.svelte';
	import DeckViewerModal from '#lib/components/DeckViewerModal.svelte';
	import GlobalSearch from '#lib/components/GlobalSearch.svelte';
	import Zoomer from '#lib/components/Zoomer.svelte';

	let { children } = $props();

	/* navigation plate (plus de groupes imbriqués) : chaque entrée a son icône dans le
	   menu replié (bande de 56 px) et son libellé dans le menu déplié (250 px) */
	/** @type {any[]} */
	const NAV = [
		{ route: '/browse?mode=search', label: 'Recherche avancée', icon: 'search' },
		{ route: '/collection', label: 'Collection', icon: 'collection' },
		{ route: '/statscoll', label: 'Statistiques collection', icon: 'dashboard2' },
		{ route: '/browse', label: 'Extensions', icon: 'etagere' },
		{ route: '/decks', label: 'Deck MTG Top 8', icon: 'trophy' },
		{ route: '/archetypes', label: 'Archétypes', icon: 'top8' },
		{ route: '/mydecks', label: 'Deck perso', icon: 'deck' },
		{ route: '/market', label: 'Marché', icon: 'chart' },
		{ route: '/matches', label: 'Saisir un match', icon: 'rencontre' },
		{ route: '/stats', label: 'Statistiques du joueur', icon: 'dashboard' },
		{ route: '/agent', label: 'Agent IA', icon: 'agent' },
		{ route: '/settings', label: 'Paramètres', icon: 'settings' }
	];

	let menuopen = $state(false); // menu déplié (replié = bande d'icônes)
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

		return () => {
			unsubscribe();
		};
	});

	function onBurger() {
		menuopen = !menuopen;
	}

	const ALL_ROUTES = NAV.map((i) => i.route);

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

<div class="shell" class:menuopen>
	<!-- menu latéral permanent, sans header : replié = bande d'icônes (56 px), déplié = menu
	     complet (250 px). Le bouton ☰ fait partie du menu, à gauche du titre ; le menu pousse
	     le contenu (main.view est décalé), ce n'est pas une modale. Navigation plate : plus de
	     sous-menus imbriqués. -->
	<aside id="sidebar">
		<div class="menu-head">
			<button id="burger" type="button" title={menuopen ? 'Replier le menu' : 'Déplier le menu'} aria-label="Déplier ou replier le menu" onclick={onBurger}>☰</button>
			<h1 class="side-title">
				<img class="logo" src="/assets/logo.svg" alt="" />
				MTG&nbsp;<span>Studio</span>
			</h1>
		</div>
		<GlobalSearch />
		{#each NAV as item (item.route)}
			<a class="side-link" class:active={isActive(item.route)} href={resolve(item.route)} title={item.label} data-sveltekit-preload-code="hover">
				<i class="nav-ic nav-ic-{item.icon}" aria-hidden="true"></i>
				<span class="side-label">{item.label}</span>
			</a>
		{/each}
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
