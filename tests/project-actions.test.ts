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
import { goalOf, groupFeed, projectTemplate } from '../src/domain/project';
import { DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION } from '../src/settings/defaults';
import { projectsGroups } from '../src/settings/groups';
import { setLang, t, yearMonth } from '../src/i18n';
import { projectDetail, projectsOverview } from '../src/stores/projects';
import { PlannerView } from '../src/views/PlannerView';
import { milestoneDrafts, milestoneEditSession, projectChoices, projectDraft, projectGoalDraft } from '../src/views/shared';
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

describe('项目首行待办的 BOM 与同级边界', () => {
	for (const indent of ['', '  ', '\t']) {
		it.each(['删除', '添加子任务'])('首行缩进 ' + JSON.stringify(indent) + ' 时%s只动首块，撤销逐字还原', async (mode) => {
			const path = '项目/青禾.md', first = '\uFEFF' + indent + '- [ ] First 📅 ' + TODAY;
			const tail = indent + '- [ ] Second 📅 ' + TODAY + '\nTail\n';
			const before = first + '\r\n' + tail;
			const f = await fixture({ [path]: before });
			const tasks = f.index.tasksOn(TODAY);
			expect(tasks.map((task) => task.display)).toEqual(['First', 'Second']);
			const parent = tasks[0]!;
			expect(parent.raw).toBe(first);
			if (mode === '删除') {
				expect(await f.actions.deleteTask(parent)).toBe(true);
				expect(f.contents.get(path)).toBe('\uFEFF' + tail);
			} else {
				expect(await f.actions.addSubtask(parent, 'Probe')).toBe(true);
				expect(f.contents.get(path)).toBe(first + '\r\n' + indent + '\t- [ ] Probe\r\n' + tail);
			}
			await undo();
			expect(f.contents.get(path)).toBe(before);
		});
	}
});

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
	it('「项目放在」改了就建到那里，根目录留空也行；名字里不能做文件名的字符去掉', async () => {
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
	it.each([
		['project', '"sta\\u0074us": active'], ['项目', '"sta\\u0074us": active'],
		['project', '? status\n: active'], ['project', '"dead\\u006cine":'],
		['project', '? due\n:'], ['项目', '"\\u72b6\\u6001": 进行中'],
	])('无法原地定位 %s 的 %j，禁止追加同名键或语言别名', async (type, field) => {
		const path = '项目/甲.md';
		const before = '\uFEFF---\r\ntype: ' + type + '\nabout: |\n  note\n  ---\n' + field + '\r\n---\nOriginal';
		const f = await fixture({ [path]: before });
		const ok = field.includes('dead') || field.includes('due')
			? await f.actions.setProjectDeadline(path, TODAY) : await f.actions.setProjectStatus(path, 'paused');
		expect(ok).toBe(false);
		expect(f.contents.get(path)).toBe(before);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[1]).toBeUndefined();
	});

	it.each(['分类', '新增', '修改', '清空'])('无属性区首行 BOM %s后仍在文件头，并可逐字撤销', async (mode) => {
		const path = '项目/甲.md', tail = '## Tasks\r\n- [ ] A\n';
		const before = '\uFEFF' + (mode === '新增' ? '' : 'Original\r\n\r\n') + tail;
		const f = await fixture({ [path]: before });
		const id = f.settings.categories[0]!.id;
		const ok = mode === '分类' ? await f.actions.setCategory({ kind: 'project', path }, id)
			: await f.actions.setProjectGoal(path, mode === '清空' ? '' : 'Probe');
		expect(ok).toBe(true);
		const after = f.contents.get(path)!;
		expect(after.split('\uFEFF')).toHaveLength(2);
		if (mode === '分类') {
			expect(after.startsWith('\uFEFF---\r\n')).toBe(true);
			expect(after.endsWith(before.slice(1))).toBe(true);
		} else expect(after).toBe('\uFEFF' + (mode === '清空' ? '' : 'Probe\r\n\r\n') + tail);
		await undo();
		expect(f.contents.get(path)).toBe(before);
	});

	it.each(['  ~~~md\n  code\n', '  <!--\n', '  text %%\n', '  ## Private\n', '  ~~~md\n  code\n  ~~~\n'])('只写入父项下可见的新子项 %j', async (block) => {
		const path = '项目/甲.md', before = '- [ ] First 📅 ' + TODAY + '\n  - [ ] Probe\n' + block;
		const f = await fixture({ [path]: before });
		const task = () => f.index.tasksOn(TODAY)[0]!;
		f.settings.skipHeadings = ['## Private'];
		const allowed = block.endsWith('  ~~~\n');
		expect(await f.actions.addSubtask(task(), 'Probe')).toBe(allowed);
		if (allowed) {
			expect(task().subtasks?.map((s) => s.text)).toEqual(['Probe', 'Probe']);
			await undo();
		}
		expect(f.contents.get(path)).toBe(before);
	});

	it.each(['状态', '截止', '目标', '里程碑', '新待办', '收集箱', '项目待办', '子任务', '删除'])('未闭合的属性区拒绝%s写入，原文不变', async (kind) => {
		const path = '项目/青禾.md', daily = '日记/2026-12-04.md', inbox = 'LexDays Inbox.md';
		const row = '- [ ] P 📅 ' + TODAY + '\n  - [ ] A\n';
		const broken = '\uFEFF---\r\nabout: |\n  preserved\n' + row;
		const f = await fixture({ [path]: row, [daily]: broken, [inbox]: broken });
		const task = f.index.tasksOn(TODAY).find((t) => t.path === path)!;
		const a = f.actions;
		f.contents.set(path, broken);
		const result = await ({
			状态: () => a.setProjectStatus(path, 'paused'), 截止: () => a.setProjectDeadline(path, TODAY),
			目标: () => a.setProjectGoal(path, 'new'), 里程碑: () => a.addProjectMilestone(path, 'new', TODAY),
			新待办: () => a.addTask(TODAY, 'new'), 收集箱: () => a.addInboxTask('new'),
			项目待办: () => a.addProjectTask(path, TODAY, 'new'),
			子任务: () => a.deleteSubItem(task, task.subtasks![0]!), 删除: () => a.deleteTask(task),
		} as Record<string, () => Promise<boolean>>)[kind]!();
		expect(result).toBe(false);
		expect(Object.fromEntries(f.contents)).toEqual({ [path]: broken, [daily]: broken, [inbox]: broken });
	});

	it.each(['type: project\n', ''])('带 BOM 的主页 %j 不索引属性里的任务，状态和截止各自可撤销', async (type) => {
		const path = '项目/青禾.md';
		const head = '\uFEFF---\r\n' + type + 'about: |\n  - [ ] First 📅 ' + TODAY + '\r\n    - [ ] A\n';
		const tail = '---\r\nOriginal\n';
		const f = await fixture({ [path]: head + tail });
		expect(f.index.tasksOn(TODAY)).toEqual([]);
		expect(f.projects.byPath(path)).toBeDefined();
		expect(await f.actions.setProjectStatus(path, 'paused')).toBe(true);
		expect(f.contents.get(path)).toBe(head + (type ? 'status: paused\n' : '状态: 暂停\n') + tail);
		await undo();
		expect(f.contents.get(path)).toBe(head + tail);
		expect(await f.actions.setProjectDeadline(path, TODAY)).toBe(true);
		expect(f.contents.get(path)).toBe(head + (type ? 'deadline: ' : '截止: ') + TODAY + '\n' + tail);
		await undo();
		expect(f.contents.get(path)).toBe(head + tail);
	});

	it.each([
		['status', 'status: "active"', 'status: "Waiting for client"'],
		['status', 'status: active', "status: 'active'"],
		['status', '', 'status:'],
		['deadline', 'deadline: "2026-12-25"', 'deadline: "2026-12-25T18:15:00"'],
		['deadline', 'due: 2026-12-25', 'deadline: 2026-12-25'],
		['category', 'lexdays-category: work', 'lexdays-category: "work"'],
		['category', 'tags: [work]', 'tags: [work] # user'],
	])('排队前记录 %s 原行，等待期间改成 %s → %s 即拒写', async (kind, initial, replacement) => {
		const path = '项目/青禾.md', note = (line: string) => '---\ntype: project\n' + line + '\n---\nBody\n';
		const f = await fixture({ [path]: note(initial) });
		const id = f.settings.categories.find((c) => c.id !== 'work')!.id;
		const write = kind === 'status' ? f.actions.setProjectStatus(path, 'paused')
			: kind === 'deadline' ? f.actions.setProjectDeadline(path, '2026-12-28')
				: f.actions.setCategory({ kind: 'project', path }, id);
		f.contents.set(path, note(replacement));
		expect(await write).toBe(false);
		expect(f.contents.get(path)).toBe(note(replacement));
		expect(lastToast()).toBe('这一行在笔记里已经变了，没有改动');
	});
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

describe('同一主页连续编辑目标', () => {
	it.each(['Alpha', 'Gamma', 'Original'])('连续提交 Alpha、Beta、%s 时按输入轮次排队', async (last) => {
		const path = '项目/甲.md', f = await fixture({ [path]: 'Original\n' });
		const draft = projectGoalDraft(), current = () => f.index.projectGoal(path) ?? null;
		const save = vi.spyOn(f.actions, 'setProjectGoal');
		const writes = ['Alpha', 'Beta', last].map((text) => {
			draft.focus(current());
			draft.value = text;
			return draft.submit(f.actions, path, f.projects.selectedFile(path)!, () => true, current);
		});
		await writes[0];
		expect(draft.value).toBe(last);
		await Promise.all(writes);
		expect(save.mock.calls.map((c) => c[1])).toEqual(['Alpha', 'Beta', last]);
		expect(f.contents.get(path)).toBe(last + '\n');
		expect(draft.value).toBeNull();
		expect(draft.conflict).toBeNull();
	});

	it('中途输入不同文字再改回，旧请求不清空未提交的新一轮，同轮只提交一次', async () => {
		const draft = projectDraft('');
		draft.value = 'Alpha';
		const write = vi.fn(async () => true);
		const old = draft.save(write);
		draft.value = 'Beta';
		draft.value = 'Alpha';
		await old;
		expect(draft.value).toBe('Alpha');
		await Promise.all([draft.save(write), draft.save(write)]);
		expect(write).toHaveBeenCalledTimes(2);
	});

	it.each(['拒写后才通知', '未提交转多行', '编辑中单行变化'])('%s，保留可复制的草稿，重新聚焦只编辑外部原行', async (mode) => {
		const path = '项目/甲.md', f = await fixture({ [path]: 'Original\n' });
		const draft = projectGoalDraft(), file = f.projects.selectedFile(path)!;
		const old = goalOf('Original'), latest = goalOf('External');
		draft.focus(old);
		draft.value = 'Local text';
		f.contents.set(path, 'External\n');
		if (mode === '拒写后才通知') {
			expect(await draft.submit(f.actions, path, file, () => true, () => old)).toBe(false);
			expect(draft.value).toBe('Local text');
		}
		draft.sync(mode === '未提交转多行' ? goalOf('External\nNext') : latest, mode !== '拒写后才通知');
		expect(draft.conflict).toBe('Local text');
		draft.sync(latest, false);
		draft.focus(latest);
		expect(draft.value).toBe('External');
		expect(draft.conflict).toBe('Local text');
		draft.value = 'Local text';
		expect(await draft.submit(f.actions, path, file, () => true, () => latest)).toBe(true);
		expect(draft.conflict).toBe('Local text');
	});

	it('冲突草稿保留到手动关闭，第二次冲突不覆盖第一份', () => {
		const draft = projectGoalDraft();
		draft.focus(goalOf('Before'));
		draft.value = 'First';
		draft.sync(goalOf('External'), true);
		expect(draft.value).toBe('First');
		draft.focus(goalOf('External'));
		draft.value = 'Second';
		draft.sync(goalOf('New\nMore'), false);
		expect(draft.conflicts).toEqual(['First', 'Second']);
		draft.conflicts.splice(0, 1);
		draft.focus(goalOf('New'));
		expect(draft.value).toBe('New');
		expect(draft.conflicts).toEqual(['Second']);
	});

	it.each(['在途输入', '在途提交', '在途改回原文', '首笔拒写', '外部改写', '改名后旧输入'])('%s只沿用已经确认的本地原行', async (mode) => {
		const path = '项目/甲.md', note = '---\ntype: project\n---\n> [!info] Goal\n> Original\n';
		const f = await fixture({ [path]: note });
		const file = f.projects.selectedFile(path)!;
		const current = () => f.index.projectGoal(path) ?? null;
		const draft = projectGoalDraft();
		let active = true;
		const submit = () => draft.submit(f.actions, path, file, () => active, current);
		let release!: () => void, arrive!: () => void;
		const hold = new Promise<void>((resolve) => { release = resolve; });
		const started = new Promise<void>((resolve) => { arrive = resolve; });
		const process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (target, fn) => {
			arrive();
			await hold;
			if (mode === '首笔拒写') throw new Error('rejected');
			await process(target, fn);
		});
		draft.focus(current());
		draft.value = 'First goal';
		const first = submit();
		await started;
		draft.focus(current());
		const second = mode === '在途改回原文' ? 'Original' : 'Second draft';
		draft.value = second;
		const queued = ['在途提交', '在途改回原文', '改名后旧输入'].includes(mode) ? submit() : null;
		if (mode === '改名后旧输入') active = false;
		release();
		await first;
		if (!queued) expect(draft.value).toBe('Second draft');
		if (mode === '外部改写') {
			f.contents.set(path, note.replace('Original', 'External'));
			await f.index.build();
		}
		const saved = await (queued ?? submit());
		const expected = mode === '外部改写' ? 'External' : active ? second : 'First goal';
		expect(saved).toBe(expected === second);
		expect(f.contents.get(path)).toBe(note.replace('Original', expected));
		if (active) expect(draft.value).toBeNull();
		expect(draft.conflict).toBe(mode === '外部改写' ? 'Second draft' : null);
	});
});

