import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { setLang } from '../src/i18n';
import { initialSettings } from '../src/settings/defaults';
import { projectDetail, projectsOverview } from '../src/stores/projects';
import { goalProgress } from '../src/stores/month';
import { openPath, openProjectOf, projectMark, projectMenu, scheduleParts, schedTone } from '../src/views/shared';
import { NewProjectModal, ProjectPicker } from '../src/views/project/ProjectPicker';
import { projectLinkSuggestions } from '../src/views/project/linkSuggest';
import { Menu, type MockElement, TFolder, vaultHarness } from './support/obsidian';

const today = '2026-12-20';
const home = '项目/青禾/青禾.md';
const notes = {
	[home]: '核对进度。\n\n## 里程碑\n- [ ] 验收 📅 2026-12-22\n',
	'项目/青禾/会议记录.md': '和客户开会。\n',
	'项目/青禾/附件/合同.pdf': 'PDF',
	'项目/青禾/封面.png': 'PNG',
};

async function fixture(data: Record<string, string>, root = '项目') {
	const h = vaultHarness();
	for (const [path, content] of Object.entries(data)) h.add(path, content);
	const settings = initialSettings('zh', false);
	settings.projectFolder = root;
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	return { ...h, settings, index, projects, actions, rename: h.rawApp.fileManager.renameFile };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function changeRoot(f: Fixture, root: string) {
	f.settings.projectFolder = root;
	await f.index.refreshStorageSettings();
	f.projects.invalidate();
	f.projects.list(true);
}

async function undo() {
	const revert = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(revert).toBeTypeOf('function');
	await revert!();
}

beforeEach(() => {
	setLang('zh');
	vi.clearAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('项目路径识别与写回', () => {
	it('目录内只认平铺与一层同名主页，文件名保留大小写，目录外兼容 type，名录不读正文', async () => {
		const f = await fixture({
			'工作/计划/Alpha/ALPHA.md': '---\nproject: 旧名\naliases: [A]\n---\n立项。\n',
			'工作/计划/平铺.md': '平铺项目',
			'工作/计划/Alpha/会议记录.md': '---\ntype: 项目\n---\n不应读取',
			'工作/计划/Alpha/附件说明.md': '正文',
			'工作/计划/Alpha/下级/下级.md': '---\ntype: project\n---\n',
			'工作/计划/模板/模板.md': '',
			'工作/计划外/乙/乙.md': '',
			'旧目录/丙.md': '---\ntype: project\n---\n',
		}, '工作/计划/');
		expect(f.cachedRead.mock.calls.map(([file]) => file.path).sort()).toEqual(['工作/计划/Alpha/ALPHA.md', '工作/计划/平铺.md', '旧目录/丙.md'].sort());
		f.cachedRead.mockClear();
		expect(f.projects.list().map((p) => p.name).sort()).toEqual(['旧名', '平铺', '丙'].sort());
		for (const target of ['alpha', 'A', '工作/计划/Alpha/ALPHA.md#段落']) {
			expect(f.projects.resolve(target)?.path).toBe('工作/计划/Alpha/ALPHA.md');
		}
		expect(f.projects.ofText('看 [[Alpha|链接]]')?.name).toBe('旧名');
		expect(f.projects.find('会议记录')).toBeUndefined();
		expect(f.cachedRead).not.toHaveBeenCalled();
		f.settings.projectFolder = '工作/计划外';
		await f.index.refreshStorageSettings();
		expect(f.projects.find('乙')?.path).toBe('工作/计划外/乙/乙.md');
		expect(f.index.projectGoal('工作/计划/Alpha/ALPHA.md')).toBeUndefined();
	});

	it.each([false, true])('平铺优先，与扫描顺序和开关无关，归档也去重（倒序 %s）', async (reverse) => {
		const data = { '项目/Beta/beta.md': '文件夹', '项目/BETA.md': '单文件', '项目/归档/甲/甲.md': '', '项目/归档/甲.md': '' };
		const f = await fixture(reverse ? Object.fromEntries(Object.entries(data).reverse()) : data);
		f.settings.createProjectFolder = reverse;
		expect(f.projects.list().map((p) => p.path)).toEqual(['项目/BETA.md']);
		expect(f.projects.resolve('beta')?.path).toBe('项目/BETA.md');
		expect(f.projects.byPath('项目/Beta/beta.md')?.path).toBe('项目/Beta/beta.md');
		expect(f.projects.resolve('项目/归档/甲/甲')?.path).toBe('项目/归档/甲/甲.md');
		expect(projectsOverview(f, today).archived.map((s) => s.project.path)).toEqual(['项目/归档/甲.md']);
		expect(await f.actions.createProject('Beta')).toBeNull();
		expect(f.contents.size).toBe(4);
	});

	it('打开项目、状态、截止、分类和时间线待办都指向同一主页，附件不变', async () => {
		const f = await fixture(notes);
		const project = f.projects.find('青禾')!;
		const file = f.app.vault.getAbstractFileByPath(home);
		await openPath(f.app, project.path);
		expect(f.openFile).toHaveBeenCalledWith(file);
		expect(await f.actions.setProjectStatus(home, 'paused')).toBe(true);
		expect(await f.actions.setProjectDeadline(home, '2026-12-31')).toBe(true);
		expect(await f.actions.setCategory({ kind: 'project', path: home }, '工作')).toBe(true);
		expect(f.projects.ofText('[[青禾]]')).toMatchObject({ path: home, status: 'paused', deadline: '2026-12-31', categoryId: '工作' });
		expect(await f.actions.addProjectTask(home, today, '准备材料')).toBe(true);
		expect(f.fileToLinktext).toHaveBeenCalledWith(file, f.index.dailyPath(today), true);
		expect(f.contents.get(f.index.dailyPath(today)!)).toContain('准备材料 [[项目/青禾/青禾|青禾]]');
		expect(projectDetail(f, home, today)).toMatchObject({ goal: '核对进度。', tasks: { total: 1 }, milestones: { total: 1 } });
		expect(f.contents.get('项目/青禾/会议记录.md')).toBe(notes['项目/青禾/会议记录.md']);
		await undo();
		expect(projectDetail(f, home, today)?.tasks.total).toBe(0);
	});

	it('明确指向附件的双链不归到同名平铺项目，附件待办随文件夹移动而不重复', async () => {
		const f = await fixture({ ...notes, '项目/会议记录.md': '同名的另一项目',
			'项目/青禾/会议记录.md': '- [ ] 整理附件 📅 2026-12-20' });
		expect(f.projects.resolve('会议记录')?.path).toBe('项目/会议记录.md');
		expect(f.projects.ofText('[[项目/青禾/会议记录]]')).toBeUndefined();
		expect(f.projects.resolve('./会议记录')).toBeUndefined();
		expect(f.projects.resolve('./会议记录', home)).toBeUndefined();
		expect(f.projects.resolve('../会议记录', home)?.path).toBe('项目/会议记录.md');
		expect(f.projects.resolve('./青禾', home)?.path).toBe(home);
		await f.actions.archiveProject(home);
		expect(f.index.tasksOn(today).map((item) => item.path)).toEqual(['项目/归档/青禾/会议记录.md']);
		await undo();
		expect(f.index.tasksOn(today).map((item) => item.path)).toEqual(['项目/青禾/会议记录.md']);
	});

	it('开关只影响新建，直接新建、归到项目、双链联想共用自定义目录和撤销', async () => {
		const f = await fixture({ '日记/2026-12-20.md': '## 待办\n- [ ] 约人\n' }, '工作/客户/');
		expect(f.settings.createProjectFolder).toBe(false);
		expect(await f.actions.createProject('甲')).toBe('工作/客户/甲.md');
		f.settings.createProjectFolder = true;
		expect(await f.actions.createProject('乙', '翻译')).toBe('工作/客户/乙/乙.md');
		expect(f.projects.find('乙')?.tags).toContain('翻译');
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, '丙', () => false, true)).toBe(true);
		expect(f.contents.get('日记/2026-12-20.md')).toContain('[[工作/客户/丙/丙|丙]]');
		expect(await f.actions.addTask(today, '接洽 [[丁]]', { newProjects: ['丁'] })).toBe(true);
		expect(f.contents.has('工作/客户/丁/丁.md')).toBe(true);
		await undo();
		expect(f.contents.has('工作/客户/丁/丁.md')).toBe(false);
		f.settings.createProjectFolder = false;
		f.projects.invalidate();
		expect(f.projects.find('乙')?.path).toBe('工作/客户/乙/乙.md');
		expect(await f.actions.createProject('乙')).toBeNull();
		expect(await f.actions.createProject('戊')).toBe('工作/客户/戊.md');
	});
});

describe('改名与整夹归档', () => {
	it('拒绝接管已有材料，空目录可复用，撤销不带走后来加入的新文件', async () => {
		const f = await fixture({ '项目/甲/独立合同.pdf': 'original' });
		f.settings.createProjectFolder = true;
		expect(await f.actions.createProject('甲')).toBeNull();
		const path = '项目/乙/乙.md';
		expect(await f.actions.createProject('乙')).toBe(path);
		await undo();
		expect(await f.actions.createProject('乙')).toBe(path);
		expect(await f.actions.archiveProject(path)).toBe('项目/归档/乙/乙.md');
		f.add('项目/归档/乙/后来/文件.pdf', 'later');
		await undo();
		expect(f.contents.get('项目/甲/独立合同.pdf')).toBe('original');
		expect(f.contents.get('项目/归档/乙/后来/文件.pdf')).toBe('later');
		expect(f.contents.has('项目/归档/乙/乙.md')).toBe(true);
		expect(f.contents.has(path)).toBe(false);
	});
	it('先改笔记再改文件夹，附件与里程碑一起到新路径，一次撤销还原', async () => {
		const f = await fixture(notes);
		const target = '项目/新禾/新禾.md';
		expect(await f.actions.renameProject(home, '新禾')).toBe(target);
		expect(f.rename.mock.calls.map(([, to]) => to)).toEqual(['项目/青禾/新禾.md', '项目/新禾']);
		expect(f.rename.mock.calls[1]![0]).toBeInstanceOf(TFolder);
		expect(f.projects.find('青禾')).toBeUndefined();
		expect(f.projects.find('新禾')?.path).toBe(target);
		expect(f.index.projectGoal(home)).toBeUndefined();
		expect(projectDetail(f, target, today)?.milestones.total).toBe(1);
		expect(f.contents.get('项目/新禾/附件/合同.pdf')).toBe('PDF');
		expect(f.contents.get('项目/新禾/封面.png')).toBe('PNG');
		await undo();
		expect(Object.fromEntries(f.contents)).toEqual(notes);
		expect(f.projects.find('青禾')?.path).toBe(home);
	});

	it('归档和取消归档只移动整个文件夹，保留大小写、状态、所有附件和历史链接', async () => {
		const path = '项目/Brand/brand.md', archived = '项目/归档/Brand/brand.md';
		const original = { [path]: '---\n状态: 暂停\n---\n\n目标', '项目/Brand/附件/合同.pdf': '原合同', '项目/Brand/会议记录.md': '会议' };
		const f = await fixture(original);
		expect(await f.actions.archiveProject(path)).toBe(archived);
		expect(f.rename.mock.calls.map(([, to]) => to)).toEqual(['项目/归档/Brand']);
		expect(f.contents.get('项目/归档/Brand/附件/合同.pdf')).toBe('原合同');
		expect(f.projects.list()).toEqual([]);
		expect(f.projects.ofText('[[brand]]')?.path).toBe(archived);
		expect(projectsOverview(f, today).archived.map((s) => s.project.name)).toEqual(['brand']);
		expect(await f.actions.archiveProject(archived, false)).toBe(path);
		expect(projectsOverview(f, today).paused[0]!.project.path).toBe(path);
		expect(Object.fromEntries(f.contents)).toEqual(original);
		await undo();
		expect(f.projects.byPath(archived)?.location?.archived).toBe(true);
	});

	it('平铺改名、归档和恢复只动笔记，不带走同名附件目录', async () => {
		const f = await fixture({ '项目/甲.md': '正文', '项目/甲/图片.png': '图' });
		expect(await f.actions.renameProject('项目/甲.md', '乙')).toBe('项目/乙.md');
		expect(await f.actions.archiveProject('项目/乙.md')).toBe('项目/归档/乙.md');
		expect(await f.actions.archiveProject('项目/归档/乙.md', false)).toBe('项目/乙.md');
		expect(f.rename.mock.calls.map(([, to]) => to)).toEqual(['项目/乙.md', '项目/归档/乙.md', '项目/乙.md']);
		expect(f.contents.get('项目/甲/图片.png')).toBe('图');
	});

	it('项目目录留空时不把库根目录的普通笔记当项目，两种布局都能创建、归档和恢复', async () => {
		const f = await fixture({ '日常.md': '普通笔记' }, '');
		expect(f.projects.list()).toEqual([]);
		for (const subfolder of [false, true]) {
			f.settings.createProjectFolder = subfolder;
			const name = subfolder ? '乙' : '甲';
			const path = subfolder ? '乙/乙.md' : '甲.md';
			expect(await f.actions.createProject(name)).toBe(path);
			expect(await f.actions.archiveProject(path)).toBe('归档/' + path);
			expect(await f.actions.archiveProject('归档/' + path, false)).toBe(path);
		}
		expect(f.contents.get('日常.md')).toBe('普通笔记');
	});

	it.each(['项目/新禾/附件.pdf', '项目/青禾/新禾.md', '项目/新禾.md'])('目标冲突 %s 时一步也不动', async (other) => {
		const data = { ...notes, [other]: '已有' };
		const f = await fixture(data);
		expect(await f.actions.renameProject(home, '新禾')).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual(data);
	});

	it('拒绝归档到已有文件夹，撤销时遇原目录被占用也不合并', async () => {
		const blocked = await fixture({ ...notes, '项目/归档/青禾/别的.png': '图' });
		expect(await blocked.actions.archiveProject(home)).toBeNull();
		expect(blocked.rename).not.toHaveBeenCalled();
		const f = await fixture(notes);
		const archived = (await f.actions.archiveProject(home))!;
		f.add('项目/青禾/其他附件.png', '新图');
		await undo();
		expect(f.contents.get(archived)).toBe(notes[home]);
		expect(f.contents.get('项目/青禾/其他附件.png')).toBe('新图');
		expect(f.rename).toHaveBeenCalledTimes(1);
	});

	it('文件夹改名失败时退回笔记名，拒绝移动附件笔记和目录外的旧项目', async () => {
		const data = { ...notes, '旧项目/手册.md': '---\ntype: project\n---\n' };
		const f = await fixture(data);
		const move = f.rename.getMockImplementation()!;
		f.rename.mockImplementationOnce(move).mockRejectedValueOnce(new Error('folder locked'));
		expect(await f.actions.renameProject(home, '新禾')).toBeNull();
		expect(f.rename.mock.calls.map(([, to]) => to)).toEqual(['项目/青禾/新禾.md', '项目/新禾', home]);
		expect(await f.actions.archiveProject('项目/青禾/会议记录.md')).toBeNull();
		expect(await f.actions.archiveProject('旧项目/手册.md')).toBeNull();
		expect(Object.fromEntries(f.contents)).toEqual(data);
	});
});

const taskLine = '- [ ] Task 📅 2026-12-20\n';
const daily = '日记/2026-12-20.md';
const nested = '项目/A/A.md';
const flat = '项目/a.md';
const archive = '项目/归档/A/A.md';
const typed = '---\ntype: project\n---\n';

describe('改归项目的链接目标', () => {
	it.each(['项目/A.md', nested])('主页 %s 的待办、里程碑和跳转按路径归属，月目标仅统计显式链接', async (path) => {
		const f = await fixture({ [path]: taskLine + '## 里程碑\n- [ ] M 📅 2026-12-20\n' });
		const own = f.index.tasksOn(today).find((task) => !task.milestone)!;
		expect(own.project).toBeUndefined();
		expect(f.projects.resolve('a')?.path).toBe(path);
		expect(f.projects.ofTask(own)?.path).toBe(path);
		const openProject = vi.fn();
		openProjectOf({ ...f, openProject } as never, own, { stopPropagation() {}, preventDefault() {} } as Event);
		expect(openProject).toHaveBeenCalledWith(path);
		expect(goalProgress(f as never, '2026-12-01', '2026-12-31', 'A')).toEqual({ done: 0, total: 0 });
		expect(await f.actions.addTask(today, '关联 [[' + path.slice(0, -3) + '|A]]')).toBe(true);
		expect(projectDetail(f, path, today)).toMatchObject({ tasks: { total: 2 }, milestones: { total: 1 } });
		expect(goalProgress(f as never, '2026-12-01', '2026-12-31', 'A')).toEqual({ done: 0, total: 1 });
	});
	it.each(['A/会议', '会议', '项目/A/会议'])('日程归到 B 后保留正文链接 %s，项目名、颜色和跳转均取 B', async (name) => {
		const child = '项目/A/会议.md', target = '项目/B/B.md';
		const original = '## 日程\n- 09:00 讨论 [[' + name + ']] [[项目/A/A]]\n';
		const f = await fixture({ [daily]: original, [nested]: typed, [child]: 'child', '项目/会议.md': 'flat',
			[target]: '---\ntype: project\nlexdays-category: 工作\n---\n' });
		Object.assign(f.rawApp.metadataCache, {
			getFirstLinkpathDest: (link: string, source: string) => source === daily && link === name
				? f.rawApp.vault.getAbstractFileByPath(child) : null,
		});
		const picked = vi.fn(), picker = new ProjectPicker(f as never, picked);
		picker.onChooseSuggestion(picker.getSuggestions('B')[0]!);
		const [choice, create] = picked.mock.calls[0]!;
		expect(await f.actions.setScheduleProject(f.index.schedulesOn(today)[0]!, daily, choice, (n) => !!f.projects.resolve(n, daily), create)).toBe(true);
		const row = f.index.schedulesOn(today)[0]!;
		expect(f.contents.get(daily)).toBe(original.replace('[[项目/A/A]]', '[[项目/B/B|B]]'));
		expect(f.projects.ofText(row.title, row.path)?.path).toBe(target);
		const openProject = vi.fn(), plugin = { ...f, openProject, onRefresh: () => () => {} } as never;
		expect(schedTone(plugin, row.title, row.path)).toBe('lp-sbar lp-pc-blue');
		for (const source of [row.title, row]) {
			expect(scheduleParts(source, f.projects).project).toBe('B');
			expect(projectMark(plugin, source)).toEqual({ name: 'B', tone: 'lp-pc-blue' });
			openProjectOf(plugin, source, { stopPropagation() {}, preventDefault() {} } as Event);
		}
		expect(openProject.mock.calls).toEqual([[target], [target]]);
		await undo();
		expect(f.contents.get(daily)).toBe(original);
	});
	it('相同日程标题按来源区分普通外部笔记、同名主页和子文档，保留项目别名', async () => {
		const target = '项目/会议/会议.md', other = '资料/会议.md';
		const f = await fixture({ [target]: typed, '项目/会议.md': typed, [other]: '正文', [nested]: typed, '项目/A/会议.md': 'child' });
		Object.assign(f.rawApp.metadataCache, {
			getFirstLinkpathDest: (link: string, path: string) => link === '会议'
				? f.rawApp.vault.getAbstractFileByPath(path === daily ? target : path === nested ? '项目/A/会议.md' : other) : null,
		});
		const openProject = vi.fn(), plugin = { ...f, openProject, onRefresh: () => () => {} } as never;
		for (const path of [daily, nested, '其他.md']) {
			const source = { title: '讨论 [[会议#议题|周会]]', path };
			expect(scheduleParts(source, f.projects).project).toBe(path === daily ? '周会' : undefined);
			expect(projectMark(plugin, source)?.name).toBe(path === daily ? '会议' : undefined);
			openProjectOf(plugin, source, { stopPropagation() {}, preventDefault() {} } as Event);
		}
		expect(openProject.mock.calls).toEqual([[target]]);
	});
	it.each(['项目/A.md', nested])('按文件名选中 %s，显示名与其他项目别名相同时按原路径和分类写入', async (path) => {
		const f = await fixture({
			[path]: '---\ntype: project\nproject: Friendly\nlexdays-category: 个人\n---\n',
			'项目/0.md': '---\naliases: [Friendly]\n---\n',
			[daily]: '## 待办\n- [ ] Task #工作 📅 2026-12-20\n## 日程\n- 09:00 Meeting #工作\n',
		});
		const isProject = (name: string) => !!f.projects.resolve(name);
		const picked = vi.fn();
		const picker = new ProjectPicker(f as never, picked);
		expect(f.projects.find('A')?.path).toBe(path);
		const choice = picker.getSuggestions('A')[0]!;
		f.projects.invalidate();
		f.projects.list();
		picker.onChooseSuggestion(choice);
		const [target, create] = picked.mock.calls[0]!;
		const link = '[[' + path.slice(0, -3) + '|Friendly]]';
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, target, isProject, create)).toBe(true);
		expect(f.contents.get(daily)).toContain('Task ' + link);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('已归到 Friendly');
		await undo();
		expect(f.contents.get(daily)).toBe('## 待办\n- [ ] Task #工作 📅 2026-12-20\n## 日程\n- 09:00 Meeting #工作\n');
		expect(await f.actions.setScheduleProject(f.index.schedulesOn(today)[0]!, daily, target, isProject, create)).toBe(true);
		expect(f.contents.get(daily)).toContain('Meeting ' + link);
		expect(await f.actions.addTask(today, 'New', { project: target })).toBe(true);
		expect(f.contents.get(daily)).toContain('New ' + link);
	});
	it.each(['选择前', '写回时'])('%s主页被同名新文件替换，不改挂到替身或同名别名', async (when) => {
		const f = await fixture({ [nested]: typed, [daily]: taskLine });
		const original = f.rawApp.vault.getAbstractFileByPath(nested);
		const picked = vi.fn();
		const picker = new ProjectPicker(f as never, picked);
		const choice = picker.getSuggestions('A')[0]!;
		const replace = async () => {
			await f.rename(f.rawApp.vault.getAbstractFileByPath(nested)!, '项目/A/旧.md');
			f.add(nested, typed);
			f.projects.invalidate();
		};
		if (when === '选择前') await replace();
		else {
			const process = f.rawApp.vault.process;
			f.rawApp.vault.process = async (file, update) => { await replace(); return process(file, update); };
		}
		picker.onChooseSuggestion(choice);
		const [target, create] = picked.mock.calls[0]!;
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, target, () => false, create)).toBe(false);
		expect(f.contents.get(daily)).toBe(taskLine);
		// 链接在 process 前准备好，不得用替身重新生成，落笔时仍须拒绝整次操作。
		if (when === '选择前') expect(f.fileToLinktext).not.toHaveBeenCalled();
		else {
			expect(f.fileToLinktext).toHaveBeenCalledOnce();
			expect(f.fileToLinktext.mock.calls[0]![0]).toBe(original);
		}
	});
	it('宿主从原笔记解析到子文档的短链接原样保留', async () => {
		const original = '- [ ] 参阅 [[会议#计划|正文]] [[A/会议]] [[A]] 📅 2026-12-20\n';
		const f = await fixture({ [daily]: original, [nested]: typed, '项目/A/会议.md': 'child', '项目/会议.md': 'flat' });
		Object.assign(f.rawApp.metadataCache, {
			getFirstLinkpathDest: (name: string, source: string) => source === daily && ['会议', 'A/会议'].includes(name)
				? f.rawApp.vault.getAbstractFileByPath('项目/A/会议.md') : null,
		});
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, null, (n) => !!f.projects.resolve(n, daily))).toBe(true);
		expect(f.contents.get(daily)).toBe(original.replace(' [[A]]', ''));
	});

	it.each(['[[项目/A/会议]]', '[[../项目/A/会议.md#议题|会议]]'])('待办与日程保留子文档 %s，只替换主页链接', async (child) => {
		const original = '## 待办\n- [ ] 参阅 ' + child + ' [[项目/A/A]] 📅 2026-12-20\n'
			+ '## 日程\n- 09:00 讨论 ' + child + ' [[../项目/A/A#计划|A]]\n';
		const f = await fixture({ [nested]: typed, '项目/B/B.md': typed, '项目/A/会议.md': 'child', '项目/会议.md': 'flat', [daily]: original });
		const isProject = (name: string) => !!f.projects.resolve(name);
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'B', isProject)).toBe(true);
		const taskOnly = original.replace('[[项目/A/A]]', '[[项目/B/B|B]]');
		expect(f.contents.get(daily)).toBe(taskOnly);
		expect(await f.actions.setScheduleProject(f.index.schedulesOn(today)[0]!, daily, null, isProject)).toBe(true);
		expect(f.contents.get(daily)).toBe(taskOnly.replace(' [[../项目/A/A#计划|A]]', ''));
		await undo();
		expect(f.contents.get(daily)).toBe(taskOnly);
	});
});

