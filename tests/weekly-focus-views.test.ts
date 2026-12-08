import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest } from 'obsidian';

vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T) => value);
});
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));

import LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { initialSettings } from '../src/settings/defaults';
import { LexDaysSettingTab } from '../src/settings/tab';
import { setLang, t } from '../src/i18n';
import { demoFocusEntries, demoNotes } from '../src/tour/demo';
import { periodicEntryMenu } from '../src/views/shared';
import Planner from '../src/views/planner/Planner.svelte';
import WeekFocus from '../src/views/planner/WeekFocus.svelte';
import { Menu, Plugin, vaultHarness } from './support/obsidian';

const TODAY = '2026-12-09';
const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');

async function fixture() {
	const h = vaultHarness();
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = {
		app: h.app,
		settings,
		index,
		projects,
		actions,
		showLunar: () => false,
		onRefresh: () => () => {},
		openProject: vi.fn(),
		openSettings: vi.fn(),
		saveSettings: vi.fn(async () => {}),
	} as unknown as LexDaysPlugin;
	return { ...h, settings, index, projects, actions, plugin };
}

beforeEach(() => {
	vi.clearAllMocks();
	setLang('zh');
	vi.stubGlobal('activeDocument', {});
	vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), setInterval: vi.fn(() => 1), setTimeout: vi.fn(() => 1) });
});
afterEach(() => {
	vi.restoreAllMocks();
	setLang('zh');
});

