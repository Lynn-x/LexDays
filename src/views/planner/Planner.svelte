<script lang="ts">
	// 手账主区：自己的顶行（native_views.toolbar）+ 周视图八格 / 月视图 / 五年视图。
	import { onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { Menu } from 'obsidian';
	import type LexDaysPlugin from '../../main';
	import type { PlannerView, PlannerShowOptions } from '../PlannerView';
	import type { WeeklyNoteState } from '../../data/periodicNotes';
	import { addDays, addMonths, todayYmd } from '../../domain/dates';
	import { loadWeeklyNote, weekModel, weekTitle } from '../../stores/week';
	import { stalledProjects } from '../../stores/projects';
	import type { WeekShareSegment } from '../../domain/share';
	import { getLang, t, words, yearMonth } from '../../i18n';
	import { demoFocusEntries } from '../../tour/demo';
	import { icon, openPath } from '../shared';
	import { categoryTone } from '../../domain/category';
	import Word from '../Word.svelte';
	import DayCell from './DayCell.svelte';
	import Month from './Month.svelte';
	import TodoList from './TodoList.svelte';
	import Wishes from './Wishes.svelte';
	import YearFigures from './YearFigures.svelte';
	import Year from './Year.svelte';
	import Five from './Five.svelte';
	import WeekTimeline from './WeekTimeline.svelte';
	import WeekFocus from './WeekFocus.svelte';
	import Projects from './Projects.svelte';
	import { FIVE_DAYS } from '../../stores/five';
	import { clearRange } from '../range.svelte';
	import { openExportModal, type ExportContext } from '../ExportModal';

	type Mode = 'week' | 'month' | 'year' | 'five' | 'projects';
	type WeekStyle = 'grid' | 'timeline';
	let { plugin, view, initial, initialMode, initialTodo = false, initialWeekStyle = null, initialProject = null, onDate }:
		{ plugin: LexDaysPlugin; view: PlannerView; initial: string; initialMode: Mode; initialTodo?: boolean; initialWeekStyle?: WeekStyle | null; initialProject?: string | null;
			onDate: (d: string, mode: Mode, project: string | null, todo: boolean) => void } = $props();

	// 只取打开时的日期；之后由 setDate 和翻页改
	let anchor = $state((() => initial)());
	let mode = $state<Mode>((() => initialMode)());
	// 项目页看的是哪个项目（项目笔记的路径）；空＝总览。切回周视图时日期不动
	let project = $state<string | null>((() => initialProject)());
	let todo = $state((() => initialTodo && initialMode !== 'five')());
	let creatingProject = $state(false);
	const projectName = $derived.by(() => { void tick; return project ? plugin.projects.byPath(project)?.name ?? '' : ''; });
	let tick = $state(0);
	// 界面语言换了，整块重画（t() 取的文字不是响应式的）
	let lang = $state(getLang());
	// 设置或顶栏切「八格 / 时间轴」要马上重画：点击顶栏即时切换，设置变更也经刷新同步
	let weekStyle = $state<WeekStyle>((() => plugin.settings.weekStyle)());
	let temporaryWeekStyle = $state<WeekStyle | null>((() => initialWeekStyle)());
	const displayedWeekStyle = $derived(temporaryWeekStyle ?? weekStyle);
	onMount(() => plugin.onRefresh(() => { tick++; lang = getLang(); weekStyle = plugin.settings.weekStyle; }));

	export function show(options: PlannerShowOptions) {
		dir = 0;
		if (options.date) anchor = options.date;
		if (options.mode) mode = options.mode;
		if (options.todo !== undefined) todo = options.todo;
		if (mode === 'five') todo = false;
		if (options.weekStyle !== undefined) temporaryWeekStyle = options.weekStyle;
		if (options.project !== undefined) project = options.project;
		onDate(anchor, mode, project, todo);
	}

	/** 进某个项目的详情页（null＝回总览） */
	function openProject(path: string | null) {
		dir = 0;
		creatingProject = false;
		project = path;
		mode = 'projects';
		todo = false;
		onDate(anchor, mode, project, todo);
	}

	export function setDate(d: string, m?: Mode) {
		show({ date: d, mode: m, todo: false });
	}

	export function getExportContext(): ExportContext {
		return {
			mode,
			...(todo && mode === 'year' ? { scope: { kind: 'my100' as const, date: anchor }, format: 'pdf' as const } : {}),
			date: anchor,
			weekStyle: displayedWeekStyle,
			project: mode === 'projects' ? project : null,
			doc: view.contentEl?.ownerDocument ?? activeDocument,
		};
	}

	function go(d: string, m: Mode = mode) {
		temporaryWeekStyle = null;
		// 翻页方向：往后翻新页从右边进，往前翻从左边进；切视图不动（11-26 用户：「点击下一页给个翻页的效果」）
		dir = m !== mode || d === anchor ? 0 : d > anchor ? 1 : -1;
		anchor = d;
		// 点「项目」页签进总览
		if (m === 'projects') { project = null; creatingProject = false; }
		mode = m;
		if (m === 'five') todo = false;
		onDate(d, m, project, todo);
	}

	// 上一页、下一页：周翻一周，月翻一个月，年翻一年，五年翻三天
	function page(n: number) {
		if (mode === 'year') go(addMonths(anchor, 12 * n));
		else if (mode === 'month') go(addMonths(anchor, n));
		else go(addDays(anchor, mode === 'week' ? 7 * n : FIVE_DAYS * n));
	}

	let dir = $state(0);
	// 系统设了「减少动态效果」就不动（照苹果 HIG、WCAG 2.3.3）
	const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
	const flipIn = $derived({ x: dir * 48, duration: dir && !reduceMotion ? 220 : 0, easing: cubicOut, opacity: 0 });
	const SEGS: [Mode, string][] = [['week', '周'], ['month', '月'], ['year', '年'], ['five', '五年'], ['projects', '项目']];
	const currentSegLabel = $derived(t(SEGS.find(([k]) => k === mode)?.[1] ?? SEGS[0]![1]));

	// 顶栏页签：Todo 打开时点 周 / 月 / 年 / 项目 换成对应范围的 Todo（年是愿望清单），点五年才离开 Todo（见 go）
	function openModeMenu(e: MouseEvent) {
		const menu = new Menu();
		for (const [k, label] of SEGS) {
			menu.addItem((i) => i.setTitle(t(label)).setChecked(mode === k).onClick(() => go(anchor, k)));
		}
		menu.showAtMouseEvent(e);
	}
	const WEEK_STYLES: [WeekStyle, string, string][] = [
		['grid', 'layout-grid', '八格'],
		['timeline', 'clock', '时间轴'],
	];

	async function setWeekStyle(next: WeekStyle) {
		temporaryWeekStyle = null;
		if (weekStyle === next && plugin.settings.weekStyle === next) return;
		dir = 0;
		weekStyle = next;
		plugin.settings.weekStyle = next;
		await plugin.saveSettings();
	}

	const week = $derived.by(() => {
		void tick;
		return weekModel(plugin, anchor);
	});
	const isCurrentWeek = $derived(week.days.some((d) => d.today));
	const stalled = $derived.by(() => {
		void tick;
		// 新手引导的示例周里不混进用户自己的项目
		return isCurrentWeek && !plugin.index.sandboxed ? stalledProjects(plugin, todayYmd()) : [];
	});

	// 本周重点：统一经 Store 读取原行模型与存在状态；沙盒仅展示内存示例
	let weeklyState = $state<WeeklyNoteState>({
		expectedWeeklyPath: '',
		weeklyNoteExists: false,
		focusEntries: [],
	});
	let weeklySeq = 0;

	async function reloadWeekly(targetAnchor = anchor) {
		const req = ++weeklySeq;
		const next = await loadWeeklyNote(plugin, targetAnchor);
		if (req !== weeklySeq || targetAnchor !== anchor) return;
		if (next.expectedWeeklyPath !== weekModel(plugin, anchor).expectedWeeklyPath) return;
		weeklyState = next;
	}

	$effect(() => {
		void tick;
		const curAnchor = anchor;
		const expected = week.expectedWeeklyPath;
		if (todo || plugin.index.sandboxed) {
			weeklySeq++;
			weeklyState = {
				expectedWeeklyPath: expected,
				weeklyNoteExists: false,
				focusEntries: [],
			};
			return;
		}
		void reloadWeekly(curAnchor);
	});

	const activeWeekly = $derived.by<WeeklyNoteState>(() => {
		void tick;
		void lang;
		if (plugin.index.sandboxed) {
			return {
				expectedWeeklyPath: week.expectedWeeklyPath,
				weeklyNoteExists: true,
				focusEntries: demoFocusEntries(t),
			};
		}
		if (weeklyState.expectedWeeklyPath === week.expectedWeeklyPath) return weeklyState;
		return {
			expectedWeeklyPath: week.expectedWeeklyPath,
			weeklyNoteExists: false,
			focusEntries: [],
		};
	});

	const midMonth = $derived(week.month);
	const midYear = $derived(week.year);

	/** 「更多」只放 Todo 开关和低频的全局操作，每项都有图标：打开周记 / 月记在页面上，八格 / 时间轴在顶栏切换钮上。
	 *  顶栏太窄、切换钮被收起时，八格 / 时间轴才回到菜单里 */
	let weekSwitcher = $state<HTMLElement | null>(null);
	function more(e: MouseEvent) {
		const menu = new Menu();
		menu.addItem((i) => i.setTitle(t('Todo')).setIcon('list-todo').setChecked(todo)
			.onClick(() => show({ mode: mode === 'five' ? 'week' : mode, todo: !todo })));
		menu.addSeparator();
		if (!todo && mode === 'week' && weekSwitcher?.offsetParent == null) {
			for (const [style, ic, label] of WEEK_STYLES) {
				menu.addItem((i) => i.setTitle(t(label)).setIcon(ic).setChecked(displayedWeekStyle === style).onClick(() => void setWeekStyle(style)));
			}
			menu.addSeparator();
		}
		if (!todo || mode === 'year') {
			menu.addItem((i) => i.setTitle(t('导出…')).setIcon('download').onClick(() => { openExportModal(plugin, getExportContext()); }));
			menu.addSeparator();
		}
		menu.addItem((i) => i.setTitle(t('新手引导')).setIcon('compass').onClick(() => void plugin.startTour()));
		menu.addItem((i) => i.setTitle(t('手账设置')).setIcon('settings-2').onClick(() => plugin.openSettings()));
		menu.showAtMouseEvent(e);
	}

	function back() {
		(plugin.app as unknown as { commands?: { executeCommandById?: (id: string) => void } }).commands?.executeCommandById?.('app:go-back');
	}

	const left = $derived([week.days[3]!, week.days[4]!]);
	const rightTop = $derived([week.days[1]!, week.days[2]!]);
	const rightBottom = $derived([week.days[5]!, week.days[6]!]);

	function shareTip(seg: WeekShareSegment): string {
		return t('{name} {hours} 小时（{p}%）', {
			name: seg.name,
			hours: Math.round((seg.minutes / 60) * 10) / 10,
			p: seg.percent,
		});
	}
</script>

<svelte:window onpointerup={() => clearRange()} />

{#key lang}
<div class="lp-view">
	<div class="lp-top" class:lp-tdo-top={todo && (mode === 'week' || mode === 'month')}>
		<span class="clickable-icon" role="button" tabindex="0" aria-label={t('返回')} use:icon={'arrow-left'} onclick={back} onkeydown={(e) => e.key === 'Enter' && back()}></span>
		{#if mode === 'week'}
			<div class="lp-top-title">{week.title}<span class="lp-note-inline">{t('第 {n} 周', { n: week.num })}</span></div>
		{:else if mode === 'month'}
			<div class="lp-top-title is-big"><span class="lp-mword2"><Word cn={words.month(Number(anchor.slice(5, 7)))} en={words.monthEn(Number(anchor.slice(5, 7)))} /></span><span class="lp-myear">{anchor.slice(0, 4)}</span></div>
		{:else if mode === 'year' && todo}
			<div class="lp-top-title is-big is-w100"><span class="lp-mword2">{t('My wishes 100')}</span><span class="lp-myear">{t('of {year}', { year: anchor.slice(0, 4) })}</span></div>
		{:else if mode === 'year'}
			<div class="lp-top-title is-big"><span class="lp-yr-year">{anchor.slice(0, 4)}</span></div>
		{:else if mode === 'five'}
			<div class="lp-top-title">{weekTitle(anchor, addDays(anchor, FIVE_DAYS - 1))}<span class="lp-note-inline">{t('五年日记')}</span></div>
		{:else if !todo && project}
			<div class="lp-top-title lp-pj-top-crumb">
				<button type="button" class="lp-pj-back" onclick={() => openProject(null)}>
					<span class="lp-pj-back-ic" use:icon={'chevron-left'} aria-hidden="true"></span>
					<span>{t('所有项目')}</span>
				</button>
				<span class="lp-pj-top-sep" aria-hidden="true">/</span>
				<span class="lp-pj-top-name lp-ink">{projectName}</span>
			</div>
		{:else}
			<div class="lp-top-title">{t('项目')}</div>
		{/if}
		<div class="lp-actions">
			<button type="button" class="lp-seg-menu" aria-haspopup="menu" onclick={openModeMenu}>
				<span>{currentSegLabel}</span>
				<span class="lp-seg-menu-ic" use:icon={'chevron-down'} aria-hidden="true"></span>
			</button>
			<div class="lp-seg" data-lp-tour="view-mode">
				{#each SEGS as [k, label] (k)}
					<span class:is-active={mode === k} role="tab" tabindex="0" aria-selected={mode === k} data-lp-tour={k === 'projects' ? 'projects-tab' : undefined}
						onclick={() => go(anchor, k)} onkeydown={(e) => e.key === 'Enter' && go(anchor, k)}>{t(label)}</span>
				{/each}
			</div>
			{#if !todo && mode === 'week'}
				<div class="lp-wstyle" data-lp-tour="week-style" role="radiogroup" aria-label={t('周视图')} bind:this={weekSwitcher}>
					{#each WEEK_STYLES as [style, ic, label] (style)}
						<button
							type="button"
							class="lp-wstyle-btn"
							class:is-active={displayedWeekStyle === style}
							role="radio"
							aria-checked={displayedWeekStyle === style}
							aria-label={t(label)}
							data-tooltip-position="bottom"
							onclick={() => void setWeekStyle(style)}
						><span class="lp-wstyle-ic" use:icon={ic} aria-hidden="true"></span></button>
					{/each}
				</div>
			{/if}
			{#if mode !== 'projects'}
			<span class="clickable-icon" role="button" tabindex="0" aria-label={t('上一页')} use:icon={'chevron-left'}
				onclick={() => page(-1)} onkeydown={(e) => e.key === 'Enter' && page(-1)}></span>
			<button onclick={() => go(todayYmd())}>{t('今天')}</button>
			<span class="clickable-icon" role="button" tabindex="0" aria-label={t('下一页')} use:icon={'chevron-right'}
				onclick={() => page(1)} onkeydown={(e) => e.key === 'Enter' && page(1)}></span>
			{:else if !todo && project}
			<button type="button" class="lp-pj-top-btn" onclick={() => void openPath(plugin.app, project!)}>
				<span class="lp-pj-btn-ic" use:icon={'file-text'} aria-hidden="true"></span>
				<span>{t('打开原笔记')}</span>
			</button>
			{:else if !todo}
			<button type="button" class="lp-pj-top-btn is-primary" data-lp-tour="new-project" onclick={() => { creatingProject = true; }}>
				<span class="lp-pj-btn-ic" use:icon={'plus'} aria-hidden="true"></span>
				<span>{t('新建项目')}</span>
			</button>
			{/if}
			<button type="button" class="clickable-icon" aria-label={t('更多')} use:icon={'more-horizontal'} onclick={more}></button>
		</div>
		{#if mode === 'year' && !todo}<YearFigures {plugin} {anchor} {tick} />{/if}
	</div>
	{#if !todo && mode === 'week' && week.share.length}
		<div class="lp-wshare" data-lp-tour="share" role="img" aria-label={week.share.map(shareTip).join(' · ')} data-tooltip-position="bottom">
			{#each week.share as seg (seg.id)}
				<span class="lp-wshare-seg lp-pc-{seg.color}" style:flex-grow={seg.minutes} title={shareTip(seg)}></span>
			{/each}
		</div>
	{/if}
	{#key `${mode}:${anchor}`}
	<div class="lp-pagewrap" in:fly={flipIn}>
	{#if todo && mode === 'year'}
		<Wishes {plugin} year={anchor.slice(0, 4)} {tick} />
	{:else if todo && (mode === 'week' || mode === 'month' || mode === 'projects')}
		<TodoList {plugin} {mode} {anchor} {tick} />
	{:else if mode === 'projects'}
		<Projects {plugin} {tick} path={project} creating={creatingProject} onOpen={openProject} onCreating={(on) => { creatingProject = on; }} />
	{:else if mode === 'month'}
		<Month {plugin} {view} {anchor} {tick} onWeek={(d) => go(d, 'week')} />
	{:else if mode === 'year'}
		<Year {plugin} {anchor} {tick} onWeek={(d) => go(d, 'week')} onMonth={(d) => go(d, 'month')} />
	{:else if mode === 'five'}
		<Five {plugin} {anchor} {tick} />
	{:else if displayedWeekStyle === 'timeline'}
		<WeekTimeline {plugin} days={week.days} {tick} weekly={activeWeekly} onReloadWeekly={() => reloadWeekly(anchor)} weeklyDate={week.mid} habits={week.habits} {stalled} />
	{:else}
	<div class="lp-spread">
		<div class="lp-page is-left">
			<div class="lp-grid2">
				<div class="lp-cell" data-lp-tour="week-focus">
					<div class="lp-mhead">
						<span class="lp-mnum">{midMonth}</span>
						<div class="lp-mword"><Word cn={yearMonth(`${midYear}-${midMonth}`)} en={words.monthEn(midMonth)} /></div>
					</div>
					<div class="lp-sec">
						<span>{t('本周重点')}</span>
						<span class="lp-act" role="button" tabindex="0"
							onclick={() => void plugin.actions.openWeekly(week.mid)}
							onkeydown={(e) => e.key === 'Enter' && void plugin.actions.openWeekly(week.mid)}>{t('打开周记')}</span>
					</div>
					<WeekFocus {plugin} weekly={activeWeekly} weeklyDate={week.mid} onReload={() => reloadWeekly(anchor)} />
					{#if stalled.length > 0}
						<div class="lp-pj-stalled" role="list">
							{#each stalled.slice(0, 2) as item (item.project.path)}
								<div class="lp-pj-stalled-row lp-pc-{categoryTone(item.category)}" class:is-over={item.overdue > 0} role="button" tabindex="0"
									onclick={() => void plugin.openProject(item.project.path)}
									onkeydown={(e) => e.key === 'Enter' && void plugin.openProject(item.project.path)}>
									<span class="lp-pj-dot"></span>
									<span class="lp-pj-stalled-name">{item.project.shortName}</span>
									<span class="lp-pj-stalled-meta">{item.overdue > 0 ? t('已超期 {n} 天', { n: item.overdue }) : t('{n} 天没动', { n: item.days })}</span>
								</div>
							{/each}
							{#if stalled.length > 2}
								<div class="lp-pj-stalled-more" role="button" tabindex="0"
									onclick={() => void plugin.openProject(null)}
									onkeydown={(e) => e.key === 'Enter' && void plugin.openProject(null)}>{t('还有 {n} 个', { n: stalled.length - 2 })}</div>
							{/if}
						</div>
					{/if}
				</div>
				<DayCell {plugin} {view} day={week.days[0]!} />
				{#each left as d (d.date)}<DayCell {plugin} {view} day={d} />{/each}
			</div>
		</div>
		<div class="lp-page is-right">
			<div class="lp-grid2">
				{#each rightTop as d (d.date)}<DayCell {plugin} {view} day={d} />{/each}
				{#each rightBottom as d (d.date)}<DayCell {plugin} {view} day={d} />{/each}
			</div>
		</div>
	</div>
	{/if}
	</div>
	{/key}
</div>
{/key}
