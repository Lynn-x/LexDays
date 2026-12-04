<script lang="ts">
	// 侧栏「今天」（make_native.today_panel）：上面一栏含日期、本周条、已过期、今天、习惯、收集箱；
	// 下面贴快速笔记；最底输入框独立常驻（关掉快速笔记块仍保留输入框）。
	import { onDestroy, onMount } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import { TODAY_VIEW, type ComposerPreview, type TodayView } from '../TodayView';
	import { isListSummary, type FileMemo } from '../../domain/note';
	import SummaryLines from '../SummaryLines.svelte';
	import { todayModel } from '../../stores/today';
	import { dayDeadlines } from '../../stores/projects';
	import { sidebarMeta } from '../../stores/labels';
	import { OVERDUE_PREVIEW } from '../../domain/rules';
	import { MOODS } from '../../domain/mood';
	import { getLang, t, words } from '../../i18n';
	import Word from '../Word.svelte';
	import InlineText from '../InlineText.svelte';
	import TaskLine from './TaskLine.svelte';
	import Composer from './Composer.svelte';
	import { habitMenu, habitTone, icon, longpress, memoMenu, openLine } from '../shared';
	import { HabitModal } from './HabitModal';

	let { plugin, view: host }: { plugin: LexDaysPlugin; view?: TodayView } = $props();

	let tick = $state(0);
	// 界面语言换了，整块重画（t() 取的文字不是响应式的）
	let lang = $state(getLang());
	onMount(() => plugin.onRefresh(() => { tick++; lang = getLang(); }));

	const view = $derived.by(() => {
		void tick;
		return todayModel(plugin);
	});
	const deadlines = $derived.by(() => {
		void tick;
		return plugin.index.sandboxed ? [] : dayDeadlines(plugin, view.today, view.today);
	});

	// 已过期默认折叠前几条
	let showAllOverdue = $state(false);
	const overdueShown = $derived(showAllOverdue ? view.overdue : view.overdue.slice(0, OVERDUE_PREVIEW));

	// 收集箱默认收起；展开 20 条一页
	let inboxOpen = $state(false);
	let inboxLimit = $state(20);
	const inboxShown = $derived(view.inbox.items.slice(0, inboxLimit));

	// 快速笔记写在今天的日记里，里面的链接从这篇算起
	const memoPath = $derived(plugin.index.dailyPath(view.today) ?? '');

	const shortDate = (s: string) => s.slice(5);

	let composer: Composer | undefined = $state();
	/** 新手引导：把输入框摆成某个样子给人看（null＝恢复） */
	export function previewComposer(next: ComposerPreview | null): void { composer?.showPreview(next); }
	let composeMode = $state<'memo' | 'task' | 'summary'>('memo');
	let dock: HTMLElement | undefined = $state();
	// 最新一条挨着输入框：快速笔记多了，滚到最底
	$effect(() => {
		void view.memos.length;
		if (dock && editMemoLine === null) dock.scrollTop = dock.scrollHeight;
	});

	function openDay(day: string, newLeaf = false) {
		void plugin.actions.openDaily(day, newLeaf);
	}

	function openPlanner() {
		void plugin.openPlanner(view.today);
	}

	// 快速笔记：单击去原行（延迟 220ms 区分双击），双击原地多行编辑（回车保存、Shift+回车换行、Esc 放弃、清空保存=删）
	let editMemoLine = $state<number | null>(null);
	let editMemoValue = $state('');
	let memoBusy = false;
	let memoClickTimer: number | null = null;

	onDestroy(() => {
		if (memoClickTimer !== null) window.clearTimeout(memoClickTimer);
	});

	function focusMemoEl(node: HTMLTextAreaElement) {
		node.focus();
		node.setSelectionRange(node.value.length, node.value.length);
	}

	function startMemoEdit(memo: FileMemo) {
		if (memoClickTimer !== null) { window.clearTimeout(memoClickTimer); memoClickTimer = null; }
		editMemoLine = memo.line;
		editMemoValue = memo.text;
	}

	async function commitMemoEdit(memo: FileMemo) {
		if (memoBusy || editMemoLine !== memo.line) return;
		const val = editMemoValue;
		editMemoLine = null;
		if (val.trim() === memo.text.trim()) return;
		memoBusy = true;
		try { await plugin.actions.editMemo(view.today, memo, val); } finally { memoBusy = false; }
	}

	function memoKeydown(e: KeyboardEvent, memo: FileMemo) {
		if (e.isComposing) return;
		if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void commitMemoEdit(memo); }
		if (e.key === 'Escape') { e.preventDefault(); editMemoLine = null; }
	}

	function openMemoLine(memo: FileMemo, e: MouseEvent) {
		const path = plugin.index.dailyPath(view.today);
		if (!path) return;
		const newLeaf = e.ctrlKey || e.metaKey;
		if (newLeaf) { void openLine(plugin.app, path, memo.line, true); return; }
		if (memoClickTimer !== null) window.clearTimeout(memoClickTimer);
		memoClickTimer = window.setTimeout(() => {
			memoClickTimer = null;
			void openLine(plugin.app, path, memo.line, false);
		}, 220);
	}
