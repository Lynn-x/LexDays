import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { showToast } from '../src/data/toast';
import { mismatchWeeklyPath } from '../src/domain/weeklyPath';
import { initialSettings } from '../src/settings/defaults';
import { loadMonthlyGoals } from '../src/stores/month';
import { loadWeeklyNote, weekModel } from '../src/stores/week';
import { setLang } from '../src/i18n';
import { vaultHarness } from './support/obsidian';

beforeEach(() => { vi.clearAllMocks(); setLang('zh'); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

function fixture() {
	const h = vaultHarness(), settings = initialSettings('zh', false);
	settings.folderLayout = 'flat'; settings.weeklyFolder = '周记'; settings.monthlyFolder = '月记';
	const index = new TaskIndex(h.app, () => settings), actions = new Actions(h.app, index, () => settings);
	const plugin = { app: h.app, index, actions, settings, showLunar: () => false } as LexDaysPlugin;
	return { ...h, index, actions, settings, plugin };
}

describe('周记路径错位：纯路径匹配', () => {
	it.each(['2026-W50', '2026-w50', '2026-50', '2026年第50周', '周记 2026-W50 回顾'])('识别当周明确命名 %s 及子目录', (name) => {
		expect(mismatchWeeklyPath([`其他/深层/${name}.md`], '周记/2026-W50.md', '2026-12-09')).toBe(`其他/深层/${name}.md`);
	});
	it.each(['2026-12-09', '2026-05-09', '2026-50-01', '2025-W50', '2026-W49', '2026-W500', '2026-W50x', 'x2026-W50', '12026-W50', '2026-W50.txt', 'W50', '本周重点'])('不误匹配 %s', (name) => {
		expect(mismatchWeeklyPath([`日记/${name}${name.endsWith('.txt') ? '' : '.md'}`], '周记/2026-W50.md', '2026-12-09')).toBeNull();
	});
	it('忽略期望路径自身；同名最优，再按目录接近度/深度/路径稳定排序', () => {
		const expected = '复盘/周记/2026-W50.md';
		const paths = ['其他/2026-50.md', '其他/2026年第50周.md', '归档/2026-W50.md', '复盘/旧/2026-W50.md', expected];
		expect(mismatchWeeklyPath(paths, expected, '2026-12-09')).toBe('复盘/旧/2026-W50.md');
		expect(mismatchWeeklyPath([...paths].reverse(), expected, '2026-12-09')).toBe('复盘/旧/2026-W50.md');
		expect(mismatchWeeklyPath([expected], expected, '2026-12-09')).toBeNull();
	});
	it('跨年按 ISO 年周判断，支持一位周数的宽容命名', () => {
		expect(mismatchWeeklyPath(['旧/2026-W53.md', '旧/2027-W01.md'], '周记/自定义.md', '2027-01-01')).toBe('旧/2026-W53.md');
		expect(mismatchWeeklyPath(['旧/2027-w1.md'], '周记/2027-W01.md', '2027-01-04')).toBe('旧/2027-w1.md');
	});
});

describe('周 Store 状态与只读范围', () => {
	it('无周记无错位，路径/存在字段与同步模型一致，探测不读候选正文也不写文件', async () => {
		const h = fixture(); h.add('无关.md', '正文'); await h.index.build(); h.cachedRead.mockClear();
		const process = vi.spyOn(h.rawApp.vault, 'process'), create = vi.spyOn(h.rawApp.vault, 'create');
		const state = await loadWeeklyNote(h.plugin, '2026-12-09');
		expect(state).toEqual({ expectedWeeklyPath: '周记/2026-W50.md', weeklyNoteExists: false, mismatchWeeklyPath: null, focusEntries: [] });
		expect(weekModel(h.plugin, '2026-12-09')).toMatchObject({ expectedWeeklyPath: state.expectedWeeklyPath, weeklyNoteExists: false });
		expect(h.cachedRead).not.toHaveBeenCalled(); expect(process).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
	});
	it.each([null, '## 本周重点\n', '## 其他\n内容\n'])('缺失/空章节下返回候选（已有正文=%j），只读取期望文件', async (content) => {
		const h = fixture(); if (content !== null) h.add('周记/2026-W50.md', content);
		h.add('自建/子目录/2026-w50.md', '手写周记'); h.add('日记/2026-12-09.md', '日记');
		await h.index.build(); h.cachedRead.mockClear();
		const before = new Map(h.contents), state = await loadWeeklyNote(h.plugin, '2026-12-09');
		expect(state).toMatchObject({ weeklyNoteExists: content !== null, mismatchWeeklyPath: '自建/子目录/2026-w50.md', focusEntries: [] });
		expect(h.cachedRead.mock.calls.map(([file]) => file.path)).toEqual(content === null ? [] : ['周记/2026-W50.md']);
		expect(h.contents).toEqual(before);
	});
	it('期望文件有有效普通段落时不提示错位，不枚举额外文件', async () => {
		const h = fixture(); h.add('周记/2026-W50.md', '## 本周重点\n手写重点\n'); h.add('旧/2026-W50.md', '旧周记');
		await h.index.build(); h.cachedRead.mockClear(); const list = vi.spyOn(h.rawApp.vault, 'getMarkdownFiles');
		expect(await loadWeeklyNote(h.plugin, '2026-12-09')).toMatchObject({ weeklyNoteExists: true, mismatchWeeklyPath: null, focusEntries: [{ line: 1, raw: '手写重点', text: '手写重点', checked: false }] });
		expect(list).not.toHaveBeenCalled(); expect(h.cachedRead).toHaveBeenCalledTimes(1);
	});
	it.each([0, 1] as const)('视图周起始日=%s，与 weekModel 中间日共用周记归属', async (weekStart) => {
		const h = fixture(); h.settings.weekStart = weekStart; await h.index.build();
		expect((await loadWeeklyNote(h.plugin, '2027-01-03')).expectedWeeklyPath).toBe(weekModel(h.plugin, '2027-01-03').weeklyPath);
	});
	it('自定义命名、设置变化后同步路径，支持嵌套存储', async () => {
		const h = fixture(); await h.index.build(); h.settings.weeklyFolder = '回顾/每周'; h.settings.weeklyFormat = 'GGGG/[W]WW';
		expect((await loadWeeklyNote(h.plugin, '2026-12-09')).expectedWeeklyPath).toBe('回顾/每周/2026/W50.md');
		h.settings.folderLayout = 'nested';
		expect((await loadWeeklyNote(h.plugin, '2026-12-09')).expectedWeeklyPath).toBe('日记/2026年12月/2026-W50/2026/W50.md');
	});
	it('月目标 Store 返回完整普通段落和 checkbox 原行快照', async () => {
		const h = fixture(); h.add('月记/2026-12.md', '## 本月目标\n手写目标\n- [x] 已勾目标\n'); await h.index.build();
		expect(await loadMonthlyGoals(h.plugin, '2026-12-09')).toEqual([
			{ line: 1, raw: '手写目标', text: '手写目标', checked: false, checkbox: false },
			{ line: 2, raw: '- [x] 已勾目标', text: '已勾目标', checked: true, checkbox: true },
		]);
	});
	it('沙盒不泄漏真实重点和候选路径，不读周记或月记正文', async () => {
		const h = fixture(); h.add('周记/2026-W50.md', '## 本周重点\n真实重点\n'); h.add('旧/2026-W50.md', '旧周记');
		await h.index.build(); h.index.enterSandbox([]); h.cachedRead.mockClear();
		expect(await loadWeeklyNote(h.plugin, '2026-12-09')).toMatchObject({ focusEntries: [], mismatchWeeklyPath: null });
		expect(await loadMonthlyGoals(h.plugin, '2026-12-09')).toEqual([]); expect(h.cachedRead).not.toHaveBeenCalled();
	});
});

describe('周记统一打开与章节定位动作', () => {
	async function undo() {
		const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1]; expect(callback).toBeTypeOf('function'); await callback!();
	}
	it.each(['zh', 'en'] as const)('%s 新建默认结构并定位章节下，重复打开不重复创建或加标题且不重复弹提示，新建提示准确并可撤销', async (language) => {
		const h = fixture(); setLang(language); await h.index.build(); await h.actions.openWeekly('2026-12-09');
		expect(showToast).toHaveBeenCalledExactlyOnceWith(language === 'zh' ? '已新建周记' : 'Created weekly note', expect.any(Function));
		await h.actions.openWeekly('2026-12-09');
		expect(showToast).toHaveBeenCalledTimes(1);
		expect(h.contents.get('周记/2026-W50.md')).toBe('## 本周重点\n\n'); expect(h.contents.size).toBe(1);
		expect(h.openFile).toHaveBeenLastCalledWith(expect.objectContaining({ path: '周记/2026-W50.md' }), { active: true, eState: { line: 1, ch: 0, focus: true } });
		await undo(); expect(h.contents.size).toBe(0);
	});
	it.each(['zh', 'en'] as const)('%s 已有文件缺章节只在末尾追加，保留 CRLF 前缀，不误报新建且补标题可撤销', async (language) => {
		const h = fixture(), before = '---\r\ntype: 周记\r\n---\r\n手写周记内容\r\n## 回顾\r\n保留正文\r\n';
		setLang(language);
		h.add('周记/2026-W50.md', before); await h.index.build(); await h.actions.openWeekly('2026-12-09');
		expect(showToast).toHaveBeenCalledExactlyOnceWith(language === 'zh' ? '已记下' : 'Saved', expect.any(Function));
		expect(showToast).not.toHaveBeenCalledWith(language === 'zh' ? '已新建周记' : 'Created weekly note', expect.anything());
		expect(h.contents.get('周记/2026-W50.md')).toBe(`${before}\r\n## 本周重点\r\n\r\n`);
		expect(h.openFile).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ eState: { line: 8, ch: 0, focus: true } }));
		await undo(); expect(h.contents.get('周记/2026-W50.md')).toBe(before);
	});
	it('已有真实标题精准定位，不认注释或代码内伪标题，不改正文', async () => {
		const h = fixture(), before = '<!--\n## 本周重点\n-->\n```\n## 本周重点\n```\n## 本周重点\n手写\n';
		h.add('周记/2026-W50.md', before); await h.index.build(); await h.actions.openWeekly('2026-12-09');
		expect(h.contents.get('周记/2026-W50.md')).toBe(before);
		expect(showToast).not.toHaveBeenCalled();
		expect(h.openFile).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ eState: { line: 7, ch: 0, focus: true } }));
	});
	it('并发打开同一篇周记只有实际创建事务提示新建，后一次只定位', async () => {
		const h = fixture(); await h.index.build();
		await Promise.all([h.actions.openWeekly('2026-12-09'), h.actions.openWeekly('2026-12-09')]);
		expect(showToast).toHaveBeenCalledExactlyOnceWith('已新建周记', expect.any(Function));
		expect(h.contents.size).toBe(1); expect(h.openFile).toHaveBeenCalledTimes(2);
	});
	it('打开前刷新当前配置；错位文件只提示不移动、不覆盖', async () => {
		const h = fixture(); h.add('旧/2026-W50.md', '旧手写'); await h.index.build(); h.settings.weeklyFolder = '新周记';
		await h.actions.openWeekly('2026-12-09'); expect(h.contents.get('旧/2026-W50.md')).toBe('旧手写');
		expect(h.contents.get('新周记/2026-W50.md')).toBe('## 本周重点\n\n');
	});
	it.each(['## 本周重点', '## 本周重点\n## 回顾\n保留正文\n'])('标题后没有可写行时只补一行并将光标放在章节下：%s', async (before) => {
		const h = fixture(); h.add('周记/2026-W50.md', before); await h.index.build(); await h.actions.openWeekly('2026-12-09');
		expect(h.contents.get('周记/2026-W50.md')).toBe(before === '## 本周重点' ? before + '\n' : before.replace('重点\n', '重点\n\n'));
		expect(h.openFile).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ eState: { line: 1, ch: 0, focus: true } }));
	});
	it('未闭合结构无法安全补标题时不改原文、不打开错误位置', async () => {
		const h = fixture(), before = '<!--\n未闭合注释'; h.add('周记/2026-W50.md', before); await h.index.build();
		await h.actions.openWeekly('2026-12-09'); expect(h.contents.get('周记/2026-W50.md')).toBe(before); expect(h.openFile).not.toHaveBeenCalled();
	});
	it('沙盒内不新建也不打开真实笔记', async () => {
		const h = fixture(); await h.index.build(); h.index.enterSandbox([]); await h.actions.openWeekly('2026-12-09');
		expect(h.contents.size).toBe(0); expect(h.openFile).not.toHaveBeenCalled();
	});
});
