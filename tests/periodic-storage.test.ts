import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { initialSettings } from '../src/settings/defaults';
import { setLang, type Lang } from '../src/i18n';
import { weekModel } from '../src/stores/week';
import { monthModel } from '../src/stores/month';
import { vaultHarness } from './support/obsidian';

beforeEach(() => { setLang('zh'); vi.clearAllMocks(); });

function setup(lang: Lang = 'zh') {
	setLang(lang);
	const h = vaultHarness();
	const settings = initialSettings(lang, false);
	settings.folderLayout = 'flat'; // 本组保留旧版空目录回退规则。
	settings.weeklyFolder = '';
	settings.monthlyFolder = '';
	const index = new TaskIndex(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings);
	const plugin = { app: h.app, settings, index, showLunar: () => false } as LexDaysPlugin;
	return { ...h, settings, index, actions, plugin };
}

describe('周记月记目录兜底', () => {
	it.each(['zh', 'en'] as const)('空周记月记目录跟随日记目录，%s 读写路径一致', async (lang) => {
		const h = setup(lang);
		h.settings.dailyFolder = '40-复盘/日记';
		await h.index.build();
		const week = weekModel(h.plugin, '2026-12-01');
		const month = monthModel(h.plugin, '2026-12-01');
		expect(week.weeklyPath).toBe('40-复盘/日记/2026-W49.md');
		expect(month.monthlyPath).toBe('40-复盘/日记/2026-12.md');
		await h.actions.openWeekly(week.mid);
		await h.actions.openMonthly(month.first);
		expect(h.contents.get(week.weeklyPath)).toBe(`${h.settings.focusHeading}\n\n`);
		expect(h.contents.get(month.monthlyPath)).toContain(h.settings.monthlySummaryHeading);
		expect([...h.contents.keys()]).toEqual([week.weeklyPath, month.monthlyPath]);
	});
	it.each(['zh', 'en'] as const)('日记也在根目录时用 %s 默认周记月记目录', async (lang) => {
		const h = setup(lang);
		h.settings.dailyFolder = '';
		await h.index.build();
		const week = weekModel(h.plugin, '2026-12-01');
		const month = monthModel(h.plugin, '2026-12-01');
		expect(week.weeklyPath).toBe(`${lang === 'zh' ? '周记' : 'Weekly'}/2026-W49.md`);
		expect(month.monthlyPath).toBe(`${lang === 'zh' ? '月记' : 'Monthly'}/2026-12.md`);
		await h.actions.openWeekly(week.mid);
		await h.actions.openMonthly(month.first);
		expect([...h.contents.keys()]).toEqual([week.weeklyPath, month.monthlyPath]);
	});
	it('显式配置优先，重复打开保留原笔记正文', async () => {
		const h = setup();
		h.settings.dailyFolder = '40-复盘/日记';
		h.settings.weeklyFolder = '40-复盘';
		h.settings.monthlyFolder = '40-复盘';
		await h.index.build();
		const week = weekModel(h.plugin, '2026-12-01');
		const month = monthModel(h.plugin, '2026-12-01');
		expect(week.weeklyPath).toBe('40-复盘/2026-W49.md');
		expect(month.monthlyPath).toBe('40-复盘/2026-12.md');
		h.add(week.weeklyPath, '已有周记\r\n');
		h.add(month.monthlyPath, '已有月记\r\n');
		await h.actions.openWeekly(week.mid);
		await h.actions.openMonthly(month.first);
		expect(h.contents.get(week.weeklyPath)).toBe(`已有周记\r\n\r\n${h.settings.focusHeading}\r\n\r\n`);
		expect(h.contents.get(month.monthlyPath)).toBe('已有月记\r\n');
		expect(h.contents.size).toBe(2);
		expect(h.openFile.mock.calls.map(([file]) => (file as { path: string }).path)).toEqual([week.weeklyPath, month.monthlyPath]);
	});
	it('跟随当前核心日记目录，打开前同步核心设置变化', async () => {
		const h = setup();
		h.settings.dailyMode = 'core';
		h.settings.dailyFolder = '未生效的独立目录';
		h.core.enabled = true;
		h.core.instance = { options: { folder: '40-复盘/日记' } };
		await h.index.build();
		const week = weekModel(h.plugin, '2026-12-01');
		const month = monthModel(h.plugin, '2026-12-01');
		expect(week.weeklyPath).toBe('40-复盘/日记/2026-W49.md');
		expect(month.monthlyPath).toBe('40-复盘/日记/2026-12.md');
		h.core.instance.options.folder = '新日记';
		await h.actions.openWeekly(week.mid);
		await h.actions.openMonthly(month.first);
		expect(weekModel(h.plugin, '2026-12-01').weeklyPath).toBe('新日记/2026-W49.md');
		expect(monthModel(h.plugin, '2026-12-01').monthlyPath).toBe('新日记/2026-12.md');
		expect([...h.contents.keys()]).toEqual(['新日记/2026-W49.md', '新日记/2026-12.md']);
	});
	it.each(['zh', 'en'] as const)('核心日记在根目录时也用 %s 默认目录，不改动旧根目录笔记', async (lang) => {
		const h = setup(lang);
		h.settings.dailyMode = 'core';
		h.core.enabled = true;
		h.core.instance = { options: { folder: '' } };
		h.add('2026-W49.md', '原根目录周记\n');
		h.add('2026-12.md', '原根目录月记\n');
		await h.index.build();
		const week = weekModel(h.plugin, '2026-12-01');
		const month = monthModel(h.plugin, '2026-12-01');
		await h.actions.openWeekly(week.mid);
		await h.actions.openMonthly(month.first);
		expect(week.weeklyPath).toBe(`${lang === 'zh' ? '周记' : 'Weekly'}/2026-W49.md`);
		expect(month.monthlyPath).toBe(`${lang === 'zh' ? '月记' : 'Monthly'}/2026-12.md`);
		expect(h.contents.has(week.weeklyPath)).toBe(true);
		expect(h.contents.has(month.monthlyPath)).toBe(true);
		expect(h.contents.get('2026-W49.md')).toBe('原根目录周记\n');
		expect(h.contents.get('2026-12.md')).toBe('原根目录月记\n');
	});
	it.each(['', '  ', '/', '.'])('目录值 %j 规范化为空后仍跟随日记目录，并保留自定义命名', async (folder) => {
		const h = setup();
		h.settings.dailyFolder = '40-复盘/日记';
		h.settings.weeklyFolder = folder;
		h.settings.monthlyFolder = folder;
		h.settings.weeklyFormat = 'GGGG/[周]WW';
		h.settings.monthlyFormat = 'YYYY/[月]MM';
		await h.actions.openWeekly('2026-12-01');
		await h.actions.openMonthly('2026-12-01');
		expect([...h.contents.keys()]).toEqual(['40-复盘/日记/2026/周49.md', '40-复盘/日记/2026/月12.md']);
	});
	it('切换语言后重新解析未配置的兜底目录，已有文件和显式设置不变', async () => {
		const h = setup();
		h.settings.dailyFolder = '';
		await h.actions.openWeekly('2026-12-01');
		h.settings.monthlyFolder = '40-复盘';
		setLang('en');
		await h.index.refreshStorageSettings();
		expect(weekModel(h.plugin, '2026-12-01').weeklyPath).toBe('Weekly/2026-W49.md');
		expect(monthModel(h.plugin, '2026-12-01').monthlyPath).toBe('40-复盘/2026-12.md');
		expect([...h.contents.keys()]).toEqual(['周记/2026-W49.md']);
		expect(h.settings.weeklyFolder).toBe('');
		expect(h.settings.monthlyFolder).toBe('40-复盘');
	});
});
