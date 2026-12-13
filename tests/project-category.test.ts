import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { vaultHarness } from './support/obsidian';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { projectCategory } from '../src/domain/category';
import { initialSettings } from '../src/settings/defaults';
import { projectDetail, projectsOverview } from '../src/stores/projects';
import { weekModel } from '../src/stores/week';
import { yearModel } from '../src/stores/year';
import { projectLinkSuggestions } from '../src/views/project/linkSuggest';
import { projectMark, schedTone, taskTone } from '../src/views/shared';
import type LexDaysPlugin from '../src/main';

const path = '春展.md', date = '2025-12-04';
const target = { kind: 'project', path } as const;

function fixture(note: string, diary = '') {
	const h = vaultHarness();
	const file = h.add(path, note);
	const daily = h.add(date + '.md', diary);
	const settings = initialSettings('zh', false);
	settings.dailyFolder = ''; settings.folderLayout = 'flat';
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	const plugin = { app: h.app, index, settings, projects, actions, showLunar: () => false } as LexDaysPlugin;
	const chosen = () => projectCategory(projects.byPath(path), settings.categories)?.id ?? null;
	return { ...h, plugin, index, projects, file, daily, settings, chosen, set: (id: string | null) => actions.setCategory(target, id) };
}

async function undo() {
	const click = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(click).toBeTypeOf('function');
	await click!();
}

beforeEach(() => vi.clearAllMocks());

describe('项目普通属性与旧标签共存', () => {
	it.each([
		['', null], ['tags: [客户/长期]\r\n', null],
		['tags: [工作/周报, 客户/长期] # 原格式\r\n', '工作'],
		['tags:\r\n  - 工作\r\n  - 个人 # 分类二\r\n', '工作'],
		['tags: [工作, 工作]\r\n', '工作'],
	] as const)('改选只增普通属性，清除和撤销逐字恢复 %s', async (tags, inherited) => {
		const note = '---\r\ntype: 项目\r\n' + tags + '---\r\n正文\n';
		const f = fixture(note);
		expect(f.chosen()).toBe(inherited);
		expect(await f.set('生活')).toBe(true);
		const selected = note.replace('---\r\n正文', 'lexdays-category: 生活\r\n---\r\n正文');
		expect(f.contents.get(path)).toBe(selected);
		expect(f.chosen()).toBe('生活');
		await undo();
		expect(f.contents.get(path)).toBe(note);
		expect(f.chosen()).toBe(inherited);
		await f.set('生活');
		expect(await f.set(null)).toBe(true);
		expect(f.contents.get(path)).toBe(note);
		expect(f.chosen()).toBe(inherited);
		await undo();
		expect(f.contents.get(path)).toBe(selected);
	});
	it.each(['tags: [客户/长期, 工作, 其他]', 'tags: 客户/长期, 工作, 其他', 'tags:\n- 客户/长期\n- 工作 # 标签注释\n- 其他'])('只换旧一级标签所在的位置 %s', async (tags) => {
		const note = `---\ntype: project # 保留\n${tags}\n---\n正文\n`;
		const f = fixture(note);
		expect(f.chosen()).toBe('工作');
		expect(await f.set('生活')).toBe(true);
		expect(f.projects.byPath(path)?.tags).toEqual(['客户/长期', '生活', '其他']);
		expect(f.contents.get(path)).toBe(note.replace('工作', '生活'));
		await undo(); expect(f.contents.get(path)).toBe(note);
		expect(await f.set(null)).toBe(true);
		expect(f.projects.byPath(path)?.tags).toEqual(['客户/长期', '其他']);
		expect(f.chosen()).toBeNull();
	});
	it.each(['[工作]', '{当前: 工作}', 'false', 'null'])('非文本同名属性 %s 可兼读标签，设置与清除均保护原文', async (value) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const note = `---\ntype: 项目\nlexdays-category: ${value}\ntags: [工作]\n---\n`;
		const f = fixture(note);
		const process = vi.spyOn(f.rawApp.vault, 'process');
		const update = vi.spyOn(f.rawApp.fileManager, 'processFrontMatter');
		expect(f.chosen()).toBe('工作');
		expect(await f.set('生活')).toBe(false);
		expect(await f.set(null)).toBe(false);
		expect(process).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
		expect(f.contents.get(path)).toBe(note);
	});
	it('只按稳定 ID 匹配；已删 ID 保留，重建后恢复；YAML 保留字按字符串写入', async () => {
		const note = '---\ntype: 项目\nlexdays-category: 工作 # 保留\ntags: [生活]\n---\n';
		const f = fixture(note);
		f.settings.categories = f.settings.categories.filter((c) => c.id !== '工作');
		expect(f.chosen()).toBeNull(); expect(f.contents.get(path)).toBe(note);
		f.settings.categories.push({ id: '工作', name: '客户', color: 'red' }, { id: 'true', name: '紧急', color: 'red' });
		expect(f.chosen()).toBe('工作');
		expect(await f.set('true')).toBe(true);
		expect(f.contents.get(path)).toBe(note.replace('工作 #', '"true" #'));
		expect(f.chosen()).toBe('true');
		await undo(); expect(f.contents.get(path)).toBe(note);
	});
	it('清除带引号的旧标签时保留行尾注释；随后的外部编辑阻止撤销', async () => {
		const note = '---\ntype: 项目\ntags: ["工作", "客户/长期"] # 来源\n---\n正文';
		const f = fixture(note);
		expect(await f.set(null)).toBe(true);
		const edited = f.contents.get(path)!;
		expect(edited).toContain(' # 来源\n---\n正文');
		f.contents.set(path, edited + '。');
		await undo();
		expect(f.contents.get(path)).toBe(edited + '。');
	});
	it.each(['lexdays-category: 个人', 'tags: [工作]'])('写入前用户修改 %s，保留用户的文本', async (line) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const before = '---\ntype: 项目\ntags: [工作/周报]\n---\n';
		const f = fixture(before);
		const changed = before.replace('tags: [工作/周报]', line);
		const process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce((file, fn) => {
			f.contents.set(path, changed);
			return process(file, fn);
		});
		expect(await f.set('生活')).toBe(false);
		expect(f.contents.get(path)).toBe(changed);
	});
});