describe('同名项目的路径归属与恢复', () => {
	it.each([true, false])('归档方向 %s，拒绝目标冲突，撤销也不覆盖占据原目录的文件', async (archiving) => {
		const from = archiving ? nested : archive, to = archiving ? archive : nested;
		const dest = to.slice(0, -5);
		for (const conflict of [dest, dest + '/other.txt', to, dest.toLowerCase() + '.md']) {
			const original = { [from]: taskLine, [conflict]: 'other' };
			const f = await fixture(original);
			expect(await f.actions.archiveProject(from, archiving)).toBeNull();
			expect(f.rename).not.toHaveBeenCalled();
			expect(Object.fromEntries(f.contents)).toEqual(original);
		}
		const f = await fixture({ [from]: taskLine });
		expect(await f.actions.archiveProject(from, archiving)).toBe(to);
		const old = from.slice(0, -5);
		f.add(old, 'other');
		await undo();
		expect(Object.fromEntries(f.contents)).toEqual({ [to]: taskLine, [old]: 'other' });
	});
	it.each(['项目/B/later.md', '项目/A/later.md', '项目/B/A.md'])('改名后新增 %s，撤销不移动或覆盖新成员', async (incoming) => {
		const f = await fixture({ [nested]: taskLine });
		expect(await f.actions.renameProject(nested, 'B')).toBe('项目/B/B.md');
		f.add(incoming, 'later');
		await undo();
		expect(Object.fromEntries(f.contents)).toEqual({ '项目/B/B.md': taskLine, [incoming]: 'later' });
	});
	it('归档后在原文件上编辑，撤销整夹移动时保留主页与附件的新内容', async () => {
		const f = await fixture({ [nested]: taskLine, '项目/A/合同.pdf': 'original' });
		expect(await f.actions.archiveProject(nested)).toBe(archive);
		f.contents.set(archive, 'edited');
		f.contents.set('项目/归档/A/合同.pdf', 'new contract');
		await undo();
		expect(Object.fromEntries(f.contents)).toEqual({ [nested]: 'edited', '项目/A/合同.pdf': 'new contract' });
		expect(f.index.tasksOn(today)).toEqual([]);
	});
	const tasks = (f: Awaited<ReturnType<typeof fixture>>) =>
		f.index.tasksOn(today).map((task) => [task.path, task.display]).sort();
	it.each(['改名', '归档', '取消归档', '撤销', '缓存已更新'])('整夹%s后立即补读已索引的子文档待办，不等元数据通知', async (mode) => {
		const from = mode === '取消归档' ? archive : nested;
		const dir = from.slice(0, -5);
		const child = dir + '/会议.md', other = dir + '/资料/说明.md';
		const f = await fixture({ [from]: taskLine, [child]: 'before', [other]: 'unchanged' });
		const file = f.rawApp.vault.getMarkdownFiles().find((note) => note.path === child)!;
		const before = f.cache(file);
		const edit = async () => {
			f.contents.set(file.path, '- [ ] Meeting 📅 2026-12-20\n');
			if (mode !== '缓存已更新') f.rawApp.metadataCache.getFileCache = (note) => note === file ? before : f.cache(note);
			await f.index.onCreated(file as never);
			expect(tasks(f)).toContainEqual([file.path, 'Meeting']);
			f.cachedRead.mockClear();
		};
		if (mode !== '撤销') await edit();
		if (mode === '归档') expect(await f.actions.archiveProject(from)).toBe(archive);
		else if (mode === '取消归档') expect(await f.actions.archiveProject(from, false)).toBe(nested);
		else expect(await f.actions.renameProject(from, 'B')).toBe('项目/B/B.md');
		if (mode === '撤销') {
			await edit();
			await undo();
			expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('已撤销');
		}
		expect(tasks(f)).toEqual(tasks(await fixture(Object.fromEntries(f.contents))));
		expect(f.cachedRead.mock.calls.map(([note]) => note.path)).not.toContainEqual(expect.stringContaining('/说明.md'));
		await f.index.onChanged(file as never, f.contents.get(file.path)!, f.cache(file));
		expect(tasks(f)).toHaveLength(2);
	});
	it.each(['主页占用', '子文档也被占用', '首次补读失败'])('整夹移动落盘后报错，现有索引与重建一致（%s）', async (mode) => {
		const child = '项目/A/会议.md', other = '- [ ] Other 📅 2026-12-20\n';
		const f = await fixture({ [nested]: taskLine, [child]: taskLine });
		const move = f.rename.getMockImplementation()!;
		f.rename.mockImplementationOnce(move).mockImplementationOnce(async (entry, to) => {
			await move(entry, to);
			f.add(nested, other);
			if (mode === '子文档也被占用') await f.index.onCreated(f.add(child, other) as never);
			if (mode === '首次补读失败') f.cachedRead.mockRejectedValueOnce(new Error('temporary read error'));
			throw new Error('sync error');
		});
		expect(await f.actions.renameProject(nested, 'B')).toBeNull();
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('项目/B/B.md');
		expect(f.contents.get(nested)).toBe(other);
		expect(f.contents.get('项目/B/B.md')).toBe(taskLine);
		const rebuilt = await fixture(Object.fromEntries(f.contents));
		expect(tasks(f)).toEqual(tasks(rebuilt));
		// 整夹事件晚于新文件的创建通知，也不能把占位者清掉。
		const movedChild = f.rawApp.vault.getAbstractFileByPath('项目/B/会议.md');
		await f.index.onRenamed(movedChild as never, child);
		expect(tasks(f)).toEqual(tasks(rebuilt));
	});
	it.each(['退回原位', '留在中间位置', '相邻目录已落盘'])('第一步改名被宿主索引后异常，恢复到%s时没有遗漏或残留', async (mode) => {
		const middle = '项目/A/B.md', recovery = '项目/A (2)/A (2).md';
		const f = await fixture({ [nested]: taskLine, '项目/A/会议.md': taskLine });
		const move = f.rename.getMockImplementation()!;
		f.rename.mockImplementationOnce(async (entry, to) => {
			await move(entry, to);
			await f.index.onRenamed(entry as never, nested);
			if (mode !== '退回原位') f.add(nested, '- [ ] Other 📅 2026-12-20\n');
			throw new Error('sync error');
		}).mockImplementationOnce(async (entry, to) => {
			if (mode !== '留在中间位置') await move(entry, to);
			throw new Error('restore error');
		});
		expect(await f.actions.renameProject(nested, 'B')).toBeNull();
		const actual = mode === '退回原位' ? nested : mode === '留在中间位置' ? middle : recovery;
		expect(f.contents.get(actual)).toBe(taskLine);
		if (actual !== nested) expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain(actual);
		expect(tasks(f)).toEqual(tasks(await fixture(Object.fromEntries(f.contents))));
	});
	it.each([[false, false], [false, true], [true, false], [true, true]])('平铺归档.md 可撤销、回滚和取消归档（已有目录 %s，读取失败 %s）', async (had, fail) => {
		const path = '项目/归档.md', dest = '项目/归档/归档.md';
		const original = { [path]: typed + taskLine, ...(had ? { '项目/归档/C.md': typed } : {}) };
		const f = await fixture(original);
		if (fail) f.cachedRead.mockRejectedValueOnce(new Error('refresh failed'));
		const moved = await f.actions.archiveProject(path);
		expect(moved).toBe(fail ? null : dest);
		if (moved) await undo();
		expect(Object.fromEntries(f.contents)).toEqual(original);
		expect(f.index.tasksOn(today).map((task) => task.path)).toEqual([path]);
		expect(console.error).not.toHaveBeenCalledWith('LexDays: rollback failed', expect.anything());
		expect(await f.actions.archiveProject(path)).toBe(dest);
		expect(await f.actions.archiveProject(dest, false)).toBe(path);
		expect(Object.fromEntries(f.contents)).toEqual(original);
	});
	it('归档容器已存在时可以直接取消归档，后来新增的同名文件仍阻止恢复', async () => {
		const path = '项目/归档.md', archived = '项目/归档/归档.md';
		const f = await fixture({ '项目/归档/其他.md': typed });
		expect(await f.actions.createProject('归档')).toBe(path);
		expect(await f.actions.archiveProject(path)).toBe(archived);
		expect(await f.actions.archiveProject(archived, false)).toBe(path);
		expect(await f.actions.archiveProject(path)).toBe(archived);
		f.add(path, 'other');
		await undo();
		expect(await f.actions.archiveProject(archived, false)).toBeNull();
		expect(f.contents.get(path)).toBe('other');
		expect(f.contents.get(archived)).toContain('type: 项目');
		expect(f.contents.get('项目/归档/其他.md')).toBe(typed);
	});

	it.each([false, true])('列表去重不丢主页、完整路径和统计，移动可立即撤销（倒序 %s）', async (reverse) => {
		const original = { [nested]: taskLine, [flat]: taskLine, [daily]: '- [ ] 日记 [[项目/A/A]] 📅 2026-12-20' };
		const f = await fixture(reverse ? Object.fromEntries(Object.entries(original).reverse()) : original);
		const own = f.index.tasksOn(today).find((task) => task.path === nested)!;
		expect(f.projects.list().map((p) => p.path)).toEqual([flat]);
		expect(f.projects.ofTask(own)?.path).toBe(nested);
		expect(f.projects.resolve('项目/A/A')?.path).toBe(nested);
		expect(projectDetail(f, flat, today)?.tasks.total).toBe(1);
		expect(projectDetail(f, nested, today)?.tasks.total).toBe(2);
		for (const from of [flat, nested]) {
			for (const rename of [true, false]) {
				const target = rename ? await f.actions.renameProject(from, 'B') : await f.actions.archiveProject(from);
				expect(target).toBeTruthy();
				await undo();
				expect(Object.fromEntries(f.contents)).toEqual(original);
				expect(projectDetail(f, nested, today)?.tasks.total).toBe(2);
			}
		}
	});
	it.each([flat, nested])('索引刷新失败后恢复同名项目 %s，附件和待办仍在原位', async (from) => {
		const original = { [flat]: 'flat', [nested]: taskLine, '项目/A/合同.pdf': 'PDF' };
		const f = await fixture(original);
		f.cachedRead.mockRejectedValueOnce(new Error('refresh failed'));
		expect(await f.actions.archiveProject(from)).toBeNull();
		expect(Object.fromEntries(f.contents)).toEqual(original);
		expect(f.index.tasksOn(today).map((task) => task.path)).toEqual([nested]);
		expect(console.error).not.toHaveBeenCalledWith('LexDays: rollback failed', expect.anything());
	});
	it('附件刷新失败、首次回退也失败时仍恢复整夹与原待办索引', async () => {
		const child = '项目/A/会议.md';
		const original = { [nested]: taskLine, [child]: taskLine, [flat]: 'flat' };
		const f = await fixture(original);
		f.cachedRead.mockResolvedValueOnce(taskLine).mockRejectedValueOnce(new Error('child read failed'));
		f.rename.mockImplementationOnce(f.rename.getMockImplementation()!).mockRejectedValueOnce(new Error('locked'));
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(Object.fromEntries(f.contents)).toEqual(original);
		expect(f.index.tasksOn(today).map((task) => task.path).sort()).toEqual([nested, child]);
	});
	it('大小写不同的两份主页都能精确查找，允许还原原有副本，拒绝事后新增的同名文件', async () => {
		const other = '项目/a/a.md';
		const original = { [other]: 'small', [nested]: 'capital' };
		const f = await fixture(original);
		for (const path of [nested, other]) {
			expect(f.projects.resolve(path)?.path).toBe(path);
			expect(await f.actions.renameProject(path, 'B')).toBe('项目/B/B.md');
			await undo();
			expect(Object.fromEntries(f.contents)).toEqual(original);
		}
		await f.actions.archiveProject(nested);
		f.add(flat, 'later');
		await undo();
		expect(Object.fromEntries(f.contents)).toEqual({ [other]: 'small', [archive]: 'capital', [flat]: 'later' });
	});

	it.each(['项目/b.md', '项目/b/附件.pdf', '项目/B/B.md'])('改主页后目标 %s 被占用，保全双方并回退主页', async (conflict) => {
		const original = { [nested]: taskLine, '项目/A/合同.pdf': 'PDF' };
		const f = await fixture(original);
		const move = f.rename.getMockImplementation()!;
		f.rename.mockImplementationOnce(async (entry, to) => { await move(entry, to); f.add(conflict, 'other'); });
		expect(await f.actions.renameProject(nested, 'B')).toBeNull();
		expect(Object.fromEntries(f.contents)).toEqual({ ...original, [conflict]: 'other' });
		expect(f.projects.byPath(nested)).toBeDefined();
		expect(f.rename.mock.calls.map(([, to]) => to)).toEqual(['项目/A/B.md', nested]);
	});
	it('归档前名录未刷新也拦住另一种布局，改名中间路径忽略大小写', async () => {
		const f = await fixture({ [nested]: taskLine });
		f.projects.list(true);
		f.add('项目/归档/a.md', 'other');
		f.add('项目/A/b.md', 'child');
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(await f.actions.renameProject(nested, 'B')).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
	});
	it.each(['afterFile', 'afterFolder', 'retry'])('宿主改名后报错或首次补偿失败也能还原 %s', async (mode) => {
		const f = await fixture(notes);
		const move = f.rename.getMockImplementation()!;
		if (mode !== 'afterFile') f.rename.mockImplementationOnce(move);
		if (mode === 'retry') f.rename.mockRejectedValueOnce(new Error('folder')).mockRejectedValueOnce(new Error('locked'));
		else f.rename.mockImplementationOnce(async (entry, to) => { await move(entry, to); throw new Error('after'); });
		expect(await f.actions.renameProject(home, '新禾')).toBeNull();
		expect(Object.fromEntries(f.contents)).toEqual(notes);
		expect(f.projects.byPath(home)).toBeDefined();
	});
	it.each([['项目/A.md', '项目/B.md'], [nested, '项目/B/B.md']])('改名落盘后报错且 %s 被占，提示实际位置并刷新双方索引', async (from, to) => {
		const f = await fixture({ [from]: taskLine, '项目/A/合同.pdf': 'PDF', '项目/A/会议.md': taskLine });
		const move = f.rename.getMockImplementation()!;
		if (from === nested) f.rename.mockImplementationOnce(move);
		f.rename.mockImplementationOnce(async (entry, dest) => {
			await move(entry, dest);
			f.add(from, 'other');
			throw new Error('sync error');
		});
		expect(await f.actions.renameProject(from, 'B')).toBeNull();
		const dir = from === nested ? '项目/B' : '项目/A';
		expect(f.contents.get(from)).toBe('other');
		expect(f.contents.get(to)).toBe(taskLine);
		expect(f.contents.get(dir + '/合同.pdf')).toBe('PDF');
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain(to);
		expect(f.index.tasksOn(today).map((task) => task.path).sort()).toEqual([to, dir + '/会议.md'].sort());
		expect(projectDetail(f, from, today)).toMatchObject({ goal: 'other', tasks: { total: 0 } });
		expect(projectDetail(f, to, today)?.tasks.total).toBe(1);
	});
	it('归档落盘后刷新失败且原位有新待办，两份笔记分别归属真实路径', async () => {
		const f = await fixture({ [nested]: taskLine });
		f.cachedRead.mockImplementationOnce(async () => {
			f.add(nested, '- [ ] Other 📅 2026-12-20\n');
			throw new Error('read failed');
		});
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain(archive);
		expect(f.index.tasksOn(today).map((task) => [task.path, task.display])).toEqual(expect.arrayContaining([
			[nested, 'Other'], [archive, 'Task'],
		]));
	});
	it('原位被抢占时保全双方，避开已用名称，提示可识别的原笔记实际位置', async () => {
		const f = await fixture({ [nested]: taskLine, '项目/a (2).md': 'existing', '项目/A/合同.pdf': 'PDF' });
		f.rename.mockImplementationOnce(f.rename.getMockImplementation()!).mockImplementationOnce(async () => {
			f.add(nested, 'other');
			throw new Error('locked');
		});
		expect(await f.actions.renameProject(nested, 'B')).toBeNull();
		const recovery = '项目/A (3)/A (3).md';
		expect(Object.fromEntries(f.contents)).toEqual({ [nested]: 'other', '项目/a (2).md': 'existing', '项目/A/合同.pdf': 'PDF', [recovery]: taskLine });
		expect(f.projects.list().map((p) => p.path)).toEqual(expect.arrayContaining([nested, recovery]));
		expect(f.index.tasksOn(today).map((task) => task.path)).toEqual([recovery]);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain(recovery);
	});
});

