// 项目的写回和撤销：新建、改状态、设截止、改终点、加里程碑、归到项目（没有就新建）；设置、文案、视图入口。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewStateResult, WorkspaceLeaf } from 'obsidian';
vi.mock('obsidian', async () => ({
	...await import('./support/obsidian'),
	ItemView: class {
		async setState() {}
		constructor(public leaf: WorkspaceLeaf) {}
	},
}));
vi.mock('svelte', () => ({ mount: vi.fn(), unmount: vi.fn() }));
vi.mock('../src/views/planner/Planner.svelte', () => ({ default: {} }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { groupFeed, projectTemplate } from '../src/domain/project';
import { DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION } from '../src/settings/defaults';
import { projectsGroups } from '../src/settings/groups';
import { setLang, t, yearMonth } from '../src/i18n';
import { projectDetail, projectsOverview } from '../src/stores/projects';
import { PlannerView } from '../src/views/PlannerView';
import { projectChoices } from '../src/views/shared';
import type LexDaysPlugin from '../src/main';

const TODAY = '2026-12-04';

async function fixture(initial: Record<string, string> = {}, lang: 'zh' | 'en' = 'zh') {
	setLang(lang);
	const h = vaultHarness();
	for (const [path, text] of Object.entries(initial)) h.add(path, text);
	const settings = initialSettings(lang, false);
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	return { ...h, settings, index, projects, actions, host: { settings, index, projects } };
}
const lastToast = () => vi.mocked(showToast).mock.calls.at(-1)?.[0];
async function undo() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function');
	await callback!();
}
const isProject = (f: { projects: Projects }) => (n: string) => !!f.projects.resolve(n);

beforeEach(() => {
	vi.clearAllMocks(); setLang('zh');
	vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('新建项目', () => {
	it('中文：按标准模板建在「项目/」下，马上是一个进行中的空项目；撤销后笔记进回收站', async () => {
		const f = await fixture();
		expect(await f.actions.createProject(' 青禾 ')).toBe('项目/青禾.md');
		expect(f.contents.get('项目/青禾.md')).toBe(projectTemplate('zh'));
		expect(lastToast()).toBe('已新建项目 青禾');
		const o = projectsOverview(f.host, TODAY);
		expect(o.active.map((s) => [s.project.name, s.project.status, s.goal, s.milestones.total])).toEqual([['青禾', 'active', '', 0]]);
		await undo();
		expect(f.contents.has('项目/青禾.md')).toBe(false);
		expect(lastToast()).toBe('已撤销');
		expect(projectsOverview(f.host, TODAY).active).toEqual([]);
	});
	it('英文：建在「Projects/」下，用英文模板', async () => {
		const f = await fixture({}, 'en');
		expect(await f.actions.createProject('Launch')).toBe('Projects/Launch.md');
		expect(f.contents.get('Projects/Launch.md')).toBe('---\ntype: project\nstatus: active\ndeadline:\n---\n\n## Milestones\n\n');
		expect(lastToast()).toBe('Project Launch created');
		expect(f.projects.find('Launch')?.status).toBe('active');
	});
	it('「新项目放在」改了就建到那里，根目录留空也行；名字里不能做文件名的字符去掉', async () => {
		const f = await fixture();
		f.settings.projectFolder = '10-项目/';
		expect(await f.actions.createProject('二期: [草稿]')).toBe('10-项目/二期 草稿.md');
		f.settings.projectFolder = '';
		expect(await f.actions.createProject('根目录项目')).toBe('根目录项目.md');
		expect(await f.actions.createProject(' / ')).toBeNull();
	});
	it('路径上已有同名笔记：不建、不覆盖，只提示', async () => {
		const f = await fixture({ '项目/青禾.md': '已有的普通笔记\n' });
		expect(await f.actions.createProject('青禾')).toBeNull();
		expect(f.contents.get('项目/青禾.md')).toBe('已有的普通笔记\n');
		expect(lastToast()).toBe('已有同名笔记，没有新建项目');
		expect(f.contents.size).toBe(1);
	});
	it('新建之后那篇笔记又改过：撤销不动它，并提示', async () => {
		const f = await fixture();
		await f.actions.createProject('青禾');
		f.contents.set('项目/青禾.md', projectTemplate('zh') + '用户接着写的内容\n');
		await undo();
		expect(f.contents.get('项目/青禾.md')).toContain('用户接着写的内容');
		expect(lastToast()).toBe('笔记在这之后又改过，没有撤销');
	});
});

describe('改状态、设截止：只动属性区那一行', () => {
	const ZH = '---\ntype: 项目\ntags: [项目, 工作] # 分类\n状态: 进行中\n截止:\n---\n\n目标一句话\n\n## 里程碑\n- [ ] 一期 📅 2026-12-18\n';
	it('中文笔记三档都能写，写进去的是「已完成」；别的行逐字不变，撤销复原', async () => {
		const f = await fixture({ '项目/青禾.md': ZH });
		expect(await f.actions.setProjectStatus('项目/青禾.md', 'paused')).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe(ZH.replace('状态: 进行中', '状态: 暂停'));
		expect(f.projects.byPath('项目/青禾.md')?.status).toBe('paused');
		expect(await f.actions.setProjectStatus('项目/青禾.md', 'done')).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe(ZH.replace('状态: 进行中', '状态: 已完成'));
		expect(projectsOverview(f.host, TODAY).done.map((s) => s.project.name)).toEqual(['青禾']);
		await undo();
		expect(f.contents.get('项目/青禾.md')).toBe(ZH.replace('状态: 进行中', '状态: 暂停'));
		expect(f.projects.byPath('项目/青禾.md')?.status).toBe('paused');
	});
	it('英文笔记写 status: paused；已有笔记旧值「已交付」照认，改回进行中', async () => {
		const f = await fixture({ 'Projects/A.md': '---\ntype: project\nstatus: active\n---\n', '项目/旧.md': '---\ntype: 项目\n状态: 已交付\n---\n' });
		await f.actions.setProjectStatus('Projects/A.md', 'paused');
		expect(f.contents.get('Projects/A.md')).toBe('---\ntype: project\nstatus: paused\n---\n');
		expect(f.projects.byPath('项目/旧.md')?.status).toBe('done');
		await f.actions.setProjectStatus('项目/旧.md', 'active');
		expect(f.contents.get('项目/旧.md')).toBe('---\ntype: 项目\n状态: 进行中\n---\n');
	});
	it('没有这个键：按笔记语言在属性区末尾加一行', async () => {
		const f = await fixture({ '项目/甲.md': '---\ntype: 项目\n---\n正文\n', 'Projects/B.md': '---\ntype: project\n---\nbody\n' });
		await f.actions.setProjectStatus('项目/甲.md', 'paused');
		expect(f.contents.get('项目/甲.md')).toBe('---\ntype: 项目\n状态: 暂停\n---\n正文\n');
		await f.actions.setProjectDeadline('Projects/B.md', '2026-12-31');
		expect(f.contents.get('Projects/B.md')).toBe('---\ntype: project\ndeadline: 2026-12-31\n---\nbody\n');
		await undo();
		expect(f.contents.get('Projects/B.md')).toBe('---\ntype: project\n---\nbody\n');
	});
	it('那一行在笔记里已经不是页面上的值：不写，提示', async () => {
		const f = await fixture({ '项目/青禾.md': ZH });
		expect(f.projects.byPath('项目/青禾.md')?.status).toBe('active');
		const changed = ZH.replace('状态: 进行中', '状态: 暂停');
		f.contents.set('项目/青禾.md', changed);
		expect(await f.actions.setProjectStatus('项目/青禾.md', 'done')).toBe(false);
		expect(f.contents.get('项目/青禾.md')).toBe(changed);
		expect(lastToast()).toBe('这一行在笔记里已经变了，没有改动');
	});
	it('设、改、清截止：沿用笔记里已有的键，清掉时键留着；每步都能撤销', async () => {
		const f = await fixture({ '项目/青禾.md': ZH, 'Projects/D.md': '---\ntype: project\ndue: 2026-12-01\n---\n' });
		expect(await f.actions.setProjectDeadline('项目/青禾.md', '2026-12-31')).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe(ZH.replace('截止:\n', '截止: 2026-12-31\n'));
		expect(projectsOverview(f.host, TODAY).active.find((s) => s.project.name === '青禾')?.deadline).toEqual({ date: '2026-12-31', daysLeft: 27, overdue: 0 });
		expect(await f.actions.setProjectDeadline('项目/青禾.md', '2027-01-15')).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe(ZH.replace('截止:\n', '截止: 2027-01-15\n'));
		expect(await f.actions.setProjectDeadline('项目/青禾.md', null)).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe(ZH);
		await undo();
		expect(f.contents.get('项目/青禾.md')).toBe(ZH.replace('截止:\n', '截止: 2027-01-15\n'));
		await f.actions.setProjectDeadline('Projects/D.md', '2026-12-20');
		expect(f.contents.get('Projects/D.md')).toBe('---\ntype: project\ndue: 2026-12-20\n---\n');
	});
});

describe('改终点、加里程碑', () => {
	it('空模板：终点插在属性区后面，总览马上读得到；撤销复原', async () => {
		const f = await fixture();
		const path = (await f.actions.createProject('青禾'))!;
		expect(await f.actions.setProjectGoal(path, '年底前上线')).toBe(true);
		expect(f.contents.get(path)).toBe('---\ntype: 项目\n状态: 进行中\n截止:\n---\n\n年底前上线\n\n## 里程碑\n\n');
		expect(projectsOverview(f.host, TODAY).active[0]!.goal).toBe('年底前上线');
		expect(await f.actions.setProjectGoal(path, '改一句')).toBe(true);
		expect(f.contents.get(path)).toContain('\n\n改一句\n\n## 里程碑');
		await undo();
		expect(f.contents.get(path)).toContain('\n\n年底前上线\n\n## 里程碑');
	});
	it('提示框里的单行终点：只换那一行，保留「> 」；多行的老写法只读不写', async () => {
		const one = '---\ntype: 项目\n---\n> [!info] 定位\n> 旧的定位\n\n正文\n';
		const many = '---\ntype: 项目\n---\n> [!info] 定位\n> 第一行\n> 第二行\n';
		const f = await fixture({ '项目/单行.md': one, '项目/多行.md': many });
		expect(await f.actions.setProjectGoal('项目/单行.md', '新的定位')).toBe(true);
		expect(f.contents.get('项目/单行.md')).toBe(one.replace('> 旧的定位', '> 新的定位'));
		expect(await f.actions.setProjectGoal('项目/多行.md', '想改')).toBe(false);
		expect(f.contents.get('项目/多行.md')).toBe(many);
		expect(projectDetail(f.host, '项目/多行.md', TODAY)?.goalEditable).toBe(false);
	});
	it('加里程碑：写在已有的里程碑标题下最后一行，索引里马上是里程碑；撤销去掉那一行', async () => {
		const before = '---\ntype: 项目\n---\n\n### 🚩 里程碑\n- [x] 原型 📅 2026-11-30 ✅ 2026-11-29\n\n## 进度\n- [ ] 别的\n';
		const f = await fixture({ '项目/青禾.md': before });
		expect(await f.actions.addProjectMilestone('项目/青禾.md', '一期交付', '2026-12-18')).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe(before.replace('✅ 2026-11-29\n', '✅ 2026-11-29\n- [ ] 一期交付 📅 2026-12-18\n'));
		expect(lastToast()).toBe('已添加里程碑');
		const d = projectDetail(f.host, '项目/青禾.md', TODAY)!;
		expect(d.milestones).toEqual({ done: 1, total: 2 });
		expect(d.milestoneList.map((m) => [m.description, m.milestone])).toEqual([['原型', true], ['一期交付', true]]);
		// 里程碑就是那天的一条待办：周视图那天也看得到
		expect(f.index.tasksOn('2026-12-18').map((x) => x.description)).toEqual(['一期交付']);
		await undo();
		expect(f.contents.get('项目/青禾.md')).toBe(before);
	});
	it('没有里程碑标题：中文笔记补「## 里程碑」，英文笔记补「## Milestones」；空名字不写', async () => {
		const f = await fixture({ '项目/甲.md': '---\ntype: 项目\n---\n正文\n', 'Projects/B.md': '---\ntype: project\n---\n' });
		await f.actions.addProjectMilestone('项目/甲.md', '一期');
		expect(f.contents.get('项目/甲.md')).toBe('---\ntype: 项目\n---\n正文\n\n## 里程碑\n\n- [ ] 一期\n');
		await f.actions.addProjectMilestone('Projects/B.md', 'Ship', '2026-12-31');
		expect(f.contents.get('Projects/B.md')).toBe('---\ntype: project\n---\n\n## Milestones\n\n- [ ] Ship 📅 2026-12-31\n');
		vi.mocked(showToast).mockClear();
		expect(await f.actions.addProjectMilestone('项目/甲.md', '   ')).toBe(true);
		expect(showToast).not.toHaveBeenCalled();
	});
	it('勾掉里程碑走现有的勾选：只改那一行，统计跟着变', async () => {
		const f = await fixture({ '项目/青禾.md': '---\ntype: 项目\n---\n## 里程碑\n- [ ] 一期 📅 2026-12-18\n' });
		const m = projectDetail(f.host, '项目/青禾.md', TODAY)!.milestoneList[0]!;
		expect(await f.actions.toggle(m)).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe('---\ntype: 项目\n---\n## 里程碑\n- [x] 一期 📅 2026-12-18 ✅ 2026-12-04\n');
		expect(projectDetail(f.host, '项目/青禾.md', TODAY)!.milestones).toEqual({ done: 1, total: 1 });
	});
});

describe('归到项目：空库也能新建并挂上', () => {
	it('待办：没有这个项目就在同一次写入里新建，一次撤销两步都退', async () => {
		const daily = '日记/2026-12-04.md'; const before = '## 待办\n- [ ] 发需求文档 📅 2026-12-04\n';
		const f = await fixture({ [daily]: before });
		expect(f.projects.list()).toEqual([]);
		const task = f.index.tasksOn(TODAY)[0]!;
		expect(await f.actions.setTaskProject(task, '青禾', isProject(f), true)).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe(projectTemplate('zh'));
		expect(f.contents.get(daily)).toBe('## 待办\n- [ ] 发需求文档 [[项目/青禾|青禾]] 📅 2026-12-04\n');
		expect(lastToast()).toBe('已归到 青禾');
		// 新建的笔记不用等元数据缓存：这条待办马上在新项目的时间线里
		expect(projectDetail(f.host, '项目/青禾.md', TODAY)?.items.map((i) => i.task?.display)).toEqual(['发需求文档']);
		await undo();
		expect(f.contents.get(daily)).toBe(before);
		expect(f.contents.has('项目/青禾.md')).toBe(false);
		expect(f.projects.list()).toEqual([]);
	});
	it('日程：同样新建并挂上，钟点不动；撤销两步都退', async () => {
		const daily = '日记/2026-12-04.md'; const before = '## 日程\n- 14:00 - 15:30 评审会\n';
		const f = await fixture({ [daily]: before });
		const s = f.index.schedulesOn(TODAY)[0]!;
		expect(await f.actions.setScheduleProject(s, daily, '青禾', isProject(f), true)).toBe(true);
		expect(f.contents.get(daily)).toBe('## 日程\n- 14:00 - 15:30 评审会 [[项目/青禾|青禾]]\n');
		expect(projectDetail(f.host, '项目/青禾.md', TODAY)?.schedules).toEqual({ count: 1, minutes: 90 });
		await undo();
		expect(f.contents.get(daily)).toBe(before);
		expect(f.contents.has('项目/青禾.md')).toBe(false);
	});
	it('已有的项目直接挂，不新建；换项目时去掉原来的项目链接', async () => {
		const daily = '日记/2026-12-04.md';
		const f = await fixture({ [daily]: '## 待办\n- [ ] 发需求文档 [[甲]]\n', '项目/甲.md': '---\ntype: 项目\n---\n', '项目/乙.md': '---\ntype: 项目\n---\n' });
		await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, '乙', isProject(f), true);
		expect(f.contents.get(daily)).toBe('## 待办\n- [ ] 发需求文档 [[项目/乙|乙]]\n');
		expect(f.contents.size).toBe(3);
		await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, null, isProject(f));
		expect(f.contents.get(daily)).toBe('## 待办\n- [ ] 发需求文档\n');
	});
	it('同名的普通笔记已存在：只挂链接不建，提示没有新建项目', async () => {
		const daily = '日记/2026-12-04.md';
		const f = await fixture({ [daily]: '## 待办\n- [ ] 发需求文档\n', '项目/青禾.md': '普通笔记\n' });
		expect(await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, '青禾', isProject(f), true)).toBe(true);
		expect(f.contents.get(daily)).toBe('## 待办\n- [ ] 发需求文档 [[项目/青禾|青禾]]\n');
		expect(f.contents.get('项目/青禾.md')).toBe('普通笔记\n');
		expect(lastToast()).toBe('已有同名笔记，没有新建项目');
	});
	it('不带「新建」又找不到项目：不写', async () => {
		const daily = '日记/2026-12-04.md'; const before = '## 待办\n- [ ] 发需求文档\n';
		const f = await fixture({ [daily]: before });
		expect(await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, '没有的项目', isProject(f))).toBe(false);
		expect(f.contents.get(daily)).toBe(before);
		expect(f.contents.size).toBe(1);
	});
	it('输入框里写了 [[新项目]] 的待办：同一次写入里把项目笔记建出来，一次撤销都退', async () => {
		const f = await fixture();
		const daily = '日记/2026年12月/2026-W49/2026-12-04.md';
		expect(await f.actions.addTask(TODAY, '约技术对接口 [[青禾]]', { newProjects: ['青禾'] })).toBe(true);
		expect(f.contents.get('项目/青禾.md')).toBe(projectTemplate('zh'));
		expect(f.contents.get(daily)).toContain('- [ ] 约技术对接口 [[青禾]]');
		expect(projectDetail(f.host, '项目/青禾.md', TODAY)?.tasks).toEqual({ done: 0, total: 1 });
		await undo();
		expect(f.contents.has('项目/青禾.md')).toBe(false);
		expect(f.contents.has(daily)).toBe(false);
	});
	it('选择框：没打字第一项是「不归任何项目」；打了字且没有同名项目，最后一项是新建；空库没打字时没有选项', () => {
		expect(projectChoices([], '')).toEqual([]);
		expect(projectChoices([], ' 青禾 ')).toEqual([{ name: '青禾', create: true }]);
		expect(projectChoices(['青禾', '开源拆解'], '')).toEqual([{ name: null, create: false }, { name: '青禾', create: false }, { name: '开源拆解', create: false }]);
		expect(projectChoices(['青禾', '开源拆解'], '青')).toEqual([{ name: '青禾', create: false }, { name: '青', create: true }]);
		expect(projectChoices(['青禾', 'Launch'], 'launch')).toEqual([{ name: 'Launch', create: false }]);
	});
});

