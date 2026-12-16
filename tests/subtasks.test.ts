import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { initialSettings } from '../src/settings/defaults';
import { showToast } from '../src/data/toast';
import { addSubLine, editSubLine, parseFileTasks, removeSubLine, subItems, toggleSubLine } from '../src/domain/note';
import { setLang } from '../src/i18n';
import { render } from 'svelte/server';
import type LexDaysPlugin from '../src/main';
import SubBadge from '../src/views/SubBadge.svelte';
import SubItems from '../src/views/SubItems.svelte';
import { isSubOpen, startSubAdd, stopSubAdd, subParent, takeDraft, toggleSubOpen } from '../src/views/subState';
import { taskMenu } from '../src/views/shared';
import { Menu } from './support/obsidian';
import type { Task } from '../src/data/index';
import { readFileSync } from 'node:fs';

function fixture(initial: Record<string, string> = {}) {
	const h = vaultHarness();
	for (const [path, text] of Object.entries(initial)) h.add(path, text);
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	const index = new TaskIndex(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings);
	return { ...h, settings, index, actions };
}
async function undo() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function');
	await callback!();
}
beforeEach(() => {
	vi.clearAllMocks(); setLang('zh');
	vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-30T12:00:00'));
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const NOTE = [
	'## 待办',
	'- [ ] 合同审查',
	'  - [x] 看初稿',
	'  - [ ] 改条款',
	'    - [ ] 第 3 条',
	'  - 等法务回复',
	'  已完成初稿，等对方确认',
	'- [ ] 下一条',
	'',
].join('\n');

describe('解析子待办', () => {
	it('多层缩进子待办、已完成/未完成，按顺序带行号和层次；普通列表项和续行不算子任务', () => {
		const [parent, next] = parseFileTasks(NOTE);
		expect(parent!.subtasks).toEqual([
			{ line: 2, checked: true, text: '看初稿', raw: '  - [x] 看初稿', depth: 0 },
			{ line: 3, checked: false, text: '改条款', raw: '  - [ ] 改条款', depth: 0 },
			{ line: 4, checked: false, text: '第 3 条', raw: '    - [ ] 第 3 条', depth: 1 },
		]);
		expect(parent).not.toHaveProperty('notes');
		expect(next!.line).toBe(7);
		expect(next).not.toHaveProperty('subtasks');
	});

	it('空行中断：空行后的缩进行不算子行', () => {
		const tasks = parseFileTasks('- [ ] A\n  - [ ] a1\n\n  - [ ] 不算\n');
		expect(tasks[0]!.subtasks!.map((s) => s.text)).toEqual(['a1']);
	});

	it('Tab 缩进、* 和 + 列表符、大写 X 都认；空格缩进也认', () => {
		const tasks = parseFileTasks('* [ ] A\n\t+ [X] a1\n\t* 普通一行\n\t\t- [ ] a2\n');
		expect(tasks[0]!.subtasks).toEqual([
			{ line: 1, checked: true, text: 'a1', raw: '\t+ [X] a1', depth: 0 },
			{ line: 3, checked: false, text: 'a2', raw: '\t\t- [ ] a2', depth: 1 },
		]);
		expect(parseFileTasks('- [ ] B\n    - [ ] b1\n')[0]!.subtasks!.map((s) => s.text)).toEqual(['b1']);
	});

	it('父块里的代码块忽略', () => {
		const subtasks = subItems('- [ ] A\n  ```\n  - [ ] 代码\n  ```\n  - [ ] 真的\n'.split('\n'), 0);
		expect(subtasks.map((s) => s.text)).toEqual(['真的']);
	});

	it('没有子行的老待办，对象和原来完全一样', () => {
		const [task] = parseFileTasks('- [ ] 买菜 📅 2026-12-01\n');
		expect(Object.keys(task!)).not.toContain('subtasks');
		expect(task).toMatchObject({ line: 0, raw: '- [ ] 买菜 📅 2026-12-01', due: '2026-12-01' });
	});

	it('子待办仍然不单独算成顶层待办', () => {
		expect(parseFileTasks(NOTE).map((t) => t.line)).toEqual([1, 7]);
	});
});

describe('子行写回（纯函数）', () => {
	const parent = '- [ ] 合同审查';

	it('toggleSubLine 只换那一个字，两个方向都行', () => {
		const once = toggleSubLine(NOTE, 1, parent, 3, '  - [ ] 改条款')!;
		expect(once).toBe(NOTE.replace('  - [ ] 改条款', '  - [x] 改条款'));
		expect(toggleSubLine(once, 1, parent, 2, '  - [x] 看初稿')).toBe(once.replace('  - [x] 看初稿', '  - [ ] 看初稿'));
	});

	it('核对不上就不改：父行变了、子行变了、子行不在父块里', () => {
		expect(toggleSubLine(NOTE, 1, '- [ ] 别的', 3, '  - [ ] 改条款')).toBeNull();
		expect(toggleSubLine(NOTE, 1, parent, 3, '  - [ ] 改过的')).toBeNull();
		expect(toggleSubLine(NOTE, 1, parent, 5, '  - 等法务回复')).toBeNull();
	});

	it('子行挪了位置时在父块里唯一匹配', () => {
		const moved = NOTE.replace('- [ ] 合同审查\n', '- [ ] 合同审查\n  - 新加的\n');
		expect(toggleSubLine(moved, 1, parent, 3, '  - [ ] 改条款')).toBe(moved.replace('  - [ ] 改条款', '  - [x] 改条款'));
	});

	it('addSubLine 插在父块末尾，沿用已有子行缩进；不碰下一条待办', () => {
		const out = addSubLine(NOTE, 1, parent, '签字')!;
		expect(out).toBe(NOTE.replace('  已完成初稿，等对方确认\n', '  已完成初稿，等对方确认\n  - [ ] 签字\n'));
	});

	it('没有子行时默认 Tab 缩进（父缩进再加一个 Tab），沿用父的列表符', () => {
		expect(addSubLine('- [ ] A\n- [ ] B\n', 0, '- [ ] A', 'a1')).toBe('- [ ] A\n\t- [ ] a1\n- [ ] B\n');
		expect(addSubLine('  - [ ] A\n', 0, '  - [ ] A', 'a1')).toBe('  - [ ] A\n  \t- [ ] a1\n');
		expect(addSubLine('* [ ] A\n', 0, '* [ ] A', 'n')).toBe('* [ ] A\n\t* [ ] n\n');
		expect(addSubLine('\t- [ ] A\n', 0, '\t- [ ] A', 'a1')).toBe('\t- [ ] A\n\t\t- [ ] a1\n');
	});

	it('addSubLine 保留 CRLF，拒绝空文字和换行', () => {
		const crlf = '- [ ] A\r\n- [ ] B\r\n';
		expect(addSubLine(crlf, 0, '- [ ] A', 'a1')).toBe('- [ ] A\r\n\t- [ ] a1\r\n- [ ] B\r\n');
		expect(addSubLine(crlf, 0, '- [ ] A', '  ')).toBeNull();
		expect(addSubLine(crlf, 0, '- [ ] A', 'a\nb')).toBeNull();
	});

	it('editSubLine 保留缩进、列表符和勾选状态', () => {
		expect(editSubLine(NOTE, 1, parent, 2, '  - [x] 看初稿', '看终稿')).toBe(NOTE.replace('  - [x] 看初稿', '  - [x] 看终稿'));
		expect(editSubLine(NOTE, 1, parent, 5, '  - 等法务回复', '法务已回复')).toBe(NOTE.replace('  - 等法务回复', '  - 法务已回复'));
		expect(editSubLine(NOTE, 1, parent, 6, '  已完成初稿，等对方确认', '对方已确认')).toBe(NOTE.replace('  已完成初稿，等对方确认', '  对方已确认'));
	});

	it('removeSubLine 删那一行连同它下面更深的行，相邻行不动', () => {
		expect(removeSubLine(NOTE, 1, parent, 3, '  - [ ] 改条款')).toBe(NOTE.replace('  - [ ] 改条款\n    - [ ] 第 3 条\n', ''));
		expect(removeSubLine(NOTE, 1, parent, 5, '  - 等法务回复')).toBe(NOTE.replace('  - 等法务回复\n', ''));
	});
});

describe('Actions：子行写回带撤销，父待办移动时整块跟着走', () => {
	const path = '日记/2026-11-30.md';

	it('toggleSubtask / addSubtask / editSubItem / deleteSubItem 落盘正确，撤销逐字还原；没有添加备注的入口', async () => {
		const f = fixture({ [path]: NOTE }); await f.index.build();
		const task = () => f.index.tasksOn('2026-11-30')[0]!;
		expect(await f.actions.toggleSubtask(task(), task().subtasks![1]!)).toBe(true);
		expect(f.contents.get(path)).toContain('  - [x] 改条款');

		f.contents.set(path, NOTE); await f.index.build();
		expect(await f.actions.addSubtask(task(), '签字')).toBe(true);
		expect(f.contents.get(path)).toContain('  已完成初稿，等对方确认\n  - [ ] 签字\n- [ ] 下一条');
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('已添加子任务');
		await undo(); expect(f.contents.get(path)).toBe(NOTE);

		expect('addTaskNote' in f.actions).toBe(false);

		await f.index.build();
		expect(await f.actions.editSubItem(task(), task().subtasks![1]!, '改第 5 条')).toBe(true);
		expect(f.contents.get(path)).toBe(NOTE.replace('  - [ ] 改条款', '  - [ ] 改第 5 条'));
		await undo(); expect(f.contents.get(path)).toBe(NOTE);

		await f.index.build();
		expect(await f.actions.deleteSubItem(task(), task().subtasks![0]!)).toBe(true);
		expect(f.contents.get(path)).toBe(NOTE.replace('  - [x] 看初稿\n', ''));
		await undo(); expect(f.contents.get(path)).toBe(NOTE);
	});

	it('笔记里那一行被手动改过就不写', async () => {
		const f = fixture({ [path]: NOTE }); await f.index.build();
		const task = f.index.tasksOn('2026-11-30')[0]!;
		f.contents.set(path, NOTE.replace('  - [ ] 改条款', '  - [ ] 手动改过'));
		expect(await f.actions.toggleSubtask(task, task.subtasks![1]!)).toBe(false);
		expect(f.contents.get(path)).toBe(NOTE.replace('  - [ ] 改条款', '  - [ ] 手动改过'));
	});

	it('父待办改期（日记无日期）：子待办和下面的普通缩进行整块剪到新日期，不丢行；撤销两篇都还原', async () => {
		const f = fixture({ [path]: NOTE }); await f.index.build();
		const task = f.index.tasksOn('2026-11-30')[0]!;
		expect(await f.actions.reschedule(task, '2026-12-02')).toBe(true);
		const block = NOTE.split('\n').slice(1, 7).join('\n');
		expect(f.contents.get(path)).toBe('## 待办\n- [ ] 下一条\n');
		expect(f.contents.get('日记/2026-12-02.md')).toContain(block);
		await undo();
		expect(f.contents.get(path)).toBe(NOTE);
	});

	it('全部改到今天（顺延）：多条父待办各自带着子块走', async () => {
		const before = '## 待办\n- [ ] A\n  - [ ] a1\n  - 备注 a\n- [ ] B\n  - [x] b1\n';
		const f = fixture({ '日记/2026-11-28.md': before }); await f.index.build();
		const tasks = f.index.tasksOn('2026-11-28');
		expect(await f.actions.rescheduleAll(tasks, '2026-11-30')).toBe(true);
		const today = f.contents.get(path)!;
		expect(today).toContain('- [ ] A\n  - [ ] a1\n  - 备注 a');
		expect(today).toContain('- [ ] B\n  - [x] b1');
		expect(f.contents.get('日记/2026-11-28.md')).toBe('## 待办\n');
	});

	it('删除父待办连同子块', async () => {
		const f = fixture({ [path]: NOTE }); await f.index.build();
		expect(await f.actions.deleteTask(f.index.tasksOn('2026-11-30')[0]!)).toBe(true);
		expect(f.contents.get(path)).toBe('## 待办\n- [ ] 下一条\n');
	});
});

describe('界面：微标与原地展开', () => {
	const path = '日记/2026-11-30.md';

	it('微标写完成数/总数，悬停预览只列子任务；没有子任务（只有普通缩进行）不渲染', async () => {
		const f = fixture({ [path]: NOTE + '- [ ] 只有普通行\n  - 记一下\n' }); await f.index.build();
		const [parent, plain, lineOnly] = f.index.tasksOn('2026-11-30');
		const html = render(SubBadge, { props: { task: parent!, onToggle: () => {} } }).body;
		expect(html).toContain('<span class="lp-sub-n">1/3</span>');
		expect(html).toContain('aria-label="子任务 1/3\n☑ 看初稿\n☐ 改条款\n☐ 第 3 条"');
		expect(render(SubBadge, { props: { task: lineOnly! } }).body).not.toContain('lp-sub-badge');
		expect(render(SubBadge, { props: { task: plain! } }).body).not.toContain('lp-sub-badge');
	});

	it('有子待办的默认展开（侧栏、待办页、周八格都是）；点微标收起只收这一处，再点展开；没有子待办的不展开', async () => {
		const f = fixture({ [path]: NOTE }); await f.index.build();
		const [task, plain] = f.index.tasksOn('2026-11-30');
		expect(task!.subtasks).toHaveLength(3);
		for (const scope of ['today', 'todo', 'week'] as const) expect(isSubOpen(scope, task!)).toBe(true);
		expect(isSubOpen('today', plain!)).toBe(false);
		toggleSubOpen('today', task!);
		expect(isSubOpen('today', task!)).toBe(false);
		expect(isSubOpen('week', task!)).toBe(true);
		toggleSubOpen('today', task!);
		expect(isSubOpen('today', task!)).toBe(true);
	});

	it('侧栏「今天」：今天、已过期、收集箱的每一行都经 TaskLine，有子待办就在行下面渲染 SubItems', () => {
		const line = readFileSync('src/views/today/TaskLine.svelte', 'utf8');
		expect(line).toContain('const subOpen = $derived(isSubOpen(scope, task));');
		expect(line).toContain('{#if subOpen}<SubItems {plugin} {task} {scope} />{/if}');
		const today = readFileSync('src/views/today/Today.svelte', 'utf8');
		expect(today.match(/<TaskLine /g)).toHaveLength(3);
	});

	it('展开状态按视图分开；右键添加打开输入框，Esc 收起输入框；展开区只有子任务，没有底部添加按钮和备注', async () => {
		const f = fixture({ [path]: NOTE }); await f.index.build();
		const task = f.index.tasksOn('2026-11-30')[0]!;
		const plugin = { actions: f.actions } as unknown as LexDaysPlugin;
		toggleSubOpen('week', task);
		expect(isSubOpen('week', task)).toBe(false);
		expect(isSubOpen('today', task)).toBe(true);
		toggleSubOpen('today', task);
		startSubAdd('today', task);
		expect(isSubOpen('today', task)).toBe(true);
		const html = render(SubItems, { props: { plugin, task, scope: 'today' } }).body;
		expect(html.match(/class="lp-sub-row/g)).toHaveLength(4);
		expect(html).toContain('placeholder="子任务"');
		expect(html).not.toContain('等法务回复');
		expect(html).not.toContain('lp-sub-add');
		stopSubAdd('today', task);
		const closed = render(SubItems, { props: { plugin, task, scope: 'today' } }).body;
		expect(closed.match(/class="lp-sub-row/g)).toHaveLength(3);
		expect(closed).not.toContain('<button');
		expect(closed).not.toContain('备注');
		toggleSubOpen('week', task);
		expect(isSubOpen('week', task)).toBe(true);
	});
});

describe('添加待办时按 Tab 写成上一条的子待办', () => {
	const path = '日记/2026-11-30.md';

	it('周八格：Tab 进子待办模式、Shift+Tab / 空输入 Backspace 退回；回车写到输入框上面那条下面，接着能写下一条', () => {
		const src = readFileSync('src/views/planner/DayCell.svelte', 'utf8');
		expect(src).toContain("if (e.key === 'Tab' && !e.shiftKey && !draft.sub && draftParent) { e.preventDefault(); draft.sub = true; return; }");
		expect(src).toContain("if (e.key === 'Tab' && e.shiftKey && draft.sub) { e.preventDefault(); draft.sub = false; return; }");
		expect(src).toContain("if (e.key === 'Backspace' && draft.sub && !draft.value) { e.preventDefault(); draft.sub = false; return; }");
		expect(src).toContain('plugin.actions.addSubtask(parent, value)');
		expect(src).toContain("draft = ok && thenNew ? { anchor: draft.anchor, value: '', sub: true } : null;");
		expect(src).toContain("placeholder={draft!.sub ? t('子任务') : undefined}");
	});

	it('写进去的是父待办下面一行 Tab 缩进的子待办，可撤销', async () => {
		const f = fixture({ [path]: '## 待办\n- [ ] 合同审查\n- [ ] 下一条\n' }); await f.index.build();
		const parent = subParent(f.index.tasksOn('2026-11-30'), '合同审查')!;
		expect(parent.description).toBe('合同审查');
		expect(await f.actions.addSubtask(parent, '看初稿')).toBe(true);
		expect(f.contents.get(path)).toBe('## 待办\n- [ ] 合同审查\n\t- [ ] 看初稿\n- [ ] 下一条\n');
		await undo();
		expect(f.contents.get(path)).toBe('## 待办\n- [ ] 合同审查\n- [ ] 下一条\n');
	});

	it('待办页输入框：父待办取那天里刚加的那条，同字取最后一条，找不到返回 null', () => {
		const t = (description: string, line: number) => ({ description, line }) as Task;
		const a = t('写周报', 1), b = t('写周报 [[项目]]', 5);
		expect(subParent([a, t('别的', 3), b], '写周报')).toBe(b);
		expect(subParent([a], '不存在')).toBeNull();
		const src = readFileSync('src/views/planner/TodoComposer.svelte', 'utf8');
		expect(src).toContain("if (e.key === 'Tab' && !e.shiftKey && !sub && last) { e.preventDefault(); sub = true; }");
		expect(src).toContain('plugin.actions.addSubtask(parent, text.trim())');
	});
});

describe('待办右键菜单', () => {
	it('三组九项：页面上点一下能做的（做完、编辑、查看项目）不进菜单，去掉日期并进改日期', () => {
		const plugin = {
			settings: { categories: [] },
			projects: { categoryFor: () => null, ofTask: () => ({ path: 'P.md' }) },
			actions: { reschedule: vi.fn(), clearDue: vi.fn() },
		} as unknown as LexDaysPlugin;
		const task = { description: 'A', body: 'A', path: 'A.md', status: ' ', date: '2026-11-30', due: '2026-11-30', isDaily: false } as Task;
		taskMenu(plugin, task, { x: 0, y: 0 }, { onAddSub: () => {} });
		expect(Menu.latest.items.map((i) => i.title)).toEqual(['改日期', '改时间…', '分类', '归到项目…', '添加子任务', '重复', '标为已取消', '打开原笔记', '删除']);
		Menu.latest.items[0]!.click!();
		expect(Menu.latest.items.map((i) => i.title)).toEqual(['今天', '明天', '选日期…', '去掉日期']);
		Menu.latest.items[3]!.click!();
		expect(plugin.actions.clearDue).toHaveBeenCalledWith(task);
	});
});

describe('N1：上一条还在写时提交，不清空、不吞字', () => {
	it('takeDraft：busy 返回 null（原样保留）；空闲时返回去掉首尾空白的字', () => {
		expect(takeDraft('  签字  ', true)).toBeNull();
		expect(takeDraft('  签字  ', false)).toBe('签字');
		expect(takeDraft('   ', false)).toBe('');
	});

	it('SubItems 在清空草稿、收起输入框之前先判断 busy；改字也一样', () => {
		const src = readFileSync('src/views/SubItems.svelte', 'utf8');
		const commit = src.slice(src.indexOf('async function commitDraft'), src.indexOf('function draftKeydown'));
		const guard = commit.indexOf('if (v === null) return;');
		expect(guard).toBeGreaterThan(-1);
		expect(guard).toBeLessThan(commit.indexOf("draft = '';"));
		expect(guard).toBeLessThan(commit.indexOf('stopSubAdd('));
		const edit = src.slice(src.indexOf('async function commitEdit'), src.indexOf('function editKeydown'));
		expect(edit.indexOf('takeDraft(editValue, busy) === null) return;')).toBeLessThan(edit.indexOf('editLine = null;'));
	});
});

describe('右键菜单只有「添加子任务」', () => {
	it('taskMenu 不再有「添加备注」，界面文字里也没有备注', () => {
		const menu = readFileSync('src/views/shared.ts', 'utf8');
		expect(menu).toContain("t('添加子任务')");
		expect(menu).not.toContain('添加备注');
		const i18n = readFileSync('src/i18n.ts', 'utf8');
		expect(i18n).not.toContain("'添加备注'");
		expect(i18n).not.toContain("'已添加备注'");
	});
});
