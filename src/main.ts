import { travelEnabled } from './domain/travel';
import { TRAVEL_AVAILABLE } from './domain/features';
import { Stickers } from './data/stickers/service';
import { MediaLibrary } from './data/media';
import { readSettings, type SettingsRead } from './settings/recovery';
import { clearTrips, forgetTrip, inTravelFolder, isTravelPath } from './data/travel';
import { MediaTitleSuggest } from './editor/mediaSuggest';
import { cleanStickers, imagePath } from './domain/stickers';
import { configureExportAssets } from './data/export/assets';
import { NewProjectModal, ProjectSwitchModal } from './views/project/ProjectPicker';
import { MediaCaptureModal } from './views/media/MediaCaptureModal';
import { QuickNoteModal } from './views/today/QuickNoteModal';
import { openExportModal } from './views/ExportModal';
import { Events, Notice, Platform, Plugin, TFile, TFolder, getLanguage, moment, setTooltip, type Command, type WorkspaceLeaf } from 'obsidian';
import { FocusTimer } from './stores/focus';
import { LexDaysSettingTab, type SettingsTab } from './settings/tab';
import { closeSlotPicker } from './settings/colors';
import { cleanCalDav, cleanColorPalette, cleanMediaShelfStyle, cleanScheduleStyle, cleanProjectWidgets, cleanTodoSplit, defaultInboxExclude, DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION, type IcsSubscriptionConfig, type LexDaysSettings } from './settings/defaults';
import { cleanCategories } from './domain/category';
import { setLang, t, getLang, longDate, obsidianLanguage, showLunarDates, storageDefaults } from './i18n';
import { fiveAnchorFor, pickRandomPastDay } from './domain/random-day';
import { applyAppearance, clearAppearance } from './appearance';
import { attachZoomWheel } from './views/zoomWheel';
import { indexTimers, TaskIndex } from './data/index';
import { Actions } from './data/actions';
import { clearVacantHomes, Projects } from './data/projects';
import { coreDailyNoteSettings, dailyNoteSettings, legacyDailyNoteSettings, normalizeFolder, weeklyNoteDefaults } from './data/dailyNotes';
import { habitFolders } from './data/habits';
import { hideToast } from './data/toast';
import { ExportService } from './data/export/service';
import { addDays, todayYmd } from './domain/dates';
import { calendarDate } from './domain/calendarFields';
import { lexDaysEvents, parseIcsEvents } from './domain/ics';
import { CalDavClient, type CalDavAccount, type CalendarDiscovery } from './data/caldav/client';
import { IcsSubscriptionClient } from './data/caldav/subscription';
import { toExternalEvents, type ExternalEvent } from './data/caldav/external';
import { CredentialStore, obsidianBackend } from './data/caldav/credentials';
import { CalDavSync, localStateStore, type SourceStatus, type SyncSummary } from './data/caldav/sync';
import { obsidianTransport } from './data/caldav/transport';
import { addSubscription, removeAccount, removeSubscription } from './data/caldav/sources';
import { revealActive, revealAfterEnter, revealFocused, stopReveal } from './views/keyboard';
import { blockCheckboxZone, checkboxZoneClick, chooseScheduleScope } from './views/shared';
import { TODAY_VIEW, TodayView } from './views/TodayView';
import { PLANNER_VIEW, PlannerView, type PlannerShowOptions } from './views/PlannerView';
import { closeActiveStickerPopover } from './views/stickers/popovers';
import { TourRunner } from './tour/runner';
import { createTourHost } from './tour/plugin';
import { shouldWelcome } from './tour/steps';

/** 本地日程改动后等多久再推送（连着改只推一次） */
const PUSH_DELAY_MS = 10_000;

// EditorSuggest 的注销跟随注册它的 Plugin。用子组件让关闭书影音立即撤销注册。
class MediaSuggestions extends Plugin {}

export default class LexDaysPlugin extends Plugin {
	private suggestions?: MediaSuggestions;
	private syncSuggestions() {
		if (!this.media) return;
		if (!this.settings.mediaEnabled && this.suggestions) {
			this.removeChild(this.suggestions);
			this.suggestions = undefined;
		} else if (this.settings.mediaEnabled && !this.suggestions) {
			this.suggestions = this.addChild(new MediaSuggestions(this.app, this.manifest));
			this.suggestions.registerEditorSuggest(new MediaTitleSuggest(this.app, this));
		}
	}

