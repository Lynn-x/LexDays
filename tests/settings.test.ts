import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest, SettingDefinitionItem } from 'obsidian';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/views/TodayView', () => ({ TODAY_VIEW: 'today', TodayView: class {} }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: {} }));
import LexDaysPlugin from '../src/main';
import { cleanProjectWidgets, DEFAULT_SETTINGS, initialSettings, migrateSettings, PROJECT_WIDGET_KEYS, SETTINGS_VERSION } from '../src/settings/defaults';
import { projectsGroups } from '../src/settings/groups';
import { LexDaysSettingTab } from '../src/settings/tab';
import { setLang, t } from '../src/i18n';
import { Plugin, vaultHarness } from './support/obsidian';

const KEYS = [...PROJECT_WIDGET_KEYS];
const ALL = Object.fromEntries(KEYS.map((k) => [k, true])) as typeof DEFAULT_SETTINGS.projectWidgets;
beforeEach(() => { vi.clearAllMocks(); setLang('zh'); vi.stubGlobal('activeDocument', {}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); setLang('zh'); });

describe('projectWidgets 默认、升级和清洗', () => {
	it.each(['zh', 'en'] as const)('%s 首装和兼容默认全部开启，实例之间不共享引用', (lang) => {
		const a = initialSettings(lang, false), b = initialSettings(lang, false);
		expect(a.projectWidgets).toEqual(ALL); expect(DEFAULT_SETTINGS.projectWidgets).toEqual(ALL);
		a.projectWidgets.heatmap = false;
		expect(b.projectWidgets).toEqual(ALL); expect(DEFAULT_SETTINGS.projectWidgets).toEqual(ALL);
	});
	it.each([1, 6, 10, 11, 12])('版本 %s 补齐五项，保留其他配置，迁移幂等且不改输入', (version) => {
		const saved = { version, projectFolder: '我的项目', weeklyFolder: '', skipHeadings: [], blocks: { todo: false }, inkScale: 125 };
		const before = structuredClone(saved), next = migrateSettings(saved);
		expect(next).toMatchObject({ ...saved, version: SETTINGS_VERSION, projectWidgets: ALL });
		expect(saved).toEqual(before); expect(migrateSettings(next)).toEqual(next);
	});
	it.each([undefined, null, false, 7, 'false', [], [false], {}])('坏设置 %j 默认全开', (value) => {
		expect(cleanProjectWidgets(value)).toEqual(ALL); expect(migrateSettings({ projectWidgets: value }).projectWidgets).toEqual(ALL);
	});
	it('旧五键配置升级：保留已有布尔值，五个新增总览开关自动补 true，非法值补 true，未知键丢弃', () => {
		const legacyFive = { heatmap: false, trend: true, milestoneTrack: false, overviewShare: false, cardSparkline: false };
		expect(cleanProjectWidgets(legacyFive)).toEqual({
			...ALL,
			heatmap: false,
			milestoneTrack: false,
			overviewShare: false,
			cardSparkline: false,
		});
		const projectWidgets = { heatmap: false, trend: 'false', milestoneTrack: null, overviewShare: 0, cardSparkline: false, overviewTrend: false, extra: true };
		const saved = { version: SETTINGS_VERSION, projectWidgets }, before = structuredClone(saved);
		const result = migrateSettings(saved);
		expect(result.projectWidgets).toEqual({ ...ALL, heatmap: false, cardSparkline: false, overviewTrend: false });
		expect(saved).toEqual(before); expect(DEFAULT_SETTINGS.projectWidgets).toEqual(ALL);
		expect(result.projectWidgets).not.toBe(projectWidgets);
		expect(migrateSettings({}).projectWidgets).not.toBe(migrateSettings({}).projectWidgets);
	});
});

