import { Events, Platform, Plugin, TFile, getLanguage, moment, setTooltip, type Command, type WorkspaceLeaf } from 'obsidian';
import { LexDaysSettingTab, type SettingsTab } from './settings/tab';
import { closeSlotPicker } from './settings/colors';
import { cleanCalDav, cleanColorPalette, cleanScheduleStyle, cleanProjectWidgets, cleanTodoSplit, defaultInboxExclude, DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION, type IcsSubscriptionConfig, type LexDaysSettings } from './settings/defaults';
import { cleanCategories } from './domain/category';
import { setLang, t, getLang, obsidianLanguage, showLunarDates, storageDefaults } from './i18n';
import { applyAppearance, clearAppearance } from './appearance';
import { attachZoomWheel } from './views/zoomWheel';
import { TaskIndex } from './data/index';
import { Actions } from './data/actions';
import { Projects } from './data/projects';
import { coreDailyNoteSettings, dailyNoteSettings, legacyDailyNoteSettings, normalizeFolder, weeklyNoteDefaults } from './data/dailyNotes';
import { habitFolders } from './data/habits';
import { hideToast } from './data/toast';
import { ExportService } from './data/export/service';
import { addDays, todayYmd } from './domain/dates';
import { lexDaysEvents, parseIcsEvents } from './domain/ics';
import { CalDavClient, type CalDavAccount, type CalendarInfo } from './data/caldav/client';
import { IcsSubscriptionClient } from './data/caldav/subscription';
import { toExternalEvents, type ExternalEvent } from './data/caldav/external';
import { CredentialStore, obsidianBackend } from './data/caldav/credentials';
import { CalDavSync, localStateStore, type SourceStatus, type SyncSummary } from './data/caldav/sync';
import { obsidianTransport } from './data/caldav/transport';
import { addSubscription, removeAccount, removeSubscription } from './data/caldav/sources';
import { chooseScheduleScope } from './views/shared';
import { TODAY_VIEW, TodayView } from './views/TodayView';
import { PLANNER_VIEW, PlannerView, type PlannerShowOptions } from './views/PlannerView';
import { TourRunner } from './tour/runner';
import { createTourHost } from './tour/plugin';
import { shouldWelcome } from './tour/steps';

/** 本地日程改动后等多久再推送（连着改只推一次） */
const PUSH_DELAY_MS = 10_000;