describe('归到有分类的项目：行内旧分类不再压住项目的颜色', () => {
	const daily = '日记/2026-12-04.md';
	const notes = {
		[daily]: '## 日程\n- 17:45 - 18:45 录制试音样片 #工作 #Claude [[旧项目]]\n## 待办\n- [ ] 剪样片 #工作 #Claude [[旧项目]]\n',
		'项目/旧项目.md': '---\ntype: 项目\nlexdays-category: 工作\n---\n',
		'项目/新项目.md': '---\ntype: 项目\nlexdays-category: 个人\n---\n',
		'项目/无分类.md': '---\ntype: 项目\n---\n',
	};
	const color = (f: Awaited<ReturnType<typeof fixture>>, text: string) => f.projects.categoryFor(text, f.settings.categories, daily)?.color ?? null;

	it('日程和待办改到橙色项目：去掉 #工作，#Claude 原样留着，颜色马上变橙；撤销复原', async () => {
		const f = await fixture(notes);
		await f.actions.setScheduleProject(f.index.schedulesOn(TODAY)[0]!, daily, '新项目', isProject(f));
		const undoSchedule = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, '新项目', isProject(f));
		expect(f.contents.get(daily)).toBe('## 日程\n- 17:45 - 18:45 录制试音样片 #Claude [[项目/新项目|新项目]]\n## 待办\n- [ ] 剪样片 #Claude [[项目/新项目|新项目]]\n');
		expect(color(f, f.index.schedulesOn(TODAY)[0]!.title)).toBe('orange');
		expect(color(f, f.index.tasksOn(TODAY)[0]!.body)).toBe('orange');
		await undo();
		expect(undoSchedule).toBeTypeOf('function');
		await undoSchedule!();
		expect(f.contents.get(daily)).toBe(notes[daily]);
	});
	it('之后再用「分类…」单独指定，照样写回行内、照样优先', async () => {
		const f = await fixture(notes);
		await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, '新项目', isProject(f));
		await f.actions.setCategory({ kind: 'task', task: f.index.tasksOn(TODAY)[0]! }, '生活');
		expect(f.contents.get(daily)).toContain('- [ ] 剪样片 #Claude [[项目/新项目|新项目]] #生活');
		expect(color(f, f.index.tasksOn(TODAY)[0]!.body)).toBe('green');
	});
	it('改到没有分类的项目、或不归项目：用户自己写的分类标签不动', async () => {
		const f = await fixture(notes);
		await f.actions.setScheduleProject(f.index.schedulesOn(TODAY)[0]!, daily, '无分类', isProject(f));
		await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, null, isProject(f));
		expect(f.contents.get(daily)).toBe('## 日程\n- 17:45 - 18:45 录制试音样片 #工作 #Claude [[项目/无分类|无分类]]\n## 待办\n- [ ] 剪样片 #工作 #Claude\n');
	});
	it('行内分类和新项目同一个：不动', async () => {
		const f = await fixture({ ...notes, '项目/新项目.md': '---\ntype: 项目\nlexdays-category: 工作\n---\n' });
		await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, '新项目', isProject(f));
		expect(f.contents.get(daily)).toContain('- [ ] 剪样片 #工作 #Claude [[项目/新项目|新项目]]');
	});
});

