import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { checkedHabits, listHabits } from '../src/data/habits';
import { Projects } from '../src/data/projects';
import { habitNote, habitsForDay } from '../src/domain/habit';
import { milestonesOf, projectProperties } from '../src/domain/project';
import { propertyKey, propertyValue } from '../src/domain/properties';
import { withProjectLink } from '../src/domain/note';
import { parseTaskLine } from '../src/domain/task';
import { setLang } from '../src/i18n';
import { initialSettings } from '../src/settings/defaults';
import { showToast } from '../src/data/toast';
import { vaultHarness } from './support/obsidian';

beforeEach(() => { setLang('zh'); vi.clearAllMocks(); });

describe('中英属性读宽写窄', () => {
	it.each([
		['习惯', 'habits', ['练琴']], ['频率', 'frequency', 'weekdays'], ['开始', 'start', '2026-11-01'],
		['结束', 'end', '2026-12-31'], ['显示在侧栏', 'showInSidebar', false], ['心情', 'mood', 4],
		['状态', 'status', 'paused'], ['截止', 'deadline', '2026-12-31'],
	] as const)('%s / %s 均可读；已有键不随界面语言改变', (zh, en, value) => {
		expect(propertyValue({ [zh]: value }, zh)).toEqual(value);
		expect(propertyValue({ [en]: value }, zh)).toEqual(value);
		expect(propertyKey({ [zh]: value }, zh, 'en')).toBe(zh);
		expect(propertyKey({ [en]: value }, zh, 'zh')).toBe(en);
	});
	it('新增属性沿用文件中已有属性的语言；空文件才用当前语言', () => {
		expect(propertyKey({ 习惯: [] }, '心情', 'en')).toBe('心情');
		expect(propertyKey({ habits: [] }, '心情', 'zh')).toBe('mood');
		expect(propertyKey({ type: '项目' }, '心情', 'en')).toBe('心情');
		expect(propertyKey({ type: 'project' }, '心情', 'zh')).toBe('mood');
		expect(propertyKey({}, '心情', 'en')).toBe('mood');
	});
	it('习惯笔记读取两种语言键和频率，空目录按根目录处理', () => {
		const h = vaultHarness();
		h.add('习惯/练琴.md', '---\n频率: 工作日\n开始: 2026-11-01\n结束: 2026-12-31\n显示在侧栏: true\n---\n');
		h.add('Habits/Piano.md', '---\nfrequency: weekdays\nstart: 2026-11-01\nend: 2026-12-31\nshowInSidebar: true\n---\n');
		h.add('Habits/Hidden.md', '---\nfrequency: daily\nshowInSidebar: false\n---\n');
		h.add('Root habit.md', '---\nfrequency: daily\n---\n');
		const zh = listHabits(h.app, '习惯')[0]!;
		const en = listHabits(h.app, 'Habits').find((v) => v.name === 'Piano')!;
		expect({ ...zh, name: en.name, path: en.path }).toEqual(en);
		expect(habitsForDay([en], '2026-11-28')).toEqual([]);
		expect(habitsForDay([{ ...en, frequency: 'weekdays' }], '2026-11-28')).toEqual([]);
		expect(habitsForDay(listHabits(h.app, 'Habits'), '2026-11-30').map((v) => v.name)).toEqual(['Piano']);
		expect(listHabits(h.app, '').map((v) => v.name)).toEqual(['Root habit']);
	});
	it.each(['zh', 'en'] as const)('日记 %s 属性被索引与打卡读取；另一种界面语言写回保留原键和其余属性，且能撤销', async (lang) => {
		setLang(lang === 'zh' ? 'en' : 'zh');
		const h = vaultHarness();
		const settings = initialSettings('zh', false);
		const keys = lang === 'zh' ? ['习惯', '心情'] : ['habits', 'mood'];
		const path = '日记/2026-11-30.md';
		const original = `---\n${keys[0]}: ["练琴"]\n${keys[1]}: 3\nowner: untouched\n---\n## 今日总结\nkeep`;
		h.add(path, original);
		const index = new TaskIndex(h.app, () => settings);
		const actions = new Actions(h.app, index, () => settings);
		await index.build();
		expect(index.dayInfo('2026-11-30')?.habits).toEqual(['练琴']);
		expect(index.dayInfo('2026-11-30')?.mood).toBe(3);
		expect(checkedHabits(h.app, path)).toEqual(['练琴']);
		await actions.setMood('2026-11-30', 5);
		const file = h.rawApp.vault.getAbstractFileByPath(path)!;
		const fm = h.rawApp.metadataCache.getFileCache(file as never).frontmatter!;
		expect(fm[keys[1]!]).toBe(5);
		expect(fm.owner).toBe('untouched');
		expect(fm[lang === 'zh' ? 'mood' : '心情']).toBeUndefined();
		// toggleHabit 使用今天日期，用固定系统时间验证同一文件。
		vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-30T12:00:00'));
		try { await actions.toggleHabit('散步', false); } finally { vi.useRealTimers(); }
		expect(checkedHabits(h.app, path)).toEqual(['练琴', '散步']);
		await vi.mocked(showToast).mock.calls.slice(-1)[0]![1]!();
		expect(checkedHabits(h.app, path)).toEqual(['练琴']);
		expect(h.contents.get(path)).toContain('## 今日总结\nkeep');
	});
	it('英文界面新建习惯、日记属性与月度总结均为英文，空习惯目录不回落中文', async () => {
		setLang('en');
		const h = vaultHarness();
		const settings = initialSettings('en', false);
		settings.habitFolder = '';
		const index = new TaskIndex(h.app, () => settings);
		const actions = new Actions(h.app, index, () => settings);
		await actions.createHabit({ name: 'Piano', frequency: '工作日', start: '2026-11-30', end: '', sidebar: true });
		expect(h.contents.get('Piano.md')).toBe('---\nfrequency: weekdays\nstart: 2026-11-30\nend: \nshowInSidebar: true\n---\n');
		await actions.setMood('2026-11-30', 4);
		expect(h.contents.get('Daily/2026-12/2026-W49/2026-11-30.md')).toContain('mood: 4');
		await actions.openMonthly('2026-11-01');
		expect(h.contents.get('Daily/2026-11/2026-11.md')).toBe('## Goals\n\n1. \n\n## Monthly review\n\n');
	});
	it('英文新建习惯的 daily 枚举和中文已有写法均保留', () => {
		expect(habitNote({ frequency: '每天', start: '', end: '', sidebar: false }, 'en')).toContain('frequency: daily');
		expect(habitNote({ frequency: 'daily', start: '', end: '', sidebar: false }, 'zh')).toContain('频率: 每天');
	});
});

