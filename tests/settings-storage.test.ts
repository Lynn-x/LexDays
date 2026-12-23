import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest } from 'obsidian';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/views/TodayView', () => ({ TODAY_VIEW: 'today', TodayView: class {} }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: {} }));
vi.mock('../src/data/toast', () => ({ hideToast: vi.fn() }));

import LexDaysPlugin from '../src/main';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { LexDaysSettingTab } from '../src/settings/tab';
import { storageGroups } from '../src/settings/groups';
import { colorsGroup } from '../src/settings/colors';

/** 存储页签五组拼成一张清单（顺序照页面自上而下） */
const dailyGroup = (app: Parameters<typeof storageGroups>[0], settings: Parameters<typeof storageGroups>[1]) =>
	({ items: (storageGroups(app, settings) as unknown as { items: unknown[] }[]).flatMap((g) => g.items) }) as never;
import { DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION } from '../src/settings/defaults';
import { PLANNER_VIEW } from '../src/views/PlannerView';
import { defaultCategories } from '../src/domain/category';
import { getLang, setLang } from '../src/i18n';
import { getLanguage, Platform, Plugin, vaultHarness } from './support/obsidian';
import { applyAppearance, clearAppearance } from '../src/appearance';

beforeEach(() => { vi.clearAllMocks(); getLanguage.mockReturnValue('zh'); setLang('zh'); vi.stubGlobal('activeDocument', {}); });

function setup(raw: Record<string, unknown> | null = null) {
	const h = vaultHarness();
	const plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
	(plugin as unknown as Plugin).data = raw;
	return { ...h, plugin };
}

describe('日期链接的过期起算日', () => {
	it.each([true, false])('首次运行写一次，隔天重启不变 · 首装 %s', async (fresh) => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T12:00:00') });
		try {
			const h = setup(fresh ? null : { ...DEFAULT_SETTINGS, overdueSince: '2026-11-01' });
			const expected = { overdueSince: fresh ? '2026-12-22' : '2026-11-01', linkOverdueSince: '2026-12-22' };
			await h.plugin.loadSettings();
			expect((h.plugin as unknown as Plugin).data).toMatchObject(expected);
			expect(h.plugin.saveData).toHaveBeenCalledTimes(1);
			vi.setSystemTime(new Date('2026-12-23T12:00:00'));
			const restarted = setup((h.plugin as unknown as Plugin).data);
			await restarted.plugin.loadSettings();
			expect(restarted.plugin.settings).toMatchObject(expected);
			expect(restarted.plugin.saveData).not.toHaveBeenCalled();
		} finally { vi.useRealTimers(); }
	});
	it('两台设备先后升级，较早的日期在同步、旧设置覆盖和重启后保留', async () => {
		const saved = { ...DEFAULT_SETTINGS, overdueSince: '2026-11-01', linkOverdueSince: '2026-12-23' };
		const local = new Map<string, string>();
		const device = () => {
			const h = setup(saved);
			Object.assign(h.app, { loadLocalStorage: (key: string) => local.get(key),
				saveLocalStorage: (key: string, value: string) => local.set(key, value) });
			return h.plugin;
		};
		const plugin = device();
		await plugin.loadSettings();
		const expected = { ...saved, linkOverdueSince: '2026-12-22' };
		for (const incoming of [expected, saved, { ...saved, linkOverdueSince: undefined }]) {
			(plugin as unknown as Plugin).data = incoming;
			await plugin.onExternalSettingsChange();
			expect(plugin.settings.linkOverdueSince).toBe('2026-12-22');
			expect((plugin as unknown as Plugin).data).toMatchObject({ linkOverdueSince: '2026-12-22' });
		}
		const restarted = device();
		await restarted.loadSettings();
		expect(restarted.settings.linkOverdueSince).toBe('2026-12-22');
		expect(restarted.saveData).toHaveBeenCalledTimes(1);
		await restarted.onExternalSettingsChange();
		expect(restarted.saveData).toHaveBeenCalledTimes(1);
	});
});

