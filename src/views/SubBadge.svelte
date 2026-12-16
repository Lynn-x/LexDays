<script lang="ts">
	// 待办标题后的子任务微标：写「完成数/总数」。
	// 鼠标停住由 Obsidian 按 aria-label 出提示（就是子行预览，只这一个提示）；给了 onToggle 时点一下原地展开/收起。
	import type { Task } from '../data/index';
	import { t } from '../i18n';

	let { task, open = false, onToggle }: { task: Task; open?: boolean; onToggle?: () => void } = $props();

	const subtasks = $derived(task.subtasks ?? []);
	const done = $derived(subtasks.filter((s) => s.checked).length);
	const preview = $derived([
		t('子任务 {d}/{n}', { d: done, n: subtasks.length }),
		...subtasks.slice(0, 8).map((s) => `${s.checked ? '☑' : '☐'} ${s.text}`),
	].join('\n'));
</script>

{#snippet mark()}
	<span class="lp-sub-n">{done}/{subtasks.length}</span>
{/snippet}

{#if subtasks.length}
	{#if onToggle}
		{@const toggle = onToggle}
		<span class="lp-sub-badge is-clickable" class:is-all={done === subtasks.length} class:is-open={open}
			role="button" tabindex="0" aria-label={preview} aria-expanded={open}
			onpointerdown={(e) => e.stopPropagation()}
			onclick={(e) => { e.stopPropagation(); toggle(); }}
			onkeydown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); toggle(); } }}>{@render mark()}</span>
	{:else}
		<span class="lp-sub-badge" class:is-all={done === subtasks.length} role="img" aria-label={preview}>{@render mark()}</span>
	{/if}
{/if}
