<script>
	/* eslint-disable svelte/no-navigation-without-resolve -- le lien Scryfall est externe (https://scryfall.com) */
	/* CardInfo — popup fiche carte (édition, prix prices.db, ajout collection, sparkline,
	   métadonnées, oracle, tags, cartes similaires). Portage de js/views/cardinfo.js showCardInfo. */
	import { get } from 'svelte/store';
	import { SvelteSet } from 'svelte/reactivity';
	import { norm, eur, CONDS, COND_LABEL, LANGS, frDate } from '#lib/model/util.js';
	import { deriveTags, getCustomTags, addCustomTag, removeCustomTag, similarQuery, similarityLabels } from '#lib/model/cards.js';
	import { sfPrints, sfSetPrints, sfCardByName, sfSearch, sfCache } from '#lib/scryfall/index.js';
	import { loadLastPrices, dbPrices, dbFoil, lastPoint } from '#lib/stores/prices.js';
	import { collQtyNames, collQtyPairs, collEntriesOf, collAdd } from '#lib/api/collection.js';
	import { price } from '#lib/api/prices.js';
	import { tags, saveTags } from '#lib/stores/state.js';
	import { showCardInfo, closeCardInfo } from '#lib/stores/cardinfo.js';
	import CardThumb from './CardThumb.svelte';
	import LangFlag from './LangFlag.svelte';
	import RarityDot from './RarityDot.svelte';
	import Sparkline from './Sparkline.svelte';

	let { name, ctx = {}, onadded = null } = $props();

	let loading = $state(true);
	let notFound = $state(false);
	let prints = $state([]);
	let cur = $state(null);
	let langList = $state(['en']);
	let qSet = $state(0);
	let qAll = $state(0);
	let mine = $state([]);
	let cpN = $state(null);
	let cpF = $state(null);
	let foilOk = $state(false);
	let sparkSeries = $state([]);
	let sparkError = $state('');
	let sims = $state([]);
	let simWhy = $state([]);
	let simHasMore = $state(false);
	let simLoading = $state(false);
	let langOpen = $state(false);
	let newTag = $state('');
	let selSet = $state(null); // édition choisie dans le dropdown (prioritaire sur ctx.set)
	let selCn = $state(null); // n° de carte choisi (une même édition peut avoir plusieurs impressions)

	/* état du formulaire d'ajout, conservé quand on change d'édition */
	const form = $state({ lang: null, cond: 'NM', foil: false, signed: false, qty: 1, tags: [] });
	let simPage = 1;
	let simSeen = new SvelteSet();

	async function loadSpark(c) {
		sparkError = '';
		if (!c.id) {
			sparkSeries = [];
			sparkError = 'Historique indisponible.';
			return;
		}
		let j;
		try {
			j = await price({ sfid: c.id });
		} catch {
			j = null;
		}
		if (!j) {
			sparkSeries = [];
			sparkError = 'prices.db absent : exécutez price_seed.py pour activer le marché.';
			return;
		}
		const series = [];
		if (j.normal && j.normal.length) series.push({ label: 'Normal', pts: j.normal });
		if (j.foil && j.foil.length) series.push({ label: 'Foil', color: '#e0b84d', pts: j.foil });
		sparkSeries = series;
		if (!series.length) sparkError = 'Aucun historique de prix pour cette impression (prices.db).';
	}

	async function loadSims(append) {
		if (!cur) return;
		if (!append) {
			simPage = 1;
			simSeen = new SvelteSet();
			sims = [];
		}
		simLoading = true;
		try {
			const j = await sfSearch(similarQuery(cur), simPage);
			const fresh = (j.data || []).filter((x) => {
				const k = norm(x.name);
				if (k === norm(name) || simSeen.has(k)) return false;
				simSeen.add(k);
				return true;
			});
			sims = append ? [...sims, ...fresh] : fresh;
			if (!append) simWhy = similarityLabels(cur);
			simPage++;
			simHasMore = !!j.has_more;
		} catch {
			if (!append) sims = [];
		} finally {
			simLoading = false;
		}
	}

	async function render() {
		loading = true;
		notFound = false;
		try {
			try {
				prints = await sfPrints(name);
			} catch {
				prints = [];
			}
			let c = null;
			const wantSet = selSet || ctx.set; // l'édition choisie dans le dropdown prime sur ctx.set
			const wantCn = selSet ? selCn : ctx.cn; // idem pour le n° : une même édition peut avoir plusieurs impressions
			// matching set insensible à la casse (collection en MAJUSCULES, Scryfall en minuscules)
			if (wantSet) {
				const ws = String(wantSet).toUpperCase();
				c =
					prints.find((p) => String(p.set).toUpperCase() === ws && (!wantCn || String(p.cn) === String(wantCn))) ||
					prints.find((p) => String(p.set).toUpperCase() === ws) ||
					null;
			}
			// repli : ctx.sfid (fourni par la collection) = l'impression exacte possédée —
			// JAMAIS prioritaire sur selSet (sinon le dropdown ne fonctionnerait plus)
			if (!c && ctx.sfid) c = prints.find((p) => p.id === ctx.sfid) || null;
			if (!c && prints.length) c = prints[0];
			if (!c) {
				try {
					c = sfCache[norm(name)] || (await sfCardByName(name));
				} catch {
					c = null;
				}
			}
			if (!c) {
				notFound = true;
				loading = false;
				return;
			}
			if (!prints.length)
				prints = [{ name: c.name, set: c.set, set_name: c.set_name, released_at: c.released_at, lang: c.lang, id: c.id, image: c.image || null, image_lg: c.image_lg || null }];
			cur = c;
			loading = false; // 1er rendu immédiat (comme le vanilla : la fiche avant spark/sims)
			await loadCardData(c);
		} catch {
			loading = false;
		}
	}

	/* données liées à l'édition courante : langues, prix (map lazy ~2,5 Mo, ne bloque pas
	   le 1er rendu), quantités collection, sparkline, similaires — au fil de l'eau */
	async function loadCardData(c) {
		const k = norm(name);
		/* printings de l'édition courante, toutes langues */
		let pool = prints.filter((p) => p.set === c.set);
		try {
			const sp = await sfSetPrints(name, c.set);
			if (sp.length && cur === c) pool = sp;
		} catch {
			/* garde pool */
		}
		if (cur !== c) return;
		let langs = [...new Set(pool.filter((x) => x.set === c.set).map((x) => x.lang).filter(Boolean))];
		if (!langs.length) langs = [...new Set(pool.map((x) => x.lang).filter(Boolean))];
		if (!langs.length) langs = [...new Set(prints.map((x) => x.lang).filter(Boolean))];
		if (!langs.length) langs = ['en'];
		langList = langs;
		form.lang = langList.includes(form.lang) ? form.lang : langList.includes('en') ? 'en' : langList[0];

		try {
			await loadLastPrices(); // prix prices.db à la demande (jamais au boot)
		} catch {
			/* hors serveur : pas de prix */
		}
		if (cur !== c) return;
		let cp = c.id ? dbPrices(c.id) : null;
		if (!cp) {
			const other = prints.find((p) => p.id && dbPrices(p.id));
			if (other) cp = dbPrices(other.id);
		}
		cpN = cp ? (cp[0] ?? cp[1]) : null;
		cpF = cp ? cp[1] : null;
		foilOk = (c.finishes || []).includes('foil') || (c.id && dbFoil(c.id) != null);

		// qSet porte sur l'impression courante (set + n°) : SOS 80 et SOS 324 sont deux impressions distinctes
		const qp = await collQtyPairs([{ name, set: c.set, cn: c.cn }]);
		if (cur !== c) return;
		qSet = qp[0] || 0;
		qAll = (await collQtyNames([name])).get(k) || 0;
		mine = (await collEntriesOf(name, c.set, c.cn)).entries;

		await loadSpark(c);
		await loadSims(false);
	}

	async function onSetChange(e) {
		const p = prints.find((x) => x.id === e.currentTarget.value); // une option = une impression (id Scryfall)
		if (!p) return;
		selSet = p.set; // mémorisé : render() ne retombe pas sur ctx.set / prints[0]
		selCn = p.cn ?? null; // idem pour le n° de carte
		cur = p;
		loading = true;
		await render();
	}

	async function onAdd() {
		if (!cur) return;
		const foil = !foilDisabled && form.foil;
		await collAdd({
			name: cur.name,
			set: cur.set,
			cn: cur.cn,
			foil,
			signed: form.signed,
			qty: +form.qty || 1,
			cond: form.cond,
			lang: form.lang,
			tags: form.tags
		});
		onadded?.(cur.name, cur.set);
		closeCardInfo();
	}

	function onNewTag() {
		const n = window.prompt('Nom du tag ?');
		if (n) {
			const v = [...new Set([...get(tags), n])];
			saveTags(v);
			form.tags = [...form.tags, n];
		}
	}

	function onNewTagKey(e) {
		if (e.key === 'Enter' && e.target.value.trim()) {
			addCustomTag(name, e.target.value.trim());
			newTag = '';
			render();
		}
	}

	const foilDisabled = $derived(!foilOk);
	const autoTags = $derived(cur ? deriveTags(cur) : []);
	const customTags = $derived(getCustomTags(name));
	const lp = $derived(get(lastPoint));

	/* options du dropdown d'édition : une par impression (édition + n°), triées par édition puis n° */
	const printOpts = $derived(
		prints
			.slice()
			.sort(
				(a, b) =>
					String(a.set_name || a.set).localeCompare(String(b.set_name || b.set), 'fr') ||
					String(a.cn ?? '').localeCompare(String(b.cn ?? ''), 'fr', { numeric: true })
			)
	);
	/* set|n° présents sur plusieurs impressions (langues) -> on affiche aussi la langue */
	const cnDup = $derived.by(() => {
		const m = new Map();
		for (const p of prints) {
			const k = p.set + '|' + (p.cn ?? '');
			m.set(k, (m.get(k) || 0) + 1);
		}
		return m;
	});

	$effect(() => {
		name;
		ctx;
		selSet = null; selCn = null; // nouvelle carte : le dropdown repart de ctx.set
		render();
	});