	settings!: LexDaysSettings;
	index!: TaskIndex;
	actions!: Actions;
	stickers!: Stickers;
	media!: MediaLibrary;
	readonly focus = new FocusTimer((record, completedMinutes) => {
		if (completedMinutes) new Notice(t('专注完成：{title}（{n} 分钟）', { title: record.title, n: completedMinutes }));
		return this.actions.recordFocus(record);
	}, () => { new Notice(t('不足 1 分钟，未记入日程')); });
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
		// 读设置期间布局可能已恢复。手动重新启用插件时，进入 onload 前布局就已就绪。
		const startingUp = !this.app.workspace.layoutReady;
		await this.loadSettings();
		this.applyLanguage();
		// 首个恢复的视图可能先于布局就绪请求索引。在第一次扫描之前接上变化监听。
		this.index = new TaskIndex(this.app, () => this.settings, () => this.watchVault(), () => this.notesReadOnly);
		this.projects = new Projects(this.app, () => this.settings);
		this.actions = new Actions(this.app, this.index, () => this.settings, this.projects, chooseScheduleScope);
		this.stickers = new Stickers(this.app, this.index, this.actions.writer, () => this.persistSettings(), this.manifest?.dir);
		this.media = new MediaLibrary(this.app, this);
		configureExportAssets(this.app);
		this.exporter = new ExportService(this.app, () => this.settings.weekStart);
		this.tour = new TourRunner(createTourHost(this));
		this.registerEvent(this.index.on('updated', () => { this.stickers.refresh(); this.refresh(); this.schedulePush(); }));

		this.registerView(TODAY_VIEW, (leaf) => new TodayView(leaf, this));
		this.registerView(PLANNER_VIEW, (leaf) => new PlannerView(leaf, this));
		this.registerHoverLinkSource(PLANNER_VIEW, { display: 'LexDays', defaultMod: false });
		this.settingsTab = new LexDaysSettingTab(this.app, this);
		this.addSettingTab(this.settingsTab);

		this.registerEvent(this.app.workspace.on('window-open', (win) => {
			applyAppearance(win.doc, this.settings, this.showLunar());
			void this.stickers?.font.load(win.doc);
		}));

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
		this.addLocalizedCommand('打开贴纸', { id: 'open-stickers', callback: () => void this.openPlanner(undefined, { mode: 'stickers', todo: false }) });
		this.addLocalizedCommand('打开书影音', { id: 'open-media', checkCallback: (checking) => {
			if (!this.settings.mediaEnabled) return false;
			if (!checking) void this.openPlanner(undefined, { mode: 'media', todo: false });
			return true;
		} });
		this.addLocalizedCommand('采集书影音', { id: 'add-media', checkCallback: (checking) => {
			if (!this.settings.mediaEnabled) return false;
			if (!checking) new MediaCaptureModal(this.app, this).open();
			return true;
		} });
		this.syncSuggestions();
		this.addLocalizedCommand('打开项目', { id: 'open-projects', callback: () => void this.openProject(null) });
		if (TRAVEL_AVAILABLE) this.addLocalizedCommand('打开旅行', { id: 'open-travel', checkCallback: (checking) => {
			if (!this.settings.travelEnabled) return false;
			if (!checking) void this.openPlanner(undefined, { mode: 'travel', todo: false, trip: null });
			return true;
		} });
		this.addLocalizedCommand('新建项目', { id: 'new-project', callback: async () => {
			new NewProjectModal(this).open();
		} });
		this.addLocalizedCommand('查看项目', { id: 'show-project', callback: async () => {
			new ProjectSwitchModal(this).open();
		} });
		this.addLocalizedCommand('新手引导', { id: 'start-tour', callback: () => void this.startTour() });
		this.addLocalizedCommand('记一条快速笔记', { id: 'quick-note', callback: async () => {
			new QuickNoteModal(this.app, this).open();
		} });
		this.addLocalizedCommand('导出手账…', { id: 'export-planner', callback: () => this.openExport() });
		this.addLocalizedCommand('随便翻一天', { id: 'random-past-day', callback: () => void this.randomPastDay() });
		// 手机上点待办行首那块空白也算点复选框（复审：复选框只有 13–16px，可点区不能再撑到盖住下一条）
		if (Platform.isMobile) this.registerDomEvent(activeDocument, 'click', checkboxZoneClick);
		if (Platform.isMobile) this.registerDomEvent(activeDocument, 'click', blockCheckboxZone, { capture: true });
		// 手机上原地出现的输入框：出现、键盘升起后滚到看得见的地方（第七轮，所有入口共用）
		if (Platform.isMobile) {
			this.registerDomEvent(activeDocument, 'focusin', revealFocused);
			// Obsidian 手机版（Capacitor）键盘升起后发 keyboardDidShow
			this.registerDomEvent(window, 'keyboardDidShow' as keyof WindowEventMap, revealActive);
			// 回车存完一条、下一个框往下挪了：再滚一次；手指推页面、滚轮：取消还没执行的补量（第八轮）
			this.registerDomEvent(activeDocument, 'keydown', revealAfterEnter);
			this.registerDomEvent(activeDocument, 'touchmove', stopReveal, { capture: true, passive: true });
			this.registerDomEvent(activeDocument, 'wheel', stopReveal, { capture: true, passive: true });
		}

