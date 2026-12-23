<script module lang="ts">
	/** 空数组使用原有等分列。放不下时只抽稀文字，首尾贴边，内部仍对齐对应数据柱。 */
	export function trendTicks(count: number, width: number, label: number): string[] {
		const column = width / count;
		const size = Math.ceil(label);
		if (count < 2 || !width || size <= column) return [];
		const step = Math.ceil(size / column);
		return Array.from({ length: count }, (_, i) => {
			if (i === 0) return 'start';
			if (i === count - 1) return 'end';
			const edge = Math.min(i + 0.5, count - i - 0.5) * column;
			return i % step === 0 && edge >= 1.5 * size ? 'center' : '';
		});
	}
</script>

<script lang="ts">
	// 单项目详情页：抬头（分类色点、项目名、状态、终点一句话、截止与倒计时）、四组统计、
	// 两张可关的图（16 周每日热力图、周 / 月趋势）、里程碑（刻度线、可勾/原地改名/改日期/添加）、
	// 以及按「年 / 月 / 日」以今天为界两头排的待办与日程时间线。整页不套框，靠细线和留白分区；选日期一律用 DatePicker。
	import { untrack } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { Task } from '../../data/index';
	import { addMonths, weekday } from '../../domain/dates';
	import { stripInlineMarkdown } from '../../domain/markdown';
	import { groupFeed, statusLabel, type FeedFilter } from '../../domain/project';
	import type { HeatmapCell, TrendPoint } from '../../domain/project-stats';
	import { schedulePath, type Schedule } from '../../domain/schedule';
	import { isCancelled, isDone, isOpen } from '../../domain/task';
	import { displayCategoryName, monthDay, one, t, words, yearMonth } from '../../i18n';
	import type { FeedItem, ProjectDetailModel } from '../../stores/projects';
	import { taskDateLabel } from '../../stores/labels';
	import DatePicker from '../DatePicker.svelte';
	import { taskInput } from '../taskInput';
	import { categoryMenu, icon, longpress, milestoneDrafts, openLine, openPath, openTask, projectDraft, projectGoalDraft, projectMenu, scheduleMenu, scheduleParts, taskMenu, taskParts } from '../shared';
	import TagPills from '../TagPills.svelte';
	import TaskTitle from '../TaskTitle.svelte';
	import SchedTitle from '../SchedTitle.svelte';
	import { categoryTone } from '../../domain/category';

	let { plugin, detail, today, readonly = false }: { plugin: LexDaysPlugin; detail: ProjectDetailModel; today: string; readonly?: boolean } = $props();

	const KINDS: [FeedFilter['kind'], string][] = [['all', '全部'], ['task', '待办'], ['schedule', '日程'], ['milestone', '里程碑']];

	let kind = $state<FeedFilter['kind']>('all');
	let openOnly = $state(false);
	let monthsBack = $state(3);
	let goalDraft = $state(projectGoalDraft());
	let goalInput = $state<HTMLInputElement>();
	let doneMilestonesOpen = $state(false);

	// 里程碑原地改名
	const msDrafts = milestoneDrafts();
	let msSession = $state.raw<ReturnType<typeof msDrafts.start> | null>(null);
	let conflictMs = $state.raw<Task | null>(null);
	const editMs = $derived(conflictMs ? null : msSession?.task ?? null);
	let msInput: HTMLInputElement | undefined;
	const editInput = taskInput();

	// 新增里程碑 / 时间线快速添加待办
	let milestoneName = $state(projectDraft(''));
	let milestoneDate = $state('');
	let taskDraft = $state(projectDraft(''));

	// 父组件按文件重挂载。旧输入移除时可能同步触发失焦，不能在那时再从 detail 取文件或原行。
	const expectedFile = untrack(() => readonly ? null : plugin.projects.selectedFile(detail.project) ?? null);
	let lastPath = untrack(() => detail.project.path);
	let goalPath = lastPath;
	let mounted = false;
	$effect(() => {
		mounted = true;
		return () => { mounted = false; msDrafts.entries.clear(); };
	});

	function canWrite(input: HTMLInputElement, path = lastPath) {
		return mounted && input.isConnected && expectedFile !== null && plugin.projects.selectedFile(path) === expectedFile;
	}

	// 同一文件改名时也要重置筛选与草稿。
	$effect(() => {
		const p = detail.project.path;
		if (p === lastPath) return;
		lastPath = p;
		kind = 'all';
		openOnly = false;
		monthsBack = 3;
		goalDraft = projectGoalDraft();
		msDrafts.entries.clear();
		endEditMilestone();
		milestoneName = projectDraft('');
		milestoneDate = '';
		taskDraft = projectDraft('');
		heatHover = null;
		trendHover = null;
		trackHover = null;
	});

	const colorCls = $derived(`lp-pc-${categoryTone(detail.category)}`);
	const feed = $derived(groupFeed(detail.items, today, { kind, openOnly }));
	const pastFrom = $derived(addMonths(today, -(monthsBack - 1)).slice(0, 7));
	const past = $derived(readonly ? feed.past : feed.past.filter((m) => m.ym >= pastFrom));
	const hasEarlier = $derived(!readonly && feed.past.length > past.length);
	const openMilestones = $derived(detail.milestoneList.filter((m) => isOpen(m.status)));
	const doneMilestones = $derived(detail.milestoneList.filter((m) => isDone(m.status)));
	const hasStats = $derived(
		detail.milestones.total > 0 || detail.tasks.total > 0 || detail.schedules.count > 0
		|| detail.schedules.minutes > 0 || (!!detail.first && !!detail.last),
	);
	const milestonePct = $derived(detail.milestones.total ? Math.round((detail.milestones.done / detail.milestones.total) * 100) : 0);
	const timePct = $derived(detail.time !== undefined ? Math.round(detail.time * 100) : null);

	const hours = (minutes: number) => Math.round((minutes / 60) * 10) / 10;
	// 列宽和字号都可能随所在窗格变化。日期使用等宽数字，首尾两项始终可测。
	let ticks = $state.raw<string[]>([]);
	function layoutTrend(node: HTMLElement, _grain: string) {
		const doc = node.ownerDocument;
		function measure() {
			if (!node.isConnected || !node.firstElementChild) return;
			const range = doc.createRange();
			let width = 0;
			for (const label of node.children) {
				if (!label.textContent) continue;
				range.selectNodeContents(label);
				width = Math.max(width, range.getBoundingClientRect().width);
			}
			ticks = trendTicks(node.children.length, node.getBoundingClientRect().width, width);
		}
		const observer = new (doc.defaultView ?? window).ResizeObserver(measure);
		observer.observe(node);
		doc.fonts.addEventListener('loadingdone', measure);
		measure();
		return {
			update() { queueMicrotask(measure); },
			destroy() { observer.disconnect(); doc.fonts.removeEventListener('loadingdone', measure); },
		};
	}

	const dayLabel = (date: string) => `${date.slice(5)} ${words.weekday(weekday(date))}`;
	const taskShown = (task: Task) => taskParts(task, plugin.settings.categories);
	const msKey = (m: Task) => `${m.path}:${m.line}`;
	const sourceKey = $derived(editMs ? msKey(editMs) : conflictMs && msKey(conflictMs));
	const slot = $derived(sourceKey && openMilestones.find((m) => msKey(m) === sourceKey));
	const original = $derived(editMs && plugin.index.milestoneForEdit(editMs, openMilestones));
	// 上方插入新里程碑时，输入节点跟随原块。若原位变空，归位前不显示输入框。
	const editing = $derived(slot && original);
	$effect.pre(() => {
		if ((editMs && !original) || (conflictMs && !slot)) endEditMilestone();
	});
	// 只读冲突稿放在可编辑行之后，失焦收起时不会把鼠标下的目标行往上推。
	const visibleMilestones = $derived(conflictMs && slot && slot !== conflictMs ? [...openMilestones, conflictMs] : openMilestones);
	// 只保留上一版可见行的键。编辑框随原块移动，旧位置的新行独立取号；
	// 失焦提交、移除冲突行或重解析时，不能在鼠标松开前替换其他行的节点。
	let nextRowId = 0;
	let editRowId: number;
	let milestoneRows = $state.raw<{ m: Task; rowId: number; conflict: boolean }[]>([]);
	$effect.pre(() => {
		const previous = new Map(untrack(() => milestoneRows).filter((r) => !r.conflict).map((r) => [msKey(r.m), r.rowId]));
		const reserved = editMs || conflictMs ? editRowId : undefined;
		milestoneRows = visibleMilestones.map((m) => {
			const conflict = m === conflictMs;
			const prior = previous.get(msKey(m));
			const rowId = m === editing || conflict ? editRowId : prior !== undefined && prior !== reserved ? prior : ++nextRowId;
			return { m, rowId, conflict };
		});
	});
	$effect(() => {
		const source = editMs;
		if (!source) return;
		return plugin.index.beginMilestoneEdit(source, (replacement) => {
			if (editMs !== source) return;
			const sibling = replacement?.raw === source.raw && detail.milestoneList.some((m) => m.line !== source.line
				&& m.raw === source.raw && m.milestoneChildren === replacement.milestoneChildren);
			if (sibling && msInput?.matches(':focus')) conflictMs = source;
			else endEditMilestone();
		}).stop;
	});

	function focusEl(node: HTMLInputElement) {
		msInput = node;
		node.value = msSession?.value ?? '';
		window.setTimeout(() => {
			if (!node.isConnected || node.readOnly) return;
			node.focus();
			node.setSelectionRange(node.value.length, node.value.length);
		}, 0);
		return { destroy() { if (msInput === node) msInput = undefined; } };
	}

	$effect(() => {
		const goal = detail.goalSnapshot;
		untrack(() => goalDraft.sync(goal, !!goalInput && goalInput.ownerDocument.activeElement === goalInput));
	});

	function focusGoal() {
		goalPath = detail.project.path;
		goalDraft.focus(detail.goalSnapshot);
	}

	async function saveGoal(input: HTMLInputElement) {
		const draft = goalDraft, path = goalPath;
		if (expectedFile) await draft.submit(plugin.actions, path, expectedFile,
			() => draft === goalDraft && canWrite(input, path), () => detail.goalSnapshot);
	}

	function startEditMilestone(m: Task, rowId: number) {
		if (!isOpen(m.status)) return;
		editRowId = rowId;
		conflictMs = null;
		msSession = msDrafts.start(m, plugin);
	}

	function endEditMilestone() {
		msSession = null;
		conflictMs = null;
	}

	function commitEditMilestone(input: HTMLInputElement) {
		const session = msSession;
		if (!session) return;
		void msDrafts.submit(session, input.value, () => session === msSession && input === msInput && canWrite(input), endEditMilestone,
			editInput.read(input.value.trim()));
	}

	async function changeMilestoneDate(m: Task, next: string) {
		if (!next) {
			if (m.due) await plugin.actions.clearDue(m);
			return;
		}
		if (next !== m.date) await plugin.actions.reschedule(m, next);
	}

	async function addMilestone(input: HTMLInputElement) {
		if (!milestoneName.value.trim() || !canWrite(input)) return;
		const draft = milestoneName, date = milestoneDate;
		const ok = await draft.save((name) => plugin.actions.addProjectMilestone(lastPath, name, date || undefined, expectedFile));
		if (ok && draft === milestoneName && date === milestoneDate) milestoneDate = '';
	}

	async function addTask(input: HTMLInputElement) {
		if (!taskDraft.value.trim() || !canWrite(input)) return;
		await taskDraft.save((text) => plugin.actions.addProjectTask(lastPath, today, text.trim(), expectedFile));
	}

	function scheduleTime(s: Schedule): string {
		if (!s.end) return s.start;
		return s.endDate && s.endDate !== s.date ? `${s.start} – ${s.endDate.slice(5)} ${s.end}` : `${s.start}–${s.end}`;
	}

	function openSchedule(s: Schedule, newLeaf = false) {
		const p = schedulePath(s, plugin.index);
		if (p) void openLine(plugin.app, p, s.line, newLeaf);
	}

	const isTaskOverdue = (task: Task) => isOpen(task.status) && !!task.date && task.date < today;

	// ---- 图表（开关在设置「项目」页；数据全部来自 detail，这里只管摆） ----
	const widgets = $derived.by(() => { void detail; return { ...plugin.settings.projectWidgets }; });
	const firstDay = $derived.by(() => { void detail; return plugin.settings.weekStart; });

	// 热力图：16 列（周）× 7 行（天），格子 10、间隔 3
	const HEAT = { cell: 10, step: 13 };
	const heatW = $derived(detail.heatmap.length * HEAT.step - (HEAT.step - HEAT.cell));
	const heatH = 7 * HEAT.step - (HEAT.step - HEAT.cell);
	let heatHover = $state.raw<HeatmapCell | null>(null);
	const heatText = (c: HeatmapCell) => [monthDay(c.date), t('完成待办 {n}', { n: c.doneTasks }), t('日程 {n}', { n: c.eventCount }), t('{h} 小时', { h: hours(c.minutes) })].join(' · ');
	/** 这一列是不是某个月的第一周；第一列只有在下一列不换月时才写月份，免得两个月份挤在一起 */
	const heatMonths = $derived(detail.heatmap.map((week, i, all) => {
		const month = week[0]?.date.slice(5, 7) ?? '';
		const prev = all[i - 1]?.[0]?.date.slice(5, 7);
		const next = all[i + 1]?.[0]?.date.slice(5, 7);
		return (i === 0 ? next === month : prev !== month) ? words.monthShort(Number(month)) : '';
	}));
	const labels = $derived(heatMonths.map((month, start) => ({ month, start })).filter((m) => m.month || !m.start));
	const monthWeeks = $derived(labels.map(({ start }, i) => (labels[i + 1]?.start ?? heatMonths.length) - start));
	const heatDays = $derived(Array.from({ length: 7 }, (_, i) => (i % 2 === 1 ? words.weekdayNarrow((firstDay + i) % 7) : '')));
	/** 有活动或那天有日记才点得开，免得点空格子凭空建一篇日记 */
	const heatOpenable = (c: HeatmapCell) => c.date <= today && (c.score > 0 || !!plugin.index.dailyPath(c.date));

	// 趋势：按周 8 根 / 按月 6 根柱子；每根占 100 宽，柱高按这一组里的最大值算
	let grain = $state<'weekly' | 'monthly'>('weekly');
	let metric = $state<'hours' | 'doneTasks'>('hours');
	let trendHover = $state<string | null>(null);
	const GRAINS: ['weekly' | 'monthly', string][] = [['weekly', '按周'], ['monthly', '按月']];
	const METRICS: ['hours' | 'doneTasks', string][] = [['hours', '投入时长'], ['doneTasks', '完成待办']];
	const points = $derived(detail.trend[grain]);
	const trendMax = $derived(Math.max(0, ...points.map((p) => p[metric])));
	const trendShown = $derived(points.find((p) => p.key === trendHover) ?? points[points.length - 1]);
	const barHeight = (p: TrendPoint) => (trendMax > 0 && p[metric] > 0 ? Math.max(3, (p[metric] / trendMax) * 96) : 0);
	const trendText = (p: TrendPoint) => `${p.label} · ${metric === 'hours' ? t('{h} 小时', { h: Math.round(p.hours * 10) / 10 }) : t('完成待办 {n}', { n: p.doneTasks })}`;

	// 里程碑刻度线
	type TrackNode = NonNullable<ProjectDetailModel['milestoneTrack']>['nodes'][number];
	let trackHover = $state.raw<TrackNode | null>(null);
	const nodeText = (n: TrackNode) => [n.text, monthDay(n.date), n.done ? t('已完成') : n.overdue ? t('已超期') : ''].filter(Boolean).join(' · ');
	const todayAnchor = (ratio: number) => (ratio < 0.08 ? 'start' : ratio > 0.92 ? 'end' : 'middle');
