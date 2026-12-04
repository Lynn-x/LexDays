<script lang="ts">
	// 分点写的今日总结：一条一行、前面一个小圆点。五年视图、周八格、侧栏「今天」共用。
	import { summaryLines } from '../domain/note';

	let { text }: { text: string } = $props();
	const lines = $derived(summaryLines(text));
</script>

{#each lines as l, i (i)}<div class="lp-sum-li" class:is-bullet={l.bullet} class:is-sub={l.sub}><span>{l.text}</span></div>{/each}