describe('项目设置页签和持久化', () => {
	async function setup(raw: Record<string, unknown> | null = null) {
		const h = vaultHarness(), plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
		(plugin as unknown as Plugin).data = raw;
		await plugin.loadSettings();
		return { ...h, plugin, tab: new LexDaysSettingTab(h.app, plugin) };
	}
	it('旧设置实际加载时补全，保存单开关并重新加载后保持，清洗后只保存合法键', async () => {
		const h = await setup({ version: 11, projectFolder: '10-项目', overdueSince: '2026-11-26', projectWidgets: { heatmap: false, junk: 1, trend: 'false' } });
		const writes = vi.spyOn(h.rawApp.vault, 'process');
		expect(h.plugin.settings.projectWidgets).toEqual({ ...ALL, heatmap: false });
		for (const key of KEYS) {
			await h.tab.setControlValue(`projectWidgets.${key}`, false);
			expect(h.tab.getControlValue(`projectWidgets.${key}`)).toBe(false);
		}
		await h.plugin.loadSettings();
		expect(h.plugin.settings.projectWidgets).toEqual(Object.fromEntries(KEYS.map((k) => [k, false])));
		expect(h.plugin.settings.projectFolder).toBe('10-项目');
		await h.tab.setControlValue('projectWidgets.heatmap', true);
		await h.tab.setControlValue('projectWidgets.unknown', false);
		expect(Object.keys(h.plugin.settings.projectWidgets)).toEqual(KEYS);
		const stored = (h.plugin as unknown as Plugin).data!;
		expect(stored.projectWidgets).toEqual({ ...Object.fromEntries(KEYS.map((k) => [k, false])), heatmap: true });
		expect(writes).not.toHaveBeenCalled();
	});
	it.each([12, SETTINGS_VERSION])('第 %s 版的项目开关类型错误时保留合法项，不覆盖原件', async (version) => {
		const raw = { version, projectWidgets: { heatmap: false, trend: 'false' } };
		const h = await setup(raw);
		expect(h.plugin.settings.projectWidgets).toEqual({ ...ALL, heatmap: false });
		await expect(h.plugin.saveSettings()).rejects.toThrow();
		expect(h.plugin.saveData).not.toHaveBeenCalled();
		expect((h.plugin as unknown as Plugin).data).toEqual(raw);
	});
	it('实际保存也清洗外部传入的坏数据，关闭值与缺项默认跨重载保持', async () => {
		const h = await setup();
		h.plugin.settings.projectWidgets = { heatmap: false, trend: 'no', extra: 1 } as never;
		await h.plugin.saveSettings();
		expect((h.plugin as unknown as Plugin).data!.projectWidgets).toEqual({ ...ALL, heatmap: false });
		await h.plugin.loadSettings();
		expect(h.plugin.settings.projectWidgets).toEqual({ ...ALL, heatmap: false });
	});
	it('项目页签分三组：项目笔记、总览页显示、卡片与详情；卡片热力条改名项目热力条且键名不变；中英文全覆盖', async () => {
		const h = await setup();
		const defs = h.tab.getSettingDefinitions();
		const group = defs.find((d) => 'heading' in d && d.heading === '项目笔记') as { visible: () => boolean };
		expect(group.visible()).toBe(false);
		const buttons: { text: string; click?: () => void }[] = [];
		const tabs = defs[1] as Extract<SettingDefinitionItem, { render: unknown }>;
		tabs.render({ settingEl: { empty() {}, addClass() {}, setAttr() {}, createEl(_tag: string, props: { text: string }) {
			const b = { text: props.text, click: undefined as (() => void) | undefined }; buttons.push(b);
			return { setAttr() {}, addEventListener(_event: string, callback: () => void) { b.click = callback; } };
		} } } as never, {} as never);
		expect(buttons.map((b) => b.text)).toEqual(['常规', '外观', '连接', '项目', '存储']);
		buttons.find((b) => b.text === '项目')!.click!(); expect(group.visible()).toBe(true);
		const groups = projectsGroups() as unknown as { heading: string; items: { name: string; control: { type: string; key: string } }[] }[];
		expect(groups.map((g) => g.heading)).toEqual(['项目笔记', '总览页显示', '卡片与详情']);
		expect(groups.map((g) => g.items.length)).toEqual([3, 5, 5]);
		const rows = groups.flatMap((g) => g.items);
		expect(rows[0]!.control).toMatchObject({ type: 'folder', key: 'projectFolder' });
		expect(rows[2]).toMatchObject({ name: '项目笔记默认标签', control: { type: 'text', key: 'projectNoteTags' } });
		expect(rows.slice(3).map((r) => r.control)).toEqual(KEYS.map((key) => ({ type: 'toggle', key: `projectWidgets.${key}` })));
		expect(rows.slice(3).map((r) => r.name)).toEqual([
			'关键数字', '跨项目投入趋势', '跨项目投入占比', '近期里程碑', '近期日程',
			'下一条待办', '项目热力条', '每日投入热力图', '投入趋势', '里程碑刻度线',
		]);
		// 名字一看就懂的开关不配说明
		expect(rows.slice(3).every((r) => !('desc' in r))).toBe(true);
		setLang('en');
		expect(t('项目热力条')).toBe('Project activity strip');
		expect(t('本周活跃')).toBe('Active this week');
		expect(t('小时')).toBe('h');
		for (const label of [
			'项目', '项目放在', '项目笔记', '总览页显示', '卡片与详情', ...rows.map((r) => r.name),
			'未完成的待办', '本周活跃', '小时', '按周', '按月', '投入时长', '完成待办',
		]) expect(t(label)).not.toBe(label);
	});
	it('项目 → 项目笔记里目录紧接原生开关，默认关闭，保存后保持选择', async () => {
		const h = await setup();
		const group = h.tab.getSettingDefinitions().find((d) => 'heading' in d && d.heading === '项目笔记') as unknown as
			{ visible(): boolean; items: { name: string; control: { key: string } }[] };
		expect(group.visible()).toBe(false);
		h.tab.selectTab('storage');
		expect(group.visible()).toBe(false);
		expect(JSON.stringify(h.tab.getSettingDefinitions().filter((d) => 'heading' in d && d.heading === '目录结构'))).not.toContain('projectFolder');
		h.tab.selectTab('projects');
		expect(group.visible()).toBe(true);
		const folder = group.items.findIndex((r) => r.control.key === 'projectFolder');
		expect(group.items.slice(folder, folder + 2)).toEqual([
			{ name: '项目放在', control: { type: 'folder', key: 'projectFolder', placeholder: '项目' } },
			{ name: '新建项目时创建同名文件夹', desc: '每个新项目都放在自己的同名文件夹里（如 项目名/项目名.md），方便把项目附件收在一起；已有项目不移动。',
				control: { type: 'toggle', key: 'createProjectFolder' } },
		]);
		expect(h.tab.getControlValue('createProjectFolder')).toBe(false);
		expect(migrateSettings({ createProjectFolder: 'false' }).createProjectFolder).toBe(false);
		await h.tab.setControlValue('createProjectFolder', true);
		await h.plugin.loadSettings();
		expect(h.tab.getControlValue('createProjectFolder')).toBe(true);
	});
});
