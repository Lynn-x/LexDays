// 设置 → 常规 → 功能模块：关掉「旅行」「书影音」后，每一处入口都要收起；重新打开原样回来，笔记不动。
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest } from 'obsidian';

const { shown } = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T) => value);
	return { shown: vi.fn() };
});
vi.mock('svelte', async (importOriginal) => ({
	...await importOriginal<typeof import('svelte')>(), mount: () => ({ show: shown, setDate: vi.fn() }), unmount: async () => {},
}));
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('../src/views/TodayView', () => ({ TODAY_VIEW: 'today', TodayView: class {} }));
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: {} }));

import LexDaysPlugin from '../src/main';
import * as features from '../src/domain/features';
import * as trips from '../src/data/travel';
import { pagesFor } from '../src/domain/exportPages';
import { ExportModal } from '../src/views/ExportModal';
import { preloadPageData } from '../src/views/export/preload';
import ExportStage from '../src/views/export/ExportStage.svelte';
import Today from '../src/views/today/Today.svelte';
import { MediaTitleSuggest } from '../src/editor/mediaSuggest';
import { setLang, t } from '../src/i18n';
import { DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION } from '../src/settings/defaults';
import { LexDaysSettingTab } from '../src/settings/tab';
import { PlannerView } from '../src/views/PlannerView';
import { withMedia } from '../src/views/project/linkSuggest';
import { spanMenu } from '../src/views/shared';
import { linkTrip, loadTrips, setTripDates } from '../src/data/travel';
import ReadError from '../src/views/ReadError.svelte';
import Planner from '../src/views/planner/Planner.svelte';
import { getLanguage, Menu, MockElement, Plugin, vaultHarness } from './support/obsidian';

const TODAY = '2026-12-09';
const SPAN = '东京行';
type Key = 'travelEnabled' | 'mediaEnabled';

const cleanups: (() => void)[] = [];

