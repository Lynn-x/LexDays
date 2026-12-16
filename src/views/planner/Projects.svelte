<script lang="ts">
	// 项目页两层容器：第一层多项目总览（按进行中 / 暂停 / 已完成分区，一个项目一行、细线分隔，不套框）；点一行进入第二层单项目详情（ProjectDetail）。
	// 总览自上而下四段，每段都能在设置「项目」页签里关：关键数字 → 对开的图（近 8 周跨项目趋势堆叠柱 + 近 30 天占比条）
	// → 对开的栏目（近期里程碑和截止日 + 近期日程）→ 项目条目（做什么｜做了多少｜什么时候三栏）。数据口径全在 stores/projects。
	import { Menu } from 'obsidian';
	import type LexDaysPlugin from '../../main';
	import type { Task } from '../../data/index';
	import { plainLinks } from '../../data/projects';
	import { displayTags, categoryTone } from '../../domain/category';
	import { todayYmd, weekday } from '../../domain/dates';
	import { stripInlineMarkdown } from '../../domain/markdown';
	import { statusLabel, type ProjectStatus } from '../../domain/project';
	import type { ActivityLevel, SparklineCell } from '../../domain/project-stats';
	import { scheduleKey, schedulePath, type Schedule } from '../../domain/schedule';
	import { monthDay, t, words } from '../../i18n';
	import { projectDetail, projectsFigures, projectsOverview, projectsSchedules, projectsShare, projectsTrend, projectsUpcoming, type ProjectSummary, type UpcomingRow, type UpcomingScheduleRow } from '../../stores/projects';
	import { projectTip } from '../projectTip';
	import { icon, longpress, openLine, openPath, scheduleMenu, taskMenu, taskParts, type MenuTrigger } from '../shared';
	import TagPills from '../TagPills.svelte';
	import { suggestNoteTags } from '../noteTagField';
	import ProjectDetail from './ProjectDetail.svelte';

	let { plugin, tick, path, creating = false, onOpen = () => {}, onCreating = () => {}, readonly = false }:
		{ plugin: LexDaysPlugin; tick: number; path: string | null; creating?: boolean; onOpen?: (path: string | null) => void; onCreating?: (on: boolean) => void; readonly?: boolean } = $props();

	const STATUSES: ProjectStatus[] = ['active', 'paused', 'done'];
	const today = $derived.by(() => { void tick; return todayYmd(); });

	const overview = $derived.by(() => { void tick; return projectsOverview(plugin, today); });
	const total = $derived(STATUSES.reduce((n, s) => n + overview[s].length, 0));
	const widgets = $derived.by(() => { void tick; return { ...plugin.settings.projectWidgets }; });

	// 三处图共用一个高亮：停在堆叠柱的一段、占比条的一段或图例的一行，同一个项目一起亮，其余变淡
	let focus = $state<string | null>(null);
	const hours1 = (h: number) => Math.round(h * 10) / 10;

	// ① 关键数字：是 0 的不出；剩下不到 2 个整排不出（只剩「进行中」会和下面分区标题重复）
	type Fig = { key: string; value: number; label: string; unit?: string; span?: string };
	const figs = $derived.by((): Fig[] => {
		void tick;
		if (!widgets.overviewFigures) return [];
		const sums = projectsFigures(plugin, today);
		const openTasks = overview.active.reduce((n, s) => n + s.tasks.total - s.tasks.done, 0);
		const span = t('近 30 天');
		const all: Fig[] = [
			{ key: 'active', value: overview.active.length, label: t('进行中') },
			{ key: 'open', value: openTasks, label: t('没做完的待办') },
			{ key: 'done', value: sums.doneTasks, label: t('完成待办'), span },
			{ key: 'hours', value: hours1(sums.hours), label: t('投入时长'), unit: t('小时'), span },
			{ key: 'week', value: sums.weekActive, label: t('本周活跃') },
		];
		const shown = all.filter((f) => f.key === 'active' || f.value > 0);
		return shown.length >= 2 ? shown : [];
	});

	// ② 左：近 8 周跨项目趋势。每周占 100 宽、柱宽 48、最高 96（和详情页的柱状图同一套数），柱内一个项目一段
	type Metric = 'hours' | 'doneTasks';
	const METRICS: [Metric, string][] = [['hours', '投入时长'], ['doneTasks', '完成待办']];
	const trend = $derived.by(() => { void tick; return widgets.overviewTrend ? projectsTrend(plugin, today) : null; });
	let picked = $state<Metric | null>(null);
	let weekHover = $state<string | null>(null);
	const metricOn = $derived<Record<Metric, boolean>>({ hours: !!trend?.hours.some((v) => v > 0), doneTasks: !!trend?.doneTasks.some((v) => v > 0) });
	// 没点过就跟数据走：有时长看时长，否则看完成数；点过的那一项后来全是 0 也退回来
	const metric = $derived<Metric>(picked && metricOn[picked] ? picked : metricOn.hours || !metricOn.doneTasks ? 'hours' : 'doneTasks');
	const valueText = (v: number, m: Metric) => (m === 'hours' ? t('{h} 小时', { h: hours1(v) }) : t('完成待办 {n}', { n: v }));
	const trendMax = $derived(Math.max(0, ...(trend?.[metric] ?? [])));
	const shownWeek = $derived(trend ? (trend.weeks.findIndex((w) => w.key === weekHover) + 1 || trend.weeks.length) - 1 : -1);
	/** 第 i 周的各段，自下而上：8 周合计最大的项目垫底；合计有数而不足 3 的柱抬到 3；段与段之间留 1 个单位的缝 */
	const stacks = $derived.by(() => {
		if (!trend) return [];
		return trend.weeks.map((_, i) => {
			const total = trend[metric][i] ?? 0;
			if (trendMax <= 0 || total <= 0) return [];
			const k = Math.max(3, (total / trendMax) * 96) / total;
			const parts = trend.series.map((s) => ({ projectPath: s.projectPath, name: s.name, color: s.color, value: s[metric][i] ?? 0 })).filter((x) => x.value > 0);
			let base = 100;
			return parts.map((x, n) => {
				const h = x.value * k, gap = n < parts.length - 1 && h > 2 ? 1 : 0;
				base -= h;
				return { ...x, y: base + gap, h: h - gap };
			});
		});
	});

	// ② 右：近 30 天跨项目投入占比。每段记下自己从哪里起，分段条按比例横着排
	const share = $derived.by(() => { void tick; return widgets.overviewShare ? projectsShare(plugin, today) : null; });
	const hasShare = $derived(!!share && share.total > 0);
	const shareSegs = $derived.by(() => {
		let x = 0;
		return (share?.segments ?? []).map((seg) => { const at = x; x += seg.ratio; return { ...seg, x: at }; });
	});
	const shareValue = (v: number) => (share?.mode === 'hours' ? t('{h} 小时', { h: hours1(v) }) : t('做完 {n}', { n: v }));
	const percent = (ratio: number) => { const p = Math.round(ratio * 100); return p < 1 ? '<1%' : `${p}%`; };

	// ③ 近期里程碑（含项目截止日）、近期日程：各先出 6 条，多的点「还有 n 个」在原地展开；同一天的日期只写一次
	const UP_LIMIT = 6;
	let moreNodes = $state(false);
	let moreScheds = $state(false);
	const nodes = $derived.by(() => { void tick; return widgets.overviewMilestones ? projectsUpcoming(plugin, today) : []; });
	const scheds = $derived.by(() => { void tick; return widgets.overviewSchedules ? projectsSchedules(plugin, today) : []; });
	function byDay<T>(rows: T[], dateOf: (row: T) => string): { date: string; rows: T[] }[] {
		const out: { date: string; rows: T[] }[] = [];
		for (const row of rows) {
			const date = dateOf(row), last = out[out.length - 1];
			if (last?.date === date) last.rows.push(row); else out.push({ date, rows: [row] });
		}
		return out;
	}
	const nodeDays = $derived(byDay<UpcomingRow>(readonly || moreNodes ? nodes : nodes.slice(0, UP_LIMIT), (r) => r.node.date));
	const schedDays = $derived(byDay<UpcomingScheduleRow>(readonly || moreScheds ? scheds : scheds.slice(0, UP_LIMIT), (r) => r.schedule.date));
	const dayLabel = (date: string) => `${date.slice(5)} ${words.weekday(weekday(date))}`;
	const taskText = (task: Task) => taskParts(task, plugin.settings.categories);
	const tone = (color: string | undefined) => `lp-pc-${color ?? 'gray'}`;
	function schedDisplay(rawTitle: string): { text: string; tags: string[] } {
		const { text, tags } = displayTags(rawTitle, plugin.settings.categories);
		let rest = text;
		while (true) {
			const m = /^(.+?)\s+\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]\s*$/.exec(rest);
			if (!m || !plugin.projects.resolve(m[2]!) || !m[1]!.trim()) break;
			rest = m[1]!.trim();
		}
		return { text: plainLinks(rest, plugin.projects), tags };
	}
	function scheduleTime(s: Schedule): string {
		if (!s.end) return s.start;
		return s.endDate && s.endDate !== s.date ? `${s.start} – ${s.endDate.slice(5)} ${s.end}` : `${s.start}–${s.end}`;
	}
	function openSchedule(s: Schedule, newLeaf = false) {
		const p = schedulePath(s, plugin.index);
		if (p) void openLine(plugin.app, p, s.line, newLeaf);
	}

	// 热力条：56 天一排，每 7 天留一道缝
	const SPARK = { w: 3, step: 4, gap: 3, h: 12 };
	const sparkX = (i: number) => i * SPARK.step + Math.floor(i / 7) * SPARK.gap;
	const sparkWidth = sparkX(55) + SPARK.w;
	const levelText = (level: ActivityLevel) => (level === 0 ? t('没有活动') : t('活跃度 {n} / 4', { n: level }));
	// 进行中默认展开；暂停、已完成默认折成一行
	let open = $state<Record<ProjectStatus, boolean>>({ active: true, paused: false, done: false });
	let newName = $state('');
	let newTags = $state('');
	let creatingBusy = false;

	const detail = $derived.by(() => { void tick; return path ? projectDetail(plugin, path, today) : null; });
	// 那篇项目笔记被删除或改掉类型后自动退回总览
	$effect(() => { if (!readonly && path && !detail && plugin.index.ready) onOpen(null); });

	function focusNew(node: HTMLInputElement) {
		newTags = plugin.settings.projectNoteTags;
		window.setTimeout(() => node.focus(), 0);
	}

	function cancelCreate() {
		newName = '';
		onCreating(false);
	}

	function newProjectKey(e: KeyboardEvent) {
		if (e.isComposing || e.defaultPrevented) return;
		if (e.key === 'Escape') { e.preventDefault(); cancelCreate(); }
	}

	async function create() {
		if (creatingBusy) return;
		const name = newName.trim();
		if (!name) { cancelCreate(); return; }
		creatingBusy = true;
		try {
			const made = await plugin.actions.createProject(name, newTags);
			if (made) { cancelCreate(); onOpen(made); }
		} finally {
			creatingBusy = false;
		}
	}

	function cardMenu(projectPath: string, current: ProjectStatus, at: MenuTrigger) {
		const menu = new Menu();
		for (const s of STATUSES) {
			menu.addItem((i) => i.setTitle(t(statusLabel(s))).setChecked(s === current)
				.onClick(() => void plugin.actions.setProjectStatus(projectPath, s)));
		}
		menu.addSeparator();
		menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => void openPath(plugin.app, projectPath)));
		if (at instanceof MouseEvent) { at.preventDefault(); menu.showAtMouseEvent(at); } else menu.showAtPosition(at);
	}

	function deadlineText(s: ProjectSummary): string {
		const d = s.deadline;
		if (!d) return '';
		if (s.project.status === 'done') return t('{d} 截止', { d: monthDay(d.date) });
		if (d.overdue > 0) return t('已超期 {n} 天', { n: d.overdue });
		return d.daysLeft === 0 ? t('今天截止') : `${t('{d} 截止', { d: monthDay(d.date) })} · ${t('还有 {n} 天', { n: d.daysLeft })}`;
	}

	/** 里程碑不超过这么多个时，进度条切成一个里程碑一段 */
	const STEP_MAX = 8;

	function countsText(s: ProjectSummary): string {
		const parts: string[] = [];
		if (s.tasks.total > 0) parts.push(t('待办 {a} / {b}', { a: s.tasks.done, b: s.tasks.total }));
		if (s.schedules.count > 0) parts.push(t('日程 {n}', { n: s.schedules.count }));
		return parts.join(' · ');
	}
