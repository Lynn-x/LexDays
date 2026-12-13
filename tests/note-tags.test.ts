import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import { parseYaml, vaultHarness } from './support/obsidian';
import { withNoteTags } from '../src/data/noteTags';
import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { showToast } from '../src/data/toast';
import { DEFAULT_SETTINGS, initialSettings, migrateSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';

const day = '2026-12-11';
function fixture() {
	const h = vaultHarness();
	const settings = initialSettings('en', false);
	const index = new TaskIndex(h.app, () => settings);
	return { ...h, settings, index, actions: new Actions(h.app, index, () => settings) };
}
function properties(content: string) {
	const yaml = content.replace(/^\uFEFF/, '').split(/^---[ \t]*\r?$/m)[1];
	return (yaml ? parseYaml(yaml) : {}) as Record<string, unknown>;
}
beforeEach(() => { vi.clearAllMocks(); setLang('en'); });

describe('新笔记的标签属性', () => {
	it('两种语言的默认值都留空，不改骨架或模板里的任何字节', () => {
		for (const lang of ['zh', 'en'] as const) {
			const s = initialSettings(lang, false);
			expect([s.dailyNoteTags, s.weeklyNoteTags, s.monthlyNoteTags, s.projectNoteTags, s.habitNoteTags]).toEqual(Array(5).fill(''));
		}
		for (const src of ['正文', '\uFEFF---\r\ntags: [One, ONE] # 原样保留\r\n---\r\n# 正文\n']) {
			expect(withNoteTags(src, ' ， 、 , # ')).toBe(src);
		}
		const migrated = { ...DEFAULT_SETTINGS, ...migrateSettings({ version: 12, habitNoteTags: {}, weeklyNoteTags: '#周记' }) };
		expect([migrated.dailyNoteTags, migrated.habitNoteTags, migrated.weeklyNoteTags]).toEqual(['', '', '#周记']);
	});
	it('接收中英文逗号、空白和 #，保留首个拼写、嵌套标签及 YAML 中易被误读的文本', () => {
		const text = withNoteTags('正文', ' #日记，手账、#Work/One #work/one, true, 🍀');
		expect(properties(text).tags).toEqual(['日记', '手账', 'Work/One', 'true', '🍀']);
		expect(text.endsWith('---\n正文')).toBe(true);
	});
	it.each([
		'tags: [Work, "#Work", life] # keep',
		'"tags": "Work, #Work life" # keep',
		"tags:\n- Work # keep\n- '#Work'\n- life",
		'tags: [\n  Work, "#Work",\n  life\n] # keep',
	])('合并已有标签 %s，保留相邻属性、注释及正文', (raw) => {
		const before = '\uFEFF---\r\naliases: ["One"] # unchanged\r\nnested:\r\n  tags: [private]\r\n';
		const after = '# a comment\r\nsummary: |\r\n  ---\r\n  keep  spaces\r\n---\r\n## Body\n\r\n';
		const result = withNoteTags(before + raw.replace(/\n/g, '\r\n') + '\r\n' + after, 'work，#new');
		expect(result.startsWith(before)).toBe(true);
		expect(result.endsWith(after)).toBe(true);
		expect(result).toContain('# keep');
		expect(properties(result).tags).toEqual(['Work', 'life', 'new']);
	});
	it('已有标准列表就续写一项，保留项旁注释与缩进', () => {
		const src = '---\ntags: # group\n    - "Work" # my comment\n# next\nother: 0\n---\nText';
		expect(withNoteTags(src, '#work, new')).toBe(src.replace('# next', '    - "new"\n# next'));
	});
	it('不能安全合并的标签属性不覆盖', () => {
		expect(() => withNoteTags('---\ntags: {keep: this}\n---\ntext', 'new')).toThrow();
		expect(() => withNoteTags('---\ntags: &original [one]\nother: *original\n---\n', 'new')).toThrow();
	});
	it('纯数字不是 Obsidian 标签，错误指出要改的名字', () => {
		expect(() => withNoteTags('正文', '#123, journal')).toThrow('123');
	});
});

describe('实际创建入口', () => {
	it('新增快速笔记的行内标签和整篇日记默认标签各写各的位置', async () => {
		const h = fixture();
		h.settings.dailyNoteTags = 'journal';
		await h.index.build();
		expect(await h.actions.addMemo('阅读 #书摘', false)).toBe(true);
		const [text] = h.contents.values();
		expect(properties(text!).tags).toEqual(['journal']);
		expect(text).toMatch(/- \d{2}:\d{2} 阅读 #书摘/);
	});
	it('新模板的标签无法合并时不留下半篇新文件，也不打开空白笔记', async () => {
		const h = fixture();
		h.settings.dailyNoteTags = 'one';
		h.settings.dailyTemplate = 'Templates/Daily';
		h.add('Templates/Daily.md', '---\ntags: {key: value}\n---\n');
		await h.index.build();
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await h.actions.openDaily(day);
			expect(h.openFile).not.toHaveBeenCalled();
			expect([...h.contents.keys()]).toEqual(['Templates/Daily.md']);
			expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('Check the tags');
		} finally { log.mockRestore(); }
	});
	it.each(['core', 'independent'] as const)('%s 日记先展开模板，再只给新文件合并标签', async (mode) => {
		const h = fixture();
		h.settings.dailyMode = mode;
		h.core.enabled = true;
		h.core.instance = { options: { folder: 'Core', template: 'Templates/Daily' } };
		h.settings.dailyTemplate = 'Templates/Daily';
		h.settings.dailyNoteTags = '#Journal, Daily';
		const template = '---\naliases: ["{{title}}"]\ntags: [journal, old]\n---\nOn {{date}}\n';
		h.add('Templates/Daily.md', template);
		await h.index.build();
		await h.actions.openDaily(day);
		const path = h.index.dailyPath(day)!;
		const initial = h.contents.get(path)!;
		expect(properties(initial)).toEqual({ aliases: [day], tags: ['journal', 'old', 'Daily'] });
		expect(initial).toContain('On ' + day);
		h.settings.dailyNoteTags = 'later';
		await h.actions.openDaily(day);
		expect(h.contents.get(path)).toBe(initial);
		expect(h.contents.get('Templates/Daily.md')).toBe(template);
	});
	it.each(['weekly', 'monthly'] as const)('%s 直接打开和从首条重点或目标建笔记都带默认标签', async (kind) => {
		const h = fixture();
		const key = kind === 'weekly' ? 'weeklyNoteTags' : 'monthlyNoteTags';
		h.settings[key] = kind;
		await h.index.build();
		const open = (date: string) => kind === 'weekly' ? h.actions.openWeekly(date) : h.actions.openMonthly(date);
		await open(day);
		const path = h.index.periodicPath(kind, day), initial = h.contents.get(path)!;
		expect(properties(initial).tags).toEqual([kind]);
		h.settings[key] = 'later';
		await open(day);
		expect(h.contents.get(path)).toBe(initial);
		const next = '2027-01-22';
		await h.actions.addPeriodicEntry(kind, next, 'First');
		const content = h.contents.get(h.index.periodicPath(kind, next))!;
		expect(properties(content).tags).toEqual(['later']);
		expect(content.match(/First/g)).toHaveLength(1);
	});
	it('联想建项目用默认标签；表单可改或清空，重名不改原笔记', async () => {
		const h = fixture();
		h.settings.projectNoteTags = 'work, default';
		h.settings.dailyNoteTags = 'journal';
		await h.index.build();
		const custom = (await h.actions.createProject('Launch', '#work, #release'))!;
		expect(properties(h.contents.get(custom)!)).toMatchObject({ type: 'project', tags: ['work', 'release'] });
		expect(await h.actions.createProject('Launch', 'other')).toBeNull();
		expect(properties(h.contents.get(custom)!).tags).toEqual(['work', 'release']);
		const cleared = (await h.actions.createProject('No tags', ''))!;
		expect(properties(h.contents.get(cleared)!).tags).toBeUndefined();
		await h.actions.addTask(day, 'Prepare [[Next]] #inline', { newProjects: ['Next'] });
		expect(properties(h.contents.get('Projects/Next.md')!).tags).toEqual(['work', 'default']);
		expect(properties(h.contents.get(h.index.dailyPath(day)!)!).tags).toEqual(['journal']);
		const undo = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		expect(undo).toBeTypeOf('function');
		await undo!();
		expect(h.contents.has('Projects/Next.md')).toBe(false);
		expect(h.index.dailyPath(day)).toBeUndefined();
	});
	it('习惯可选默认或自定义标签；已有同名文件无改动', async () => {
		const h = fixture();
		h.settings.habitNoteTags = 'routine';
		const habit = { name: 'Read', frequency: 'daily', start: day, end: '', sidebar: true };
		await h.actions.createHabit(habit);
		const content = h.contents.get('Habits/Read.md')!;
		expect(properties(content)).toMatchObject({ frequency: 'daily', tags: ['routine'] });
		await h.actions.createHabit(habit, 'other');
		expect(h.contents.get('Habits/Read.md')).toBe(content);
		await h.actions.createHabit({ ...habit, name: 'Run' }, 'exercise，#outdoors');
		expect(properties(h.contents.get('Habits/Run.md')!).tags).toEqual(['exercise', 'outdoors']);
	});
});
