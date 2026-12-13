import { Events, Platform, Plugin, TFile, getLanguage, moment, setTooltip, type Command, type WorkspaceLeaf } from 'obsidian';
import { LexDaysSettingTab, type SettingsTab } from './settings/tab';
import { closeSlotPicker } from './settings/groups';
import { cleanColorPalette, cleanProjectWidgets, defaultInboxExclude, DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION, type LexDaysSettings } from './settings/defaults';
import { cleanCategories } from './domain/category';
import { setLang, t, getLang, obsidianLanguage, showLunarDates, storageDefaults } from './i18n';
import { applyAppearance, clearAppearance } from './appearance';
import { TaskIndex } from './data/index';
import { Actions } from './data/actions';
import { Projects } from './data/projects';
import { coreDailyNoteSettings, dailyNoteSettings, legacyDailyNoteSettings, normalizeFolder, weeklyNoteDefaults } from './data/dailyNotes';
import { habitFolders } from './data/habits';
import { hideToast } from './data/toast';
import { ExportService } from './data/export/service';
import { todayYmd } from './domain/dates';
import { chooseScheduleScope } from './views/shared';
import { TODAY_VIEW, TodayView } from './views/TodayView';
import { PLANNER_VIEW, PlannerView, type PlannerShowOptions } from './views/PlannerView';
import { TourRunner } from './tour/runner';
import { createTourHost } from './tour/plugin';
import { shouldWelcome } from './tour/steps';

export default class LexDaysPlugin extends Plugin {
	settings!: LexDaysSettings;
	index!: TaskIndex;
	actions!: Actions;
	/** 项目与它的标签 */
	projects!: Projects;
	exporter!: ExportService;
	/** 'refresh'：索引、设置、日期变了，视图重画 */
	bus = new Events();
	private day = todayYmd();
	private firstToday = false;
	private firstInstall = false;
	private tour: TourRunner | null = null;
	private settingsTab?: LexDaysSettingTab;
	private ribbon?: HTMLElement;
	private localizedCommands: { key: string; command: Command }[] = [];

	private addLocalizedCommand(key: string, command: Omit<Command, 'name'>): void {
		const definition = { ...command, name: t(key, undefined, 'command') };
		this.localizedCommands.push({ key, command: this.addCommand(definition) });
	}

	async onload(): Promise<void> {
		await this.loadSettings();
		this.applyLanguage();
		this.index = new TaskIndex(this.app, () => this.settings);
		this.projects = new Projects(this.app);
		this.actions = new Actions(this.app, this.index, () => this.settings, this.projects, chooseScheduleScope);
		this.exporter = new ExportService(this.app, () => this.settings.weekStart);
		this.tour = new TourRunner(createTourHost(this));
		this.registerEvent(this.index.on('updated', () => this.refresh()));

		this.registerView(TODAY_VIEW, (leaf) => new TodayView(leaf, this));
		this.registerView(PLANNER_VIEW, (leaf) => new PlannerView(leaf, this));
		this.registerHoverLinkSource(PLANNER_VIEW, { display: 'LexDays', defaultMod: false });
		this.settingsTab = new LexDaysSettingTab(this.app, this);
		this.addSettingTab(this.settingsTab);

		this.registerEvent(this.app.workspace.on('window-open', (win) => applyAppearance(win.doc, this.settings, this.showLunar())));

		this.ribbon = this.addRibbonIcon('book-open', t('打开手账'), () => void this.openPlanner());
		this.addLocalizedCommand('打开「今天」', { id: 'open-today', callback: () => void this.openToday(true) });
		this.addLocalizedCommand('切换 Todo', { id: 'toggle-todo', callback: async () => {
			const ws = this.app.workspace;
			const active = ws.getActiveViewOfType(PlannerView);
			const leaf = active?.leaf ?? ws.getLeavesOfType(PLANNER_VIEW)[0];
			if (leaf?.view instanceof PlannerView) {
				await ws.revealLeaf(leaf);
				leaf.view.toggleTodo();
			} else await this.openPlanner(undefined, { todo: true });
		} });
		this.addLocalizedCommand('打开手账', { id: 'open-planner', callback: () => void this.openPlanner() });
		this.addLocalizedCommand('打开项目', { id: 'open-projects', callback: () => void this.openProject(null) });
		this.addLocalizedCommand('新建项目', { id: 'new-project', callback: async () => {
			const { NewProjectModal } = await import('./views/project/ProjectPicker');
			new NewProjectModal(this).open();
		} });
		this.addLocalizedCommand('查看项目', { id: 'show-project', callback: async () => {
			const { ProjectSwitchModal } = await import('./views/project/ProjectPicker');
			new ProjectSwitchModal(this).open();
		} });
		this.addLocalizedCommand('新手引导', { id: 'start-tour', callback: () => void this.startTour() });
		this.addLocalizedCommand('记一条快速笔记', { id: 'quick-note', callback: async () => {
			const { QuickNoteModal } = await import('./views/today/QuickNoteModal');
			new QuickNoteModal(this.app, this).open();
		} });
		this.addLocalizedCommand('导出手账…', { id: 'export-planner', callback: () => this.openExport() });

		this.app.workspace.onLayoutReady(async () => {
			await this.index.build();
			this.registerEvent(this.app.metadataCache.on('changed', (file, data, cache) => {
				void this.index.onChanged(file, data, cache);
				// 项目主页标签或属性改了：刷新项目索引和视图
				if (this.projects.isProjectFile(file) || this.projects.list().some((p) => p.path === file.path)) { this.projects.invalidate(); this.refresh(); }
				else if (this.isSideFile(file.path)) this.refresh();
			}));
			this.registerEvent(this.app.vault.on('delete', (f) => { this.index.onDeleted(f.path); this.projects.invalidate(); this.refresh(); }));
			this.registerEvent(this.app.vault.on('rename', (f, old) => { this.projects.invalidate(); if (f instanceof TFile) void this.index.onRenamed(f, old); }));
			this.registerEvent(this.app.vault.on('create', (f) => { if (f instanceof TFile) void this.index.onCreated(f); }));
			// 过了零点，「今天」换一天
			this.registerInterval(window.setInterval(() => {
				if (this.applyLanguage(false)) this.refresh();
				// 核心日记没有公开的配置变更事件；轻量比对配置，变化才重建，不重复读正文。
				void this.index.refreshStorageSettings();
				const d = todayYmd();
				if (d !== this.day) { this.day = d; this.refresh(); }
			}, 5_000));
			await this.openToday(this.firstToday && !Platform.isMobile);
			if (this.firstInstall && !Platform.isMobile) await this.openPlanner(undefined, { mode: 'week', weekStyle: 'grid' });
			this.firstToday = false;
			if (shouldWelcome(this.firstInstall, Platform.isMobile, this.settings.tourSeen)) this.tour?.showWelcome();
			this.firstInstall = false;
		});
	}

