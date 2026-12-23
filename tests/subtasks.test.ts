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
import { subPopup } from '../src/views/subPopup';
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

	it('父块内跳过概览和注释中的子项，原文行号不变', () => {
		const note = '- [ ] P\n  <!-- lexvoice-daily-overview -->\n  - [ ] hidden\n  <!-- lexvoice-daily-overview-end -->\n'
			+ '  <!--\n  - [ ] example\n  -->\n  - [ ] visible\n';
		expect(parseFileTasks(note)[0]?.subtasks?.map((s) => [s.line, s.text])).toEqual([[7, 'visible']]);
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

describe('连续操作按子树辨认同名子待办', () => {
	const pre = '  - [ ] Pre\n    - [ ] P\n';
	const left = '  - [ ] Twin\n    - [ ] Left\n      续行\n';
	const right = left.replace('Left', 'Right');
	for (const section of ['日记', '待办', '里程碑']) {
		const daily = section === '日记';
		const path = daily ? '日记/2026-11-30.md' : '项目/青禾.md';
		const head = (daily ? '' : '---\ntype: project\n---\n## ' + section + '\n') + '- [ ] First 📅 2026-11-30\n';
		async function setup(children = pre + left + right) {
			const f = fixture({ [path]: head + children });
			await f.index.build();
			const q = f.index.tasksOn('2026-11-30')[0]!;
			return { ...f, q, sub: q.subtasks![2]!, text: () => f.contents.get(path)! };
		}
		it.each(['勾选', '编辑', '删除'])(section + '删除上方两行后排队%s只改第一棵树', async (op) => {
			const { actions, q, sub, text } = await setup();
			const results = await Promise.all([actions.deleteSubItem(q, q.subtasks![0]!),
				op === '勾选' ? actions.toggleSubtask(q, sub) : op === '编辑' ? actions.editSubItem(q, sub, 'Edited') : actions.deleteSubItem(q, sub)]);
			expect(results).toEqual([true, true]);
			expect(text()).toBe(head + (op === '勾选' ? left.replace('[ ]', '[x]') : op === '编辑' ? left.replace('Twin', 'Edited') : '') + right);
		});
		it(section + '两棵树逐字相同，删除使整棵树的旧引用失效，撤销恢复原引用和兄弟位置', async () => {
			const { actions, q, sub, text } = await setup(pre + left + left);
			expect(await actions.deleteSubItem(q, sub)).toBe(true);
			const revert = vi.mocked(showToast).mock.calls.at(-1)![1]!;
			expect(await actions.toggleSubtask(q, sub)).toBe(false);
			expect(await actions.deleteSubItem(q, q.subtasks![3]!)).toBe(false);
			expect(text()).toBe(head + pre + left);
			await revert();
			expect(await actions.toggleSubtask(q, q.subtasks![4]!)).toBe(true);
			expect(await actions.editSubItem(q, sub, 'First twin')).toBe(true);
			expect(text()).toBe(head + pre + left.replace('Twin', 'First twin') + left.replace('[ ]', '[x]'));
		});
		it(section + '子孙编辑、勾选和删除后祖先引用仍可用', async () => {
			const { actions, q, sub, text } = await setup();
			const child = q.subtasks![3]!;
			expect(await actions.editSubItem(q, child, 'New')).toBe(true);
			expect(await actions.toggleSubtask(q, child)).toBe(true);
			expect(await actions.deleteSubItem(q, child)).toBe(true);
			expect(await actions.deleteSubItem(q, sub)).toBe(true);
			expect(text()).toBe(head + pre + right);
		});
		it.each(['增加后代', '改续行', '伪造引用'])(section + '%s时拒绝按旧行号删除', async (mode) => {
			const { actions, q, sub, contents, text } = await setup();
			const external = mode === '增加后代' ? text().replace('续行', '续行\n      extra') : mode === '改续行' ? text().replace('续行', 'other') : text();
			contents.set(path, external);
			expect(await actions.deleteSubItem(q, mode === '伪造引用' ? { ...sub } : sub)).toBe(false);
			expect(text()).toBe(external);
		});
		it.each(['父项', '子树'])(section + '回调后拒写%s删除，同一父子引用还能继续', async (kind) => {
			const { actions, q, sub, rawApp, text } = await setup();
			vi.spyOn(rawApp.vault, 'process').mockImplementationOnce(async (_, fn) => {
				expect(fn(text())).not.toBe(text());
				throw new Error('disk rejected');
			});
			expect(await (kind === '父项' ? actions.deleteTask(q) : actions.deleteSubItem(q, sub))).toBe(false);
			expect(await actions.toggleSubtask(q, sub)).toBe(true);
			expect(text()).toBe(head + pre + left.replace('[ ]', '[x]') + right);
			expect(await actions.toggleSubtask(q, sub)).toBe(true);
			expect(text()).toBe(head + pre + left + right);
		});
		it(section + '撤销子树删除时宿主拒写，保留已删除和已移位的身份', async () => {
			const { actions, q, sub, rawApp, text } = await setup();
			expect(await actions.deleteSubItem(q, sub)).toBe(true);
			vi.spyOn(rawApp.vault, 'process').mockImplementationOnce(async (_, fn) => {
				expect(fn(text())).toBe(head + pre + left + right);
				throw new Error('disk rejected');
			});
			await undo();
			expect(await actions.toggleSubtask(q, sub)).toBe(false);
			expect(await actions.toggleSubtask(q, q.subtasks![4]!)).toBe(true);
			expect(text()).toBe(head + pre + right.replace('[ ]', '[x]'));
		});
	}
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

describe('添加子任务浮层', () => {
	afterEach(() => vi.unstubAllGlobals());
	const path = '项目/青禾.md';
	const row = '- [ ] First 📅 2026-12-20\n';
	const child = (name: string) => '\t- [ ] ' + name + '\n';
	const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

	function open(actions: Pick<Actions, 'addSubtask'>, task: Task) {
		const listeners = new Map<string, (event: unknown) => void>();
		const events = new Map<string, () => void>();
		const observe = vi.fn();
		let changed!: () => void;
		const disconnect = vi.fn();
		const css: Record<string, string> = {}, props: Record<string, string> = {};
		const rect = (left: number, top: number, width: number, height: number) =>
			({ left, top, width, height, right: left + width, bottom: top + height });
		const anchor = {
			parentElement: { parentElement: {} },
			isConnected: true, top: 200,
			closest: () => anchor, getBoundingClientRect: () => rect(650, anchor.top, 120, 20),
			querySelectorAll: () => [170, 235].map((y) => ({ getBoundingClientRect: () => rect(100, y, 80, 20) })),
		};
		const input = {
			value: '', isConnected: true, focused: false, disabled: false,
			setCssStyles: vi.fn(),
			addEventListener(name: string, fn: (event: unknown) => void) { listeners.set(name, fn); },
			focus() { input.focused = true; }, select: vi.fn(),
		};
		const box = {
			setCssStyles: (v: object) => Object.assign(css, v), setCssProps: (v: object) => Object.assign(props, v),
			createEl: () => input, contains: () => false, remove() { input.isConnected = false; },
			getBoundingClientRect: () => rect(0, 0, Math.min(338, win.innerWidth - 12), 50),
		};
		const win = {
			innerWidth: 820, innerHeight: 760, zoom: '1.4', setTimeout: (fn: () => void) => fn(),
			getComputedStyle: () => ({ getPropertyValue: (key: string) => key === '--lp-k' ? win.zoom : '18px' }),
			addEventListener: (event: string, fn: () => void) => events.set(event, fn),
			removeEventListener: (event: string) => events.delete(event),
			MutationObserver: class { constructor(cb: () => void) { changed = cb; } observe = observe; disconnect = disconnect; },
		};
		const doc = {
			activeElement: null as Element | null, querySelectorAll: () => [] as Element[],
			body: { createDiv: () => box, appendChild() { input.isConnected = true; } },
			elementFromPoint: () => anchor, documentElement: {}, defaultView: win,
		};
		vi.stubGlobal('activeDocument', doc);
		subPopup({ actions } as LexDaysPlugin, task, { x: 1, y: 2 });
		function submit(value: string, key = 'Enter') {
			if (input.value !== value) { input.value = value; listeners.get('input')?.({}); }
			listeners.get('keydown')!({ key, preventDefault() {} });
			if (key === 'Tab') { input.focused = false; listeners.get('blur')!({}); }
		}
		return { input, submit, win, events, css, props, anchor, changed: () => changed(), disconnect, observe, doc };
	}

	it('放大后原行滚出视口，输入框移到最后一排控件的上缘之外', () => {
		const p = open({ addSubtask: vi.fn() }, {} as Task);
		p.win.innerWidth = 320;
		p.anchor.top = 1000;
		p.anchor.querySelectorAll = () => [{ getBoundingClientRect: () =>
			({ left: 50, width: 220, right: 270, top: 690, bottom: 730, height: 40 }) }];
		p.input.value = 'Draft';
		p.changed();
		expect(parseFloat(p.css.top!.split(',')[1]!)).toBe(690 - 50 - 6);
		expect(p.input).toMatchObject({ value: 'Draft', focused: true });
		p.submit('Draft', 'Escape');
	});

	it('缩窗、滚动和宿主缩放后仍留在视口，避开相邻控件且保留焦点与输入', () => {
		const p = open({ addSubtask: vi.fn() }, {} as Task);
		expect(p.observe).toHaveBeenCalledWith(p.anchor.parentElement, expect.objectContaining({ attributes: true }));
		p.input.value = 'Beta';
		p.win.innerWidth = 320;
		p.events.get('resize')!();
		expect(p.css).toMatchObject({ maxWidth: 'calc(100vw - 12px)', boxSizing: 'border-box' });
		expect(p.css.left).toBe('clamp(6px, 6px, 100vw - 314px)');
		expect(p.input.setCssStyles).toHaveBeenCalledWith(expect.objectContaining({ maxWidth: '100%' }));
		const top = () => parseFloat(p.css.top!.split(',')[1]!);
		const y = top();
		expect([180, 245].every((center) => center < y || center > y + 50)).toBe(true);
		p.anchor.top += 200;
		p.events.get('scroll')!();
		expect(top()).toBeGreaterThan(300);
		p.win.zoom = '0.8'; p.changed();
		expect(p.props['--lp-k']).toBe('0.8');
		expect(p.input).toMatchObject({ value: 'Beta', focused: true });
		p.submit('Beta', 'Escape');
		expect(p.events.size).toBe(0);
		expect(p.disconnect).toHaveBeenCalledOnce();
	});

	it.each(['input', 'textarea', 'select', 'contenteditable'])('Esc 后失败重挂时不遮住或抢走 %s 的焦点', async (kind) => {
		let release!: (ok: boolean) => void;
		const addSubtask = vi.fn().mockImplementationOnce(() => new Promise<boolean>((resolve) => { release = resolve; })).mockResolvedValue(true);
		const p = open({ addSubtask }, {} as Task);
		p.submit('Alpha'); p.submit('Beta'); p.submit('Gamma', 'Escape');
		const y = parseFloat(p.css.top!.split(',')[1]!);
		const other = { isContentEditable: kind === 'contenteditable', matches: () => kind !== 'contenteditable',
			getBoundingClientRect: () => ({ left: 480, top: y, right: 818, bottom: y + 50, width: 338, height: 50 }) } as unknown as Element;
		p.doc.activeElement = other;
		if (kind === 'input') p.doc.querySelectorAll = () => [other];
		p.input.focused = false;
		release(false); await tick();
		expect(p.input).toMatchObject({ isConnected: true, focused: false, value: 'Alpha' });
		expect(p.input.select).toHaveBeenCalledTimes(2);
		expect(Math.abs(parseFloat(p.css.top!.split(',')[1]!) - y)).toBeGreaterThanOrEqual(50);
		p.doc.activeElement = null;
		p.submit('Alpha'); await tick();
		expect(addSubtask.mock.calls.map((c) => c[1])).toEqual(['Alpha', 'Alpha', 'Beta']);
		p.submit('', 'Escape');
	});

	it.each(['成功', '首笔失败', '次笔抛错'])('排队回车后 Esc 只丢弃草稿，后台%s', async (mode) => {
		let release!: (ok: boolean) => void;
		const addSubtask = vi.fn().mockImplementationOnce(() => new Promise<boolean>((resolve) => { release = resolve; }))
			.mockImplementation(async () => { if (mode === '次笔抛错') throw new Error('busy'); return true; });
		const { input, submit, events } = open({ addSubtask }, {} as Task);
		submit('Alpha'); submit('Beta');
		expect(addSubtask).toHaveBeenCalledTimes(1);
		expect(input.value).toBe('Beta');
		expect(input.select).toHaveBeenCalledTimes(2);
		submit('Gamma', 'Escape');
		expect(input.isConnected).toBe(false);
		expect(events.size).toBe(0);
		release(mode !== '首笔失败'); await tick();
		expect(addSubtask.mock.calls.map((c) => c[1])).toEqual(mode === '首笔失败' ? ['Alpha'] : ['Alpha', 'Beta']);
		if (mode !== '成功') {
			expect(input).toMatchObject({ isConnected: true, value: mode === '首笔失败' ? 'Alpha' : 'Beta' });
			expect(events.has('resize')).toBe(true);
			submit(input.value, 'Escape');
		}
		expect(input.isConnected).toBe(false);
		expect(events.size).toBe(0);
	});

	for (const section of ['待办', '里程碑']) {
		const before = '---\ntype: project\n---\n## ' + section + '\n' + row;
		for (const first of [false, true]) {
			it.each(['删除', '越节', '临时副本', '子行变化'])(section + (first ? '首笔后' : '首笔前') + '%s再恢复，旧引用拒写而新引用可用', async (kind) => {
				const f = fixture({ [path]: before }); await f.index.build();
				const file = f.rawApp.vault.getMarkdownFiles()[0]!;
				const task = f.index.tasksOn('2026-12-20')[0]!;
				if (first) expect(await f.actions.addSubtask(task, 'Alpha')).toBe(true);
				expect(f.index['milestoneEdits'].size).toBe(0);
				const body = f.contents.get(path)!;
				const mid = kind === '删除' ? before.slice(0, before.indexOf('##'))
					: kind === '越节' ? body.replace(section, section === '待办' ? '里程碑' : '待办')
					: kind === '临时副本' ? body + body.slice(body.indexOf(row)) : body + child('Other');
				const update = (s: string) => {
					f.contents.set(path, s);
					return f.index.onChanged(file as never, s, f.cache(file));
				};
				await Promise.all([update(mid), update(body)]);
				expect(await f.actions.addSubtask(task, 'Beta')).toBe(false);
				expect(await f.actions.toggle(task)).toBe(false);
				expect(f.contents.get(path)).toBe(body);
				expect(await f.actions.addSubtask(f.index.tasksOn('2026-12-20')[0]!, 'New')).toBe(true);
				expect(f.contents.get(path)).toBe(body + child('New'));
				expect(f.index['milestoneEdits'].size).toBe(0);
			});
		}

		it(section + '新增与撤销均在 process 返回前收到 changed，原浮层可以继续写', async () => {
			const f = fixture({ [path]: before }); await f.index.build();
			const task = f.index.tasksOn('2026-12-20')[0]!;
			const process = f.rawApp.vault.process;
			vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
				await process(file, fn);
				await f.index.onChanged(file as never, f.contents.get(path)!, f.cache(file));
			});
			expect(await f.actions.addSubtask(task, 'Alpha')).toBe(true);
			await undo();
			expect(await f.actions.addSubtask(task, 'Beta')).toBe(true);
			expect(f.contents.get(path)).toBe(before + child('Beta'));
		});
		it(section + '同一浮层跨刷新连续添加，回车继续输入，Tab 保存关闭', async () => {
			const f = fixture({ [path]: before }); await f.index.build();
			const task = f.index.tasksOn('2026-12-20')[0]!;
			const { input, submit } = open(f.actions, task);
			for (const v of ['Alpha', 'Beta']) {
				submit(v); await tick();
				f.index.trigger('updated');
				expect(input).toMatchObject({ value: '', focused: true, isConnected: true });
				expect(f.index.tasksOn('2026-12-20')[0]).not.toBe(task);
			}
			submit('Gamma', 'Tab'); await tick();
			expect(f.contents.get(path)).toBe(before + child('Alpha') + child('Beta') + child('Gamma'));
			expect(input.isConnected).toBe(false);
			expect(f.index['milestoneEdits'].size).toBe(0);
		});

		it.each(['改父行', '改子行', '删子行', '增加子行', '跨节', '替换文件'])(section + '添加后%s，再次回车或失焦均保留未保存文字', async (kind) => {
			const f = fixture({ [path]: before }); await f.index.build();
			const task = f.index.tasksOn('2026-12-20')[0]!;
			const { input, submit } = open(f.actions, task);
			submit('Alpha'); await tick();
			const mid = before + child('Alpha');
			expect(f.contents.get(path)).toBe(mid);
			const latest = kind === '改父行' ? mid.replace('First', 'Other') : kind === '改子行' ? mid.replace('Alpha', 'Other')
				: kind === '删子行' ? before : kind === '增加子行' ? mid + child('Other')
					: kind === '跨节' ? mid.replace(section, section === '待办' ? '里程碑' : '待办') : mid;
			if (kind === '替换文件') {
				await f.rawApp.fileManager.trashFile(f.rawApp.vault.getMarkdownFiles()[0]!);
				f.add(path, latest);
			} else f.contents.set(path, latest);
			for (const key of ['Enter', 'Tab']) {
				submit(' Beta ', key); await tick();
				expect(input).toMatchObject({ value: ' Beta ', isConnected: true });
				if (key === 'Enter') expect(input.focused).toBe(true);
				expect(f.contents.get(path)).toBe(latest);
				expect(showToast).toHaveBeenLastCalledWith('这一行在笔记里已经变了，没有改动');
			}
			submit(input.value, 'Escape');
			expect(input.isConnected).toBe(false);
		});
	}

	it('快速回车按序提交，每次只提交一遍，等待失焦的最后一笔再关闭', async () => {
		const pending: Array<(ok: boolean) => void> = [];
		const addSubtask = vi.fn(() => new Promise<boolean>((resolve) => pending.push(resolve)));
		const { input, submit } = open({ addSubtask }, {} as Task);
		submit('Alpha'); submit('Alpha');
		expect(input).toMatchObject({ value: 'Alpha', focused: true, disabled: false });
		submit('Beta'); submit('Gamma', 'Tab');
		for (const [i, text] of ['Alpha', 'Beta', 'Gamma'].entries()) {
			expect(addSubtask).toHaveBeenCalledTimes(i + 1);
			expect(addSubtask).toHaveBeenLastCalledWith({}, text);
			expect(input.isConnected).toBe(true);
			pending.shift()!(true); await tick();
		}
		expect(input.isConnected).toBe(false);
	});

	it('抛错时不丢字，重试成功后清空，空着失焦收起', async () => {
		const addSubtask = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(undefined);
		const { input, submit } = open({ addSubtask }, {} as Task);
		submit('Alpha'); await tick();
		expect(input).toMatchObject({ value: 'Alpha', isConnected: true, focused: true });
		submit('Alpha'); await tick();
		expect(input.value).toBe('');
		submit('', 'Tab');
		expect(input.isConnected).toBe(false);
		expect(addSubtask).toHaveBeenCalledTimes(2);
	});

	it('Tab 失焦时前一笔失败，保留失败文字，重试后才继续其余已提交项', async () => {
		const addSubtask = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
		const { input, submit } = open({ addSubtask }, {} as Task);
		submit('Alpha'); submit('Beta', 'Tab'); await tick();
		expect(input).toMatchObject({ value: 'Alpha', isConnected: true });
		expect(addSubtask).toHaveBeenCalledTimes(1);
		submit('Alpha'); await tick();
		expect(addSubtask.mock.calls.map((c) => c[1])).toEqual(['Alpha', 'Alpha', 'Beta']);
		expect(input.value).toBe('');
		submit('', 'Escape');
	});
});

describe('待办右键菜单', () => {
	it('专注入口在前，原有三组操作顺序不变，去掉日期并进改日期', () => {
		const plugin = {
			index: { sandboxed: false },
			settings: { categories: [] },
			projects: { categoryFor: () => null, ofTask: () => ({ path: 'P.md' }) },
			actions: { reschedule: vi.fn(), clearDue: vi.fn() },
		} as unknown as LexDaysPlugin;
		const task = { description: 'A', body: 'A', path: 'A.md', status: ' ', date: '2026-11-30', due: '2026-11-30', isDaily: false } as Task;
		taskMenu(plugin, task, { x: 0, y: 0 }, { onAddSub: () => {} });
		expect(Menu.latest.items.map((i) => i.title)).toEqual(['开始专注', '改日期', '改时间…', '分类', '归到项目…', '添加子任务', '重复', '标为已取消', '打开原笔记', '删除']);
		Menu.latest.items[1]!.click!();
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