describe('里程碑写入位置与索引一致', () => {
	const path = '项目/甲.md', head = '---\ntype: project\n---\nOriginal\n\n';
	const row = '- [ ] Candidate 📅 ' + TODAY;
	it.each([
		'## Private\n   ### Milestones\n',
		'## Private\n### Milestones\n',
		'## Private\n### Milestones\n## Public\n### Milestones\n',
		'## Milestones\n### Private\n',
	])('跳过私有子节，新增真实可见的里程碑并撤销 %j', async (tail) => {
		const f = await fixture({ [path]: head + tail });
		f.settings.skipHeadings = ['## Private', '### Private'];
		expect(await f.actions.addProjectMilestone(path, 'Candidate', TODAY)).toBe(true);
		const tasks = f.index.tasksOn(TODAY).filter((t) => t.milestone && t.path === path);
		expect(tasks.map((t) => t.raw)).toEqual([row]);
		const next = f.contents.get(path)!;
		if (tail.includes('## Public')) expect(next.indexOf(row)).toBeGreaterThan(next.indexOf('## Public'));
		else if (tail.includes('### Private')) expect(next.indexOf(row)).toBeLessThan(next.indexOf('### Private'));
		else expect(next).toContain(tail + '\n## Milestones\n');
		await undo();
		expect(f.contents.get(path)).toBe(head + tail);
	});

	it.each(['# Private\n', '~~~md\n', '- [ ] Parent\n    ~~~md\n', '<!--\n', 'text <!--', 'text %%\n',
		'<!-- lexvoice-daily-overview -->\n', '## Milestones\n' + row + '\ntext %%\n',
	])('无可见落点不写，重名旧行不算成功，保留草稿 %j', async (tail) => {
		const f = await fixture({ [path]: head + tail });
		f.settings.skipHeadings = ['# Private'];
		const draft = projectDraft('');
		draft.value = 'Candidate';
		expect(await draft.save((text) => f.actions.addProjectMilestone(path, text, TODAY))).toBe(false);
		expect(f.contents.get(path)).toBe(head + tail);
		expect(draft.value).toBe('Candidate');
	});
});

