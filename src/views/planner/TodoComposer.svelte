<script lang="ts">
	import { untrack } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import { todayYmd, weekStart } from '../../domain/dates';
	import { shortcutDate, type TodoShortcut } from '../../stores/todo';
	import { t } from '../../i18n';
	import { pickProject } from '../shared';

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
	let project = $state<{ name: string; create: boolean }>();
	let text = $state('');
	let saving = $state(false);
	let input: HTMLInputElement;

	async function save() {
		if (saving || !text.trim()) { input?.focus(); return; }
		saving = true;
		try {
			const today = todayYmd();
			const base = mode === 'month' && choice === 'week' ? today : anchor;
			const ok = inbox ? await plugin.actions.addInboxTask(text.trim())
				: await plugin.actions.addTask(shortcutDate(choice, base, plugin.settings.weekStart, today), text.trim(), { project });
			if (ok) text = '';
		} finally { saving = false; input?.focus(); }
	}
</script>

<form class="lp-tdo-composer" onsubmit={(e) => { e.preventDefault(); void save(); }}>
	<button type="submit" class="lp-tdo-plus" aria-label={t('添加待办')} disabled={saving}>+</button>
	<input type="text" bind:this={input} placeholder={label} aria-label={label} bind:value={text} readonly={saving}
		onkeydown={(e) => { if (e.isComposing && e.key === 'Enter') e.preventDefault(); }} />
	{#if !inbox}
		<div class="lp-tdo-options">
			{#each options as option (option.key)}
				<button type="button" aria-pressed={choice === option.key} onclick={() => { choice = option.key; input?.focus(); }}>{option.label}</button>
			{/each}
			<button type="button" class="lp-tdo-pick" onclick={() => pickProject(plugin, (name, create) => {
				project = name ? { name, create } : undefined;
				input?.focus();
			})}>○ {project?.name ?? t('项目')}</button>
		</div>
	{/if}
</form>