	onunload(): void {
		closeSlotPicker();
		this.tour?.destroy();
		this.tour = null;
		for (const doc of this.docs()) clearAppearance(doc);
		hideToast();
		activeDocument.querySelectorAll('.lp-tabs.is-float').forEach((el) => el.remove());
	}

	/** 习惯、周记、月记改了也要重画；周记、月记使用与读写相同的有效目录。 */
	private isSideFile(path: string): boolean {
		const daily = this.index.dailySettings();
		return [...habitFolders(this.settings), ...daily.readFolders, this.settings.weeklyFolder, this.settings.monthlyFolder,
			this.index.periodicSettings('weekly').folder, this.index.periodicSettings('monthly').folder].some((value) => {
			const folder = normalizeFolder(value);
			return folder ? path.startsWith(folder + '/') : !path.includes('/');
		});
	}

	/** 主窗口和所有弹出窗口的文档（外观类要每个窗口各加一份） */
	private docs(): Document[] {
		const out = new Set<Document>([activeDocument]);
		this.app.workspace.iterateAllLeaves((leaf) => { out.add(leaf.view.containerEl.doc); });
		return [...out];
	}

	refresh(): void {
		this.bus.trigger('refresh');
	}

	onRefresh(fn: () => void): () => void {
		const ref = this.bus.on('refresh', fn);
		return () => this.bus.offref(ref);
	}

	showLunar(): boolean {
		return showLunarDates(this.settings.showLunar);
	}

	private applyLanguage(forceAppearance = true): boolean {
		const next = obsidianLanguage(getLanguage, () => moment.locale());
		const changed = getLang() !== next;
		setLang(next);
		if (changed) {
			for (const { key, command } of this.localizedCommands) command.name = t(key, undefined, 'command');
			if (this.ribbon) setTooltip(this.ribbon, t('打开手账'));
			this.settingsTab?.update();
		}
		if (changed || forceAppearance) for (const doc of this.docs()) applyAppearance(doc, this.settings, this.showLunar());
		return changed;
	}

