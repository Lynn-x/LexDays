<script lang="ts">
	// 周八格（第 1 格）与周时间轴（第 8 栏）共用的「本周重点」：
	// 1. 已有条目（列表或普通段落行）：单击文字原地改（清空保存即删除，Esc 取消恢复），点序号打开原行，桌面悬停行尾 × 或右键/长按菜单删除；
	// 2. 正常空态：点击直接在纸面原地添加并写进本周周记（栏头右侧另配「打开周记」定位章节）；
	import { tick as nextTick } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { WeeklyNoteState } from '../../data/periodicNotes';
	import type { SectionEntry } from '../../domain/note';
	import { t } from '../../i18n';
	import { icon, longpress, openLine, periodicEntryMenu } from '../shared';

	let { plugin, weekly, weeklyDate, onReload, timeline = false, readonly = false }: {
		plugin: LexDaysPlugin;
		weekly: WeeklyNoteState;
		weeklyDate: string;
		onReload: () => Promise<void> | void;
		timeline?: boolean;
		readonly?: boolean;
	} = $props();

	const NUMS = '①②③④⑤⑥⑦⑧⑨⑩';
	const entryKey = (entry: SectionEntry) => `${entry.line}:${entry.raw}`;

	let editingKey = $state<string | null>(null);
	let editVal = $state('');
	let drafting = $state(false);
	let draftVal = $state('');
	let busy = $state(false);
	let lastPath = '';

	$effect(() => {
		const path = weekly.expectedWeeklyPath;
		if (path !== lastPath) {
			lastPath = path;
			editingKey = null;
			editVal = '';
			drafting = false;
			draftVal = '';
		}
	});

	function focusEl(node: HTMLInputElement) {
		window.setTimeout(() => {
			node.focus();
			node.setSelectionRange(node.value.length, node.value.length);
		}, 0);
	}

	function startEdit(entry: SectionEntry) {
		if (plugin.index.sandboxed || busy) return;
		drafting = false;
		draftVal = '';
		editingKey = entryKey(entry);
		editVal = entry.text;
	}

	function startDraft() {
		if (plugin.index.sandboxed || busy) return;
		editingKey = null;
		editVal = '';
		drafting = true;
		draftVal = '';
	}

	async function toggleEntry(entry: SectionEntry) {
		if (plugin.index.sandboxed || busy) return;
		busy = true;
		try {
			await plugin.actions.changePeriodicEntry('weekly', weekly.expectedWeeklyPath, entry, { checked: !entry.checked });
			await onReload();
		} finally {
			busy = false;
		}
	}

	async function removeEntry(entry: SectionEntry) {
		if (plugin.index.sandboxed || busy) return;
		editingKey = null;
		editVal = '';
		busy = true;
		try {
			await plugin.actions.changePeriodicEntry('weekly', weekly.expectedWeeklyPath, entry, { remove: true });
			await onReload();
		} finally {
			await nextTick();
			busy = false;
		}
	}

	async function commitEdit(entry: SectionEntry, thenNew: boolean) {
		const key = entryKey(entry);
		if (busy || editingKey !== key) return;
		const next = editVal.trim();
		editingKey = null;
		editVal = '';
		if (!next) {
			await removeEntry(entry);
			return;
		}
		if (next === entry.text.trim()) {
			if (thenNew) {
				drafting = true;
				draftVal = '';
			}
			return;
		}
		busy = true;
		let ok = true;
		try {
			ok = await plugin.actions.changePeriodicEntry('weekly', weekly.expectedWeeklyPath, entry, { text: next });
			await onReload();
		} finally {
			if (thenNew && ok) {
				drafting = true;
				draftVal = '';
			}
			await nextTick();
			busy = false;
		}
	}

	async function commitDraft(thenNew: boolean) {
		if (busy || !drafting) return;
		const next = draftVal.trim();
		if (!next) {
			drafting = false;
			draftVal = '';
			return;
		}
		busy = true;
		let ok = false;
		try {
			ok = await plugin.actions.addPeriodicEntry('weekly', weeklyDate, next);
			await onReload();
		} finally {
			drafting = ok && thenNew;
			draftVal = '';
			await nextTick();
			busy = false;
		}
	}

	function onEditKey(e: KeyboardEvent, entry: SectionEntry) {
		if (e.isComposing) return;
		if (e.key === 'Enter') { e.preventDefault(); void commitEdit(entry, true); }
		if (e.key === 'Escape') { e.preventDefault(); editingKey = null; editVal = ''; }
	}

	function onDraftKey(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'Enter') { e.preventDefault(); void commitDraft(true); }
		if (e.key === 'Escape') { e.preventDefault(); drafting = false; draftVal = ''; }
	}
