// 主区「手账」（界面稿：主题-1-你的 Composer 默认.png）。P1 只有周视图八格。
// 月份签：Obsidian 每个视图被自己的格子裁掉，画不出界，所以插到 .workspace 外层、按主区底板右边沿定位（styles.css「月份索引签」注释）。
import { travelEnabled } from '../domain/travel';
import { ItemView, type HoverParent, type HoverPopover, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import Planner from './planner/Planner.svelte';
import type { ExportContext } from './ExportModal';
import { t } from '../i18n';
import { todayYmd, weekDays } from '../domain/dates';
import type LexDaysPlugin from '../main';
import { MEDIA_KINDS, type MediaKind } from '../domain/media';

export const PLANNER_VIEW = 'lexdays-planner';

export type PlannerMode = 'week' | 'month' | 'year' | 'five' | 'projects' | 'stickers' | 'travel' | 'media';
export type ViewMode = PlannerMode;
/** 这几个视图没有 Todo：打开它们时 Todo 一律关掉（周视图的「更多」里再打开 Todo 会回到周视图） */
export const NO_TODO_MODES: readonly PlannerMode[] = ['five', 'stickers', 'travel', 'media'];
export const isNoTodoMode = (m: PlannerMode | null | undefined): boolean => !!m && NO_TODO_MODES.includes(m);
export type WeekStyle = 'grid' | 'timeline';
/** project：项目页里看的是哪个项目（项目笔记的路径）；null＝回到总览 */
/** trip：旅行页看的是哪一趟（旅行笔记路径）；null＝总览 */
/** media：书影音里看的是哪部作品（作品笔记的路径）；null＝回到总览。mediaKind：总览选中的分类分段（书 / 影视 / 音乐），null＝全部 */
export interface PlannerShowOptions { date?: string; mode?: ViewMode; todo?: boolean; weekStyle?: WeekStyle | null; project?: string | null; trip?: string | null; media?: string | null;
	mediaKind?: MediaKind | null;
	/** 随便翻一天抽到的那天：五年视图里标出来（只在这次显示里有效，不存进布局） */
	pick?: string | null }
const MODES: readonly PlannerMode[] = ['week', 'month', 'year', 'five', 'projects', 'stickers', 'travel', 'media'];

/** 设置里关掉的模块不能停留，也不显示书口签 */
function modeEnabled(settings: LexDaysPlugin['settings'], mode: PlannerMode | null): boolean {
	return !(mode === 'travel' && !travelEnabled(settings)) && !(mode === 'media' && settings.mediaEnabled === false);
}

interface PlannerExports {
	setNarrow?: (narrow: boolean) => void;
	setDate: (d: string, mode?: PlannerMode) => void;
	show: (options: PlannerShowOptions) => void;
	getExportContext?: () => ExportContext;
}

export class PlannerView extends ItemView implements HoverParent {
	hoverPopover: HoverPopover | null = null;
	date = todayYmd();
	todo = false;
	mode: PlannerMode | null = null;
	/** 上一次随便翻一天抽到的那天，下次尽量换一天 */
	pickedDay: string | null = null;
	/** 项目详情页看的是哪个项目；空＝总览 */
	project: string | null = null;
	trip: string | null = null;
	/** 书影音停在哪一层：分类和作品路径；都空＝三排总览 */
	media: string | null = null;
	mediaKind: MediaKind | null = null;
	private temporaryWeekStyle: WeekStyle | null = null;
	private component: (Record<string, unknown> & PlannerExports) | null = null;
	private tabs: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: LexDaysPlugin) {
		super(leaf);
		this.navigation = true;
	}

	getViewType(): string { return PLANNER_VIEW; }
	getDisplayText(): string { return t('手账'); }
	getIcon(): string { return 'book-open'; }

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass('lp-planner-host');
		this.markNarrow();
		this.component = mount(Planner, {
			target: this.contentEl,
			props: { plugin: this.plugin, view: this, initial: this.date, initialTodo: this.todo, initialMode: this.mode ?? this.plugin.settings.defaultView, initialWeekStyle: this.temporaryWeekStyle, initialProject: this.project, initialTrip: this.trip,
				initialMedia: { kind: this.mediaKind, path: this.media },
				initialNarrow: !!this.contentEl.classList?.contains('lp-narrow'),
				onDate: (d: string, m: PlannerMode, project: string | null, todo: boolean, trip?: string | null, media?: { kind: MediaKind | null; path: string | null }) => this.onDate(d, m, project, todo, trip, media) },
		}) as Record<string, unknown> & PlannerExports;
		this.buildTabs();
		this.register(this.plugin.attachZoomWheel(this.contentEl, 'mainZoom'));
		const place = () => { this.markNarrow(); this.placeTabs(); };
		this.registerEvent(this.app.workspace.on('layout-change', place));
		this.registerEvent(this.app.workspace.on('active-leaf-change', place));
		this.registerEvent(this.app.workspace.on('resize', place));
		this.registerEvent(this.app.workspace.on('css-change', place));
		// 侧栏重画（换语言、改设置）后要重新量一次让开多少：等这一帧画完再量
		this.register(this.plugin.onRefresh(() => {
			if (!modeEnabled(this.plugin.settings, this.mode)) this.show({ mode: 'week' });
			window.requestAnimationFrame(() => this.renderTabs());
		}));
		const ro = new ResizeObserver(place);
		ro.observe(this.contentEl);
		this.register(() => ro.disconnect());
		window.setTimeout(place, 50);
	}

	async onClose(): Promise<void> {
		if (this.component) await unmount(this.component);
		this.component = null;
		this.tabs?.remove();
		this.tabs = null;
		this.clearSidebarPad();
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const st = state as PlannerShowOptions | null;
		if (st) this.show(st);
		await super.setState(state, result);
	}

	/** Programmatic navigation does not persist the optional week style. */
	show(options: PlannerShowOptions): void {
		const { date, mode, weekStyle, project, trip } = options;
		const wasTodo = this.todo;
		if (options.pick) this.pickedDay = options.pick;
		this.todo = options.todo === true || (options.todo === undefined && !mode && this.todo);
		if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) this.date = date;
		if (mode && MODES.includes(mode)) this.mode = mode;
		// 恢复的布局、前进后退也可能指向已关掉的模块
		if (!modeEnabled(this.plugin.settings, this.mode)) this.mode = 'week';
		const curMode = this.mode ?? this.plugin.settings.defaultView;
		if (isNoTodoMode(curMode) && this.todo) {
			if (options.todo === true && !mode) this.mode = 'week';
			else this.todo = false;
		}
		if (weekStyle !== undefined) this.temporaryWeekStyle = weekStyle;
		if (project !== undefined) this.project = typeof project === 'string' && project ? project : null;
		if (!travelEnabled(this.plugin.settings)) this.trip = null;
		else if (trip !== undefined) this.trip = typeof trip === 'string' && trip ? trip : null;
		if (options.media !== undefined) this.media = typeof options.media === 'string' && options.media ? options.media : null;
		if (options.mediaKind !== undefined) this.mediaKind = options.mediaKind && MEDIA_KINDS.includes(options.mediaKind) ? options.mediaKind : null;
		else if (options.media !== undefined) this.mediaKind = null;
		this.component?.show({ ...(this.todo || wasTodo ? { todo: this.todo } : {}), date: this.date, mode: this.mode ?? this.plugin.settings.defaultView, ...(weekStyle !== undefined ? { weekStyle } : {}),
			...(this.mode === 'projects' ? { project: this.project } : {}), ...(this.mode === 'travel' ? { trip: this.trip } : {}), ...(options.media !== undefined || options.mediaKind !== undefined ? { media: this.media, mediaKind: this.mediaKind } : {}), ...(options.pick ? { pick: options.pick } : {}) });
		this.renderTabs();
	}

	getState(): Record<string, unknown> {
		return { date: this.date, mode: this.mode, ...(this.todo ? { todo: true } : {}), ...(this.project ? { project: this.project } : {}), ...(this.trip ? { trip: this.trip } : {}),
			...(this.mode === 'media' && (this.media || this.mediaKind) ? { media: this.media, mediaKind: this.mediaKind } : {}) };
	}

	getExportContext(): ExportContext {
		if (this.component?.getExportContext) return this.component.getExportContext();
		const activeMode = this.mode ?? this.plugin.settings.defaultView;
		return {
			mode: activeMode === 'stickers' ? 'week' : activeMode,
			trip: activeMode === 'travel' ? this.trip : null,
			...(this.todo && activeMode === 'year' ? { scope: { kind: 'my100' as const, date: this.date }, format: 'pdf' as const } : {}),
			date: this.date,
			weekStyle: this.temporaryWeekStyle ?? this.plugin.settings.weekStyle,
			project: activeMode === 'projects' ? this.project : null,
		};
	}

	private onDate(d: string, m: PlannerMode, project: string | null, todo: boolean, trip?: string | null, media?: { kind: MediaKind | null; path: string | null }) {
		this.todo = todo;
		this.date = d;
		this.mode = m;
		if (project !== undefined) this.project = project;
		if (trip !== undefined) this.trip = trip;
		if (media) { this.media = media.path; this.mediaKind = media.kind; }
		this.renderTabs();
		this.app.workspace.requestSaveLayout();
	}

	toggleTodo(): void { this.show({ todo: !this.todo }); }

	private buildTabs() {
		this.tabs = this.app.workspace.containerEl.createDiv({ cls: 'lp-tabs is-float' });
		this.renderTabs();
	}

	private renderTabs() {
		if (!this.tabs) return;
		const activeMode = this.mode ?? this.plugin.settings.defaultView;
		// 一周跨两个月时，按这周中间那天算（和左上角大字月份一致）；年视图不高亮单月
		const mid = activeMode === 'week' ? (weekDays(this.date, this.plugin.settings.weekStart)[3] ?? this.date) : this.date;
		const cur = this.todo || activeMode === 'year' || activeMode === 'travel' || activeMode === 'media' ? 0 : Number(mid.slice(5, 7));
		const year = mid.slice(0, 4);
		this.tabs.empty();
		const todoTab = this.tabs.createSpan({ text: t('Todo'), cls: 'lp-tabs-todo' + (this.todo ? ' is-active' : '') });
		todoTab.setAttr('role', 'button');
		todoTab.setAttr('tabindex', '0');
		todoTab.setAttr('aria-pressed', String(this.todo));
		todoTab.addEventListener('click', () => this.toggleTodo());
		todoTab.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.toggleTodo(); }
		});
		for (let m = 1; m <= 12; m++) {
			const s = this.tabs.createSpan({ text: String(m), cls: m === cur ? 'is-active' : '' });
			s.setAttr('role', 'button');
			s.setAttr('aria-label', `${year}-${String(m).padStart(2, '0')}`);
			// 点月份签跳到那个月的月历（11-26 用户：「我希望点击这个页签是跳转月历界面」）
			s.addEventListener('click', () => this.component?.setDate(`${year}-${String(m).padStart(2, '0')}-01`, 'month'));
		}
		// 月份签下面一张竖排「旅行」签（顶栏仍是五个一级视图）
		if (modeEnabled(this.plugin.settings, 'travel')) {
			const travelTab = this.tabs.createSpan({ text: t('旅行'), cls: 'lp-tabs-travel' + (activeMode === 'travel' && !this.todo ? ' is-active' : '') });
			travelTab.setAttr('role', 'button');
			travelTab.setAttr('tabindex', '0');
			travelTab.setAttr('aria-pressed', String(activeMode === 'travel' && !this.todo));
			const openTravel = () => this.show({ mode: 'travel', todo: false, trip: null });
			travelTab.addEventListener('click', openTravel);
			travelTab.addEventListener('keydown', (event) => {
				if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openTravel(); }
			});
		}
		// 书口签：月签下方一枚竖排「书影音」，进三排总览（Item 189）
		if (modeEnabled(this.plugin.settings, 'media')) {
			const media = this.tabs.createSpan({ text: t('书影音'), cls: 'lp-tabs-media' + (activeMode === 'media' && !this.todo ? ' is-active' : '') });
			media.setAttr('role', 'button');
			media.setAttr('tabindex', '0');
			media.setAttr('aria-pressed', String(activeMode === 'media' && !this.todo));
			const openMedia = () => this.show({ mode: 'media', todo: false, media: null });
			media.addEventListener('click', openMedia);
			media.addEventListener('keydown', (event) => {
				if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openMedia(); }
			});
		}
		this.placeTabs();
	}

	/** 手机竖屏、窄分屏（主区不到 46em）换成单栏排法：周按天竖排，时间轴和五年在内容区里横着滑，头部分两行（样式见 styles.src.css「窄栏」）。
	 *  按主区自己的宽度判断，不按设备：桌面拖窄的分屏和手机走同一套。 */
	private markNarrow() {
		const w = this.contentEl.clientWidth;
		if (!w) return;
		const narrow = w < 46 * (parseFloat(getComputedStyle(this.contentEl).fontSize) || 16);
		this.contentEl.toggleClass('lp-narrow', narrow);
		this.component?.setNarrow?.(narrow);
	}

	/** 贴着主区底板右外沿；不是当前显示的手账、或不在主区时藏起来 */
	private placeTabs() {
		const tabs = this.tabs;
		if (!tabs) return;
		// 项目页、贴纸页不按日期翻，月份签藏起来
		const curMode = this.mode ?? this.plugin.settings.defaultView;
		const visible = (this.todo || (curMode !== 'projects' && curMode !== 'stickers'))
			&& this.leaf.getRoot() === this.app.workspace.rootSplit && this.contentEl.offsetParent !== null
			&& this.contentEl.clientWidth >= 34 * parseFloat(getComputedStyle(this.contentEl).fontSize);
		if (!visible) { tabs.hide(); this.clearSidebarPad(); return; }
		tabs.show();
		const card = this.contentEl.getBoundingClientRect();
		tabs.setCssProps({ '--lp-tabs-left': `${card.right}px`, '--lp-tabs-top': `${card.top + 44}px` });
		// 主题没在底板和侧栏之间留缝时，侧栏「今天」往右让开月份签实际侵入的宽度，保持左右留白对称
		const side = activeDocument.querySelector<HTMLElement>('.mod-right-split .lp-today-host');
		if (side && side.offsetParent !== null) {
			const padL = parseFloat(getComputedStyle(side).paddingLeft) || 0;
			const over = card.right + tabs.offsetWidth - (side.getBoundingClientRect().left + padL);
			side.setCssProps({ '--lp-side-pad': over > 0 ? `${Math.ceil(over)}px` : '0px' });
		}
	}

	private clearSidebarPad() {
		const side = activeDocument.querySelector<HTMLElement>('.mod-right-split .lp-today-host');
		side?.setCssProps({ '--lp-side-pad': '0px' });
	}
}