describe('owner 的验收场景：每天里安排的事，在项目汇总页按年月看得到', () => {
	it('今天加一条待办和一条日程并归到项目 → 详情页「2026 年 12 月」下都在；勾掉写回日记那一行，撤销复原', async () => {
		const home = '项目/00. 青禾主页.md';
		const homeText = '---\ntype: 项目\nproject: 青禾\n状态: 进行中\n---\n';
		const f = await fixture({ [home]: homeText, '项目/别的.md': '---\ntype: 项目\n---\n' });
		expect(await f.actions.addProjectTask(home, TODAY, '整理样片评审的口径')).toBe(true);
		const daily = '日记/2026年12月/2026-W49/2026-12-04.md';
		expect(f.contents.get(daily)).toContain('- [ ] 整理样片评审的口径 [[项目/00. 青禾主页|青禾]]');
		await f.actions.addSchedule(TODAY, { start: '10:00', end: '11:00', title: '周会' });
		await f.actions.setScheduleProject(f.index.schedulesOn(TODAY)[0]!, daily, '青禾', isProject(f));
		expect(f.contents.get(daily)).toContain('- 10:00 - 11:00 周会 [[项目/00. 青禾主页|青禾]]');

		const feed = groupFeed(projectDetail(f.host, home, TODAY)!.items, TODAY, { kind: 'all', openOnly: false });
		expect(feed.past.map((m) => [yearMonth(m.ym), m.days.map((d) => [d.date, d.items.map((i) => i.kind)])])).toEqual([['2026 年 12 月', [[TODAY, ['schedule', 'task']]]]]);
		expect(projectDetail(f.host, home, TODAY)).toMatchObject({ tasks: { done: 0, total: 1 }, schedules: { count: 1, minutes: 60 }, first: TODAY, last: TODAY });

		const task = feed.past[0]!.days[0]!.items[1]!.task!;
		const open = f.contents.get(daily)!;
		expect(await f.actions.toggle(task)).toBe(true);
		expect(f.contents.get(daily)).toContain('- [x] 整理样片评审的口径 [[项目/00. 青禾主页|青禾]] ✅ 2026-12-04');
		expect(projectDetail(f.host, home, TODAY)!.tasks).toEqual({ done: 1, total: 1 });
		expect(await f.actions.toggle(f.index.tasksOn(TODAY)[0]!)).toBe(true);
		expect(f.contents.get(daily)).toBe(open);
		// 除了动过的日记，两篇项目笔记一个字都没变
		expect(f.contents.get(home)).toBe(homeText);
		expect(f.contents.get('项目/别的.md')).toBe('---\ntype: 项目\n---\n');
	});
});