</script>

{#snippet spark(cells: SparklineCell[])}
	<svg class="lp-pj-spark" viewBox="0 0 {sparkWidth} {SPARK.h}" preserveAspectRatio="none" role="img" aria-label={t('项目热力条')}>
		{#each cells as c, i (c.date)}
			<rect class="lp-pj-lv{c.level}" x={sparkX(i)} y="0" width={SPARK.w} height={SPARK.h}><title>{monthDay(c.date)} · {levelText(c.level)}</title></rect>
		{/each}
	</svg>
{/snippet}

{#snippet milestoneBar(done: number, total: number)}
	{#if total <= STEP_MAX}
		<span class="lp-pj-bar is-steps" style:--lp-n={total} role="progressbar" aria-valuenow={done} aria-valuemax={total}>
			{#each { length: total } as _, i (i)}<i class:is-on={i < done}></i>{/each}
		</span>
	{:else}
		<span class="lp-pj-bar" role="progressbar" aria-valuenow={done} aria-valuemax={total}>
			<i style:width={`${Math.round((done / total) * 100)}%`}></i>
		</span>
	{/if}
{/snippet}

{#snippet projectRow(s: ProjectSummary)}
	{@const compact = s.project.status !== 'active'}
	{@const counts = countsText(s)}
	{@const next = widgets.cardNextTask ? s.next : undefined}
	<div class="lp-pj-row {tone(categoryTone(s.category))}" class:is-compact={compact} class:is-done={s.project.status === 'done'} role="group" aria-label={s.project.name}
		oncontextmenu={readonly ? undefined : (e) => cardMenu(s.project.path, s.project.status, e)}
		use:longpress={readonly ? null : (pos) => cardMenu(s.project.path, s.project.status, pos)}>
		<div class="lp-pj-row-main">
			<div class="lp-pj-row-title">
				<span class="lp-pj-dot"></span>
				{#if readonly}
					<span class="lp-pj-name lp-ink">{s.project.name}</span>
				{:else}
					<button type="button" class="lp-pj-name lp-pj-name-btn lp-ink" onclick={() => onOpen(s.project.path)}>{s.project.name}</button>
				{/if}
			</div>
			{#if !compact && s.goal}
				<div class="lp-pj-goal lp-ink">{stripInlineMarkdown(s.goal)}</div>
			{/if}
			{#if !compact && next}
				{@const parts = taskText(next)}
				<div class="lp-row lp-pj-item lp-pj-next lp-pc-task {tone(categoryTone(s.category))}"
					role="presentation"
					onclick={readonly ? undefined : () => onOpen(s.project.path)}
					oncontextmenu={readonly ? undefined : (e) => { e.stopPropagation(); taskMenu(plugin, next, e); }}
					use:longpress={readonly ? null : (pos) => taskMenu(plugin, next, pos)}>
					<input type="checkbox" class="task-list-item-checkbox" checked={false} disabled={readonly} aria-label={t('做完')}
						onclick={readonly ? undefined : (e) => { e.preventDefault(); e.stopPropagation(); void plugin.actions.toggle(next); }} />
					{#if next.milestone}<span class="lp-pj-flag" use:icon={'flag'} aria-label={t('里程碑')}></span>{/if}
					<span class="lp-t"><span class="lp-ink">{parts.text}</span><TagPills {plugin} tags={parts.tags} /></span>
					{#if next.date}<span class="lp-pj-next-date" class:is-over={next.date < today}>{monthDay(next.date)}</span>{/if}
				</div>
			{/if}
		</div>
		<div class="lp-pj-row-mid">
			{#if s.milestones.total > 0}
				<div>
					<span class="lp-pj-ms-num">{t('里程碑 {a} / {b}', { a: s.milestones.done, b: s.milestones.total })}</span>
					{#if !compact}{@render milestoneBar(s.milestones.done, s.milestones.total)}{/if}
				</div>
			{/if}
			{#if counts && !(compact && s.milestones.total > 0)}<div class="lp-pj-counts">{counts}</div>{/if}
		</div>
		<div class="lp-pj-row-side">
			{#if compact}
				{#if s.deadline}
					<div>{t('{d} 截止', { d: monthDay(s.deadline.date) })}</div>
				{:else if s.last}
					<div class="lp-pj-faint">{t('最近 {d}', { d: s.last.slice(5) })}</div>
				{/if}
			{:else}
				{#if widgets.cardSparkline}<div>{@render spark(s.cardSparkline)}</div>{/if}
				{#if s.deadline}
					<div class="lp-pj-row-due" class:lp-pj-over={s.deadline.overdue > 0}>
						<span class="lp-pj-flag is-solid" use:icon={'flag'} aria-hidden="true"></span>
						<span>{deadlineText(s)}</span>
					</div>
				{/if}
				{#if s.stalled > 0}
					<div class="lp-pj-faint">{t('{n} 天没动', { n: s.stalled })}</div>
				{:else if s.last}
					<div class="lp-pj-faint">{t('最近 {d}', { d: s.last.slice(5) })}</div>
				{/if}
			{/if}
		</div>
	</div>
{/snippet}

<div class="lp-pj">
{#if detail}
	<ProjectDetail {plugin} {detail} {today} {readonly} />
{:else if !total && (!creating || readonly)}
	<div class="lp-pj-empty">
		<div class="lp-pj-empty-card">
			<span class="lp-pj-empty-ic" use:icon={'folder-kanban'} aria-hidden="true"></span>
			<div class="lp-pj-empty-title">{t('还没有项目')}</div>
			{#if !readonly}
				<button type="button" class="lp-pj-cta" onclick={() => onCreating(true)}>
					<span use:icon={'plus'} aria-hidden="true"></span>
					<span>{t('新建项目')}</span>
				</button>
			{/if}
		</div>
	</div>
{:else}
	<div class="lp-pj-overview">
	{#if figs.length}
		<div class="lp-pj-figs">
			{#each figs as f (f.key)}
				<div class="lp-pj-fig">
					<div class="lp-pj-fig-n"><span>{f.value}</span>{#if f.unit}<span class="lp-pj-fig-u">{f.unit}</span>{/if}</div>
					<div class="lp-pj-fig-k">{f.label}{#if f.span}<span class="lp-pj-fig-span">{` · ${f.span}`}</span>{/if}</div>
				</div>
			{/each}
		</div>
	{/if}

	{#if trend || hasShare}
		<div class="lp-pj-viz" class:is-pair={!!trend && hasShare}>
			{#if trend}
				{@const week = trend.weeks[shownWeek]}
				<section class="lp-pj-viz-block lp-pj-trend" aria-label={t('跨项目投入趋势')}>
					<div class="lp-pj-viz-head">
						<span class="lp-pj-viz-title">{t('跨项目投入趋势')}</span>
						{#if week}<span class="lp-pj-viz-note">{week.label} · {valueText(trend[metric][shownWeek] ?? 0, metric)}</span>{/if}
					</div>
					{#if !readonly && metricOn.hours && metricOn.doneTasks}
						<div class="lp-pj-trend-tools">
							<div class="lp-pj-pills" role="tablist">
								{#each METRICS as [m, label] (m)}
									<button type="button" class="lp-pj-pill" class:is-active={metric === m} role="tab" aria-selected={metric === m}
										onclick={() => { picked = m; }}>{t(label)}</button>
								{/each}
							</div>
						</div>
					{/if}
					<svg class="lp-pj-trend-svg" viewBox="0 0 {trend.weeks.length * 100} 100" preserveAspectRatio="none" role="img" aria-label={t('跨项目投入趋势')}
						onpointerleave={readonly ? undefined : () => { weekHover = null; focus = null; }}>
						{#each trend.weeks as w, i (w.key)}
							<g class="lp-pj-trend-col" role="presentation" class:is-on={shownWeek === i} onpointerenter={readonly ? undefined : () => { weekHover = w.key; }}>
								<rect class="lp-pj-trend-hit" x={i * 100} y="0" width="100" height="100"></rect>
								{#each stacks[i] ?? [] as seg (seg.projectPath)}
									<rect class="lp-pj-stack-seg {tone(seg.color)}" class:is-dim={!readonly && focus !== null && focus !== seg.projectPath}
										x={i * 100 + 26} y={seg.y} width="48" height={seg.h}
										role="button" tabindex="-1" aria-label={seg.name}
										onclick={readonly ? undefined : () => onOpen(seg.projectPath)}
										onkeydown={readonly ? undefined : (e) => { if (e.key === 'Enter') onOpen(seg.projectPath); }}
										onpointerenter={readonly ? undefined : () => { focus = seg.projectPath; }}
										onpointerleave={readonly ? undefined : () => { focus = null; }}><title>{seg.name} · {w.label} · {valueText(seg.value, metric)}</title></rect>
								{/each}
							</g>
						{/each}
					</svg>
					<div class="lp-pj-trend-x" style:--lp-n={trend.weeks.length} aria-hidden="true">
						{#each trend.weeks as w, i (w.key)}<span class:is-on={shownWeek === i}>{w.label}</span>{/each}
					</div>
				</section>
			{/if}
			{#if share && hasShare}
				<section class="lp-pj-viz-block lp-pj-share" aria-label={t('跨项目投入占比')}>
					<div class="lp-pj-viz-head">
						<span class="lp-pj-viz-title">{t('跨项目投入占比')}</span>
						<span class="lp-pj-viz-note">{figs.length ? t('近 30 天') : `${t('近 30 天')} · ${shareValue(share.total)}`}</span>
					</div>
					<svg class="lp-pj-share-bar" role="img" aria-label={t('跨项目投入占比')}>
						{#each shareSegs as seg (seg.projectPath)}
							<rect class="lp-pj-share-seg {tone(seg.color)}" class:is-dim={!readonly && focus !== null && focus !== seg.projectPath}
								x="{seg.x * 100}%" y="0" width="{seg.ratio * 100}%" height="100%"
								role="button" tabindex="-1" aria-label={seg.name}
								onclick={readonly ? undefined : () => onOpen(seg.projectPath)}
								onkeydown={readonly ? undefined : (e) => { if (e.key === 'Enter') onOpen(seg.projectPath); }}
								onpointerenter={readonly ? undefined : () => { focus = seg.projectPath; }}
								onpointerleave={readonly ? undefined : () => { focus = null; }}><title>{seg.name} · {shareValue(seg.value)} · {percent(seg.ratio)}</title></rect>
						{/each}
					</svg>
					<div class="lp-pj-share-legend">
						{#each shareSegs as seg (seg.projectPath)}
							<button type="button" class="lp-pj-share-item {tone(seg.color)}" class:is-dim={!readonly && focus !== null && focus !== seg.projectPath}
								tabindex={readonly ? -1 : undefined}
								onclick={readonly ? undefined : () => onOpen(seg.projectPath)}
								onpointerenter={readonly ? undefined : () => { focus = seg.projectPath; }}
								onpointerleave={readonly ? undefined : () => { focus = null; }}
								onfocus={readonly ? undefined : () => { focus = seg.projectPath; }}
								onblur={readonly ? undefined : () => { focus = null; }}>
								<span class="lp-pj-dot"></span>
								<span class="lp-pj-share-name lp-ink">{seg.name}</span>
								<span class="lp-pj-share-val">{shareValue(seg.value)} · {percent(seg.ratio)}</span>
							</button>
						{/each}
					</div>
				</section>
			{/if}
		</div>
	{/if}

	{#if nodes.length || scheds.length}
		<div class="lp-pj-viz" class:is-pair={nodes.length > 0 && scheds.length > 0}>
			{#if nodes.length}
				<section class="lp-pj-viz-block lp-pj-up" aria-label={t('近期里程碑')}>
					<div class="lp-pj-viz-head"><span class="lp-pj-viz-title">{t('近期里程碑')}</span></div>
					<div>
						{#each nodeDays as day (day.date)}
							<div class="lp-pj-day">
								<div class="lp-pj-date" class:is-today={day.date === today} class:is-over={day.rows.some((r) => r.node.overdue)}>{dayLabel(day.date)}</div>
								<div class="lp-pj-rows" role="list">
									{#each day.rows as row (`${row.node.kind}:${row.project.path}:${row.node.task?.path ?? ''}:${row.node.task?.line ?? ''}`)}
										{@const task = row.node.task}
										{#if task}
											{@const parts = taskText(task)}
											<div class="lp-row lp-pj-item lp-pj-ms-row lp-pc-task {tone(categoryTone(row.category))}" role="listitem"
												oncontextmenu={readonly ? undefined : (e) => taskMenu(plugin, task, e)} use:longpress={readonly ? null : (pos) => taskMenu(plugin, task, pos)}>
												<input type="checkbox" class="task-list-item-checkbox" checked={false} disabled={readonly} aria-label={t('做完')}
													onclick={readonly ? undefined : (e) => { e.preventDefault(); void plugin.actions.toggle(task); }} />
												<span class="lp-pj-flag" use:icon={'flag'} aria-label={t('里程碑')}></span>
												<span class="lp-t" role="link" tabindex={readonly ? -1 : 0}
													onclick={readonly ? undefined : () => onOpen(row.project.path)}
													onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && onOpen(row.project.path)}
												><span class="lp-ink">{parts.text}</span><TagPills {plugin} tags={parts.tags} /></span>
												<span class="lp-pj-up-pj" role="presentation" onclick={readonly ? undefined : () => onOpen(row.project.path)}><span class="lp-pj-dot"></span><span>{row.project.shortName}</span></span>
											</div>
										{:else}
											<div class="lp-row lp-pj-item lp-pj-up-due {tone(categoryTone(row.category))}" class:is-over={row.node.overdue} role="listitem"
												oncontextmenu={readonly ? undefined : (e) => cardMenu(row.project.path, row.project.status, e)}
												use:longpress={readonly ? null : (pos) => cardMenu(row.project.path, row.project.status, pos)}>
												<span class="lp-pj-flag is-solid" use:icon={'flag'} aria-hidden="true" onclick={readonly ? undefined : () => onOpen(row.project.path)}></span>
												<span class="lp-t" role="link" tabindex={readonly ? -1 : 0}
													onclick={readonly ? undefined : () => onOpen(row.project.path)}
													onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && onOpen(row.project.path)}
												>{t('{p} 截止', { p: row.project.shortName })}</span>
											</div>
										{/if}
									{/each}
								</div>
							</div>
						{/each}
					</div>
					{#if !readonly && !moreNodes && nodes.length > UP_LIMIT}
						<button type="button" class="lp-pj-more" onclick={() => { moreNodes = true; }}>{t('还有 {n} 个', { n: nodes.length - UP_LIMIT })}</button>
					{/if}
				</section>
			{/if}
			{#if scheds.length}
				<section class="lp-pj-viz-block lp-pj-up" aria-label={t('近期日程')}>
					<div class="lp-pj-viz-head"><span class="lp-pj-viz-title">{t('近期日程')}</span></div>
					<div>
						{#each schedDays as day (day.date)}
							<div class="lp-pj-day">
								<div class="lp-pj-date" class:is-today={day.date === today}>{dayLabel(day.date)}</div>
								<div class="lp-pj-rows" role="list">
									{#each day.rows as row (scheduleKey(row.schedule))}
										{@const s = row.schedule}
										{@const sched = schedDisplay(s.title)}
										<div class="lp-row lp-pj-item is-sched {tone(categoryTone(row.projects[0]?.category))}" role="listitem"
											oncontextmenu={readonly ? undefined : (e) => scheduleMenu(plugin, s, e)} use:longpress={readonly ? null : (pos) => scheduleMenu(plugin, s, pos)}>
											<span class="lp-pj-sbar" aria-hidden="true"></span>
											<span class="lp-t" role="link" tabindex={readonly ? -1 : 0}
												onclick={readonly ? undefined : (e) => openSchedule(s, e.ctrlKey || e.metaKey)}
												onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && openSchedule(s)}
											><span class="lp-pj-stime">{scheduleTime(s)}</span><span class="lp-pj-stitle">{sched.text}{#if s.series}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}<TagPills {plugin} tags={sched.tags} /></span></span>
											{#each row.projects as p (p.project.path)}
												{#if readonly}
													<span class="lp-pdot {tone(categoryTone(p.category))}"></span>
												{:else}
													<!-- 和 ProjectDot 同一枚圆点；这里一条日程可能挂几个项目，一个项目一枚 -->
													<span class="lp-pdot {tone(categoryTone(p.category))}" role="button" tabindex="-1"
														use:projectTip={{ project: p.project.shortName, tone: tone(categoryTone(p.category)) }}
														onclick={(e) => { e.stopPropagation(); onOpen(p.project.path); }}
														onkeydown={(e) => e.key === 'Enter' && onOpen(p.project.path)}></span>
												{/if}
											{/each}
										</div>
									{/each}
								</div>
							</div>
						{/each}
					</div>
					{#if !readonly && !moreScheds && scheds.length > UP_LIMIT}
						<button type="button" class="lp-pj-more" onclick={() => { moreScheds = true; }}>{t('还有 {n} 个', { n: scheds.length - UP_LIMIT })}</button>
					{/if}
				</section>
			{/if}
		</div>
	{/if}

	{#each STATUSES as status (status)}
		{@const list = overview[status]}
		{@const isOpen = readonly ? list.length > 0 : (open[status] || (status === 'active' && creating))}
		{#if list.length || (!readonly && status === 'active' && creating)}
			<section class="lp-pj-sec" class:is-collapsed={!isOpen}>
				<button type="button" class="lp-pj-sechead" aria-expanded={readonly ? undefined : isOpen} tabindex={readonly ? -1 : undefined}
					onclick={readonly ? undefined : () => { open[status] = !open[status]; }}>
					{#if !readonly}<span class="lp-pj-chev" class:is-open={isOpen} use:icon={'chevron-right'} aria-hidden="true"></span>{/if}
					<span>{t(statusLabel(status))}</span>
					<span class="lp-pj-sec-count">{list.length}</span>
				</button>
				{#if isOpen}
					<div class="lp-pj-list">
						{#if !readonly && status === 'active' && creating}
							<form class="lp-pj-row is-new" aria-label={t('新建项目')}
								onsubmit={(e) => { e.preventDefault(); void create(); }}
								onfocusout={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void create(); }}>
								<div class="lp-pj-row-main">
									<div class="lp-pj-row-title">
										<span class="lp-pj-dot"></span>
										<input type="text" class="lp-pj-new-name lp-ink" use:focusNew aria-label={t('项目名')} placeholder={t('项目名')} bind:value={newName} onkeydown={newProjectKey} />
									</div>
									<label class="lp-pj-tag-field">{t('标签')}
										<input type="text" class="lp-pj-inline-input" use:suggestNoteTags={plugin} placeholder={t('多个标签用逗号分隔')} bind:value={newTags} onkeydown={newProjectKey} />
									</label>
								</div>
								<button type="submit">{t('新建项目')}</button>
							</form>
						{/if}
						{#each list as s (s.project.path)}{@render projectRow(s)}{/each}
					</div>
				{/if}
			</section>
		{/if}
	{/each}
	</div>
{/if}
</div>