describe('启动时自动打开手账', () => {
	it('首装和旧设置默认关闭，只有布尔值 true 能开启，切换后重启保留选择', async () => {
		expect(DEFAULT_SETTINGS.openOnStartup).toBe(false);
		expect(initialSettings('en', false).openOnStartup).toBe(false);
		expect(migrateSettings({ version: 6 }).openOnStartup).toBe(false);
		expect(migrateSettings({ openOnStartup: 'true' }).openOnStartup).toBe(false);
		const h = setup({ version: SETTINGS_VERSION, defaultView: 'month', overdueSince: '2026-11-28' });
		await h.plugin.loadSettings();
		const tab = new LexDaysSettingTab(h.app, h.plugin);
		expect(tab.getControlValue('openOnStartup')).toBe(false);
		for (const enabled of [true, false]) {
			await tab.setControlValue('openOnStartup', enabled);
			await h.plugin.loadSettings();
			expect(tab.getControlValue('openOnStartup')).toBe(enabled);
			expect(h.plugin.settings.defaultView).toBe('month');
		}
	});

	it.each([
		{ stage: '冷启动', enabled: false, restored: 0, opens: 0 },
		{ stage: '冷启动', enabled: true, restored: 0, opens: 1 },
		{ stage: '冷启动', enabled: true, restored: 1, opens: 0 },
		{ stage: '冷启动', enabled: true, restored: 2, opens: 0 },
		{ stage: '读设置期间恢复布局', enabled: true, restored: 0, opens: 1 },
		{ stage: '手动重新启用', enabled: true, restored: 0, opens: 0 },
		{ stage: '手动重新启用', enabled: true, restored: 1, opens: 0 },
		{ stage: '恢复布局前卸载', enabled: true, restored: 0, opens: 0 },
	])('$stage，开关 $enabled，恢复 $restored 页 → 打开 $opens 次', async ({ stage, enabled, restored, opens }) => {
		vi.stubGlobal('window', { setInterval: vi.fn(() => 1) });
		const h = setup({ version: SETTINGS_VERSION, overdueSince: '2026-11-28', openOnStartup: enabled });
		const open = vi.spyOn(h.plugin, 'openPlanner');
		vi.spyOn(h.plugin, 'openToday').mockResolvedValue();
		const leaf = { setViewState: vi.fn() };
		const getLeaf = vi.fn(() => leaf), revealLeaf = vi.fn();
		const planners = Array.from({ length: restored }, () => ({ setViewState: vi.fn() }));
		const getLeavesOfType = vi.fn((type: string) => type === PLANNER_VIEW ? planners : []);
		const ws = Object.assign(h.app.workspace, { layoutReady: stage === '手动重新启用', getLeavesOfType, getLeaf, revealLeaf });
		let immediate: Promise<void> | undefined;
		ws.onLayoutReady = (cb) => {
			if (ws.layoutReady) immediate = cb();
			else h.layoutCallbacks.push(cb);
		};
		const loading = h.plugin.onload();
		if (stage === '读设置期间恢复布局') ws.layoutReady = true;
		await loading;
		if (!ws.layoutReady) {
			expect(getLeavesOfType).not.toHaveBeenCalled();
			expect(open).not.toHaveBeenCalled();
			if (stage === '恢复布局前卸载') {
				vi.stubGlobal('activeDocument', { querySelectorAll: () => [] });
				h.plugin.onunload();
			}
			ws.layoutReady = true;
			for (const cb of h.layoutCallbacks) await cb();
		} else await immediate;
		if (!enabled) expect(getLeavesOfType).not.toHaveBeenCalled();
		expect(open).toHaveBeenCalledTimes(opens);
		expect(getLeaf).toHaveBeenCalledTimes(opens);
		expect(revealLeaf).toHaveBeenCalledTimes(opens);
		for (const planner of planners) expect(planner.setViewState).not.toHaveBeenCalled();
		if (opens) {
			expect(getLeaf).toHaveBeenCalledWith('tab');
			expect(leaf.setViewState).toHaveBeenCalledExactlyOnceWith({ type: PLANNER_VIEW, active: true, state: {} });
			expect(revealLeaf).toHaveBeenCalledWith(leaf);
		}
	});

	it('启动开页期间卸载再启用，旧实例完成开页后不再切换标签页', async () => {
		vi.stubGlobal('window', { setInterval: vi.fn(() => 1) });
		vi.stubGlobal('activeDocument', { querySelectorAll: () => [] });
		const saved = { version: SETTINGS_VERSION, overdueSince: '2026-11-28', openOnStartup: true };
		const h = setup(saved);
		const open = vi.spyOn(h.plugin, 'openPlanner');
		let finish!: () => void;
		const pending = new Promise<void>((resolve) => { finish = resolve; });
		const leaf = { setViewState: vi.fn(() => pending) };
		const getLeaf = vi.fn(() => leaf), revealLeaf = vi.fn();
		const ws = Object.assign(h.app.workspace, {
			layoutReady: false, getLeavesOfType: () => [], getLeaf, revealLeaf,
			getRightLeaf: () => ({ setViewState: vi.fn() }),
		});
		await h.plugin.onload();
		ws.layoutReady = true;
		for (const cb of h.layoutCallbacks) await cb();
		expect(leaf.setViewState).toHaveBeenCalledExactlyOnceWith({ type: PLANNER_VIEW, active: true, state: {} });
		expect(revealLeaf).not.toHaveBeenCalled();

		h.plugin.onunload();
		const replacement = new LexDaysPlugin(h.app, {} as PluginManifest);
		vi.spyOn(replacement, 'loadData').mockResolvedValue(saved);
		let ready: Promise<void> | undefined;
		ws.onLayoutReady = (cb) => { ready = cb(); };
		await replacement.onload();
		await ready;
		expect(replacement.settings.openOnStartup).toBe(true);
		await new LexDaysSettingTab(h.app, replacement).setControlValue('weekStart', '0');
		expect(revealLeaf).not.toHaveBeenCalled();

		finish();
		await open.mock.results[0]!.value;
		expect(getLeaf).toHaveBeenCalledExactlyOnceWith('tab');
		expect(revealLeaf).not.toHaveBeenCalled();
	});
});

