import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./obsidian-mock'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { memoryApp } from './obsidian-mock';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { listHabits } from '../src/data/habits';
import { Projects, plainLinks } from '../src/data/projects';
import { categoryOf } from '../src/domain/category';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { showToast } from '../src/data/toast';
import { parseScheduleLine } from '../src/domain/schedule';

function fixture(initial: Record<string, string>) {
	const vault = memoryApp(initial);
	const settings = structuredClone(DEFAULT_SETTINGS);
	const index = new TaskIndex(vault.app, () => settings);
	const actions = new Actions(vault.app, index, () => settings);
	return { ...vault, settings, index, actions };
}
async function undo() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function');
	await callback!();
}
beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('单行分类写回', () => {
	it.each(['task', 'schedule'] as const)('%s 改分类和清除均保留嵌套标签、原行以外的内容，支持撤销', async (kind) => {
		const path = '2026-12-04.md';
		const raw = kind === 'task' ? '- [ ] 提交 #工作/周报 #读书' : '- 09:00 提交 #工作/周报 #读书';
		const before = '## 日程\n' + raw + '\n其它行\n';
		const f = fixture({ [path]: before }); await f.index.build();
		const target = () => kind === 'task' ? { kind, task: f.index.tasksOn('2026-12-04')[0]! }
			: { kind, schedule: f.index.schedulesOn('2026-12-04')[0]!, path };
		expect(await f.actions.setCategory(target(), '生活')).toBe(true);
		expect(f.contents.get(path)).toBe(before.replace('#工作/周报', '#生活 #工作/周报'));
		await undo(); expect(f.contents.get(path)).toBe(before);
		expect(await f.actions.setCategory(target(), '生活')).toBe(true);
		expect(await f.actions.setCategory(target(), null)).toBe(true);
		expect(f.contents.get(path)).toBe(before);
	});
	it.each([['工作', '#工作'], ['生活', '#生活'], [null, '']] as const)('待办/时间块改为 %s 仅改一行，逐字撤销', async (id, tag) => {
		const path = '2026-12-04.md';
		const before = '标题\n- [ ] 09:00 - 10:30 内容 #个人\n  子行 #保留\n- [ ] 其它\n';
		const f = fixture({ [path]: before }); await f.index.build();
		const task = f.index.tasksOn('2026-12-04')[0]!;
		expect(await f.actions.setCategory({ kind: 'task', task }, id)).toBe(true);
		expect(f.contents.get(path)).toBe(`标题\n- [ ] 09:00 - 10:30 内容${tag ? ` ${tag}` : ''}\n  子行 #保留\n- [ ] 其它\n`);
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it.each(['工作', '生活', null])('日程改为 %s 不改钟点、结束日或其它行，带撤销', async (id) => {
		const path = '2026-12-04.md'; const raw = '- 09:00 - 2026-12-05 18:00 出差 #个人';
		const before = `## 日程\n${raw}\n其它原文\n`;
		const f = fixture({ [path]: before });
		const schedule = { ...parseScheduleLine(raw)!, raw, date: '2026-12-04', line: 1 };
		expect(await f.actions.setCategory({ kind: 'schedule', schedule, path }, id)).toBe(true);
		expect(f.contents.get(path)).toBe(`## 日程\n- 09:00 - 2026-12-05 18:00 出差${id ? ` #${id}` : ''}\n其它原文\n`);
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('新增标签支持旧行快照连续点击，不覆盖用户后来改过的行', async () => {
		const path = '2026-12-04.md'; const f = fixture({ [path]: '- [ ] 内容\n' }); await f.index.build();
		const task = f.index.tasksOn('2026-12-04')[0]!;
		await Promise.all([f.actions.setCategory({ kind: 'task', task }, '工作'), f.actions.setCategory({ kind: 'task', task }, '生活')]);
		expect(f.contents.get(path)).toBe('- [ ] 内容 #生活\n');
		f.contents.set(path, '- [ ] 用户更改\n');
		expect(await f.actions.setCategory({ kind: 'task', task }, '个人')).toBe(false);
		expect(f.contents.get(path)).toBe('- [ ] 用户更改\n');
	});
	it('日程原行被改过拒绝写，后续改文后拒绝撤销', async () => {
		const path = '2026-12-04.md'; const raw = '- 09:00 原文'; const f = fixture({ [path]: raw });
		const schedule = { ...parseScheduleLine(raw)!, raw, date: '2026-12-04', line: 0 };
		await f.actions.setCategory({ kind: 'schedule', schedule, path }, '工作');
		f.contents.set(path, f.contents.get(path)! + '\n用户追加'); await undo();
		expect(f.contents.get(path)).toContain('用户追加');
		expect(await f.actions.setCategory({ kind: 'schedule', schedule, path }, '生活')).toBe(false);
	});
});

describe('项目与习惯 frontmatter 分类', () => {
	it.each(['habit', 'project'] as const)('%s 清除本来没有的分类不新增属性或空 frontmatter', async (kind) => {
		const path = '阅读.md'; const original = '正文\n'; const f = fixture({ [path]: original });
		expect(await f.actions.setCategory({ kind, path }, null)).toBe(true);
		expect(f.contents.get(path)).toBe(original); expect(f.host.fileManager.processFrontMatter).not.toHaveBeenCalled();
	});
	it('字符串 tags 改分类保留无关标签，撤销恢复原始字符串', async () => {
		const path = '习惯/阅读.md'; const before = '---\ntags: 个人, 书籍\n---\n正文'; const f = fixture({ [path]: before });
		await f.actions.setCategory({ kind: 'habit', path }, '工作');
		expect(listHabits(f.app, '习惯')[0]?.tags).toEqual(['工作', '书籍']);
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('习惯改 tags 保留其它属性和正文，旧颜色不再参与读取，带撤销', async () => {
		const kind = 'habit';
		const path = '习惯/阅读.md';
		const before = '---\ntype: 项目\ntags: ["其它","个人/书籍","工作"]\n颜色: 紫\ncolor: purple\nowner: keep\n---\n正文\n- [ ] 原待办\n';
		const f = fixture({ [path]: before });
		expect(await f.actions.setCategory({ kind, path }, '生活')).toBe(true);
		const fm = f.app.metadataCache.getFileCache(f.files.get(path) as never)?.frontmatter;
		expect(fm).toMatchObject({ tags: ['其它', '生活'], owner: 'keep', color: 'purple' });
		expect(f.contents.get(path)).toContain('正文\n- [ ] 原待办\n');
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('习惯无属性可加标签、空分类删除成员，保留无关标签', async () => {
		const kind = 'habit';
		const path = '习惯/阅读.md'; const f = fixture({ [path]: '正文\n' });
		await f.actions.setCategory({ kind, path }, '工作');
		expect(listHabits(f.app, '习惯')[0]?.tags).toEqual(['工作']);
		await f.actions.setCategory({ kind, path }, null);
		expect(listHabits(f.app, '习惯')[0]?.tags).toEqual([]);
		await undo(); expect(listHabits(f.app, '习惯')[0]?.tags).toEqual(['工作']);
	});
	it('字符串 tags 同样可改；习惯只读缓存，不读颜色属性', () => {
		const f = fixture({ '习惯/阅读.md': '---\ntags: 工作, 书籍\n颜色: 紫\n---\n正文', '习惯/跑步.md': '---\ncolor: blue\n---\n' });
		expect(listHabits(f.app, '习惯').find((h) => h.name === '阅读')?.tags).toEqual(['工作', '书籍']);
		expect(listHabits(f.app, '习惯').find((h) => h.name === '跑步')?.tags).toEqual([]);
		expect(f.host.vault.read).not.toHaveBeenCalled(); expect(f.host.vault.cachedRead).not.toHaveBeenCalled();
	});
	it('属性在缓存后被修改，拒绝覆盖并保留用户更改', async () => {
		const path = '习惯/阅读.md'; const f = fixture({ [path]: '---\ntags: ["工作"]\n---\n正文' });
		const original = f.host.fileManager.processFrontMatter.getMockImplementation()!;
		f.host.fileManager.processFrontMatter.mockImplementationOnce((file, fn) => {
			f.contents.set(path, '---\ntags: ["个人"]\n---\n正文'); return original(file, fn);
		});
		expect(await f.actions.setCategory({ kind: 'habit', path }, '生活')).toBe(false);
		expect(f.contents.get(path)).toContain('["个人"]');
	});
	it('缺失笔记与无效分类拒绝写，不建文件', async () => {
		const f = fixture({});
		expect(await f.actions.setCategory({ kind: 'project', path: '缺失.md' }, '工作')).toBe(false);
		expect(await f.actions.setCategory({ kind: 'habit', path: '缺失.md' }, '未知')).toBe(false);
		expect(f.host.vault.create).not.toHaveBeenCalled();
	});
});

describe('期间分类是一次标签改名事务', () => {
	it('期间属性在写入前被用户修改则拒绝覆盖', async () => {
		const path = '2026-12-04.md'; const before = '---\ntags: ["期间/出差"]\n---\n正文'; const f = fixture({ [path]: before }); await f.index.build();
		const original = f.host.fileManager.processFrontMatter.getMockImplementation()!;
		f.host.fileManager.processFrontMatter.mockImplementationOnce((file, fn) => {
			f.contents.set(path, before.replace('出差', '用户已改')); return original(file, fn);
		});
		expect(await f.actions.setCategory({ kind: 'span', name: '出差', dates: ['2026-12-04'] }, '工作')).toBe(false);
		expect(f.contents.get(path)).toContain('期间/用户已改');
	});
	it.each(['工作', '生活', null])('改为 %s 并合并重复，多个日记一次撤销', async (id) => {
		const next = id ? `${id}/出差` : '出差';
		const initial = { '2026-12-04.md': `---\ntags: ["保留","期间/个人/出差","期间/${next}"]\n---\n第一天`,
			'2026-12-05.md': '---\ntags: ["期间/个人/出差"]\n---\n第二天' };
		const f = fixture(initial); await f.index.build();
		expect(await f.actions.setCategory({ kind: 'span', name: '个人/出差', dates: ['2026-12-04', '2026-12-05'] }, id)).toBe(true);
		for (const text of f.contents.values()) { expect(text).toContain(`期间/${next}`); expect(text).not.toContain('期间/个人/出差'); }
		await undo(); expect(Object.fromEntries(f.contents)).toEqual(initial);
	});
	it('第二天写失败，第一天标签全部回滚', async () => {
		const initial = { '2026-12-04.md': '---\ntags: ["期间/出差"]\n---\nA', '2026-12-05.md': '---\ntags: ["期间/出差"]\n---\nB' };
		const f = fixture(initial); await f.index.build();
		const original = f.host.fileManager.processFrontMatter.getMockImplementation()!;
		f.host.fileManager.processFrontMatter.mockImplementation(async (file, fn) => {
			if (file.path === '2026-12-05.md') throw new Error('disk full'); return original(file, fn);
		});
		expect(await f.actions.setCategory({ kind: 'span', name: '出差', dates: ['2026-12-04', '2026-12-05'] }, '工作')).toBe(false);
		expect(Object.fromEntries(f.contents)).toEqual(initial);
	});
});

describe('项目标签、真实链接与所属笔记', () => {
	it('项目不含颜色字段，支持名字、短名、路径、别名，缓存不额外读盘', () => {
		const f = fixture({ '项目/00. 示例主页.md': '---\ntype: 项目\ntags: ["项目","工作"]\n颜色: 红\naliases: ["别名"]\n---\n' });
		const projects = new Projects(f.app);
		for (const name of ['示例', '00. 示例主页', '项目/00. 示例主页.md', '别名']) expect(projects.tagsOfName(name)).toEqual(['项目', '工作']);
		expect(Object.keys(projects.list()[0]!)).not.toContain('color');
		expect(projects.tagsOfText('内容 [[项目/00. 示例主页.md#计划|展示名]]')).toEqual(['项目', '工作']);
		expect(plainLinks('评审 [[00. 示例主页]] [[示例|自定]]', projects)).toBe('评审 示例 自定');
		expect(f.host.vault.cachedRead).not.toHaveBeenCalled(); expect(f.host.vault.read).not.toHaveBeenCalled();
	});
	it('首个真实项目链接决定归属，非项目的显示别名和代码示例不归项目', () => {
		const f = fixture({ 'A.md': '---\ntype: project\ntags: ["工作"]\n---\n', 'B.md': '---\ntype: 项目\ntags: ["生活"]\n---\n' });
		const p = new Projects(f.app);
		expect(p.ofText('[[book|A]]')).toBeUndefined();
		expect(p.ofText('`[[A]]` [[B]] [[A]]')?.name).toBe('B');
		expect(p.tagsOfText('[[book]] [[A]]')).toEqual(['工作']);
		expect(p.ofTask({ path: 'B.md', body: '里程碑' })?.name).toBe('B');
		expect(p.ofTask({ path: 'B.md', body: '链接优先 [[A]]' })?.name).toBe('A');
		expect(p.ofTask({ path: '其它.md', body: '（来源：[[A]]）' })).toBeUndefined();
	});
	it('只有项目笔记里的待办继承，普通笔记文件名同项目别名也不误继承', () => {
		const f = fixture({ 'P.md': '---\ntype: 项目\naliases: ["book"]\ntags: ["工作"]\n---\n', 'book.md': '普通笔记' });
		const p = new Projects(f.app);
		expect(p.ofTask({ path: 'book.md', body: '待办' })).toBeUndefined();
		expect(p.ofTask({ path: 'P.md', body: '里程碑' })?.name).toBe('P');
	});
	it('项目标签改变后 invalidate 更新，分类只随标签和配置变化', () => {
		const path = 'A.md'; const f = fixture({ [path]: '---\ntype: 项目\ntags: ["工作"]\n---\n' }); const p = new Projects(f.app);
		expect(categoryOf(p.tagsOfName('A'), f.settings.categories)?.id).toBe('工作');
		f.contents.set(path, '---\ntype: 项目\ntags: ["个人"]\n---\n'); p.invalidate();
		expect(categoryOf(p.tagsOfName('A'), f.settings.categories)?.id).toBe('个人');
	});
});
