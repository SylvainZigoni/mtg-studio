<script>
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';

	onMount(() => {
		goto(resolve('/collection'), { replaceState: true });
	});
</script>

<p class="hint">Chargement…</p>