describe('首次安装与旧配置迁移', () => {
	it('升级后周记月记模板默认留空，原生文件选择只推荐 Markdown，保存和清空后都可重载', async () => {
		const h = setup({ version: SETTINGS_VERSION, dailyMode: 'independent', dailyTemplate: 'Templates/Daily' });
		await h.plugin.loadSettings();
		const tab = new LexDaysSettingTab(h.app, h.plugin);
		const group = dailyGroup(h.app, () => h.plugin.settings) as { items: { control?: { key: string; type: string; filter?: (file: { extension: string }) => boolean } }[] };
		for (const kind of ['weekly', 'monthly'] as const) {
			const key = `${kind}Template`;
			const index = group.items.findIndex((item) => item.control?.key === key);
			expect(group.items[index - 1]?.control?.key).toBe(`${kind}Format`);
			const control = group.items[index]?.control;
			expect(control?.type).toBe('file');
			expect(control?.filter?.({ extension: 'md' })).toBe(true);
			expect(control?.filter?.({ extension: 'png' })).toBe(false);
			expect(tab.getControlValue(key)).toBe('');
			await tab.setControlValue(key, `Templates/${kind}.md`);
			await h.plugin.loadSettings();
			expect(tab.getControlValue(key)).toBe(`Templates/${kind}.md`);
			await tab.setControlValue(key, '');
			await h.plugin.loadSettings();
			expect(tab.getControlValue(key)).toBe('');
		}
		expect(h.plugin.settings.dailyTemplate).toBe('Templates/Daily');
	});
	it('空对象同样视为首装；老安装显式清空分类后重载不恢复预填', async () => {
		const h = setup({});
		await h.plugin.loadSettings();
		expect(h.plugin.settings.categories).toEqual(defaultCategories('zh'));
		h.plugin.settings.categories = [];
		await h.plugin.saveSettings();
		await h.plugin.loadSettings();
		expect(h.plugin.settings.categories).toEqual([]);
	});
	it('本机保存、外部同步与卸载均走统一外观入口；分类名不跟界面语言翻译', async () => {
		const h = setup();
		await h.plugin.loadSettings();
		h.plugin.settings.categories = [{ id: '工作', name: ' 办公 ', color: 'blue' }];
		h.plugin.settings.colorPalette = 'chinese';
		h.plugin.settings.language = 'en';
		getLanguage.mockReturnValue('en');
		await h.plugin.saveSettings();
		expect(h.plugin.settings.categories).toEqual([{ id: '工作', name: '办公', color: 'blue' }]);
		expect(applyAppearance).toHaveBeenLastCalledWith(activeDocument, expect.objectContaining({ colorPalette: 'chinese' }), false);
		const saved = (h.plugin as unknown as Plugin).data!;
		saved.colorPalette = 'mist'; saved.categories = [{ id: 'Life', name: ' Life ', color: 'green' }];
		await h.plugin.onExternalSettingsChange();
		expect(h.plugin.settings.categories).toEqual([{ id: 'Life', name: 'Life', color: 'green' }]);
		expect(applyAppearance).toHaveBeenLastCalledWith(activeDocument, expect.objectContaining({ colorPalette: 'mist' }), false);
		vi.stubGlobal('activeDocument', { querySelectorAll: () => [] });
		h.plugin.onunload();
		expect(clearAppearance).toHaveBeenCalledWith(activeDocument);
	});
	it.each([false, true])('首次安装仅桌面双开周八格与侧栏（mobile=%s）；quick-note 命令已注册', async (mobile) => {
		Platform.isMobile = mobile;
		vi.stubGlobal('window', { setInterval: vi.fn(() => 1) });
		const h = setup(); const open = vi.spyOn(h.plugin, 'openToday').mockResolvedValue();
		const planner = vi.spyOn(h.plugin, 'openPlanner').mockResolvedValue();
		await h.plugin.onload(); for (const cb of h.layoutCallbacks) await cb();
		expect(open).toHaveBeenCalledWith(!mobile);
		if (mobile) expect(planner).not.toHaveBeenCalled();
		else expect(planner).toHaveBeenCalledExactlyOnceWith(undefined, { mode: 'week', weekStyle: 'grid' });
		expect(vi.mocked(h.plugin.addCommand).mock.calls.some(([command]: [{ id: string }]) => command.id === 'quick-note')).toBe(true);
		Platform.isMobile = false;
	});
	it('已有安装日重启保持侧栏状态；核心模板父目录进入默认排除', async () => {
		vi.stubGlobal('window', { setInterval: vi.fn(() => 1) });
		const h = setup({ version: 6, overdueSince: '2026-11-28' });
		h.core.enabled = true; h.core.instance = { options: { template: 'Templates/Daily' } };
		const open = vi.spyOn(h.plugin, 'openToday').mockResolvedValue();
		const planner = vi.spyOn(h.plugin, 'openPlanner').mockResolvedValue();
		await h.plugin.onload(); for (const cb of h.layoutCallbacks) await cb();
		expect(open).toHaveBeenCalledWith(false); expect(h.plugin.settings.inboxExclude).toEqual(['习惯', 'Templates']);
		expect(planner).not.toHaveBeenCalled();
	});
	it.each(['zh', 'en'] as const)('%s 空库 loadData 为空：目录、标题、标签前缀按首次安装语言写入', async (lang) => {
		getLanguage.mockReturnValue(lang);
		const h = setup();
		await h.plugin.loadSettings();
		const s = h.plugin.settings;
		expect([s.dailyFolder, s.weeklyFolder, s.monthlyFolder, s.habitFolder]).toEqual(lang === 'zh' ? ['日记', '复盘', '复盘', '习惯'] : ['Daily', 'Reviews', 'Reviews', 'Habits']);
		expect(s.folderLayout).toBe('nested');
		expect(s.dailyMode).toBe('independent'); expect(s.dailyFormat).toBe('YYYY-MM-DD');
		expect(s.skipHeadings).toEqual([]);
		expect(s.tasksHeading).toBe(lang === 'zh' ? '## 待办' : '## Tasks');
		expect(s.spanPrefix).toBe(lang === 'zh' ? '期间/' : 'span/');
		expect(s.colorPalette).toBe('theme');
		expect(s.categories).toEqual(defaultCategories(lang));
		expect(h.plugin.saveData).toHaveBeenCalled();
		await h.plugin.loadSettings();
		expect(h.plugin.settings).toEqual(s);
	});
	it('首次安装遇到已启用核心日记时跟随原配置；关闭时不被遗留选项带回根目录', async () => {
		const h = setup();
		h.core.enabled = true; h.core.instance = { options: { folder: '原有日记' } };
		await h.plugin.loadSettings();
		expect(h.plugin.settings.dailyMode).toBe('core');
		const fresh = setup();
		fresh.core.enabled = false; fresh.core.instance = { options: { folder: '' } };
		await fresh.plugin.loadSettings();
		expect(fresh.plugin.settings.dailyMode).toBe('independent');
		expect(fresh.plugin.settings.dailyFolder).toBe('日记');
	});
	it('旧中文库在英文 Obsidian 中升级，不翻译任何已有目录/标题，保留旧 skipHeadings 默认', async () => {
		getLanguage.mockReturnValue('en');
		const raw = { version: 5, habitFolder: '', weeklyFolder: '', monthlyFolder: '每月', tasksHeading: '## 我自己的待办', spanPrefix: '业务/' };
		const h = setup(raw);
		h.core.enabled = true; h.core.instance = { options: { folder: '旧日记', format: 'YYYY_MM_DD', template: '原模板' } };
		await h.plugin.loadSettings();
		expect(h.plugin.settings).toMatchObject({ ...raw, version: SETTINGS_VERSION, folderLayout: 'flat', colorPalette: 'theme', categories: defaultCategories('en'), dailyMode: 'core', dailyFolder: '旧日记', dailyFormat: 'YYYY_MM_DD', dailyTemplate: '原模板', skipHeadings: ['## 今日会议概要'] });
		expect(raw).toEqual({ version: 5, habitFolder: '', weeklyFolder: '', monthlyFolder: '每月', tasksHeading: '## 我自己的待办', spanPrefix: '业务/' });
		expect(h.layoutCallbacks).toHaveLength(0);
	});
	it('旧版无核心插件的根目录日记不被升级改到新目录，显式 skipHeadings 空数组也保留', async () => {
		const h = setup({ version: 5, skipHeadings: [], language: 'en' });
		await h.plugin.loadSettings();
		expect(h.plugin.settings.dailyFolder).toBe('');
		expect(h.plugin.settings.skipHeadings).toEqual([]);
		expect(h.plugin.settings.monthlySummaryHeading).toBe('## Monthly review');
	});
	it('第三方周记配置只首次导入一次，重启后不再探查也不覆盖用户值', async () => {
		const h = setup();
		h.plugins.mockReturnValue({ settings: { weekly: { enabled: true, folder: '原周记', format: 'gggg-[W]ww' } } });
		await h.plugin.loadSettings();
		for (const cb of h.layoutCallbacks) await cb();
		expect(h.plugin.settings.weeklyFolder).toBe('原周记');
		h.plugins.mockClear(); h.layoutCallbacks.length = 0;
		await h.plugin.loadSettings();
		expect(h.layoutCallbacks).toHaveLength(0);
		expect(h.plugins).not.toHaveBeenCalled();
		h.plugin.settings.weeklyFolder = '我改的周记';
		await h.plugin.saveSettings();
		expect(h.plugin.settings.weeklyFolder).toBe('我改的周记');
		expect(h.plugins).not.toHaveBeenCalled();
	});
	it('首装在布局就绪前卸载，不再读取第三方周记配置或保存设置', async () => {
		vi.stubGlobal('activeDocument', { querySelectorAll: () => [] });
		const h = setup();
		h.plugins.mockReturnValue({ settings: { weekly: { enabled: true, folder: '原周记' } } });
		await h.plugin.loadSettings();
		expect(h.layoutCallbacks).toHaveLength(1);
		vi.mocked(h.plugin.saveData).mockClear();
		h.plugin.onunload();
		for (const cb of h.layoutCallbacks) await cb();
		expect(h.plugin.saveData).not.toHaveBeenCalled();
		expect(h.plugins).not.toHaveBeenCalled();
	});
	it('首次导入之前已经手填的周记位置不被覆盖', async () => {
		const h = setup();
		h.plugins.mockReturnValue({ settings: { weekly: { enabled: true, folder: '外部' } } });
		await h.plugin.loadSettings(); h.plugin.settings.weeklyFolder = '手填';
		for (const cb of h.layoutCallbacks) await cb();
		expect(h.plugin.settings.weeklyFolder).toBe('手填');
	});
	it('修改界面语言或同步外部设置不翻译/重置已有存储值，并重建索引', async () => {
		const h = setup();
		await h.plugin.loadSettings();
		h.plugin.index = new TaskIndex(h.app, () => h.plugin.settings);
		h.add('日记/2026-11-30.md', '- [ ] a'); h.add('B/2026-11-30.md', '- [ ] b');
		await h.plugin.index.build();
		h.plugin.settings.language = 'en';
		getLanguage.mockReturnValue('en');
		await h.plugin.saveSettings();
		expect(getLang()).toBe('en'); expect(h.plugin.settings.dailyFolder).toBe('日记');
		const raw = (h.plugin as unknown as Plugin).data!; raw.dailyFolder = 'B';
		await h.plugin.onExternalSettingsChange();
		expect(h.plugin.index.dailyPath('2026-11-30')).toBe('B/2026-11-30.md');
		expect(h.plugin.index.tasksOn('2026-11-30')[0]?.description).toBe('b');
	});
});