describe('项目菜单与移动队列', () => {
	afterEach(() => vi.unstubAllGlobals());

	function prepareMove(f: Fixture, path: string, op: string) {
		const selected = f.projects.byPath(path)!;
		const action = vi.spyOn(f.actions, op === '改名' ? 'renameProject' : 'archiveProject');
		const openProject = vi.fn();
		projectMenu({ ...f, openProject } as never, selected, { x: 0, y: 0 });
		let submit: () => void | Promise<void> = Menu.latest.items.find((item) => item.title === op)!.click!;
		if (op === '改名') {
			vi.stubGlobal('window', { setTimeout: () => 0 });
			const opened = vi.spyOn(NewProjectModal.prototype, 'onOpen');
			submit();
			const form = (opened.mock.instances[0] as NewProjectModal).contentEl as unknown as MockElement;
			form.querySelector('input')!.change!('C');
			submit = form.querySelector('.mod-cta')!.click!;
		}
		return { selected, action, openProject, submit };
	}

	for (const change of ['替换文件', '切换目录']) it.each(['菜单转改名框', '直接打开改名框', '按路径排队'])('%s后' + change + '，拒绝改名', async (entry) => {
		const f = await fixture({ [nested]: typed });
		const plugin = { ...f, openProject: vi.fn() } as never;
		vi.stubGlobal('window', { setTimeout: () => 0 });
		const opened = vi.spyOn(NewProjectModal.prototype, 'onOpen');
		const original = f.rawApp.vault.getMarkdownFiles()[0]!;
		if (entry === '菜单转改名框') projectMenu(plugin, f.projects.byPath(nested)!, { x: 0, y: 0 });
		if (entry === '直接打开改名框') new NewProjectModal(plugin, nested).open();
		const queued = entry === '按路径排队' ? f.actions.renameProject(nested, 'C') : null;
		// 在 Writer 的下一次微任务执行前替换文件或切换目录。
		if (change === '替换文件') {
			const removed = f.rawApp.fileManager.trashFile(original);
			const next = f.add(nested, '另一项目');
			f.projects.invalidate();
			expect(f.projects.selectedFile(f.projects.byPath(nested)!)).toBe(next);
			await removed;
		} else {
			await changeRoot(f, '项目/A');
			expect(f.projects.byPath(nested)?.location?.layout).toBe('flat');
		}
		if (queued) {
			expect(await queued).toBeNull();
		} else {
			if (entry === '菜单转改名框') Menu.latest.items.find((item) => item.title === '改名')!.click!();
			const form = (opened.mock.instances[0] as NewProjectModal).contentEl as unknown as MockElement;
			form.querySelector('input')!.change!('C');
			await form.querySelector('.mod-cta')!.click!();
		}
		expect(f.rename).not.toHaveBeenCalled();
		expect(f.contents.get(nested)).toBe(change === '替换文件' ? '另一项目' : typed);
	});

	for (const op of ['改名', '归档']) for (const folder of [true, false]) {
		it.each(['仅重建名录', '切换目录', '切回原目录'])(op + '排队时%s，保持所选' + (folder ? '整夹' : '单篇') + '范围', async (mode) => {
			const pdf = '项目/A/合同.pdf', original = { [nested]: typed, [pdf]: 'PDF' };
			const f = await fixture(original);
			const initial = folder ? '项目' : '项目/A';
			if (!folder) await changeRoot(f, initial);
			const { selected, action, openProject, submit } = prepareMove(f, nested, op);
			expect(selected.location?.layout).toBe(folder ? 'folder' : 'flat');
			const { release, busy } = pauseWriter(f);
			let submitted: void | Promise<void>;
			try {
				submitted = submit();
				expect(action).toHaveBeenCalledOnce();
				if (mode !== '仅重建名录') await changeRoot(f, folder ? '项目/A' : '项目');
				if (mode !== '切换目录') await changeRoot(f, initial);
				expect(f.projects.byPath(nested)).not.toBe(selected);
				expect(f.rename).not.toHaveBeenCalled();
			} finally { release(); }
			await busy;
			await submitted;
			const moved = await action.mock.results[0]!.value;
			if (mode === '切换目录') {
				expect(moved).toBeNull();
				expect(f.rename).not.toHaveBeenCalled();
				expect(openProject).not.toHaveBeenCalled();
				expect(Object.fromEntries(f.contents)).toEqual(original);
			} else {
				const target = op === '改名' ? (folder ? '项目/C/C.md' : '项目/A/C.md') : (folder ? archive : '项目/A/归档/A.md');
				expect(moved).toBe(target);
				const attachment = folder ? target.replace(/[^/]+$/, '合同.pdf') : pdf;
				expect(Object.fromEntries(f.contents)).toEqual({ [target]: typed, [attachment]: 'PDF' });
			}
		});
	}

	it.each(['项目/归档', '客户'])('排队时切到 %s，旧归档按有效根和归档状态核对', async (root) => {
		const f = await fixture({ [archive]: typed });
		const { release, busy } = pauseWriter(f);
		const pending = f.actions.renameProject(archive, 'C');
		try { await changeRoot(f, root); } finally { release(); }
		await busy;
		if (root === '客户') {
			expect(await pending).toBe('项目/归档/C/C.md');
		} else {
			expect(await pending).toBeNull();
			expect(f.rename).not.toHaveBeenCalled();
			expect(f.contents.get(archive)).toBe(typed);
		}
	});

	it('主页仍是原文件但同路径文件夹已被替换，不能移动新文件夹', async () => {
		const f = await fixture({ [nested]: typed });
		const vault = f.rawApp.vault, file = vault.getMarkdownFiles()[0]!;
		const { submit, action } = prepareMove(f, nested, '归档');
		await f.rename(vault.getAbstractFileByPath('项目/A')!, '项目/旧');
		f.add('项目/A/新合同.pdf', 'PDF');
		await f.rename(file, nested);
		f.rename.mockClear();
		f.projects.invalidate();
		expect(vault.getAbstractFileByPath(nested)).toBe(file);
		submit();
		expect(await action.mock.results[0]!.value).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual({ [nested]: typed, '项目/A/新合同.pdf': 'PDF' });
	});

	for (const op of ['改名', '归档', '取消归档']) for (const folder of [false, true]) {
		it.each(['仅刷新名录', '替换但未刷新', '打开后替换', '排队时替换'])(
			op + '（' + (folder ? '文件夹' : '平铺') + '）%s，操作只对原文件生效', async (mode) => {
				const base = op === '取消归档' ? '项目/归档' : '项目';
				const path = base + (folder ? '/A/A.md' : '/A.md');
				const f = await fixture({ [path]: typed + '原项目' });
				const vault = f.rawApp.vault;
				const original = vault.getMarkdownFiles()[0]!;
				const { selected, action, openProject, submit } = prepareMove(f, path, op);
				const { release, busy } = pauseWriter(f);
				let submitted: void | Promise<void> = undefined;
				try {
					if (mode === '排队时替换') submitted = submit();
					if (mode !== '仅刷新名录') {
						await vault.createFolder('备份');
						await f.rename(folder ? vault.getAbstractFileByPath(base + '/A')! : original, folder ? '备份/A' : '备份/A.md');
						const next = f.add(path, typed + '另一项目');
						if (folder) f.add(base + '/A/新合同.pdf', 'PDF');
						if (mode !== '替换但未刷新') {
							await f.index.onRenamed(original as never, path);
							await f.index.onCreated(next as never);
							await f.index.onChanged(next as never, f.contents.get(path)!, f.cache(next));
						}
						f.rename.mockClear();
					}
					if (mode !== '替换但未刷新') {
						f.projects.invalidate();
						expect(f.projects.byPath(path)).not.toBe(selected);
					}
					if (mode !== '排队时替换') submitted = submit();
				} finally { release(); }
				await busy;
				await submitted;
				const moved = await action.mock.results[0]!.value;
				if (mode === '仅刷新名录') {
					const target = op === '改名' ? (folder ? '项目/C/C.md' : '项目/C.md')
						: op === '归档' ? (folder ? archive : '项目/归档/A.md') : (folder ? nested : '项目/A.md');
					expect(moved).toBe(target);
					expect(vault.getAbstractFileByPath(target)).toBe(original);
				} else {
					expect(moved).toBeNull();
					expect(f.rename).not.toHaveBeenCalled();
					expect(openProject).not.toHaveBeenCalled();
					expect(Object.fromEntries(f.contents)).toEqual({
						[folder ? '备份/A/A.md' : '备份/A.md']: typed + '原项目', [path]: typed + '另一项目',
						...(folder ? { [base + '/A/新合同.pdf']: 'PDF' } : {}),
					});
				}
			});
	}
});

