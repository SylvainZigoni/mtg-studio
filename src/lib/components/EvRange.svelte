<script>
	/* EvRange — frise de dates à 2 curseurs + 2 date pickers synchronisés.
	   Portage de evRangeHTML/wireEvRange (js/ui.js). Valeurs en ordinaux de jours. */
	import { frDate } from '#lib/model/util.js';

	let { min, max, from = $bindable(), to = $bindable(), oncommit } = $props();

	const isoOf = (o) => new Date((o - 719163) * 86400000).toISOString().slice(0, 10);
	const ordOf = (iso) => {
		const p = String(iso).split('-').map(Number);
		return Math.floor(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000) + 719163;
	};

	let rt = null;
	const commit = () => {
		clearTimeout(rt);
		rt = setTimeout(() => oncommit?.(from, to), 250);
	};
	const onRange = () => {
		if (from > to) from = to;
		if (to < from) to = from;
		commit();
	};
	function onDfrom(e) {
		if (e.currentTarget.value) {
			from = Math.max(min, Math.min(max, ordOf(e.currentTarget.value)));
			onRange();
		}
	}
	function onDto(e) {
		if (e.currentTarget.value) {
			to = Math.max(min, Math.min(max, ordOf(e.currentTarget.value)));
			onRange();
		}
	}
</script>

<div class="row" style="margin-top:12px">
	<span class="hint">Date :</span>
	<div class="evrange">
		<div class="ev-track"><div class="ev-fill" style="left:{((from - min) / (max - min || 1)) * 100}%;right:{100 - ((to - min) / (max - min || 1)) * 100}%"></div></div>
		<input type="range" min={min} max={max} step="1" value={from == null ? min : from} oninput={(e) => { from = +e.currentTarget.value; onRange(); }} />
		<input type="range" min={min} max={max} step="1" value={to == null ? max : to} oninput={(e) => { to = +e.currentTarget.value; onRange(); }} />
		<div class="ev-labs"><span>{frDate(isoOf(from))}</span><span>{frDate(isoOf(to))}</span></div>
	</div>
	<input type="date" min={isoOf(min)} max={isoOf(max)} value={isoOf(from)} onchange={onDfrom} title="Date de début (calendrier)" />
	<span class="hint">→</span>
	<input type="date" min={isoOf(min)} max={isoOf(max)} value={isoOf(to)} onchange={onDto} title="Date de fin (calendrier)" />
</div>
