import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { showToast } from '../src/data/toast';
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

describe.each(['weekly', 'monthly'] as const)('%s 自定义模板', (kind) => {
	const date = '2027-01-01'; // 2026 年 ISO 第 53 周
	function fixture() {
		const h = setup();
		h.settings.weeklyFormat = 'GGGG/[W]WW[$&]';
		h.settings.monthlyFormat = 'YYYY/[M]MM[$&]';
		const path = h.index.periodicPath(kind, date);
		const template = `Templates/${kind}.md`;
		h.settings[`${kind}Template`] = kind === 'weekly' ? ' Templates/weekly ' : template;
		const open = () => kind === 'weekly' ? h.actions.openWeekly(date) : h.actions.openMonthly(date);
		return { ...h, path, template, open };
	}
	it('新建时替换变量，保留原模板、换行和其他占位符；重开时不再读取模板', async () => {
		const h = fixture();
		const source = '---\r\ntitle: "{{ TITLE }}"\r\n---\r\n{{date}} {{ date:YYYY-MM }} {{week}} {{year}} {{month}}\r\n{{unknown}} {{week:other}}\r\n';
		h.add(h.template, source);
		await h.index.build();
		h.cachedRead.mockClear();
		await Promise.all([h.open(), h.open()]);
		const title = kind === 'weekly' ? 'W53$&' : 'M01$&';
		expect(h.contents.get(h.path)).toBe(`---\r\ntitle: "${title}"\r\n---\r\n2027-01-01 2027-01 53 2027 01\r\n{{unknown}} {{week:other}}\r\n`);
		expect(h.contents.get(h.template)).toBe(source);
		expect(h.cachedRead.mock.calls.filter(([file]) => file.path === h.template)).toHaveLength(1);
	});
	it('仅在实际写入时补对应标题，撤销保留模板结构', async () => {
		const h = fixture();
		const source = '# 回顾\r\n我自己的段落\r\n';
		h.add(h.template, source);
		await h.open();
		expect(h.contents.get(h.path)).toBe(source);
		expect(await h.actions.addPeriodicEntry(kind, date, '一件事')).toBe(true);
		const heading = kind === 'weekly' ? h.settings.focusHeading : h.settings.goalsHeading;
		const row = kind === 'weekly' ? '- 一件事' : '- [ ] 一件事';
		expect(h.contents.get(h.path)).toBe(`${source}\r\n${heading}\r\n\r\n${row}\r\n\r\n`);
		const undo = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		expect(undo).toBeTypeOf('function');
		await undo!();
		expect(h.contents.get(h.path)).toBe(source);
		expect(h.contents.get(h.template)).toBe(source);
	});
	it('直接添加首条重点或目标也用模板，新建和写入一次撤销', async () => {
		const h = fixture();
		h.add(h.template, '# {{title}}\n');
		expect(await h.actions.addPeriodicEntry(kind, date, '一件事')).toBe(true);
		const content = h.contents.get(h.path)!;
		expect(content).toMatch(/^# (W53|M01)\$&\n/);
		expect(content).toContain(kind === 'weekly' ? '- 一件事' : '- [ ] 一件事');
		const undo = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		expect(undo).toBeTypeOf('function');
		await undo!();
		expect([...h.contents.entries()]).toEqual([[h.template, '# {{title}}\n']]);
	});
	it('模板已删除时新建仍用默认内容，重开已有笔记保留手写内容', async () => {
		const h = fixture();
		await h.open();
		expect(h.contents.get(h.path)).toBe(kind === 'weekly' ? '## 本周重点\n\n' : '## 本月目标\n\n1. \n\n## 月度总结\n\n');
		const before = '## 我的计划\r\n{{date}}\r\n';
		h.contents.set(h.path, before);
		await h.open();
		h.add(h.template, '新的模板');
		await h.open();
		expect(h.contents.get(h.path)).toBe(before);
	});
	it('选择空白文件时保留空模板', async () => {
		const h = fixture();
		h.add(h.template, '');
		await h.open();
		expect(h.contents.get(h.path)).toBe('');
	});
	it('文件在读取途中消失时沿用默认内容', async () => {
		const h = fixture();
		const file = h.add(h.template, '模板');
		await h.index.build();
		h.cachedRead.mockImplementationOnce(async (target) => {
			expect(target.path).toBe(file.path);
			await h.rawApp.fileManager.trashFile(file);
			throw new Error('File no longer exists');
		});
		await h.open();
		expect(h.contents.has(h.template)).toBe(false);
		expect(h.contents.get(h.path)).toBe(kind === 'weekly' ? '## 本周重点\n\n' : '## 本月目标\n\n1. \n\n## 月度总结\n\n');
	});
});

describe('周记月记目录兜底', () => {
	it('总文件夹内使用各自的周记和月记模板，并合并模板标签与默认标签', async () => {
		const h = setup('en');
		h.settings.folderLayout = 'shared';
		h.settings.sharedFolder = 'Personal/Planner';
		h.settings.monthFolderFormat = 'YYYY-MM';
		const date = '2027-01-01';
		for (const kind of ['weekly', 'monthly'] as const) {
			const template = `Templates/${kind}.md`;
			h.settings[`${kind}Template`] = template;
			h.settings[`${kind}NoteTags`] = kind;
			h.add(template, `---\ntags: [template]\n---\n# ${kind} {{title}}\n{{date}}\n`);
		}
		await h.index.build();
		await h.actions.openWeekly(date);
		await h.actions.openMonthly(date);
		expect(h.contents.get('Personal/Planner/2026-12/2026-W53/2026-W53.md')).toBe(
			'---\ntags: ["template","weekly"]\n---\n# weekly 2026-W53\n2027-01-01\n');
		expect(h.contents.get('Personal/Planner/2027-01/2027-01.md')).toBe(
			'---\ntags: ["template","monthly"]\n---\n# monthly 2027-01\n2027-01-01\n');
	});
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
		expect(h.contents.get(month.monthlyPath)).toBe(`${h.settings.goalsHeading}\n\n1. \n\n${h.settings.monthlySummaryHeading}\n\n`);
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
		expect(h.contents.get(week.weeklyPath)).toBe('已有周记\r\n');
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
