<script lang="ts">
	// 父待办下面原地展开的子待办：一条一行，按笔记里的顺序和缩进层次排；
	// 点复选框勾选，双击改字，悬停出删除；右键「添加子任务」时末尾出输入框，回车写入后接着写下一条，Esc 收起。
	import type LexDaysPlugin from '../main';
	import type { Task } from '../data/index';
	import type { SubTask } from '../domain/note';
	import { t } from '../i18n';
	import { icon } from './shared';
	import { isSubAdding, stopSubAdd, takeDraft, type SubScope } from './subState';

	let { plugin, task, scope }: { plugin: LexDaysPlugin; task: Task; scope: SubScope } = $props();

	const rows = $derived(task.subtasks ?? []);
	const adding = $derived(isSubAdding(scope, task));

	let draft = $state('');
	let busy = $state(false);
	let editLine = $state<number | null>(null);
	let editValue = $state('');

	function focusEl(node: HTMLInputElement) {
		node.focus();
		node.setSelectionRange(node.value.length, node.value.length);
	}

	async function guard(fn: () => Promise<boolean>) {
		if (busy) return;
		busy = true;
		try { await fn(); } finally { busy = false; }
	}

	async function commitDraft(close: boolean) {
		// 上一条还在写：原样留着输入框和字，不清空、不收起（N1：连续回车不丢字）
		const v = takeDraft(draft, busy);
		if (v === null) return;
		draft = '';
		if (close) stopSubAdd(scope, task);
		if (v) await guard(() => plugin.actions.addSubtask(task, v));
	}

	function draftKeydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'Enter') { e.preventDefault(); void commitDraft(false); }
		if (e.key === 'Escape') { e.preventDefault(); draft = ''; stopSubAdd(scope, task); }
	}

	function startEdit(row: SubTask) {
		editLine = row.line;
		editValue = row.text;
	}

	async function commitEdit(row: SubTask) {
		if (editLine !== row.line || takeDraft(editValue, busy) === null) return;
		const v = editValue.trim();
		editLine = null;
		if (v && v !== row.text) await guard(() => plugin.actions.editSubItem(task, row, v));
	}

	function editKeydown(e: KeyboardEvent, row: SubTask) {
		if (e.isComposing) return;
		if (e.key === 'Enter') { e.preventDefault(); void commitEdit(row); }
		if (e.key === 'Escape') { e.preventDefault(); editLine = null; }
	}
</script>

<div class="lp-sub" role="list" onpointerdown={(e) => e.stopPropagation()}>
	{#each rows as row (row.line)}
		<div class="lp-sub-row" class:is-done={row.checked} style:--lp-sub-depth={row.depth} role="listitem">
			<input type="checkbox" class="task-list-item-checkbox lp-sub-box" checked={row.checked} disabled={busy}
				aria-label={row.checked ? t('标为没做完') : t('做完')}
				onclick={(e) => { e.preventDefault(); void guard(() => plugin.actions.toggleSubtask(task, row)); }} />
			{#if editLine === row.line}
				<input class="lp-edit lp-ink" type="text" bind:value={editValue} use:focusEl
					onkeydown={(e) => editKeydown(e, row)} onblur={() => void commitEdit(row)} />
			{:else}
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<span class="lp-sub-tx lp-ink" ondblclick={(e) => { e.preventDefault(); startEdit(row); }}>{row.text}</span>
				<span class="lp-sub-del clickable-icon" role="button" tabindex="0" aria-label={t('删除')} use:icon={'x'}
					onclick={() => void guard(() => plugin.actions.deleteSubItem(task, row))}
					onkeydown={(e) => e.key === 'Enter' && void guard(() => plugin.actions.deleteSubItem(task, row))}></span>
			{/if}
		</div>
	{/each}
	{#if adding}
		<div class="lp-sub-row is-new">
			<input type="checkbox" class="task-list-item-checkbox lp-sub-box" disabled aria-hidden="true" tabindex="-1" />
			<input class="lp-edit lp-ink" type="text" bind:value={draft} use:focusEl placeholder={t('子任务')} aria-label={t('添加子任务')}
				onkeydown={draftKeydown} onblur={() => void commitDraft(true)} />
		</div>
	{/if}
</div>
