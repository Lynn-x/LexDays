import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { Tx, Writer } from '../src/data/writer';
import { coreDailyNoteSettings, dailyNoteSettings, dailyDateOf } from '../src/data/dailyNotes';
import { showToast } from '../src/data/toast';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { dailySkeleton } from '../src/domain/note';
import { vaultHarness } from './support/obsidian';

beforeEach(() => { setLang('zh'); vi.clearAllMocks(); });

function setup(lang: 'zh' | 'en' = 'zh') {
	const h = vaultHarness();
	const settings = initialSettings(lang, false);
	settings.folderLayout = 'flat'; // 本组验证旧版路径与写回契约；嵌套在 nested-storage 中覆盖。
	const index = new TaskIndex(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings);
	return { ...h, settings, index, actions };
}

describe('日记存储与索引写回一致', () => {
	it.each(['zh', 'en'] as const)('空库 %s：路径整洁，默认骨架顺序不随点击顺序改变', async (lang) => {
		setLang(lang);
		const h = setup(lang);
		await h.actions.addTask('2026-11-30', 'first');
		await h.actions.addSchedule('2026-11-30', { start: '09:00', title: 'meeting' });
		await h.actions.setSummary('2026-11-30', 'summary');
		const path = `${h.settings.dailyFolder}/2026-11-30.md`;
		const content = h.contents.get(path)!;
		const headings = [h.settings.summaryHeading, h.settings.scheduleHeading, h.settings.tasksHeading, h.settings.notesHeading];
		expect(content.split('\n').filter((s) => s.startsWith('## '))).toEqual(headings);
		expect(h.index.dailyPath('2026-11-30')).toBe(path);
		expect(h.index.tasksOn('2026-11-30')[0]?.description).toBe('first');
		expect(h.index.schedulesOn('2026-11-30')[0]?.title).toBe('meeting');
		expect(h.index.dayInfo('2026-11-30')?.summary).toBe('summary');
		await h.actions.setSummary('2026-11-30', '- one\n- two\n- three');
		expect(h.index.dayInfo('2026-11-30')).toMatchObject({ summary: '- one\n- two\n- three', ownSummary: '- one\n- two\n- three' });
		expect(h.contents.get(path)!.split('\n').filter((s) => s.startsWith('## '))).toEqual(headings);
		await h.actions.setSummary('2026-11-30', 'summary');
		expect(h.contents.get(path)).toBe(content);
	});
	it('可空目录明确表示根目录；格式包含子目录时，索引同样认得', async () => {
		const h = setup();
		h.settings.dailyFolder = '';
		h.settings.dailyFormat = 'YYYY/MM/DD';
		await h.actions.addTask('2026-11-30', '根目录规则');
		expect(h.index.dailyPath('2026-11-30')).toBe('2026/11/30.md');
		expect(dailyDateOf('2026/11/30.md', h.index.dailySettings())).toBe('2026-11-30');
	});
	it('跟随启用的核心日记，独立模式不被核心配置覆盖', () => {
		const h = setup();
		h.core.enabled = true;
		h.core.instance = { options: { folder: '旧库日记', format: 'YYYY_MM_DD', template: '模板/日记' } };
		h.settings.dailyMode = 'core';
		expect(dailyNoteSettings(h.app, h.settings)).toMatchObject({ folder: '旧库日记', format: 'YYYY_MM_DD', template: '模板/日记', folderLayout: 'flat' });
		h.settings.dailyMode = 'independent';
		expect(dailyNoteSettings(h.app, h.settings).folder).toBe('日记');
		h.core.enabled = false;
		expect(coreDailyNoteSettings(h.app)).toBeNull();
		h.settings.dailyMode = 'core';
		expect(dailyNoteSettings(h.app, h.settings).folder).toBe('日记');
	});
	it('核心日记显式使用根目录时保留原路径', async () => {
		const h = setup();
		h.settings.dailyMode = 'core';
		h.core.enabled = true;
		h.core.instance = { options: { folder: '' } };
		await h.actions.addTask('2026-11-30', '根目录旧日记');
		expect(h.index.dailyPath('2026-11-30')).toBe('2026-11-30.md');
	});
	it('修改日记目录和格式后立即重建，不复用旧目录缓存路径', async () => {
		const h = setup();
		h.add('日记/2026-11-30.md', '## 待办\n- [ ] old');
		h.add('新日记/2026_11_30.md', '## 待办\n- [ ] new');
		await h.index.build();
		h.settings.dailyFolder = '新日记';
		h.settings.dailyFormat = 'YYYY_MM_DD';
		await h.index.refreshStorageSettings();
		await h.actions.addTask('2026-11-30', 'added');
		expect(h.index.dailyPath('2026-11-30')).toBe('新日记/2026_11_30.md');
		expect(h.index.tasksOn('2026-11-30').map((t) => t.description)).toEqual(['new', 'added']);
		expect(h.contents.get('日记/2026-11-30.md')).toBe('## 待办\n- [ ] old');
	});
	it('核心插件配置变化后，写回前同步索引；未保存 LexDays 设置也一致', async () => {
		const h = setup();
		h.settings.dailyMode = 'core';
		h.core.enabled = true;
		h.core.instance = { options: { folder: 'A' } };
		h.add('A/2026-11-30.md', '## 待办\n- [ ] a');
		await h.index.build();
		h.core.instance.options.folder = 'B';
		await h.actions.addTask('2026-11-30', 'b');
		expect(h.index.dailyPath('2026-11-30')).toBe('B/2026-11-30.md');
		expect(h.index.tasksOn('2026-11-30').map((t) => t.description)).toEqual(['b']);
		expect(h.contents.get('A/2026-11-30.md')).toBe('## 待办\n- [ ] a');
	});
	it('metadata changed 事件也会刷新核心路径，不能遗漏新目录的纯快速笔记', async () => {
		const h = setup();
		h.settings.dailyMode = 'core'; h.core.enabled = true; h.core.instance = { options: { folder: 'A' } };
		await h.index.build();
		h.core.instance.options.folder = 'B';
		const file = h.add('B/2026-11-30.md', '- 09:00 new memo');
		await h.index.onChanged(file as never, h.contents.get(file.path)!, h.cache(file));
		expect(h.index.memosOn('2026-11-30')[0]?.text).toBe('new memo');
	});
	it('并发重建期间再改目录，最终索引服从最新配置', async () => {
		const h = setup();
		h.add('日记/2026-11-30.md', '- [ ] old');
		h.add('B/2026-11-30.md', '- [ ] new');
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		h.cachedRead.mockImplementationOnce(async (file) => { await gate; return h.contents.get(file.path)!; });
		const first = h.index.build();
		h.settings.dailyFolder = 'B';
		const second = h.index.refreshStorageSettings();
		release();
		await Promise.all([first, second]);
		expect(h.index.dailyPath('2026-11-30')).toBe('B/2026-11-30.md');
		expect(h.index.tasksOn('2026-11-30').map((t) => t.description)).toEqual(['new']);
	});
	it('skipHeadings、总结和日程标题修改立即影响已有索引', async () => {
		const h = setup();
		h.add('日记/2026-11-30.md', '## 今日会议概要\n- [ ] visible\n## 回顾\nreview\n## 安排\n- 09:00 event');
		await h.index.build();
		expect(h.index.tasksOn('2026-11-30')).toHaveLength(1);
		h.settings.skipHeadings = ['## 今日会议概要']; h.settings.summaryHeading = '## 回顾'; h.settings.scheduleHeading = '## 安排';
		await h.index.refreshStorageSettings();
		expect(h.index.tasksOn('2026-11-30')).toHaveLength(0);
		expect(h.index.dayInfo('2026-11-30')?.summary).toBe('review');
		expect(h.index.schedulesOn('2026-11-30')).toHaveLength(1);
		h.settings.skipHeadings = [];
		await h.index.refreshStorageSettings();
		expect(h.index.tasksOn('2026-11-30')).toHaveLength(1);
	});
	it('配置没变时不重复读正文，不读取没有待办的普通笔记', async () => {
		const h = setup();
		h.add('ordinary.md', 'normal'); h.add('日记/2026-11-30.md', 'daily');
		await h.index.build();
		expect(h.cachedRead.mock.calls.map(([f]) => f.path)).toEqual(['日记/2026-11-30.md']);
		h.cachedRead.mockClear();
		await h.index.refreshStorageSettings();
		expect(h.cachedRead).not.toHaveBeenCalled();
	});
});