function pauseWriter(f: Fixture) {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const busy = f.actions.writer.run(null, () => gate);
	return { release, busy };
}

describe('项目详情写回只认原主页', () => {
	const data = typed + '目标\n\n## 里程碑\n- [ ] 验收 📅 2026-12-20\n';

	it.each(['"type"', "'type'"])('名录刷新后能修改 %s 项目原有的状态行，撤销逐字还原', async (key) => {
		const note = `---\n${key}: project\n'status': active # 状态\n---\n目标\n`;
		const f = await fixture({ [nested]: note });
		const selected = f.projects.byPath(nested)!;
		const file = f.projects.selectedFile(selected)!;
		f.projects.invalidate();
		expect(await f.actions.setProjectStatus(nested, 'paused', file, selected)).toBe(true);
		expect(f.contents.get(nested)).toBe(note.replace('active', 'paused'));
		await undo();
		expect(f.contents.get(nested)).toBe(note);
	});

	it.each(['状态改变', '普通记录', '会议类型'])('菜单打开后原文件变成%s，不按旧状态写入', async (mode) => {
		const f = await fixture({ [nested]: data });
		const status = vi.spyOn(f.actions, 'setProjectStatus');
		projectMenu(f as never, f.projects.byPath(nested)!, { x: 0, y: 0 });
		const next = mode === '状态改变' ? '---\ntype: project\nstatus: done\n---\n'
			: mode === '普通记录' ? '会议记录\n' : '---\ntype: 会议\n---\n会议记录\n';
		f.contents.set(nested, next);
		f.projects.invalidate();
		Menu.latest.items.find((item) => item.title === '暂停')!.click!();
		expect(await status.mock.results[0]!.value).toBe(false);
		expect(f.contents.get(nested)).toBe(next);
	});

	for (const phase of ['排队', '写入']) it.each(['状态', '截止', '目标', '分类', '添加里程碑', '勾选里程碑', '改里程碑日期', '添加待办'])(
		phase + '时被同内容的新项目替换，拒绝%s', async (action) => {
			const f = await fixture({ [nested]: data, [daily]: '## 待办\n' });
			const { actions, projects, rawApp } = f;
			const expected = projects.selectedFile(nested)!;
			const task = projectDetail(f, nested, today)!.milestoneList[0]!;
			const before = Object.fromEntries(f.contents);
			const replace = async () => {
				await rawApp.fileManager.trashFile(rawApp.vault.getMarkdownFiles().find((file) => file.path === nested)!);
				f.add(nested, data);
				projects.invalidate();
			};
			const process = rawApp.vault.process;
			if (phase === '写入') vi.spyOn(rawApp.vault, 'process').mockImplementationOnce(async (file, fn) => {
				await replace();
				return process(file, fn);
			});
			const { busy, release } = pauseWriter(f);
			const result = action === '状态' ? actions.setProjectStatus(nested, 'paused', expected)
				: action === '截止' ? actions.setProjectDeadline(nested, today, expected)
				: action === '目标' ? actions.setProjectGoal(nested, '变更', expected)
				: action === '分类' ? actions.setCategory({ kind: 'project', path: nested, expectedFile: expected }, '工作')
				: action === '添加里程碑' ? actions.addProjectMilestone(nested, '新里程碑', today, expected)
				: action === '勾选里程碑' ? actions.toggle(task)
				: action === '改里程碑日期' ? actions.reschedule(task, '2026-12-25')
				: actions.addProjectTask(nested, today, '新待办', expected);
			try { if (phase === '排队') await replace(); }
			finally { release(); }
			await busy;
			expect(await result).toBe(false);
			expect(projects.selectedFile(nested)).not.toBe(expected);
			expect(Object.fromEntries(f.contents)).toEqual(before);
		});

	it.each(['撤销前', '撤销写入时'])('%s出现逐字相同的替身也不撤销', async (phase) => {
		const f = await fixture({ [nested]: data });
		expect(await f.actions.setProjectStatus(nested, 'paused', f.projects.selectedFile(nested))).toBe(true);
		const after = f.contents.get(nested)!;
		const vault = f.rawApp.vault;
		const replace = async () => {
			await f.rawApp.fileManager.trashFile(vault.getMarkdownFiles()[0]!);
			f.add(nested, after);
		};
		if (phase === '撤销前') await replace();
		else {
			const process = vault.process;
			vi.spyOn(vault, 'process').mockImplementationOnce(async (file, fn) => { await replace(); return process(file, fn); });
		}
		await undo();
		expect(f.contents.get(nested)).toBe(after);
		expect(vi.mocked(showToast).mock.calls.at(-1)![0]).toBe('笔记在这之后又改过，没有撤销');
	});

	it.each(['切回上级', '变成会议', '仅刷新名录'])('原文件在队列等待时%s，核对当前项目身份', async (mode) => {
		const path = '项目/A/C.md';
		const f = await fixture({ [path]: data }, '项目/A');
		const { busy, release } = pauseWriter(f);
		const result = f.actions.setProjectStatus(path, 'paused', f.projects.selectedFile(path));
		if (mode === '切回上级') await changeRoot(f, '项目');
		if (mode === '变成会议') f.contents.set(path, '普通会议记录\n');
		f.projects.invalidate();
		const before = f.contents.get(path);
		release();
		await busy;
		expect(await result).toBe(mode === '仅刷新名录');
		if (mode === '仅刷新名录') await undo();
		expect(f.contents.get(path)).toBe(before);
	});
});