</script>

{#key lang}
<div class="lp-today">
	<div class="lp-today-scroll">
		<div class="lp-big">
			<div class="lp-big-main" role="button" tabindex="0"
				aria-label={t('打开手账')}
				data-tooltip-position="bottom"
				onclick={openPlanner}
				onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPlanner(); } }}>
				<span class="lp-dnum">{view.d}</span>
				<div class="lp-big-meta">
					<div class="lp-l1"><Word cn={words.weekdayCn(view.wd)} en={words.weekdayEn(view.wd)} /></div>
					<div class="lp-l2">{getLang() === 'zh' ? `${view.m} 月${view.lunar ? ' · 农历' + view.lunar : ''}` : words.monthEn(view.m)}</div>
				</div>
			</div>
			<button
				type="button"
				class="lp-big-settings"
				aria-label={t('手账设置')}
				data-tooltip-position="bottom"
				onclick={(e) => { e.stopPropagation(); plugin.openSettings(); }}
			><span class="lp-big-settings-ic" use:icon={'settings'} aria-hidden="true"></span></button>
		</div>
		<div class="lp-strip">
			{#each view.strip as s (s.day)}
				<div class="lp-strip-day" role="button" tabindex="0" onclick={(e) => openDay(s.day, e.ctrlKey || e.metaKey)} onkeydown={(e) => e.key === 'Enter' && openDay(s.day)}>
					<div class="w">{s.w}</div>
					<div class="n {s.cls}">{s.n}</div>
					<div class="dot" style:opacity={s.dot ? null : 0}></div>
				</div>
			{/each}
		</div>

		{#if view.error}
			<div class="lp-empty is-error">{view.error}</div>
		{/if}

		{#if view.blocks.todo}
			{#if view.overdue.length}
				<div class="lp-sec">
					<span>{t('已过期')} {view.overdue.length}</span>
					<span class="lp-act" role="button" tabindex="0"
						onclick={() => void plugin.actions.rescheduleAll(view.overdue, view.today)}
						onkeydown={(e) => e.key === 'Enter' && void plugin.actions.rescheduleAll(view.overdue, view.today)}>{t('全部改到今天')}</span>
				</div>
				<div class="lp-list">
				{#each overdueShown as task (task.path + ':' + task.line)}
					<TaskLine {plugin} {task} meta={shortDate(task.date ?? '')} warn overdue />
				{/each}
				</div>
				{#if view.overdue.length > OVERDUE_PREVIEW}
					<div class="lp-more-row" role="button" tabindex="0"
						onclick={() => (showAllOverdue = !showAllOverdue)}
						onkeydown={(e) => e.key === 'Enter' && (showAllOverdue = !showAllOverdue)}
					>{showAllOverdue ? t('收起') : t('还有 {n} 条', { n: view.overdue.length - OVERDUE_PREVIEW })}</div>
				{/if}
			{/if}
			<div class="lp-sec"><span>{t('今天')} {view.todays.length || ''}</span></div>
			{#if deadlines.length}
				<div class="lp-pj-deadlines">
					{#each deadlines as dl (dl.project.path)}
						<div class="lp-pj-deadline lp-pc-{dl.category?.color ?? 'gray'}" class:is-over={dl.overdue} role="button" tabindex="0"
							onclick={() => void plugin.openProject(dl.project.path)}
							onkeydown={(e) => e.key === 'Enter' && void plugin.openProject(dl.project.path)}>
							<span class="lp-pj-flag is-solid" use:icon={'flag'} aria-hidden="true"></span>
							<span class="lp-pj-deadline-tx">{t('{p} 截止', { p: dl.project.shortName })}</span>
						</div>
					{/each}
				</div>
			{/if}
			{#if view.todays.length}
				<div class="lp-list is-grow" data-lp-tour="today-tasks">
				{#each view.todays as task (task.path + ':' + task.line)}
					<TaskLine {plugin} {task} meta={sidebarMeta(task)} />
				{/each}
				</div>
			{:else if view.ready}
				<div class="lp-empty is-action" data-lp-tour="today-tasks" role="button" tabindex="0"
					onclick={() => composer?.focusTask()}
					onkeydown={(e) => e.key === 'Enter' && composer?.focusTask()}>{t('今天没有待办')}</div>
			{/if}
		{/if}

		{#if view.blocks.habit}
			<div class="lp-sec">
				<span>{t('习惯')}</span>
				<span class="lp-act" role="button" tabindex="0"
					onclick={() => new HabitModal(plugin).open()}
					onkeydown={(e) => e.key === 'Enter' && new HabitModal(plugin).open()}>{t('新建习惯')}</span>
			</div>
			{#if view.habits.length}
				<div class="lp-habits">
					{#each view.habits as h (h.name)}
						<span class="lp-habit {habitTone(plugin, h)}" class:is-on={h.on} role="button" tabindex="0" aria-pressed={h.on}
							onclick={() => void plugin.actions.toggleHabit(h.name, h.on)}
							onkeydown={(e) => e.key === 'Enter' && void plugin.actions.toggleHabit(h.name, h.on)}
							oncontextmenu={(e) => habitMenu(plugin, h, e)}
							use:longpress={(pos) => habitMenu(plugin, h, pos)}
						>{#if h.on}<span class="lp-habit-ic" use:icon={'check'}></span>{/if}{h.name}</span>
					{/each}
				</div>
			{:else}
				<div class="lp-empty is-action" role="button" tabindex="0"
					onclick={() => new HabitModal(plugin).open()}
					onkeydown={(e) => e.key === 'Enter' && new HabitModal(plugin).open()}>{t('还没有习惯')}</div>
			{/if}
		{/if}

		{#if view.blocks.inbox && view.inbox.total > 0}
			<div class="lp-inbox" class:is-open={inboxOpen}>
				<div class="lp-sec">
					<span>{t('收集箱')} {view.inbox.total}</span>
					<span class="lp-act" role="button" tabindex="0"
						onclick={() => { inboxOpen = !inboxOpen; if (!inboxOpen) inboxLimit = 20; }}
						onkeydown={(e) => { if (e.key === 'Enter') { inboxOpen = !inboxOpen; if (!inboxOpen) inboxLimit = 20; } }}>
						{inboxOpen ? t('收起') : t('展开')}
					</span>
				</div>
				{#if inboxOpen}
					<div class="lp-list lp-inbox-list">
						{#each inboxShown as task (task.path + ':' + task.line)}
							<TaskLine {plugin} {task} meta={sidebarMeta(task)} variant="inbox" />
						{/each}
					</div>
					{#if view.inbox.total > inboxLimit}
						<div class="lp-more-row" role="button" tabindex="0"
							onclick={() => (inboxLimit += 20)}
							onkeydown={(e) => e.key === 'Enter' && (inboxLimit += 20)}
						>{t('还有 {n} 条', { n: view.inbox.total - inboxLimit })}</div>
					{/if}
				{/if}
			</div>
		{/if}
	</div>

	{#if view.blocks.notes}
		<div class="lp-notes-dock" data-lp-tour="notes" bind:this={dock}>
			<div class="lp-sec"><span>{t('快速笔记')}</span></div>
			{#if view.memos.length}
				<div class="lp-tl">
					{#each view.memos as memo (memo.line)}
						<div class="lp-tl-item" role="listitem"
							oncontextmenu={(e) => memoMenu(plugin, view.today, memo, e, { onEdit: () => startMemoEdit(memo) })}
							use:longpress={(pos) => memoMenu(plugin, view.today, memo, pos, { onEdit: () => startMemoEdit(memo) })}>
							<b class="lp-ink">{memo.time}</b><i></i>
							{#if editMemoLine === memo.line}
								<textarea class="lp-memo-edit lp-ink-box" rows="2" bind:value={editMemoValue} use:focusMemoEl
									onkeydown={(e) => memoKeydown(e, memo)} onblur={() => void commitMemoEdit(memo)}></textarea>
							{:else}
								<!-- svelte-ignore a11y_click_events_have_key_events -->
								<span class="lp-ink lp-memo-body" role="link" tabindex="-1"
									onclick={(e) => openMemoLine(memo, e)}
									ondblclick={(e) => { e.preventDefault(); startMemoEdit(memo); }}>
									{#if memo.mood}<span class="lp-memo-mood" aria-label={t(MOODS[memo.mood - 1]!.label)} use:icon={MOODS[memo.mood - 1]!.icon}></span>{/if}<InlineText {plugin} text={memo.text} sourcePath={memoPath} source={TODAY_VIEW} hoverParent={host} />
								</span>
							{/if}
						</div>
					{/each}
				</div>
			{:else}
				<div class="lp-empty is-action" role="button" tabindex="0"
					onclick={() => composer?.focusInput()}
					onkeydown={(e) => e.key === 'Enter' && composer?.focusInput()}>{t('还没有快速笔记')}</div>
			{/if}
		</div>
	{/if}
	{#if view.summary && composeMode !== 'summary'}
		<div class="lp-tsum" data-lp-tour="today-summary" role="button" tabindex="0" title={view.summary}
			onclick={() => composer?.editSummary()}
			onkeydown={(e) => e.key === 'Enter' && composer?.editSummary()}>
			<span class="lp-lead lp-wsum-ic" aria-hidden="true" use:icon={'quote'}></span>
			<span class="lp-tsum-tx lp-ink" class:is-list={isListSummary(view.summary)}>{#if isListSummary(view.summary)}<SummaryLines text={view.summary} />{:else}{view.summary}{/if}</span>
		</div>
	{/if}
	<Composer bind:this={composer} bind:mode={composeMode} {plugin} mood={view.mood} />
</div>
{/key}
