// 设置页：声明式设置（Obsidian 1.13+，getSettingDefinitions）。五个页签按用户心里的问题排：
// 常规（手账怎么开）→ 外观（像不像纸本）→ 连接（接进哪些日历和工具）→ 项目 → 存储（笔记存哪、叫什么）。
// 每个页签的清单在各自的模块里，这里只管页签切换和读写值。
import { type App, PluginSettingTab, type SettingDefinitionItem, TFolder } from 'obsidian';
import { stickerScale } from '../domain/stickers';
import { t } from '../i18n';
import type LexDaysPlugin from '../main';
import { aboutGroup, basicItems, modulesGroup, sidebarGroup, tourGroup, viewsGroup } from './general';
import { fontsGroup, layoutGroup, paperGroup } from './look';
import { cleanupStickerSettings, stickersGroup } from './stickers';
import { closeSlotPicker, colorsGroup } from './colors';
import { projectsGroups, storageGroups } from './groups';
import { cleanProjectWidgets, type BlockKey, type ProjectWidgetKey } from './defaults';
import { cleanCategories } from '../domain/category';
import { cleanSharedFolder, sharedHabitFolder } from './sharedFolders';
import { skillPage } from './skillPage';
import { mediaClipperItem } from './mediaClipper';
import type { ConnectHost, ConnectState } from './caldavPage';
import { connectGroups } from './connect';
import { fullCalendarPage, type FullCalendarState } from './fullCalendarPage';
import { FullCalendarImporter } from '../data/importers/fullCalendar';

export { DEFAULT_SETTINGS, SCRIPT_FONTS, type BlockKey, type LexDaysSettings, type ScriptFont } from './defaults';

/** 页签；'planner' 是 1.3 之前「通用」页签的旧名，照旧能打开「常规」 */
export type SettingsTab = 'general' | 'look' | 'connect' | 'projects' | 'storage' | 'planner';
type TabId = Exclude<SettingsTab, 'planner'>;
const TABS: [TabId, string][] = [['general', '常规'], ['look', '外观'], ['connect', '连接'], ['projects', '项目'], ['storage', '存储']];