</script>

<div class={timeline ? 'lp-tl2-focus' : 'lp-focus'} role="list">
	{#if readonly}
		{#each weekly.focusEntries as entry, i (entryKey(entry))}
			<div class="lp-focus-item" class:is-done={entry.checked} role="listitem">
				{#if entry.checkbox}
					<input type="checkbox" class="task-list-item-checkbox" checked={entry.checked} disabled aria-label={entry.checked ? t('标为没做完') : t('做完')} />
				{:else}
					<b>{NUMS[i] ?? '·'}</b>
				{/if}
				<span class="lp-focus-tx lp-ink">{entry.text}</span>
			</div>
		{/each}
	{:else if weekly.focusEntries.length > 0}
		{#each weekly.focusEntries as entry, i (entryKey(entry))}
			{@const k = entryKey(entry)}
			<div class="lp-focus-item" class:is-done={entry.checked} class:is-editing={editingKey === k} role="listitem"
				oncontextmenu={(e) => periodicEntryMenu(plugin, weekly.expectedWeeklyPath, entry, e, {
					onToggle: () => void toggleEntry(entry),
					onEdit: () => startEdit(entry),
					onDelete: () => void removeEntry(entry),
				})}
				use:longpress={(pos) => periodicEntryMenu(plugin, weekly.expectedWeeklyPath, entry, pos, {
					onToggle: () => void toggleEntry(entry),
					onEdit: () => startEdit(entry),
					onDelete: () => void removeEntry(entry),
				})}>
				{#if entry.checkbox}
					<input type="checkbox" class="task-list-item-checkbox" checked={entry.checked}
						disabled={busy}
						aria-label={entry.checked ? t('标为没做完') : t('做完')}
						onclick={(e) => { e.preventDefault(); e.stopPropagation(); void toggleEntry(entry); }} />
				{:else}
					<b role="link" tabindex="-1"
						onclick={(e) => { e.stopPropagation(); if (!plugin.index.sandboxed) void openLine(plugin.app, weekly.expectedWeeklyPath, entry.line, e.ctrlKey || e.metaKey); }}
						onkeydown={() => {}}>{NUMS[i] ?? '·'}</b>
				{/if}
				{#if editingKey === k}
					<input class="lp-edit lp-ink" type="text" bind:value={editVal} use:focusEl
						onpointerdown={(e) => e.stopPropagation()}
						onkeydown={(e) => onEditKey(e, entry)}
						onblur={() => void commitEdit(entry, false)} />
				{:else}
					<span class="lp-focus-tx lp-ink" role="textbox" tabindex="0" aria-readonly="false"
						onclick={() => { if (plugin.index.sandboxed) return; if (entry.checked) void openLine(plugin.app, weekly.expectedWeeklyPath, entry.line); else startEdit(entry); }}
						onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); startEdit(entry); } }}>{entry.text}</span>
					{#if !plugin.index.sandboxed}
						<button type="button" class="clickable-icon lp-focus-del" aria-label={t('删除')} use:icon={'x'}
							disabled={busy}
							onpointerdown={(e) => e.stopPropagation()}
							onclick={(e) => { e.preventDefault(); e.stopPropagation(); void removeEntry(entry); }}></button>
					{/if}
				{/if}
			</div>
		{/each}
		{#if drafting}
			<div class="lp-focus-item is-editing">
				<b>{NUMS[weekly.focusEntries.length] ?? '·'}</b>
				<input class="lp-edit lp-ink" type="text" bind:value={draftVal} placeholder={t('本周重点')} use:focusEl
					onpointerdown={(e) => e.stopPropagation()}
					onkeydown={onDraftKey}
					onblur={() => void commitDraft(false)} />
			</div>
		{:else}
			<div class="lp-add" role="button" tabindex="0"
				onclick={startDraft}
				onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); startDraft(); } }}>
				<span use:icon={'plus'}></span>{t('添加本周重点')}
			</div>
		{/if}
	{:else}
		{#if drafting}
			<div class="lp-focus-item is-editing">
				<b>{NUMS[0]}</b>
				<input class="lp-edit lp-ink" type="text" bind:value={draftVal} placeholder={t('本周重点')} use:focusEl
					onpointerdown={(e) => e.stopPropagation()}
					onkeydown={onDraftKey}
					onblur={() => void commitDraft(false)} />
			</div>
		{:else}
			<div class="lp-empty is-action lp-focus-empty" role="button" tabindex="0"
				onclick={startDraft}
				onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); startDraft(); } }}>
				<span class="lp-lead" aria-hidden="true" use:icon={'plus'}></span>
				<span>{t('添加本周重点，写进周记')}</span>
			</div>
		{/if}
	{/if}
</div>
