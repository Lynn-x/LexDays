<script lang="ts">
	import { untrack } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { Project } from '../../data/projects';
	import { todayYmd, weekStart } from '../../domain/dates';
	import { shortcutDate, type TodoShortcut } from '../../stores/todo';
	import { t } from '../../i18n';
	import { pickProject } from '../shared';
	import { subParent } from '../subState';

	let { plugin, mode, anchor, inbox = false }: { plugin: LexDaysPlugin; mode: 'week' | 'month'; anchor: string; inbox?: boolean } = $props();
	const label = $derived(inbox ? t('随手放进收集箱…') : mode === 'week' ? t('添加本周待办…') : t('添加本月待办…'));
	const options = $derived<{ key: TodoShortcut; label: string }[]>([
		{ key: 'today', label: t('今天') },
		...(mode === 'week' ? [{ key: 'tomorrow' as const, label: t('明天') }] : []),
		{ key: 'week', label: t('本周') },
		...(mode === 'month' ? [{ key: 'month' as const, label: t('本月') }] : []),
	]);
	let choice = $state<TodoShortcut>(untrack(() => mode === 'month' ? 'month'
		: weekStart(anchor, plugin.settings.weekStart) === weekStart(todayYmd(), plugin.settings.weekStart) ? 'today' : 'week'));
	let project = $state.raw<Project | { name: string; create: boolean }>();
	let text = $state('');
	let saving = $state(false);
	let input: HTMLInputElement;
	/** 刚从这里加的那条（按 Tab 写成它的子待办）；sub＝子待办模式 */
	let last = $state<{ date: string; text: string } | null>(null);
	let sub = $state(false);

	function keydown(e: KeyboardEvent) {
		if (e.isComposing) { if (e.key === 'Enter') e.preventDefault(); return; }
		if (e.key === 'Tab' && !e.shiftKey && !sub && last) { e.preventDefault(); sub = true; }
		else if (e.key === 'Tab' && e.shiftKey && sub) { e.preventDefault(); sub = false; }
		else if (e.key === 'Backspace' && sub && !text) { e.preventDefault(); sub = false; }
	}

	async function save() {
		if (saving || !text.trim()) { input?.focus(); return; }
		saving = true;
		try {
			const parent = sub && last ? subParent(plugin.index.tasksOn(last.date), last.text) : null;
			if (parent) {
				if (await plugin.actions.addSubtask(parent, text.trim())) text = '';
				return;
			}
			sub = false;
			const today = todayYmd();
			const base = mode === 'month' && choice === 'week' ? today : anchor;
			const date = shortcutDate(choice, base, plugin.settings.weekStart, today);
			const ok = inbox ? await plugin.actions.addInboxTask(text.trim())
				: await plugin.actions.addTask(date, text.trim(), { project });
			if (ok) {
				last = inbox ? null : { date, text: text.trim() };
				text = '';
			}
		} finally { saving = false; input?.focus(); }
	}
</script>

<form class="lp-tdo-composer" class:is-sub={sub} onsubmit={(e) => { e.preventDefault(); void save(); }}>
	<button type="submit" class="lp-tdo-plus" aria-label={t('添加待办')} disabled={saving}>+</button>
	<input type="text" bind:this={input} placeholder={sub ? t('子任务') : label} aria-label={sub ? t('添加子任务') : label} bind:value={text} readonly={saving}
		onkeydown={keydown} />
	{#if !inbox}
		<div class="lp-tdo-options">
			{#each options as option (option.key)}
				<button type="button" aria-pressed={choice === option.key} onclick={() => { choice = option.key; input?.focus(); }}>{option.label}</button>
			{/each}
			<button type="button" class="lp-tdo-pick" onclick={() => pickProject(plugin, (target, create) => {
				project = typeof target === 'string' ? { name: target, create } : target ?? undefined;
				input?.focus();
			})}>○ {project?.name ?? t('项目')}</button>
		</div>
	{/if}
</form>
