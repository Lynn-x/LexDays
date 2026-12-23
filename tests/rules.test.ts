import { describe, expect, it } from 'vitest';
import { isOverdue, taskDate } from '../src/domain/rules';
import { habitNote, habitsForDay, toggleInList, type Habit } from '../src/domain/habit';
import { DEFAULT_SETTINGS, migrateSettings, SETTINGS_VERSION } from '../src/settings/defaults';
import { defaultCategories } from '../src/domain/category';

describe('在哪天显示、算不算过期', () => {
	it('写了 📅 按 📅；日记里没写按日记日期；别处没写是无日期', () => {
		expect(taskDate('2026-12-01', true, '2026-11-26')).toBe('2026-12-01');
		expect(taskDate(undefined, true, '2026-11-26')).toBe('2026-11-26');
		expect(taskDate(undefined, false, undefined)).toBeUndefined();
	});
	it('过期：早于今天、还开着、不早于起算日', () => {
		const since = '2026-11-01';
		expect(isOverdue({ date: '2026-11-20', status: ' ' }, '2026-11-26', since)).toBe(true);
		expect(isOverdue({ date: '2026-11-26', status: ' ' }, '2026-11-26', since)).toBe(false);
		expect(isOverdue({ date: '2026-11-20', status: 'x' }, '2026-11-26', since)).toBe(false);
		expect(isOverdue({ date: '2026-10-20', status: ' ' }, '2026-11-26', since)).toBe(false);
		expect(isOverdue({ date: undefined, status: ' ' }, '2026-11-26', since)).toBe(false);
	});
});

describe('习惯', () => {
	const h = (o: Partial<Habit>): Habit => ({ name: 'a', path: 'a.md', frequency: '每天', sidebar: true, tags: [], ...o });
	it('只列起止日期之内、显示在侧栏的；工作日的周末不列', () => {
		const list = [h({ name: '在内' }), h({ name: '没开始', start: '2026-12-01' }), h({ name: '已结束', end: '2026-11-01' }),
			h({ name: '不在侧栏', sidebar: false }), h({ name: '工作日', frequency: '工作日' })];
		expect(habitsForDay(list, '2026-11-26').map((x) => x.name)).toEqual(['在内', '工作日']);
		expect(habitsForDay(list, '2026-11-28').map((x) => x.name)).toEqual(['在内']);
	});
	it('打卡加减', () => {
		expect(toggleInList(['复盘'], '练琴')).toEqual(['复盘', '练琴']);
		expect(toggleInList(['复盘', '练琴'], '复盘')).toEqual(['练琴']);
		expect(toggleInList(null, '复盘')).toEqual(['复盘']);
		expect(toggleInList('复盘', '复盘')).toEqual([]);
	});
	it('习惯笔记的属性', () => {
		expect(habitNote({ frequency: '每天', start: '2026-11-26', end: '', sidebar: true }))
			.toBe('---\n频率: 每天\n开始: 2026-11-26\n结束: \n显示在侧栏: true\n---\n');
	});
});

describe('设置升级', () => {
	const colors = { categories: defaultCategories('zh'), colorPalette: 'theme', scheduleStyle: 'highlighter', mediaShelfStyle: 'vellum', todoSplit: 62, showCategoryDotLabel: false, inboxExclude: ['习惯'], inboxHidden: [], tourSeen: DEFAULT_SETTINGS.tourSeen,
		openOnStartup: false, folderLayout: 'flat', monthFolderFormat: 'YYYY年MM月', projectWidgets: DEFAULT_SETTINGS.projectWidgets, caldav: DEFAULT_SETTINGS.caldav, stickers: DEFAULT_SETTINGS.stickers, travelLayouts: DEFAULT_SETTINGS.travelLayouts,
		sharedFolder: 'LexDays', habitsInSharedFolder: false, sharedHabitFolderName: '习惯', previousSharedFolders: [], previousHabitFolders: [] };
	it('第 1 版存下的外观四项（都是旧默认值）去掉，用新的默认全开', () => {
		const out = migrateSettings({ language: 'en', paper: false, weekendColor: false, accentRed: false, scriptWords: false, scriptFont: 'herr' });
		expect(out).toEqual({ language: 'en', scriptFont: 'herr', version: SETTINGS_VERSION, blocks: { inbox: true, stickers: true }, ...colors, categories: defaultCategories('en'), monthFolderFormat: 'YYYY-MM', sharedHabitFolderName: 'Habits' });
		const merged = { ...DEFAULT_SETTINGS, ...out };
		expect([merged.weekendColor, merged.accentRed, merged.scriptWords, merged.fold]).toEqual([true, true, true, false]);
	});
	it('第 2 版的「纸页」去掉（改成默认关的中缝折痕），用户关掉的别的保留', () => {
		expect(migrateSettings({ version: 2, paper: true, accentRed: false })).toEqual({ version: SETTINGS_VERSION, accentRed: false, blocks: { inbox: true, stickers: true }, ...colors });
	});
	it('第 4、5 版：去掉晚上收尾；心情挪到输入框，侧栏不再有「心情」那块', () => {
		expect(migrateSettings({ version: 3, eveningStart: '18:00', wrappedUp: '2026-11-26', blocks: { todo: true, evening: false } }))
			.toEqual({ version: SETTINGS_VERSION, blocks: { todo: true, inbox: true, stickers: true }, ...colors });
		expect(migrateSettings({ version: 4, blocks: { todo: true, mood: true } })).toEqual({ version: SETTINGS_VERSION, blocks: { todo: true, inbox: true, stickers: true }, ...colors });
	});
	it('第 3 版的折痕原样保留', () => {
		expect(migrateSettings({ version: 3, fold: true })).toEqual({ version: SETTINGS_VERSION, fold: true, blocks: { inbox: true, stickers: true }, ...colors });
	});
});
