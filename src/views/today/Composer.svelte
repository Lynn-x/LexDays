<script lang="ts">
	// 侧栏底部常驻输入框（native_views.composer）：回车保存、Shift+回车换行；
	// 右上角五个表情直连今天日记属性「心情」（点一下即写/再点清掉，无提示；本次写速记动过心情才顺带把表情写进速记前缀）；
	// 「#」加标签（敲 # 或点「#」弹出分类和全库标签联想），「记成待办」写进「## 待办」，「记成今日总结」写进「## 今日总结」。
	import { onMount } from 'svelte';
	import { Platform } from 'obsidian';
	import type LexDaysPlugin from '../../main';
	import type { SummaryDraft } from '../../data/actions';
	import { t } from '../../i18n';
	import { icon } from '../shared';
	import { todayYmd } from '../../domain/dates';
	import { MOODS } from '../../domain/mood';
	import { extractPendingNewProjects, projectSuggest } from '../project/linkSuggest';
	import { openTagSuggest, tagSuggest } from './tagSuggest';
	import type { ComposerPreview } from '../TodayView';

	let { plugin, mood: dayMood = undefined, onSaved, mode = $bindable<'memo' | 'task' | 'summary'>('memo') }: {
		plugin: LexDaysPlugin;
		mood?: number;
		onSaved?: () => void;
		mode?: 'memo' | 'task' | 'summary';
	} = $props();

	let text = $state('');
	/** 新手引导摆给人看的样子：哪个按钮亮着、框里写着什么。只换显示，不动真正的输入和模式，也不保存。 */
	let preview = $state<ComposerPreview | null>(null);
	export function showPreview(next: ComposerPreview | null): void { preview = next; }
	const shownMode = $derived(preview?.mode ?? mode);
	let pendingNewProjects = new Set<string>();
	/** 记成什么：快速笔记（默认）/ 待办 / 今日总结，三选一 */
	const asTask = $derived(mode === 'task');

	let moodTick = $state(0);
	let summaryOriginal = $state.raw<SummaryDraft | null>(null);
	const unavailable = $derived.by(() => {
		void moodTick;
		return plugin.index.dayUnreadable(mode === 'summary' && summaryOriginal ? summaryOriginal.date : todayYmd());
	});
	onMount(() => plugin.onRefresh(() => { moodTick++; }));

	const syncedMood = $derived.by(() => {
		void moodTick;
		return dayMood !== undefined ? dayMood : plugin.index.dayInfo(todayYmd())?.mood;
	});
	// 点表情后立即更新高亮，索引刷新后回到真实值
	let optimisticMood = $state<number | null | undefined>(undefined);
	const activeMood = $derived(optimisticMood === undefined ? syncedMood : (optimisticMood ?? undefined));
	/** 本次输入期间是否动过心情：动过且亮着时，存快速笔记才在前面带上表情 */
	let touchedMood = $state(false);
	let moodClick = 0;

	async function pickMood(n: number) {
		if (plugin.index.dayUnreadable(todayYmd())) return;
		const click = ++moodClick;
		const cur = activeMood;
		const next = cur === n ? undefined : n;
		optimisticMood = next ?? null;
		touchedMood = next !== undefined;
		area?.focus();
		const ok = await plugin.actions.setMood(todayYmd(), n, cur ?? null);
		if (click !== moodClick) return;
		optimisticMood = undefined;
		if (!ok) touchedMood = false;
	}

	function setMode(m: 'memo' | 'task' | 'summary') {
		const next = mode === m ? 'memo' : m;
		// 切到今日总结：把今天已经写的那句放进来接着改；切走时清掉，免得误存成快速笔记
		if (next === 'summary') { editSummary(); return; }
		else if (mode === 'summary') text = '';
		mode = next;
		requestAnimationFrame(() => area?.focus());
	}

	export function editSummary(): void {
		if (unavailable || mode === 'summary') return;
		const date = todayYmd();
		summaryOriginal = plugin.actions.beginSummary(date, plugin.index.dayInfo(date)?.ownSummary ?? '');
		if (!summaryOriginal) return;
		text = summaryOriginal.original ?? '';
		mode = 'summary';
		requestAnimationFrame(() => {
			area?.focus();
			if (area) area.setSelectionRange(area.value.length, area.value.length);
		});
	}

	export function focusTask(): void {
		if (mode === 'summary') text = '';
		mode = 'task';
		requestAnimationFrame(() => area?.focus());
	}

	export function focusInput(): void {
		if (mode === 'summary') text = '';
		mode = 'memo';
		requestAnimationFrame(() => area?.focus());
	}

	// 手机上点输入框右下角的 ↑ 存（软键盘的回车不一定是「发送」），文案跟着说 ↑
	const memoHint = Platform.isMobile ? t('记点什么，点 ↑ 存进今天的日记') : t('记点什么，回车存进今天的日记');
	const placeholder = $derived(mode === 'summary' ? t('写一句今天的总结') : memoHint);
	let busy = $state(false);
	let area: HTMLTextAreaElement | undefined = $state();

	async function save() {
		if (busy) return;
		const trimmed = text.trim();
		if (mode === 'summary') {
			if (!summaryOriginal || unavailable) return;
			const cur = (summaryOriginal.original ?? '').trim();
			if (trimmed === cur) {
				text = '';
				mode = 'memo';
				onSaved?.();
				return;
			}
		} else if (!trimmed) {
			return;
		}
		busy = true;
		const memoMood = mode === 'memo' && touchedMood ? activeMood : undefined;
		const newProjects = extractPendingNewProjects(text, pendingNewProjects);
		const ok = mode === 'summary'
			? await plugin.actions.setSummary(summaryOriginal!.date, text, summaryOriginal)
			: await plugin.actions.addMemo(text, asTask, memoMood, newProjects.length ? { newProjects } : undefined);
		busy = false;
		if (ok) {
			text = '';
			pendingNewProjects = new Set();
			touchedMood = false;
			if (mode === 'summary') mode = 'memo';
			onSaved?.();
		}
		if (!onSaved || !ok) area?.focus();
	}

	function keydown(e: KeyboardEvent) {
		// 中文输入法选字时的回车不算
		if (e.isComposing) return;
		if (e.key === 'Escape' && mode === 'summary') {
			e.preventDefault();
			text = '';
			mode = 'memo';
			return;
		}
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			void save();
		}
	}

	function addTag() {
		if (!area) return;
		const pos = area.selectionStart ?? text.length;
		const before = text.slice(0, pos);
		const insert = (before && !/\s$/.test(before) ? ' ' : '') + '#';
		text = before + insert + text.slice(pos);
		const caret = pos + insert.length;
		requestAnimationFrame(() => {
			if (!area) return;
			area.focus();
			area.setSelectionRange(caret, caret);
			openTagSuggest(area);
		});
	}