export class LexDaysSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: LexDaysPlugin) {
		super(app, plugin);
		this.icon = 'book-open';
	}

	private tab: TabId = 'general';
	private folderInput: Element | null = null;
	private readonly updatePreview = () => { this.folderInput = null; this.update(); };
	/** 连接页签子页面跨重画保留的状态（只在内存里，含正在输入的密码和链接） */
	private connectState: ConnectState = {};
	private fullCalendarState: FullCalendarState = {};

	selectTab(tab: SettingsTab): void {
		closeSlotPicker();
		cleanupStickerSettings();
		if (this.tab === 'connect' && tab !== 'connect') {
			this.connectState.accountForm?.clear();
			delete this.connectState.accountForm;
			delete this.connectState.refreshSyncStatus;
		}
		this.tab = tab === 'planner' ? 'general' : tab;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		cleanupStickerSettings();
		const recovery: SettingDefinitionItem[] = this.plugin.settingsProblem ? [{
			name: this.plugin.settingsProblem, searchable: false,
			render: (setting) => {
				setting.settingEl.addClass('lp-settings-recovery');
				for (const reset of [false, true]) {
					if (reset && !this.plugin.settingsProtected && !this.plugin.notesReadOnly) continue;
					setting.addButton(b => b.setButtonText(reset ? t('恢复默认设置') : t('重新读取')).onClick(async () => {
						await this.plugin.recoverSettings(reset);
						this.update();
					}));
				}
			},
		}] : [];
		if (this.plugin.settingsProtected) return recovery;
		const s = () => this.plugin.settings;
		const on = (tab: TabId, item: SettingDefinitionItem): SettingDefinitionItem => ({ ...item, visible: this.visibleOn(tab, item) });
		const io = { app: this.app, get: (k: string) => this.getControlValue(k), set: (k: string, v: unknown) => this.setControlValue(k, v) };
		const fullCalendar = fullCalendarPage(this.fullCalendarHost());
		return [
			...recovery,
			{
				name: 'LexDays',
				searchable: false,
				render: (setting) => {
					setting.settingEl.empty();
					setting.settingEl.addClass('lp-settings-title');
					setting.settingEl.createDiv({ text: 'LexDays' });
				},
			},
			{
				name: '',
				searchable: false,
				render: (setting) => {
					setting.settingEl.empty();
					setting.settingEl.addClass('lp-settings-tabs');
					setting.settingEl.setAttr('role', 'tablist');
					for (const [id, label] of TABS) {
						const b = setting.settingEl.createEl('button', { text: t(label), cls: this.tab === id ? 'is-active' : '' });
						b.setAttr('role', 'tab');
						b.setAttr('aria-selected', String(this.tab === id));
						b.addEventListener('click', () => { this.selectTab(id); this.update(); });
					}
				},
			},
			on('general', { type: 'group', items: basicItems() }),
			on('general', viewsGroup()),
			on('general', modulesGroup()),
			on('general', sidebarGroup()),
			on('general', tourGroup(this.plugin)),
			on('general', aboutGroup()),
			on('look', layoutGroup()),
			on('look', paperGroup(s)),
			on('look', fontsGroup(s, io)),
			on('look', colorsGroup(this.plugin, io)),
			on('look', stickersGroup(this.plugin)),
			...connectGroups(this.connectHost(), [skillPage(), fullCalendar, mediaClipperItem(this.plugin)]).map((item) => on('connect', item)),
			...projectsGroups().map((item) => on('projects', item)),
			...storageGroups(this.app, s).map((item) => on('storage', item)),
		];
	}

	/** 只在这个页签显示；分组自己也有显示条件时两者都要满足 */
	private visibleOn(tab: TabId, item: SettingDefinitionItem): () => boolean {
		const own = (item as { visible?: boolean | (() => boolean) }).visible;
		return () => this.tab === tab && (typeof own === 'function' ? own() : own !== false);
	}

	hide(): void {
		closeSlotPicker();
		cleanupStickerSettings();
		const previous = this.connectState;
		previous.accountForm?.clear();
		this.connectState = {};
		// 旧宿主只转发同步结束通知。重开设置后取最新的状态行，不复用账号和密码草稿。
		previous.refreshSyncStatus = () => this.connectState.refreshSyncStatus?.();
		this.fullCalendarState = {};
	}

	/**
	 * 回到上一层设置页（删掉或添加完账号、订阅以后），绝不停在已经没了的子页面上：
	 * 先用设置窗口自己的返回；没有这个接口就点当前子页标题栏的返回按钮；都不行就重画设置列表。
	 */
	private back(): void {
		const setting = (this.app as unknown as { setting?: { closePage?: () => void } }).setting;
		if (typeof setting?.closePage === 'function') {
			try {
				setting.closePage();
				return;
			} catch { /* 原生返回不可用时，仍可用标题栏的返回按钮。 */ }
		}
		const doc = this.containerEl?.ownerDocument;
		const buttons = doc ? Array.from(doc.querySelectorAll<HTMLElement>('.mod-settings .setting-page-back-button')) : [];
		const button = buttons[buttons.length - 1];
		if (button) {
			button.click();
			return;
		}
		this.update();
	}

	private connectHost(): ConnectHost {
		const p = this.plugin;
		return {
			settings: () => p.settings.caldav,
			save: (options) => p.saveSettings(options),
			refreshSettings: () => p.refreshSettings(),
			update: () => this.update(),
			back: () => this.back(),
			getPassword: (account) => p.credentials.accountPassword(account),
			setPassword: (account, pw) => p.credentials.setAccountPassword(account, pw),
			forgetPassword: (account) => p.credentials.deleteAccount(account),
			discover: (account, pw) => p.discoverCalendars(account, pw),
			removeAccount: (id) => p.removeCalendarAccount(id),
			testSubscription: (url) => p.testCalendarSubscription(url),
			addSubscription: (input) => p.addCalendarSubscription(input),
			hasSubscriptionUrl: (id) => !!p.credentials.subscriptionUrl(id),
			setSubscriptionUrl: (id, url) => p.credentials.setSubscriptionUrl(id, url),
			removeSubscription: (id) => p.removeCalendarSubscription(id),
			syncNow: () => p.caldav.syncNow(),
			lastSync: () => p.caldavLastSync(),
			sourceStatus: (id) => p.caldavSourceStatus(id),
			syncing: () => p.settings.caldav.enabled && p.caldav.syncing,
			state: this.connectState,
		};
	}

	private fullCalendarHost() {
		const p = this.plugin;
		const importer = () => new FullCalendarImporter(p.app, p.index, p.actions.writer);
		return {
			folder: () => p.settings.fullCalendarFolder,
			scan: (folder: string) => importer().scan(folder),
			importPlan: (plan: Parameters<FullCalendarImporter['import']>[0]) => importer().import(plan),
			update: () => this.update(),
			state: this.fullCalendarState,
		};
	}

	/** 几个特别的键：blocks.*（侧栏显示的块）、showLunar（没设时按语言默认）、weekStart（下拉存字符串） */
	getControlValue(key: string): unknown {
		const s = this.plugin.settings;
		if (key.startsWith('blocks.')) return s.blocks[key.slice(7) as BlockKey];
		if (key.startsWith('projectWidgets.')) return s.projectWidgets[key.slice(15) as ProjectWidgetKey];
		if (key === 'stickers.diaryMode') return s.stickers.diaryMode;
		if (key === 'stickers.defaultSize') return s.stickers.defaultSize;
		if (key === 'stickers.defaultEdgeStyle') return s.stickers.defaultEdgeStyle;
		if (key === 'showLunar') return this.plugin.showLunar();
		if (key === 'weekStart') return String(s.weekStart);
		if (key === 'skipHeadings' || key === 'inboxExclude') return s[key].join('\n');
		return (s as unknown as Record<string, unknown>)[key];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const s = this.plugin.settings;
		const active = this.containerEl?.ownerDocument.activeElement;
		const input = active?.tagName === 'INPUT' && this.containerEl.contains(active) ? active : null;
		const continuedTyping = key === 'sharedFolder' && input !== null && input === this.folderInput;
		if (key === 'sharedFolder') {
			value = cleanSharedFolder(value);
			if (!value) return;
			this.folderInput = input;
		}
		const sharedChange = key === 'sharedFolder' || key === 'folderLayout' || key === 'habitsInSharedFolder';
		if (sharedChange && s.folderLayout === 'shared' && this.getControlValue(key) !== value) {
			// A committed location can receive files from sync later. Skip unused intermediate names while typing.
			if (!continuedTyping || this.app.vault.getAbstractFileByPath(s.sharedFolder) instanceof TFolder) {
				s.previousSharedFolders = [...new Set([s.sharedFolder, ...s.previousSharedFolders])];
			}
			const habits = sharedHabitFolder(s);
			if (s.habitsInSharedFolder && (!continuedTyping || this.app.vault.getAbstractFileByPath(habits) instanceof TFolder)) {
				s.previousHabitFolders = [...new Set([habits, ...s.previousHabitFolders])];
			}
		}
		if (key.startsWith('blocks.')) {
			s.blocks[key.slice(7) as BlockKey] = value === true;
		} else if (key === 'stickers.diaryMode') {
			s.stickers = { ...s.stickers, diaryMode: value === 'auto' ? 'auto' : 'manual' };
		} else if (key === 'stickers.defaultSize') {
			const next = stickerScale(value) ?? 'md';
			const plugin = this.plugin;
			await plugin.actions.writer.run(t('已更改贴纸大小'), async (tx) => {
				const previous = plugin.settings.stickers.defaultSize;
				if (previous === next) return;
				await tx.effect({
					apply: async () => {
						plugin.settings.stickers.defaultSize = next;
						await plugin.saveSettings();
					},
					unchanged: () => plugin.settings.stickers.defaultSize === next,
					revert: async () => {
						// Re-read the live settings. Sync or another edit may have replaced the records.
						plugin.settings.stickers.defaultSize = previous;
						await plugin.saveSettings();
						this.update();
					},
				});
			});
			return;
		} else if (key === 'stickers.defaultEdgeStyle') {
			s.stickers = { ...s.stickers, defaultEdgeStyle: value === 'pencil' || value === 'original' ? value : 'diecut' };
		} else if (key.startsWith('projectWidgets.')) {
			const widget = key.slice(15);
			if (Object.prototype.hasOwnProperty.call(s.projectWidgets, widget)) s.projectWidgets = cleanProjectWidgets({ ...s.projectWidgets, [widget]: value === true });
		} else if (key === 'categories') {
			s.categories = cleanCategories(value);
		} else if (key === 'weekStart') {
			s.weekStart = value === '0' ? 0 : 1;
		} else if (key === 'skipHeadings' || key === 'inboxExclude') {
			s[key] = typeof value === 'string' ? value.split(/\r?\n/).map((h) => h.trim()).filter(Boolean) : [];
			if (key === 'inboxExclude') s.inboxExcludeCustomized = true;
		} else {
			const required = key.endsWith('Heading') || key.endsWith('Format') || key === 'spanPrefix';
			if (required && (typeof value !== 'string' || !value.trim())) return;
			(s as unknown as Record<string, unknown>)[key] = value;
		}
		await this.plugin.saveSettings({ edited: key });
		// 分类在提交输入后重画；显示名变化不会改动笔记里的 id。
		if (key === 'sharedFolder' || (key === 'dailyFormat' && s.folderLayout === 'shared')) {
			// Rebuilding a focused native text field would interrupt typing its next character.
			if (input && input === this.containerEl?.ownerDocument.activeElement) input.addEventListener('blur', this.updatePreview, { once: true });
			else this.updatePreview();
		} else if (key === 'language' || key === 'scriptFont' || key === 'dailyMode' || sharedChange || key === 'categories'
			|| key === 'travelEnabled' || key === 'mediaEnabled') {
			this.update();
		}
	}
}
