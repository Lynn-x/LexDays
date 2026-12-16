// 主区「手账」（界面稿：主题-1-你的 Composer 默认.png）。P1 只有周视图八格。
// 月份签：Obsidian 每个视图被自己的格子裁掉，画不出界，所以插到 .workspace 外层、按主区底板右边沿定位（styles.css「月份索引签」注释）。
import { ItemView, type HoverParent, type HoverPopover, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import Planner from './planner/Planner.svelte';
import type { ExportContext } from './ExportModal';
import { t } from '../i18n';
import { todayYmd, weekDays } from '../domain/dates';
import type LexDaysPlugin from '../main';

export const PLANNER_VIEW = 'lexdays-planner';

export type PlannerMode = 'week' | 'month' | 'year' | 'five' | 'projects';
export type ViewMode = PlannerMode;
export type WeekStyle = 'grid' | 'timeline';
/** project：项目页里看的是哪个项目（项目笔记的路径）；null＝回到总览 */
export interface PlannerShowOptions { date?: string; mode?: ViewMode; todo?: boolean; weekStyle?: WeekStyle | null; project?: string | null }
const MODES: readonly PlannerMode[] = ['week', 'month', 'year', 'five', 'projects'];

interface PlannerExports {
	setDate: (d: string, mode?: PlannerMode) => void;
	show: (options: PlannerShowOptions) => void;
	getExportContext?: () => ExportContext;
}

export class PlannerView extends ItemView implements HoverParent {
	hoverPopover: HoverPopover | null = null;
	date = todayYmd();
	todo = false;
	mode: PlannerMode | null = null;
	/** 项目详情页看的是哪个项目；空＝总览 */
	project: string | null = null;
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
		this.component = mount(Planner, {
			target: this.contentEl,
			props: { plugin: this.plugin, view: this, initial: this.date, initialTodo: this.todo, initialMode: this.mode ?? this.plugin.settings.defaultView, initialWeekStyle: this.temporaryWeekStyle, initialProject: this.project,
				onDate: (d: string, m: PlannerMode, project: string | null, todo: boolean) => this.onDate(d, m, project, todo) },
		}) as Record<string, unknown> & PlannerExports;
		this.buildTabs();
		this.register(this.plugin.attachZoomWheel(this.contentEl, 'mainZoom'));
		const place = () => this.placeTabs();
		this.registerEvent(this.app.workspace.on('layout-change', place));
		this.registerEvent(this.app.workspace.on('active-leaf-change', place));
		this.registerEvent(this.app.workspace.on('resize', place));
		this.registerEvent(this.app.workspace.on('css-change', place));
		// 侧栏重画（换语言、改设置）后要重新量一次让开多少：等这一帧画完再量
		this.register(this.plugin.onRefresh(() => window.requestAnimationFrame(() => this.renderTabs())));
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
		const { date, mode, weekStyle, project } = options;
		const wasTodo = this.todo;
		this.todo = options.todo === true || (options.todo === undefined && !mode && this.todo);
		if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) this.date = date;
		if (mode && MODES.includes(mode)) this.mode = mode;
		if ((this.mode ?? this.plugin.settings.defaultView) === 'five' && this.todo) {
			if (options.todo === true && !mode) this.mode = 'week';
			else this.todo = false;
		}
		if (weekStyle !== undefined) this.temporaryWeekStyle = weekStyle;
		if (project !== undefined) this.project = typeof project === 'string' && project ? project : null;
		this.component?.show({ ...(this.todo || wasTodo ? { todo: this.todo } : {}), date: this.date, mode: this.mode ?? this.plugin.settings.defaultView, ...(weekStyle !== undefined ? { weekStyle } : {}),
			...(this.mode === 'projects' ? { project: this.project } : {}) });
		this.renderTabs();
	}

	getState(): Record<string, unknown> {
		return { date: this.date, mode: this.mode, ...(this.todo ? { todo: true } : {}), ...(this.project ? { project: this.project } : {}) };
	}

	getExportContext(): ExportContext {
		if (this.component?.getExportContext) return this.component.getExportContext();
		const activeMode = this.mode ?? this.plugin.settings.defaultView;
		return {
			mode: activeMode,
			...(this.todo && activeMode === 'year' ? { scope: { kind: 'my100' as const, date: this.date }, format: 'pdf' as const } : {}),
			date: this.date,
			weekStyle: this.temporaryWeekStyle ?? this.plugin.settings.weekStyle,
			project: activeMode === 'projects' ? this.project : null,
		};
	}

	private onDate(d: string, m: PlannerMode, project: string | null, todo: boolean) {
		this.todo = todo;
		this.date = d;
		this.mode = m;
		if (project !== undefined) this.project = project;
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
		const cur = this.todo || activeMode === 'year' ? 0 : Number(mid.slice(5, 7));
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
		this.placeTabs();
	}

	/** 贴着主区底板右外沿；不是当前显示的手账、或不在主区时藏起来 */
	private placeTabs() {
		const tabs = this.tabs;
		if (!tabs) return;
		// 项目页不按日期翻，月份签藏起来
		const visible = (this.todo || (this.mode ?? this.plugin.settings.defaultView) !== 'projects')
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