</script>

{#snippet feedRow(item: FeedItem)}
	{#if item.task}
		{@const task = item.task}
		{@const done = isDone(task.status)}
		{@const cancel = isCancelled(task.status)}
		{@const closed = done || cancel}
		<div class="lp-row lp-pj-item lp-pc-task {colorCls}" class:is-done={done} class:is-cancel={cancel} role="listitem"
			oncontextmenu={readonly ? undefined : (e) => taskMenu(plugin, task, e)} use:longpress={readonly ? null : (pos) => taskMenu(plugin, task, pos)}>
			<input type="checkbox" class="task-list-item-checkbox" checked={closed} data-task={cancel ? '-' : undefined}
				disabled={readonly}
				aria-label={closed ? t('标为未完成') : t('做完')}
				onclick={readonly ? undefined : (e) => { e.preventDefault(); void plugin.actions.toggle(task); }} />
			{#if item.kind === 'milestone'}<span class="lp-pj-flag" use:icon={'flag'} aria-label={t('里程碑')}></span>{/if}
			<span class="lp-t" role="link" tabindex={readonly ? -1 : 0}
				onclick={readonly ? undefined : (e) => void openTask(plugin.app, task, e.ctrlKey || e.metaKey)}
				onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && void openTask(plugin.app, task)}
			>{#if task.time}<span class="lp-time lp-ink">{task.time}{task.end ? `–${task.end}` : ''}</span>{/if}<span class="lp-ink"><TaskTitle {plugin} text={taskShown(task).text} sourcePath={task.path} {readonly} /></span><TagPills {plugin} tags={taskShown(task).tags} />{#if task.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}</span>
			{#if task.date && task.date > today}
				<time class="lp-task-date" datetime={task.date}>{taskDateLabel(task.date, today)}</time>
			{/if}
		</div>
	{:else if item.schedule}
		{@const s = item.schedule}
		{@const sched = scheduleParts(s, plugin.projects, plugin.settings.categories)}
		<div class="lp-row lp-pj-item is-sched {colorCls}" role="listitem"
			oncontextmenu={readonly ? undefined : (e) => scheduleMenu(plugin, s, e)} use:longpress={readonly ? null : (pos) => scheduleMenu(plugin, s, pos)}>
			<span class="lp-pj-sbar" aria-hidden="true"></span>
			<span class="lp-t" role="link" tabindex={readonly ? -1 : 0}
				onclick={readonly ? undefined : (e) => openSchedule(s, e.ctrlKey || e.metaKey)}
				onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && openSchedule(s)}
			><span class="lp-pj-stime">{scheduleTime(s)}</span><span class="lp-pj-stitle"><SchedTitle {plugin} text={sched.text} link={sched.link} sourcePath={s.path ?? ''} {readonly} />{#if s.series}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}<TagPills {plugin} tags={sched.tags} /></span></span>
		</div>
	{:else if item.span}
		<div class="lp-row lp-pj-item is-span {colorCls}" role="listitem">
			<span class="lp-pj-span-pill">
				<span class="lp-pj-stime">{item.span.start.slice(5)} – {item.span.end.slice(5)}</span>
				<span class="lp-ink">{item.span.name}</span>
			</span>
		</div>
	{/if}
{/snippet}

{#snippet feedMonths(months: typeof feed.past)}
	{#each months as month (month.ym)}
		<div class="lp-pj-month-group">
			<div class="lp-pj-month">{yearMonth(month.ym)}</div>
			{#each month.days as day (day.date)}
				{@const dayOverdue = day.date < today && day.items.some((it) => it.task && isTaskOverdue(it.task))}
				<div class="lp-pj-day">
					{#if readonly}
						<div class="lp-pj-date" class:is-today={day.date === today} class:is-over={dayOverdue}>{dayLabel(day.date)}</div>
					{:else}
						<button type="button" class="lp-pj-date" class:is-today={day.date === today} class:is-over={dayOverdue}
							onclick={(e) => void plugin.actions.openDaily(day.date, e.ctrlKey || e.metaKey)}>{dayLabel(day.date)}</button>
					{/if}
					<div class="lp-pj-rows" role="list">{#each day.items as item, i (i)}{@render feedRow(item)}{/each}</div>
				</div>
			{/each}
		</div>
	{/each}
{/snippet}

<div class="lp-pj-detail {colorCls}">
	<header class="lp-pj-head">
		<div class="lp-pj-head-top">
			<div class="lp-pj-title">
				{#if readonly}
					<span class="lp-pj-dot"></span>
				{:else}
					<button type="button" class="lp-pj-dot-btn" aria-label={t('分类')}
						onclick={(e) => categoryMenu(plugin, { kind: 'project', path: detail.project.path, expectedFile }, detail.category, e)}>
						<span class="lp-pj-dot"></span>
					</button>
				{/if}
				<h2 class="lp-pj-name lp-ink">{detail.project.name}</h2>
			</div>
			<div class="lp-pj-head-controls">
				<button type="button" class="lp-pj-chip" tabindex={readonly ? -1 : undefined}
					onclick={readonly ? undefined : (e) => categoryMenu(plugin, { kind: 'project', path: detail.project.path, expectedFile }, detail.category, e)}>
					<span class="lp-pj-dot"></span>
					<span>{detail.category ? displayCategoryName(detail.category.name) : t('无分类')}</span>
				</button>
				<button type="button" class="lp-pj-status" tabindex={readonly ? -1 : undefined} onclick={readonly ? undefined : (e) => projectMenu(plugin, detail.project, e)}>
					<span>{detail.project.location?.archived ? t('已归档') : t(statusLabel(detail.project.status))}</span>
					{#if !readonly}<span class="lp-pj-chev" use:icon={'chevron-down'} aria-hidden="true"></span>{/if}
				</button>
			</div>
		</div>

		{#if !readonly && detail.goalEditable}
			<input class="lp-pj-goal-input lp-ink" type="text" placeholder={t('写一句目标')} bind:this={goalInput} value={goalDraft.value ?? stripInlineMarkdown(detail.goal)}
				onfocus={focusGoal}
				oninput={(e) => { goalDraft.value = e.currentTarget.value; }}
				onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { goalDraft.value = null; e.currentTarget.blur(); } }}
				onblur={(e) => void saveGoal(e.currentTarget)} />
		{:else if detail.goal}
			<div class="lp-pj-goal-ro lp-ink" role="link" tabindex={readonly ? -1 : 0}
				onclick={readonly ? undefined : (e) => void openPath(plugin.app, detail.project.path, e.ctrlKey || e.metaKey)}
				onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && void openPath(plugin.app, detail.project.path)}>{stripInlineMarkdown(detail.goal)}</div>
		{/if}

		{#each readonly ? [] : goalDraft.conflicts as conflict, i (conflict)}
			<div class="lp-pj-new">
				<span class="lp-pj-new-ic" use:icon={'triangle-alert'} aria-hidden="true"></span>
				<input type="text" class="lp-pj-inline-input lp-ink" readonly value={conflict}
					aria-label={t('这一行在笔记里已经变了，没有改动')}
					onkeydown={(e) => { if (e.key === 'Escape') goalDraft.conflicts.splice(i, 1); }} />
				<button type="button" class="clickable-icon" use:icon={'x'} aria-label={t('关闭')} onclick={() => goalDraft.conflicts.splice(i, 1)}></button>
			</div>
		{/each}
		{#if !readonly || detail.project.deadline}
			<div class="lp-pj-due">
				<span class="lp-pj-due-ic" use:icon={'flag'} aria-hidden="true"></span>
				{#if readonly}
					<span>{t('{d} 截止', { d: monthDay(detail.project.deadline!) })}</span>
				{:else}
					<DatePicker value={detail.project.deadline ?? ''} {today} {firstDay} label={t('设截止日')} variant="lp-pj-due-pick"
						text={detail.project.deadline ? t('{d} 截止', { d: monthDay(detail.project.deadline) }) : t('设截止日')}
						onPick={(d) => void plugin.actions.setProjectDeadline(detail.project.path, d || null, expectedFile)} />
				{/if}
				{#if detail.deadline && detail.project.status !== 'done'}
					{#if detail.deadline.overdue > 0}
						<span class="lp-pj-over">{t('已超期 {n} 天', { n: detail.deadline.overdue })}</span>
					{:else}
						<span class="lp-pj-due-left">{detail.deadline.daysLeft === 0 ? t('今天截止') : t('还有 {n} 天', { n: detail.deadline.daysLeft })}</span>
					{/if}
				{/if}
			</div>
		{/if}
	</header>

	{#if hasStats}
		<div class="lp-pj-stats">
			{#if detail.milestones.total > 0}
				<div class="lp-pj-stat">
					<span class="lp-pj-stat-text">{t('里程碑 {a} / {b}', { a: detail.milestones.done, b: detail.milestones.total })}</span>
					<span class="lp-pj-bar" role="progressbar" aria-valuenow={detail.milestones.done} aria-valuemax={detail.milestones.total}>
						<i style:width={`${milestonePct}%`}></i>
					</span>
					{#if timePct !== null}
						<span class="lp-pj-stat-sep">·</span>
						<span class="lp-pj-stat-muted">{t('时间 {p}%', { p: timePct })}</span>
						<span class="lp-pj-bar is-time" aria-hidden="true"><i style:width={`${timePct}%`}></i></span>
					{/if}
				</div>
			{/if}
			{#if detail.tasks.total > 0}
				<div class="lp-pj-stat">
					<span class="lp-pj-stat-k">{t('待办')}</span>
					<span>{t('已完成 {n}', { n: detail.tasks.done })}</span>
					<span class="lp-pj-stat-sep">·</span>
					<span>{t('未完成 {n}', { n: detail.tasks.total - detail.tasks.done })}</span>
				</div>
			{/if}
			{#if detail.schedules.count > 0 || detail.schedules.minutes > 0}
				<div class="lp-pj-stat">
					<span class="lp-pj-stat-k">{t('日程')}</span>
					<span>{t('{n} 次', { n: detail.schedules.count }, one(detail.schedules.count))}</span>
					<span class="lp-pj-stat-sep">·</span>
					<span>{t('{h} 小时', { h: hours(detail.schedules.minutes) })}</span>
				</div>
			{/if}
			{#if detail.first && detail.last}
				<div class="lp-pj-stat lp-pj-stat-dates">
					<span>{detail.first} → {detail.last}</span>
				</div>
			{/if}
		</div>
	{/if}

	{#if widgets.heatmap || widgets.trend}
		<div class="lp-pj-viz" class:is-pair={widgets.heatmap && widgets.trend}>
			{#if widgets.heatmap}
				<section class="lp-pj-viz-block lp-pj-heat" aria-label={t('每日投入热力图')}>
					<div class="lp-pj-viz-head lp-pj-head-top">
						<span class="lp-pj-viz-title">{t('每日投入热力图')}</span>
						<span class="lp-pj-heat-scale" aria-hidden="true">
							<span>{t('少')}</span>
							{#each [0, 1, 2, 3, 4] as lv (lv)}<i class="lp-pj-lv{lv}"></i>{/each}
							<span>{t('多')}</span>
						</span>
					</div>
					{#if !readonly}
						<div class="lp-pj-viz-head">
							<span class="lp-pj-viz-note">{heatHover ? heatText(heatHover) : '\u00a0'}</span>
						</div>
					{/if}
					<div class="lp-pj-heat-body">
						<div class="lp-pj-heat-days" aria-hidden="true">{#each heatDays as d, i (i)}<span>{d}</span>{/each}</div>
						<div class="lp-pj-heat-main">
							<div class="lp-pj-heat-months" style:grid-template-columns={monthWeeks.map((n) => `minmax(max-content, ${n}fr)`).join(' ')} aria-hidden="true">
								{#each labels as label, i (label.start)}
									<span style:justify-self={i === labels.length - 1 ? 'end' : 'start'}>{label.month}</span>
								{/each}
							</div>
							<svg class="lp-pj-heat-svg" viewBox="0 0 {heatW} {heatH}" role="img" aria-label={t('每日投入热力图')}
								onpointerleave={readonly ? undefined : () => { heatHover = null; }}>
								{#each detail.heatmap as week, w (w)}
									{#each week as c, d (c.date)}
										{#if !readonly && heatOpenable(c)}
											<rect class="lp-pj-lv{c.level} is-link" class:is-today={c.date === today}
												x={w * HEAT.step} y={d * HEAT.step} width={HEAT.cell} height={HEAT.cell} rx="2"
												role="button" tabindex="-1" aria-label={heatText(c)}
												onclick={(e) => void plugin.actions.openDaily(c.date, e.ctrlKey || e.metaKey)}
												onkeydown={(e) => { if (e.key === 'Enter') void plugin.actions.openDaily(c.date); }}
												onpointerenter={() => { heatHover = c; }}><title>{heatText(c)}</title></rect>
										{:else}
											<rect class="lp-pj-lv{c.level}" class:is-today={c.date === today} class:is-future={c.date > today} role="presentation"
												x={w * HEAT.step} y={d * HEAT.step} width={HEAT.cell} height={HEAT.cell} rx="2"
												onpointerenter={readonly ? undefined : () => { heatHover = c.date > today ? null : c; }}>{#if c.date <= today}<title>{heatText(c)}</title>{/if}</rect>
										{/if}
									{/each}
								{/each}
							</svg>
						</div>
					</div>
				</section>
			{/if}
			{#if widgets.trend}
				<section class="lp-pj-viz-block lp-pj-trend" aria-label={t('投入趋势')}>
					<div class="lp-pj-viz-head">
						<span class="lp-pj-viz-title">{t('投入趋势')}</span>
						{#if trendShown}<span class="lp-pj-viz-note">{trendText(trendShown)}</span>{/if}
					</div>
					{#if !readonly}
						<div class="lp-pj-trend-tools">
							<div class="lp-pj-pills" role="tablist">
								{#each GRAINS as [g, label] (g)}
									<button type="button" class="lp-pj-pill" class:is-active={grain === g} role="tab" aria-selected={grain === g}
										onclick={() => { grain = g; trendHover = null; }}>{t(label)}</button>
								{/each}
							</div>
							<div class="lp-pj-pills" role="tablist">
								{#each METRICS as [m, label] (m)}
									<button type="button" class="lp-pj-pill" class:is-active={metric === m} role="tab" aria-selected={metric === m}
										onclick={() => { metric = m; }}>{t(label)}</button>
								{/each}
							</div>
						</div>
					{/if}
					<svg class="lp-pj-trend-svg" viewBox="0 0 {points.length * 100} 100" preserveAspectRatio="none" role="img" aria-label={t('投入趋势')}
						onpointerleave={readonly ? undefined : () => { trendHover = null; }}>
						{#each points as p, i (p.key)}
							{@const h = barHeight(p)}
							<g class="lp-pj-trend-col" role="presentation" class:is-on={trendShown?.key === p.key} onpointerenter={readonly ? undefined : () => { trendHover = p.key; }}>
								<rect class="lp-pj-trend-hit" x={i * 100} y="0" width="100" height="100"></rect>
								<rect class="lp-pj-trend-bar" x={i * 100 + 26} y={100 - h} width="48" height={h}></rect>
								<title>{trendText(p)}</title>
							</g>
						{/each}
					</svg>
					<div class="lp-pj-trend-x" style:--lp-n={points.length} use:layoutTrend={grain} aria-hidden="true">
						{#each points as p, i (p.key)}
							{@const align = ticks.length === points.length ? ticks[i] : undefined}
							<span class:is-on={trendShown?.key === p.key} style:justify-self={align || null}
								style:width={align ? 'max-content' : null}>{align === '' ? '' : p.label}</span>
						{/each}
					</div>
				</section>
			{/if}
		</div>
	{/if}

	{#if !readonly || detail.milestones.total > 0 || (widgets.milestoneTrack && !!detail.milestoneTrack)}
	<section class="lp-pj-block lp-pj-milestones">
		<div class="lp-pj-block-head">
			<span class="lp-label">{t('里程碑')}</span>
			{#if detail.milestones.total > 0}
				<span class="lp-pj-count">{detail.milestones.done} / {detail.milestones.total}</span>
			{/if}
		</div>
		{#if widgets.milestoneTrack && detail.milestoneTrack}
			{@const track = detail.milestoneTrack}
			<div class="lp-pj-track">
				<svg class="lp-pj-track-svg" role="img" aria-label={t('里程碑刻度线')} onpointerleave={readonly ? undefined : () => { trackHover = null; }}>
					<line class="lp-pj-track-line" x1="0" x2="100%" y1="68%" y2="68%"></line>
					<line class="lp-pj-track-past" x1="0" x2="{track.todayRatio * 100}%" y1="68%" y2="68%"></line>
					<line class="lp-pj-track-tick" x1="0" x2="0" y1="52%" y2="84%"></line>
					<line class="lp-pj-track-tick" x1="100%" x2="100%" y1="52%" y2="84%"></line>
					<line class="lp-pj-track-now" x1="{track.todayRatio * 100}%" x2="{track.todayRatio * 100}%" y1="38%" y2="98%"></line>
					<text class="lp-pj-track-now-tx" x="{track.todayRatio * 100}%" y="26%" text-anchor={todayAnchor(track.todayRatio)}>{t('今天')}</text>
					{#each track.nodes as n, i (i)}
						<circle class="lp-pj-track-node" role="presentation" class:is-done={n.done} class:is-over={n.overdue} class:is-on={trackHover === n}
							cx="{n.ratio * 100}%" cy="68%" r=".34em"
							onpointerenter={readonly ? undefined : () => { trackHover = n; }}><title>{nodeText(n)}</title></circle>
					{/each}
				</svg>
				<div class="lp-pj-track-ends">
					<span>{monthDay(track.startDate)}</span>
					<span class="lp-pj-track-tip" class:is-over={!!trackHover?.overdue}>{trackHover ? nodeText(trackHover) : ''}</span>
					<span>{monthDay(track.endDate)}</span>
				</div>
			</div>
		{/if}
		{#if openMilestones.length > 0}
			<div class="lp-pj-ms-list" role="list">
				{#each milestoneRows as { m, rowId, conflict } (rowId)}
					{@const showInput = !readonly && (m === editing || conflict)}
					{@const pending = !readonly && msDrafts.pending(m, plugin.index)}
					{@const overdue = isTaskOverdue(m)}
					<div class="lp-row lp-pj-item lp-pj-ms-row lp-pc-task {colorCls}" class:is-editing={showInput} role="listitem"
						oncontextmenu={readonly || conflict ? undefined : (e) => taskMenu(plugin, m, e)}
						use:longpress={readonly || conflict ? null : (pos) => taskMenu(plugin, m, pos)}>
						<input type="checkbox" class="task-list-item-checkbox" checked={false}
							disabled={readonly || conflict}
							aria-label={t('做完')}
							onclick={readonly ? undefined : (e) => { e.preventDefault(); void plugin.actions.toggle(m); }} />
						<span class="lp-pj-flag" use:icon={'flag'} aria-label={t('里程碑')}></span>
						{#if showInput}
							<input class="lp-edit lp-ink" type="text" readonly={conflict} use:focusEl use:editInput.track
								oninput={(e) => { if (msSession) msSession.value = e.currentTarget.value; }}
								onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitEditMilestone(e.currentTarget); } if (e.key === 'Escape') { e.preventDefault(); endEditMilestone(); } }}
								onblur={(e) => void commitEditMilestone(e.currentTarget)} />
						{:else if pending}
							<input type="text" class="lp-pj-inline-input lp-t lp-ink is-editable" readonly value={pending} aria-label={t('里程碑')}
								onclick={() => startEditMilestone(m, rowId)}
								onkeydown={(e) => e.key === 'Enter' && startEditMilestone(m, rowId)} />
						{:else}
							<span class="lp-t" class:is-editable={!readonly} role="textbox" tabindex={readonly ? -1 : 0} aria-readonly={readonly ? 'true' : 'false'}
								onclick={readonly ? undefined : () => startEditMilestone(m, rowId)}
								onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startEditMilestone(m, rowId)}>
								<span class="lp-ink"><TaskTitle {plugin} text={taskShown(m).text} sourcePath={m.path} {readonly} /></span><TagPills {plugin} tags={taskShown(m).tags} />
							</span>
						{/if}
						{#if readonly || conflict}
							{#if m.date}<span class="lp-pj-ms-done-date" class:lp-pj-over={overdue}>{monthDay(m.date)}</span>{/if}
						{:else}
							<DatePicker value={m.date ?? ''} {today} {firstDay} label={t('改日期')} variant={overdue ? 'lp-pj-ms-date is-over' : 'lp-pj-ms-date'}
								text={m.date ? monthDay(m.date) : t('改日期')}
								onPick={(d) => void changeMilestoneDate(m, d)} />
						{/if}
					</div>
				{/each}
			</div>
		{/if}
		{#each readonly ? [] : msDrafts.failed as session (session)}
			<div class="lp-pj-new lp-pj-ms-recover">
				<span class="lp-pj-new-ic" use:icon={'flag'} aria-hidden="true"></span>
				<input type="text" class="lp-pj-inline-input lp-ink" aria-label={t('里程碑')} value={session.value}
					oninput={(e) => { session.value = e.currentTarget.value; }}
					onkeydown={(e) => {
						if (e.isComposing) return;
						if (e.key === 'Enter') {
							e.preventDefault();
							if (session.value.trim() && canWrite(e.currentTarget)) void msDrafts.retry(session);
						}
						if (e.key === 'Escape') { e.preventDefault(); msDrafts.entries.delete(session); }
					}} />
			</div>
		{/each}
		{#if doneMilestones.length > 0}
			{#if !readonly}
				<button type="button" class="lp-pj-fold-btn" aria-expanded={doneMilestonesOpen}
					onclick={() => { doneMilestonesOpen = !doneMilestonesOpen; }}>
					<span class="lp-pj-chev" class:is-open={doneMilestonesOpen} use:icon={'chevron-right'} aria-hidden="true"></span>
					<span>{t('已完成 {n} 个', { n: doneMilestones.length })}</span>
				</button>
			{/if}
			{#if readonly || doneMilestonesOpen}
				<div class="lp-pj-ms-list" role="list">
					{#each doneMilestones as m (msKey(m))}
						<div class="lp-row lp-pj-item lp-pj-ms-row lp-pc-task {colorCls} is-done" role="listitem"
							oncontextmenu={readonly ? undefined : (e) => taskMenu(plugin, m, e)} use:longpress={readonly ? null : (pos) => taskMenu(plugin, m, pos)}>
							<input type="checkbox" class="task-list-item-checkbox" checked={true}
								disabled={readonly}
								aria-label={t('标为未完成')}
								onclick={readonly ? undefined : (e) => { e.preventDefault(); void plugin.actions.toggle(m); }} />
							<span class="lp-pj-flag" use:icon={'flag'} aria-label={t('里程碑')}></span>
							<span class="lp-t" role="link" tabindex={readonly ? -1 : 0}
								onclick={readonly ? undefined : (e) => void openTask(plugin.app, m, e.ctrlKey || e.metaKey)}
								onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && void openTask(plugin.app, m)}>
								<span class="lp-ink"><TaskTitle {plugin} text={taskShown(m).text} sourcePath={m.path} {readonly} /></span><TagPills {plugin} tags={taskShown(m).tags} />
							</span>
							{#if m.date}<span class="lp-pj-ms-done-date">{monthDay(m.date)}</span>{/if}
						</div>
					{/each}
				</div>
			{/if}
		{/if}
		{#if !readonly}
			<div class="lp-pj-new">
				<span class="lp-pj-new-ic" use:icon={'plus'} aria-hidden="true"></span>
				<input type="text" class="lp-pj-inline-input lp-ink" placeholder={t('添加里程碑')} bind:value={milestoneName.value}
					onkeydown={(e) => { if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); void addMilestone(e.currentTarget); } }} />
				<DatePicker value={milestoneDate} {today} {firstDay} label={t('改日期')} variant="lp-pj-new-date" showIcon
					text={milestoneDate ? monthDay(milestoneDate) : ''}
					onPick={(d) => { milestoneDate = d; }} />
			</div>
		{/if}
	</section>
	{/if}

	<section class="lp-pj-block lp-pj-timeline">
		{#if !readonly}
			<div class="lp-pj-filter">
				<div class="lp-pj-pills" role="tablist">
					{#each KINDS as [k, label] (k)}
						<button type="button" class="lp-pj-pill" class:is-active={kind === k} role="tab" aria-selected={kind === k}
							onclick={() => { kind = k; }}>{t(label, undefined, 'filter')}</button>
					{/each}
				</div>
				<button type="button" class="lp-pj-open-toggle" class:is-active={openOnly} aria-pressed={openOnly}
					onclick={() => { openOnly = !openOnly; }}>
					<span class="lp-pj-toggle-dot" aria-hidden="true"></span>
					<span>{t('只看未完成的')}</span>
				</button>
			</div>

			<div class="lp-pj-new">
				<span class="lp-pj-new-ic" use:icon={'plus'} aria-hidden="true"></span>
				<input type="text" class="lp-pj-inline-input lp-ink" placeholder={t('添加待办')} bind:value={taskDraft.value}
					onkeydown={(e) => { if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); void addTask(e.currentTarget); } }} />
			</div>
		{/if}

		{#if feed.undated.length > 0}
			<div class="lp-pj-month-group">
				<div class="lp-pj-month">{t('没有日期')}</div>
				<div class="lp-pj-rows" role="list">{#each feed.undated as item, i (i)}{@render feedRow(item)}{/each}</div>
			</div>
		{/if}

		{@render feedMonths(feed.upcoming)}

		{#if feed.upcoming.length > 0 || past.length > 0}
			<div class="lp-pj-today"><span>{t('今天')} {today.slice(5)}</span></div>
		{/if}

		{@render feedMonths(past)}

		{#if hasEarlier}
			<button type="button" class="lp-pj-more" onclick={() => { monthsBack += 3; }}>{t('更早')}</button>
		{/if}
	</section>
</div>
