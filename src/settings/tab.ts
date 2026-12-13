// 设置页：声明式设置（Obsidian 1.13+，getSettingDefinitions）。每组的清单在 groups.ts，这里只管读写值。
import { type App, PluginSettingTab, type SettingDefinitionItem, TFolder } from 'obsidian';
import { t } from '../i18n';
import type LexDaysPlugin from '../main';
import { advancedStorageGroup, appearanceGroup, closeSlotPicker, colorsGroup, dailyGroup, fontsGroup, fullCalendarGroup, generalItems, habitsGroup, projectsGroup, sidebarGroup, spansGroup, tourItem, viewsGroup } from './groups';
import { cleanProjectWidgets, type BlockKey, type ProjectWidgetKey } from './defaults';
import { cleanCategories } from '../domain/category';
import { cleanSharedFolder, sharedHabitFolder } from './sharedFolders';

export { DEFAULT_SETTINGS, SCRIPT_FONTS, type BlockKey, type LexDaysSettings, type ScriptFont } from './defaults';

export type SettingsTab = 'planner' | 'look' | 'projects' | 'storage';
const TABS: [SettingsTab, string][] = [['planner', '通用'], ['look', '外观'], ['projects', '项目'], ['storage', '存储']];

export class LexDaysSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: LexDaysPlugin) {
		super(app, plugin);
		this.icon = 'book-open';
	}

	/** 通用、外观、项目、存储：项目文件夹与五项图表开关集中在项目页签。 */
	private tab: SettingsTab = 'planner';
	private folderInput: Element | null = null;
	private readonly updatePreview = () => { this.folderInput = null; this.update(); };

	selectTab(tab: SettingsTab): void {
		closeSlotPicker();
		this.tab = tab;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const s = () => this.plugin.settings;
		const on = (tab: SettingsTab, item: SettingDefinitionItem): SettingDefinitionItem => ({ ...item, visible: () => this.tab === tab });
		const io = { app: this.app, get: (k: string) => this.getControlValue(k), set: (k: string, v: unknown) => this.setControlValue(k, v) };
		return [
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
					for (const [id, label] of TABS) {
						const b = setting.settingEl.createEl('button', { text: t(label), cls: this.tab === id ? 'is-active' : '' });
						b.setAttr('role', 'tab');
						b.setAttr('aria-selected', String(this.tab === id));
						b.addEventListener('click', () => { closeSlotPicker(); this.tab = id; this.update(); });
					}
				},
			},
			on('planner', { type: 'group', items: generalItems() }),
			on('planner', viewsGroup()),
			on('planner', sidebarGroup()),
			on('planner', tourItem(this.plugin)),
			on('look', { ...appearanceGroup(io), heading: undefined } as SettingDefinitionItem),
			on('look', fontsGroup(s, io)),
			on('look', colorsGroup(this.plugin, io)),
			on('storage', dailyGroup(this.app, s)),
			on('storage', fullCalendarGroup(this.plugin)),
			on('storage', spansGroup()),
			...(s().folderLayout === 'shared' && s().habitsInSharedFolder ? [] : [on('storage', habitsGroup())]),
			on('projects', projectsGroup()),
			on('storage', advancedStorageGroup()),
		];
	}

	hide(): void {
		closeSlotPicker();
	}

	/** 几个特别的键：blocks.*（侧栏显示的块）、showLunar（没设时按语言默认）、weekStart（下拉存字符串） */
	getControlValue(key: string): unknown {
		const s = this.plugin.settings;
		if (key.startsWith('blocks.')) return s.blocks[key.slice(7) as BlockKey];
		if (key.startsWith('projectWidgets.')) return s.projectWidgets[key.slice(15) as ProjectWidgetKey];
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
			if (!required || typeof value !== 'string' || value.trim()) (s as unknown as Record<string, unknown>)[key] = value;
		}
		await this.plugin.saveSettings();
		// 分类在提交输入后重画；显示名变化不会改动笔记里的 id。
		if (key === 'sharedFolder' || (key === 'dailyFormat' && s.folderLayout === 'shared')) {
			// Rebuilding a focused native text field would interrupt typing its next character.
			if (input && input === this.containerEl?.ownerDocument.activeElement) input.addEventListener('blur', this.updatePreview, { once: true });
			else this.updatePreview();
		} else if (key === 'language' || key === 'scriptFont' || key === 'dailyMode' || sharedChange || key === 'categories') {
			this.update();
		}
	}
}