describe('项目名、归档和目录切换', () => {
	async function removeNote(f: Fixture, path: string) {
		const original = f.rawApp.vault.getMarkdownFiles().find((note) => note.path === path)!;
		await f.rawApp.fileManager.trashFile(original);
		f.index.onDeleted(path);
		f.projects.invalidate();
		return original;
	}

	async function replaceNote(f: Fixture, path: string, duringDelete?: () => void) {
		const content = f.contents.get(path)!;
		const original = await removeNote(f, path);
		duringDelete?.();
		const next = f.add(path, content);
		await f.index.onCreated(next as never);
		await f.index.onChanged(next as never, content, f.cache(next));
		f.projects.invalidate();
		f.projects.list(true);
		expect(next).not.toBe(original);
	}

	const root = '项目/A', meeting = root + '/归档/会议.md';

	for (const late of [false, true]) it.each([
		{ when: '启动前', depth: 3 }, { when: '启动前', depth: 12 },
		{ when: '启动后', depth: 4 }, { when: '启动后', depth: 12 },
		{ when: '切入期间', depth: 12 }, { when: '仅收到改名通知', depth: 12 },
	])('$when，第 $depth 层的同文会议移入归档旧位，原主页通知' + (late ? '后到' : '先到'), async ({ when, depth }) => {
		const early = when === '启动前';
		const source = root + '/资料'.repeat(depth - 1) + '/会议.md';
		const data = typed + '会议与主页正文相同\n';
		const f = await fixture({ [nested]: typed, ...(early ? { [source]: data } : {}) });
		const { vault } = f.rawApp;
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		await changeRoot(f, root);
		f.settings.createProjectFolder = true;
		const active = (await f.actions.createProject('C'))!;
		const path = (await f.actions.archiveProject(active))!;
		const original = vault.getMarkdownFiles().find((file) => file.path === path)!;
		f.contents.set(path, data);
		await f.index.onChanged(original as never, data, f.cache(original));
		if (when !== '切入期间') await changeRoot(f, '项目');
		const child = early ? vault.getMarkdownFiles().find((file) => file.path === source)! : f.add(source, data);
		if (early) expect(f.cachedRead).not.toHaveBeenCalledWith(child);
		else if (when !== '仅收到改名通知') await f.index.onCreated(child as never);
		if (when === '切入期间') await changeRoot(f, '项目');
		expect(f.projects.byPath(source)).toBeUndefined();
		expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
		await vault.createFolder('资料');
		await f.rename(original, '资料/C.md');
		await f.rename(child, path);
		if (!late) await f.index.onRenamed(original as never, path);
		await f.index.onRenamed(child as never, source);
		if (late) await f.index.onRenamed(original as never, path);
		f.projects.invalidate();
		expect(f.projects.byPath(path)).toBeUndefined();
		expect(f.projects.selectForMove(path)).toBeUndefined();
		expect(await f.actions.archiveProject(path, false)).toBeNull();
		expect(await f.actions.archiveProject(nested)).toBe(archive);
		expect(child.path).toBe('项目/归档/A/归档/C/C.md');
		expect(original.path).toBe('资料/C.md');
		expect(f.contents.get(child.path)).toBe(data);
	});

	async function independentProject(folder: boolean, archived: boolean, reuse = false) {
		const base = archived ? root + '/归档' : root;
		const path = base + (folder ? '/C/C.md' : '/C.md');
		const f = await fixture({ [nested]: typed, [meeting]: typed, ...(reuse ? { [path]: '草稿' } : {}) });
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		await changeRoot(f, root);
		if (reuse) {
			const vault = f.rawApp.vault, draft = vault.getMarkdownFiles().find((note) => note.path === path)!;
			await vault.createFolder('资料');
			if (folder) await f.rename(vault.getAbstractFileByPath(base + '/C')!, '资料/C');
			else await f.rename(draft, '资料/C.md');
			await f.index.onRenamed(draft as never, path);
			f.projects.invalidate();
			expect(f.contents.get(draft.path)).toBe('草稿');
		}
		f.settings.createProjectFolder = folder;
		const active = (await f.actions.createProject('C'))!;
		expect(archived ? await f.actions.archiveProject(active) : active).toBe(path);
		return { f, path };
	}

	for (const folder of [false, true]) for (const archived of [false, true]) {
		const layout = (archived ? '归档' : '活动') + (folder ? '同名文件夹' : '平铺');
		for (const late of [false, true]) it.each(['改名', archived ? '取消归档' : '归档'])(
			'切入目录后主动%s' + layout + '项目，切回上级' + (late ? '后' : '前') + '收到的改名通知不撤销登记', async (op) => {
				const note = (name: string, inArchive: boolean) =>
					root + (inArchive ? '/归档' : '') + (folder ? '/' + name : '') + '/' + name + '.md';
				const path = note('C', archived);
				const f = await fixture({ [nested]: typed, [path]: typed });
				expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
				await changeRoot(f, root);
				const file = f.projects.selectedFile(path)!;
				const target = op === '改名' ? await f.actions.renameProject(path, 'D') : await f.actions.archiveProject(path, !archived);
				expect(target).toBe(op === '改名' ? note('D', archived) : note('C', !archived));
				if (late) await changeRoot(f, '项目');
				await f.index.onRenamed(file, path);
				if (!late) await changeRoot(f, '项目');
				expect(file.path).toBe(target);
				expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
				expect(f.projects.affectsFolderLayout(target!)).toBe(true);
				expect(await f.actions.archiveProject(nested)).toBeNull();
			});

		it.each(['旧菜单', '排队'])('同步替换' + layout + '独立主页后拒绝%s操作，新选择可移动', async (mode) => {
			const { f, path } = await independentProject(folder, archived);
			const previous = f.projects.byPath(path)!;
			const action = vi.spyOn(f.actions, 'archiveProject');
			projectMenu({ ...f, openProject: vi.fn() } as never, previous, { x: 0, y: 0 });
			const submit = Menu.latest.items.find((item) => item.title === (archived ? '取消归档' : '归档'))!.click!;
			const { release, busy } = pauseWriter(f);
			f.rename.mockClear();
			try {
				if (mode === '排队') submit();
				await replaceNote(f, path);
				if (mode === '旧菜单') submit();
			} finally { release(); }
			await busy;
			expect(await action.mock.results[0]!.value).toBeNull();
			expect(f.rename).not.toHaveBeenCalled();
			expect(f.projects.selectedFile(previous)).toBeUndefined();
			const current = f.rawApp.vault.getAbstractFileByPath(path);
			const to = await f.actions.archiveProject(path, !archived);
			expect(to).not.toBeNull();
			expect(f.rawApp.vault.getAbstractFileByPath(to!)).toBe(current);
			await undo();
			await changeRoot(f, '项目');
			await replaceNote(f, path);
			expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
		});

		it(layout + '独立主页短暂离开时重建名录，再次同步后仍保护原会议和独立主页', async () => {
			const { f, path } = await independentProject(folder, archived, true);
			await changeRoot(f, '项目');
			await replaceNote(f, path, () => {
				expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
				expect(f.projects.byPath(path)).toBeUndefined();
			});
			expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
			expect(f.projects.byPath(meeting)).toBeUndefined();
			expect(f.index.projectGoal(meeting)).toBeUndefined();
			if (archived) expect(f.projects.byPath(path)?.location?.archiveRoot).toBe(root);
			await replaceNote(f, meeting);
			expect(f.projects.byPath(meeting)).toBeUndefined();
			expect(f.index.projectGoal(meeting)).toBeUndefined();
		});

		it.each(['保持空闲', '普通笔记复用'])('真正删除' + layout + '独立主页后%s，原会议随项目移动', async (mode) => {
			const { f, path } = await independentProject(folder, archived);
			await changeRoot(f, '项目');
			await removeNote(f, path);
			expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
			if (mode === '普通笔记复用') {
				const note = f.add(path, '普通会议记录');
				await f.index.onCreated(note as never);
				f.projects.invalidate();
				expect(f.projects.byPath(path)).toBeUndefined();
			}
			const contents = Object.fromEntries(f.contents);
			expect(await f.actions.archiveProject(nested)).toBe(archive);
			expect(f.contents.get('项目/归档/A/归档/会议.md')).toBe(typed);
			if (mode === '普通笔记复用') expect(f.contents.get(path.replace(root, '项目/归档/A'))).toBe('普通会议记录');
			await undo();
			expect(Object.fromEntries(f.contents)).toEqual(contents);
		});

		for (const reuse of [false, true]) for (const when of ['切回前', '切回后']) {
			it.each(['菜单改名', '菜单归档', '直接改名', '直接归档'])(
				when + '同步替换独立主页，禁止%s上级项目（同名文件夹 ' + folder + '，归档 ' + archived + '，复用草稿 ' + reuse + '）',
				async (op) => {
					const { f, path } = await independentProject(folder, archived, reuse);
					const contents = Object.fromEntries(f.contents);
					if (when === '切回前') await replaceNote(f, path);
					await changeRoot(f, '项目');
					if (when === '切回后') await replaceNote(f, path);
					const project = f.projects.byPath(nested)!;
					expect(project.location?.layout).toBe('external');
					expect(f.projects.byPath(meeting)).toBeUndefined();
					if (archived) expect(f.projects.byPath(path)?.location).toMatchObject({ archived, archiveRoot: root });
					f.rename.mockClear();
					if (op.startsWith('菜单')) {
						projectMenu({ ...f, openProject: vi.fn() } as never, project, { x: 0, y: 0 });
						expect(Menu.latest.items.map((item) => item.title)).not.toContain(op.slice(2));
					} else {
						expect(op === '直接改名' ? await f.actions.renameProject(nested, 'B') : await f.actions.archiveProject(nested)).toBeNull();
					}
					expect(f.rename).not.toHaveBeenCalled();
					expect(Object.fromEntries(f.contents)).toEqual(contents);
					await changeRoot(f, root);
					expect(f.projects.byPath(path)?.location).toEqual({ layout: folder ? 'folder' : 'flat', archived });
				});
		}
	}

	for (const folder of [false, true]) it.each(['移出', '同步后移出', '改名', '归档', '取消归档'])(
		'独立项目%s后原路径不保留主页身份（同名文件夹 ' + folder + '）', async (op) => {
			const { f, path } = await independentProject(folder, op === '取消归档');
			if (op === '同步后移出') await replaceNote(f, path);
			const vault = f.rawApp.vault;
			const file = vault.getMarkdownFiles().find((note) => note.path === path)!;
			if (op.endsWith('移出')) {
				await vault.createFolder('资料');
				if (folder) await f.rename(vault.getAbstractFileByPath(root + '/C')!, '资料/C');
				else await f.rename(file, '资料/C.md');
				await f.index.onRenamed(file as never, path);
				expect(f.projects.affectsFolderLayout(path)).toBe(false);
			} else {
				const target = op === '改名' ? await f.actions.renameProject(path, 'D') : await f.actions.archiveProject(path, op === '归档');
				expect(target).toBe(file.path);
				await changeRoot(f, '项目');
				await replaceNote(f, file.path);
				expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
				await removeNote(f, target!);
			}
			await changeRoot(f, '项目');
			expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
			// 与原会议一样，即使有项目类型，也不能继承已移走的独立主页登记。
			await f.index.onCreated(f.add(path, typed) as never);
			f.projects.invalidate();
			expect(f.projects.byPath(path)).toBeUndefined();
			expect(await f.actions.archiveProject(nested)).toBe(archive);
			expect(f.contents.get(path.replace(root, '项目/归档/A'))).toBe(typed);
		});

	for (const archived of [false, true]) it.each(['冲突', '目录改名被拒'])(
		'同步重建后两步改名遇到%s，回程通知不让独立主页随父目录移动（归档 ' + archived + '）', async (fault) => {
			const { f, path } = await independentProject(true, archived);
			await replaceNote(f, path);
			const file = f.projects.selectedFile(path)!;
			const data = f.contents.get(path)!;
			const temporary = path.replace(/C\.md$/, 'D.md');
			const rename = f.rename.getMockImplementation()!;
			f.rename.mockImplementation(async (entry, to) => {
				const from = entry.path;
				if (entry instanceof TFolder && fault === '目录改名被拒') throw new Error('rename refused');
				await rename(entry, to);
				if (entry instanceof TFolder) return;
				await f.index.onRenamed(entry as never, from);
				await f.index.onChanged(entry as never, data, f.cache(entry));
				if (to === temporary && fault === '冲突') await f.rawApp.vault.createFolder(archived ? root + '/归档/D' : root + '/D');
			});
			expect(await f.actions.renameProject(path, 'D')).toBeNull();
			expect(f.rename).toHaveBeenCalledWith(file, temporary);
			expect(f.rename).toHaveBeenCalledWith(file, path);
			f.rename.mockImplementation(rename);
			expect(f.projects.affectsFolderLayout(path)).toBe(true);
			expect(f.projects.selectedFile(path)).toBe(file);
			await changeRoot(f, '项目');
			// 回程事件也可能在恢复登记、切回上级后才送达。
			await f.index.onRenamed(file, temporary);
			await f.index.onChanged(file, data, f.cache(file as never));
			expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
			expect(await f.actions.archiveProject(nested)).toBeNull();
			expect(file.path).toBe(path);
			expect(f.contents.get(path)).toBe(data);
		});

	for (const archived of [false, true]) it.each(['目录拒绝', '撤销', '索引失败'])(
		'同步重建后第一次回程迟于第二次%s，仍保护独立主页（归档 ' + archived + '）', async (second) => {
			const { f, path } = await independentProject(true, archived);
			await replaceNote(f, path);
			const file = f.projects.selectedFile(path)!;
			const data = f.contents.get(path)!;
			const first = path.replace(/C\.md$/, 'D.md');
			const rename = f.rename.getMockImplementation()!;
			f.rename.mockImplementation(async (entry, to) => {
				const before = file.path;
				if (entry instanceof TFolder && (before === first || second === '目录拒绝')) throw new Error('refused');
				await rename(entry, to);
				if (before !== first) await f.index.onRenamed(file, before);
			});
			expect(await f.actions.renameProject(path, 'D')).toBeNull();
			expect(file.path).toBe(path);
			if (second === '索引失败') vi.spyOn(f.index, 'refreshProjectPaths').mockRejectedValueOnce(new Error('index'));
			const target = await f.actions.renameProject(path, 'E');
			if (second === '撤销') {
				expect(target).toBeTruthy();
				await undo();
			} else expect(target).toBeNull();
			f.rename.mockImplementation(rename);
			expect(file.path).toBe(path);
			await changeRoot(f, '项目');
			await f.index.onRenamed(file, first);
			expect(f.projects.affectsFolderLayout(path)).toBe(true);
			expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
			expect(await f.actions.archiveProject(nested)).toBeNull();
			expect(f.rawApp.vault.getAbstractFileByPath(path)).toBe(file);
			expect(f.contents.get(path)).toBe(data);
		});

	it('同一中间路径的回程逐次核销，用尽后仍能辨认原子文档路径', async () => {
		const { f, path } = await independentProject(true, false);
		await replaceNote(f, path);
		const file = f.projects.selectedFile(path)!;
		const temporary = path.replace(/C\.md$/, '会议.md');
		await changeRoot(f, '项目');
		await f.index.onCreated(f.add(temporary, '会议记录') as never);
		await removeNote(f, temporary);
		await changeRoot(f, root);
		const rename = f.rename.getMockImplementation()!;
		let immediate = false;
		f.rename.mockImplementation(async (entry, to) => {
			if (entry instanceof TFolder) throw new Error('refused');
			const before = file.path;
			await rename(entry, to);
			if (immediate || before === path) await f.index.onRenamed(file, before);
		});
		for (immediate of [false, false, true]) expect(await f.actions.renameProject(path, '会议')).toBeNull();
		f.rename.mockImplementation(rename);
		await changeRoot(f, '项目');
		for (let i = 0; i < 2; i++) {
			await f.index.onRenamed(file, temporary);
			expect(f.projects.affectsFolderLayout(path)).toBe(true);
		}
		// 文件真正离开再从会议路径移回，先前已送齐的通知不能继续豁免。
		await rename(file as never, temporary);
		await f.index.onRenamed(file, path);
		await rename(file as never, path);
		await f.index.onRenamed(file, temporary);
		expect(f.projects.affectsFolderLayout(path)).toBe(false);
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
	});

	for (const folder of [false, true]) it.each(['撤销', '回滚'])(
		'移动时先送达改名事件，%s后只恢复原位置（同名文件夹 ' + folder + '）', async (mode) => {
			const { f, path } = await independentProject(folder, false);
			if (folder) await replaceNote(f, path);
			const rename = f.rename.getMockImplementation()!;
			f.rename.mockImplementation(async (file, to) => {
				const from = file.path;
				await rename(file, to);
				if (!(file instanceof TFolder)) await f.index.onRenamed(file as never, from);
				f.projects.invalidate();
			});
			const target = root + (folder ? '/D/D.md' : '/D.md');
			if (mode === '回滚') vi.spyOn(f.index, 'refreshProjectPaths').mockRejectedValueOnce(new Error('index'));
			expect(await f.actions.renameProject(path, 'D')).toBe(mode === '回滚' ? null : target);
			if (mode === '撤销') {
				expect(f.projects.affectsFolderLayout(path)).toBe(false);
				expect(f.projects.affectsFolderLayout(target)).toBe(true);
				await undo();
			}
			expect(f.projects.affectsFolderLayout(path)).toBe(true);
			expect(f.projects.affectsFolderLayout(target)).toBe(false);
			await changeRoot(f, '项目');
			await replaceNote(f, path);
			expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
		});

	for (const folder of [false, true]) for (const failed of [false, true]) {
		it.each(['新建', '改名', '归档', '取消归档'])('%s' + (failed ? '回滚' : '撤销') + '只恢复原位置的身份（同名文件夹 ' + folder + '）', async (op) => {
			const { f, path } = await independentProject(folder, op === '取消归档');
			const name = folder ? '/D/D.md' : '/D.md';
			const target = op === '新建' || op === '改名' ? root + name
				: root + (op === '归档' ? '/归档' : '') + (folder ? '/C/C.md' : '/C.md');
			const before = Object.fromEntries(f.contents);
			if (failed) f.cachedRead.mockRejectedValueOnce(new Error('read failed'));
			const result = op === '新建' ? await f.actions.createProject('D')
				: op === '改名' ? await f.actions.renameProject(path, 'D') : await f.actions.archiveProject(path, op === '归档');
			expect(result).toBe(failed ? null : target);
			if (!failed) await undo();
			expect(Object.fromEntries(f.contents)).toEqual(before);
			await changeRoot(f, '项目');
			await replaceNote(f, path);
			expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
			await removeNote(f, path);
			await f.index.onCreated(f.add(target, typed) as never);
			f.projects.invalidate();
			expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
			expect(f.projects.byPath(target)).toBeUndefined();
		});
	}

	it.each([false, true])('同路径的新父文件夹不继承旧目录的独立主页（归档 %s）', async (archived) => {
		const { f, path } = await independentProject(true, archived);
		await changeRoot(f, '项目');
		const folder = f.rawApp.vault.getAbstractFileByPath(root)!;
		await f.rename(folder, '项目/旧');
		await f.index.onCreated(f.add(nested, typed) as never);
		await f.index.onCreated(f.add(path, typed) as never);
		f.projects.invalidate();
		expect(f.rawApp.vault.getAbstractFileByPath(root)).not.toBe(folder);
		expect(f.projects.byPath(path)).toBeUndefined();
		expect(await f.actions.archiveProject(nested)).toBe(archive);
		expect(f.contents.get(path.replace(root, '项目/归档/A'))).toBe(typed);
		expect(f.contents.get(path.replace(root, '项目/旧'))).toContain('type: 项目');
	});

	it.each([false, true])('同路径同步后已读到项目正文，元数据仍为空时禁止整夹移动（归档 %s）', async (archived) => {
		const { f, path } = await independentProject(false, archived);
		await changeRoot(f, '项目');
		f.rename.mockClear();
		const data = f.contents.get(path)!;
		await removeNote(f, path);
		const next = f.add(path, data);
		vi.spyOn(f.rawApp.metadataCache, 'getFileCache').mockImplementation((note) => note === next ? {} : f.cache(note));
		await f.index.onCreated(next as never);
		f.projects.invalidate();
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
	});

	it.each(['创建归档目录', '改完主页名'])('%s时独立项目同步回原位，停止整夹移动', async (phase) => {
		const { f, path } = await independentProject(false, false);
		await changeRoot(f, '项目');
		const original = Object.fromEntries(f.contents);
		await removeNote(f, path);
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		const rename = phase === '改完主页名';
		if (rename) {
			const move = f.rename.getMockImplementation()!;
			f.rename.mockImplementationOnce(async (entry, to) => {
				await move(entry, to);
				f.add(path, original[path]!);
			});
		} else {
			const create = f.rawApp.vault.createFolder;
			vi.spyOn(f.rawApp.vault, 'createFolder').mockImplementationOnce(async (dir) => {
				const folder = await create(dir);
				f.add(path, original[path]!);
				return folder;
			});
		}
		expect(rename ? await f.actions.renameProject(nested, 'B') : await f.actions.archiveProject(nested)).toBeNull();
		expect(f.rename.mock.calls.map(([, to]) => to)).toEqual(rename ? ['项目/A/B.md', nested] : []);
		expect(Object.fromEntries(f.contents)).toEqual(original);
		expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
	});

	for (const hasType of [false, true]) it.each(['不替换', '切入前', '切入期间', '切回后'])(
		'同路径替换会议（%s，主页有类型 ' + hasType + '），切回后保留链接并拒绝单独移动', async (when) => {
			const child = '项目/A/归档/会议.md', row = '- [ ] 参阅 [[项目/A/归档/会议]] 📅 2026-12-20\n';
			const original = { [nested]: hasType ? typed : '', [child]: typed, '项目/B/B.md': typed, [daily]: row };
			const f = await fixture(original);
			expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
			expect(f.projects.byPath(child)).toBeUndefined();
			if (when === '切入前') await replaceNote(f, child);
			await changeRoot(f, '项目/A');
			if (when === '切入期间') await replaceNote(f, child);
			await changeRoot(f, '项目');
			if (when === '切回后') await replaceNote(f, child);
			expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
			expect(f.projects.byPath(child)).toBeUndefined();
			expect(f.index.projectGoal(child)).toBeUndefined();
			expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'B', (n) => !!f.projects.resolve(n, daily))).toBe(true);
			expect(f.contents.get(daily)).toBe(row.replace(' 📅', ' [[项目/B/B|B]] 📅'));
			await undo();
			expect(await f.actions.archiveProject(child, false)).toBeNull();
			expect(f.rename).not.toHaveBeenCalled();
			expect(Object.fromEntries(f.contents)).toEqual(original);
		});

	async function removeDraft(f: Fixture, path: string) {
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		expect(f.projects.byPath(path)).toBeUndefined();
		await changeRoot(f, '项目/A');
		return removeNote(f, path);
	}

	it.each([false, true])('切入后在原草稿路径新建独立项目，切回时不能整夹移走（同名文件夹 %s）', async (folder) => {
		const path = folder ? '项目/A/C/C.md' : '项目/A/C.md';
		const f = await fixture({ [nested]: typed, [path]: '草稿' });
		const draft = await removeDraft(f, path);
		f.settings.createProjectFolder = folder;
		expect(await f.actions.createProject('C')).toBe(path);
		const created = f.rawApp.vault.getAbstractFileByPath(path);
		expect(created).not.toBe(draft);
		await changeRoot(f, '项目');
		expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
		expect(await f.actions.renameProject(nested, 'B')).toBeNull();
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(f.rawApp.vault.getAbstractFileByPath(path)).toBe(created);
	});

	for (const folder of [false, true]) it.each(['新建', '改名', '归档', '取消归档'])(
		'%s复用草稿位置后同步替换主页，仍保留独立项目和旁边的会议（同名文件夹 ' + folder + '）', async (op) => {
			const root = '项目/A', child = root + '/归档/会议.md';
			const base = op === '归档' ? root + '/归档' : root;
			const path = base + (folder ? '/C/C.md' : '/C.md');
			const f = await fixture({ [nested]: typed, [path]: '草稿', [child]: typed });
			await changeRoot(f, root);
			const vault = f.rawApp.vault, draft = vault.getMarkdownFiles().find((note) => note.path === path)!;
			await vault.createFolder('资料');
			if (folder) await f.rename(vault.getAbstractFileByPath(base + '/C')!, '资料/C');
			else await f.rename(draft, '资料/C.md');
			await f.index.onRenamed(draft as never, path);
			f.projects.invalidate();
			f.settings.createProjectFolder = folder;
			const created = (await f.actions.createProject(op === '改名' || op === '取消归档' ? 'D' : 'C'))!;
			if (op === '改名') expect(await f.actions.renameProject(created, 'C')).toBe(path);
			else if (op === '归档') expect(await f.actions.archiveProject(created)).toBe(path);
			else if (op === '取消归档') {
				const archived = (await f.actions.archiveProject(created))!;
				const renamed = (await f.actions.renameProject(archived, 'C'))!;
				expect(await f.actions.archiveProject(renamed, false)).toBe(path);
			} else expect(created).toBe(path);
			await replaceNote(f, path);
			await changeRoot(f, '项目');
			expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
			expect(f.projects.byPath(child)).toBeUndefined();
			if (op === '归档') expect(f.projects.byPath(path)?.location).toMatchObject({ archived: true, archiveRoot: root });
			f.rename.mockClear();
			expect(await f.actions.archiveProject(nested)).toBeNull();
			expect(await f.actions.archiveProject(child, false)).toBeNull();
			expect(f.rename).not.toHaveBeenCalled();
			expect(f.contents.get(draft.path)).toBe('草稿');
		});

	for (const failure of [false, true]) it.each(['新建', '改名', '归档', '取消归档'])(
		'%s复用子文档路径后' + (failure ? '回滚' : '撤销') + '，同步回来的子文档仍归原项目', async (op) => {
			const active = '项目/A/C.md', archived = '项目/A/归档/C.md';
			const target = op === '归档' ? archived : active;
			const source = op === '改名' ? '项目/A/D.md' : op === '归档' ? active : archived;
			const original = { [nested]: typed, ...(op === '新建' ? {} : { [source]: typed }) };
			const f = await fixture({ ...original, [target]: '草稿' });
			await removeDraft(f, target);
			if (failure) f.cachedRead.mockRejectedValueOnce(new Error('read failed'));
			const result = op === '新建' ? await f.actions.createProject('C')
				: op === '改名' ? await f.actions.renameProject(source, 'C')
					: await f.actions.archiveProject(source, op === '归档');
			expect(result).toBe(failure ? null : target);
			if (!failure) await undo();
			expect(Object.fromEntries(f.contents)).toEqual(original);
			await f.index.onCreated(f.add(target, typed) as never);
			await changeRoot(f, '项目');
			expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
			expect(f.projects.byPath(target)).toBeUndefined();
			expect(f.index.projectGoal(target)).toBeUndefined();
		});

	it.each(['同内容替换', '移除失败'])('新建项目复用草稿位置后因%s无法撤销，保留当前位置的独立主页', async (mode) => {
		const path = '项目/A/C.md';
		const f = await fixture({ [nested]: typed, [path]: '草稿' });
		await removeDraft(f, path);
		expect(await f.actions.createProject('C')).toBe(path);
		if (mode === '同内容替换') await replaceNote(f, path);
		else vi.spyOn(f.rawApp.fileManager, 'trashFile').mockRejectedValueOnce(new Error('locked'));
		const home = f.rawApp.vault.getAbstractFileByPath(path);
		await undo();
		expect(f.rawApp.vault.getAbstractFileByPath(path)).toBe(home);
		await changeRoot(f, '项目');
		expect(f.projects.byPath(nested)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
	});

	it('切入期间同路径新建的文件夹不继承旧文件夹的子文档记录', async () => {
		const root = '项目/A', child = '项目/A/归档/会议.md';
		const f = await fixture({ [nested]: typed, [child]: typed });
		const vault = f.rawApp.vault, original = vault.getAbstractFileByPath(root)!;
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		await changeRoot(f, root);
		await f.rename(original, '项目/旧');
		await f.index.onCreated(f.add(nested, typed) as never);
		await f.index.onCreated(f.add(child, typed) as never);
		expect(vault.getAbstractFileByPath(root)).not.toBe(original);
		await changeRoot(f, '项目');
		expect(f.projects.byPath(child)?.location).toMatchObject({ archived: true, archiveRoot: root });
		f.rename.mockClear();
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
	});

	it.each([
		{ hasType: false, later: false }, { hasType: true, later: false }, { hasType: true, later: true },
	])('临时切入后换同路径主页，原会议仍为子文档（主页有类型 $hasType，后加会议 $later）', async ({ hasType, later }) => {
		const child = '项目/A/归档/会议.md', row = '- [ ] 参阅 [[项目/A/归档/会议]] 📅 2026-12-20\n';
		const original = { [nested]: hasType ? typed : '', '项目/B/B.md': typed, [daily]: row };
		const f = await fixture(later ? original : { [child]: typed, ...original });
		const vault = f.rawApp.vault, folder = vault.getAbstractFileByPath('项目/A');
		const file = vault.getMarkdownFiles().find((note) => note.path === nested)!;
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		if (later) {
			await f.index.onCreated(f.add(child, typed) as never);
			f.projects.invalidate();
		}
		expect(f.projects.byPath(child)).toBeUndefined();
		await changeRoot(f, '项目/A');
		await changeRoot(f, '项目');
		await f.rawApp.fileManager.trashFile(file);
		f.index.onDeleted(nested);
		f.projects.invalidate();
		const next = f.add(nested, original[nested]);
		await f.index.onCreated(next as never);
		await f.index.onChanged(next as never, original[nested], f.cache(next));
		f.projects.invalidate();
		expect(vault.getAbstractFileByPath('项目/A')).toBe(folder);
		expect(next).not.toBe(file);
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		expect(f.projects.byPath(child)).toBeUndefined();
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'B', (n) => !!f.projects.resolve(n, daily))).toBe(true);
		expect(f.contents.get(daily)).toBe(row.replace(' 📅', ' [[项目/B/B|B]] 📅'));
		await undo();
		expect(await f.actions.archiveProject(child, false)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual({ [child]: typed, ...original });
	});

	it.each(['不替换', '换主页', '换会议'])('切入后又新建独立归档，切回时既不接管整个目录也不放开原会议（%s）', async (replace) => {
		const child = '项目/A/归档/会议.md', root = '项目/A';
		const f = await fixture({ [nested]: typed, [child]: typed });
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		await changeRoot(f, root);
		const created = (await f.actions.createProject('C'))!;
		const oldArchive = (await f.actions.archiveProject(created))!;
		expect(oldArchive).toBe('项目/A/归档/C.md');
		if (replace === '换会议') await replaceNote(f, child);
		await changeRoot(f, '项目');
		if (replace === '换主页') {
			const file = f.rawApp.vault.getMarkdownFiles().find((note) => note.path === nested)!;
			await f.rawApp.fileManager.trashFile(file);
			f.index.onDeleted(nested);
			await f.index.onCreated(f.add(nested, typed) as never);
			f.projects.invalidate();
		}
		f.rename.mockClear();
		expect(f.projects.byPath(child)).toBeUndefined();
		expect(f.projects.byPath(oldArchive)?.location).toMatchObject({ archived: true, archiveRoot: root });
		expect(await f.actions.createProject('C')).toBeNull();
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(await f.actions.archiveProject(child, false)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
	});

	it.each(['普通空目录', '旧根已空', '有类型主页', '无类型主页', '同路径替换'])('%s 切回上级后同名主页仍保护子文档和正文链接', async (mode) => {
		const child = '项目/A/归档/会议.md', row = '- [ ] 参阅 [[项目/A/归档/会议]] 📅 2026-12-20\n';
		const existing = mode === '有类型主页' || mode === '无类型主页';
		const f = await fixture({
			'项目/B/B.md': typed, [daily]: row,
			...(existing ? { [child]: typed, [nested]: mode === '有类型主页' ? typed : '' } : {}),
		}, mode === '旧根已空' || mode === '同路径替换' ? '项目/A' : '项目');
		if (existing) {
			expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
			await changeRoot(f, '项目/A');
		} else if (mode === '普通空目录') {
			await f.rawApp.vault.createFolder('项目/A');
		} else {
			const name = mode === '同路径替换' ? 'A' : '临时';
			expect(await f.actions.createProject(name)).toBe('项目/A/' + name + '.md');
			await undo();
		}
		await changeRoot(f, '项目');
		if (!existing) {
			f.settings.createProjectFolder = true;
			expect(await f.actions.createProject('A')).toBe(nested);
			await f.index.onCreated(f.add(child, typed) as never);
			f.projects.invalidate();
		}
		expect(f.projects.byPath(nested)?.location).toMatchObject({ layout: 'folder', archived: false });
		expect(f.projects.byPath(child)).toBeUndefined();
		expect(f.index.projectGoal(child)).toBeUndefined();
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'B', (name) => !!f.projects.resolve(name, daily))).toBe(true);
		expect(f.contents.get(daily)).toBe(row.replace(' 📅', ' [[项目/B/B|B]] 📅'));
		await undo();
		expect(f.contents.get(daily)).toBe(row);
		expect(await f.actions.archiveProject(child, false)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(await f.actions.archiveProject(nested)).toBe(archive);
		expect(f.contents.get('项目/归档/A/归档/会议.md')).toBe(typed);
	});
	it.each(['改名撤销', '归档撤销', '改名回滚', '归档回滚'])('临时切入主页目录后%s，切回仍保护子文档和正文链接', async (mode) => {
		const child = '项目/A/归档/会议.md', row = '- [ ] 参阅 [[项目/A/归档/会议]] 📅 2026-12-20\n';
		const original = { [nested]: typed, '项目/B/B.md': typed, [child]: typed, [daily]: row };
		const f = await fixture(original);
		const file = f.rawApp.vault.getAbstractFileByPath(nested);
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		await changeRoot(f, '项目/A');
		const failed = mode.endsWith('回滚'), rename = mode.startsWith('改名');
		if (failed) f.cachedRead.mockRejectedValueOnce(new Error('read failed'));
		const moved = rename ? await f.actions.renameProject(nested, 'C') : await f.actions.archiveProject(nested);
		const target = rename ? '项目/A/C.md' : '项目/A/归档/A.md';
		expect(moved).toBe(failed ? null : target);
		if (!failed) await undo();
		expect(f.rename.mock.calls.map(([, to]) => to)).toEqual([target, nested]);
		expect(f.rawApp.vault.getAbstractFileByPath(nested)).toBe(file);
		expect(Object.fromEntries(f.contents)).toEqual(original);
		await changeRoot(f, '项目');
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		expect(f.projects.byPath(child)).toBeUndefined();
		expect(f.index.projectGoal(child)).toBeUndefined();
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'B', (name) => !!f.projects.resolve(name, daily))).toBe(true);
		expect(f.contents.get(daily)).toBe(row.replace(' 📅', ' [[项目/B/B|B]] 📅'));
		await undo();
		expect(await f.actions.archiveProject(child, false)).toBeNull();
		expect(Object.fromEntries(f.contents)).toEqual(original);
	});
	it('上移后旧根内的同名平铺笔记不接管整个旧根，也不遮挡同级的旧归档', async () => {
		const path = '工作/项目/项目.md', oldArchive = '工作/项目/归档/C.md';
		const original = { [path]: typed, [oldArchive]: typed, '工作/项目/A/A.md': typed };
		const f = await fixture(original, '工作/项目');
		expect(f.projects.byPath(path)?.location?.layout).toBe('flat');
		f.settings.projectFolder = '工作';
		await f.index.refreshStorageSettings();
		expect(f.projects.byPath(oldArchive)?.location?.archiveRoot).toBe('工作/项目');
		expect(await f.actions.createProject('C')).toBeNull();
		expect(await f.actions.archiveProject(path)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual(original);
	});
	it.each([
		{ active: 'flat', archived: null }, { active: 'folder', archived: null },
		{ active: null, archived: 'flat' }, { active: null, archived: 'folder' },
		{ active: 'folder', archived: 'flat' },
	])('旧根的同名平铺笔记换对象后不能接管整个目录（活动 $active，归档 $archived）', async ({ active, archived }) => {
		const root = '工作/项目', path = root + '/项目.md';
		const f = await fixture({}, root);
		expect(await f.actions.createProject('项目')).toBe(path);
		const oldArchive = root + (archived === 'folder' ? '/归档/C/C.md' : '/归档/C.md');
		if (archived) {
			f.settings.createProjectFolder = archived === 'folder';
			const c = (await f.actions.createProject('C'))!;
			expect(await f.actions.archiveProject(c)).toBe(oldArchive);
		}
		if (active) {
			f.settings.createProjectFolder = active === 'folder';
			expect(await f.actions.createProject('A')).toBe(root + (active === 'folder' ? '/A/A.md' : '/A.md'));
		}
		const original = Object.fromEntries(f.contents);
		const file = f.rawApp.vault.getMarkdownFiles().find((note) => note.path === path)!;
		expect(f.projects.byPath(path)?.location?.layout).toBe('flat');
		await changeRoot(f, '工作');
		await f.rawApp.fileManager.trashFile(file);
		f.index.onDeleted(path);
		f.projects.invalidate();
		const next = f.add(path, original[path]!);
		await f.index.onCreated(next as never);
		await f.index.onChanged(next as never, original[path]!, f.cache(next));
		f.projects.invalidate();
		expect(next).not.toBe(file);
		expect(f.projects.byPath(path)?.location?.layout).toBe('external');
		if (archived) {
			expect(f.projects.byPath(oldArchive)?.location).toMatchObject({ archived: true, archiveRoot: root });
			expect(await f.actions.createProject('C')).toBeNull();
		}
		f.rename.mockClear();
		expect(await f.actions.archiveProject(path)).toBeNull();
		expect(await f.actions.renameProject(path, '新项目')).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual(original);
	});
	it('同名主页被替换但删除通知未到时，不能按旧名录移动新文件和同目录项目', async () => {
		const oldArchive = '项目/A/归档/C.md';
		const original = { [nested]: typed, [oldArchive]: typed };
		const f = await fixture(original);
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		await changeRoot(f, '项目/A');
		expect(f.projects.byPath(oldArchive)?.location?.archived).toBe(true);
		await changeRoot(f, '项目');
		expect(f.projects.byPath(nested)?.location?.layout).toBe('folder');
		const file = f.rawApp.vault.getMarkdownFiles().find((note) => note.path === nested)!;
		await f.rawApp.fileManager.trashFile(file);
		f.add(nested, typed);
		expect(await f.actions.archiveProject(nested)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual(original);
	});
	it.each(['工作', '客户', ''])('项目目录改为「%s」时旧主页内的归档子文档不能被删链或移动', async (root) => {
		const oldHome = '工作/项目/A/A.md', child = '工作/项目/A/归档/会议.md', real = '工作/项目/归档/C.md';
		const target = root ? root + '/B' : 'B';
		const row = '- [ ] 参阅 [[工作/项目/A/归档/会议]] 📅 2026-12-20\n';
		const original = { [oldHome]: typed, [child]: typed, [real]: typed, [target + '.md']: typed, [daily]: row };
		const f = await fixture(original, '工作/项目');
		expect(f.projects.byPath(oldHome)).toBeDefined();
		expect(f.projects.byPath(child)).toBeUndefined();
		f.settings.projectFolder = root;
		await f.index.refreshStorageSettings();
		expect(f.projects.byPath(real)?.location).toMatchObject({ archived: true, archiveRoot: '工作/项目' });
		expect(f.projects.byPath(child)).toBeUndefined();
		expect(f.index.projectGoal(child)).toBeUndefined();
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'B', (name) => !!f.projects.resolve(name, daily))).toBe(true);
		expect(f.contents.get(daily)).toBe(row.replace(' 📅', root ? ' [[' + target + '|B]] 📅' : ' [[B]] 📅'));
		await undo();
		expect(await f.actions.archiveProject(child, false)).toBeNull();
		expect(f.rename).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual(original);
	});
	it.each([
		['工作/项目', false], ['工作/项目', true], ['工作/归档', false], ['工作/归档', true],
	] as const)('从 %s 改到上级目录后保留有类型的旧归档、查重和还原目录（同名目录 %s）', async (root, folder) => {
		const f = await fixture({}, root);
		f.settings.createProjectFolder = folder;
		const original = (await f.actions.createProject('A'))!;
		const archived = (await f.actions.archiveProject(original))!;
		f.settings.projectFolder = '工作';
		await f.index.refreshStorageSettings();
		expect(f.projects.byPath(archived)?.location).toMatchObject({ archived: true, archiveRoot: root });
		expect(projectsOverview(f, today).archived.map((row) => row.project.path)).toEqual([archived]);
		expect(new ProjectPicker(f as never, vi.fn()).getSuggestions('A')[0]?.blocked).toContain('同名归档项目');
		expect(projectLinkSuggestions(f.projects.list(), [], 'a').map((item) => item.kind)).toEqual(['blocked']);
		expect(await f.actions.createProject('A')).toBeNull();
		expect([...f.contents.keys()]).toEqual([archived]);
		expect(await f.actions.archiveProject(archived, false)).toBe(original);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('已取消归档');
		expect([...f.contents.keys()]).toEqual([original]);
		expect(f.projects.byPath(original)?.location?.archived).toBe(false);
		expect(f.projects.list().map((p) => p.path)).toEqual([original]);
		const overview = projectsOverview(f, today);
		expect(overview.active.map((row) => row.project.path)).toEqual([original]);
		expect(overview.archived).toEqual([]);
		await undo();
		expect([...f.contents.keys()]).toEqual([archived]);
		expect(projectsOverview(f, today).archived.map((row) => row.project.path)).toEqual([archived]);
	});
	it.each([
		['工作/项目', false], ['工作/项目', true], ['工作/归档', false], ['工作/归档', true],
	] as const)('取消归档后切回 %s，再归档并撤销仍保留活动项目和原根（同名目录 %s）', async (root, folder) => {
		const f = await fixture({}, root);
		f.settings.createProjectFolder = folder;
		const path = (await f.actions.createProject('A'))!;
		const archived = (await f.actions.archiveProject(path))!;
		await changeRoot(f, '工作');
		expect(await f.actions.archiveProject(archived, false)).toBe(path);
		const file = f.rawApp.vault.getAbstractFileByPath(path);
		const original = Object.fromEntries(f.contents);
		const location = { archived: false, layout: folder ? 'folder' : 'flat', archiveRoot: root };
		expect(f.projects.byPath(path)?.location).toEqual(location);
		await changeRoot(f, root);
		expect(await f.actions.archiveProject(path)).toBe(archived);
		await undo();
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('已撤销');
		await changeRoot(f, '工作');
		expect(f.rawApp.vault.getAbstractFileByPath(path)).toBe(file);
		expect(Object.fromEntries(f.contents)).toEqual(original);
		expect(f.projects.byPath(path)?.location).toEqual(location);
		const overview = projectsOverview(f, today);
		expect(overview.active.map((row) => row.project.path)).toEqual([path]);
		expect(overview.archived).toEqual([]);
	});
	it.each([false, true])('再次归档后刷新失败，只有归位的原文件保留取消归档记录（原位被占 %s）', async (occupied) => {
		const root = '工作/归档', path = root + '/A.md', archived = root + '/归档/A.md';
		const f = await fixture({ [archived]: typed }, '工作');
		expect(await f.actions.archiveProject(archived, false)).toBe(path);
		const file = f.rawApp.vault.getAbstractFileByPath(path);
		await changeRoot(f, root);
		f.cachedRead.mockImplementationOnce(async () => {
			if (occupied) f.add(path, 'other');
			throw new Error('read failed');
		});
		expect(await f.actions.archiveProject(path)).toBeNull();
		await changeRoot(f, '工作');
		expect(f.rawApp.vault.getAbstractFileByPath(occupied ? archived : path)).toBe(file);
		expect(f.contents.get(path)).toBe(occupied ? 'other' : typed);
		expect(f.projects.byPath(path)?.location?.archived).toBe(occupied);
		expect(f.projects.list().map((p) => p.path)).toEqual(occupied ? [] : [path]);
	});
	it.each([false, true])('旧根为归档，仅还原原主页，重建、改名与再归档均沿用旧根（同名目录 %s）', async (folder) => {
		const root = '工作/归档', name = folder ? 'A/A.md' : 'A.md';
		const path = root + '/' + name, archived = root + '/归档/' + name, other = root + '/B.md';
		const f = await fixture({ [archived]: typed, [other]: typed }, '工作');
		expect(await f.actions.archiveProject(archived, false)).toBe(path);
		f.projects.invalidate();
		await f.index.build();
		expect(f.projects.list().map((p) => p.path)).toEqual([path]);
		expect(projectsOverview(f, today).archived.map((row) => row.project.path)).toEqual([other]);
		const renamed = root + (folder ? '/C/C.md' : '/C.md');
		expect(await f.actions.renameProject(path, 'C')).toBe(renamed);
		expect(f.projects.list().map((p) => p.path)).toEqual([renamed]);
		await undo();
		expect(await f.actions.archiveProject(path)).toBe(archived);
		expect(f.projects.list()).toEqual([]);
		await undo();
		expect(f.projects.list().map((p) => p.path)).toEqual([path]);
		await f.rawApp.fileManager.trashFile(f.rawApp.vault.getMarkdownFiles().find((file) => file.path === path)!);
		await f.index.onCreated(f.add(path, typed) as never);
		f.projects.invalidate();
		expect(f.projects.byPath(path)?.location?.archived).toBe(true);
		expect(f.projects.list()).toEqual([]);
	});
	it('上级目录不把归档中的附件、项目内的归档子文档和无类型的旧文件列为项目', async () => {
		const f = await fixture({
			'工作/客户/客户.md': typed,
			'工作/客户/归档/会议.md': typed,
			'工作/项目/归档/A/A.md': typed,
			'工作/项目/归档/A/会议.md': typed,
			'工作/项目/归档/B.md': '无类型',
			'工作/项目/说明.md': typed,
		}, '工作');
		expect(f.projects.list(true).map((p) => p.path).sort()).toEqual(['工作/客户/客户.md', '工作/项目/归档/A/A.md']);
		expect(f.cachedRead).toHaveBeenCalledTimes(2);
	});
	it('改根后没有同名主页的外部旧项目保留，未标类型的同名主页也能保护子文档', async () => {
		const external = '项目/A/子文档.md', child = '项目/B/归档/会议.md';
		const f = await fixture({ [external]: typed, [archive]: typed, '项目/B/b.md': '', [child]: typed });
		expect(f.projects.list(true).map((p) => p.path).sort()).toEqual([archive, '项目/B/b.md'].sort());
		f.settings.projectFolder = '客户';
		await f.index.refreshStorageSettings();
		expect(f.projects.byPath(external)?.location?.layout).toBe('external');
		expect(f.projects.byPath(archive)?.location?.archived).toBe(true);
		expect(f.projects.byPath(child)).toBeUndefined();
		expect(await f.actions.archiveProject(child, false)).toBeNull();
	});
	it('平铺归档.md 随其他项目一起归档，改根目录后不遮住同一容器里的其他主页', async () => {
		const f = await fixture({ '工作/项目/归档/归档.md': typed, '工作/项目/归档/A/A.md': typed }, '工作');
		expect(f.projects.list(true).map((p) => p.name).sort()).toEqual(['A', '归档']);
		expect(await f.actions.createProject('A')).toBeNull();
	});

	it.each([['项目/A.md', '项目/B.md'], [nested, '项目/B/B.md']])('显式名称在 %s 改名前后都优先，保留属性、查找、统计和跳转', async (from, to) => {
		const text = '---\ntype: project\nproject: Friendly\naliases: [Hello]\n---\n' + taskLine;
		const f = await fixture({ [from]: text, [daily]: '- [ ] 关联 [[Friendly]] 📅 2026-12-20' });
		for (const path of [from, to]) {
			if (path === to) expect(await f.actions.renameProject(from, 'B')).toBe(to);
			expect(f.projects.list()[0]).toMatchObject({ path, name: 'Friendly' });
			for (const key of ['Friendly', 'Hello', path === to ? 'B' : 'A', path]) expect(f.projects.find(key)?.path).toBe(path);
			expect(projectDetail(f, path, today)?.tasks.total).toBe(2);
			const task = f.index.tasksOn(today).find((item) => item.path === path)!;
			const openProject = vi.fn();
			openProjectOf({ ...f, openProject } as never, task, { stopPropagation() {}, preventDefault() {} } as Event);
			expect(openProject).toHaveBeenCalledWith(path);
			expect(f.contents.get(path)).toBe(text);
		}
	});
	it.each(['A', 'a', '旧别名', '旧名'])('同名归档 %s 不提供新建，选择器、双链和保存都提示且不改待办', async (query) => {
		const original = { [daily]: taskLine, [archive]: '---\nproject: 旧名\naliases: [旧别名]\n---\n' };
		const f = await fixture(original);
		const done = vi.fn();
		const picker = new ProjectPicker(f as never, done);
		const suggestions = picker.getSuggestions(query);
		expect(suggestions.some((s) => s.create)).toBe(false);
		expect(projectLinkSuggestions(f.projects.list(), [], query).map((s) => s.kind)).toEqual(['blocked']);
		expect(projectLinkSuggestions(f.projects.list(true), [], query).map((s) => s.kind)).toEqual(['blocked']);
		picker.onChooseSuggestion(suggestions[0]!);
		expect(done).not.toHaveBeenCalled();
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('同名归档项目');
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, query, () => false, true)).toBe(false);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('同名归档项目');
		expect(f.fileToLinktext).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual(original);
	});
	it('联想后才出现归档项目也拒绝保存，同事务早先的新建退回，英文提示不含中文', async () => {
		const f = await fixture({ [daily]: taskLine });
		setLang('en');
		expect(new ProjectPicker(f as never, vi.fn()).getSuggestions('A')[0]?.create).toBe(true);
		f.add(archive, 'archived');
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'A', () => false, true)).toBe(false);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('An archived project');
		expect(await f.actions.addTask(today, '[[X]] [[A]]', { newProjects: ['X', 'A'] })).toBe(false);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('An archived project');
		expect(Object.fromEntries(f.contents)).toEqual({ [daily]: taskLine, [archive]: 'archived' });
	});
	it('英文环境归档后的同名候选、联想和实际保存全部拒绝新建', async () => {
		setLang('en');
		const f = await fixture({ 'Projects/A/A.md': taskLine, [daily]: taskLine }, 'Projects');
		expect(await f.actions.archiveProject('Projects/A/A.md')).toBe('Projects/归档/A/A.md');
		expect(f.projects.list()).toEqual([]);
		expect(new ProjectPicker(f as never, vi.fn()).getSuggestions('A')[0]?.blocked).toContain('An archived project');
		expect(projectLinkSuggestions(f.projects.list(), [], 'A').map((item) => item.kind)).toEqual(['blocked']);
		expect(await f.actions.setTaskProject(f.index.tasksOn(today).find((task) => task.path === daily)!, 'A', () => false, true)).toBe(false);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('An archived project');
		expect(f.contents.get(daily)).toBe(taskLine);
	});
	it('建目录期间才到达的同名归档仍拒绝新建和改绑', async () => {
		const f = await fixture({ [daily]: taskLine });
		f.settings.createProjectFolder = true;
		const make = f.rawApp.vault.createFolder;
		f.rawApp.vault.createFolder = async (path) => {
			const folder = await make(path);
			f.add('项目/归档/a.md', 'archived');
			return folder;
		};
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'A', () => false, true)).toBe(false);
		expect(f.fileToLinktext).not.toHaveBeenCalled();
		expect(Object.fromEntries(f.contents)).toEqual({ [daily]: taskLine, '项目/归档/a.md': 'archived' });
	});
	it('同名活动项目优先，历史完整路径仍可查询', async () => {
		const f = await fixture({ [daily]: taskLine, [archive]: 'archived', [flat]: 'active' });
		expect(f.projects.resolve('A')?.path).toBe(flat);
		expect(f.projects.resolve('项目/归档/A/A')?.path).toBe(archive);
		expect(projectLinkSuggestions(f.projects.list(true), [], 'A').map((s) => s.kind)).toEqual(['project']);
		expect(await f.actions.setTaskProject(f.index.tasksOn(today)[0]!, 'A', () => false, true)).toBe(true);
		expect(f.contents.get(daily)).toContain('[[项目/a|A]]');
	});
	it.each([true, false])('模板命中时提前拒绝新建与改名（同名目录 %s）', async (folder) => {
		const f = await fixture(notes);
		f.settings.createProjectFolder = folder;
		expect(await f.actions.createProject('报价模板')).toBeNull();
		expect(await f.actions.createProject('TEMPLATE')).toBeNull();
		expect(await f.actions.renameProject(home, '模板')).toBeNull();
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('模板');
		expect(Object.fromEntries(f.contents)).toEqual(notes);
		expect(f.rename).not.toHaveBeenCalled();
	});
	it('空根目录下同名主页里的子文档不继承旧 type，保留独立的外部项目', async () => {
		const typed = '---\ntype: project\n---\n';
		const f = await fixture({ 'A/a.md': taskLine, 'A/会议.md': typed, 'A/附件/记录.md': typed, '其他/旧.md': typed,
			'归档/B/B.md': taskLine, '归档/B/会议.md': typed, '归档/C.md': taskLine, '普通.md': 'note' }, '');
		expect(f.projects.list(true).map((p) => p.path).sort()).toEqual(['A/a.md', '其他/旧.md', '归档/B/B.md', '归档/C.md']);
		expect(f.projects.list().map((p) => p.path).sort()).toEqual(['A/a.md', '其他/旧.md']);
		expect(f.cachedRead.mock.calls.map(([file]) => file.path)).not.toContain('A/会议.md');
		expect(f.index.projectGoal('A/附件/记录.md')).toBeUndefined();
	});
	it('切换目录不激活旧归档项目，切回和取消归档均保留原位置与附件', async () => {
		const text = '---\ntype: project\n---\n';
		const original = { [archive]: text, '项目/归档/A/会议.md': text, '项目/归档/C.md': text };
		const f = await fixture(original);
		for (const root of ['客户', '', '项目', '客户']) {
			f.settings.projectFolder = root;
			await f.index.refreshStorageSettings();
			expect(f.projects.list()).toEqual([]);
			expect(f.projects.list(true).map((p) => p.path)).toEqual([archive, '项目/归档/C.md']);
			expect(Object.fromEntries(f.contents)).toEqual(original);
		}
		expect(await f.actions.archiveProject(archive, false)).toBe(nested);
		expect(f.contents.get('项目/A/会议.md')).toBe(text);
		await undo();
		expect(Object.fromEntries(f.contents)).toEqual(original);
	});
});