describe('骨架、模板、撤销与原文保护', () => {
	it('骨架跟随配置标题，合并重复标题', () => {
		expect(dailySkeleton(['回顾', '## 安排', '待做', '## 记录', '待做'])).toBe('## 回顾\n\n## 安排\n\n## 待做\n\n## 记录\n\n');
	});
	it('用户模板原样套用，不强加内置章节', async () => {
		const h = setup();
		h.settings.dailyTemplate = '模板/日记';
		h.add('模板/日记.md', '# {{title}}\n{{date}} {{date:YYYY/MM}} {{time}} {{time:HH}}\n{{week}} {{month}} {{year}}\n## 自由写作\n');
		const file = await new Tx(h.app, h.index).daily('2026-11-30');
		expect(h.contents.get(file.path)).toMatch(/^# 2026-11-30\n2026-11-30 2026\/11 (\d{2}):\d{2} \1\n{{week}} {{month}} {{year}}\n## 自由写作\n$/);
	});
	it('已有空日记不自动重排；已有正文、CRLF 和别的笔记保持原样', async () => {
		const h = setup();
		h.add('日记/2026-11-30.md', '原有文字\r\n\r\n## 待办\r\n\r\n## 先写的笔记\r\n不动');
		h.add('keep.md', 'do not touch');
		await h.actions.addTask('2026-11-30', '新增');
		expect(h.contents.get('日记/2026-11-30.md')).toBe('原有文字\r\n\r\n## 待办\r\n\r\n- [ ] 新增\r\n\r\n## 先写的笔记\r\n不动');
		expect(h.contents.get('keep.md')).toBe('do not touch');
	});
	it('新建日记与后续写回同组撤销，索引也移除新文件', async () => {
		const h = setup();
		await h.actions.addTask('2026-11-30', 'undo');
		const undo = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		expect(undo).toBeTypeOf('function');
		await undo!();
		expect(h.contents.size).toBe(0);
		expect(h.index.dailyPath('2026-11-30')).toBeUndefined();
		expect(h.index.tasksOn('2026-11-30')).toEqual([]);
	});
	it('写回核对失败时回滚已写部分，不丢源笔记和原属性', async () => {
		const h = setup();
		const original = '## 待办\n- [ ] keep';
		const source = h.add('source.md', original);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const ok = await new Writer(h.app, h.index).run('save', async (tx) => {
			await tx.modify(source as never, () => 'changed');
			await tx.daily('2026-11-30');
			await tx.modify(source as never, () => null);
		});
		expect(ok).toBe(false);
		expect(h.contents.get('source.md')).toBe(original);
		expect(h.contents.size).toBe(1);
		vi.restoreAllMocks();
	});
});
