import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('编辑中重读日记', () => {
	const date = '2026-12-23', path = '日记/' + date + '.md';
	const original = '## 今日总结\n原来写的总结\n';
	it.each(['', '新写的'])('E/P5 编辑时看到空白，后台恢复原文后失焦，输入「%s」不能覆盖它', async value => {
		const h = setup();
		const file = h.add(path, original);
		h.cachedRead.mockRejectedValueOnce(new Error('offline'));
		await h.index.build();
		const draft = { date, path, original: '', heading: h.settings.summaryHeading, aliases: '', fallback: false, file: file as never };
		await h.index.retryFailed();
		await h.actions.setSummary(date, value, draft);
		expect(h.contents.get(path)).toBe(original);
		h.index.dispose();
	});
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date(date + 'T12:00:00') });
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
	it('E 总结没读到不能打开编辑，恢复后空白失焦不清空原文', async () => {
		const h = setup();
		vi.spyOn(h.rawApp.vault, 'process');
		h.add(path, original);
		h.cachedRead.mockRejectedValueOnce(new Error('offline'));
		await h.index.build();
		expect(await h.actions.setSummary(date, '')).toBe(false);
		expect(h.actions.beginSummary(date, '')).toBeNull();
		await h.index.retryFailed();
		const draft = h.actions.beginSummary(date, '')!;
		expect(await h.actions.setSummary(date, '', draft)).toBe(true);
		expect(h.contents.get(path)).toBe(original);
		expect(h.rawApp.vault.process).not.toHaveBeenCalled();
	});
	it.each(['周格', '五年', '侧栏'])('P5 %s 打开后原文变了，不能把旧草稿写进去', async where => {
		const h = setup();
		const file = h.add(path, original);
		await h.index.build();
		const draft = h.actions.beginSummary(date, '原来写的总结')!;
		const other = original.replace('原来写的总结', '别处新写的');
		h.contents.set(path, other);
		if (where !== '侧栏') await h.index.onChanged(file as never, other, h.cache(file));
		expect(await h.actions.setSummary(date, '草稿', draft)).toBe(false);
		expect(h.contents.get(path)).toBe(other);
		expect(draft.original).toBe('原来写的总结');
	});
	it('总结核对具体日记和原段落，改了别的段落仍能保存', async () => {
		const h = setup();
		h.add(path, original);
		await h.index.build();
		const draft = h.actions.beginSummary(date, '原来写的总结')!;
		h.contents.set(path, original + '## 其他\n外部编辑');
		expect(await h.actions.setSummary(date, '新总结', draft)).toBe(true);
		expect(h.contents.get(path)).toContain('外部编辑');
		const next = h.actions.beginSummary(date, '新总结')!;
		h.settings.dailyFolder = '另一目录';
		expect(await h.actions.setSummary(date, '草稿', next)).toBe(false);
		expect(h.contents.has('另一目录/' + date + '.md')).toBe(false);
	});
	it.each(['心情','待办','打卡','同步空总结','同步模板'])('打开时没有日记，随后%s创建日记，允许写空白或模板总结', async how => {
		const h = setup();
		h.settings.dailyTemplate = '模板';
		h.add('模板.md', '## 今日总结\n今天有什么收获？\n');
		await h.index.build();
		const draft = h.actions.beginSummary(date, '')!;
		if (how === '心情') await h.actions.setMood(date, 2);
		if (how === '待办') await h.actions.addTask(date, '买票');
		if (how === '打卡') await h.actions.toggleHabit('跑步', false);
		if (how.startsWith('同步')) h.add(path, '## 今日总结\n' + (how === '同步模板' ? '今天有什么收获？\n' : ''));
		const before = h.contents.get(path)!;
		expect(await h.actions.setSummary(date, '写好了', draft)).toBe(true);
		expect(h.contents.get(path)).toBe(how === '同步空总结' ? '## 今日总结\n\n写好了' : before.replace('今天有什么收获？', '写好了'));
	});
	it.each(['今日提示', '> 引用', '- ', '{{date}} {{title}}'])('第一次保存总结允许替换本次新建的模板段 %s', async hint => {
		const h = setup();
		h.settings.dailyTemplate = '模板';
		h.add('模板.md', '## 今日总结\n' + hint + '\n\n## 其他\n原文');
		await h.index.build();
		const draft = h.actions.beginSummary(date, '')!;
		expect(await h.actions.setSummary(date, '新总结', draft)).toBe(true);
		expect(h.contents.get(path)).toBe('## 今日总结\n新总结\n\n## 其他\n原文');
	});
	it.each([true, false])('侧栏跨零点仍以草稿日期保存，路径和原文不变，更换文件对象 %s', async replace => {
		const h = setup();
		const first = h.add(path, original);
		await h.index.build();
		const draft = h.actions.beginSummary(date, '原来写的总结')!;
		vi.setSystemTime(new Date('2026-12-24T00:02:00'));
		if (replace) {
			await h.rawApp.fileManager.trashFile(first);
			h.add(path, original);
		}
		expect(await h.actions.setSummary(draft.date, '昨天', draft)).toBe(true);
		expect(h.contents.get(path)).toBe('## 今日总结\n昨天\n');
		expect(h.contents.size).toBe(1);
	});
	it('当天还没读完不能编辑，读到原文后自动放行', async () => {
		const h = setup();
		h.add(path, original);
		let release!: () => void;
		h.cachedRead.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(original); }));
		const pending = h.index.build();
		const draft = h.actions.beginSummary(date, '');
		release(); await pending;
		expect(draft).toBeNull();
		expect(h.actions.beginSummary(date, '原来写的总结')).toEqual({ date, path, original: '原来写的总结' });
	});
	it.each([
		['勾待办', '## 待办\n- [x] 打扫\n' + original],
		['打卡', '---\n习惯: [跑步]\n---\n' + original],
		['改心情', '---\n心情: 5\n---\n' + original],
		['上面插行', '另一行\n' + original],
		['加日程', original + '## 日程\n- 17:00 见面\n'],
		['换行符', original.replaceAll('\n', '\r\n')],
		['追加第二段', original + '\n另外一段\n'],
	])('只变了别处仍能保存总结，%s', async (_, body) => {
		const h = setup();
		h.add(path, original);
		await h.index.build();
		const draft = h.actions.beginSummary(date, '原来写的总结')!;
		h.contents.set(path, body);
		expect(await h.actions.setSummary(date, '这次的', draft)).toBe(true);
		expect(h.contents.get(path)).toBe(body.replace('原来写的总结', '这次的'));
	});
	it.each([true, false])('别人改了总结，反复保存同一份草稿只提示一次，打开时已有日记 %s', async existed => {
		const h = setup();
		if (existed) h.add(path, '## 今日总结\n');
		await h.index.build();
		const draft = h.actions.beginSummary(date, '')!;
		if (!existed) h.add(path, original);
		else h.contents.set(path, original);
		for (let i = 0; i < 3; i++) expect(await h.actions.setSummary(date, '新输入', draft)).toBe(false);
		expect(h.contents.get(path)).toBe(original);
		expect(vi.mocked(showToast).mock.calls.map(c => c[0])).toEqual(['总结已在别处改过，请复制后重新打开']);
	});
	it.each([
		['3', 3], ['"3"', 3], ['"3.0"', 3], ['7', undefined], ['" 开心 "', undefined],
		['开心', undefined], ['null', undefined], ['""', undefined], ['[3]', 3],
		['\n  - 3', 3], ['[开心]', undefined], ['[]', undefined], ['["3", "5"]', 3],
	] as const)('心情 %s 按显示规则取第一项，点击可选中或取消', async (raw, level) => {
		const h = setup();
		h.add(path, '---\n心情: ' + raw + '\n---\n正文');
		await h.index.build();
		expect(h.index.dayInfo(date)?.mood).toBe(level);
		expect(await h.actions.setMood(date, 3)).toBe(true);
		expect(h.index.dayInfo(date)?.mood).toBe(level === 3 ? undefined : 3);
		expect(await h.actions.setMood(date, 5)).toBe(true);
		expect(h.index.dayInfo(date)?.mood).toBe(5);
		expect(h.contents.get(path)).toContain('正文');
	});
	it('心情不等上一次写入就选、取消、再选，最后一次生效', async () => {
		const h = setup();
		h.add(path, original);
		await h.index.build();
		expect(await Promise.all([h.actions.setMood(date, 2), h.actions.setMood(date, 2, 2), h.actions.setMood(date, 5)])).toEqual([true, true, true]);
		expect(h.index.dayInfo(date)?.mood).toBe(5);
	});
	it.each(['"#跑步"', '跑步, 阅读', '[跑步, 阅读]', '["#跑步", 阅读]', '跑步'])('习惯 %s 取消打卡后能再勾，不动旁边的习惯', async raw => {
		const h = setup();
		h.add(path, '---\n习惯: ' + raw + '\n---\n正文');
		await h.index.build();
		const other = raw.includes('阅读') ? ['阅读'] : [];
		expect(await h.actions.toggleHabit('跑步', true)).toBe(true);
		expect(h.index.dayInfo(date)?.habits).toEqual(other);
		expect(await h.actions.toggleHabit('跑步', false)).toBe(true);
		expect(h.index.dayInfo(date)?.habits).toEqual([...other, '跑步']);
	});
	it.each(['心情','习惯','快速笔记'])('%s 失读时不写，恢复后仅直接选心情以最后一次为准', async kind => {
		const h = setup();
		const body = '---\n心情: 3\n习惯: [散步]\n---\n## 快速笔记\n- 09:00 原文\n';
		h.add(path, body);
		await h.index.build();
		const memo = h.index.memosOn(date)[0]!;
		h.cachedRead.mockRejectedValueOnce(new Error('offline'));
		await h.index.build();
		const act = () => kind === '心情' ? h.actions.setMood(date, 4, 3) : kind === '习惯' ? h.actions.toggleHabit('散步', true) : h.actions.editMemo(date, memo, '新内容');
		expect(await act()).toBe(false);
		await h.index.retryFailed();
		const changed = body.replace('心情: 3','心情: 2').replace('[散步]', '[]').replace('原文', '新原文');
		h.contents.set(path, changed);
		expect(await act()).toBe(kind === '心情');
		if (kind === '心情') expect(h.index.dayInfo(date)?.mood).toBe(4);
		else expect(h.contents.get(path)).toBe(changed);
		h.index.dispose();
	});
	it.each(['weekly', 'monthly'] as const)('%s 重点和目标只允许改仍匹配原文的条目', async kind => {
		const h = setup(), path = '回顾.md';
		const entry = { line: 1, text: '原文', raw: '- 原文', checked: false, checkbox: false };
		const body = (kind === 'weekly' ? h.settings.focusHeading : h.settings.goalsHeading) + '\n- 已改过';
		h.add(path, body);
		expect(await h.actions.changePeriodicEntry(kind, path, entry, { text: '替换' })).toBe(false);
		expect(h.contents.get(path)).toBe(body);
	});
	it('快速笔记只带上次点的表情，不把后来改过的心情写回', async () => {
		const h = setup();
		h.add(path, '---\n心情: 4\n---\n');
		await h.index.build();
		h.contents.set(path, '---\n心情: 3\n---\n');
		expect(await h.actions.addMemo('看看风景', false, 4)).toBe(true);
		expect(h.contents.get(path)).toContain('心情: 3');
		expect(h.contents.get(path)).toContain('看看风景');
	});
});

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