describe('本周重点界面：空态直达、错位周记提示、宽容段落与引导沙盒', () => {
	it('正常空态（无条目且无错位文件）：八格与时间轴都给出清晰可点入口，零程序内部词且不渲染错位提示', async () => {
		const f = await fixture();
		for (const timeline of [false, true]) {
			const html = clean(render(WeekFocus, {
				props: {
					plugin: f.plugin,
					weeklyDate: TODAY,
					onReload: vi.fn(),
					timeline,
					weekly: { expectedWeeklyPath: '周记/2026-W50.md', weeklyNoteExists: false, mismatchWeeklyPath: null, focusEntries: [] },
				},
			}).body);
			expect(html).toContain('添加本周重点，写进周记');
			expect(html).not.toContain('lp-focus-mismatch');
			for (const jargon of ['未解析', '宿主', '节点', '路径为空', 'CAS']) expect(html).not.toContain(jargon);
		}
	});

	it('错位周记空态（mismatchWeeklyPath 非空）：错位提示排在添加行上方，使用「本周重点可能在 {path}」并提供打开与存储设置入口', async () => {
		const f = await fixture();
		for (const timeline of [false, true]) {
			const html = clean(render(WeekFocus, {
				props: {
					plugin: f.plugin,
					weeklyDate: TODAY,
					onReload: vi.fn(),
					timeline,
					weekly: {
						expectedWeeklyPath: '周记/2026-W50.md',
						weeklyNoteExists: false,
						mismatchWeeklyPath: '自建/复盘/2026年第50周.md',
						focusEntries: [],
					},
				},
			}).body);
			expect(html).toContain('lp-focus-mismatch');
			expect(html).toContain('本周重点可能在 自建/复盘/2026年第50周.md');
			expect(html).toContain('>打开<');
			expect(html).toContain('>存储设置<');
			expect(html).toContain('添加本周重点，写进周记');
			expect(html.indexOf('本周重点可能在 自建/复盘/2026年第50周.md')).toBeLessThan(html.indexOf('添加本周重点，写进周记'));
			expect(html).not.toContain('同周笔记');
		}
	});

	it('周记已存在但无重点（weeklyNoteExists=true, mismatch=null）：只渲染一条空态添加入口，不重复出现第二个「打开周记」', async () => {
		const f = await fixture();
		const html = clean(render(WeekFocus, {
			props: {
				plugin: f.plugin,
				weeklyDate: TODAY,
				onReload: vi.fn(),
				weekly: { expectedWeeklyPath: '周记/2026-W50.md', weeklyNoteExists: true, mismatchWeeklyPath: null, focusEntries: [] },
			},
		}).body);
		expect(html).toContain('添加本周重点，写进周记');
		expect(html).not.toContain('lp-focus-mismatch');
		expect(html).not.toContain('打开周记');
	});

	it('已有条目：普通段落行、无序列表与复选框条目同台清晰展示，不显示错位提示', async () => {
		const f = await fixture();
		const html = clean(render(WeekFocus, {
			props: {
				plugin: f.plugin,
				weeklyDate: TODAY,
				onReload: vi.fn(),
				weekly: {
					expectedWeeklyPath: '周记/2026-W50.md',
					weeklyNoteExists: true,
					mismatchWeeklyPath: null,
					focusEntries: [
						{ line: 1, raw: '手写普通段落重点', text: '手写普通段落重点', checked: false, checkbox: false },
						{ line: 2, raw: '- 列表重点', text: '列表重点', checked: false, checkbox: false },
						{ line: 3, raw: '- [x] 已完成重点', text: '已完成重点', checked: true, checkbox: true },
					],
				},
			},
		}).body);
		expect(html).toContain('①');
		expect(html).toContain('手写普通段落重点');
		expect(html).toContain('②');
		expect(html).toContain('列表重点');
		expect(html).toContain('task-list-item-checkbox');
		expect(html).toContain('已完成重点');
		expect(html).toContain('is-done');
		expect(html).toContain('添加本周重点');
		expect(html).not.toContain('lp-focus-mismatch');
	});

	it('周八格第 1 格挂有 data-lp-tour="week-focus"，引导沙盒展示内存示例且退出后零残留', async () => {
		const f = await fixture();
		f.index.enterSandbox(demoNotes(TODAY, f.settings, t));
		expect(demoFocusEntries(t)).toHaveLength(2);

		for (const style of ['grid', 'timeline'] as const) {
			f.settings.weekStyle = style;
			const html = clean(render(Planner, {
				props: { plugin: f.plugin, view: {} as never, initial: TODAY, initialMode: 'week', onDate: vi.fn() },
			}).body);
			if (style === 'grid') expect(html).toContain('data-lp-tour="week-focus"');
			expect(html).toContain('敲定方案初稿');
			expect(html).toContain('休年假前交接手头工作');
			expect(html).not.toContain('lp-focus-mismatch');
		}
		expect(f.contents.size).toBe(0);

		f.index.leaveSandbox();
		f.settings.weekStyle = 'grid';
		const restored = clean(render(Planner, {
			props: { plugin: f.plugin, view: {} as never, initial: TODAY, initialMode: 'week', onDate: vi.fn() },
		}).body);
		expect(restored).not.toContain('敲定方案初稿');
		expect(restored).toContain('添加本周重点，写进周记');
		expect(f.contents.size).toBe(0);
	});

	it('右键菜单 periodicEntryMenu 支持勾选/取消勾选、原地编辑、打开原笔记精准行号与删除', async () => {
		const f = await fixture();
		const file = f.add('周记/2026-W50.md', '前言\n## 本周重点\n手写重点\n');
		const onToggle = vi.fn(), onEdit = vi.fn(), onDelete = vi.fn();
		periodicEntryMenu(
			f.plugin,
			'周记/2026-W50.md',
			{ line: 2, raw: '手写重点', text: '手写重点', checked: false, checkbox: false },
			{ x: 0, y: 0 },
			{ onToggle, onEdit, onDelete },
		);
		expect(Menu.latest.items.map((item) => item.title)).toEqual(['做完', '编辑', '打开原笔记', '删除']);
		await Menu.latest.items.find((item) => item.title === '做完')?.click?.();
		expect(onToggle).toHaveBeenCalledOnce();
		await Menu.latest.items.find((item) => item.title === '编辑')?.click?.();
		expect(onEdit).toHaveBeenCalledOnce();
		await Menu.latest.items.find((item) => item.title === '打开原笔记')?.click?.();
		expect(f.openFile).toHaveBeenCalledWith(file, { eState: { line: 2 } });
		await Menu.latest.items.find((item) => item.title === '删除')?.click?.();
		expect(onDelete).toHaveBeenCalledOnce();

		// 沙盒态拦截：菜单「打开原笔记」不触发真实文件打开
		f.openFile.mockClear();
		f.index.enterSandbox(demoNotes(TODAY, f.settings, t));
		periodicEntryMenu(
			f.plugin,
			'周记/2026-W50.md',
			{ line: 2, raw: '手写重点', text: '手写重点', checked: false, checkbox: false },
			{ x: 0, y: 0 },
		);
		await Menu.latest.items.find((item) => item.title === '打开原笔记')?.click?.();
		expect(f.openFile).not.toHaveBeenCalled();
		f.index.leaveSandbox();
	});

	it('plugin.openSettings("storage") 直接切到「存储」页签打开设置', async () => {
		const h = vaultHarness();
		const open = vi.fn(), openTabById = vi.fn();
		Object.assign(h.app, { setting: { open, openTabById } });
		const plugin = new LexDaysPlugin(h.app, { id: 'lexdays' } as PluginManifest);
		Object.assign(plugin, { manifest: { id: 'lexdays' } });
		(plugin as unknown as Plugin).data = initialSettings('zh', false) as unknown as Record<string, unknown>;
		vi.mocked(plugin.addRibbonIcon).mockReturnValue({} as HTMLElement);
		await plugin.onload();
		plugin.openSettings('storage');
		expect(open).toHaveBeenCalledOnce();
		expect(openTabById).toHaveBeenCalledWith('lexdays');
		const tab = (plugin as unknown as { settingsTab: LexDaysSettingTab }).settingsTab;
		const visibleGroups = tab.getSettingDefinitions().filter((d) => typeof d.visible === 'function' ? d.visible() : d.visible !== false);
		expect(JSON.stringify(visibleGroups)).toContain('周记放在');
	});

	it('视觉与文案护栏：周八格锁定 50/50 行高、栏头操作与月视图统一、错位提示零卡片框且无死样式或按键说明占位符', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		const svelte = readFileSync('src/views/planner/WeekFocus.svelte', 'utf8');
		expect(css).toContain('.lp-grid2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) minmax(0, 1fr); height: 100%; min-height: 0; }');
		expect(css).toContain('.lp-sec .lp-act, .lp-tl2-head .lp-act');
		expect(css).not.toContain('.lp-focus-head');
		for (const selector of ['.lp-cell > .lp-sec', '.lp-tl2-week .lp-tl2-head']) {
			const rule = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]+)\\}'))?.[1];
			expect(rule).toContain('flex-wrap: nowrap');
			expect(rule).toContain('white-space: nowrap');
		}
		expect(css).toContain('.lp-cell > .lp-sec > .lp-act, .lp-tl2-week .lp-tl2-head > .lp-act { flex: none; white-space: nowrap; }');
		expect(css).not.toContain('.lp-cell .lp-mhead + .lp-label + .lp-focus + .lp-add');
		const mismatchRule = css.slice(css.indexOf('.lp-focus-mismatch {'), css.indexOf('body .lp-view button.lp-focus-link'));
		expect(mismatchRule).not.toMatch(/border-left|border-radius|background/);
		expect(svelte).toContain("placeholder={t('本周重点')}");
		expect(svelte).not.toContain('回车');
	});
});
