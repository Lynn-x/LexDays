import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { dailyDateOf, dailyNotePaths, dailyNoteSettings, periodicNotePaths } from '../src/data/dailyNotes';
import { TaskIndex } from '../src/data/index';
import { showToast } from '../src/data/toast';
import { DEFAULT_SETTINGS, initialSettings, migrateSettings, type FolderLayout } from '../src/settings/defaults';
import { addDays } from '../src/domain/dates';
import { setLang, type Lang } from '../src/i18n';
import { fiveModel } from '../src/stores/five';
import { monthModel } from '../src/stores/month';
import { weekModel } from '../src/stores/week';
import { vaultHarness } from './support/obsidian';

beforeEach(() => { setLang('zh'); vi.clearAllMocks(); });

function setup(lang: Lang = 'zh', layout: FolderLayout = 'nested') {
	setLang(lang);
	const h = vaultHarness();
	const settings = initialSettings(lang, false);
	settings.folderLayout = layout;
	const index = new TaskIndex(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings);
	const plugin = { app: h.app, settings, index, showLunar: () => false } as LexDaysPlugin;
	const create = vi.spyOn(h.rawApp.vault, 'create');
	const createFolder = vi.spyOn(h.rawApp.vault, 'createFolder');
	return { ...h, settings, index, actions, plugin, create, createFolder };
}

describe('嵌套路径与 ISO 周归属', () => {
	it.each(['zh', 'en'] as const)('%s 日记、周记和月记位置与视图读取相同，9 月补零', async (lang) => {
		const h = setup(lang);
		await h.index.build();
		const root = lang === 'zh' ? '日记/2026年09月' : 'Daily/2026-09';
		const daily = `${root}/2026-W37/2026-09-07.md`;
		const weekly = `${root}/2026-W37/2026-W37.md`;
		const monthly = `${root}/2026-09.md`;
		expect(h.index.dailyWritePath('2026-09-07')).toBe(daily);
		expect(weekModel(h.plugin, '2026-09-07').weeklyPath).toBe(weekly);
		expect(monthModel(h.plugin, '2026-09-07').monthlyPath).toBe(monthly);
		await h.actions.addTask('2026-09-07', '写入');
		await h.actions.openWeekly('2026-09-07');
		await h.actions.openMonthly('2026-09-07');
		expect([...h.contents.keys()]).toEqual([daily, weekly, monthly]);
		expect(h.index.tasksOn('2026-09-07')[0]).toMatchObject({ path: daily, isDaily: true });
		expect(h.contents.get(weekly)).toBe(`${h.settings.focusHeading}\n\n`);
		expect(h.contents.get(monthly)).toContain(h.settings.monthlySummaryHeading);
	});
	it.each([
		['2026-08-31', '2026年09月', '2026-W36'],
		['2026-09-28', '2026年10月', '2026-W40'],
		['2025-12-29', '2026年01月', '2026-W01'],
		['2026-12-28', '2026年12月', '2026-W53'],
		['2027-01-04', '2027年01月', '2027-W01'],
	])('从 %s 起整周 7 天与周记统一归入 %s/%s', (monday, month, week) => {
		const h = setup();
		for (let i = 0; i < 7; i++) {
			const date = addDays(monday, i);
			const cfg = dailyNoteSettings(h.app, h.settings);
			const path = `日记/${month}/${week}/${date}.md`;
			expect(dailyNotePaths(date, cfg)[0]).toBe(path);
			expect(dailyDateOf(path, cfg)).toBe(date);
			expect(periodicNotePaths('weekly', date, h.settings, cfg)[0]).toBe(`日记/${month}/${week}/${week}.md`);
		}
	});
	it('月记使用本月目录，不随月初所在 ISO 周跑到上个月；周日开头不改变存储归属', () => {
		const h = setup(); h.settings.weekStart = 0;
		expect(h.index.periodicPath('monthly', '2027-01-01')).toBe('日记/2027年01月/2027-01.md');
		expect(h.index.periodicPath('weekly', '2027-01-01')).toBe('日记/2026年12月/2026-W53/2026-W53.md');
		expect(h.index.dailyWritePath('2027-01-01')).toBe('日记/2026年12月/2026-W53/2027-01-01.md');
	});
	it('核心日记目录与自定义日期格式复用，嵌套层级不会破坏格式中的子目录', async () => {
		const h = setup(); h.settings.dailyMode = 'core';
		h.core.enabled = true; h.core.instance = { options: { folder: '日志/个人', format: 'YYYY/MM/DD' } };
		await h.actions.addTask('2026-08-31', '自定义');
		const path = '日志/个人/2026年09月/2026-W36/2026/08/31.md';
		expect(h.index.dailyPath('2026-08-31')).toBe(path);
		expect(dailyDateOf(path, h.index.dailySettings())).toBe('2026-08-31');
		expect(h.index.periodicPath('weekly', '2026-08-31')).toBe('日志/个人/2026年09月/2026-W36/2026-W36.md');
	});
	it('严格识别嵌套位置，排除错月份、错周与任意文件夹中的同名笔记', () => {
		const h = setup(); const cfg = h.index.dailySettings();
		for (const path of ['日记/2026年08月/2026-W36/2026-08-31.md', '日记/2026年09月/2026-W37/2026-08-31.md',
			'日记/备份/2026-08-31.md', '其他/2026年09月/2026-W36/2026-08-31.md', '日记/2026年09月/2026-W36/2026-02-30.md']) {
			expect(dailyDateOf(path, cfg)).toBeNull();
		}
	});
	it('切换界面语言不改变已固定的月目录命名', async () => {
		const h = setup('en');
		setLang('zh'); h.settings.language = 'zh';
		await h.index.refreshStorageSettings();
		expect(h.index.dailyWritePath('2026-09-07')).toBe('Daily/2026-09/2026-W37/2026-09-07.md');
	});
});