export default class LexDaysPlugin extends Plugin {
	settings!: LexDaysSettings;
	index!: TaskIndex;
	actions!: Actions;
	/** 项目与它的标签 */
	projects!: Projects;
	exporter!: ExportService;
	private caldavSync?: CalDavSync;
	private caldavCredentials?: CredentialStore;
	private caldavHttp?: CalDavClient;
	private icsHttp?: IcsSubscriptionClient;
	private pushTimer = 0;
	private unloaded = false;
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
		this.registerEvent(this.index.on('updated', () => { this.refresh(); this.schedulePush(); }));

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
			// 先接上监听再建索引：冷启动时元数据缓存还在补算关闭期间外部新增、改过的笔记，
			// 这段时间里的 changed 不能漏；索引侧的处理会等建完再解析，不会被重建清掉。
			this.watchVault();
			await this.index.build();
			// 过了零点，「今天」换一天
			this.registerInterval(window.setInterval(() => {
				if (this.applyLanguage(false)) this.refresh();
				// 核心日记没有公开的配置变更事件；轻量比对配置，变化才重建，不重复读正文。
				void this.index.refreshStorageSettings();
				const d = todayYmd();
				if (d !== this.day) { this.day = d; this.refresh(); }
			}, 5_000));
			// 外部日历：每分钟看一眼是否到了同步间隔；没开就直接跳过，不建同步器、不联网
			const tickCalDav = () => { if (this.settings.caldav.enabled) void this.caldav.tick(); };
			tickCalDav();
			this.registerInterval(window.setInterval(tickCalDav, 60_000));
			await this.openToday(this.firstToday && !Platform.isMobile);
			if (this.firstInstall && !Platform.isMobile) await this.openPlanner(undefined, { mode: 'week', weekStyle: 'grid' });
			this.firstToday = false;
			if (shouldWelcome(this.firstInstall, Platform.isMobile, this.settings.tourSeen)) this.tour?.showWelcome();
			this.firstInstall = false;
		});
	}

	/** 本机的 CalDAV 密码（钥匙串）；按库区分 */
	get credentials(): CredentialStore {
		return this.caldavCredentials ??= new CredentialStore(obsidianBackend(this.app), this.app.vault.getName());
	}

	private get caldavClient(): CalDavClient {
		return this.caldavHttp ??= new CalDavClient(obsidianTransport);
	}

	private get icsClient(): IcsSubscriptionClient {
		return this.icsHttp ??= new IcsSubscriptionClient(obsidianTransport);
	}

	/** 外部日历（CalDAV）同步；第一次用到时才建 */
	get caldav(): CalDavSync {
		return this.caldavSync ??= new CalDavSync({
			client: this.caldavClient,
			ics: this.icsClient,
			settings: () => this.settings.caldav,
			password: (account) => this.credentials.accountPassword(account),
			subscriptionUrl: (sub) => this.credentials.subscriptionUrl(sub.id),
			snapshot: (range) => {
				if (!this.index.ready) return null;
				const { once, series } = this.index.pushSource(range);
				return lexDaysEvents(once, series, this.app.vault.getName());
			},
			store: localStateStore(this.app),
			// 卸载后才回来的同步结果不再刷新视图
			onChange: () => { if (!this.unloaded) this.refresh(); },
		});
	}

	/** 设置页「连接并获取日历列表」：用这个账号填的服务器、用户名和这次输入的密码找日历 */
	discoverCalendars(account: CalDavAccount, password: string): Promise<CalendarInfo[]> {
		return this.caldavClient.discoverCalendars({ preset: account.preset, serverUrl: account.serverUrl, username: account.username }, password);
	}

	/** 删一个日历账号：设置里去掉，本机钥匙串里的密码当场清掉 */
	async removeCalendarAccount(id: string): Promise<void> {
		if (removeAccount(this.settings.caldav, this.credentials, id)) await this.saveSettings();
	}

	/** 加一个日历订阅（.ics / webcal://）：链接只进本机钥匙串；链接不安全或不合法时返回 null */
	async addCalendarSubscription(input: Parameters<typeof addSubscription>[2]): Promise<IcsSubscriptionConfig | null> {
		const sub = addSubscription(this.settings.caldav, this.credentials, input);
		if (sub) await this.saveSettings();
		return sub;
	}

	/** 设置页添加或更新订阅前试取一次：返回同步范围内的日程条数；链接不能用时抛 CalDavError */
	async testCalendarSubscription(url: string): Promise<number> {
		const text = await this.icsClient.fetchIcs(url);
		const c = this.settings.caldav;
		const today = todayYmd();
		return parseIcsEvents(text, { from: addDays(today, -c.syncWindowPastDays), to: addDays(today, c.syncWindowFutureDays) }).length;
	}

	/** 某个账号或订阅上次同步的结果；没建同步器时没有 */
	caldavSourceStatus(id: string): SourceStatus | undefined {
		return this.caldavSync?.sourceStatus(id);
	}

	/** 删一个日历订阅：设置里去掉，本机钥匙串里的链接当场清掉 */
	async removeCalendarSubscription(id: string): Promise<void> {
		if (removeSubscription(this.settings.caldav, this.credentials, id)) await this.saveSettings();
	}

	/** 上次同步的结果；没开同步时不建同步器 */
	caldavLastSync(): SyncSummary | undefined {
		return this.settings.caldav.enabled ? this.caldav.lastSync : this.caldavSync?.lastSync;
	}

	/** 周、月视图要叠上的外部日程（只读）；没开同步或还没拉取过就是空的，不建同步器、不联网 */
	externalEvents(from: string, to: string): ExternalEvent[] {
		if (!this.settings.caldav.enabled || !this.caldavSync) return [];
		return toExternalEvents(this.caldavSync.eventsBetween(from, to));
	}

	/** 本地日程改了：开着推送时，停手 10 秒后在后台同步一次 */
	private schedulePush(): void {
		const c = this.settings.caldav;
		if (!c.enabled || !c.pushEnabled || !c.pushCalendarUrl) return;
		window.clearTimeout(this.pushTimer);
		this.pushTimer = window.setTimeout(() => { if (!this.unloaded) void this.caldav.syncNow(); }, PUSH_DELAY_MS);
	}

	onunload(): void {
		this.unloaded = true;
		if (this.pushTimer) window.clearTimeout(this.pushTimer);
		closeSlotPicker();
		this.tour?.destroy();
		this.tour = null;
		for (const doc of this.docs()) clearAppearance(doc);
		hideToast();
		activeDocument.querySelectorAll('.lp-tabs.is-float').forEach((el) => el.remove());
	}

	/** 库和元数据缓存的变化 → 索引、项目名录、视图。布局就绪时接一次。 */
	private watchVault(): void {
		// 布局恢复时视图可能已按半成品的元数据缓存建过项目名录，这里作废，下次按需重建（只读元数据，不读正文）。
		this.projects.invalidate();
		const cache = this.app.metadataCache;
		this.registerEvent(cache.on('changed', (file, data, meta) => {
			void this.index.onChanged(file, data, meta);
			// 项目主页标签或属性改了：刷新项目索引和视图
			if (this.projects.isProjectFile(file) || this.projects.list().some((p) => p.path === file.path)) { this.projects.invalidate(); this.refresh(); }
			else if (this.isSideFile(file.path)) this.refresh();
		}));
		// 启动后第一次全部解析完：项目名录只认元数据，再作废一次兜底；之后每次编辑都会触发 resolved，不再处理。
		const first = cache.on('resolved', () => { cache.offref(first); this.projects.invalidate(); this.refresh(); });
		this.registerEvent(first);
		this.registerEvent(this.app.vault.on('delete', (f) => { this.index.onDeleted(f.path); this.projects.invalidate(); this.refresh(); }));
		this.registerEvent(this.app.vault.on('rename', (f, old) => { this.projects.invalidate(); if (f instanceof TFile) void this.index.onRenamed(f, old); }));
		this.registerEvent(this.app.vault.on('create', (f) => { if (f instanceof TFile) void this.index.onCreated(f); }));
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

	/** 主窗口、所有弹出窗口和设置窗口的文档（外观类要每个窗口各加一份） */
	private docs(): Document[] {
		const out = new Set<Document>([activeDocument]);
		this.app.workspace.iterateAllLeaves((leaf) => { out.add(leaf.view.containerEl.doc); });
		// Obsidian 1.15 的设置可以开在独立窗口：分类色点、选色浮层也要拿到同一份外观
		const settingsDoc = this.settingsTab?.containerEl?.ownerDocument;
		if (settingsDoc) out.add(settingsDoc);
		return [...out];
	}

	/** 外观设置重新落到每个窗口上；不重画视图、不存盘 */
	applyAppearanceAll(): void {
		for (const doc of this.docs()) applyAppearance(doc, this.settings, this.showLunar());
	}

	/** Ctrl + 滚轮调「手账大小」「侧栏大小」：立即生效，停手后存一次 */
	attachZoomWheel(el: HTMLElement, key: 'mainZoom' | 'sideZoom'): () => void {
		return attachZoomWheel(el, {
			get: () => this.settings[key],
			set: (v) => { this.settings[key] = v; },
			apply: () => this.applyAppearanceAll(),
			save: () => this.saveSettings(),
		});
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
		if (changed || forceAppearance) this.applyAppearanceAll();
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
		this.settings.scheduleStyle = cleanScheduleStyle(this.settings.scheduleStyle);
		this.settings.todoSplit = cleanTodoSplit(this.settings.todoSplit);
		this.settings.projectWidgets = cleanProjectWidgets(this.settings.projectWidgets);
		this.settings.caldav = cleanCalDav(this.settings.caldav);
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