		this.app.workspace.onLayoutReady(async () => {
			if (this.unloaded) return;
			// 恢复的视图可能见过尚未补全的元数据，项目名录按需更新。
			this.projects.invalidate();
			// 在建索引前打开，避免稍后打断用户；恢复过的手账保留原有焦点和视图。
			if (startingUp && this.settings.openOnStartup && this.app.workspace.getLeavesOfType(PLANNER_VIEW).length === 0) {
				void this.openPlanner().catch((error: unknown) => console.error('LexDays: failed to open planner on startup', error));
			}
			await this.index.refreshStorageSettings();
			// 过了零点，「今天」换一天
			this.registerInterval(window.setInterval(() => {
				if (this.applyLanguage(false)) this.refresh();
				// 核心日记没有公开的配置变更事件；轻量比对配置，变化才重建，不重复读正文。
				void this.index.refreshStorageSettings();
				const d = todayYmd();
				if (d !== this.day) { this.day = d; this.refresh(); }
			}, 5_000));
			// 外部日历：每分钟看一眼是否到了同步间隔；没开就直接跳过，不建同步器、不联网
			const tickCalDav = () => { if (!this.notesReadOnly && this.settings.caldav.enabled) void this.caldav.tick(); };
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
				if (this.notesReadOnly || !this.index.ready) return null;
				const { once, series } = this.index.pushSource(range);
				return lexDaysEvents(once, series, this.app.vault.getName());
			},
			store: localStateStore(this.app),
			// 卸载后才回来的同步结果不再刷新视图
			onChange: () => { if (!this.unloaded) this.refresh(); },
		});
	}

	/** 设置页「连接并获取日历列表」：用这个账号填的服务器、用户名和这次输入的密码找日历 */
	discoverCalendars(account: CalDavAccount, password: string): Promise<CalendarDiscovery> {
		return this.caldavClient.discoverCalendars(account, password);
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
		indexTimers().clearTimeout(this.settingsRetry);
		this.settingsSequence++;
		this.index?.dispose();
		this.focus.discard();
		this.unloaded = true;
		closeActiveStickerPopover();
		this.stickers?.dispose();
		if (TRAVEL_AVAILABLE) clearTrips(this);
		if (this.pushTimer) window.clearTimeout(this.pushTimer);
		closeSlotPicker();
		this.tour?.destroy();
		this.tour = null;
		for (const doc of this.docs()) clearAppearance(doc);
		hideToast();
		activeDocument.querySelectorAll('.lp-tabs.is-float').forEach((el) => el.remove());
	}

	/** 库和元数据缓存的变化 → 索引、项目名录、视图。第一次扫描前接一次。 */
	private watchVault(): void {
		const cache = this.app.metadataCache;
		this.registerEvent(cache.on('changed', (file, data, meta) => {
			const echo = this.index.isEcho(file, data, meta);
			// changed 的正文可能立即解除上级目录的移动限制。
			const affectsLayout = this.projects.affectsFolderLayout(file.path);
			void this.index.onChanged(file, data, meta);
			// 作品笔记改了才重扫作品列表；日记里的提及跟着索引版本走，不在这里作废
			const media = this.settings.mediaEnabled && this.media.concerns(file);
			if (media) this.media.invalidate();
			// 项目主页标签或属性改了：刷新项目索引和视图
			if (affectsLayout || this.projects.isProjectFile(file) || this.projects.byPath(file.path)) {
				this.projects.invalidate();
				if (!echo && !this.index.deferRefresh()) this.refresh();
			} else if (this.isSideFile(file.path) || media || (travelEnabled(this.settings) && inTravelFolder(this, file.path))) {
				if (!echo && !this.index.deferRefresh()) this.refresh();
			}
		}));
		// 启动后第一次全部解析完：项目名录只认元数据，再作废一次兜底；之后每次编辑都会触发 resolved，不再处理。
		const first = cache.on('resolved', () => { cache.offref(first); this.stickers.refresh(); this.projects.invalidate(); if (this.settings.mediaEnabled) this.media.invalidate(); this.refresh(); });
		this.registerEvent(first);
		this.registerEvent(this.app.vault.on('modify', f => { if (imagePath(f.path)) this.stickers.refresh(); }));
		this.registerEvent(this.app.vault.on('delete', (f) => {
			this.index.onDeleted(f.path, f instanceof TFile ? f : undefined);
			if (imagePath(f.path)) this.stickers.refresh();
			if (this.settings.mediaEnabled && this.media.touches(f.path)) this.media.invalidate();
			if (travelEnabled(this.settings)) forgetTrip(this, f.path);
			const quiet = this.disabledFolder(f.path) && !this.projects.affectsFolderLayout(f.path) && !this.projects.byPath(f.path);
			this.projects.invalidate();
			if (!quiet && !this.index.deferRefresh()) this.refresh();
		}));
		this.registerEvent(this.app.vault.on('rename', (f, old) => {
			this.projects.invalidate();
			if (f instanceof TFile) void this.index.onRenamed(f, old, this.disabledFolder(f.path)).catch(error => console.error('LexDays: rename', error));
			else if (f instanceof TFolder) clearVacantHomes(this.app, f);
			if (imagePath(old) || imagePath(f.path)) this.stickers.refresh();
			if (this.settings.mediaEnabled && (this.media.touches(old) || this.media.touches(f.path))) this.media.invalidate();
			if (travelEnabled(this.settings)) {
				forgetTrip(this, old);
				if (inTravelFolder(this, old) || inTravelFolder(this, f.path)) this.refresh();
			}
		}));
		this.registerEvent(this.app.vault.on('create', (f) => {
			if (!(f instanceof TFile)) return;
			if (this.projects.affectsFolderLayout(f.path)) this.projects.invalidate();
			if (!this.disabledFolder(f.path) || this.index.requiresRead(f)) {
				void this.index.onCreated(f).catch(error => console.error('LexDays: create', error));
			}
			if (imagePath(f.path)) this.stickers.refresh();
		}));
	}

	private disabledFolder(path: string): boolean {
		return ((!travelEnabled(this.settings) && isTravelPath(this, path)) ||
			(!this.settings.mediaEnabled && this.media.touches(path))) && !this.isSideFile(path);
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

	/** 重画视图。书影音的作品列表不在这里作废（见 watchVault），日记提及按索引版本自己判断要不要重算 */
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

	private settingsSequence = 0;
	private settingsRetry?: number;
	private retryDelay = 5000;
	private recovery?: SettingsRead;
	private trusted = false;
	private loading?: Promise<void>;
	get notesReadOnly(): boolean {
		return !this.trusted && !!this.recovery && (!!this.recovery.whole || !!Object.keys(this.recovery.locations ?? {}).length);
	}
	get settingsProtected(): boolean { return !!this.recovery && (!this.recovery.backup || !!this.recovery.whole); }
	get settingsProblem(): string {
		if (!this.recovery) return '';
		if (!this.recovery.backup) return t('设置备份失败，原文件未改动。请重新读取。');
		if (this.recovery.whole && !this.trusted) return t('无法读取设置，暂时只能查看笔记。原文件已备份。');
		if (this.notesReadOnly) return t('无法确认笔记的保存位置，暂时只能查看。请检查设置。');
		if (this.trusted) return t('无法读取新设置，仍在使用上次的设置。');
		return t('部分设置无法读取，已用默认值替代。原文件已备份。');
	}

	private async persistSettings(edited?: string): Promise<void> {
		const state = this.recovery;
		if (!state) return this.saveData(this.settings);
		if (this.settingsProtected || !await state.unchanged?.() || state !== this.recovery) {
			throw new Error(t('请重新读取设置'));
		}
		// 改外观不能顺便确认一个猜出的目录。尚未由用户修正的位置按原值保留。
		const pending = this.trusted ? {} : { ...state.locations };
		if (edited) delete pending[edited];
		const sequence = ++this.settingsSequence;
		await this.saveData({ ...this.settings, ...pending });
		if (sequence !== this.settingsSequence) return;
		if (Object.keys(pending).length) { await this.loadSettings(); return; }
		indexTimers().clearTimeout(this.settingsRetry);
		this.recovery = undefined;
		this.trusted = true;
		this.settingsTab?.update();
	}

	async loadSettings(reset = false): Promise<void> {
		const load = this.loading = this.readLatest(++this.settingsSequence, reset);
		await load;
		if (this.loading !== load) await this.loading;
	}

	private async readLatest(sequence: number, reset: boolean): Promise<void> {
		indexTimers().clearTimeout(this.settingsRetry);
		const read = await readSettings(this.app, this.manifest?.dir, () => this.loadData(), !this.settings);
		if (sequence !== this.settingsSequence || this.unloaded) return;
		const previous = this.recovery;
		if (reset && previous && read.damaged && read.backup && (!previous.backup || previous.backup === read.backup) && await read.unchanged?.()) {
			if (sequence !== this.settingsSequence) return;
			const defaults = initialSettings(obsidianLanguage(getLanguage, () => moment.locale()), !!coreDailyNoteSettings(this.app));
			defaults.overdueSince = defaults.linkOverdueSince = todayYmd();
			try { await this.saveData(defaults); }
			catch {
				if (sequence === this.settingsSequence) new Notice(t('设置未能保存，请重试'));
				return;
			}
			if (sequence !== this.settingsSequence) return;
			this.settings = defaults;
			this.recovery = undefined;
			this.trusted = true;
			return;
		}
		if (sequence !== this.settingsSequence) return;
		const { raw, damaged } = read;
		this.recovery = damaged ? read : undefined;
		if (damaged) {
			if (!read.repeated && (!previous || previous.backup !== read.backup)) new Notice(this.settingsProblem, 12000);
			this.settingsRetry = indexTimers().setTimeout(() => {
				if (sequence === this.settingsSequence && !this.unloaded) void this.onExternalSettingsChange();
			}, this.retryDelay);
			this.retryDelay = Math.min(60000, this.retryDelay * 2);
			// 冷启动用的临时默认值不是可信配置。只恢复了一部分时也先换回读到的实际目录。
			if (this.trusted || (previous && previous.whole === read.whole
				&& JSON.stringify(previous.raw) === JSON.stringify(raw))) return;
		} else {
			this.retryDelay = 5000;
			this.trusted = true;
		}
		const previousLinkSince = this.settings?.linkOverdueSince;
		const firstInstall = !damaged && (!raw || Object.keys(raw).length === 0);
		this.firstInstall = firstInstall;
		const lang = obsidianLanguage(getLanguage, () => moment.locale());
		const saved = !firstInstall && raw ? (migrateSettings(raw, lang) as Partial<LexDaysSettings>) : null;
		this.settings = { ...(firstInstall ? initialSettings(lang, !!coreDailyNoteSettings(this.app)) : DEFAULT_SETTINGS), ...saved };
		this.settings.blocks = Object.assign({}, DEFAULT_SETTINGS.blocks, saved?.blocks ?? {});
		this.settings.categories = cleanCategories(this.settings.categories);
		let changed = firstInstall || (!!raw && raw.version !== SETTINGS_VERSION);
		if (saved && !saved.dailyMode && !read.whole) {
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
		// data.json 随库同步。本机也记下已见过的最早日期，防止退出期间被旧设置覆盖。
		const key = 'lexdays:linkOverdueSince';
		const local = calendarDate(this.app.loadLocalStorage?.(key));
		const dates = [previousLinkSince, local, calendarDate(this.settings.linkOverdueSince)].filter(Boolean).sort();
		const linkSince = firstInstall ? this.settings.overdueSince : dates[0] ?? todayYmd();
		if (this.settings.linkOverdueSince !== linkSince) {
			this.settings.linkOverdueSince = linkSince;
			changed = true;
		}
		if (local !== linkSince) this.app.saveLocalStorage?.(key, linkSince);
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
				if (this.unloaded || this.recovery) return;
				if (this.settings.weeklyFolder !== originalFolder || this.settings.weeklyFormat !== originalFormat) return;
				const w = weeklyNoteDefaults(this.app);
				if (w) { this.settings.weeklyFolder = w.folder; this.settings.weeklyFormat = w.format; await this.saveSettings(); }
			});
		}
		// A release may read settings from a newer build in the same vault. Never
		// persist an automatic downgrade or race that build's external-change handler.
		const newerSettings = typeof raw?.version === 'number' && raw.version > SETTINGS_VERSION;
		if (changed && !newerSettings && !damaged && !previous) await this.persistSettings();
	}

	private refreshInboxDefaults(): void {
		const s = this.settings;
		if (!s.inboxExcludeCustomized) s.inboxExclude = defaultInboxExclude(s.habitFolder, dailyNoteSettings(this.app, s).template, s);
	}

	async saveSettings({ refresh = true, edited }: { refresh?: boolean; edited?: string } = {}): Promise<void> {
		this.refreshInboxDefaults();
		this.settings.categories = cleanCategories(this.settings.categories);
		this.settings.colorPalette = cleanColorPalette(this.settings.colorPalette);
		this.settings.scheduleStyle = cleanScheduleStyle(this.settings.scheduleStyle);
		this.settings.mediaShelfStyle = cleanMediaShelfStyle(this.settings.mediaShelfStyle);
		this.settings.todoSplit = cleanTodoSplit(this.settings.todoSplit);
		this.settings.projectWidgets = cleanProjectWidgets(this.settings.projectWidgets);
		this.settings.caldav = cleanCalDav(this.settings.caldav);
		this.settings.stickers = cleanStickers(this.settings.stickers);
		await this.persistSettings(edited);
		if (refresh) await this.refreshSettings();
	}

	/** 账号和凭据一起保存时，先结束写入事务，再单独刷新。 */
	async refreshSettings(): Promise<void> {
		this.applyLanguage();
		this.syncSuggestions();
		this.media?.invalidate();
		if (TRAVEL_AVAILABLE && !this.settings.travelEnabled) clearTrips(this);
		await this.index?.refreshStorageSettings();
		this.stickers?.refresh();
		this.refresh();
	}

	/** 别的设备同步过来的设置（Obsidian 1.5.7+） */
	async onExternalSettingsChange(): Promise<void> {
		await this.recoverSettings(false);
	}

	async recoverSettings(reset: boolean): Promise<void> {
		const before = this.settings;
		const problem = this.settingsProblem;
		await this.loadSettings(reset);
		if (this.unloaded) return;
		if (problem !== this.settingsProblem) this.settingsTab?.update();
		if (before !== this.settings) await this.refreshSettings();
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

	/** target：要在哪个手账标签里打开（不给就用第一个） */
	async openPlanner(date?: string, show: PlannerShowOptions = {}, target?: WorkspaceLeaf): Promise<void> {
		const { workspace } = this.app;
		const state = { ...(date ? { date } : {}), ...show };
		let leaf = target ?? workspace.getLeavesOfType(PLANNER_VIEW)[0];
		if (!leaf) {
			leaf = workspace.getLeaf('tab');
			await leaf.setViewState({ type: PLANNER_VIEW, active: true, state });
		} else if (Object.keys(state).length) {
			await leaf.setViewState({ type: PLANNER_VIEW, active: true, state });
		}
		if (this.unloaded) return;
		await workspace.revealLeaf(leaf);
	}

	/**
	 * 随便翻一天（#135）：从今天以前写过东西的日记里抽一天。手账正开着周、月视图就在原视图跳过去，
	 * 其它情况到五年视图把那天标出来。没有可抽的只提示，不新建日记。
	 */
	async randomPastDay(current?: string | null): Promise<void> {
		const today = todayYmd();
		// 开了几个手账标签时，以当前这个为准
		const active = this.app.workspace.getActiveViewOfType(PlannerView);
		const leaf = this.app.workspace.getLeavesOfType(PLANNER_VIEW)[0];
		const planner = active ?? (leaf?.view instanceof PlannerView ? leaf.view : null);
		const picked = pickRandomPastDay(this.index.dayFacts(), today, current ?? planner?.pickedDay ?? null);
		if (!picked) { new Notice(t('还没有过去写过的日记')); return; }
		const mode = planner?.mode === 'week' || planner?.mode === 'month' ? planner.mode : 'five';
		const date = mode === 'five' ? fiveAnchorFor(picked, today) : picked;
		await this.openPlanner(date, { mode, todo: false, pick: picked }, planner?.leaf);
		new Notice(t('翻到了 {date}', { date: longDate(picked) }));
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
		openExportModal(this, context);
	}

	closeSettings(): void {
		(this.app as unknown as { setting?: { close: () => void } }).setting?.close();
	}
}