describe('同一份历史记录按当前项目分类汇总', () => {
	it('无标签的对稿与散步各一小时，选择项目前后日记逐字相同', async () => {
		const diary = '## 日程\n- 09:00 - 10:00 对稿 [[春展]]\n- 10:00 - 11:00 散步\n';
		const f = fixture('---\ntype: 项目\n---\n', diary);
		await f.index.build();
		expect(weekModel(f.plugin, date).share).toEqual([]);
		expect(yearModel(f.plugin, date).share.mode).toBe('project');
		expect(await f.set('工作')).toBe(true);
		for (const share of [weekModel(f.plugin, date).share, yearModel(f.plugin, date).share.segments]) {
			expect(share.map((s) => [s.id || null, s.minutes, s.percent])).toEqual([['工作', 60, 50], [null, 60, 50]]);
		}
		expect(f.contents.get(f.daily.path)).toBe(diary);
	});
	it('无标签项目改类后，周、年、项目色点同次重算，日记没有写入', async () => {
		const diary = '---\ntags: [个人]\n---\n## 日程\n- 09:00 - 10:00 对稿 [[春展]]\n- 10:00 - 11:00 散步\n- 11:00 - 12:00 固定 #工作 [[春展]]\n## 待办\n- [ ] 13:00 - 14:00 寄件 [[春展]]\n';
		const f = fixture('---\ntype: 项目\n---\n正文', diary);
		await f.index.build();
		const process = vi.spyOn(f.rawApp.vault, 'process');
		const props = vi.spyOn(f.rawApp.fileManager, 'processFrontMatter');
		const shares = () => [weekModel(f.plugin, date).share, yearModel(f.plugin, date).share.segments]
			.map((segments) => segments.map((s) => [s.id || null, s.minutes, s.percent]));
		const original = shares();
		const task = f.index.tasksOn(date)[0]!;
		expect(f.chosen()).toBeNull();
		await f.set('工作');
		expect(shares()).toEqual(Array(2).fill([['工作', 180, 75], [null, 60, 25]]));
		await f.set('生活');
		for (const share of shares()) {
			expect(share).toHaveLength(3);
			expect(share).toEqual(expect.arrayContaining([['生活', 120, 50], ['工作', 60, 25], [null, 60, 25]]));
		}
		expect(taskTone(f.plugin, task)).toContain('lp-pc-green');
		expect(schedTone(f.plugin, '对稿 [[春展]]')).toContain('lp-pc-green');
		expect(projectMark(f.plugin, task)?.tone).toBe('lp-pc-green');
		expect(projectDetail(f.plugin, path, date)?.category?.id).toBe('生活');
		expect(projectsOverview(f.plugin, date).active[0]?.category?.id).toBe('生活');
		expect(projectLinkSuggestions(f.projects.list(), f.settings.categories, '春展')[0]).toMatchObject({ color: 'green' });
		await undo(); expect(f.chosen()).toBe('工作');
		await f.set(null); expect(shares()).toEqual(original);
		expect(f.contents.get(f.daily.path)).toBe(diary);
		expect([...process.mock.calls, ...props.mock.calls].every(([file]) => file.path === path)).toBe(true);
	});
	it('多个项目只看首个可识别双链，再查所在项目，行内分类优先', () => {
		const f = fixture('---\ntype: 项目\nlexdays-category: 工作\n---\n');
		f.add('空项目.md', '---\ntype: 项目\n---\n');
		f.add('跑步.md', '---\ntype: 项目\nlexdays-category: 生活\n---\n');
		const color = (text: string, source: string) => f.projects.categoryFor(text, f.settings.categories, source)?.id ?? null;
		expect(color('[[普通笔记]] [[跑步]] [[春展]]', path)).toBe('生活');
		expect(color('[[空项目]] [[跑步]]', f.daily.path)).toBeNull();
		expect(color('[[空项目]] [[跑步]]', path)).toBe('工作');
		expect(color('#个人/训练 [[跑步]]', path)).toBe('个人');
		expect(color('所在笔记', path)).toBe('工作');
	});
});