describe('项目兼容与可解析链接', () => {
	it('项目 type、状态、日期、标签均兼容，只对请求的项目读正文', async () => {
		const h = vaultHarness();
		h.add('Projects/A.md', '---\ntype: project\ntags: ["Work"]\nstatus: paused\nstart: 2026-11-01\ndeadline: 2026-12-01\n---\n## Milestones\n- [ ] deliver 📅 2026-12-01');
		h.add('项目/B.md', '---\ntype: 项目\ntags: ["工作"]\n状态: 已交付\n开始: 2026-11-01\n截止: 2026-12-01\n---\n## 里程碑\n- [x] 交付 📅 2026-12-01');
		h.add('Other.md', 'irrelevant');
		const projects = new Projects(h.app);
		expect(projects.list().map((p) => [p.name, p.tags, p.status, p.start, p.deadline])).toEqual([
			['A', ['Work'], 'paused', '2026-11-01', '2026-12-01'], ['B', ['工作'], 'done', '2026-11-01', '2026-12-01'],
		]);
		expect(h.cachedRead).not.toHaveBeenCalled();
		expect((await projects.milestones('Projects/A.md'))[0]?.description).toBe('deliver');
		expect(h.cachedRead.mock.calls.map(([f]) => f.path)).toEqual(['Projects/A.md']);
		expect((await projects.milestones('项目/B.md'))[0]?.status).toBe('x');
	});
	it('里程碑只取中英指定章节，文件中的其他任务不混进来', () => {
		expect(milestonesOf('- [ ] outside\n## Milestones\n- [ ] a\n## 里程碑\n- [ ] b\n## Other\n- [ ] outside').map((t) => t.description)).toEqual(['a', 'b']);
		expect(projectProperties({ status: 'delivered' }).status).toBe('done');
		expect(projectProperties({ status: 'in-progress' }).status).toBe('active');
	});
	it('待办和日程均按源路径调用 fileToLinktext，显示别名但链接指向真实主页', async () => {
		const h = vaultHarness();
		const homepage = h.add('项目/00. 青柚主页.md', '---\ntype: 项目\nproject: 青柚\n---\n');
		h.add('日记/2026-11-30.md', '## 待办\n- [ ] next [[某本书]]\n## 日程\n- 09:00 review');
		const settings = initialSettings('zh', false);
		const index = new TaskIndex(h.app, () => settings);
		const actions = new Actions(h.app, index, () => settings);
		const projects = new Projects(h.app);
		await index.build();
		await actions.setTaskProject(index.tasksOn('2026-11-30')[0]!, '青柚', (n) => !!projects.find(n));
		await actions.setScheduleProject(index.schedulesOn('2026-11-30')[0]!, '日记/2026-11-30.md', '青柚', (n) => !!projects.find(n));
		expect(h.fileToLinktext).toHaveBeenCalledWith(homepage, '日记/2026-11-30.md', true);
		expect(h.fileToLinktext).toHaveBeenCalledTimes(2);
		expect(h.contents.get('日记/2026-11-30.md')).toContain('next [[某本书]] [[项目/00. 青柚主页|青柚]]');
		expect(h.contents.get('日记/2026-11-30.md')).toContain('review [[项目/00. 青柚主页|青柚]]');
		// 保留原来「第一个链接」的解析规则；新写的真实路径仍能通过别名显示项目名。
		expect(parseTaskLine('- [ ] next [[项目/00. 青柚主页|青柚]]')?.project).toBe('青柚');
		await actions.setTaskProject(index.tasksOn('2026-11-30')[0]!, null, (n) => !!projects.find(n));
		expect(h.contents.get('日记/2026-11-30.md')).toContain('next [[某本书]]\n');
	});
	it('归项目时只替换已有项目链接，保留其他正文链接', () => {
		expect(withProjectLink('next [[项目/00. 青柚主页|青柚]] [[book]]', 'B', (n) => n === '项目/00. 青柚主页', 'Projects/B home'))
			.toBe('next [[book]] [[Projects/B home|B]]');
	});
	it('普通笔记的显示别名恰好和项目同名时，不误删正文链接', () => {
		expect(withProjectLink('read [[book|青柚]]', null, (n) => n === '青柚')).toBe('read [[book|青柚]]');
	});
});