describe('设置、文案、视图入口', () => {
	it('「新项目放在」：中文默认「项目」，英文新装「Projects」；沿用当前设置版本并保留旧设置', () => {
		expect(DEFAULT_SETTINGS.projectFolder).toBe('项目');
		expect(initialSettings('zh', false).projectFolder).toBe('项目');
		expect(initialSettings('en', false).projectFolder).toBe('Projects');
		expect(SETTINGS_VERSION).toBe(13);
		const saved = { version: 10, tourSeen: 0, categories: [{ id: '工作', name: '办公', color: 'red' }], projectFolder: '10-项目' };
		expect(migrateSettings(saved)).toMatchObject({ ...saved, version: SETTINGS_VERSION, folderLayout: 'flat' });
		expect(saved.version).toBe(10);
		// 老用户升级：没存过这一项就用默认值补上
		expect(Object.assign({}, DEFAULT_SETTINGS, migrateSettings({ version: 10, tourSeen: 1, categories: [] }))).toMatchObject({ projectFolder: '项目', tourSeen: 1, categories: [] });
		expect(projectsGroups()[0]).toMatchObject({ heading: '项目笔记', items: expect.arrayContaining([{ name: '新项目放在', control: { type: 'folder', key: 'projectFolder', placeholder: '项目' } }]) });
	});
	it('项目页的文案都有英文', () => {
		const words = ['项目', '所有项目', '打开项目', '新建项目', '查看项目', '新建项目「{n}」', '输入名字，回车新建项目', '项目名', '还没有项目', '已新建项目 {p}',
			'已有同名笔记，没有新建项目', '新项目放在', '进行中', '暂停', '已完成', '写一句目标', '截止', '设截止日', '{d} 截止', '{p} 截止', '今天截止', '还有 {n} 天',
			'已超期 {n} 天', '里程碑', '里程碑 {a} / {b}', '时间 {p}%', '添加里程碑', '已添加里程碑', '已完成 {n} 个', '待办 {a} / {b}', '做完 {n}', '没做完 {n}',
			'日程 {n}', '{n} 次', '{h} 小时', '最近 {d}', '{n} 天没动', '全部', '只看没做完的', '没有日期', '更早', '还有 {n} 个'];
		setLang('en');
		for (const w of words) expect(t(w), w).not.toBe(w);
		expect(t('已完成')).toBe('Done');
		expect(yearMonth('2026-12')).toBe('December 2026');
		setLang('zh');
		expect(yearMonth('2026-12')).toBe('2026 年 12 月');
		expect(t('已超期 {n} 天', { n: 3 })).toBe('已超期 3 天');
	});
	it('手账视图多一种 projects 模式：记住看的是哪个项目，回总览时清掉，日期不动', async () => {
		const view = new PlannerView({} as WorkspaceLeaf, { settings: { defaultView: 'week' } } as LexDaysPlugin);
		const show = vi.fn(); Object.assign(view, { date: TODAY, component: { show } });
		view.show({ mode: 'projects', project: '项目/青禾.md' });
		expect(view.getState()).toEqual({ date: TODAY, mode: 'projects', project: '项目/青禾.md' });
		expect(show).toHaveBeenLastCalledWith({ date: TODAY, mode: 'projects', project: '项目/青禾.md' });
		view.show({ project: null });
		expect(view.getState()).toEqual({ date: TODAY, mode: 'projects' });
		expect(show).toHaveBeenLastCalledWith({ date: TODAY, mode: 'projects', project: null });
		// 重开 Obsidian：存下来的状态原样恢复
		await view.setState({ date: TODAY, mode: 'projects', project: '项目/青禾.md' }, {} as ViewStateResult);
		expect(view.getState()).toEqual({ date: TODAY, mode: 'projects', project: '项目/青禾.md' });
		view.show({ mode: 'week' });
		expect(show).toHaveBeenLastCalledWith({ date: TODAY, mode: 'week' });
		expect(view.getState()).toMatchObject({ date: TODAY, mode: 'week' });
	});
});