describe('里程碑原块与编辑期间的刷新', () => {
	const path = '项目/青禾.md', head = '---\ntype: project\n---\n## 里程碑\n';
	const row = '- [ ] 一期 📅 2026-12-18\n';
	const a = row + '  - [ ] A\n', b = row + '  - [ ] B\n';
	const checked = (body: string) => body.replace(row.trim(), `- [x] 一期 📅 2026-12-18 ✅ ${TODAY}`);

	async function editing(blocks: string) {
		const f = await fixture({ [path]: head + blocks });
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		const milestones = () => projectDetail(f.host, path, TODAY)!.milestoneList;
		const task = milestones()[0]!;
		const refresh = async (body: string) => {
			f.contents.set(path, head + body);
			await f.index.onChanged(file as never, head + body, f.cache(file));
		};
		return { ...f, task, milestones, refresh };
	}

	const today = '2026-12-21';
	const moved = (s: string) => s.replaceAll('2026-12-18', today);
	const first = row.replace('一期', 'New');
	it.each([false, true])('失焦提交只在原里程碑显示在途文字，结算后按结果恢复，保存 %s', async (ok) => {
		const f = await editing(a + b), drafts = milestoneDrafts();
		const session = drafts.start(f.task, f), close = vi.fn();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const write = f.actions.editTaskText.bind(f.actions);
		vi.spyOn(f.actions, 'editTaskText').mockImplementationOnce(async (...args) => {
			await gate;
			return ok && write(...args);
		});
		const saving = drafts.submit(session, 'Pending draft', () => true, close);
		await Promise.resolve();
		expect(close).toHaveBeenCalledTimes(1);
		expect(drafts.failed).toEqual([]);
		await f.refresh(a + b);
		const [one, two] = f.milestones();
		expect(drafts.pending(one!, f.index)).toBe('Pending draft');
		expect(drafts.pending(two!, f.index)).toBeUndefined();
		release();
		await saving;
		expect(drafts.pending(one!, f.index)).toBeUndefined();
		expect(drafts.failed.map((draft) => draft.value)).toEqual(ok ? [] : ['Pending draft']);
		expect(f.contents.get(path)).toBe(head + (ok ? a.replace('一期', 'Pending draft') : a) + b);
	});

	it.each(['已拒写', '在途'])('第一条改名%s，另一条打开、拒写、重试都不影响第一稿', async (timing) => {
		const other = row.replace('一期', '另一期'), body = row + other;
		const f = await editing(body), drafts = milestoneDrafts();
		const one = drafts.start(f.task, f);
		let reject!: () => void;
		const wait = new Promise<boolean>((resolve) => { reject = () => resolve(false); });
		vi.spyOn(f.actions, 'editTaskText').mockReturnValueOnce(wait).mockResolvedValueOnce(false);
		const saving = drafts.submit(one, '第一稿', () => true, vi.fn());
		await Promise.resolve();
		expect(drafts.entries.get(one)).toBe('pending');
		if (timing === '已拒写') { reject(); await saving; }
		await f.refresh(body);
		const two = drafts.start(f.milestones()[1]!, f);
		await drafts.submit(two, '第二稿', () => true, vi.fn());
		if (timing === '在途') { reject(); await saving; }
		expect([...drafts.entries].map(([session, status]) => [session.value, status])).toEqual([['第一稿', 'failed'], ['第二稿', 'failed']]);
		expect(f.contents.get(path)).toBe(head + body);
		await drafts.retry(two);
		expect(f.contents.get(path)).toBe(head + row + other.replace('另一期', '第二稿'));
		expect([...drafts.entries.keys()]).toEqual([one]);
		await drafts.retry(one);
		expect(f.contents.get(path)).toBe(head + body.replace('另一期', '第二稿').replace('一期', '第一稿'));
		expect(drafts.entries.size).toBe(0);
	});

	it.each(['重开原项', '放弃', '切换项目'])('里程碑改名迟到的拒写不会恢复已清理的草稿：%s', async (mode) => {
		const f = await editing(a + b), drafts = milestoneDrafts();
		const one = drafts.start(f.task, f);
		let reject!: () => void;
		vi.spyOn(f.actions, 'editTaskText').mockImplementationOnce(() => new Promise((resolve) => { reject = () => resolve(false); }));
		const saving = drafts.submit(one, '第一稿', () => true, vi.fn());
		await Promise.resolve();
		await f.refresh(first + a + b);
		const rows = f.milestones();
		drafts.start(rows[0]!, f);
		drafts.start(rows[2]!, f);
		expect(drafts.entries.get(one)).toBe('pending');
		if (mode === '重开原项') drafts.start(rows[1]!, f);
		else if (mode === '放弃') drafts.entries.delete(one);
		else drafts.entries.clear();
		reject();
		await saving;
		expect(drafts.entries.size).toBe(0);
		expect(f.contents.get(path)).toBe(head + first + a + b);
	});

	it('两个同文整块各自留稿，刷新后重开其中一条不清另一条', async () => {
		const f = await editing(a + a), drafts = milestoneDrafts();
		vi.spyOn(f.actions, 'editTaskText').mockResolvedValue(false);
		for (const [i, task] of f.milestones().entries()) {
			await drafts.submit(drafts.start(task, f), '草稿' + i, () => true, vi.fn());
		}
		expect(drafts.entries.size).toBe(2);
		await f.refresh(a + a);
		drafts.start(f.milestones()[0]!, f);
		expect([...drafts.entries.keys()].map((draft) => draft.value)).toEqual(['草稿1']);
	});

	it('嵌套围栏前和内部的空行不截断父块，兄弟项仍可单删和撤销', async () => {
		const body = row + '  - [ ] kept\n\n    ~~~\n\n    - [ ] A\n    ~~~\n  - [ ] B\n';
		const f = await editing(body);
		expect(f.task.subtasks?.map((s) => s.text)).toEqual(['kept', 'B']);
		expect(await f.actions.deleteSubItem(f.task, f.task.subtasks![1]!)).toBe(true);
		expect(f.contents.get(path)).toBe(head + body.replace('  - [ ] B\n', ''));
		await undo();
		expect(f.contents.get(path)).toBe(head + body);
	});
	it.each(['    ', '     ', '\t'])('围栏 %j 内的 A 不可操作，真实子任务 B 能删并逐字撤销', async (indent) => {
		const body = row + ['~~~', '## Private', '- [ ] A', '~~~'].map((s) => indent + s + '\r\n').join('') + '  - [ ] B\n';
		const f = await editing(body);
		expect(f.task.subtasks?.map((s) => s.text)).toEqual(['B']);
		expect(await f.actions.deleteSubItem(f.task, f.task.subtasks![0]!)).toBe(true);
		expect(f.contents.get(path)).toBe(head + body.replace('  - [ ] B\n', ''));
		await undo();
		expect(f.contents.get(path)).toBe(head + body);
	});
	for (const failure of ['拒写', '抛错']) {
		it.each(['目标', '新增里程碑', '新增待办'])(failure + '后保留%s原文，再次保存成功才清空', async (field) => {
			const f = await editing(a);
			const empty = field === '目标' ? null : '';
			const draft = projectDraft(empty);
			draft.value = '  R34 draft  ';
			const write = field === '目标' ? (s: string) => f.actions.setProjectGoal(path, s)
				: field === '新增里程碑' ? (s: string) => f.actions.addProjectMilestone(path, s)
					: (s: string) => f.actions.addProjectTask(path, TODAY, s);
			if (failure === '拒写') vi.spyOn(f.rawApp.vault, 'process').mockRejectedValueOnce(new Error('rejected'));
			expect(await draft.save(failure === '拒写' ? write : () => { throw new Error('failed'); })).toBe(false);
			await f.index.build();
			expect(draft.value).toBe('  R34 draft  ');
			expect(await draft.save(write)).toBe(true);
			expect(draft.value).toBe(empty);
			expect([...f.contents.values()].some((s) => s.includes('R34 draft'))).toBe(true);
		});

		it(failure + '后里程碑改名保留可重试的输入，不持有编辑引用', async () => {
			const f = await editing(a);
			const edit = f.index.beginMilestoneEdit(f.task);
			if (failure === '拒写') vi.spyOn(f.rawApp.vault, 'process').mockRejectedValueOnce(new Error('rejected'));
			else vi.spyOn(f.actions, 'editTaskText').mockRejectedValueOnce(new Error('failed'));
			const session = milestoneEditSession(f.task, f.actions);
			expect(await session.submit('  R34 draft  ', () => true, edit.stop)).toBe(false);
			expect(f.index['milestoneEdits'].size).toBe(0);
			expect(session.value).toBe('  R34 draft  ');
			await f.refresh(a);
			expect(await session.retry()).toBe(true);
			expect(f.contents.get(path)).toBe(head + a.replace('一期', 'R34 draft'));
			expect(f.index['milestoneEdits'].size).toBe(0);
		});
	}

	it('在途重复按回车只提交一次，旧请求成功不清空后输入的文字', async () => {
		const draft = projectDraft('');
		draft.value = 'first';
		let release!: (ok: boolean) => void;
		const write = vi.fn(() => new Promise<boolean>((resolve) => { release = resolve; }));
		const firstSave = draft.save(write);
		void draft.save(write);
		expect(write).toHaveBeenCalledTimes(1);
		draft.value = 'second';
		release(true);
		await firstSave;
		expect(draft.value).toBe('second');
	});
	for (const kind of ['回滚', '撤销预演', '撤销落盘']) {
		it.each(['type: journal', '"type": minutes', "'type': journal"])(kind + '拒绝未送达通知的 %s', async (type) => {
			const f = await editing(first + a);
			const live = head.replace('type: project', type) + first.replace('New', 'User') + moved(a);
			const process = f.rawApp.vault.process;
			let calls = 0;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
				if (++calls === 2 && kind !== '撤销预演') f.contents.set(path, live);
				await process(file, fn);
			});
			if (kind === '回滚') expect(await f.actions.rescheduleAll(f.milestones(), today)).toBe(false);
			else {
				expect(await f.actions.reschedule(f.milestones()[1]!, today)).toBe(true);
				if (kind === '撤销预演') f.contents.set(path, live);
				await undo();
			}
			expect(f.contents.get(path)).toBe(live);
			if (kind === '撤销预演') expect(calls).toBe(1);
		});
	}
	it('无类型旧主页可正常改期、撤销，新增显式非项目类型后拒写', async () => {
		const body = head.replace('type: project', 'title: X') + a;
		const f = await fixture({ [path]: body });
		const get = () => projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
		expect(await f.actions.reschedule(get(), today)).toBe(true);
		await undo();
		expect(f.contents.get(path)).toBe(body);
		const task = get(), live = body.replace('title: X', 'type: minutes');
		f.contents.set(path, live);
		expect(await f.actions.deleteSubItem(task, task.subtasks![0]!)).toBe(false);
		expect(f.contents.get(path)).toBe(live);
	});
	for (const rejected of [true, false]) {
		it.each(['删除', '越节', '改子行'])((rejected ? '拒写' : '写入成功') + '前%s再复原时不能让已排队的旧引用恢复有效', async (kind) => {
			const f = await editing(first + a);
			const [peer, old] = f.milestones();
			let queued!: Promise<boolean>;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (_, fn) => {
				const proposed = fn(head + first + a);
				expect(proposed).toContain('Temp');
				expect(f.index.projectTask(old!)?.line).toBe(old!.line);
				queued = f.actions.deleteSubItem(old!, old!.subtasks![0]!);
				await f.refresh(first + (kind === '删除' ? '' : kind === '越节' ? '## 待办\n' + a : b));
				await f.refresh(first + a);
				if (rejected) throw new Error('disk rejected');
				f.contents.set(path, proposed);
			});
			expect(await f.actions.addSubtask(peer!, 'Temp')).toBe(!rejected);
			expect(await queued).toBe(false);
			expect(f.contents.get(path)).toBe(head + first + (rejected ? '' : '\t- [ ] Temp\n') + a);
		});
	}

	it('已确认的整块删除只有在对应撤销落盘后才允许旧父子引用继续写', async () => {
		const f = await editing(a + first);
		expect(await f.actions.deleteTask(f.task)).toBe(true);
		const revert = vi.mocked(showToast).mock.calls.at(-1)![1]!;
		expect(await f.actions.deleteSubItem(f.task, f.task.subtasks![0]!)).toBe(false);
		await revert();
		expect(f.contents.get(path)).toBe(head + a + first);
		expect(await f.actions.deleteSubItem(f.task, f.task.subtasks![0]!)).toBe(true);
		expect(f.contents.get(path)).toBe(head + row + first);
	});

	it('撤销在途时收到删除和重建，宿主拒写也不能恢复旧子项引用', async () => {
		const f = await editing(a);
		expect(await f.actions.addSubtask(f.task, 'Temp')).toBe(true);
		const written = f.contents.get(path)!;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (_, fn) => {
			expect(fn(written)).toBe(head + a);
			await f.refresh('');
			await f.refresh(written.slice(head.length));
			throw new Error('disk rejected');
		});
		await undo();
		expect(await f.actions.deleteSubItem(f.task, f.task.subtasks![0]!)).toBe(false);
		expect(f.contents.get(path)).toBe(written);
	});

	it('宿主先通知候选正文再拒写，已确认快照和索引均保留原文', async () => {
		const f = await editing(a);
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (_, fn) => {
			const proposed = fn(head + a);
			await f.index.onChanged(file as never, proposed, f.cache(file));
			expect(f.index.projectTask(f.task)?.children).toBe('  - [ ] A');
			throw new Error('disk rejected');
		});
		expect(await f.actions.addSubtask(f.task, 'Temp')).toBe(false);
		expect(f.milestones()[0]!.subtasks).toHaveLength(1);
		expect(await f.actions.deleteSubItem(f.task, f.task.subtasks![0]!)).toBe(true);
		expect(f.contents.get(path)).toBe(head + row);
	});

	for (const fail of [true, false]) {
		it.each([
			['## Private', 'End'],
			['<!-- lexvoice-daily-overview -->', '<!-- lexvoice-daily-overview-end -->'],
			['<!--', '-->'],
			['~~~', '~~~'],
		])((fail ? '自动回滚' : '撤销') + '须从实时全文排除 %s 内的待办，即使未收到通知', async (start, end) => {
			const body = first + '## 待办\n' + a + 'End\n';
			const f = await editing(body);
			f.settings.skipHeadings = ['## Private'];
			await f.index.refreshStorageSettings();
			const process = f.rawApp.vault.process;
			const middle = head + (fail ? first.replace('New', 'User') : first) + start + '\n' + moved(a) + end + '\n';
			let calls = 0;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
				if (++calls === 2) f.contents.set(path, middle);
				await process(file, fn);
			});
			expect(await f.actions.rescheduleAll(f.index.overdue(today, ''), today)).toBe(!fail);
			if (!fail) await undo();
			expect(f.contents.get(path)).toBe(fail ? middle : middle.replace(first, moved(first)));
			expect(lastToast()).toBe('笔记在这之后又改过，没有撤销');
		});
	}
	it.each(['改名往返', '重建索引', '异文恢复', '替换后复位'])('空窗期%s后，原引用不能修改复位的块', async (kind) => {
		const f = await editing(a);
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		const renamed = '项目/新名.md';
		if (kind === '改名往返' || kind === '替换后复位') {
			await f.rawApp.fileManager.renameFile(file, renamed);
			if (kind === '替换后复位') {
				const other = f.add(path, head + a);
				await f.index.onCreated(other as never);
				await f.rawApp.fileManager.trashFile(other);
			} else await f.index.onRenamed(file as never, path);
			await f.rawApp.fileManager.renameFile(file, path);
			await f.index.onRenamed(file as never, renamed);
		} else if (kind === '重建索引') {
			f.contents.set(path, head);
			await f.index.build();
			await f.refresh(a);
		} else {
			await f.refresh(a.replace('一期', '其他'));
			await f.refresh(a);
		}
		expect(await f.actions.deleteTask(f.task)).toBe(false);
		expect(f.contents.get(path)).toBe(head + a);
		expect(await f.actions.addSubtask(f.milestones()[0]!, 'New')).toBe(true);
	});

	it('同一个引用跟随已核实的父项和子行编辑、撤销、整块平移，其他父项的位置同步推进', async () => {
		const f = await editing(a + first);
		const second = f.milestones()[1]!;
		const sub = f.task.subtasks![0]!;
		expect(await f.actions.editSubItem(f.task, sub, 'B')).toBe(true);
		await undo();
		expect(await f.actions.toggleSubtask(f.task, sub)).toBe(true);
		const done = f.milestones()[0]!.subtasks![0]!;
		expect(await f.actions.deleteSubItem(f.task, done)).toBe(true);
		expect(await f.actions.editTaskText(f.task, '二期')).toBe(true);
		f.index.trigger('updated');
		const shifted = '上方增行\n' + row.replace('一期', '二期') + first;
		await f.refresh(shifted);
		await f.refresh(shifted + '末尾增行\n');
		expect(await f.actions.addSubtask(f.task, 'Beta')).toBe(true);
		expect(await f.actions.reschedule(second, today)).toBe(true);
		expect(f.contents.get(path)).toBe(head + shifted.replace(first, '\t- [ ] Beta\n' + moved(first)) + '末尾增行\n');
	});

	it('在原行后插入逐字相同的新任务再撤销，只失效新任务', async () => {
		const f = await editing(row);
		expect(await f.actions.addTaskAfter(f.task, '一期 📅 2026-12-18')).toBe(true);
		const copy = f.milestones()[1]!;
		expect(f.contents.get(path)).toBe(head + row + row);
		await undo();
		expect(await f.actions.addSubtask(copy, 'X')).toBe(false);
		expect(await f.actions.addSubtask(f.task, 'B')).toBe(true);
		expect(f.contents.get(path)).toBe(head + row + '\t- [ ] B\n');
	});

	for (const fail of [false, true]) {
		const mode = fail ? '失败回滚' : '手动撤销';
		it.each(['删除重建', '换节', '无通知换节', '增加副本再删除', '改子行再恢复', '子行换行'])(mode + '核验每步来源并保留%s', async (kind) => {
			const section = '## Tasks\n', end = 'End\r\n';
			const f = await editing(first + section + a + end);
			const process = f.rawApp.vault.process;
			const top = fail ? first.replace('New', 'User') : first;
			let calls = 0;
			const changed = kind.includes('换节') ? '## Milestones\n' : section;
			const block = kind === '子行换行' ? moved(a).replace('A\n', 'A\r\n') : moved(a);
			const middle = top + changed + block + end;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
				if (++calls === 2) {
					await f.refresh(first + section + moved(a) + end);
					if (kind === '删除重建') await f.refresh(first + section + end);
					if (kind === '增加副本再删除') await f.refresh(first + section + moved(a + a) + end);
					if (kind === '改子行再恢复') await f.refresh(middle.replace('] A', '] B'));
					if (kind === '无通知换节') f.contents.set(path, head + middle);
					else await f.refresh(middle);
				}
				await process(file, fn);
			});
			expect(await f.actions.rescheduleAll(f.index.overdue(today, ''), today)).toBe(!fail);
			if (!fail) await undo();
			if (kind === '子行换行') expect(f.contents.get(path)).toBe(head + middle.replace(today, '2026-12-18'));
			else {
				expect(f.contents.get(path)).toBe(head + middle.replace(top, fail ? top : moved(top)));
				expect(lastToast()).toBe('笔记在这之后又改过，没有撤销');
			}
		});
		it.each(['改正文', '只改换行'])(mode + '逐行保留混合换行和外部%s', async (kind) => {
			const body = first + 'Context\n' + a + 'Tail\r\n';
			const f = await editing(body);
			const external = (s: string) => s.replace('Context\n', kind === '改正文' ? 'Outside\r\n' : 'Context\r\n')
				.replace('New', fail ? 'User' : 'New');
			const process = f.rawApp.vault.process;
			const writes: string[] = [];
			vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
				if (writes.length === 1) f.contents.set(path, external(f.contents.get(path)!));
				await process(file, fn);
				writes.push(f.contents.get(path)!);
			});
			expect(await f.actions.rescheduleAll(f.index.overdue(today, ''), today)).toBe(!fail);
			if (!fail) await undo();
			expect(writes[0]).toBe(head + body.replace(a, moved(a)));
			expect(f.contents.get(path)).toBe(external(head + body));
		});

		it.each([
			['不同子项', a, b],
			['无子项与有子项', row, b],
			['相同主行', row, row],
			['相同整块', a, a],
			['多出续行', a, a + '  详情\n'],
			['保留两块', a, b],
		])(mode + '逐块辨认改期目标，保护未参与改期的同文行（%s）', async (kind, target, sibling) => {
			const keep = kind === '保留两块';
			const f = await editing(first + target + moved(sibling));
			const tasks = f.index.overdue(today, '');
			expect(tasks).toHaveLength(2);
			const process = f.rawApp.vault.process;
			const top = fail ? first.replace('New', 'User') : first;
			const tail = moved(sibling) + 'Outside1\nOutside2\n';
			const middle = head + top + (keep ? moved(target) : '') + tail;
			let calls = 0;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
				if (++calls === 2) {
					expect(f.contents.get(path)).toBe(head + first + moved(target + sibling));
					f.contents.set(path, middle);
				}
				await process(file, fn);
			});
			expect(await f.actions.rescheduleAll(tasks, today)).toBe(!fail);
			if (!fail) await undo();
			expect(f.contents.get(path)).toBe(head + (keep || fail ? top : moved(top)) + (keep ? target : '') + tail);
			expect(lastToast()).toBe(!keep ? '笔记在这之后又改过，没有撤销' : fail ? '这一行在笔记里已经变了，没有改动' : '已撤销');
			expect(calls).toBe(keep || fail ? 3 : 2);
		});

		it.each([
			['不同主行', row, row.replace('一期', 'Last')],
			['相同主行不同子项', a, b],
			['相同完整块', row, row],
		])(mode + '保留两笔改期之间被改写的顶格正文（%s）', async (_, upper, lower) => {
			const body = first + upper + 'Middle note\n' + lower + 'Tail note\n';
			const f = await editing(body);
			const process = f.rawApp.vault.process;
			let calls = 0;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
				if (++calls === 3) {
					const written = head + first + moved(body.slice(first.length));
					expect(f.contents.get(path)).toBe(written);
					f.contents.set(path, written.replace('Middle note', 'User note').replace('New', fail ? 'User' : 'New'));
				}
				await process(file, fn);
			});
			expect(await f.actions.rescheduleAll(f.index.overdue(today, ''), today)).toBe(!fail);
			if (!fail) await undo();
			const ambiguous = fail && upper === lower;
			expect(f.contents.get(path)).toBe(head + (fail ? first.replace('New', 'User') : first)
				+ (ambiguous ? moved(upper) : upper) + 'User note\n' + lower + 'Tail note\n');
			expect(calls).toBe(fail ? 5 : 4);
			if (ambiguous) expect(lastToast()).toBe('笔记在这之后又改过，没有撤销');
		});
	}

	it.each(['添加子项', '改父行', '删除父项', '插入同级'])('%s的回调之后、拒写之前排队，保留后来加入的编辑引用', async (op) => {
		const f = await editing(a + first);
		let queued!: Promise<boolean>;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (_, fn) => {
			fn(f.contents.get(path)!);
			queued = f.actions.addSubtask(f.task, 'Continue');
			throw new Error('disk rejected');
		});
		const result = op === '添加子项' ? f.actions.addSubtask(f.task, 'Drop') : op === '改父行' ? f.actions.editTaskText(f.task, 'Drop')
			: op === '删除父项' ? f.actions.deleteTask(f.task) : f.actions.addTaskAfter(f.task, 'Drop');
		expect(await result).toBe(false);
		expect(await queued).toBe(true);
		expect(f.contents.get(path)).toBe(head + a + '  - [ ] Continue\n' + first);
		expect(f.index['milestoneEdits'].size).toBe(0);
	});

	it('撤销预演通过后，process 前收到删除和原位重建，整篇拒写', async () => {
		const f = await editing(first + a);
		expect(await f.actions.rescheduleAll(f.index.overdue(today, ''), today)).toBe(true);
		const process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (file, fn) => {
			await f.refresh(moved(first));
			await f.refresh(moved(first + a));
			await process(file, fn);
		});
		await undo();
		expect(lastToast()).toBe('笔记在这之后又改过，没有撤销');
		expect(f.contents.get(path)).toBe(head + moved(first + a));
	});

	it('自动回滚遇到中间任务已重建，跳过该步后仍还原独立任务', async () => {
		const bottom = a.replace('一期', 'Last');
		const f = await editing(first + a + bottom);
		const process = f.rawApp.vault.process;
		let calls = 0;
		const top = first.replace('New', 'User');
		vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			if (++calls === 3) {
				await f.refresh(top + moved(bottom));
				await f.refresh(top + moved(a + bottom));
			}
			await process(file, fn);
		});
		expect(await f.actions.rescheduleAll(f.index.overdue(today, ''), today)).toBe(false);
		expect(f.contents.get(path)).toBe(head + top + moved(a) + bottom);
		expect(lastToast()).toBe('笔记在这之后又改过，没有撤销');
	});

	it('撤销新增子行时在 process 前被外部删除，旧浮层仍须核对刚加的子行', async () => {
		const f = await editing(row);
		expect(await f.actions.addSubtask(f.task, 'Alpha')).toBe(true);
		const process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (file, fn) => {
			f.contents.set(path, head + row);
			await process(file, fn);
		});
		await undo();
		expect(lastToast()).toBe('笔记在这之后又改过，没有撤销');
		expect(await f.actions.addSubtask(f.task, 'Beta')).toBe(false);
		expect(f.contents.get(path)).toBe(head + row);
	});

	it('撤销回调算出全文后写盘失败，外部再删 Alpha 也不能当成撤销成功', async () => {
		const f = await editing(row);
		expect(await f.actions.addSubtask(f.task, 'Alpha')).toBe(true);
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (_, fn) => {
			expect(fn(f.contents.get(path)!)).toBe(head + row);
			throw new Error('disk full');
		});
		await undo();
		expect(lastToast()).toContain('disk full');
		f.contents.set(path, head + row);
		expect(await f.actions.addSubtask(f.task, 'Beta')).toBe(false);
		expect(f.contents.get(path)).toBe(head + row);
	});

	it.each([
		['已有副本', row, row],
		['新增后与下方整块相同', row, row + '\t- [ ] Alpha\n'],
		['保留缩进与续行', a + '  原文\n', a],
	])('连续添加与同篇下方改期排队，按实际插入量和副本更新（%s）', async (_, upper, lower) => {
		const f = await editing(upper + '## 待办\n' + lower);
		const next = f.index.tasksOn('2026-12-18').find((task) => !task.milestone)!;
		const indent = upper === row ? '\t' : '  ';
		const appended = (v: string) => indent + '- [ ] ' + v + '\n';
		const results = await Promise.all([f.actions.addSubtask(f.task, 'Alpha'), f.actions.reschedule(next, today),
			f.actions.addSubtask(f.task, 'Beta'), f.actions.addSubtask(f.task, 'Gamma')]);
		expect(results).toEqual([true, true, true, true]);
		const expected = head + upper + appended('Alpha') + appended('Beta') + appended('Gamma') + '## 待办\n' + moved(lower);
		expect(f.contents.get(path)).toBe(expected);
		expect(f.index['milestoneEdits'].size).toBe(0);
		await undo();
		expect(f.contents.get(path)).toBe(expected.replace(appended('Gamma'), ''));
		expect(await f.actions.addSubtask(f.task, 'Delta')).toBe(true);
		expect(f.contents.get(path)).toBe(expected.replace('Gamma', 'Delta'));
	});

	it.each([
		['同文里程碑', row + row],
		['跨节同文', row + '## 待办\n' + row],
		['三个相同块', a + a + '## 待办\n' + a],
		['同文异子项', a + b + a],
	])('批量改期逐条处理%s，撤销逐字还原', async (_, blocks) => {
		const f = await editing(blocks);
		const tasks = f.index.overdue('2026-12-21', '');
		expect(tasks.length).toBe(blocks.split(row).length - 1);
		const process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			await process(file, fn);
			await f.index.onChanged(file as never, f.contents.get(path)!, f.cache(file));
		});
		expect(await f.actions.rescheduleAll(tasks, '2026-12-21')).toBe(true);
		expect(f.contents.get(path)).toBe(head + blocks.replaceAll('2026-12-18', '2026-12-21'));
		expect(f.index.overdue('2026-12-21', '')).toHaveLength(0);
		expect(f.index['milestoneEdits'].size).toBe(0);
		await undo();
		expect(f.contents.get(path)).toBe(head + blocks);
	});

	it.each(['toggle', 'deleteTask'] as const)('先对上方副本执行 %s，下方的同文待办继续执行排队的改期', async (action) => {
		const f = await editing(a + '## 待办\n' + a);
		const lower = f.index.tasksOn('2026-12-18').find((t) => !t.milestone)!;
		const results = await Promise.all([f.actions[action](f.task), f.actions.reschedule(lower, '2026-12-21')]);
		expect(results).toEqual([true, true]);
		const top = head + (action === 'toggle' ? checked(a) : '') + '## 待办\n';
		expect(f.contents.get(path)).toBe(top + a.replace('2026-12-18', '2026-12-21'));
		await undo();
		expect(f.contents.get(path)).toBe(top + a);
		expect(f.index['milestoneEdits'].size).toBe(0);
	});

	for (const second of [row, row.replace('一期', '二期')]) {
		it.each([false, true])('批量改期在两笔之间追加外部正文，第二笔冲突 %s，保留正文和外部改动（' + second.trim() + '）', async (conflict) => {
			const f = await editing(row + second);
			const tasks = f.index.overdue('2026-12-21', '');
			const process = f.rawApp.vault.process;
			const external = 'External note\n';
			let calls = 0;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
				if (++calls === 2) {
					const body = f.contents.get(path)! + external;
					f.contents.set(path, conflict ? body.replace('一期', '用户改写') : body);
				}
				await process(file, fn);
			});
			expect(await f.actions.rescheduleAll(tasks, '2026-12-21')).toBe(!conflict);
			const before = head + row + second + external;
			if (conflict) {
				expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
				expect(f.contents.get(path)).toBe(before.replace('一期', '用户改写'));
			} else {
				expect(f.contents.get(path)).toBe(before.replaceAll('2026-12-18', '2026-12-21'));
				await undo();
				expect(f.contents.get(path)).toBe(before);
			}
			expect(f.index['milestoneEdits'].size).toBe(0);
		});
	}

	for (const action of ['toggle', 'deleteTask'] as const) {
		it.each([
			['只剩同文里程碑', row, row, '\n'],
			['只剩异子项里程碑', a, b, '\n\n'],
			['子项变更', a, b, b.replace('B', 'C')],
			['新增续行', row, b, b + '  详情\n'],
			['原位移入里程碑节', a, b, b],
			['另一份被外部改字', row, row, row],
		])(action + ' 普通待办在写入时%s，保留最新全文', async (mode, first, second, latest) => {
			const f = await editing(first + '## 待办\n' + second);
			const task = f.index.tasksOn('2026-12-18').find((t) => !t.milestone)!;
			const other = mode === '另一份被外部改字' ? first.replace('一期', '变更') : first;
			const before = head + other + (mode === '原位移入里程碑节' ? '## 里程碑\n' : '## 待办\n') + latest;
			f.contents.set(path, before);
			expect(await f.actions[action](task)).toBe(false);
			expect(f.contents.get(path)).toBe(before);
			expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
			expect(f.index['milestoneEdits'].size).toBe(0);
		});

		it.each(['原位', '上移', '下移'])(action + ' 普通待办在同节%s，只动原块并可还原', async (shift) => {
			const keep = a + '## 待办\n';
			const f = await editing(keep + '\n' + b);
			const task = () => f.index.tasksOn('2026-12-18').find((t) => !t.milestone)!;
			const original = task();
			const prefix = keep + (shift === '原位' ? '\n' : shift === '下移' ? '\n\n' : '');
			f.contents.set(path, head + prefix + b);
			expect(await f.actions[action](original)).toBe(true);
			expect(f.contents.get(path)).toBe(head + prefix + (action === 'toggle' ? checked(b) : ''));
			if (action === 'toggle') expect(await f.actions.toggle(task())).toBe(true);
			else await undo();
			expect(f.contents.get(path)).toBe(head + prefix + b);
			expect(f.index['milestoneEdits'].size).toBe(0);
		});

		it.each(['上移', '下移'])(action + ' 同文同子项的里程碑仍在原位，排队的普通待办在同节%s', async (shift) => {
			const keep = a + '## 待办\n';
			const f = await editing(keep + '\n' + a);
			const ordinary = () => f.index.tasksOn('2026-12-18').find((t) => !t.milestone)!;
			let release!: () => void;
			const gate = new Promise<void>((resolve) => { release = resolve; });
			const pending = f.actions.writer.run(null, () => gate);
			const result = f.actions[action](ordinary());
			const prefix = keep + (shift === '下移' ? '\n\n' : '');
			try { await f.refresh(prefix + a); } finally { release(); }
			await pending;
			expect(await result).toBe(true);
			expect(f.contents.get(path)).toBe(head + prefix + (action === 'toggle' ? checked(a) : ''));
			if (action === 'toggle') expect(await f.actions.toggle(ordinary())).toBe(true);
			else await undo();
			expect(f.contents.get(path)).toBe(head + prefix + a);
			expect(f.index['milestoneEdits'].size).toBe(0);
		});

		it.each([
			['跨节同文', row + '## 待办\n' + row, '\n## 待办\n' + row],
			['同节同文', a + a, a],
			['同节异子行', a + b, '\n\n' + b],
			['新增完整副本', a, a + a],
			['原件被另一份顶替，等长补回副本', a + a + '\n', a + '\n' + a],
			['新增续行', a, a + '  说明\n'],
			['整块移出里程碑节', a, '## 待办\n' + a],
		])(action + ' 在 process 才看到%s，拒写且无撤销', async (_, initial, latest) => {
			const f = await editing(initial);
			f.contents.set(path, head + latest);
			expect(await f.actions[action](f.task)).toBe(false);
			expect(f.contents.get(path)).toBe(head + latest);
			expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
			expect(f.index['milestoneEdits'].size).toBe(0);
		});

		it.each(['原位', '上移', '下移'])(action + ' 在队列中跟随唯一原块%s，保留同主行的另一块并能还原', async (shift) => {
			const outside = '## 待办\n' + b;
			const f = await editing('\n' + a + outside);
			let release!: () => void;
			const gate = new Promise<void>((resolve) => { release = resolve; });
			const pending = f.actions.writer.run(null, () => gate);
			const result = f.actions[action](f.task);
			const prefix = shift === '上移' ? '' : shift === '下移' ? '\n\n' : '\n';
			const before = prefix + a + outside;
			try { await f.refresh(before); } finally { release(); }
			await pending;
			expect(await result).toBe(true);
			expect(f.contents.get(path)).toBe(head + prefix + (action === 'toggle' ? checked(a) : '') + outside);
			if (action === 'toggle') {
				expect(showToast).not.toHaveBeenCalled();
				expect(await f.actions.toggle(f.milestones()[0]!)).toBe(true);
			} else await undo();
			expect(f.contents.get(path)).toBe(head + before);
			expect(f.index['milestoneEdits'].size).toBe(0);
		});

		it.each([false, true])(action + ' 只操作保存后插在原位的新 First，另一篇占住队列跨过通知 %s', async (late) => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date(TODAY + 'T12:00:00'));
			const first = row.replace('一期', 'First'), changed = row.replace('一期', 'Changed');
			const above = row.replace('一期', 'New');
			const f = await editing(first);
			const side = f.add('Side.md', above);
			await f.index.onCreated(side as never);
			await f.refresh(above + first);
			expect(await f.actions.editTaskText(f.task, 'Changed')).toBe(true);
			expect(f.contents.get(path)).toBe(head + above + changed);
			let release!: () => void;
			const gate = new Promise<void>((resolve) => { release = resolve; });
			const pending = late && f.actions.writer.run(null, () => gate);
			const other = late && f.actions.toggle(f.index.tasksOn('2026-12-18').find((t) => t.path === side.path)!);
			const before = above + first + changed;
			await f.refresh(before);
			if (late) await vi.advanceTimersByTimeAsync(121);
			expect.soft(f.actions['recent'].size).toBe(late ? 0 : 1);
			const inserted = f.milestones()[1]!;
			expect(inserted.description).toBe('First');
			const result = f.actions[action](inserted);
			release();
			if (late) expect(await Promise.all([pending, other])).toEqual([true, true]);
			expect(await result).toBe(true);
			expect(f.contents.get(path)).toBe(head + above + (action === 'toggle' ? checked(row).replace('一期', 'First') : '') + changed);
			if (action === 'deleteTask') {
				await undo();
				expect(f.contents.get(path)).toBe(head + before);
			}
		});
	}

	it('process 返回前已收到新同文行，写入成功登记映射也不能覆盖它', async () => {
		const f = await editing(row);
		const changed = row.replace('一期', '二期');
		const process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (file, fn) => {
			await process(file, fn);
			await f.refresh(row + changed);
		});
		expect(await f.actions.editTaskText(f.task, '二期')).toBe(true);
		const fresh = f.milestones()[0]!;
		expect(fresh.taskParseGen).toBeGreaterThan(f.task.taskParseGen!);
		expect(await f.actions.toggle(fresh)).toBe(true);
		expect(f.contents.get(path)).toBe(head + checked(row) + changed);
	});

	it('同篇还有旧快照等候时保留映射，改名后的同文副本不能代替已消失的原件', async () => {
		vi.useFakeTimers();
		const changed = row.replace('一期', '二期');
		const f = await editing(row + changed);
		expect(await f.actions.editTaskText(f.task, '二期')).toBe(true);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const pending = f.actions.writer.run(null, () => gate);
		const result = f.actions.deleteTask(f.task);
		try {
			await vi.advanceTimersByTimeAsync(121);
			expect(f.actions['recent'].size).toBe(1);
			f.contents.set(path, head + changed);
		} finally { release(); }
		await pending;
		expect(await result).toBe(false);
		expect(f.contents.get(path)).toBe(head + changed);
		expect(f.actions['recent'].size).toBe(0);
		expect(f.index['milestoneEdits'].size).toBe(0);
	});

	it.each(['先保存', '一起排队'])('下移改字后在索引通知前勾选旧位置的新块，只勾 B（%s）', async (timing) => {
		const f = await editing(a);
		const focus = f.index.beginMilestoneEdit(f.task);
		await f.refresh(b + '分隔行\n' + a);
		const [upper, lower] = f.milestones();
		const save = f.actions.editTaskText(f.task, '二期');
		focus.stop();
		if (timing === '先保存') await save;
		expect(await Promise.all([save, f.actions.toggle(upper!)])).toEqual([true, true]);
		const changed = a.replace('一期', '二期');
		expect(f.contents.get(path)).toBe(head + checked(b) + '分隔行\n' + changed);
		// 同一个 A 的位移前、后两份旧快照都能接上改字和勾选。
		expect(await f.actions.toggle(lower!)).toBe(true);
		expect(f.contents.get(path)).toBe(head + checked(b) + '分隔行\n' + checked(a).replace('一期', '二期'));
		expect(await f.actions.toggle(f.task)).toBe(true);
		expect(f.contents.get(path)).toBe(head + checked(b) + '分隔行\n' + changed);
	});

	it('到 process 时才发生下移，实际命中行的快照可以连续勾选和取消', async () => {
		const f = await editing(a);
		const shifted = head + '前插\n' + a;
		f.contents.set(path, shifted);
		expect(await f.actions.editTaskText(f.task, '二期')).toBe(true);
		const current = f.milestones()[0]!;
		expect(current.line).toBe(f.task.line + 1);
		expect(await Promise.all([f.actions.toggle(f.task), f.actions.toggle(current)])).toEqual([true, true]);
		expect(f.contents.get(path)).toBe(shifted.replace('一期', '二期'));
	});

	it.each(['同路径替身', '异子项', '异续行'])('相同行号和主行的%s不复用前一笔改字', async (mode) => {
		const f = await editing(a);
		expect(await f.actions.editTaskText(f.task, '二期')).toBe(true);
		const next = mode === '异子项' ? b : mode === '异续行' ? a + '  说明\n' : a;
		if (mode === '同路径替身') {
			await f.rawApp.fileManager.trashFile(f.rawApp.vault.getMarkdownFiles()[0]!);
			const replacement = f.add(path, head + next);
			f.projects.invalidate();
			await f.index.onCreated(replacement as never);
			expect(f.projects.selectedFile(path)).toBe(replacement);
			expect(f.index.projectSource(f.milestones()[0]!)).toBe(replacement);
		} else await f.refresh(next);
		const task = f.milestones()[0]!;
		expect(await f.actions.toggle(task)).toBe(true);
		expect(f.contents.get(path)).toBe(head + checked(next));
	});

	it('连续勾选在 process 核对时发现同主行的子块已换人，拒绝勾选', async () => {
		const f = await editing(a);
		expect(await f.actions.editTaskText(f.task, '二期')).toBe(true);
		const other = head + b.replace('一期', '二期');
		f.contents.set(path, other);
		expect(await f.actions.toggle(f.task)).toBe(false);
		expect(f.contents.get(path)).toBe(other);
	});

	it('同一份旧快照在 120 ms 内改字、勾选、再勾选，保留改字和子行', async () => {
		const f = await editing(a);
		const results = await Promise.all([f.actions.editTaskText(f.task, '二期'), f.actions.toggle(f.task), f.actions.toggle(f.task)]);
		expect(results).toEqual([true, true, true]);
		expect(f.contents.get(path)).toBe(head + a.replace('一期', '二期'));
	});

	it.each(['上方', '下方'])('首笔仍在等待时编辑%s另一行，两次输入各提交一次并按顺序写回', async (position) => {
		const f = await editing(a);
		const focus = f.index.beginMilestoneEdit(f.task);
		const next = row.replace('一期', '新增');
		const body = position === '上方' ? next + a : a + next;
		await f.refresh(body);
		const other = f.milestones().find((m) => m.description === '新增')!;
		const submit = vi.spyOn(f.actions, 'editTaskText');
		const close = vi.fn(), active = () => true;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const pending = f.actions.writer.run(null, () => gate);
		const first = milestoneEditSession(f.task, f.actions);
		const save = first.submit('二期', active, close);
		const blur = first.submit('二期', active, close);
		await Promise.resolve();
		focus.stop();
		const second = milestoneEditSession(other, f.actions);
		const saveSecond = second.submit('第三期', active, close);
		const blurSecond = second.submit('第三期', active, close);
		await Promise.resolve();
		try {
			expect(submit).toHaveBeenCalledTimes(2);
			expect(close).toHaveBeenCalledTimes(2);
			expect(f.contents.get(path)).toBe(head + body);
		} finally { release(); }
		await pending;
		expect(await Promise.all([save, blur, saveSecond, blurSecond])).toEqual([true, undefined, true, undefined]);
		expect(f.contents.get(path)).toBe(head + body.replace('一期', '二期').replace('新增', '第三期'));
		expect(f.index['milestoneEdits'].size).toBe(0);
		await undo();
		expect(f.contents.get(path)).toBe(head + body.replace('一期', '二期'));
	});

	for (const timing of ['刷新', '进入 process']) {
		it.each([
			['相同整块', a, '', false],
			['相同整块，末尾另有同名里程碑', a, b, false],
			['不同子项', b, '', true],
			['不同名称', a.replace('一期', '其他'), '', true],
		] as const)('原块已下移，' + timing + '时旧位置变为%s', async (_, above, tail, allowed) => {
			const f = await editing(a + tail);
			const focus = f.index.beginMilestoneEdit(f.task);
			const body = (first: string, original = a) => first + '分隔行\n' + original + tail;
			await f.refresh(body(a.replace('一期', '新增')));
			const current = () => f.index.milestoneForEdit(f.task, f.milestones())?.line;
			expect(current()).toBe(f.task.line + 3);
			if (timing === '刷新') {
				await f.refresh(body(above));
				expect.soft(current()).toBe(f.task.line + 3);
			} else {
				const process = f.rawApp.vault.process;
				vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce((file, fn) => {
					f.contents.set(path, head + body(above));
					return process(file, fn);
				});
			}
			const saved = f.actions.editTaskText(f.task, '二期');
			focus.stop();
			expect(await saved).toBe(allowed);
			if (allowed) {
				expect(f.contents.get(path)).toBe(head + body(above, a.replace('一期', '二期')));
				await undo();
			} else expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
			expect(f.contents.get(path)).toBe(head + body(above));
		});
	}

	it('排队期间原块下移，尾部增行后再向上移一行，按最后确认的位置继续核对', async () => {
		const f = await editing(a);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const pending = f.actions.writer.run(null, () => gate);
		const saved = f.actions.editTaskText(f.task, '二期');
		const latest = '\n' + a + '尾行\n';
		try {
			await f.refresh('\n\n' + a);
			await f.refresh('\n\n' + a + '尾行\n');
			f.contents.set(path, head + latest);
		} finally { release(); }
		await pending;
		expect(await saved).toBe(true);
		expect(f.contents.get(path)).toBe(head + latest.replace('一期', '二期'));
		await undo();
		expect(f.contents.get(path)).toBe(head + latest);
	});

	for (const [kind, first, second] of [
		['子待办不同', a, b], ['都无子行', row, row], ['子待办相同', a, a],
		['只有续行不同', a + '\t说明甲\n', a + '\t说明乙\n'],
	] as const) for (const timing of ['刷新', '排队']) {
		it.each(['删除', '冲突'])(kind + '，' + timing + '时首条%s，补尾使总行数吻合也不能改写第二条', async (change) => {
			const f = await editing(first + second);
			const focus = f.index.beginMilestoneEdit(f.task);
			const conflict = first.replace('一期', '外部修改');
			await f.refresh(change === '删除' ? second : conflict + second);
			const body = (change === '删除' ? '' : conflict + '\n') + second + '尾行\n'.repeat(first.split('\n').length - 1);
			if (timing === '刷新') await f.refresh(body);
			const process = f.rawApp.vault.process;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce((file, fn) => {
				if (timing === '排队') f.contents.set(path, head + body);
				return process(file, fn);
			});
			const saved = f.actions.editTaskText(f.task, '二期');
			focus.stop();
			expect(await saved).toBe(false);
			expect(f.contents.get(path)).toBe(head + body);
			expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
		});
	}

	it('编辑中短暂出现的第二份完整块已移走，不能按凑平后的原行号写回', async () => {
		const f = await editing(a);
		const focus = f.index.beginMilestoneEdit(f.task);
		await f.refresh(a + a);
		await f.refresh(a);
		const saved = f.actions.editTaskText(f.task, '二期');
		focus.stop();
		expect(await saved).toBe(false);
		expect(f.contents.get(path)).toBe(head + a);
		expect(lastToast()).toBe('这一行在笔记里已经变了，没有改动');
	});

	for (const [kind, block] of [['无子行', row], ['带子行', a]] as const) {
		it.each(['刷新', '排队'])(kind + '，原块上方插入目标同文行，%s后只改下移的原块并可撤销', async (timing) => {
			const f = await editing(block);
			const target = row.replace('一期', '二期');
			const body = target + block;
			if (timing === '刷新') await f.refresh(body);
			else f.contents.set(path, head + body);
			expect(await f.actions.editTaskText(f.task, '二期')).toBe(true);
			expect(f.contents.get(path)).toBe(head + target + block.replace('一期', '二期'));
			await undo();
			expect(f.contents.get(path)).toBe(head + body);
		});
	}

	it('原位同值也要核对子行，子行不同则提示冲突', async () => {
		const f = await editing(a);
		const body = b.replace('一期', '二期');
		await f.refresh(body);
		expect(await f.actions.editTaskText(f.task, '二期')).toBe(false);
		expect(f.contents.get(path)).toBe(head + body);
		expect(lastToast()).toBe('这一行在笔记里已经变了，没有改动');
	});

	it.each(['删除后重建', '直接替换'])('%s不复用旧里程碑编辑，删除时立即释放跟踪', async (mode) => {
		const f = await editing(a);
		const close = vi.fn();
		const focus = f.index.beginMilestoneEdit(f.task, close);
		const edits = f.index['milestoneEdits'];
		expect(edits.get(f.task)?.users).toBe(1);
		await f.refresh('\n' + a);
		await f.refresh(a);
		expect(close).not.toHaveBeenCalled();
		await f.refresh(mode === '直接替换' ? b : '');
		expect(close).toHaveBeenCalledOnce();
		expect(edits.size).toBe(0);
		await f.refresh(b);
		expect(f.milestones()[0]?.subtasks?.[0]?.text).toBe('B');
		expect(await f.actions.editTaskText(f.task, '旧草稿')).toBe(false);
		expect(f.contents.get(path)).toBe(head + b);
		focus.stop();
		expect(close).toHaveBeenCalledOnce();
		expect(edits.size).toBe(0);
	});

	it('排队时删除原块只释放界面的引用，同位置重建完全相同的块也不提交旧草稿', async () => {
		const f = await editing(a);
		const close = vi.fn();
		const focus = f.index.beginMilestoneEdit(f.task, close);
		const edits = f.index['milestoneEdits'];
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const pending = f.actions.writer.run(null, () => gate);
		const saved = f.actions.editTaskText(f.task, '旧草稿');
		try {
			expect(edits.get(f.task)?.users).toBe(2);
			await f.refresh('');
			expect(close).toHaveBeenCalledOnce();
			focus.stop();
			expect(edits.get(f.task)?.users).toBe(1);
			await f.refresh(a);
		} finally { release(); }
		await pending;
		expect(await saved).toBe(false);
		expect(f.contents.get(path)).toBe(head + a);
		expect(lastToast()).toBe('这一行在笔记里已经变了，没有改动');
		expect(edits.size).toBe(0);
	});

	it('子行区分了两条同文主行，整体下移一行时仍能写回唯一原块', async () => {
		const f = await editing(a + b);
		const focus = f.index.beginMilestoneEdit(f.task);
		await f.refresh('\n' + a + b);
		const saved = f.actions.editTaskText(f.task, '二期');
		focus.stop();
		expect(await saved).toBe(true);
		expect(f.contents.get(path)).toBe(head + '\n' + a.replace('一期', '二期') + b);
		await undo();
		expect(f.contents.get(path)).toBe(head + '\n' + a + b);
	});
});