async function setup(raw: Record<string, unknown> = {}, notes: Record<string, string> = {}) {
	const h = vaultHarness();
	if (!notes['2026-12-09.md']) h.add('2026-12-09.md', `---\ntags: [期间/${SPAN}]\n---\n`);
	h.add('2026-12-10.md', `---\ntags: [期间/${SPAN}]\n---\n`);
	h.add(`旅行/2026-12 ${SPAN}.md`, `---\n开始: 2026-12-09\n结束: 2026-12-10\n期间: ${SPAN}\n---\n`);
	h.add('书影音/书/云梯上的小镇.md', '---\ntitle: 云梯上的小镇\n状态: 读过\n完成日期: 2026-12-09\n---\n');
	for (const [path, text] of Object.entries(notes)) h.add(path, text);
	Object.assign(h.rawApp.workspace, {
		containerEl: new MockElement('div'), rootSplit: {}, requestSaveLayout: vi.fn(),
		getLeavesOfType: () => [], getActiveViewOfType: () => null,
	});
	const plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
	(plugin as unknown as Plugin).data = {
		version: SETTINGS_VERSION, dailyMode: 'independent', dailyFolder: '', dailyFormat: 'YYYY-MM-DD', overdueSince: '2026-01-01', tourSeen: 99, ...raw,
	};
	// Obsidian 的 Events：测试替身没有事件总线，补一个最小的
	const handlers = new Set<() => void>();
	plugin.onRefresh = (fn) => { handlers.add(fn); return () => handlers.delete(fn); };
	plugin.refresh = () => { for (const fn of handlers) fn(); };
	await plugin.onload();
	await plugin.index.build();
	return { ...h, plugin, tab: new LexDaysSettingTab(h.app, plugin) };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function openView(f: Setup, state: Record<string, unknown> = {}) {
	const view = new PlannerView({ getRoot: () => null } as never, f.plugin);
	Object.assign(view, { app: f.app, register: (fn: () => void) => cleanups.push(fn), registerEvent: vi.fn() });
	f.plugin.attachZoomWheel = () => () => {};
	await view.setState({ date: TODAY, ...state }, {} as never);
	await view.onOpen();
	const labels = () => (view as unknown as { tabs: MockElement }).tabs.querySelectorAll('span').map((s) => s.textContent).filter((s) => !/^\d+$/.test(s));
	return { view, labels };
}

const html = (f: Setup, mode: 'week' | 'month' | 'year' | 'stickers' | 'travel') => render(Planner, {
	props: { plugin: f.plugin, view: {} as never, initial: TODAY, initialMode: mode, onDate: vi.fn() },
}).body;

const menuTitles = (f: Setup) => {
	spanMenu(f.plugin, SPAN, TODAY, { x: 0, y: 0 } as never);
	return Menu.latest.items.map((i) => i.title);
};

type Def = { name?: string; heading?: string; visible?: boolean | (() => boolean); items?: Def[]; control?: { key: string } };
const isShown = (d: Def) => (typeof d.visible === 'function' ? d.visible() : d.visible !== false);
/** 某个页签此刻画出来的分组标题和行名 */
function rows(f: Setup, tab: 'general' | 'look' | 'connect' | 'storage') {
	f.tab.selectTab(tab);
	return (f.tab.getSettingDefinitions() as Def[]).filter(isShown).flatMap((g) => [g.heading, ...(g.items ?? []).filter(isShown).map((i) => i.name)]);
}

beforeEach(() => {
	vi.clearAllMocks();
	setLang('zh');
	getLanguage.mockReturnValue('zh');
	vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T12:00:00`) });
	vi.stubGlobal('activeDocument', { querySelector: () => null });
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
	vi.stubGlobal('window', {
		matchMedia: () => ({ matches: true }), setInterval: vi.fn(() => 1), setTimeout: vi.fn(() => 1), clearTimeout: vi.fn(),
		requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
	});
});
afterEach(() => { for (const fn of cleanups.splice(0)) fn(); vi.useRealTimers(); vi.restoreAllMocks(); setLang('zh'); });

describe('期间日期不完整时保护整段操作', () => {
	// 关联和改期必须真的进入写回保护，不能被候选版开关提前拦截。
	beforeEach(() => { vi.spyOn(features, 'TRAVEL_AVAILABLE', 'get').mockReturnValue(true); });
	it.each(['改名', '删除', '分类', '新建', '关联旅行', '批量改期'])('P1 无关笔记和远处日记读不到仍能%s', async kind => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const h = await setup();
		const bad = h.add('会议/坏.md', '- [ ] 过期 📅 2026-12-02');
		const far = h.add('2026-12-20.md', '');
		h.add('会议/好.md', '- [ ] 过期 📅 2026-12-02');
		await h.plugin.index.build();
		h.cachedRead.mockImplementation(async file => {
			if (file === bad || file === far) throw new Error('offline');
			return h.contents.get(file.path)!;
		});
		await h.plugin.index.build();
		const dates = [TODAY, '2026-12-10'];
		const { actions, index, settings } = h.plugin;
		expect(index.ready).toBe(false);
		const result = kind === '改名' ? await actions.renameSpan(SPAN, '关西', dates)
			: kind === '删除' ? await actions.deleteSpan(SPAN, dates)
			: kind === '分类' ? await actions.setCategory({ kind: 'span', name: SPAN, dates }, settings.categories[0]!.id)
			: kind === '新建' ? await actions.addSpan('出差', dates)
			: kind === '关联旅行' ? await linkTrip(h.plugin, h.app.vault.getAbstractFileByPath('旅行/2026-12 东京行.md') as never, SPAN, dates)
			: await actions.rescheduleAll(index.tasksOn('2026-12-02'), TODAY);
		expect(result).toBe(true);
		if (kind === '批量改期') {
			expect(h.contents.get('会议/坏.md')).toContain('2026-12-02');
			expect(h.contents.get('会议/好.md')).toContain(TODAY);
		}
		index.dispose();
	});
	it.each(['旧范围', '新范围', '事务排队'])('P6 更新旅行日期时核对%s，不给缺失的分类标签补第二条', async kind => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const h = await setup(), { plugin } = h;
		for (const date of [TODAY, '2026-12-10']) h.contents.set(date + '.md', '---\ntags: [期间/trip/东京行]\n---\n');
		h.add('2026-12-15.md', '要保留');
		const [trip] = await loadTrips(plugin);
		const before = new Map(h.contents);
		const write = vi.spyOn(h.rawApp.fileManager, 'processFrontMatter');
		const block = async () => {
			h.cachedRead.mockImplementation(async file => {
				if (kind === '新范围' ? file.path === '2026-12-15.md' : file.path === TODAY + '.md' || file.path === '2026-12-10.md') throw new Error('offline');
				return h.contents.get(file.path)!;
			});
			await plugin.index.build();
		};
		if (kind === '事务排队') {
			const run = plugin.actions.writer.run.bind(plugin.actions.writer);
			vi.spyOn(plugin.actions.writer, 'run').mockImplementation(async (...args) => { await block(); return run(...args); });
		} else await block();
		expect(await setTripDates(plugin, trip!, '2026-12-10', '2026-12-15')).toBe(false);
		expect(write).not.toHaveBeenCalled();
		expect(h.contents).toEqual(before);
		plugin.index.dispose();
	});
	it.each([true, false])('主区和侧栏顶部仅只读时常驻打开设置，锁定 %s', async locked => {
		const h = await setup(locked ? { dailyFolder: 7 } : {});
		for (const body of [html(h, 'week'), render(Today, { props: { plugin: h.plugin } }).body]) {
			expect(body.includes('设置有误，笔记暂时只读')).toBe(locked);
			expect(body.includes('打开设置')).toBe(locked);
		}
		h.plugin.index.dispose();
	});
	it('多篇读不到只显示篇数和重试，不拼路径', () => {
		const missing = Array.from({ length: 600 }, (_, i) => '坏笔记' + i + '.md');
		const body = render(ReadError, { props: { missing } }).body;
		expect(body).toContain('有 600 篇笔记无法读取');
		expect(body).not.toContain('坏笔记');
		expect(body).toContain('重试');
	});
	it('周格和五年遇到当天的读取错误都显示原因，不允许在空白上写入', async () => {
		const h = await setup();
		h.cachedRead.mockImplementation(async file => {
			if (file.path === TODAY + '.md') throw new Error('offline');
			return h.contents.get(file.path)!;
		});
		await h.plugin.index.build();
		for (const initialMode of ['week', 'five'] as const) {
			const body = render(Planner, { props: { plugin: h.plugin, view: {} as never, initial: TODAY, initialMode, onDate: vi.fn() } }).body;
			expect(body).toContain('无法读取这天的日记，暂时无法编辑');
		}
		h.plugin.index.dispose();
	});
	async function interrupted() {
		const f = await setup();
		const missing = f.add('2026-12-08.md', '---\ntags: [期间/东京行]\n---\n');
		f.cachedRead.mockImplementation(async file => {
			if (file === missing) throw new Error('offline');
			return f.contents.get(file.path)!;
		});
		await f.plugin.index.build();
		expect(f.plugin.index.failedPaths).toEqual([missing.path]);
		return f;
	}
	it.each(['改名', '删除', '分类', '关联旅行'])('%s 不写任何一天，也不写旅行，即使操作时只看得到一部分日期', async kind => {
		const f = await interrupted();
		const before = new Map(f.contents);
		const write = vi.spyOn(f.rawApp.fileManager, 'processFrontMatter');
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const dates = [TODAY, '2026-12-10'];
		const { actions, app, settings } = f.plugin;
		const result = kind === '改名' ? await actions.renameSpan(SPAN, '关西', dates)
			: kind === '删除' ? await actions.deleteSpan(SPAN, dates)
			: kind === '分类' ? await actions.setCategory({ kind: 'span', name: SPAN, dates }, settings.categories[0]!.id)
			: await linkTrip(f.plugin, app.vault.getAbstractFileByPath('旅行/2026-12 东京行.md') as never, SPAN, dates);
		expect.soft(result).toBe(false);
		expect.soft(write).not.toHaveBeenCalled();
		expect(f.contents).toEqual(before);
		f.plugin.index.dispose();
	});
	it('只看到一天时也确认相邻日记没有漏读，远处独立的一天照常操作', async () => {
		const f = await interrupted();
		expect(f.plugin.index.canChangeSpan([TODAY])).toBe(false);
		const dates = ['2026-12-17'];
		expect(await f.plugin.actions.addSpan('出差', dates)).toBe(true);
		expect(await f.plugin.actions.renameSpan('出差', '参展', dates)).toBe(true);
		expect(f.contents.get('2026-12-17.md')).toContain('期间/参展');
		f.plugin.index.dispose();
	});
	it('新建期间只核对所选日期，改已有期间还要核对边界和中间日记', async () => {
		const f = await interrupted(), index = f.plugin.index;
		const dates = [TODAY, '2026-12-10'];
		expect(index.canChangeSpan(dates)).toBe(false);
		expect(index.canChangeSpan(['2026-12-06', '2026-12-07'])).toBe(false);
		expect(index.canChangeSpan(['2026-12-06', '2026-12-10'])).toBe(false);
		expect(await f.plugin.actions.addSpan('出差', dates)).toBe(true);
		expect(index.canChangeSpan(['2026-12-08', TODAY], true)).toBe(false);
		index.dispose();
	});
	it('菜单说明原因并可重试，恢复后重新计算日期，单独一天的待办照常写入', async () => {
		const f = await interrupted();
		const titles = menuTitles(f);
		expect(titles).toEqual(['日记没读全，暂时无法修改整段期间', '重试', '打开日记']);
		expect(await f.plugin.actions.addTask(TODAY, '核对车票')).toBeTruthy();
		expect(f.contents.get(TODAY + '.md')).toContain('核对车票');
		f.cachedRead.mockImplementation(async file => f.contents.get(file.path)!);
		await Menu.latest.items.find(item => item.title === '重试')!.click!();
		expect(f.plugin.index.ready).toBe(true);
		expect(menuTitles(f)).toContain('删除');
		f.plugin.index.dispose();
	});
});

describe('默认值和升级', () => {
	it('新装和老设置都默认开；明确关掉的保留，坏值按默认', () => {
		expect(DEFAULT_SETTINGS).toMatchObject({ travelEnabled: true, mediaEnabled: true });
		expect(initialSettings('en', false)).toMatchObject({ travelEnabled: true, mediaEnabled: true });
		expect({ ...DEFAULT_SETTINGS, ...migrateSettings({ version: 12 }) }).toMatchObject({ travelEnabled: true, mediaEnabled: true });
		expect(migrateSettings({ travelEnabled: false, mediaEnabled: false })).toMatchObject({ travelEnabled: false, mediaEnabled: false });
		expect({ ...DEFAULT_SETTINGS, ...migrateSettings({ travelEnabled: 'no', mediaEnabled: null }) }).toMatchObject({ travelEnabled: true, mediaEnabled: true });
	});
});

describe('右缘书口签和当前视图', () => {
	beforeEach(() => { vi.spyOn(features, 'TRAVEL_AVAILABLE', 'get').mockReturnValue(true); });
	it.each([['travelEnabled', 'travel', '旅行', '书影音'], ['mediaEnabled', 'media', '书影音', '旅行']] as const)(
		'%s：改设置当场隐藏书口签并从 %s 回到周视图，重新打开当场回来', async (key: Key, mode, label, other) => {
			const f = await setup();
			const { view, labels } = await openView(f, { mode });
			expect(labels()).toEqual(['Todo', '旅行', '书影音']);
			expect(view.getState().mode).toBe(mode);
			await f.tab.setControlValue(key, false);
			expect(labels()).toEqual(['Todo', other]);
			expect(view.getState().mode).toBe('week');
			expect(shown).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'week', date: TODAY }));
			await f.tab.setControlValue(key, true);
			expect(labels()).toContain(label);
		});

	it('停在别的视图时关模块不动当前视图；恢复的布局指向已关模块时落到周视图', async () => {
		const f = await setup();
		const { view } = await openView(f, { mode: 'month' });
		await f.tab.setControlValue('travelEnabled', false);
		await f.tab.setControlValue('mediaEnabled', false);
		expect(view.getState().mode).toBe('month');
		for (const mode of ['travel', 'media']) {
			await view.setState({ mode }, {} as never);
			expect(view.getState().mode).toBe('week');
		}
	});

	it('命令面板里的「打开旅行」「打开书影音」「采集书影音」随开关可用或消失', async () => {
		const f = await setup({ travelEnabled: false });
		const command = (id: string) => vi.mocked(f.plugin.addCommand).mock.calls.map(([c]) => c).find((c) => c.id === id)!;
		expect(command('open-travel').checkCallback!(true)).toBe(false);
		expect(command('open-media').checkCallback!(true)).toBe(true);
		expect(command('add-media').checkCallback!(true)).toBe(true);
		const open = vi.spyOn(f.plugin, 'openPlanner').mockResolvedValue();
		command('open-media').checkCallback!(false);
		expect(open).toHaveBeenCalledWith(undefined, { mode: 'media', todo: false });
		f.plugin.settings.mediaEnabled = false;
		expect(command('open-media').checkCallback!(true)).toBe(false);
		expect(command('add-media').checkCallback!(true)).toBe(false);
	});

	it('书影音总览和分类页的顶栏主按钮是「采集书影音」，页内不再重复；作品页是「打开原笔记」', async () => {
		const f = await setup();
		const page = (kind: 'book' | null, path: string | null) => render(Planner, {
			props: { plugin: f.plugin, view: {} as never, initial: TODAY, initialMode: 'media', initialMedia: { kind, path }, onDate: vi.fn() },
		}).body;
		for (const body of [page(null, null), page('book', null)]) {
			expect(body).toMatch(/class="lp-top-btn is-primary"[^>]*aria-label="采集书影音"/);
			expect(body.match(/<span[^>]*>采集书影音<\/span>/g)).toHaveLength(1);
		}
		const detail = page('book', '书影音/书/云梯上的小镇.md');
		expect(detail).not.toContain('采集书影音');
		expect(detail).toContain('aria-label="打开原笔记"');
	});
});

describe('旅行：期间上的入口', () => {
	beforeEach(() => { vi.spyOn(features, 'TRAVEL_AVAILABLE', 'get').mockReturnValue(true); });
	it('地图钉在周八格、时间轴、月视图随开关显隐', async () => {
		const f = await setup();
		for (const style of ['grid', 'timeline'] as const) {
			f.plugin.settings.weekStyle = style;
			f.plugin.settings.travelEnabled = true;
			expect(html(f, 'week'), style).toContain('lp-tr-jump');
			f.plugin.settings.travelEnabled = false;
			expect(html(f, 'week'), style).not.toContain('lp-tr-jump');
			expect(html(f, 'week'), style).toContain(SPAN);
		}
		expect(html(f, 'month')).not.toContain('lp-tr-jump');
		f.plugin.settings.travelEnabled = true;
		expect(html(f, 'month')).toContain('lp-tr-jump');
	});

	it('期间右键菜单：已关联和未关联的几项都收起，其他项不变', async () => {
		const f = await setup();
		const TRAVEL = ['打开旅行', '新建旅行', '关联旅行…'];
		const linked = menuTitles(f);
		expect(linked).toContain('打开旅行');
		f.plugin.settings.travelEnabled = false;
		expect(menuTitles(f)).toEqual(linked.filter((x) => !TRAVEL.includes(x)));
		f.plugin.settings.travelEnabled = true;
		f.plugin.settings.travelFolder = '别处';
		expect(menuTitles(f)).toEqual(expect.arrayContaining(['新建旅行', '关联旅行…']));
		f.plugin.settings.travelEnabled = false;
		expect(menuTitles(f).filter((x) => TRAVEL.includes(x))).toEqual([]);
	});
});

describe('书影音：封面章和补全', () => {
	it.each(['week', 'month', 'year'] as const)('%s 视图的封面章随总开关停用，关着时不扫库', async (mode) => {
		const f = await setup();
		expect(f.plugin.settings.mediaPosters).toBe(true);
		expect(html(f, mode)).toContain('lp-md-poster');
		f.plugin.settings.mediaEnabled = false;
		f.plugin.media.invalidate();
		const finishedOn = vi.spyOn(f.plugin.media, 'finishedOn'), finishedIn = vi.spyOn(f.plugin.media, 'finishedIn');
		expect(html(f, mode)).not.toContain('lp-md-poster');
		expect(finishedOn).not.toHaveBeenCalled();
		expect(finishedIn).not.toHaveBeenCalled();
		const scan = vi.spyOn(f.app.vault, 'getMarkdownFiles');
		expect(f.plugin.media.list()).toEqual([]);
		expect(scan).not.toHaveBeenCalled();
		f.plugin.settings.mediaEnabled = true;
		expect(f.plugin.media.list().map((i) => i.title)).toEqual(['云梯上的小镇']);
	});

	it('编辑器「《」和手账内「[[」都不再给出作品', async () => {
		const f = await setup();
		const suggest = new MediaTitleSuggest(f.app, f.plugin);
		const trigger = () => suggest.onTrigger({ line: 0, ch: 3 }, { getLine: () => '读《置' } as never, null);
		const linked = () => withMedia(f.plugin, [], '云梯').map((i) => i.kind);
		expect(trigger()).toMatchObject({ query: '置' });
		expect(linked()).toEqual(['media']);
		f.plugin.settings.mediaEnabled = false;
		expect(trigger()).toBeNull();
		expect(linked()).toEqual([]);
	});
});

describe('设置页', () => {
	beforeEach(() => { vi.spyOn(features, 'TRAVEL_AVAILABLE', 'get').mockReturnValue(true); });
	const POSTERS = '日历上显示读完的书影音', CLIPPER = '书影音剪藏模板';

	it('常规页有「功能模块」两个开关，双语齐全', async () => {
		const f = await setup();
		expect(rows(f, 'general')).toEqual(expect.arrayContaining(['功能模块', '旅行手账', '书影音手账']));
		const group = () => (f.tab.getSettingDefinitions() as Def[]).find((g) => g.heading === t('功能模块'))!;
		expect(group().items!.map((i) => i.control)).toEqual([{ type: 'toggle', key: 'travelEnabled' }, { type: 'toggle', key: 'mediaEnabled' }]);
		setLang('en');
		expect(group().heading).toBe('Modules');
		expect(JSON.stringify(group())).not.toMatch(/[\u3400-\u9fff]/);
	});

	it('从属项联动：只关一个留另一个，两个都关整组不留空壳', async () => {
		const f = await setup();
		expect(rows(f, 'storage')).toEqual(expect.arrayContaining(['旅行与书影音', '旅行放在', '书影音放在']));
		expect(rows(f, 'look')).toContain(POSTERS);
		expect(rows(f, 'connect')).toContain(CLIPPER);

		await f.tab.setControlValue('travelEnabled', false);
		expect(rows(f, 'storage')).toEqual(expect.arrayContaining(['书影音', '书影音放在']));
		expect(rows(f, 'storage').filter((x) => x?.includes('旅行'))).toEqual([]);
		expect(rows(f, 'look')).toContain(POSTERS);

		await f.tab.setControlValue('mediaEnabled', false);
		expect(rows(f, 'storage').filter((x) => /旅行|书影音/.test(x ?? ''))).toEqual([]);
		expect(rows(f, 'look')).not.toContain(POSTERS);
		expect(rows(f, 'connect')).not.toContain(CLIPPER);
		expect(rows(f, 'connect')).toContain('其他连接');

		await f.tab.setControlValue('travelEnabled', true);
		expect(rows(f, 'storage')).toEqual(expect.arrayContaining(['旅行', '旅行放在']));
		expect(rows(f, 'storage').filter((x) => x?.includes('书影音'))).toEqual([]);
	});
});

describe('1.5.0 关闭旅行，保留书影音和用户数据', () => {
	const path = '旅行/2026-12 东京行.md';
	const hidden = /旅行|lp-tr-jump|lp-travel|\btrips?\b|travel/i;

	it.each(['zh', 'en'] as const)('%s：原来开着也不注册、展示或导出，旧布局回到同一天的周视图', async (lang) => {
		const f = await setup({ travelEnabled: true });
		setLang(lang);
		const { view, labels } = await openView(f, { mode: 'travel', trip: path });
		expect(labels()).toEqual(['Todo', t('书影音')]);
		expect(view.getState()).toEqual({ date: TODAY, mode: 'week' });
		expect(view.getExportContext()).toMatchObject({ mode: 'week', trip: null });
		const ids = vi.mocked(f.plugin.addCommand).mock.calls.map(([cmd]) => cmd.id);
		expect(ids).not.toContain('open-travel');
		expect(ids).toEqual(expect.arrayContaining(['open-stickers', 'open-media', 'add-media']));
		expect(JSON.stringify(f.tab.getSettingDefinitions())).not.toMatch(hidden);
		expect(rows(f, 'general')).toContain(t('书影音手账'));
		expect(rows(f, 'storage')).toEqual(expect.arrayContaining([t('书影音'), t('书影音放在')]));
		await f.tab.setControlValue('mediaEnabled', false);
		expect(rows(f, 'storage')).not.toContain(t('书影音'));
		await f.tab.setControlValue('mediaEnabled', true);
		expect(menuTitles(f)).toContain(t('删除'));
		expect(menuTitles(f).join(' ')).not.toMatch(hidden);
		f.plugin.settings.travelFolder = 'Elsewhere';
		expect(menuTitles(f).join(' ')).not.toMatch(hidden);
		f.plugin.settings.travelFolder = '旅行';
		for (const mode of ['week', 'month', 'year', 'stickers', 'travel'] as const) {
			expect(html(f, mode), mode).not.toMatch(hidden);
		}
		f.plugin.settings.weekStyle = 'timeline';
		expect(html(f, 'week')).not.toMatch(hidden);
		expect(html(f, 'week')).toContain(SPAN);
		expect(render(Today, { props: { plugin: f.plugin } }).body).not.toMatch(hidden);
		const page = { kind: 'travel' as const, date: TODAY, tripPath: path };
		const modal = new ExportModal(f.plugin, { mode: 'travel', trip: path, scope: page, date: TODAY });
		modal.onOpen();
		expect(modal.buildScope().kind).toBe('week');
		const options = (modal.contentEl as unknown as MockElement).querySelectorAll('option');
		expect(options.map(o => o.value)).toContain('week');
		expect(options.map(o => o.value)).not.toContain('travel');
		expect(() => pagesFor(page)).toThrow('EMPTY_EXPORT');
		expect(await preloadPageData(f.plugin, page)).toEqual({});
		expect(render(ExportStage, { props: { plugin: f.plugin, page } }).body).not.toMatch(hidden);
		view.show({ mode: 'media' });
		expect(view.getState().mode).toBe('media');
		expect(new ExportModal(f.plugin, { mode: 'media', media: { kind: null, path: null } }).buildScope().kind).toBe('media');
	});

	it.each([true, false])('保留 travelEnabled=%s、目录与拼贴，期间改名不读写关联笔记', async (travelEnabled) => {
		const old = { travelEnabled, travelFolder: '旅行', travelLayouts: { [path]: { 'a.png': { x: .1, y: .3, w: .6 } } } };
		const f = await setup(old);
		const original = f.contents.get(path);
		const folder = vi.spyOn(f.app.vault, 'getAbstractFileByPath');
		const rename = vi.spyOn(trips, 'renameTripPeriod');
		expect(trips.inTravelFolder(f.plugin, path)).toBe(false);
		expect(trips.tripFiles(f.plugin)).toEqual([]);
		expect(await trips.loadTrips(f.plugin)).toEqual([]);
		expect(await trips.createTrip(f.plugin, { name: SPAN, start: TODAY, end: TODAY })).toBeNull();
		expect(await f.plugin.actions.renameSpan(SPAN, '假期', [TODAY])).toBe(true);
		expect(rename).not.toHaveBeenCalled();
		expect(f.contents.get(TODAY + '.md')).toContain('假期');
		expect(f.contents.get(path)).toBe(original);
		expect(folder).not.toHaveBeenCalledWith('旅行');
		expect(f.cachedRead.mock.calls.map(([file]) => file.path)).not.toContain(path);
		await f.plugin.saveSettings();
		expect((f.plugin as unknown as Plugin).data).toMatchObject(old);
		vi.spyOn(features, 'TRAVEL_AVAILABLE', 'get').mockReturnValue(true);
		expect(trips.tripFiles(f.plugin).map(file => file.path)).toEqual(travelEnabled ? [path] : []);
	});

	it.each([true, false])('文件事件不读旅行正文，也不维护旅行缓存，原设置 %s', async (travelEnabled) => {
		const f = await setup({ travelEnabled });
		const file = f.rawApp.vault.getMarkdownFiles().find(note => note.path === path)!;
		const concerns = vi.spyOn(trips, 'inTravelFolder');
		const forget = vi.spyOn(trips, 'forgetTrip');
		const created = vi.spyOn(f.plugin.index, 'onCreated');
		f.cachedRead.mockClear();
		(f.plugin as unknown as { watchVault(): void }).watchVault();
		const event = (on: typeof f.rawApp.vault.on, key: string) => on.mock.calls.find(([name]) => name === key)![1];
		event(f.rawApp.vault.on, 'create')(file);
		event(f.rawApp.metadataCache.on, 'changed')(file, f.contents.get(path), f.cache(file));
		event(f.rawApp.vault.on, 'rename')(file, '旅行/原名.md');
		await Promise.resolve();
		event(f.rawApp.vault.on, 'delete')(file);
		expect(created).not.toHaveBeenCalled();
		expect(f.cachedRead.mock.calls.map(([note]) => note.path)).not.toContain(path);
		expect(concerns).not.toHaveBeenCalled();
		expect(forget).not.toHaveBeenCalled();
	});

	it('1.4.1 设置版本 13 升级，旧日记、项目和普通文件夹里的待办仍能打开，原文逐字保留', async () => {
		const old = { version: 13, weekStart: 0, weekStyle: 'timeline', dailyMode: 'independent', dailyFolder: '',
			weeklyFolder: '我的周记', monthlyFolder: '我的月记', projectFolder: '项目', inboxExclude: [], todoSplit: 58 };
		const notes = {
			'2026-12-09.md': '## 待办\r\n- [ ] 归还图书\r\n## 快速笔记\r\n- 10:15 读到第三章\r\n',
			'项目/示例.md': '---\ntype: project\n---\n- [ ] 整理书目 📅 2026-12-09\n',
			'旅行/清单.md': '- [ ] 预约参观 📅 2026-12-09\n',
		};
		const f = await setup(old, notes);
		expect(f.plugin.settings).toMatchObject(old);
		expect(f.plugin.settings.linkOverdueSince).toBe(TODAY);
		const { view } = await openView(f, { mode: 'week' });
		expect(view.getState().date).toBe(TODAY);
		f.plugin.settings.weekStyle = 'grid';
		const body = html(f, 'week');
		for (const title of ['归还图书', '整理书目', '预约参观']) expect(body).toContain(title);
		for (const [file, text] of Object.entries(notes)) expect(f.contents.get(file)).toBe(text);
	});
});
