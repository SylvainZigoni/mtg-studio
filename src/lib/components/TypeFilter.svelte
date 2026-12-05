<script>
	/* TypeFilter — multiselect des types de carte (TYPES_LIST), partagé collection / browse.
	   La liste .opts reste dans le DOM ; c'est la classe .open qui l'affiche (css .multisel). */
	import { TYPES_LIST } from '#lib/model/util.js';

	let { types = [], onChange } = $props();

	let open = $state(false);

	function toggle(t) {
		onChange(types.includes(t) ? types.filter((x) => x !== t) : [...types, t]);
	}
</script>

<div class="multisel" class:open>
	<button class="btn ghost" type="button" style="padding:6px 10px" onclick={(e) => { e.stopPropagation(); open = !open; }}>
		Type : {types.length || 'tous'} ▾
	</button>
	<div class="opts">
		{#each TYPES_LIST as t (t)}
			<label><input type="checkbox" checked={types.includes(t)} onchange={() => toggle(t)} /> {t}</label>
		{/each}
	</div>
</div>
