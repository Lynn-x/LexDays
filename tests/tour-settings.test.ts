import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest } from 'obsidian';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/views/TodayView', () => ({ TODAY_VIEW: 'today', TodayView: class {} }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: {} }));
vi.mock('../src/data/toast', () => ({ hideToast: vi.fn() }));

import LexDaysPlugin from '../src/main';
import { DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION } from '../src/settings/defaults';
import { TOUR_STEPS, TOUR_VERSION, TOUR_WELCOME, shouldWelcome } from '../src/tour/steps';
import { TourRunner } from '../src/tour/runner';
import { createTourHost } from '../src/tour/plugin';
import { setLang, t } from '../src/i18n';
import { Platform, Plugin, vaultHarness } from './support/obsidian';
import { tourGroup } from '../src/settings/general';
import { LexDaysSettingTab } from '../src/settings/tab';
import { todayYmd, weekDays } from '../src/domain/dates';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';

beforeEach(() => {
	vi.clearAllMocks(); setLang('zh'); Platform.isMobile = false;
	vi.stubGlobal('activeDocument', {});
	vi.stubGlobal('window', { setInterval: vi.fn(() => 1) });
});
afterEach(() => { Platform.isMobile = false; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup(raw: Record<string, unknown> | null = null) {
	const h = vaultHarness(); const plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
	(plugin as unknown as Plugin).data = raw;
	return { ...h, plugin };
}

describe('新手引导设置、迁移和首装入口', () => {
	it('读取较新设置版本时保留存储路径且不自动写回降版', async () => {
		const raw = { ...DEFAULT_SETTINGS, version: SETTINGS_VERSION + 1,
			weeklyFolder: '历史周记', folderLayout: 'flat', overdueSince: '2026-11-01',
			futureOption: { enabled: true } };
		const original = structuredClone(raw);
		const h = setup(raw);
		const save = vi.spyOn(h.plugin, 'saveData');
		await h.plugin.loadSettings();
		expect(h.plugin.settings.weeklyFolder).toBe('历史周记');
		expect(h.plugin.settings.folderLayout).toBe('flat');
		expect(save).not.toHaveBeenCalled();
		expect(raw).toEqual(original);
	});
	it.each(['zh', 'en'] as const)('%s 首装未看过，旧安装补缺视为看过；升级不修改原对象', (lang) => {
		expect(SETTINGS_VERSION).toBe(13); expect(initialSettings(lang, false).tourSeen).toBe(0);
		expect(DEFAULT_SETTINGS.tourSeen).toBe(TOUR_VERSION);
		const old = { version: 8, weekStyle: 'timeline', dailyFolder: '保留目录' };
		expect(migrateSettings(old)).toMatchObject({ version: SETTINGS_VERSION, tourSeen: TOUR_VERSION, weekStyle: 'timeline', dailyFolder: '保留目录' });
		expect(old).toEqual({ version: 8, weekStyle: 'timeline', dailyFolder: '保留目录' });
	});
	it.each([undefined, null, -1, 0.5, Infinity, NaN, '0', {}, true])('非法 tourSeen=%s 清洗为当前版本', (tourSeen) => {
		expect(migrateSettings({ version: 9, tourSeen }).tourSeen).toBe(TOUR_VERSION);
	});
	it.each([0, 1, 2])('有效 tourSeen=%s 同步与升级均保留', (tourSeen) => {
		expect(migrateSettings({ version: 8, tourSeen }).tourSeen).toBe(tourSeen);
	});
	it.each([
		[true, false, 0, true], [true, true, 0, false], [false, false, 0, false], [true, false, 1, false],
	])('自动欢迎只限首次桌面且未回应（first=%s mobile=%s seen=%s）', (first, mobile, seen, expected) => {
		expect(shouldWelcome(first, mobile, seen)).toBe(expected);
	});
	it.each([false, true])('实际 onload 手机=%s 首装欢迎门禁，命令仍可手动触发', async (mobile) => {
		Platform.isMobile = mobile;
		const h = setup(); vi.spyOn(h.plugin, 'openToday').mockResolvedValue(); vi.spyOn(h.plugin, 'openPlanner').mockResolvedValue();
		const welcome = vi.spyOn(TourRunner.prototype, 'showWelcome');
		const start = vi.spyOn(TourRunner.prototype, 'start').mockResolvedValue();
		await h.plugin.onload(); for (const cb of h.layoutCallbacks) await cb();
		expect(h.plugin.settings.tourSeen).toBe(0);
		expect(welcome).toHaveBeenCalledTimes(mobile ? 0 : 1);
		expect(h.plugin.openToday).toHaveBeenCalledWith(!mobile);
		if (mobile) expect(h.plugin.openPlanner).not.toHaveBeenCalled();
		else {
			expect(h.plugin.openPlanner).toHaveBeenCalledExactlyOnceWith(undefined, { mode: 'week', weekStyle: 'grid' });
			expect(vi.mocked(h.plugin.openPlanner).mock.invocationCallOrder[0]).toBeLessThan(welcome.mock.invocationCallOrder[0]!);
		}
		const commands = vi.mocked(h.plugin.addCommand).mock.calls as unknown as [{ id: string; name: string; callback: () => void }][];
		const command = commands.find(([cmd]) => cmd.id === 'start-tour')![0];
		expect(command.name).toBe('新手引导'); command.callback(); expect(start).toHaveBeenCalledOnce();
	});
	it('旧安装即使已有 tourSeen=0 也不自动弹；卸载销毁 runner', async () => {
		const h = setup({ version: 8, overdueSince: '2026-11-28', tourSeen: 0 });
		vi.spyOn(h.plugin, 'openToday').mockResolvedValue(); const welcome = vi.spyOn(TourRunner.prototype, 'showWelcome');
		const destroy = vi.spyOn(TourRunner.prototype, 'destroy');
		await h.plugin.onload(); for (const cb of h.layoutCallbacks) await cb(); expect(welcome).not.toHaveBeenCalled();
		vi.stubGlobal('activeDocument', { querySelectorAll: () => [] }); h.plugin.onunload(); expect(destroy).toHaveBeenCalledOnce();
	});
	it.each(['start', 'dismiss'] as const)('桌面首装在欢迎卡 %s 之前双开，回应欢迎卡不影响已经打开的两个视图', async (response) => {
		const h = setup();
		const today = vi.spyOn(h.plugin, 'openToday').mockResolvedValue(), planner = vi.spyOn(h.plugin, 'openPlanner').mockResolvedValue();
		const start = vi.spyOn(TourRunner.prototype, 'start').mockResolvedValue(), stop = vi.spyOn(TourRunner.prototype, 'stop').mockImplementation(() => {});
		const welcome = vi.spyOn(TourRunner.prototype, 'showWelcome').mockImplementation(function (this: TourRunner) {
			expect(today).toHaveBeenCalledWith(true);
			expect(planner).toHaveBeenCalledWith(undefined, { mode: 'week', weekStyle: 'grid' });
			if (response === 'start') this.callbacks.onStart(); else this.callbacks.onDismiss();
		});
		await h.plugin.onload(); for (const callback of h.layoutCallbacks) await callback();
		expect(welcome).toHaveBeenCalledOnce(); expect(response === 'start' ? start : stop).toHaveBeenCalledOnce();
		expect(today).toHaveBeenCalledOnce(); expect(planner).toHaveBeenCalledOnce();
	});
	it('常规页签最后一组先关闭设置再开始；中英文入口文案准确', async () => {
		const h = setup(); await h.plugin.loadSettings();
		h.plugin.index = new TaskIndex(h.app, () => h.plugin.settings);
		h.plugin.projects = new Projects(h.app);
		const sequence: string[] = [];
		vi.spyOn(h.plugin, 'closeSettings').mockImplementation(() => { sequence.push('close'); });
		vi.spyOn(h.plugin, 'startTour').mockImplementation(async () => { sequence.push('start'); });
		const definitions = new LexDaysSettingTab(h.app, h.plugin).getSettingDefinitions();
		const at = definitions.findIndex((item) => 'items' in item && (item.items as { name?: string }[] | undefined)?.some((row) => row.name === '新手引导'));
		expect(at).toBe(definitions.findIndex((item) => 'heading' in item && item.heading === '今日侧栏') + 1);
		const button = { setButtonText: vi.fn().mockReturnThis(), onClick: vi.fn() };
		const item = (tourGroup(h.plugin) as unknown as { items: { render: (setting: unknown) => void }[] }).items[0]!;
		item.render({ addButton: (fn: (value: typeof button) => void) => fn(button) });
		button.onClick.mock.calls[0]![0](); expect(sequence).toEqual(['close', 'start']);
		expect(t('新手引导', undefined, 'command')).toBe('新手引导'); setLang('en');
		expect(t('新手引导', undefined, 'command')).toBe('Take the tour'); expect(t('新手引导')).toBe('Tour');
		for (const step of TOUR_STEPS) for (const copy of [step, step.touch]) if (copy) {
			expect(t(copy.title)).not.toBe(copy.title);
			for (const group of copy.groups) for (const text of [...(group.heading ? [group.heading] : []), ...group.items]) expect(t(text)).not.toBe(text);
		}
		for (const word of ['开始', '以后再说', '上一步', '下一步', '跳过', '完成', TOUR_WELCOME.title, TOUR_WELCOME.body, '可以开始用了']) expect(t(word)).not.toBe(word);
	});
});

type Step = typeof TOUR_STEPS[number];
describe('Obsidian 宿主接缝', () => {
	const [NOTES, TASK, SUMMARY, MOOD, SHARE, FOCUS, TODAY_CELL, SPAN, STYLE, TIMELINE, MONTH, FIVE] = Array.from({ length: 12 }, (_, i) => TOUR_STEPS[i]!) as [Step, Step, Step, Step, Step, Step, Step, Step, Step, Step, Step, Step];
	async function hostSetup() {
		const h = setup(); await h.plugin.loadSettings();
		h.plugin.index = new TaskIndex(h.app, () => h.plugin.settings);
		const show = vi.fn(), collapse = vi.fn();
		const today = todayYmd();
		const week = weekDays(today, h.plugin.settings.weekStart);
		const marks: Record<string, { dataset: { date?: string } }[]> = {
			share: [{ dataset: {} }],
			'week-focus': [{ dataset: {} }],
			'day-cell': [...week].reverse().map((date) => ({ dataset: { date } })),
			'week-style': [{ dataset: {} }],
			'timeline-body': week.map((date) => ({ dataset: { date } })),
			'view-mode': [{ dataset: {} }],
			'five-day': [{ dataset: { date: today } }],
		};
		const key = (selector: string) => /data-lp-tour="([^"]+)"/.exec(selector)?.[1] ?? '';
		const querySelectorAll = vi.fn((selector: string) => marks[key(selector)] ?? []);
		const side: Record<string, { dataset: object }[]> = { notes: [{ dataset: {} }], composer: [{ dataset: {} }], 'today-summary': [{ dataset: {} }], 'today-tasks': [{ dataset: {} }] };
		const sidebarQuery = vi.fn((selector: string) => side[key(selector)] ?? []);
		const previewComposer = vi.fn();
		const views: Record<string, unknown> = { planner: { show, contentEl: { querySelectorAll } }, today: { previewComposer, contentEl: { querySelectorAll: sidebarQuery } } };
		Object.assign(h.app.workspace, { getLeavesOfType: (type: string) => [{ view: views[type] }], rightSplit: { collapse }, offref: vi.fn() });
		vi.spyOn(h.plugin, 'openPlanner').mockResolvedValue(); vi.spyOn(h.plugin, 'openToday').mockResolvedValue();
		const host = createTourHost(h.plugin);
		return { ...h, host, show, collapse, marks, today, week, querySelectorAll, sidebarQuery, side, previewComposer };
	}
	it('八格五步、时间轴一步用临时样式，月和五年各进自己的视图；结束还原默认视图与今天且不保存样式', async () => {
		const h = await hostSetup(); h.plugin.settings.defaultView = 'five';
		for (const step of [SHARE, FOCUS, TODAY_CELL, SPAN, STYLE]) {
			await h.host.enter(step, () => true); expect(h.show).toHaveBeenLastCalledWith({ date: h.today, mode: 'week', weekStyle: 'grid' });
		}
		await h.host.enter(TIMELINE, () => true); expect(h.show).toHaveBeenLastCalledWith({ date: h.today, mode: 'week', weekStyle: 'timeline' });
		await h.host.enter(MONTH, () => true); expect(h.show).toHaveBeenLastCalledWith({ date: h.today, mode: 'month', weekStyle: null });
		await h.host.enter(FIVE, () => true); expect(h.show).toHaveBeenLastCalledWith({ date: h.today, mode: 'five', weekStyle: null });
		h.plugin.settings.defaultView = 'month';
		h.host.restore(); expect(h.show).toHaveBeenLastCalledWith({ date: h.today, mode: 'month', weekStyle: null });
		expect(h.plugin.settings.weekStyle).toBe('grid');
	});
	it('侧栏四步打开侧栏，电脑上同时把八格摆出来（结果也落在今天那格）；洞是结果那块加输入框；结果那块关掉时只剩输入框，输入框没有才算这步没有', async () => {
		const h = await hostSetup();
		for (const step of [NOTES, TASK, SUMMARY, MOOD]) await h.host.enter(step, () => true);
		expect(h.plugin.openToday).toHaveBeenCalledWith(true); expect(h.plugin.openPlanner).toHaveBeenCalledTimes(4);
		expect(h.show).toHaveBeenCalledTimes(4); expect(h.show).toHaveBeenLastCalledWith({ date: h.today, mode: 'week', weekStyle: 'grid' });
		const cell = h.marks['day-cell']!.find((el) => el.dataset.date === h.today);
		for (const step of [NOTES, TASK, SUMMARY, MOOD]) expect(h.host.extras(step)).toEqual([cell]);
		for (const step of [SHARE, TODAY_CELL, FIVE]) expect(h.host.extras(step)).toEqual([]);
		h.querySelectorAll.mockClear();
		const composer = h.side.composer![0];
		expect(h.host.find(NOTES)).toEqual([h.side.notes![0], composer]);
		expect(h.host.find(TASK)).toEqual([h.side['today-tasks']![0], composer]);
		expect(h.host.find(SUMMARY)).toEqual([h.side['today-summary']![0], composer]);
		expect(h.host.find(MOOD)).toEqual([h.side.notes![0], composer]);
		h.side.notes = []; h.side['today-tasks'] = [];
		expect(h.host.find(NOTES)).toEqual([composer]); expect(h.host.find(TASK)).toEqual([composer]);
		h.side.composer = [];
		expect(h.host.find(SUMMARY)).toEqual([]);
		expect(h.querySelectorAll).not.toHaveBeenCalled();
	});
	it('手机上侧栏四步只看侧栏：不开手账、不另开洞', async () => {
		Platform.isMobile = true; const h = await hostSetup();
		for (const step of [NOTES, TASK, SUMMARY, MOOD]) { await h.host.enter(step, () => true); expect(h.host.extras(step)).toEqual([]); }
		expect(h.plugin.openPlanner).not.toHaveBeenCalled(); expect(h.show).not.toHaveBeenCalled(); expect(h.plugin.openToday).toHaveBeenCalledTimes(4);
	});
	it('演示每一拍只换输入框的样子和内存里的示例：落下前少那一条，落下后补上；打字那几拍不重复换示例；全程不建文件、不读正文、不写', async () => {
		const h = await hostSetup(); await h.plugin.index.build();
		const spies = [vi.spyOn(h.rawApp.vault, 'create'), vi.spyOn(h.rawApp.vault, 'process'), vi.spyOn(h.rawApp.vault, 'createFolder'), vi.spyOn(h.rawApp.fileManager, 'processFrontMatter'), vi.spyOn(h.rawApp.fileManager, 'trashFile')];
		const reads = h.cachedRead.mock.calls.length, files = new Map(h.contents);
		const updated = vi.fn(); h.plugin.index.on('updated', updated);
		const idx = h.plugin.index, day = h.today;
		const counts = () => [idx.memosOn(day).length, idx.tasksOn(day).length, (idx.dayInfo(day)?.summary ?? '').split('\n').filter(Boolean).length, idx.dayInfo(day)?.mood];
		h.host.sandbox(true); expect(counts()).toEqual([2, 1, 2, 5]); expect(updated).toHaveBeenCalledTimes(1);
		const cases = [[NOTES, [1, 1, 2, 5]], [TASK, [2, 0, 2, 5]], [SUMMARY, [2, 1, 1, 5]], [MOOD, [1, 1, 2, undefined]]] as const;
		for (const [step, pending] of cases) {
			await h.host.enter(step, () => true); expect(counts()).toEqual([2, 1, 2, 5]);
			const before = updated.mock.calls.length, text = step.compose!.text;
			h.host.live(step, { stage: 'ready', typed: 0 }); expect(counts()).toEqual(pending); expect(h.previewComposer).toHaveBeenLastCalledWith({ mode: 'memo', text: '' });
			h.host.live(step, { stage: 'press', typed: 0 });
			for (let i = 1; i <= 3; i++) { h.host.live(step, { stage: 'type', typed: i }); expect(h.previewComposer.mock.lastCall![0]).toMatchObject({ mode: step.compose!.mode, text: text.slice(0, i) }); }
			h.host.live(step, { stage: 'enter', typed: 3 }); expect(h.previewComposer.mock.lastCall![0]).toMatchObject({ text, press: 'send' });
			expect(counts()).toEqual(pending); expect(updated).toHaveBeenCalledTimes(before + 1);
			h.host.live(step, { stage: 'landed', typed: 0 }); expect(counts()).toEqual([2, 1, 2, 5]); expect(updated).toHaveBeenCalledTimes(before + 2);
			expect(h.previewComposer.mock.lastCall![0]).toMatchObject({ text: '' });
			h.host.live(step, { stage: 'ready', typed: 0 }); expect(counts()).toEqual(pending);
		}
		// 演示停在半路就换到手账步骤：示例补回完整的一份
		await h.host.enter(SHARE, () => true); expect(counts()).toEqual([2, 1, 2, 5]);
		h.host.live(TASK, { stage: 'ready', typed: 0 }); expect(counts()).toEqual([2, 0, 2, 5]);
		// 停在半路退出：回到用户自己的库，再进来又是完整的
		h.host.sandbox(false); expect(idx.sandboxed).toBe(false); expect(idx.memosOn(day)).toEqual([]); expect(idx.tasksOn(day)).toEqual([]);
		h.host.live(TASK, { stage: 'ready', typed: 0 }); expect(idx.sandboxed).toBe(false);
		h.host.sandbox(true); expect(counts()).toEqual([2, 1, 2, 5]); h.host.sandbox(false);
		for (const spy of spies) expect(spy).not.toHaveBeenCalled();
		expect(h.cachedRead.mock.calls).toHaveLength(reads); expect(h.contents).toEqual(files); expect(h.rawApp.vault.getMarkdownFiles()).toHaveLength(files.size);
	});
	it('落点：侧栏结果那块和周视图今天那格里各找刚新增的那一条，心情那步找行首的表情；色带找各色段，五年找有贴纸的年份格', async () => {
		const h = await hostSetup();
		const row = (text: string, mood?: object) => ({ textContent: text, querySelector: (sel: string) => (sel === '.lp-memo-mood' ? mood ?? null : null), ownerDocument: {} });
		const area = (rows: object[]) => ({ dataset: {} as { date?: string }, querySelectorAll: (sel: string) => (sel.includes('.lp-tl-item') ? rows : []) });
		const icon = { ownerDocument: {} }, sideRow = row('14:30晚上回家记得顺路拿快递'), cellRow = row('14:30晚上回家记得顺路拿快递'), moodRow = row('09:15早上顺路买了热拿铁，今天天气真好', icon);
		h.side.notes = [area([moodRow, sideRow])];
		const cell = Object.assign(area([cellRow]), { dataset: { date: h.today } });
		h.marks['day-cell'] = [cell];
		expect(h.host.spots(NOTES)).toEqual([sideRow, cellRow]);
		expect(h.host.spots(MOOD)).toEqual([icon]);
		h.side['today-tasks'] = [area([])];
		expect(h.host.spots(TASK)).toEqual([]); expect(h.host.spots(TODAY_CELL)).toEqual([]);
		const segs = [{}, {}, {}];
		h.marks.share = [{ dataset: {}, querySelectorAll: () => segs } as never];
		expect(h.host.spots(SHARE)).toEqual(segs);
		const year = (sticker: boolean) => ({ querySelector: () => (sticker ? {} : null) });
		const years = [year(false), year(true), year(true), year(false)];
		h.marks['five-day'] = [{ dataset: { date: h.today }, querySelectorAll: () => years } as never];
		expect(h.host.spots(FIVE)).toEqual([years[1], years[2]]);
	});
	it('侧栏四步把输入框摆成那一步的动作；进手账步骤、退出沙盒都恢复输入框；英文界面摆英文', async () => {
		const h = await hostSetup();
		// 进这一步先摆成定格的样子（动作和结果都在），到位后才开始播
		await h.host.enter(NOTES, () => true); expect(h.previewComposer).toHaveBeenLastCalledWith({ mode: 'memo', text: '晚上回家记得顺路拿快递', press: 'send' });
		await h.host.enter(TASK, () => true); expect(h.previewComposer).toHaveBeenLastCalledWith({ mode: 'task', text: '整理本周计划', press: 'mode' });
		await h.host.enter(SUMMARY, () => true); expect(h.previewComposer).toHaveBeenLastCalledWith({ mode: 'summary', text: '上午把方案初稿写完了', press: 'mode' });
		await h.host.enter(MOOD, () => true); expect(h.previewComposer).toHaveBeenLastCalledWith({ mode: 'memo', text: '早上顺路买了热拿铁，今天天气真好', mood: 5, press: 'mood' });
		await h.host.enter(SHARE, () => true); expect(h.previewComposer).toHaveBeenLastCalledWith(null);
		h.previewComposer.mockClear(); await h.host.enter(TASK, () => false); expect(h.previewComposer).not.toHaveBeenCalled();
		h.host.sandbox(true); expect(h.previewComposer).not.toHaveBeenCalled();
		h.host.sandbox(false); expect(h.previewComposer).toHaveBeenLastCalledWith(null);
		setLang('en'); await h.host.enter(TASK, () => true); expect(h.previewComposer).toHaveBeenLastCalledWith({ mode: 'task', text: 'Plan the week', press: 'mode' });
	});
	it('标记只在视图容器内查询：今天这格和时间轴只取今天，期间取这周前三天，其余取第一个', async () => {
		const h = await hostSetup();
		const cell = (date: string) => h.marks['day-cell']!.find((el) => el.dataset.date === date);
		expect(h.host.find(SHARE)).toEqual(h.marks.share);
		expect(h.host.find(FOCUS)).toEqual(h.marks['week-focus']);
		expect(h.host.find(TODAY_CELL)).toEqual([cell(h.today)]);
		expect(h.host.find(SPAN)).toEqual(h.week.slice(0, 3).map(cell));
		expect(h.host.find(STYLE)).toEqual(h.marks['week-style']);
		expect(h.host.find(TIMELINE)).toEqual([h.marks['timeline-body']!.find((el) => el.dataset.date === h.today)]);
		expect(h.host.find(MONTH)).toEqual(h.marks['view-mode']);
		expect(h.host.find(FIVE)).toEqual(h.marks['five-day']);
		h.marks['day-cell'] = h.marks['day-cell']!.filter((el) => el.dataset.date !== h.week[1]); h.marks.share = [];
		expect(h.host.find(SPAN)).toEqual([]); expect(h.host.find(SHARE)).toEqual([]);
		expect(h.sidebarQuery).not.toHaveBeenCalled();
	});
	it('手机进手账步骤先收抽屉；失效的进入动作不再调用 show', async () => {
		Platform.isMobile = true; const h = await hostSetup();
		await h.host.enter(TODAY_CELL, () => true); expect(h.collapse).toHaveBeenCalledOnce();
		h.show.mockClear(); let current = true;
		vi.mocked(h.plugin.openPlanner).mockImplementation(async () => { current = false; });
		await h.host.enter(TODAY_CELL, () => current); expect(h.show).not.toHaveBeenCalled();
	});
	it('沙盒开关落到索引：开＝示例进内存，关＝丢掉；全程不建文件、不读正文', async () => {
		const h = await hostSetup(); await h.plugin.index.build();
		const reads = h.cachedRead.mock.calls.length, files = h.rawApp.vault.getMarkdownFiles().length;
		h.host.sandbox(true);
		expect(h.plugin.index.sandboxed).toBe(true); expect(h.plugin.index.memosOn(h.today)).toHaveLength(2);
		h.host.sandbox(false);
		expect(h.plugin.index.sandboxed).toBe(false); expect(h.plugin.index.memosOn(h.today)).toEqual([]);
		expect(h.cachedRead.mock.calls).toHaveLength(reads); expect(h.rawApp.vault.getMarkdownFiles()).toHaveLength(files);
	});
});
