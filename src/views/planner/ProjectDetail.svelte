<script lang="ts">
	// 单项目详情页：抬头（分类色点、项目名、状态、终点一句话、截止与倒计时）、四组统计、
	// 两张可关的图（16 周每日热力图、周 / 月趋势）、里程碑（刻度线、可勾/原地改名/改日期/添加）、
	// 以及按「年 / 月 / 日」以今天为界两头排的待办与日程时间线。整页不套框，靠细线和留白分区；选日期一律用 DatePicker。
	import { Menu } from 'obsidian';
	import type LexDaysPlugin from '../../main';
	import type { Task } from '../../data/index';
	import { addMonths, weekday } from '../../domain/dates';
	import { stripInlineMarkdown } from '../../domain/markdown';
	import { groupFeed, statusLabel, type FeedFilter, type ProjectStatus } from '../../domain/project';
	import type { HeatmapCell, TrendPoint } from '../../domain/project-stats';
	import type { Schedule } from '../../domain/schedule';
	import { isCancelled, isDone, isOpen } from '../../domain/task';
	import { displayCategoryName, monthDay, t, words, yearMonth } from '../../i18n';
	import type { FeedItem, ProjectDetailModel } from '../../stores/projects';
	import DatePicker from '../DatePicker.svelte';
	import { categoryMenu, editableTaskText, icon, longpress, openLine, openPath, openTask, scheduleMenu, taskMenu, taskParts, type MenuTrigger } from '../shared';
	import TagPills from '../TagPills.svelte';
	import { plainLinks } from '../../data/projects';
	import { displayTags } from '../../domain/category';

	let { plugin, detail, today }: { plugin: LexDaysPlugin; detail: ProjectDetailModel; today: string } = $props();

	const STATUSES: ProjectStatus[] = ['active', 'paused', 'done'];
	const KINDS: [FeedFilter['kind'], string][] = [['all', '全部'], ['task', '待办'], ['schedule', '日程'], ['milestone', '里程碑']];

	let kind = $state<FeedFilter['kind']>('all');
	let openOnly = $state(false);
	let monthsBack = $state(3);
	let goalDraft = $state<string | null>(null);
	let doneMilestonesOpen = $state(false);

	// 里程碑原地改名
	let editMsKey = $state<string | null>(null);
	let editMsVal = $state('');
	let msBusy = false;

	// 新增里程碑 / 时间线快速添加待办
	let milestoneName = $state('');
	let milestoneDate = $state('');
	let taskDraft = $state('');

	// 切到另一个项目时，重置筛选与草稿
	let lastPath = '';
	$effect(() => {
		const p = detail.project.path;
		if (p === lastPath) return;
		lastPath = p;
		kind = 'all';
		openOnly = false;
		monthsBack = 3;
		goalDraft = null;
		editMsKey = null;
		milestoneName = '';
		milestoneDate = '';
		taskDraft = '';
		heatHover = null;
		trendHover = null;
		trackHover = null;
	});

	const colorCls = $derived(`lp-pc-${detail.category?.color ?? 'gray'}`);
	const feed = $derived(groupFeed(detail.items, today, { kind, openOnly }));
	const pastFrom = $derived(addMonths(today, -(monthsBack - 1)).slice(0, 7));
	const past = $derived(feed.past.filter((m) => m.ym >= pastFrom));
	const hasEarlier = $derived(feed.past.length > past.length);
	const openMilestones = $derived(detail.milestoneList.filter((m) => isOpen(m.status)));
	const doneMilestones = $derived(detail.milestoneList.filter((m) => isDone(m.status)));
	const hasStats = $derived(
		detail.milestones.total > 0 || detail.tasks.total > 0 || detail.schedules.count > 0
		|| detail.schedules.minutes > 0 || (!!detail.first && !!detail.last),
	);
	const milestonePct = $derived(detail.milestones.total ? Math.round((detail.milestones.done / detail.milestones.total) * 100) : 0);
	const timePct = $derived(detail.time !== undefined ? Math.round(detail.time * 100) : null);

	const hours = (minutes: number) => Math.round((minutes / 60) * 10) / 10;
	const dayLabel = (date: string) => `${date.slice(5)} ${words.weekday(weekday(date))}`;
	const taskShown = (task: Task) => taskParts(task, plugin.settings.categories);
	const msKey = (m: Task) => `${m.path}:${m.line}`;

	function focusEl(node: HTMLInputElement) {
		window.setTimeout(() => {
			node.focus();
			node.setSelectionRange(node.value.length, node.value.length);
		}, 0);
	}

	function statusMenu(at: MenuTrigger) {
		const menu = new Menu();
		for (const s of STATUSES) {
			menu.addItem((i) => i.setTitle(t(statusLabel(s))).setChecked(s === detail.project.status)
				.onClick(() => void plugin.actions.setProjectStatus(detail.project.path, s)));
		}
		if (at instanceof MouseEvent) { at.preventDefault(); menu.showAtMouseEvent(at); } else menu.showAtPosition(at);
	}

	async function saveGoal() {
		const text = goalDraft;
		goalDraft = null;
		if (text === null || text.trim() === detail.goal) return;
		await plugin.actions.setProjectGoal(detail.project.path, text);
	}

	function startEditMilestone(m: Task) {
		if (!isOpen(m.status)) return;
		editMsKey = msKey(m);
		editMsVal = editableTaskText(m);
	}

	async function commitEditMilestone(m: Task) {
		if (msBusy || editMsKey !== msKey(m)) return;
		const v = editMsVal.trim();
		const orig = editableTaskText(m).trim();
		editMsKey = null;
		if (!v || v === orig) return;
		msBusy = true;
		try { await plugin.actions.editTaskText(m, v); } finally { msBusy = false; }
	}

	async function changeMilestoneDate(m: Task, next: string) {
		if (!next) {
			if (m.due) await plugin.actions.clearDue(m);
			return;
		}
		if (next !== m.date) await plugin.actions.reschedule(m, next);
	}

	async function addMilestone() {
		if (!milestoneName.trim()) return;
		const [name, date] = [milestoneName, milestoneDate];
		milestoneName = '';
		milestoneDate = '';
		await plugin.actions.addProjectMilestone(detail.project.path, name, date || undefined);
	}

	async function addTask() {
		if (!taskDraft.trim()) return;
		const text = taskDraft.trim();
		taskDraft = '';
		await plugin.actions.addProjectTask(detail.project.path, today, text);
	}

	function scheduleTime(s: Schedule): string {
		if (!s.end) return s.start;
		return s.endDate && s.endDate !== s.date ? `${s.start} – ${s.endDate.slice(5)} ${s.end}` : `${s.start}–${s.end}`;
	}

	function openSchedule(s: Schedule, newLeaf = false) {
		const p = plugin.index.dailyPath(s.date);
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
			oncontextmenu={(e) => taskMenu(plugin, task, e)} use:longpress={(pos) => taskMenu(plugin, task, pos)}>
			<input type="checkbox" class="task-list-item-checkbox" checked={closed} data-task={cancel ? '-' : undefined}
				aria-label={closed ? t('标为没做完') : t('做完')}
				onclick={(e) => { e.preventDefault(); void plugin.actions.toggle(task); }} />
			{#if item.kind === 'milestone'}<span class="lp-pj-flag" use:icon={'flag'} aria-label={t('里程碑')}></span>{/if}
			<span class="lp-t" role="link" tabindex="0"
				onclick={(e) => void openTask(plugin.app, task, e.ctrlKey || e.metaKey)}
				onkeydown={(e) => e.key === 'Enter' && void openTask(plugin.app, task)}
			>{#if task.time}<span class="lp-time lp-ink">{task.time}{task.end ? `–${task.end}` : ''}</span>{/if}<span class="lp-ink">{taskShown(task).text}</span><TagPills {plugin} tags={taskShown(task).tags} />{#if task.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}</span>
		</div>
	{:else if item.schedule}
		{@const s = item.schedule}
		{@const sched = displayTags(s.title, plugin.settings.categories)}
		<div class="lp-row lp-pj-item is-sched {colorCls}" role="listitem"
			oncontextmenu={(e) => scheduleMenu(plugin, s, e)} use:longpress={(pos) => scheduleMenu(plugin, s, pos)}>
			<span class="lp-pj-sbar" aria-hidden="true"></span>
			<span class="lp-t" role="link" tabindex="0"
				onclick={(e) => openSchedule(s, e.ctrlKey || e.metaKey)}
				onkeydown={(e) => e.key === 'Enter' && openSchedule(s)}
			><span class="lp-pj-stime">{scheduleTime(s)}</span><span class="lp-pj-stitle">{plainLinks(sched.text, plugin.projects)}<TagPills {plugin} tags={sched.tags} /></span></span>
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
					<div class="lp-pj-date" class:is-today={day.date === today} class:is-over={dayOverdue}>{dayLabel(day.date)}</div>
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
				<button type="button" class="lp-pj-dot-btn" aria-label={t('分类')}
					onclick={(e) => categoryMenu(plugin, { kind: 'project', path: detail.project.path }, detail.category, e)}>
					<span class="lp-pj-dot"></span>
				</button>
				<h2 class="lp-pj-name lp-ink">{detail.project.name}</h2>
			</div>
			<div class="lp-pj-head-controls">
				<button type="button" class="lp-pj-chip"
					onclick={(e) => categoryMenu(plugin, { kind: 'project', path: detail.project.path }, detail.category, e)}>
					<span class="lp-pj-dot"></span>
					<span>{detail.category ? displayCategoryName(detail.category.name) : t('无分类')}</span>
				</button>
				<button type="button" class="lp-pj-status" onclick={(e) => statusMenu(e)}>
					<span>{t(statusLabel(detail.project.status))}</span>
					<span class="lp-pj-chev" use:icon={'chevron-down'} aria-hidden="true"></span>
				</button>
			</div>
		</div>

		{#if detail.goalEditable}
			<input class="lp-pj-goal-input lp-ink" type="text" placeholder={t('写一句目标')} value={goalDraft ?? stripInlineMarkdown(detail.goal)}
				onfocus={() => { goalDraft = detail.goal; }}
				oninput={(e) => { goalDraft = e.currentTarget.value; }}
				onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { goalDraft = null; e.currentTarget.blur(); } }}
				onblur={() => void saveGoal()} />
		{:else if detail.goal}
			<div class="lp-pj-goal-ro lp-ink" role="link" tabindex="0"
				onclick={(e) => void openPath(plugin.app, detail.project.path, e.ctrlKey || e.metaKey)}
				onkeydown={(e) => e.key === 'Enter' && void openPath(plugin.app, detail.project.path)}>{stripInlineMarkdown(detail.goal)}</div>
		{/if}

		<div class="lp-pj-due">
			<span class="lp-pj-due-ic" use:icon={'flag'} aria-hidden="true"></span>
			<DatePicker value={detail.project.deadline ?? ''} {today} {firstDay} label={t('设截止日')} variant="lp-pj-due-pick"
				text={detail.project.deadline ? t('{d} 截止', { d: monthDay(detail.project.deadline) }) : t('设截止日')}
				onPick={(d) => void plugin.actions.setProjectDeadline(detail.project.path, d || null)} />
			{#if detail.deadline && detail.project.status !== 'done'}
				{#if detail.deadline.overdue > 0}
					<span class="lp-pj-over">{t('已超期 {n} 天', { n: detail.deadline.overdue })}</span>
				{:else}
					<span class="lp-pj-due-left">{detail.deadline.daysLeft === 0 ? t('今天截止') : t('还有 {n} 天', { n: detail.deadline.daysLeft })}</span>
				{/if}
			{/if}
		</div>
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
					<span>{t('做完 {n}', { n: detail.tasks.done })}</span>
					<span class="lp-pj-stat-sep">·</span>
					<span>{t('没做完 {n}', { n: detail.tasks.total - detail.tasks.done })}</span>
				</div>
			{/if}
			{#if detail.schedules.count > 0 || detail.schedules.minutes > 0}
				<div class="lp-pj-stat">
					<span class="lp-pj-stat-k">{t('日程')}</span>
					<span>{t('{n} 次', { n: detail.schedules.count })}</span>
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
					<div class="lp-pj-viz-head">
						<span class="lp-pj-viz-title">{t('每日投入热力图')}</span>
						{#if heatHover}
							<span class="lp-pj-viz-note">{heatText(heatHover)}</span>
						{:else}
							<span class="lp-pj-viz-note lp-pj-heat-scale" aria-hidden="true">
								<span>{t('少')}</span>
								{#each [0, 1, 2, 3, 4] as lv (lv)}<i class="lp-pj-lv{lv}"></i>{/each}
								<span>{t('多')}</span>
							</span>
						{/if}
					</div>
					<div class="lp-pj-heat-body">
						<div class="lp-pj-heat-days" aria-hidden="true">{#each heatDays as d, i (i)}<span>{d}</span>{/each}</div>
						<div class="lp-pj-heat-main">
							<div class="lp-pj-heat-months" style:--lp-n={detail.heatmap.length} aria-hidden="true">{#each heatMonths as m, i (i)}<span>{m}</span>{/each}</div>
							<svg class="lp-pj-heat-svg" viewBox="0 0 {heatW} {heatH}" role="img" aria-label={t('每日投入热力图')}
								onpointerleave={() => { heatHover = null; }}>
								{#each detail.heatmap as week, w (w)}
									{#each week as c, d (c.date)}
										{#if heatOpenable(c)}
											<rect class="lp-pj-lv{c.level} is-link" class:is-today={c.date === today}
												x={w * HEAT.step} y={d * HEAT.step} width={HEAT.cell} height={HEAT.cell} rx="2"
												role="button" tabindex="-1" aria-label={heatText(c)}
												onclick={(e) => void plugin.actions.openDaily(c.date, e.ctrlKey || e.metaKey)}
												onkeydown={(e) => { if (e.key === 'Enter') void plugin.actions.openDaily(c.date); }}
												onpointerenter={() => { heatHover = c; }}><title>{heatText(c)}</title></rect>
										{:else}
											<rect class="lp-pj-lv{c.level}" class:is-today={c.date === today} class:is-future={c.date > today} role="presentation"
												x={w * HEAT.step} y={d * HEAT.step} width={HEAT.cell} height={HEAT.cell} rx="2"
												onpointerenter={() => { heatHover = c.date > today ? null : c; }}>{#if c.date <= today}<title>{heatText(c)}</title>{/if}</rect>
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
					<svg class="lp-pj-trend-svg" viewBox="0 0 {points.length * 100} 100" preserveAspectRatio="none" role="img" aria-label={t('投入趋势')}
						onpointerleave={() => { trendHover = null; }}>
						{#each points as p, i (p.key)}
							{@const h = barHeight(p)}
							<g class="lp-pj-trend-col" role="presentation" class:is-on={trendShown?.key === p.key} onpointerenter={() => { trendHover = p.key; }}>
								<rect class="lp-pj-trend-hit" x={i * 100} y="0" width="100" height="100"></rect>
								<rect class="lp-pj-trend-bar" x={i * 100 + 26} y={100 - h} width="48" height={h}></rect>
								<title>{trendText(p)}</title>
							</g>
						{/each}
					</svg>
					<div class="lp-pj-trend-x" style:--lp-n={points.length} aria-hidden="true">
						{#each points as p (p.key)}<span class:is-on={trendShown?.key === p.key}>{p.label}</span>{/each}
					</div>
				</section>
			{/if}
		</div>
	{/if}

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
				<svg class="lp-pj-track-svg" role="img" aria-label={t('里程碑刻度线')} onpointerleave={() => { trackHover = null; }}>
					<line class="lp-pj-track-line" x1="0" x2="100%" y1="68%" y2="68%"></line>
					<line class="lp-pj-track-past" x1="0" x2="{track.todayRatio * 100}%" y1="68%" y2="68%"></line>
					<line class="lp-pj-track-tick" x1="0" x2="0" y1="52%" y2="84%"></line>
					<line class="lp-pj-track-tick" x1="100%" x2="100%" y1="52%" y2="84%"></line>
					<line class="lp-pj-track-now" x1="{track.todayRatio * 100}%" x2="{track.todayRatio * 100}%" y1="38%" y2="98%"></line>
					<text class="lp-pj-track-now-tx" x="{track.todayRatio * 100}%" y="26%" text-anchor={todayAnchor(track.todayRatio)}>{t('今天')}</text>
					{#each track.nodes as n, i (i)}
						<circle class="lp-pj-track-node" role="presentation" class:is-done={n.done} class:is-over={n.overdue} class:is-on={trackHover === n}
							cx="{n.ratio * 100}%" cy="68%" r=".34em"
							onpointerenter={() => { trackHover = n; }}><title>{nodeText(n)}</title></circle>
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
				{#each openMilestones as m (msKey(m))}
					{@const k = msKey(m)}
					{@const overdue = isTaskOverdue(m)}
					<div class="lp-row lp-pj-item lp-pj-ms-row lp-pc-task {colorCls}" class:is-editing={editMsKey === k} role="listitem"
						oncontextmenu={(e) => taskMenu(plugin, m, e, { onEdit: () => startEditMilestone(m) })}
						use:longpress={(pos) => taskMenu(plugin, m, pos, { onEdit: () => startEditMilestone(m) })}>
						<input type="checkbox" class="task-list-item-checkbox" checked={false}
							aria-label={t('做完')}
							onclick={(e) => { e.preventDefault(); void plugin.actions.toggle(m); }} />
						<span class="lp-pj-flag" use:icon={'flag'} aria-label={t('里程碑')}></span>
						{#if editMsKey === k}
							<input class="lp-edit lp-ink" type="text" bind:value={editMsVal} use:focusEl
								onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitEditMilestone(m); } if (e.key === 'Escape') { e.preventDefault(); editMsKey = null; } }}
								onblur={() => void commitEditMilestone(m)} />
						{:else}
							<span class="lp-t is-editable" role="textbox" tabindex="0" aria-readonly="false"
								onclick={() => startEditMilestone(m)}
								onkeydown={(e) => e.key === 'Enter' && startEditMilestone(m)}>
								<span class="lp-ink">{taskShown(m).text}</span><TagPills {plugin} tags={taskShown(m).tags} />
							</span>
						{/if}
						<DatePicker value={m.date ?? ''} {today} {firstDay} label={t('改日期')} variant={overdue ? 'lp-pj-ms-date is-over' : 'lp-pj-ms-date'}
							text={m.date ? monthDay(m.date) : t('改日期')}
							onPick={(d) => void changeMilestoneDate(m, d)} />
					</div>
				{/each}
			</div>
		{/if}
		{#if doneMilestones.length > 0}
			<button type="button" class="lp-pj-fold-btn" aria-expanded={doneMilestonesOpen}
				onclick={() => { doneMilestonesOpen = !doneMilestonesOpen; }}>
				<span class="lp-pj-chev" class:is-open={doneMilestonesOpen} use:icon={'chevron-right'} aria-hidden="true"></span>
				<span>{t('已完成 {n} 个', { n: doneMilestones.length })}</span>
			</button>
			{#if doneMilestonesOpen}
				<div class="lp-pj-ms-list" role="list">
					{#each doneMilestones as m (msKey(m))}
						<div class="lp-row lp-pj-item lp-pj-ms-row lp-pc-task {colorCls} is-done" role="listitem"
							oncontextmenu={(e) => taskMenu(plugin, m, e)} use:longpress={(pos) => taskMenu(plugin, m, pos)}>
							<input type="checkbox" class="task-list-item-checkbox" checked={true}
								aria-label={t('标为没做完')}
								onclick={(e) => { e.preventDefault(); void plugin.actions.toggle(m); }} />
							<span class="lp-pj-flag" use:icon={'flag'} aria-label={t('里程碑')}></span>
							<span class="lp-t" role="link" tabindex="0"
								onclick={(e) => void openTask(plugin.app, m, e.ctrlKey || e.metaKey)}
								onkeydown={(e) => e.key === 'Enter' && void openTask(plugin.app, m)}>
								<span class="lp-ink">{taskShown(m).text}</span><TagPills {plugin} tags={taskShown(m).tags} />
							</span>
							{#if m.date}<span class="lp-pj-ms-done-date">{monthDay(m.date)}</span>{/if}
						</div>
					{/each}
				</div>
			{/if}
		{/if}
		<div class="lp-pj-new">
			<span class="lp-pj-new-ic" use:icon={'plus'} aria-hidden="true"></span>
			<input type="text" class="lp-pj-inline-input lp-ink" placeholder={t('添加里程碑')} bind:value={milestoneName}
				onkeydown={(e) => { if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); void addMilestone(); } }} />
			<DatePicker value={milestoneDate} {today} {firstDay} label={t('改日期')} variant="lp-pj-new-date" showIcon
				text={milestoneDate ? monthDay(milestoneDate) : ''}
				onPick={(d) => { milestoneDate = d; }} />
		</div>
	</section>

	<section class="lp-pj-block lp-pj-timeline">
		<div class="lp-pj-filter">
			<div class="lp-pj-pills" role="tablist">
				{#each KINDS as [k, label] (k)}
					<button type="button" class="lp-pj-pill" class:is-active={kind === k} role="tab" aria-selected={kind === k}
						onclick={() => { kind = k; }}>{t(label)}</button>
				{/each}
			</div>
			<button type="button" class="lp-pj-open-toggle" class:is-active={openOnly} aria-pressed={openOnly}
				onclick={() => { openOnly = !openOnly; }}>
				<span class="lp-pj-toggle-dot" aria-hidden="true"></span>
				<span>{t('只看没做完的')}</span>
			</button>
		</div>

		<div class="lp-pj-new">
			<span class="lp-pj-new-ic" use:icon={'plus'} aria-hidden="true"></span>
			<input type="text" class="lp-pj-inline-input lp-ink" placeholder={t('添加待办')} bind:value={taskDraft}
				onkeydown={(e) => { if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); void addTask(); } }} />
		</div>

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