	async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as Record<string, unknown> | null;
		const firstInstall = !raw || Object.keys(raw).length === 0;
		this.firstInstall = firstInstall;
		const lang = obsidianLanguage(getLanguage, () => moment.locale());
		const saved = !firstInstall ? (migrateSettings(raw, lang) as Partial<LexDaysSettings>) : null;
		this.settings = Object.assign({}, firstInstall ? initialSettings(lang, !!coreDailyNoteSettings(this.app)) : DEFAULT_SETTINGS, saved ?? {});
		this.settings.blocks = Object.assign({}, DEFAULT_SETTINGS.blocks, saved?.blocks ?? {});
		this.settings.categories = cleanCategories(this.settings.categories);
		let changed = firstInstall || (!!raw && raw.version !== SETTINGS_VERSION);
		if (saved && !saved.dailyMode) {
			const d = legacyDailyNoteSettings(this.app);
			this.settings.dailyFolder = d.folder;
			this.settings.dailyFormat = d.format;
			this.settings.dailyTemplate = d.template;
			changed = true;
		}
		if (saved && !saved.monthlySummaryHeading) {
			this.settings.monthlySummaryHeading = storageDefaults(saved.language === 'zh' || saved.language === 'en' ? saved.language : lang).monthlySummaryHeading;
		}
		this.firstToday = !this.settings.overdueSince;
		if (this.firstToday) { this.settings.overdueSince = todayYmd(); changed = true; }
		this.settings.skipHeadings = [...this.settings.skipHeadings];
		this.settings.inboxHidden = [...this.settings.inboxHidden];
		if (!Array.isArray(raw?.inboxExclude)) this.settings.inboxExcludeCustomized = false;
		else if (typeof raw.inboxExcludeCustomized !== 'boolean') {
			// Older installs saved generated lists too. Preserve empty lists and any departure from the old default.
			const previousDefault = defaultInboxExclude(this.settings.habitFolder, dailyNoteSettings(this.app, this.settings).template);
			this.settings.inboxExcludeCustomized = !previousDefault.length || JSON.stringify(raw.inboxExclude) !== JSON.stringify(previousDefault);
		}
		this.refreshInboxDefaults();
		if (firstInstall) {
			const originalFolder = this.settings.weeklyFolder;
			const originalFormat = this.settings.weeklyFormat;
			// 只在首次安装做一次导入；以后重启、同步、保存不再探查第三方插件。
			this.app.workspace.onLayoutReady(async () => {
				if (this.settings.weeklyFolder !== originalFolder || this.settings.weeklyFormat !== originalFormat) return;
				const w = weeklyNoteDefaults(this.app);
				if (w) { this.settings.weeklyFolder = w.folder; this.settings.weeklyFormat = w.format; await this.saveSettings(); }
			});
		}
		// A release may read settings from a newer build in the same vault. Never
		// persist an automatic downgrade or race that build's external-change handler.
		const newerSettings = typeof raw?.version === 'number' && raw.version > SETTINGS_VERSION;
		if (changed && !newerSettings) await this.saveData(this.settings);
	}

	private refreshInboxDefaults(): void {
		const s = this.settings;
		if (!s.inboxExcludeCustomized) s.inboxExclude = defaultInboxExclude(s.habitFolder, dailyNoteSettings(this.app, s).template, s);
	}

	async saveSettings(): Promise<void> {
		this.refreshInboxDefaults();
		this.settings.categories = cleanCategories(this.settings.categories);
		this.settings.colorPalette = cleanColorPalette(this.settings.colorPalette);
		this.settings.projectWidgets = cleanProjectWidgets(this.settings.projectWidgets);
		await this.saveData(this.settings);
		this.applyLanguage();
		await this.index?.refreshStorageSettings();
		this.refresh();
	}

	/** 别的设备同步过来的设置（Obsidian 1.5.7+） */
	async onExternalSettingsChange(): Promise<void> {
		await this.loadSettings();
		this.applyLanguage();
		await this.index?.refreshStorageSettings();
		this.refresh();
	}

	async openToday(reveal: boolean): Promise<void> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(TODAY_VIEW)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return;
			await leaf.setViewState({ type: TODAY_VIEW, active: reveal });
		}
		if (reveal) await workspace.revealLeaf(leaf);
	}

	async openPlanner(date?: string, show: PlannerShowOptions = {}): Promise<void> {
		const { workspace } = this.app;
		const state = { ...(date ? { date } : {}), ...show };
		let leaf = workspace.getLeavesOfType(PLANNER_VIEW)[0];
		if (!leaf) {
			leaf = workspace.getLeaf('tab');
			await leaf.setViewState({ type: PLANNER_VIEW, active: true, state });
		} else if (Object.keys(state).length) {
			await leaf.setViewState({ type: PLANNER_VIEW, active: true, state });
		}
		await workspace.revealLeaf(leaf);
	}

	/** 进项目页：给了路径就进那个项目的详情，null 进总览。手账没开就先打开（侧栏里点项目徽章就是这种情况） */
	async openProject(path: string | null): Promise<void> {
		await this.openPlanner(undefined, { mode: 'projects', project: path });
	}

	openSettings(tab?: SettingsTab): void {
		if (tab) this.settingsTab?.selectTab(tab);
		const setting = (this.app as unknown as { setting?: { open: () => void; openTabById: (id: string) => void } }).setting;
		setting?.open();
		setting?.openTabById(this.manifest.id);
	}

	async startTour(): Promise<void> { await this.tour?.start(); }

	async openExport(): Promise<void> {
		const workspace = this.app.workspace as unknown as {
			getActiveViewOfType?: (type: typeof PlannerView) => PlannerView | null;
			getLeavesOfType?: (type: string) => WorkspaceLeaf[];
		};
		const active = workspace.getActiveViewOfType?.(PlannerView) ?? null;
		const leaf = workspace.getLeavesOfType?.(PLANNER_VIEW)?.[0];
		const view = active ?? (leaf?.view instanceof PlannerView ? leaf.view : null);
		const context = view?.getExportContext?.() ?? {
			mode: 'week' as const,
			date: todayYmd(),
			weekStyle: this.settings.weekStyle,
			project: null,
		};
		const { openExportModal } = await import('./views/ExportModal');
		openExportModal(this, context);
	}

	closeSettings(): void {
		(this.app as unknown as { setting?: { close: () => void } }).setting?.close();
	}
}
