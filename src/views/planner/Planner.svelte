<script lang="ts">
	import { travelEnabled } from '../../domain/travel';
	import ReadError from '../ReadError.svelte';
	import FocusBar from '../FocusBar.svelte';
	// 手账主区：自己的顶行（native_views.toolbar）+ 周视图八格 / 月视图 / 五年视图。
	import { onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { Menu } from 'obsidian';
	import type LexDaysPlugin from '../../main';
	import { NO_TODO_MODES, type PlannerMode, type PlannerView, type PlannerShowOptions } from '../PlannerView';
	import type { WeeklyNoteState } from '../../data/periodicNotes';
	import { addDays, addMonths, todayYmd } from '../../domain/dates';
	import { WEEK_GRID_LAYOUT } from '../../domain/spans';
	import { DAY_START } from '../../domain/timeline';
	import { loadWeeklyNote, weekModel, weekTitle } from '../../stores/week';
	import { stalledProjects } from '../../stores/projects';
	import type { WeekShareSegment } from '../../domain/share';
	import { compactRange, getLang, t, words, yearMonth } from '../../i18n';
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
	import WeekSummary from './WeekSummary.svelte';
	import Projects from './Projects.svelte';
	import Stickers from './Stickers.svelte';
	import TravelView from './TravelView.svelte';
	import MediaView, { type MediaNav } from '../MediaView.svelte';
	import { FIVE_DAYS } from '../../stores/five';
	import { clearRange } from '../range.svelte';
	import { openExportModal, type ExportContext } from '../ExportModal';

	type Mode = PlannerMode;
	type WeekStyle = 'grid' | 'timeline';
	let { plugin, view, initial, initialMode, initialTodo = false, initialWeekStyle = null, initialProject = null, initialTrip = null, initialMedia = null, initialNarrow = false, onDate }:
		{ plugin: LexDaysPlugin; view: PlannerView; initial: string; initialMode: Mode; initialTodo?: boolean; initialWeekStyle?: WeekStyle | null; initialProject?: string | null; initialNarrow?: boolean;
			initialTrip?: string | null; initialMedia?: MediaNav | null;
			onDate: (d: string, mode: Mode, project: string | null, todo: boolean, trip?: string | null, media?: MediaNav) => void } = $props();
	const availableMode = (m: Mode): Mode => m === 'travel' && !travelEnabled(plugin.settings) ? 'week' : m;
	const noTodo = (m: Mode) => NO_TODO_MODES.includes(m);

	// 只取打开时的日期；之后由 setDate 和翻页改
	let anchor = $state((() => initial)());
	// 主区窄（手机、窄分屏，PlannerView.markNarrow 判断）：顶行用短日期，五年一屏一天、一次翻一天，时间轴只留最左一列刻度
	let narrow = $state((() => initialNarrow)());
	export function setNarrow(next: boolean) { narrow = next; }
	let mode = $state<Mode>((() => availableMode(initialMode))());
	// 项目页看的是哪个项目（项目笔记的路径）；空＝总览。切回周视图时日期不动
	let project = $state<string | null>((() => initialProject)());
	let todo = $state((() => initialTodo && !noTodo(initialMode))());
	// 旅行页看的是哪一趟（旅行笔记路径）；空＝总览
	let trip = $state<string | null>((() => initialTrip)());
	const tripName = $derived(trip ? trip.split('/').pop()!.replace(/\.md$/i, '').replace(/^\d{4}-\d{2}\s+/, '') : '');
	function openTrip(path: string | null) {
		dir = 0;
		trip = path;
		mode = 'travel';
		todo = false;
		onDate(anchor, mode, project, todo, trip, mediaNav);
	}
	let creatingProject = $state(false);
	// 书影音在第几层：总览 / 分类 / 单部作品；换层时记进布局，重开 Obsidian 还停在这一层
	let mediaNav = $state<MediaNav>((() => initialMedia ?? { kind: null, path: null })());
	function setMediaNav(next: MediaNav) {
		mediaNav = next;
		onDate(anchor, mode, project, todo, trip, mediaNav);
	}
	const mediaItem = $derived.by(() => { void tick; return mediaNav.path ? plugin.media?.byPath(mediaNav.path) ?? null : null; });
	const projectName = $derived.by(() => { void tick; return project ? plugin.projects.byPath(project)?.name ?? '' : ''; });
	let tick = $state(0);
	// 界面语言换了，整块重画（t() 取的文字不是响应式的）
	let lang = $state(getLang());
	// 设置或顶栏切「八格 / 时间轴」要马上重画：点击顶栏即时切换，设置变更也经刷新同步
	let weekStyle = $state<WeekStyle>((() => plugin.settings.weekStyle)());
	let temporaryWeekStyle = $state<WeekStyle | null>((() => initialWeekStyle)());
	const displayedWeekStyle = $derived(temporaryWeekStyle ?? weekStyle);
	onMount(() => plugin.onRefresh(() => { tick++; lang = getLang(); weekStyle = plugin.settings.weekStyle; }));

	// 随便翻一天抽到的那天：五年视图里标出来；自己翻页、切视图就不标了
	let picked = $state<string | null>(null);

	export function show(options: PlannerShowOptions) {
		dir = 0;
		picked = options.pick ?? null;
		if (options.date) anchor = options.date;
		if (options.mode) mode = availableMode(options.mode);
		if (options.todo !== undefined) todo = options.todo;
		if (noTodo(mode)) todo = false;
		if (options.media !== undefined || options.mediaKind !== undefined) {
			const path = options.media ?? null;
			mediaNav = { kind: options.mediaKind ?? (path ? plugin.media?.byPath(path)?.kind ?? null : null), path };
		}
		if (options.weekStyle !== undefined) temporaryWeekStyle = options.weekStyle;
		if (options.project !== undefined) project = options.project;
		if (options.trip !== undefined) trip = options.trip;
		onDate(anchor, mode, project, todo, trip, mediaNav);
	}

	/** 进某个项目的详情页（null＝回总览） */
	function openProject(path: string | null) {
		dir = 0;
		creatingProject = false;
		project = path;
		mode = 'projects';
		todo = false;
		onDate(anchor, mode, project, todo, trip, mediaNav);
	}

	export function setDate(d: string, m?: Mode) {
		show({ date: d, mode: m, todo: false });
	}

	export function getExportContext(): ExportContext {
		return {
			mode: mode === 'stickers' ? 'week' : mode,
			trip: mode === 'travel' ? trip : null,
			...(todo && mode === 'year' ? { scope: { kind: 'my100' as const, date: anchor }, format: 'pdf' as const } : {}),
			date: anchor,
			weekStyle: displayedWeekStyle,
			project: mode === 'projects' ? project : null,
			...(mode === 'media' ? { media: { kind: mediaNav.kind, path: mediaNav.path } } : {}),
			doc: view.contentEl?.ownerDocument ?? activeDocument,
		};
	}

	function go(d: string, m: Mode = mode) {
		temporaryWeekStyle = null;
		picked = null;
		// 翻页方向：往后翻新页从右边进，往前翻从左边进；切视图不动（11-26 用户：「点击下一页给个翻页的效果」）
		dir = m !== mode || d === anchor ? 0 : d > anchor ? 1 : -1;
		anchor = d;
		// 点「项目」页签进总览
		if (m === 'projects') { project = null; creatingProject = false; }
		if (m === 'media') mediaNav = { kind: null, path: null };
		mode = m;
		if (noTodo(m)) todo = false;
		onDate(d, m, project, todo, trip, mediaNav);
	}

	// 上一页、下一页：周翻一周，月翻一个月，年翻一年，五年翻三天
	function page(n: number) {
		if (mode === 'year' || mode === 'travel') go(addMonths(anchor, 12 * n));
		else if (mode === 'month') go(addMonths(anchor, n));
		else go(addDays(anchor, mode === 'week' ? 7 * n : (narrow ? 1 : FIVE_DAYS) * n));
	}

	let dir = $state(0);
	// 系统设了「减少动态效果」就不动（照苹果 HIG、WCAG 2.3.3）
	const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
	const flipIn = $derived({ x: dir * 48, duration: dir && !reduceMotion ? 220 : 0, easing: cubicOut, opacity: 0 });
	const SEGS: [Mode, string][] = [['week', '周'], ['month', '月'], ['year', '年'], ['five', '五年'], ['projects', '项目']];
	const currentSegLabel = $derived.by(() => {
		void lang;
		return mode === 'stickers' ? t('贴纸') : mode === 'travel' ? t('旅行') : mode === 'media' ? t('书影音') : t(SEGS.find(([k]) => k === mode)?.[1] ?? SEGS[0]![1]);
	});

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
		const shown = displayedWeekStyle;
		temporaryWeekStyle = null;
		// 八格 ↔ 时间轴直接切换，不带动画
		if (shown !== next) dir = 0;
		if (weekStyle === next && plugin.settings.weekStyle === next) return;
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
	let weeklyMissing = $state<string[]>([]);

	async function reloadWeekly(targetAnchor = anchor) {
		const req = ++weeklySeq;
		const missing: string[] = [];
		const next = await loadWeeklyNote(plugin, targetAnchor, { missing });
		if (req !== weeklySeq || targetAnchor !== anchor) return;
		if (next.expectedWeeklyPath !== weekModel(plugin, anchor).expectedWeeklyPath) return;
		weeklyState = next;
		weeklyMissing = missing;
	}

	$effect(() => {
		void tick;
		const curAnchor = anchor;
		const expected = week.expectedWeeklyPath;
		if (todo || mode !== 'week' || plugin.index.sandboxed) {
			weeklyMissing = [];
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
	let travelView = $state<{ newTrip: () => void } | null>(null);
	let mediaView = $state<{ capture: () => void } | null>(null);
	function more(e: MouseEvent) {
		const menu = new Menu();
		menu.addItem((i) => i.setTitle(t('Todo')).setIcon('list-todo').setChecked(todo)
			.onClick(() => show({ mode: noTodo(mode) ? 'week' : mode, todo: !todo })));
		menu.addItem((i) => i.setTitle(t('贴纸')).setIcon('sticker').setChecked(mode === 'stickers')
			.onClick(() => go(anchor, 'stickers')));
		if (travelEnabled(plugin.settings)) menu.addItem((i) => i.setTitle(t('旅行')).setIcon('map-pin').setChecked(mode === 'travel')
			.onClick(() => { trip = null; go(anchor, 'travel'); }));
		if (plugin.settings.mediaEnabled !== false) menu.addItem((i) => i.setTitle(t('书影音')).setIcon('library').setChecked(mode === 'media')
			.onClick(() => go(anchor, 'media')));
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

	/** 书影音：单页返回总览，总览停在原来的分类分段 */
	function mediaBack() {
		setMediaNav({ kind: mediaNav.kind, path: null });
	}

	/** 左上角返回：先按层级回本模块的总览，已在顶层才交给 Obsidian 的「返回」 */
	function back() {
		if (!todo && mode === 'media' && mediaNav.path) { mediaBack(); return; }
		if (!todo && mode === 'projects' && project) { openProject(null); return; }
		if (!todo && mode === 'travel' && trip) { openTrip(null); return; }
		(plugin.app as unknown as { commands?: { executeCommandById?: (id: string) => void } }).commands?.executeCommandById?.('app:go-back');
	}


	const [topFold, bottomFold] = WEEK_GRID_LAYOUT.foldCols;
	const [rowBreak] = WEEK_GRID_LAYOUT.rowBreaks;
	const left = $derived(week.days.slice(rowBreak, bottomFold));
	const rightTop = $derived(week.days.slice(topFold, rowBreak));
	const rightBottom = $derived(week.days.slice(bottomFold));

	/** 窄栏（手机、窄分屏）里周视图按天竖排、时间轴和五年横着滑：打开时把看的那天（默认今天）滚到眼前。宽屏什么也不做。 */
	function revealDay(node: HTMLElement, date: string | null) {
		const run = (d: string | null) => {
			if (!d || !node.closest('.lp-narrow')) return;
			window.requestAnimationFrame(() => {
				const cell = node.querySelector<HTMLElement>(`.lp-cell[data-date="${d}"], .lp-tl2-day[data-date="${d}"], .lp-fv-day[data-date="${d}"]`)
					?? node.querySelector<HTMLElement>('.lp-cell.is-today, .lp-tl2-day.is-today');
				const box = cell?.closest<HTMLElement>('.lp-spread');
				if (!cell || !box) return;
				const a = cell.getBoundingClientRect(), b = box.getBoundingClientRect();
				// 时间轴横着滑（scroll-snap x）、钟点区竖着滚；八格竖着滚
				if (getComputedStyle(box).scrollSnapType.startsWith('x')) {
					box.scrollLeft += a.left - b.left;
					// 钟点区停在现在附近；不是这一周就停在早上八点。日期头和全天区钉在上面（第六轮），
					// 只算它们下面露出来的那一截：现在的钟点放在这一截的上四分之一处
					const col = box.querySelector<HTMLElement>('.lp-tl2-scale');
					const pinned = (col?.querySelector<HTMLElement>('.lp-tl2-head')?.offsetHeight ?? 0) + (col?.querySelector<HTMLElement>('.lp-tl2-allday')?.offsetHeight ?? 0);
					// 这一周、但还没到钟点区的第一个钟点（凌晨）：停在最上面，不去八点
					const early = !!box.querySelector('.lp-tl2-day.is-today') && new Date().getHours() < DAY_START;
					const mark = box.querySelector<HTMLElement>('.lp-tl2-scale .lp-tl2-now') ?? (early ? null : box.querySelectorAll<HTMLElement>('.lp-tl2-scale .lp-tl2-hour')[2]);
					if (mark) box.scrollTop += mark.getBoundingClientRect().top - b.top - pinned - (box.clientHeight - pinned) / 4;
				} else box.scrollTop += a.top - b.top;
			});
		};
		run(date);
		return { update: run };
	}

	/** 窄栏五年一屏一天：左右划一下换一天（横向位移大于纵向两倍、超过 3em 才算，竖着滚不受影响） */
	function swipe(node: HTMLElement, onPage: ((n: number) => void) | null) {
		let turn = onPage;
		let start: { x: number; y: number } | null = null;
		const down = (e: PointerEvent) => { start = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY }; };
		const up = (e: PointerEvent) => {
			if (!start || !turn) return;
			const dx = e.clientX - start.x, dy = e.clientY - start.y;
			start = null;
			if (Math.abs(dx) > 3 * (parseFloat(getComputedStyle(node).fontSize) || 16) && Math.abs(dx) > 2 * Math.abs(dy)) turn(dx < 0 ? 1 : -1);
		};
		node.addEventListener('pointerdown', down);
		node.addEventListener('pointerup', up);
		return {
			update(next: ((n: number) => void) | null) { turn = next; },
			destroy() { node.removeEventListener('pointerdown', down); node.removeEventListener('pointerup', up); },
		};
	}

	function shareTip(seg: WeekShareSegment): string {
		return t('{name} {hours} 小时（{p}%）', {
			name: seg.name,
			hours: Math.round((seg.minutes / 60) * 10) / 10,
			p: seg.percent,
		});
	}
</script>

<svelte:window onpointerup={() => clearRange()} />

<!-- 顶栏面包屑：项目详情、旅行单篇、书影音分类和作品共用一套（‹ 上一层 / 当前） -->
{#snippet crumb(parentLabel: string, onParent: () => void, currentTitle: string)}
	<div class="lp-top-title lp-crumb">
		<button type="button" class="lp-crumb-back" onclick={onParent}>
			<span class="lp-crumb-back-ic" use:icon={'chevron-left'} aria-hidden="true"></span>
			<span>{parentLabel}</span>
		</button>
		<span class="lp-crumb-sep" aria-hidden="true">/</span>
		<span class="lp-crumb-name lp-ink">{currentTitle}</span>
	</div>
{/snippet}

<!-- 顶栏右侧的文字按钮（今天、随便翻一天、新建、打开原笔记）：同一套外形；窄屏只留图标 -->
{#snippet topBtn(ic: string, label: string, onClick: () => void, primary: boolean = false, tour: string | undefined = undefined)}
	<button type="button" class="lp-top-btn" class:is-primary={primary} data-lp-tour={tour} aria-label={label} onclick={onClick}>
		<span class="lp-top-btn-ic" use:icon={ic} aria-hidden="true"></span>
		<span class="lp-top-btn-label">{label}</span>
	</button>
{/snippet}


{#key lang}
<div class="lp-view" class:lp-travel={mode === 'travel'}>
	<div class="lp-top" class:lp-tdo-top={todo && (mode === 'week' || mode === 'month')}>
		<span class="clickable-icon lp-top-back" role="button" tabindex="0" aria-label={t('返回')} use:icon={'arrow-left'} onclick={back} onkeydown={(e) => e.key === 'Enter' && back()}></span>
		{#if mode === 'week'}
			<div class="lp-top-title">{narrow ? compactRange(week.days[0]!.date, week.days[6]!.date) : week.title}<span class="lp-note-inline">{t('第 {n} 周', { n: week.num })}</span></div>
		{:else if mode === 'month'}
			<div class="lp-top-title is-big"><span class="lp-mword2"><Word cn={words.month(Number(anchor.slice(5, 7)))} en={words.monthEn(Number(anchor.slice(5, 7)))} /></span><span class="lp-myear">{anchor.slice(0, 4)}</span></div>
		{:else if mode === 'year' && todo}
			<div class="lp-top-title is-big is-w100"><span class="lp-mword2">{t('My wishes 100')}</span><span class="lp-myear">{t('of {year}', { year: anchor.slice(0, 4) })}</span></div>
		{:else if mode === 'year'}
			<div class="lp-top-title is-big"><span class="lp-yr-year">{anchor.slice(0, 4)}</span></div>
		{:else if mode === 'five'}
			<div class="lp-top-title">{narrow ? compactRange(anchor) : weekTitle(anchor, addDays(anchor, FIVE_DAYS - 1))}<span class="lp-note-inline">{t('五年日记')}</span></div>
		{:else if mode === 'projects' && !todo && project}
			{@render crumb(t('所有项目'), () => openProject(null), projectName)}
		{:else if mode === 'stickers'}
			<div class="lp-top-title">{t('贴纸')}</div>
		{:else if mode === 'travel' && trip}
			{@render crumb(t('旅行'), () => openTrip(null), tripName)}
		{:else if mode === 'travel'}
			<div class="lp-top-title">{t('旅行')}</div>
		{:else if mode === 'media' && mediaNav.path}
			{@render crumb(t('书影音'), mediaBack, mediaItem?.title ?? '')}
		{:else if mode === 'media'}
			<div class="lp-top-title">{t('书影音')}</div>
		{:else}
			<div class="lp-top-title">{t('项目')}</div>
		{/if}
		<div class="lp-actions">
			<FocusBar {plugin} {tick} />
			<button type="button" class="lp-seg-menu" data-lp-tour="view-mode" aria-haspopup="menu" onclick={openModeMenu}>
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
			{#if mode === 'five'}
				{@render topBtn('shuffle', t('随便翻一天'), () => void plugin.randomPastDay(picked))}
			{/if}
			{#if mode === 'travel' && !trip}
			<span class="clickable-icon lp-top-prev" role="button" tabindex="0" aria-label={t('上一页')} use:icon={'chevron-left'}
				onclick={() => page(-1)} onkeydown={(e) => e.key === 'Enter' && page(-1)}></span>
			<span class="lp-tr-year">{anchor.slice(0, 4)}</span>
			<span class="clickable-icon lp-top-next" role="button" tabindex="0" aria-label={t('下一页')} use:icon={'chevron-right'}
				onclick={() => page(1)} onkeydown={(e) => e.key === 'Enter' && page(1)}></span>
			{@render topBtn('plus', t('新建旅行'), () => travelView?.newTrip(), true)}
			{:else if mode === 'travel'}
				{@render topBtn('file-text', t('打开原笔记'), () => void openPath(plugin.app, trip!))}
			{:else if mode === 'media' && !todo}
			{#if mediaItem}
				{@render topBtn('file-text', t('打开原笔记'), () => void openPath(plugin.app, mediaItem!.path))}
			{:else if !mediaNav.path}
				{@render topBtn('plus', t('采集书影音'), () => mediaView?.capture(), true)}
			{/if}
			{:else if mode !== 'projects' && mode !== 'stickers'}
			<span class="clickable-icon lp-top-prev" role="button" tabindex="0" aria-label={t('上一页')} use:icon={'chevron-left'}
				onclick={() => page(-1)} onkeydown={(e) => e.key === 'Enter' && page(-1)}></span>
			<button type="button" class="lp-top-btn lp-top-today" onclick={() => go(todayYmd())}>{t('今天')}</button>
			<span class="clickable-icon lp-top-next" role="button" tabindex="0" aria-label={t('下一页')} use:icon={'chevron-right'}
				onclick={() => page(1)} onkeydown={(e) => e.key === 'Enter' && page(1)}></span>
			{:else if mode === 'projects' && !todo && project}
				{@render topBtn('file-text', t('打开原笔记'), () => void openPath(plugin.app, project!))}
			{:else if mode === 'projects' && !todo}
				{@render topBtn('plus', t('新建项目'), () => { creatingProject = true; }, true, 'new-project')}
			{/if}
			<button type="button" class="clickable-icon lp-top-more" aria-label={t('更多')} use:icon={'more-horizontal'} onclick={more}></button>
		</div>
		{#if mode === 'year' && !todo}<YearFigures {plugin} {anchor} {tick} />{/if}
	</div>
	<ReadError index={plugin.index} {tick} openSettings={() => plugin.openSettings()} />
	{#if !todo && mode === 'week'}
		<ReadError missing={weeklyMissing} retry={() => reloadWeekly()} />
	{/if}
	{#if !todo && mode === 'week' && week.share.length}
		<div class="lp-wshare" data-lp-tour="share" role="img" aria-label={week.share.map(shareTip).join(' · ')} data-tooltip-position="bottom">
			{#each week.share as seg (seg.id)}
				<span class="lp-wshare-seg lp-pc-{seg.color}" style:flex-grow={seg.minutes} title={shareTip(seg)}></span>
			{/each}
		</div>
	{/if}
	{#key `${mode}:${mode === 'travel' ? anchor.slice(0, 4) + (trip ?? '') : anchor}:${mode === 'week' && !todo ? displayedWeekStyle : ''}`}
	<div class="lp-pagewrap" in:fly={flipIn} use:revealDay={mode === 'week' ? anchor : null} use:swipe={narrow && mode === 'five' ? page : null}>
	{#if todo && mode === 'year'}
		<Wishes {plugin} year={anchor.slice(0, 4)} {tick} />
	{:else if todo && (mode === 'week' || mode === 'month' || mode === 'projects')}
		<TodoList {plugin} {mode} {anchor} {tick} />
	{:else if mode === 'stickers'}
		<Stickers {plugin} {tick} />
	{:else if mode === 'travel'}
		<TravelView bind:this={travelView} {plugin} {tick} year={anchor.slice(0, 4)} path={trip} onOpen={openTrip} />
	{:else if mode === 'media'}
		<MediaView bind:this={mediaView} {plugin} {tick} nav={mediaNav} onNav={setMediaNav} />
	{:else if mode === 'projects'}
		<Projects {plugin} {tick} path={project} creating={creatingProject} onOpen={openProject} onCreating={(on) => { creatingProject = on; }} />
	{:else if mode === 'month'}
		<Month {plugin} {view} {anchor} {tick} {picked} {narrow} onWeek={(d) => go(d, 'week')} />
	{:else if mode === 'year'}
		<Year {plugin} {anchor} {tick} onWeek={(d) => go(d, 'week')} onMonth={(d) => go(d, 'month')} />
	{:else if mode === 'five'}
		<Five {plugin} {anchor} {tick} {picked} />
	{:else if displayedWeekStyle === 'timeline'}
		<WeekTimeline {plugin} days={week.days} {tick} {narrow} weekly={activeWeekly} onReloadWeekly={() => reloadWeekly(anchor)} weeklyDate={week.mid} habits={week.habits} {stalled} />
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
					<WeekSummary {plugin} weekly={activeWeekly} weeklyDate={week.mid} hoverParent={view} />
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
				<DayCell {plugin} {view} {tick} {picked} day={week.days[0]!} col={0} />
				{#each left as d, i (d.date)}<DayCell {plugin} {view} {tick} {picked} day={d} col={rowBreak + i} />{/each}
			</div>
		</div>
		<div class="lp-page is-right">
			<div class="lp-grid2">
				{#each rightTop as d, i (d.date)}<DayCell {plugin} {view} {tick} {picked} day={d} col={topFold + i} />{/each}
				{#each rightBottom as d, i (d.date)}<DayCell {plugin} {view} {tick} {picked} day={d} col={bottomFold + i} />{/each}
			</div>
		</div>
	</div>
	{/if}
	</div>
	{/key}
</div>
{/key}