describe('平铺与升级默认值', () => {
	it.each(['zh', 'en'] as const)('%s 新装改用平铺时默认日记与复盘分开', async (lang) => {
		const h = setup(lang, 'flat');
		await h.actions.addTask('2026-09-07', '日记');
		await h.actions.openWeekly('2026-09-07');
		await h.actions.openMonthly('2026-09-07');
		const [daily, review] = lang === 'zh' ? ['日记', '复盘'] : ['Daily', 'Reviews'];
		expect([...h.contents.keys()]).toEqual([`${daily}/2026-09-07.md`, `${review}/2026-W37.md`, `${review}/2026-09.md`]);
	});
	it('平铺自定义目录和格式、空周月目录的旧回退均保留', async () => {
		const h = setup('zh', 'flat');
		h.settings.dailyFolder = '日志'; h.settings.dailyFormat = 'YYYY_MM_DD';
		h.settings.weeklyFolder = '回顾/周'; h.settings.weeklyFormat = 'GGGG/[W]WW';
		h.settings.monthlyFolder = '回顾/月'; h.settings.monthlyFormat = 'YYYY/MM';
		await h.actions.addTask('2026-09-07', '日记');
		await h.actions.openWeekly('2026-09-07'); await h.actions.openMonthly('2026-09-07');
		expect([...h.contents.keys()]).toEqual(['日志/2026_09_07.md', '回顾/周/2026/W37.md', '回顾/月/2026/09.md']);
		h.settings.weeklyFolder = ''; h.settings.monthlyFolder = '';
		await h.index.refreshStorageSettings();
		expect(h.index.periodicPath('weekly', '2026-09-14')).toBe('日志/2026/W38.md');
	});
	it.each(['zh', 'en'] as const)('%s 新安装嵌套；老安装补缺平铺，已有路径和标题均原样保留', (lang) => {
		expect(DEFAULT_SETTINGS.folderLayout).toBe('flat');
		expect(initialSettings(lang, false).folderLayout).toBe('nested');
		const saved = { version: 10, dailyFolder: '旧日记', weeklyFolder: '', monthlyFolder: '复盘/每月', notesHeading: '## 我记的' };
		const copy = structuredClone(saved);
		expect({ ...DEFAULT_SETTINGS, ...migrateSettings(saved, lang) }).toMatchObject({ ...saved, version: 12, folderLayout: 'flat' });
		expect(saved).toEqual(copy);
		expect(migrateSettings({ version: 11, folderLayout: 'nested' }, lang).folderLayout).toBe('nested');
		expect(migrateSettings({ folderLayout: 'invalid' }, lang).folderLayout).toBe('flat');
	});
});