</script>

{#if loading}
	<p class="hint">Chargement…</p>
{:else if notFound}
	<p class="hint">Carte introuvable sur Scryfall.</p>
{:else if cur}
	<div class="cp-top">
		<div class="cp-left">
			<div class="cp-imgwrap">
				{#if cur.id}
					<CardThumb sfid={cur.id} size="large" alt={cur.name} />
				{:else if cur.image}
					<img src={cur.image} alt={cur.name} />
				{/if}
				<span class="qtyb cp-qset" title="{qSet} de cette impression (édition + n°) dans la collection">×{qSet}</span>
				<span class="qtyb cp-qall" title="{qAll} toutes éditions confondues dans la collection"><i class="ic ic-couche" aria-hidden="true"></i>×{qAll}</span>
			</div>
			<span class="selwrap cp-setwrap"><i class="ic ic-etagere sel-ic" aria-hidden="true"></i><select class="cp-set" title="Toutes les impressions de cette carte (édition + n° de carte)" value={cur.id} onchange={onSetChange}>
				{#each printOpts as p (p.id)}
					<option value={p.id}>{p.set_name || p.set}{#if p.cn != null}&nbsp;— n° {p.cn}{/if}{#if (cnDup.get(p.set + '|' + (p.cn ?? '')) || 0) > 1}&nbsp;({String(p.lang || '').toUpperCase()}){/if}</option>
				{/each}
			</select></span>
		</div>
		<div class="cp-right">
			<h2 style="margin-bottom:2px">
				<RarityDot rarity={cur.rarity} type_line={cur.type_line} />{cur.name}{#if cur.printed_name && cur.printed_name !== cur.name}&nbsp;<span class="hint">({cur.printed_name})</span>{/if}
			</h2>
			<p class="hint">
				Édition : <b>{cur.set_name || ''}</b> <span class="pill">{String(cur.set || '').toUpperCase()}</span>{#if cur.released_at}&nbsp;<span class="pill">sortie : {frDate(cur.released_at)}</span>{/if}{#if cur.cn != null}&nbsp;<span class="pill">n° {cur.cn}</span>{/if}
			</p>
			<p style="margin:6px 0">
				<b><i class="ic ic-chart" aria-hidden="true"></i>Prix :</b>
				<span class="price" style="color:var(--warn);font-weight:700">{cpN != null ? eur(cpN) : '—'}</span>{#if cpF != null}&nbsp;· foil <b style="color:var(--warn)">{eur(cpF)}</b>{:else}&nbsp;· <span class="hint">pas de prix foil</span>{/if}
				<span class="pill">Cardmarket via prices.db{#if lp}&nbsp;au {frDate(lp)}{/if}</span>
			</p>
			<p class="hint">Langues dispo : <span style="display:inline-flex;gap:4px;vertical-align:middle">{#each langList as l (l)}<LangFlag code={l} />{/each}</span></p>
			<div class="hint">
				Dans collection ({String(cur.set || '').toUpperCase()}) :
				{#if mine.length}
					{#each mine as e (e.id)}
						<div class="pillrow"><b>{e.qty}×</b><LangFlag code={e.lang} /><span class="pill infopill cond-{e.cond || 'NM'}" title="État : {COND_LABEL[e.cond] || e.cond || 'NM'}">{e.cond || 'NM'}</span>{#if e.foil}<span class="pill infopill icpill" title="Foil"><i class="ic ic-foil"></i></span>{/if}{#if e.signed}<span class="pill infopill icpill" title="Signée"><i class="ic ic-signed"></i></span>{/if}</div>
					{/each}
				{:else}—{/if}
			</div>
			<div class="cp-add">
				<h4 class="sub" style="margin-top:0"><i class="ic ic-collection" aria-hidden="true"></i>Ajouter à ma collection</h4>
				<div class="row" style="flex-wrap:wrap;gap:10px">
					<label class="row" style="gap:6px"><b>Langue :</b>
						<div class="langdd">
							<button type="button" class="btn ghost langdd-btn" title="Langues disponibles pour cette carte dans cette édition" onclick={() => (langOpen = !langOpen)}>
								<span>{LANGS[form.lang] || form.lang}</span><LangFlag code={form.lang} />
							</button>
							{#if langOpen}
								<div class="langdd-list">
									{#each langList as lg (lg)}
										<button type="button" class="langdd-item" onclick={() => { form.lang = lg; langOpen = false; }}>
											<span>{LANGS[lg] || lg}</span><LangFlag code={lg} />
										</button>
									{/each}
								</div>
							{/if}
						</div>
					</label>
					<label class="row" style="gap:6px"><b>État :</b>
						<select value={form.cond} onchange={(e) => (form.cond = e.currentTarget.value)}>
							{#each CONDS as [v, l] (v)}
								<option value={v}>{v} — {l}</option>
							{/each}
						</select>
					</label>
					<label class="row" style="gap:6px" title={foilOk ? 'Cette impression existe en foil' : "Cette impression n'existe pas en foil"}>
						<input type="checkbox" disabled={foilDisabled} bind:checked={form.foil} /> Foil
					</label>
					<label class="row" style="gap:6px"><input type="checkbox" bind:checked={form.signed} /> Signée</label>
					<label class="row" style="gap:6px"><b>Qté :</b> <input type="number" bind:value={form.qty} min="1" max="99" style="width:70px" /></label>
				</div>
				<div class="row" style="flex-wrap:wrap;gap:10px;margin-top:10px;align-items:flex-start">
					<label><b>Sélection tag :</b><br />
						<select multiple size={Math.min(6, Math.max(3, $tags.length))} style="min-width:180px" bind:value={form.tags}>
							{#each $tags as t (t)}
								<option value={t}>{t}</option>
							{/each}
						</select>
					</label>
					<button class="btn ghost" type="button" onclick={onNewTag}><i class="ic ic-tag" aria-hidden="true"></i> tag</button>
					<button class="btn" type="button" onclick={onAdd}><i class="ic ic-plus" aria-hidden="true"></i>Ajouter</button>
				</div>
			</div>
		</div>
	</div>

	<div class="cp-spark">
		<b class="hint">Sparkline d'évolution des prix de la carte (édition {String(cur.set || '').toUpperCase()})</b>
		<div style="margin-top:4px">
			{#if sparkError}<p class="hint">{sparkError}</p>{:else if sparkSeries.length}<Sparkline series={sparkSeries} />{:else}<p class="hint">Chargement…</p>{/if}
		</div>
	</div>

	<div class="cp-mid">
		<div>
			<h4 class="sub"><i class="ic ic-listing" aria-hidden="true"></i>Métadonnées de la carte</h4>
			<p class="hint">{cur.type_line || ''} · mv {cur.mv ?? '—'} · {cur.rarity || ''}{#if cur.artist}&nbsp;· {cur.artist}{/if}{#if cur.reserved}&nbsp;· <b>Reserve List</b>{/if}</p>
			<div>{#each autoTags as t (t)}<span class="tag auto">{t}</span>{/each}{#if !autoTags.length}<span class="hint">—</span>{/if}</div>
			<div>
				{#each customTags as t (t)}<button type="button" class="tag custom" onclick={() => { removeCustomTag(name, t); render(); }}>{t} ✕</button>{/each}
				<span class="inwrap"><i class="ic ic-tag in-ic" aria-hidden="true"></i><input type="text" bind:value={newTag} placeholder="tag perso…" style="min-width:120px;padding:4px 8px 4px 28px" onkeydown={onNewTagKey} /></span>
			</div>
		</div>
		<div>
			<h4 class="sub"><i class="ic ic-card" aria-hidden="true"></i>Texte Oracle</h4>
			<p class="hint" style="white-space:pre-wrap">{cur.oracle || ''}</p>
			{#if cur.scryfall_uri}<p style="margin-top:6px"><a href={cur.scryfall_uri} target="_blank" rel="noreferrer" style="color:var(--accent)"><img class="img-scryfall" src="/assets/icons/scryfall.svg" alt="" />Lien Scryfall</a></p>{/if}
		</div>
	</div>

	<h4 class="sub">Cartes ressemblantes</h4>
	<div>
		{#if simLoading && !sims.length}<p class="hint">Recherche en cours…</p>
		{:else if !sims.length && !simLoading}<p class="hint">Recherche indisponible.</p>
		{:else}
			{#if simWhy.length}<p class="hint">Critères : {#each simWhy as w (w)}<span class="tag auto">{w}</span>{/each}</p>{/if}
			<div class="row" style="flex-wrap:wrap;gap:10px">
				{#each sims as x (x.id)}
					<button type="button" class="cardtile" style="width:110px;cursor:pointer" onclick={() => showCardInfo(x.name, x.set ? { set: x.set } : undefined)}>
						{#if x.id}<CardThumb sfid={x.id} size="normal" alt={x.name} style="width:100%;aspect-ratio:488/680;object-fit:cover" />{:else if x.image_uris?.normal}<img src={x.image_uris.normal} alt={x.name} loading="lazy" style="width:100%;aspect-ratio:488/680;object-fit:cover" />{/if}
						<div class="info" style="font-size:11px">{x.name}</div>
					</button>
				{/each}
			</div>
		{/if}
		<div style="margin-top:8px">{#if simHasMore}<button class="btn ghost" type="button" onclick={() => loadSims(true)}><i class="ic ic-plus" aria-hidden="true"></i>Charger plus</button>{/if}</div>
	</div>
{/if}