</script>

<div class="lp-compose">
	{#if unavailable}<span class="lp-empty is-error">{t('无法读取这天的日记，暂时无法编辑')}</span>{/if}
	<div class="lp-compose-box" data-lp-tour="composer" class:has-text={(preview?.text ?? text).trim().length > 0}>
		<div class="lp-compose-mood" role="radiogroup" aria-label={t('心情')}>
			{#each MOODS as m (m.n)}
				{@const on = (preview ? preview.mood : activeMood) === m.n}
				<span class="clickable-icon" class:is-on={on} class:is-tour-press={on && preview?.press === 'mood'} role="radio" tabindex="0" aria-checked={on} aria-label={t(m.label)} use:icon={m.icon}
					onclick={() => void pickMood(m.n)}
					onkeydown={(e) => { if (e.key === 'Enter') void pickMood(m.n); }}></span>
			{/each}
		</div>
		{#if preview}
			<textarea class="lp-ink-box" rows="2" readonly tabindex="-1" value={preview.text} placeholder={shownMode === 'summary' ? t('写一句今天的总结') : memoHint}></textarea>
		{:else}
		<textarea class="lp-ink-box" rows="2" bind:this={area} bind:value={text} {placeholder} onkeydown={keydown} disabled={busy} readonly={mode === 'summary' && unavailable}
			use:projectSuggest={{
				plugin,
				enabled: mode !== 'summary',
				sourcePath: plugin.index.dailyPath(todayYmd()),
				anchor: '.lp-compose-box',
				onApply: (next, created) => { text = next; if (created) pendingNewProjects.add(created); },
			}}
			use:tagSuggest={{ plugin, enabled: mode !== 'summary', anchor: '.lp-compose-box', onApply: (next) => { text = next; } }}></textarea>
		{/if}
		<div class="lp-compose-bar">
			<span class="clickable-icon" role="button" tabindex="0" aria-label={t('加标签')} use:icon={'hash'}
				onclick={addTag} onkeydown={(e) => e.key === 'Enter' && addTag()}></span>
			<span class="clickable-icon" class:is-active={shownMode === 'task'} class:is-tour-press={preview?.mode === 'task' && preview.press === 'mode'} role="button" tabindex="0" aria-label={t('记成待办')} aria-pressed={shownMode === 'task'}
				use:icon={'square-check'} onclick={() => setMode('task')} onkeydown={(e) => e.key === 'Enter' && setMode('task')}></span>
			<span class="clickable-icon" class:is-active={shownMode === 'summary'} class:is-tour-press={preview?.mode === 'summary' && preview.press === 'mode'} role="button" tabindex="0" aria-disabled={unavailable && mode !== 'summary'} aria-label={t('记成今日总结')} aria-pressed={shownMode === 'summary'}
				use:icon={'quote'} onclick={() => setMode('summary')} onkeydown={(e) => e.key === 'Enter' && setMode('summary')}></span>
			<span class="lp-send" class:is-tour-press={preview?.press === 'send'} role="button" tabindex="0" aria-label={t('保存')} use:icon={'arrow-up'}
				onclick={() => void save()} onkeydown={(e) => e.key === 'Enter' && void save()}></span>
		</div>
	</div>
</div>