describe('按需创建与旧路径兼容', () => {
	it('索引、翻周月五年视图、空白输入与模式切换均不创建目录或文件', async () => {
		const h = setup(); await h.index.build();
		weekModel(h.plugin, '2026-09-07'); monthModel(h.plugin, '2026-09-07'); fiveModel(h.plugin, '2026-09-07');
		await h.actions.addTask('2026-09-07', '  '); await h.actions.addMemo('', false);
		await h.actions.setSummary('2026-09-07', '');
		h.settings.folderLayout = 'flat'; await h.index.refreshStorageSettings();
		h.settings.folderLayout = 'nested'; await h.index.refreshStorageSettings();
		expect(h.create).not.toHaveBeenCalled(); expect(h.createFolder).not.toHaveBeenCalled();
		expect(h.contents.size).toBe(0);
	});
	it('写一个跨月周日记只创建它的父目录和文件，撤销可还原记录', async () => {
		const h = setup(); await h.actions.addTask('2026-08-31', '记录');
		const path = '日记/2026年09月/2026-W36/2026-08-31.md';
		expect([...h.contents.keys()]).toEqual([path]);
		expect(h.createFolder).toHaveBeenCalledExactlyOnceWith('日记/2026年09月/2026-W36');
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(h.contents.size).toBe(0); expect(h.index.dailyPath('2026-08-31')).toBeUndefined();
	});
	it('主动打开月记、周记或日记各只创建目标，重复打开不改正文', async () => {
		const h = setup();
		await h.actions.openMonthly('2026-09-01');
		expect([...h.contents.keys()]).toEqual(['日记/2026年09月/2026-09.md']);
		await h.actions.openWeekly('2026-08-31');
		expect(h.contents.size).toBe(2);
		await h.actions.openDaily('2026-08-31');
		expect(h.contents.size).toBe(3);
		const before = [...h.contents.entries()];
		await h.actions.openDaily('2026-08-31'); await h.actions.openWeekly('2026-08-31'); await h.actions.openMonthly('2026-09-01');
		expect([...h.contents.entries()]).toEqual(before); expect(h.create).toHaveBeenCalledTimes(3);
	});
	it.each(['nested', 'flat'] as const)('%s 模式读取另一种模式的旧日记并在原文件写回；新日期用当前模式', async (layout) => {
		const h = setup('zh', layout);
		const legacy = layout === 'nested' ? '日记/2026-09-07.md' : '日记/2026年09月/2026-W37/2026-09-07.md';
		h.add(legacy, '---\nmood: 4\n---\n## 今日总结\n已有总结\n## 快速笔记\n- 09:00 已有笔记\n## 待办\n- [ ] 已有待办');
		h.add('无关笔记.md', '保留原文');
		await h.index.build();
		expect(h.index.dailyPath('2026-09-07')).toBe(legacy);
		expect(h.index.dayInfo('2026-09-07')).toMatchObject({ mood: 4, ownSummary: '已有总结' });
		expect(h.index.memosOn('2026-09-07')[0]?.text).toBe('已有笔记');
		expect(h.index.tasksOn('2026-09-07')[0]?.isDaily).toBe(true);
		expect(h.cachedRead.mock.calls.map(([file]) => file.path)).toEqual([legacy]);
		await h.actions.addTask('2026-09-07', '追加');
		expect(h.contents.get(legacy)).toContain('- [ ] 追加');
		await h.actions.addTask('2026-09-08', '新一天');
		const target = layout === 'nested' ? '日记/2026年09月/2026-W37/2026-09-08.md' : '日记/2026-09-08.md';
		expect(h.contents.has(target)).toBe(true); expect(h.contents.size).toBe(3);
		expect(h.contents.get('无关笔记.md')).toBe('保留原文');
	});
	it.each(['nested', 'flat'] as const)('%s 模式打开另一种模式的既有周记、月记，不重复新建', async (layout) => {
		const h = setup('zh', layout);
		const week = layout === 'nested' ? '复盘/2026-W37.md' : '日记/2026年09月/2026-W37/2026-W37.md';
		const month = layout === 'nested' ? '复盘/2026-09.md' : '日记/2026年09月/2026-09.md';
		h.add(week, '已有周记\r\n'); h.add(month, '已有月记\r\n'); await h.index.build();
		expect(weekModel(h.plugin, '2026-09-07').weeklyPath).toBe(week);
		expect(monthModel(h.plugin, '2026-09-07').monthlyPath).toBe(month);
		await h.actions.openWeekly('2026-09-07'); await h.actions.openMonthly('2026-09-07');
		expect(h.openFile.mock.calls.map(([file]) => (file as { path: string }).path)).toEqual([week, month]);
		expect([...h.contents.values()]).toEqual([`已有周记\r\n\r\n${h.settings.focusHeading}\r\n\r\n`, '已有月记\r\n']);
		expect(h.create).not.toHaveBeenCalled(); expect(h.createFolder).not.toHaveBeenCalled();
	});
	it('切换模式重建索引，重复日期按当前规范确定选择，异步读取顺序不影响总结', async () => {
		const h = setup();
		const flat = h.add('日记/2026-09-07.md', '## 今日总结\n平铺总结\n## 快速笔记\n- 09:00 平铺笔记');
		const nested = h.add('日记/2026年09月/2026-W37/2026-09-07.md', '## 今日总结\n嵌套总结\n## 快速笔记\n- 10:00 嵌套笔记');
		await h.index.build();
		expect(h.index.dailyPath('2026-09-07')).toBe(nested.path);
		expect(h.index.dayInfo('2026-09-07')?.ownSummary).toBe('嵌套总结');
		expect(h.index.memosOn('2026-09-07')[0]?.text).toBe('嵌套笔记');
		h.cachedRead.mockClear(); h.settings.folderLayout = 'flat';
		await h.index.refreshStorageSettings();
		expect(h.cachedRead).toHaveBeenCalledTimes(2);
		expect(h.index.dailyPath('2026-09-07')).toBe(flat.path);
		expect(h.index.dayInfo('2026-09-07')?.ownSummary).toBe('平铺总结');
		expect(h.index.memosOn('2026-09-07')[0]?.text).toBe('平铺笔记');
		h.contents.delete(flat.path); await h.rawApp.fileManager.trashFile(flat); h.index.onDeleted(flat.path);
		expect(h.index.dailyPath('2026-09-07')).toBe(nested.path);
		expect(h.index.dayInfo('2026-09-07')?.ownSummary).toBe('嵌套总结');
		h.cachedRead.mockClear(); await h.index.refreshStorageSettings();
		expect(h.cachedRead).not.toHaveBeenCalled();
	});
	it('并发重建期间切换布局，最后采用最新模式，旧路径仍被识别', async () => {
		const h = setup(); h.add('日记/2026-09-07.md', '- [ ] 平铺');
		h.add('日记/2026年09月/2026-W37/2026-09-07.md', '- [ ] 嵌套');
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		h.cachedRead.mockImplementationOnce(async (file) => { await gate; return h.contents.get(file.path)!; });
		const first = h.index.build(); h.settings.folderLayout = 'flat'; const second = h.index.refreshStorageSettings();
		release(); await Promise.all([first, second]);
		expect(h.index.dailyPath('2026-09-07')).toBe('日记/2026-09-07.md');
		expect(h.index.tasksOn('2026-09-07').every((t) => t.isDaily)).toBe(true);
		expect(h.index.dailyWritePath('2026-09-08')).toBe('日记/2026-09-08.md');
	});
});