describe('设置页存储入口', () => {
	it('目录组织方式保存后实时重建索引；同步回来也生效，旧文件始终保留', async () => {
		const h = setup(); await h.plugin.loadSettings();
		const flat = h.add('日记/2026-09-07.md', '## 今日总结\n平铺总结');
		const nested = h.add('日记/2026年09月/2026-W37/2026-09-07.md', '## 今日总结\n嵌套总结');
		h.plugin.index = new TaskIndex(h.app, () => h.plugin.settings); await h.plugin.index.build();
		const tab = new LexDaysSettingTab(h.app, h.plugin);
		const update = vi.spyOn(tab, 'update');
		expect(h.plugin.index.dailyPath('2026-09-07')).toBe(nested.path);
		h.cachedRead.mockClear(); await tab.setControlValue('folderLayout', 'flat');
		expect(h.cachedRead).toHaveBeenCalledTimes(2);
		expect(tab.getControlValue('folderLayout')).toBe('flat'); expect(update).toHaveBeenCalledOnce();
		expect(h.plugin.index.dailyPath('2026-09-07')).toBe(flat.path);
		expect(h.plugin.index.dayInfo('2026-09-07')?.ownSummary).toBe('平铺总结');
		(h.plugin as unknown as Plugin).data!.folderLayout = 'nested';
		await h.plugin.onExternalSettingsChange();
		expect(h.plugin.index.dailyPath('2026-09-07')).toBe(nested.path);
		expect(h.plugin.index.dayInfo('2026-09-07')?.ownSummary).toBe('嵌套总结');
		expect(h.contents.size).toBe(2);
	});
	it.each(['zh', 'en'] as const)('%s 存储组顶部显示双语布局选项，嵌套隐藏平铺复盘目录，切换后可填写', (lang) => {
		const h = setup(); const settings = initialSettings(lang, false); setLang(lang);
		const group = dailyGroup(h.app, () => settings) as { items: { name?: string; desc?: string; visible?: () => boolean; control?: { key: string; options?: Record<string, string> } }[] };
		const layout = group.items[0]!;
		expect(layout.name).toBe(lang === 'zh' ? '目录组织方式' : 'Folder layout');
		expect(layout.control).toMatchObject({ key: 'folderLayout', options: lang === 'zh'
			? { nested: '按月→周→日嵌套（推荐）', flat: '平铺（日记、周记、月记分开放）' }
			: { nested: 'Month → week → day (recommended)', flat: 'Flat (daily, weekly, and monthly notes in separate folders)' } });
		expect(layout.desc).toContain(lang === 'zh' ? '周四所在的月份' : 'month of its Thursday');
		const folders = group.items.filter((item) => ['weeklyFolder', 'monthlyFolder'].includes(item.control?.key ?? ''));
		expect(folders.every((item) => item.visible?.() === false)).toBe(true);
		settings.folderLayout = 'flat';
		expect(folders.every((item) => item.visible?.() === true)).toBe(true);
	});
	it('分类整体清洗、删除与改名不改 id，色板与分类互不影响', async () => {
		const h = setup(); await h.plugin.loadSettings();
		const tab = new LexDaysSettingTab(h.app, h.plugin);
		await tab.setControlValue('categories', [{ id: '工作', name: ' 办公 ', color: 'purple' }]);
		expect(tab.getControlValue('categories')).toEqual([{ id: '工作', name: '办公', color: 'purple' }]);
		await tab.setControlValue('colorPalette', 'watercolor');
		expect(h.plugin.settings.categories[0]?.id).toBe('工作');
		await tab.setControlValue('categories', []);
		expect(h.plugin.settings.colorPalette).toBe('watercolor');
		expect(h.plugin.settings.categories).toEqual([]);
	});
	it('保存存储设置即刷新路径，文件夹空值不再被中文默认值吞掉', async () => {
		const h = setup(); await h.plugin.loadSettings();
		h.plugin.index = new TaskIndex(h.app, () => h.plugin.settings);
		h.add('日记/2026-11-30.md', '- [ ] a'); h.add('B/2026-11-30.md', '- [ ] b');
		await h.plugin.index.build();
		const tab = new LexDaysSettingTab(h.app, h.plugin);
		await tab.setControlValue('dailyFolder', 'B');
		expect(h.plugin.index.dailyPath('2026-11-30')).toBe('B/2026-11-30.md');
		await tab.setControlValue('habitFolder', '');
		expect(h.plugin.settings.habitFolder).toBe('');
		await tab.setControlValue('weeklyFolder', '');
		expect(h.plugin.settings.weeklyFolder).toBe('');
	});
	it('高级区域 skipHeadings 一行一个，可清空并立即重新索引', async () => {
		const h = setup(); await h.plugin.loadSettings();
		h.plugin.index = new TaskIndex(h.app, () => h.plugin.settings);
		h.add('日记/2026-11-30.md', '## 不显示\n- [ ] a'); await h.plugin.index.build();
		const tab = new LexDaysSettingTab(h.app, h.plugin);
		await tab.setControlValue('skipHeadings', '## 不显示\r\n\n## 其他');
		expect(tab.getControlValue('skipHeadings')).toBe('## 不显示\n## 其他');
		expect(h.plugin.index.tasksOn('2026-11-30')).toEqual([]);
		await tab.setControlValue('skipHeadings', '');
		expect(h.plugin.settings.skipHeadings).toEqual([]);
		expect(h.plugin.index.tasksOn('2026-11-30')).toHaveLength(1);
		const groups = storageGroups(h.app, () => h.plugin.settings) as unknown as { heading: string }[];
		expect(groups.map((g) => g.heading)).toEqual(['目录结构', '日记', '周记与月记', '习惯与日程', '书影音', '高级']);
		expect(groups[5]).toMatchObject({ items: [{ control: { key: 'skipHeadings', type: 'textarea' } }] });
	});
	it('中英设置均暴露独立日记模式、模板、月度总结标题，文案不提第三方插件', () => {
		const h = setup();
		for (const lang of ['zh', 'en'] as const) {
			setLang(lang);
			const group = dailyGroup(h.app, () => initialSettings(lang, false));
			const text = JSON.stringify(group);
			expect(text).toContain('dailyMode'); expect(text).toContain('dailyTemplate'); expect(text).toContain('monthlySummaryHeading');
			expect(text).not.toMatch(/Thino|Style Settings|Periodic Notes|Calendar/);
			const hint = lang === 'zh' ? '留空则与日记同目录' : 'Leave blank to use the daily notes folder';
			for (const key of ['weeklyFolder', 'monthlyFolder']) {
				expect(group).toMatchObject({ items: expect.arrayContaining([
					expect.objectContaining({ control: expect.objectContaining({ key, placeholder: hint }) }),
				]) });
			}
		}
	});
	it('色板与分类只有色板、分类和色点名称开关，没有按对象分别配置的四段颜色表', async () => {
		const h = setup(); await h.plugin.loadSettings();
		const group = colorsGroup(h.plugin) as { heading: string; items: { name: string }[] };
		expect(group.heading).toBe('色板与分类');
		expect(group.items.map((i) => i.name)).toEqual(['色板', '分类', '新建期间时显示分类名']);
	});
	it('颜色组 2 块交互：4 张色板卡片、分类色点 8 色浮层、改名 #id 标注、增删分类', async () => {
		const h = setup(); await h.plugin.loadSettings(); h.plugin.projects = new Projects(h.app); h.plugin.index = new TaskIndex(h.app, () => h.plugin.settings);
		h.plugin.settings.categories[0]!.name = '办公';
		const saved: [string, unknown][] = [];
		const io = { app: h.app, get: () => '', set: vi.fn(async (k: string, v: unknown) => { saved.push([k, v]); }) };
		const group = colorsGroup(h.plugin, io) as { items: { name?: string; render?: (s: unknown) => void }[] };
		type FakeEl = Record<string, unknown> & {
			tag: string; className: string; textContent: string; value: string; placeholder: string;
			attrs: Record<string, string>; children: FakeEl[]; style: Record<string, string>;
			emit: (ev: string, e?: Record<string, unknown>) => void;
		};
		const makeEl = (tag: string): FakeEl => {
			const classes = new Set<string>();
			const listeners: Record<string, ((e: Record<string, unknown>) => void)[]> = {};
			const el: FakeEl = {
				tag, type: '', className: '', textContent: '', title: '', value: '', placeholder: '',
				dataset: {}, attrs: {}, style: {}, children: [],
				ownerDocument: doc,
				classList: { toggle: (n: string, on?: boolean) => { if (on === undefined ? !classes.has(n) : on) classes.add(n); else classes.delete(n); } },
				addClass: (...ns: string[]) => { for (const n of ns) classes.add(n); },
				setAttribute: (k: string, v: string) => { el.attrs[k] = v; },
				removeAttribute: (k: string) => { delete el.attrs[k]; },
				setCssProps: (props: Record<string, string>) => { Object.assign(el.style, props); },
				appendChild: (c: FakeEl) => { el.children.push(c); return c; },
				prepend: (c: FakeEl) => { el.children.unshift(c); },
				contains: (n: unknown) => n === el || el.children.some((c) => (c.contains as (x: unknown) => boolean)(n)),
				remove: () => {
					const idx = (doc.body.children as FakeEl[]).indexOf(el);
					if (idx >= 0) (doc.body.children as FakeEl[]).splice(idx, 1);
				},
				addEventListener: (ev: string, fn: (e: Record<string, unknown>) => void) => { (listeners[ev] ??= []).push(fn); },
				emit: (ev: string, e: Record<string, unknown> = {}) => { for (const fn of listeners[ev] ?? []) fn(e); },
				blur: () => el.emit('blur'),
				focus: vi.fn(),
			};
			return withDomHelpers(el, makeEl);
		};
		const docListeners: Record<string, ((e: Record<string, unknown>) => void)[]> = {};
		const doc: Record<string, unknown> & { body: FakeEl } = {
			createElement: makeEl,
			body: null as unknown as FakeEl,
			addEventListener: (ev: string, fn: (e: Record<string, unknown>) => void) => { (docListeners[ev] ??= []).push(fn); },
			removeEventListener: (ev: string, fn: (e: Record<string, unknown>) => void) => {
				docListeners[ev] = (docListeners[ev] ?? []).filter((f) => f !== fn);
			},
		};
		doc.body = makeEl('body');

		// 第 1 块：4 张色板卡片
		const pSetting = { settingEl: makeEl('div'), nameEl: makeEl('div'), controlEl: makeEl('div') };
		group.items[0]!.render!(pSetting);
		const cards = pSetting.controlEl.children[0]!.children;
		expect(cards.map((c) => c.attrs['data-lp-palette'])).toEqual(['theme', 'watercolor', 'chinese', 'mist']);
		expect(cards.map((c) => c.children[0]!.textContent)).toEqual(['跟随主题', '纸本水彩', '中国传统色', '晨雾柔彩']);
		expect(cards.every((c) => c.children[1]!.children.length === 7)).toBe(true);
		cards[2]!.emit('click');
		expect(saved).toContainEqual(['colorPalette', 'chinese']);

		// 第 2 块：分类列表 + 8 色浮层 + #id 仅在 name !== id 时显示 + 添加/删除
		const cSetting = { settingEl: makeEl('div'), nameEl: makeEl('div'), controlEl: makeEl('div') };
		group.items.find((i) => i.name === '分类')!.render!(cSetting);
		const wrap = cSetting.controlEl.children[0]!;
		const list = wrap.children[0]!;
		const addRow = wrap.children[1]!;
		expect(list.children).toHaveLength(3);

		// 第 1 行改名后显示 #工作，第 2 行 name === id 不显示 #生活
		const row0 = list.children[0]!;
		const row1 = list.children[1]!;
		expect(row0.children[1]!.children.map((c) => c.className)).toEqual(['lp-cat-name-input', 'lp-cat-id']);
		expect(row0.children[1]!.children[1]!.textContent).toBe('#工作');
		expect(row1.children[1]!.children.map((c) => c.className)).toEqual(['lp-cat-name-input']);

		// 点击色点弹出 8 色选槽浮层，选色即关闭并更新分类色
		const dot0 = row0.children[0]!;
		expect(dot0.className).toBe('lp-cat-dot-btn lp-pc-blue');
		dot0.emit('click', { stopPropagation: vi.fn() });
		expect(doc.body.children).toHaveLength(1);
		const pop = doc.body.children[0]!;
		expect(pop.className).toBe('lp-slot-pop');
		const slots = pop.children[0]!.children;
		expect(slots).toHaveLength(8);
		expect(slots.map((s) => s.className)).toEqual([
			'lp-slot-btn lp-pc-red', 'lp-slot-btn lp-pc-orange', 'lp-slot-btn lp-pc-yellow', 'lp-slot-btn lp-pc-green',
			'lp-slot-btn lp-pc-cyan', 'lp-slot-btn lp-pc-blue is-active', 'lp-slot-btn lp-pc-purple', 'lp-slot-btn lp-pc-gray',
		]);
		slots[6]!.emit('click', { stopPropagation: vi.fn() }); // 紫
		expect(doc.body.children).toHaveLength(0);
		expect(saved.at(-1)?.[0]).toBe('categories');
		expect((saved.at(-1)?.[1] as { id: string; color: string }[])[0]).toMatchObject({ id: '工作', name: '办公', color: 'purple' });

		// 底部添加分类：回车即建并分配未占用色槽
		const addInput = addRow.children[1]!;
		addInput.value = '#学习';
		addInput.emit('keydown', { key: 'Enter', isComposing: false, preventDefault: vi.fn() });
		expect(addInput.value).toBe('');
		expect((saved.at(-1)?.[1] as { id: string; name: string; color: string }[]).at(-1)).toEqual({ id: '学习', name: '学习', color: 'red' });

		// 删除分类
		row1.children[2]!.emit('click');
		expect((saved.at(-1)?.[1] as { id: string }[]).map((c) => c.id)).toEqual(['工作', '个人']);

		// 添加不成：在添加行下面原地说原因，不存盘、不清空；继续输入就清掉提示
		const addBtn = addRow.children[2]!;
		const addMsg = wrap.children[2]!;
		expect(addMsg.className).toBe('lp-cat-add-msg');
		const savedCount = saved.length;
		for (const [raw, msg] of [
			['111', '分类名不能全是数字（Obsidian 标签不支持纯数字）'],
			['#生活', '已经有同名分类了'],
			['学 习', '分类名只能包含文字、数字、下划线或短横线'],
			['a.b', '分类名只能包含文字、数字、下划线或短横线'],
		]) {
			addInput.value = raw!;
			addBtn.emit('click');
			expect(addMsg.textContent).toBe(msg);
			expect(addInput.value).toBe(raw);
			expect(addInput.attrs['aria-invalid']).toBe('true');
		}
		expect(saved).toHaveLength(savedCount);
		addInput.emit('input');
		expect(addMsg.textContent).toBe('');
		expect(addInput.attrs['aria-invalid']).toBeUndefined();
		// 合法的照常添加，提示保持空
		addInput.value = 'Reading';
		addBtn.emit('click');
		expect(addInput.value).toBe('');
		expect(addMsg.textContent).toBe('');
		expect((saved.at(-1)?.[1] as { id: string }[]).at(-1)).toMatchObject({ id: 'Reading', name: 'Reading' });
	});

	it('分类自定义颜色：浮层下半行取色器 + 色号，回车生效；选回预设色清掉自定义色；色点立刻用新色', async () => {
		const h = setup(); await h.plugin.loadSettings(); h.plugin.projects = new Projects(h.app); h.plugin.index = new TaskIndex(h.app, () => h.plugin.settings);
		const saved: [string, unknown][] = [];
		const io = { app: h.app, get: () => '', set: vi.fn(async (k: string, v: unknown) => { saved.push([k, v]); }) };
		const group = colorsGroup(h.plugin, io) as { items: { name?: string; render?: (s: unknown) => void }[] };
		type FakeEl = Record<string, unknown> & { className: string; value: string; type: string; attrs: Record<string, string>; style: Record<string, string>; children: FakeEl[]; emit: (ev: string, e?: Record<string, unknown>) => void };
		const body: FakeEl[] = [];
		const makeEl = (tag: string): FakeEl => {
			const listeners: Record<string, ((e: Record<string, unknown>) => void)[]> = {};
			const el: FakeEl = {
				tag, type: '', className: '', textContent: '', title: '', value: '', placeholder: '', attrs: {}, style: {}, children: [],
				ownerDocument: doc,
				addClass: () => {},
				setAttribute: (k: string, v: string) => { el.attrs[k] = v; },
				removeAttribute: (k: string) => { delete el.attrs[k]; },
				setCssProps: (props: Record<string, string>) => { Object.assign(el.style, props); },
				appendChild: (c: FakeEl) => { el.children.push(c); if (el === doc.body) body.push(c); return c; },
				contains: (n: unknown) => n === el || el.children.some((c) => (c.contains as (x: unknown) => boolean)(n)),
				remove: () => { const i = body.indexOf(el); if (i >= 0) body.splice(i, 1); },
				addEventListener: (ev: string, fn: (e: Record<string, unknown>) => void) => { (listeners[ev] ??= []).push(fn); },
				emit: (ev: string, e: Record<string, unknown> = {}) => { for (const fn of listeners[ev] ?? []) fn(e); },
				focus: vi.fn(),
			};
			return withDomHelpers(el, makeEl);
		};
		const doc = { body: null as unknown as FakeEl, addEventListener: () => {}, removeEventListener: () => {} };
		doc.body = makeEl('body');
		const renderList = () => {
			const setting = { settingEl: makeEl('div'), nameEl: makeEl('div'), controlEl: makeEl('div') };
			group.items.find((i) => i.name === '分类')!.render!(setting);
			return setting.controlEl.children[0]!.children[0]!.children;
		};
		const lastCats = () => saved.at(-1)?.[1] as Record<string, unknown>[];

		let rows = renderList();
		rows[0]!.children[0]!.emit('click', { stopPropagation: vi.fn() });
		const pop = body[0]!;
		const [grid, custom] = pop.children;
		expect(grid!.children).toHaveLength(8);
		expect(custom!.className).toBe('lp-slot-custom');
		const [picker, hex] = custom!.children;
		expect([picker!.type, picker!.className, hex!.type, hex!.className, hex!.placeholder]).toEqual(['color', 'lp-slot-color', 'text', 'lp-slot-hex', '#RRGGBB']);
		expect(hex!.attrs['aria-label']).toBe('色号');
		// 不合法：标红、不关、不存
		hex!.value = 'zzz';
		hex!.emit('keydown', { key: 'Enter', isComposing: false, preventDefault: vi.fn() });
		expect(hex!.attrs['aria-invalid']).toBe('true');
		expect(body).toHaveLength(1);
		expect(saved).toHaveLength(0);
		// 粘贴不带 # 的 6 位，取色器跟着变；回车生效并关浮层，色槽保留
		hex!.value = 'E07A5F';
		hex!.emit('input');
		expect(picker!.value).toBe('#e07a5f');
		expect(hex!.attrs['aria-invalid']).toBeUndefined();
		hex!.emit('keydown', { key: 'Enter', isComposing: false, preventDefault: vi.fn() });
		expect(body).toHaveLength(0);
		expect(lastCats()[0]).toEqual({ id: '工作', name: '工作', color: 'blue', customColor: '#e07a5f' });

		// 设置存回后重画：色点直接用自定义色；浮层里没有预设色是选中的，色号框带出当前色
		h.plugin.settings.categories = lastCats() as never;
		rows = renderList();
		const dot = rows[0]!.children[0]!;
		expect(dot.className).toBe('lp-cat-dot-btn lp-pc-#e07a5f');
		expect(dot.style['--lp-pc']).toBe('#e07a5f');
		expect(dot.attrs['aria-label']).toBe('工作 · #e07a5f');
		dot.emit('click', { stopPropagation: vi.fn() });
		const pop2 = body[0]!;
		expect(pop2.children[0]!.children.some((b) => b.className.includes('is-active'))).toBe(false);
		expect(pop2.children[1]!.children[1]!.value).toBe('#e07a5f');
		// 系统取色器选定也生效
		pop2.children[1]!.children[0]!.value = '#3366cc';
		pop2.children[1]!.children[0]!.emit('change');
		expect(lastCats()[0]).toMatchObject({ customColor: '#3366cc' });
		// 选回预设色：清掉自定义色，回到跟随色板
		rows = renderList();
		rows[0]!.children[0]!.emit('click', { stopPropagation: vi.fn() });
		body[0]!.children[0]!.children[0]!.emit('click', { stopPropagation: vi.fn() }); // 红
		expect(lastCats()[0]).toEqual({ id: '工作', name: '工作', color: 'red' });
	});
	it('新安装默认值和历史默认值各自独立，不互相修改数组/blocks', () => {
		const fresh = initialSettings('en', false); fresh.skipHeadings.push('x'); fresh.blocks.todo = false;
		expect(initialSettings('zh', false).skipHeadings).toEqual([]);
		expect(DEFAULT_SETTINGS.skipHeadings).toEqual(['## 今日会议概要']); expect(DEFAULT_SETTINGS.blocks.todo).toBe(true);
	});
});
import { withDomHelpers } from './dom-helpers';