describe('改终点、加里程碑', () => {
	it.each(['一期', '二期', '冲突'])('索引已是草稿，提交时以 process 里的「%s」为准', async (latest) => {
		const path = '项目/青禾.md', row = '- [ ] 一期 📅 2026-12-18\n';
		const original = '---\ntype: project\n---\n## 里程碑\n' + row + row;
		const f = await fixture({ [path]: original });
		const task = projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		const target = original.replace('一期', '二期');
		f.contents.set(path, target);
		await f.index.onChanged(file as never, target, f.cache(file));
		expect(f.index.tasksOn('2026-12-18')[0]?.description).toBe('二期');
		const external = original.replace('一期', latest);
		f.contents.set(path, external);
		const process = vi.spyOn(f.rawApp.vault, 'process');
		expect(await f.actions.editTaskText(task, '二期')).toBe(latest !== '冲突');
		expect(process).toHaveBeenCalledExactlyOnceWith(file, expect.any(Function));
		expect(f.contents.get(path)).toBe(latest === '冲突' ? external : target);
		if (latest === '一期') {
			await undo();
			expect(f.contents.get(path)).toBe(external);
		} else if (latest === '二期') expect(showToast).not.toHaveBeenCalled();
		else expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
	});

	for (const timing of ['刷新索引', '进入 process']) for (const other of ['待办', '里程碑', '代码块']) {
		it.each(['新名称', '外部修改'])(`同文${other}，${timing}时原里程碑已变为「%s」，不改另一行`, async (external) => {
			const path = '项目/青禾.md', row = '- [ ] 一期 📅 2026-12-18\n';
			const original = '---\ntype: project\n---\n## 里程碑\n' + row
				+ (other === '代码块' ? '```\n' + row + '```\n' : (other === '待办' ? '## 待办\n' : '') + row);
			const f = await fixture({ [path]: original });
			const task = projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
			const file = f.rawApp.vault.getMarkdownFiles()[0]!;
			expect(f.index.projectSource(task)).toBe(file);
			const changed = original.replace('一期', external);
			if (timing === '刷新索引') {
				f.contents.set(path, changed);
				await f.index.onChanged(file as never, changed, f.cache(file));
			} else {
				const process = f.rawApp.vault.process;
				vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce((note, fn) => {
					f.contents.set(path, changed);
					return process(note, fn);
				});
			}
			const same = external === '新名称';
			expect(await f.actions.editTaskText(task, '新名称')).toBe(same);
			expect(f.contents.get(path)).toBe(changed);
			expect(vi.mocked(showToast).mock.calls.some(([, undo]) => !!undo)).toBe(false);
			if (same) expect(showToast).not.toHaveBeenCalled();
			else expect(lastToast()).toBe('这一行在笔记里已经变了，没有改动');
		});
	}

	it.each(['删除原行', '更改日期'])('同文里程碑提交前%s，不能改写顶替的行或只按名称判断已保存', async (mode) => {
		const path = '项目/青禾.md', row = '- [ ] 一期 📅 2026-12-18\n';
		const original = '---\ntype: project\n---\n## 里程碑\n' + row + row;
		const f = await fixture({ [path]: original });
		const task = projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
		const changed = original.replace(row, mode === '删除原行' ? '' : '- [ ] 二期 📅 2026-12-19\n');
		f.contents.set(path, changed);
		expect(await f.actions.editTaskText(task, '二期')).toBe(false);
		expect(f.contents.get(path)).toBe(changed);
		expect(vi.mocked(showToast).mock.calls.some(([, undo]) => !!undo)).toBe(false);
	});

	for (const other of ['待办', '里程碑']) for (const timing of ['刷新索引', '进入 process']) {
		it.each(['新名称', '外部修改'])(`编辑中新增同文${other}，${timing}时原里程碑变为「%s」只核对原行`, async (external) => {
			const path = '项目/青禾.md', row = '- [ ] 一期\n';
			const head = '---\ntype: project\n---\n## 里程碑\n' + row + (other === '待办' ? '## 待办\n' : '');
			const f = await fixture({ [path]: head + '- [ ] 二期\n' });
			const task = projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
			const file = f.rawApp.vault.getMarkdownFiles()[0]!;
			const refresh = async (body: string) => {
				f.contents.set(path, body);
				await f.index.onChanged(file as never, body, f.cache(file));
			};
			await refresh(head + row);
			const changed = (head + row).replace('一期', external);
			if (timing === '刷新索引') await refresh(changed);
			const process = f.rawApp.vault.process;
			const calls = vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce((note, fn) => {
				if (timing === '进入 process') f.contents.set(path, changed);
				return process(note, fn);
			});
			expect(await f.actions.editTaskText(task, '新名称')).toBe(external === '新名称');
			expect(calls).toHaveBeenCalledExactlyOnceWith(file, expect.any(Function));
			expect(f.contents.get(path)).toBe(changed);
			if (external === '新名称') expect(showToast).not.toHaveBeenCalled();
			else expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
		});
	}

	it.each(['同节双改', '另一节', '代码块'])('唯一里程碑在提交前被改，%s里的同文行不是移位的原行', async (mode) => {
		const path = '项目/青禾.md', row = '- [ ] 一期\n';
		const header = '---\ntype: project\n---\n## 里程碑\n';
		const f = await fixture({ [path]: header + row + '- [ ] 二期\n' });
		const task = projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
		const external = header + '- [ ] 外部修改\n' + (mode === '同节双改' ? row
			: mode === '另一节' ? '## 待办\n' + row + '其他\n' : '```\n' + row + '```\n');
		f.contents.set(path, external);
		expect(await f.actions.editTaskText(task, '新名称')).toBe(false);
		expect(f.contents.get(path)).toBe(external);
		expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
	});

	it.each(['编辑中', '入队时', '排队中'])('%s见过第二行同文，即使后来又变了且行数差与位移相同也不写它', async (timing) => {
		const path = '项目/青禾.md', head = '---\ntype: project\n---\n## 里程碑\n- [ ] 一期\n';
		const original = head + '- [ ] 二期\n', duplicate = head + '- [ ] 一期\n';
		const f = await fixture({ [path]: original });
		const task = projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		const refresh = async (body: string) => {
			f.contents.set(path, body);
			await f.index.onChanged(file as never, body, f.cache(file));
		};
		const focus = timing === '编辑中' ? f.index.beginMilestoneEdit(task) : undefined;
		if (timing !== '排队中') await refresh(duplicate);
		if (focus) await refresh(original);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const pending = f.actions.writer.run(null, () => gate);
		const saved = f.actions.editTaskText(task, '新名称');
		focus?.stop();
		if (timing === '排队中') await refresh(duplicate);
		await refresh(original);
		const external = duplicate.replace('一期', '外部修改') + '尾行\n';
		f.contents.set(path, external);
		release();
		await pending;
		expect(await saved).toBe(false);
		expect(f.contents.get(path)).toBe(external);
		expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
	});

	it.each(['上方增行', '上方减行'])('编辑时另一文件出现同文行，不影响原文件%s并刷新后的写回与撤销', async (mode) => {
		const path = '项目/青禾.md', other = '项目/林间.md';
		const head = '---\ntype: project\n---\n## Milestones\n', row = '- [ ] 一期\n';
		const original = head + '正文\n' + row;
		const f = await fixture({ [path]: original, [other]: original });
		const task = projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
		const focus = f.index.beginMilestoneEdit(task);
		const refresh = async (key: string, body: string) => {
			const file = f.rawApp.vault.getMarkdownFiles().find((note) => note.path === key)!;
			f.contents.set(key, body);
			await f.index.onChanged(file as never, body, f.cache(file));
		};
		const duplicates = head + row + row + row;
		await refresh(other, duplicates);
		const shifted = head + (mode === '上方增行' ? '正文\n新增\n' : '') + row;
		await refresh(path, shifted);
		const saved = f.actions.editTaskText(task, '二期');
		focus.stop();
		expect(await saved).toBe(true);
		expect(f.contents.get(path)).toBe(shifted.replace('一期', '二期'));
		await undo();
		expect(f.contents.get(path)).toBe(shifted);
		expect(f.contents.get(other)).toBe(duplicates);
	});

	it('唯一里程碑已经由外部写成草稿原行，静默结束', async () => {
		const path = '项目/青禾.md';
		const original = '---\ntype: project\n---\n## 里程碑\n- [ ] 一期 📅 2026-12-18\n';
		const f = await fixture({ [path]: original });
		const task = projectDetail(f.host, path, TODAY)!.milestoneList[0]!;
		const changed = original.replace('一期', '二期');
		f.contents.set(path, changed);
		expect(await f.actions.editTaskText(task, '二期')).toBe(true);
		expect(f.contents.get(path)).toBe(changed);
		expect(showToast).not.toHaveBeenCalled();
	});

	it.each(['待办', '里程碑'])('唯一%s上方增行后仍能改原行，撤销保留新增内容', async (section) => {
		const path = '项目/青禾.md';
		const original = `---\ntype: project\n---\n## ${section}\n- [ ] 一期 📅 2026-12-18\n`;
		const f = await fixture({ [path]: original });
		const task = f.index.tasksOn('2026-12-18')[0]!;
		const shifted = original.replace('##', '新段落\n\n##');
		f.contents.set(path, shifted);
		expect(await f.actions.editTaskText(task, '新名称')).toBe(true);
		expect(f.contents.get(path)).toBe(shifted.replace('一期', '新名称'));
		await undo();
		expect(f.contents.get(path)).toBe(shifted);
	});

	it('同文里程碑原位改名只改选中的第二条，撤销恢复两条', async () => {
		const path = '项目/青禾.md', row = '- [ ] 一期\n';
		const original = '---\ntype: project\n---\n## 里程碑\n' + row + row;
		const f = await fixture({ [path]: original });
		const task = projectDetail(f.host, path, TODAY)!.milestoneList[1]!;
		expect(await f.actions.editTaskText(task, '二期')).toBe(true);
		expect(f.contents.get(path)).toBe(original.slice(0, -row.length) + '- [ ] 二期\n');
		await undo();
		expect(f.contents.get(path)).toBe(original);
	});

	it.each(['同文替身', '无属性替身', '目标被改', '目标被添加', '仅原行格式被改', '索引尚未更新'])('首次编辑目标，失焦前%s不覆盖、不提供撤销', async (mode) => {
		const path = '项目/青禾.md', header = '---\ntype: project\n---\n';
		const original = header + (mode === '目标被添加' ? '' : '原目标\n');
		const f = await fixture({ [path]: original });
		const detail = projectDetail(f.host, path, TODAY)!;
		const file = f.projects.selectedFile(detail.project)!;
		const goal = detail.goalSnapshot;
		const before = f.rawApp.vault.getMarkdownFiles()[0]!;
		const next = mode === '同文替身' ? original : mode === '无属性替身' ? '新文件\n'
			: header + (mode === '仅原行格式被改' ? '> 原目标\n' : '外部目标\n');
		if (mode.endsWith('替身')) {
			await f.rawApp.fileManager.trashFile(before);
			const replacement = f.add(path, next);
			f.index.onDeleted(path, file);
			await f.index.onCreated(replacement as never);
			f.projects.invalidate();
			expect(f.projects.selectedFile(path)).toBe(replacement);
		} else {
			f.contents.set(path, next);
			if (mode !== '索引尚未更新') await f.index.onChanged(file, next, f.cache(before) as never);
		}
		const process = vi.spyOn(f.rawApp.vault, 'process');
		expect(await f.actions.setProjectGoal(path, '旧草稿', file, goal)).toBe(false);
		if (mode.endsWith('替身')) expect(process).not.toHaveBeenCalled();
		expect(f.contents.get(path)).toBe(next);
		expect(vi.mocked(showToast).mock.calls.some(([, undo]) => !!undo)).toBe(false);
	});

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
	it('项目文件夹中已有同名平铺笔记：识别为项目，只挂链接不覆盖', async () => {
		const daily = '日记/2026-12-04.md';
		const f = await fixture({ [daily]: '## 待办\n- [ ] 发需求文档\n', '项目/青禾.md': '普通笔记\n' });
		expect(await f.actions.setTaskProject(f.index.tasksOn(TODAY)[0]!, '青禾', isProject(f), true)).toBe(true);
		expect(f.contents.get(daily)).toBe('## 待办\n- [ ] 发需求文档 [[项目/青禾|青禾]]\n');
		expect(f.contents.get('项目/青禾.md')).toBe('普通笔记\n');
		expect(f.projects.find('青禾')?.path).toBe('项目/青禾.md');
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
	it('「项目放在」：中文默认「项目」，英文新装「Projects」；沿用当前设置版本并保留旧设置', () => {
		expect(DEFAULT_SETTINGS.projectFolder).toBe('项目');
		expect(initialSettings('zh', false).projectFolder).toBe('项目');
		expect(initialSettings('en', false).projectFolder).toBe('Projects');
		expect(SETTINGS_VERSION).toBe(13);
		const saved = { version: 10, tourSeen: 0, categories: [{ id: '工作', name: '办公', color: 'red' }], projectFolder: '10-项目' };
		expect(migrateSettings(saved)).toMatchObject({ ...saved, version: SETTINGS_VERSION, folderLayout: 'flat' });
		expect(saved.version).toBe(10);
		// 老用户升级：没存过这一项就用默认值补上
		expect(Object.assign({}, DEFAULT_SETTINGS, migrateSettings({ version: 10, tourSeen: 1, categories: [] }))).toMatchObject({ projectFolder: '项目', tourSeen: 1, categories: [] });
		expect(projectsGroups()[0]).toMatchObject({ heading: '项目笔记', items: expect.arrayContaining([{ name: '项目放在', control: { type: 'folder', key: 'projectFolder', placeholder: '项目' } }]) });
	});
	it('项目页的文案都有英文', () => {
		const words = ['项目', '所有项目', '打开项目', '新建项目', '查看项目', '新建项目「{n}」', '输入名字，回车新建项目', '项目名', '还没有项目', '已新建项目 {p}',
			'已有同名笔记，没有新建项目', '项目放在', '进行中', '暂停', '已完成', '写一句目标', '截止', '设截止日', '{d} 截止', '{p} 截止', '今天截止', '还有 {n} 天',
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
