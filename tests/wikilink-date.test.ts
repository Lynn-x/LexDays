import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { withProjectLink } from '../src/domain/note';
import { nextInstanceLine, parseTaskLine, removeDue, setDue, setRepeat, setText } from '../src/domain/task';
import { setLang } from '../src/i18n';
import { initialSettings } from '../src/settings/defaults';
import { projectDetail } from '../src/stores/projects';
import { todayModel } from '../src/stores/today';
import { todoModel } from '../src/stores/todo';
import ProjectDetail from '../src/views/planner/ProjectDetail.svelte';
import TodoList from '../src/views/planner/TodoList.svelte';
import TaskLine from '../src/views/today/TaskLine.svelte';
import { applyLinkSuggestion, extractPendingNewProjects, projectLinkSuggestions } from '../src/views/project/linkSuggest';
import { ProjectPicker, ProjectSwitchModal, projectChoices } from '../src/views/project/ProjectPicker';
import { editableTaskText, focusTitle, taskMenu, taskParts } from '../src/views/shared';
import { taskInput } from '../src/views/taskInput';
import { Menu, vaultHarness } from './support/obsidian';

const TODAY = '2026-12-20';
const HOME = '项目/发版计划.md';
const DAILY = '日记/2026-12-28.md';
const HEADER = '---\ntype: 项目\n---\n## 待办\n';

async function fixture(files: Record<string, string>) {
	const h = vaultHarness();
	for (const [path, content] of Object.entries(files)) h.add(path, content);
	const settings = initialSettings('zh', false);
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = { app: h.app, index, settings, projects, actions, showLunar: () => false } as LexDaysPlugin;
	return { ...h, plugin };
}

beforeEach(() => {
	// 只有提示跨用例共享。每次重置所有前序内存笔记的模拟方法会让矩阵耗时按平方增长。
	vi.mocked(showToast).mockClear();
	vi.useFakeTimers({ toFake: ['Date'], now: new Date(TODAY + 'T12:00:00') });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('待办提到日记与排期', () => {
	const day = '2026-12-22';
	const daily = '日记/' + day + '.md';
	it.each(['', ' 📅 2026-12-25'])('整段替换标题后不补回可见引用，保留隐藏日期 %s', (tail) => {
		const mention = '[[日记/2026-12-20|周日的会]]';
		const raw = '- [ ] 回顾 ' + mention + ' 的记录' + tail;
		const renamed = setText(raw, '整理纪要')!;
		expect(renamed).toBe('- [ ] 整理纪要' + tail);
		expect(parseTaskLine(renamed)?.due).toBe(tail ? '2026-12-25' : undefined);
		expect(removeDue(renamed)).toBe('- [ ] 整理纪要');
		expect(setDue(renamed, '2026-12-26')).toBe('- [ ] 整理纪要 📅 2026-12-26');
	});
	it.each([
		['[[2026-12-24]] 前把 [[2026-12-18]] 的反馈改完', '前把反馈改完', '', undefined],
		['[[2026-12-24]] 前把 [[2026-12-18]] 的反馈改完', '[[2026-12-24]] 前把反馈改完', '', '2026-12-24'],
		['[[2026-12-24]] 前把 [[2026-12-18]] 的反馈改完', '[[2026-12-24]] 前把 [[2026-12-18]] 的反馈看完', '', '2026-12-24'],
		['跟进 [[2026-12-20|周日的会]] 上的结论', '跟进上的结论', '', undefined],
		['跟进 [[2026-12-20|周日的会]] 上的结论', '跟进 [[2026-12-21]] 上的结论', '', undefined],
		['交方案 [[2026-12-24]]', '交初稿 [[2026-12-26]]', '', '2026-12-26'],
		['交方案 📅 2026-12-24', '[[2026-12-26]] 交初稿', '', '2026-12-26'],
		['交方案 [[2026-12-24]]', '交初稿 📅 2026-12-26', '', '2026-12-26'],
		['回顾 [[2026-12-20]] 的会议 [[2026-12-24]]', '复盘 [[2026-12-20]]', ' [[2026-12-24]]', '2026-12-24'],
		['回顾 [[2026-12-20]] 的会议 [[2026-12-24]]', '复盘 [[2026-12-20]] 的会议 [[2026-12-20]]', '', '2026-12-20'],
		['交方案 [[2026-12-24]]', '在 [[2026-12-24]] 之前交初稿', ' [[2026-12-24]]', '2026-12-24'],
		['交方案 📅 2026-12-24 🔁 every week （来源：[[纪要]]） ^ref', '交初稿', ' 📅 2026-12-24 🔁 every week （来源：[[纪要]]） ^ref', '2026-12-24'],
	] as const)('改标题写回 · %s → %s', async (before, input, tail, due) => {
		const { plugin, contents } = await fixture({ [HOME]: HEADER + '- [ ] ' + before });
		const date = parseTaskLine('- [ ] ' + before)!.due;
		const task = (date ? plugin.index.tasksOn(date) : todayModel(plugin).inbox.items)[0]!;
		expect(await plugin.actions.editTaskText(task, input)).toBe(true);
		expect(contents.get(HOME)).toBe(HEADER + '- [ ] ' + input + tail);
		await plugin.index.build();
		const saved = (due ? plugin.index.tasksOn(due) : todayModel(plugin).inbox.items)[0]!;
		expect(saved.raw).toBe('- [ ] ' + input + tail);
		expect(saved.due).toBe(due);
	});
	it.each([['[[2026-12-20]]', '2026-12-20'], ['[[日记/2026-12-20|周日]]', '周日']])(
		'专注标题只显示日记链接的名称或别名 · %s', async (link, label) => {
			const raw = '- [ ] 回顾 ' + link + ' 的会议';
			const { plugin, contents } = await fixture({ [daily]: raw });
			const task = plugin.index.tasksOn(day)[0]!;
			expect(focusTitle(plugin, { kind: 'task', task })).toBe('回顾 ' + label + ' 的会议');
			expect(contents.get(daily)).toBe(raw);
		});
	it('去掉日期碰到两个日期链接时说明原因，原行真的变过时仍提示冲突', async () => {
		const raw = '- [ ] 回顾 [[2026-12-20]] [[2026-12-24]]';
		const { plugin, contents } = await fixture({ [HOME]: HEADER + raw });
		const task = plugin.index.tasksOn('2026-12-24')[0]!;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			for (const [lang, message] of [['zh', '这一行有两个日期链接，请在笔记里修改'], ['en', 'This line has two date links. Edit it in the note.']] as const) {
				setLang(lang);
				expect(await plugin.actions.clearDue(task)).toBe(false);
				expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe(message);
				expect(contents.get(HOME)).toBe(HEADER + raw);
			}
		} finally { setLang('zh'); }
		contents.set(HOME, HEADER + raw + ' 已变更');
		expect(await plugin.actions.clearDue(task)).toBe(false);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('这一行在笔记里已经变了，没有改动');
	});
	it('升级前的链接仍在原日，过期列表和全部改到今天只处理起算日起的链接与原有显式日期', async () => {
		vi.setSystemTime(new Date('2026-12-24T12:00:00'));
		const old = '- [ ] 回顾 [[2026-12-20]]';
		const rows = ['- [ ] 交初稿 [[2026-12-22]]', '- [ ] [[2026-12-23]] 交方案',
			'- [ ] 回访 📅 2026-12-20', '- [ ] 交报告 @2026-12-21', '- [ ] [[2026-12-18]] 补材料 📅 2026-12-19'];
		const source = HEADER + [old, ...rows].join('\n');
		const { plugin, contents } = await fixture({ [HOME]: source });
		plugin.settings.overdueSince = '2026-12-01';
		plugin.settings.linkOverdueSince = day;
		const original = plugin.index.tasksOn('2026-12-20').find((task) => task.raw === old)!;
		expect(original.date).toBe('2026-12-20');
		const late = todayModel(plugin).overdue;
		expect(late.map((task) => task.raw).sort()).toEqual([...rows].sort());
		for (const mode of ['week', 'month'] as const) {
			const group = todoModel(plugin, mode, '2026-12-24').groups.find((g) => g.key === 'overdue');
			expect(group?.rows.map((task) => task.raw).sort()).toEqual([...rows].sort());
		}
		expect(contents.get(HOME)).toBe(source);
		expect(await plugin.actions.rescheduleAll([original, ...late], '2026-12-24')).toBe(true);
		expect(contents.get(HOME)).toBe(HEADER + [old, ...rows.map((row) => setDue(row, '2026-12-24'))].join('\n'));
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(contents.get(HOME)).toBe(source);
	});
	it('日记里只有日期链接时，改标题不重复补写引用', () => {
		const raw = '- [ ] [[2026-12-20]]';
		expect(setText(raw, '回顾 [[2026-12-20]]', undefined, true)).toBe('- [ ] 回顾 [[2026-12-20]]');
	});
	it('日记里改标题也可以删除原来夹在句中的日期链接', () => {
		expect(setText('- [ ] 回顾 [[2026-12-20]] 的会议', '回顾会议', undefined, true)).toBe('- [ ] 回顾会议');
	});
	it.each(['#工作/交付 [[青禾]]', '✅ 2026-12-26 ❌ 2026-12-27', '🔁 every 2 weeks when done',
		'^ref <!-- 注 -->', '(来源: [[日记/2026-12-23]])', '（来源：[[项目]]） <!-- 注 --> ^ref'])(
		'句尾只剩 %s 时仍排期', (suffix) => {
			const raw = '- [ ] 跟进 [[2026-12-20|周日的会]] ' + suffix;
			expect(parseTaskLine(raw)?.due).toBe('2026-12-20');
			expect(setDue(raw, day)).toBe(raw.replace('2026-12-20', day));
			expect(parseTaskLine(raw, true)?.due).toBeUndefined();
			expect(removeDue(raw, true)).toBe(raw);
		});
	it.each(['#工作 [[青禾]] 的会议', '✅ 2026-12-26 之前', '🔁 every week 之前', '（来源：[[纪要]]）之后', '![[附件]]', '#123'])(
		'后面有正文或不明确的字段 %s 时不排期', (suffix) => {
			const raw = '- [ ] 跟进 [[2026-12-20]] ' + suffix;
			expect(parseTaskLine(raw)?.due).toBeUndefined();
			expect(removeDue(raw)).toBe(raw);
		});
	it('句中有引用和句尾排期时，只处理句尾的同名链接', () => {
		const raw = '- [ ] 回顾 [[2026-12-20]] 的会议 [[2026-12-20]]';
		expect(setDue(raw, day)).toBe('- [ ] 回顾 [[2026-12-20]] 的会议 [[2026-12-22]]');
		expect(removeDue(raw)).toBe('- [ ] 回顾 [[2026-12-20]] 的会议');
	});
	it('去掉原实例标识前定位排期，不能把引用里的日期改成下一期', () => {
		const raw = '- [ ] 回顾 [[2026-12-20]] 🆔 abc 🔁 every day';
		expect(parseTaskLine(raw)?.due).toBeUndefined();
		expect(nextInstanceLine(raw, day)).toBe('- [ ] 回顾 [[2026-12-20]] 🔁 every day 📅 2026-12-22');
	});
	const cases = [
		{ text: '回顾 [[2026-12-20]] 的会议', word: '回顾' },
		{ text: '把 [[2026-12-18]] 的照片整理出来 #生活', word: '照片' },
		{ text: '在 [[2026-12-24]] 前交方案', word: '交方案' },
		{ text: '把 [[2026-12-18]] 的照片在 [[2026-12-24]] 前发出', word: '照片' },
		{ text: '交方案 [[2026-12-24]] #工作 [[青禾]]', word: '交方案', scheduled: '交方案', project: '青禾' },
		{ text: '[[2026-12-24]] 前交方案', word: '交方案', scheduled: '前交方案' },
		{ text: '交方案 [[日记/2026-12-24|周四]]', word: '交方案', scheduled: '交方案 周四' },
		{ text: '回顾 [[2026-12-20]] 的会议 📅 2026-12-25', word: '回顾', calendar: true },
	];
	it.each([HOME, daily].flatMap((path) => cases.map((sample) => ({ path, ...sample }))))(
		'$path · $text', async ({ path, text, word, scheduled, project, calendar }) => {
			vi.setSystemTime(new Date(day + 'T12:00:00'));
			const isDaily = path === daily;
			const wikiDue = !isDaily && scheduled;
			const due = calendar ? '2026-12-25' : wikiDue ? '2026-12-24' : undefined;
			const date = due ?? (isDaily ? day : undefined);
			const shown = wikiDue || text.split(' 📅')[0]!.split(' #')[0]!;
			const header = isDaily ? '## 待办\n' : HEADER;
			const line = '- [ ] ' + text;
			const original = header + line;
			const { plugin, contents } = await fixture({ [path]: original });
			plugin.settings.overdueSince = '2026-11-01';
			const { index, actions } = plugin;
			const current = () => (date ? index.tasksOn(date) : todayModel(plugin).inbox.items)[0]!;
			const task = current();
			expect(todayModel(plugin).overdue).toEqual([]);
			expect(task).toMatchObject({ date, due, path, links: project ? [project] : [], project: project ?? (isDaily ? undefined : '发版计划') });
			expect(taskParts(task, plugin.settings.categories).text).toBe(shown);
			const undo = async () => {
				await vi.mocked(showToast).mock.calls.at(-1)![1]!();
				expect([...contents]).toEqual([[path, original]]);
				await index.build();
				expect(current().raw).toBe(line);
			};
			for (const drag of [false, true]) {
				const target = '2026-12-29';
				expect(await (drag ? actions.rescheduleAt(current(), target, '09:00') : actions.reschedule(current(), target))).toBe(true);
				await index.build();
				const moved = due ? line.replace(due, target) : isDaily ? line : line + ' 📅 ' + target;
				const destination = isDaily && !due ? index.dailyPath(target) : path;
				const raw = drag ? moved.replace('[ ] ', '[ ] 09:00 ') : moved;
				expect(index.tasksOn(target)[0]).toMatchObject({ path: destination, raw });
				expect(contents.get(destination!)).toContain(raw);
				if (destination !== path) expect(contents.get(path)).not.toContain(line);
				await undo();
			}
			const beforeClear = vi.mocked(showToast).mock.calls.length;
			expect(await actions.clearDue(current())).toBe(true);
			if (due) {
				const cleared = line.replace(' 📅 2026-12-25', '').replace('[[2026-12-24]] ', '').replace(' [[日记/2026-12-24|周四]]', ' 周四');
				expect(contents.get(path)).toBe(header + cleared);
				await undo();
			} else {
				expect(contents.get(path)).toBe(original);
				expect(showToast).toHaveBeenCalledTimes(beforeClear);
			}
			const renamed = '重新' + word;
			expect(await actions.editTaskText(current(), editableTaskText(current()).replace(word, renamed))).toBe(true);
			expect(contents.get(path)).toBe(original.replace(word, renamed));
			await index.build();
			expect(current().due).toBe(due);
			await undo();
			expect(await actions.toggle(current())).toBe(true);
			expect(contents.get(path)).toBe(original.replace('[ ]', '[x]') + ' ✅ ' + day);
			await index.build();
			const done = date ? current() : index.inbox({ since: '', exclude: [], hidden: [] }, () => true).items[0]!;
			expect(await actions.toggle(done)).toBe(true);
			expect(contents.get(path)).toBe(original);
			await index.build();
			expect(await actions.setRepeat(current(), 'every day')).toBe(true);
			const undoRepeat = vi.mocked(showToast).mock.calls.at(-1)![1]!;
			await index.build();
			expect(await actions.toggle(current())).toBe(true);
			await index.build();
			const next = calendar ? '2026-12-26' : wikiDue ? '2026-12-25' : '2026-12-23';
			const repeat = line + ' 🔁 every day';
			expect(index.tasksOn(next)[0]?.raw).toBe(due ? repeat.replace(due, next) : isDaily ? repeat : repeat + ' 📅 ' + next);
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect(contents.get(path)).toBe(header + repeat);
			await undoRepeat();
			expect([...contents]).toEqual([[path, original]]);
			const html = render(TaskLine, { props: { plugin, task } }).body;
			const targets = [...shown.matchAll(/\[\[([^\]|]+)/g)].map((m) => m[1]);
			expect([...html.matchAll(/data-href="([^"]+)"/g)].map((m) => m[1])).toEqual(targets);
		});
});

/** 按小批注册写回矩阵，保留每组的独立内存文件与断言，失败时列出具体输入。 */
function matrix<T>(samples: T[], options: { timeout?: number } = {}) {
	return (name: string, verify: (sample: T) => Promise<void>) => {
		const batch = 32;
		for (let start = 0; start < samples.length; start += batch) {
			const end = Math.min(start + batch, samples.length);
			it(`${name}（${start + 1}–${end}）`, options, async () => {
				for (let i = start; i < end; i++) {
					vi.mocked(showToast).mockClear();
					const sample = samples[i]!;
					try {
						await verify(sample);
					} catch (error) {
						if (error instanceof Error) error.message = `第 ${i + 1} 组 ${JSON.stringify(sample)}\n${error.message}`;
						throw error;
					}
				}
			});
		}
	};
}

function trackedInput(value: string) {
	const node = Object.assign(new EventTarget(), { value, selectionStart: 0, selectionEnd: 0 });
	const tracker = taskInput();
	const action = tracker.track(node as HTMLInputElement);
	function edit(start: number, end: number, inserted = '', inputType = '', caret = inserted.length) {
		node.selectionStart = start;
		node.selectionEnd = end;
		node.dispatchEvent(Object.assign(new Event('beforeinput'), { inputType }));
		node.value = node.value.slice(0, start) + inserted + node.value.slice(end);
		node.selectionStart = node.selectionEnd = start + caret;
		node.dispatchEvent(Object.assign(new Event('input'), { inputType }));
	}
	function history(inputType: 'historyUndo' | 'historyRedo', text: string, start: number, end = start) {
		node.dispatchEvent(Object.assign(new Event('beforeinput'), { inputType }));
		node.value = text;
		node.selectionStart = start;
		node.selectionEnd = end;
		node.dispatchEvent(Object.assign(new Event('input'), { inputType }));
	}
	return { node, tracker, edit, history, destroy: () => action.destroy() };
}

describe('待办标题编辑的字符来源', () => {
	const original = '核对 V2@2026-12-26 交稿@2026-12-26 交稿 复核@2026-12-27 Build@2026-12-26 前确认';
	const shortened = original.slice(0, 19) + original.slice(33);
	it('合成中间或末尾的光标不改变选区外来源，确认、取消和撤销重做均以整次合成为准', () => {
		for (const left of [false, true]) for (const middle of [false, true]) {
			for (const [word, first, pinyin, result] of [['复核', 'q', 'queren', '确认'], ['前', 'h', 'hou', '后']] as const) {
				for (const commit of ['insertCompositionText', 'insertFromComposition', 'insertText', 'cancel']) {
					const { node, tracker, edit, history, destroy } = trackedInput(original);
					const start = left ? 5 : 19;
					edit(start, start + 14);
					const base = tracker.read(shortened)!;
					const at = shortened.indexOf(word), end = at + word.length;
					node.selectionStart = at;
					node.selectionEnd = end;
					if (commit !== 'insertFromComposition') node.dispatchEvent(new Event('compositionstart'));
					let right = end;
					for (const part of [first, pinyin, result]) {
						edit(at, right, part, 'insertCompositionText', middle ? 1 : part.length);
						expect(tracker.read(node.value)).toEqual(base.slice(0, at).concat(Array<number>(part.length).fill(-1), base.slice(end)));
						right = at + part.length;
					}
					const cancel = commit === 'cancel';
					edit(at, right, cancel ? word : result, cancel ? 'insertCompositionText' : commit, 1);
					node.dispatchEvent(new Event('compositionend'));
					const saved = node.value;
					const expected = cancel ? base : base.slice(0, at).concat(Array<number>(result.length).fill(-1), base.slice(end));
					expect(tracker.read(saved)).toEqual(expected);
					history('historyUndo', cancel ? original : shortened, at);
					expect(tracker.read(node.value)?.[5]).toBe(cancel ? 5 : base[5]);
					history('historyRedo', saved, at);
					expect(tracker.read(saved)).toEqual(expected);
					expect(setText('- [ ] ' + original, saved, tracker.read(saved))).toBe('- [ ] ' + (left ? saved.replace('V2', 'V2 ') : saved));
					destroy();
				}
			}
		}
	});

	it('普通替换按旧选区核对两端，光标可以在替换词中间', () => {
		const { node, tracker, edit } = trackedInput(original);
		edit(19, 33);
		const base = tracker.read(shortened)!;
		edit(20, 22, '再确认', 'insertReplacementText', 1);
		expect(tracker.read(node.value)).toEqual([...base.slice(0, 20), -1, -1, -1, ...base.slice(22)]);
	});

	it('撤销后改删另一处，重做、合并撤销和撤销到中间状态均按最后一次选区保存', () => {
		for (const left of [false, true]) {
			const { node, tracker, edit, history } = trackedInput(original);
			const start = left ? 5 : 19, other = left ? 19 : 5;
			const expected = left ? shortened.replace('V2', 'V2 ') : shortened;
			const verify = () => {
				expect(node.value).toBe(shortened);
				const origins = tracker.read(node.value);
				expect(origins?.[5]).toBe(other);
				expect(setText('- [ ] ' + original, node.value, origins)).toBe('- [ ] ' + expected);
			};
			edit(other, other + 14);
			history('historyUndo', original, other, other + 14);
			edit(start, start + 14);
			verify();
			history('historyUndo', original, start, start + 14);
			history('historyRedo', shortened, start);
			verify();
			const at = shortened.indexOf('前');
			edit(at, at + 1, '后');
			history('historyUndo', shortened, at, at + 1);
			verify();
			edit(0, 0, 'a');
			edit(1, 1, 'b');
			history('historyUndo', shortened, 0);
			verify();
			history('historyRedo', 'ab' + shortened, 2);
			expect(tracker.read(node.value)?.[7]).toBe(other);
		}
	});

	it('撤销到未知值、重做已截断的分支或编辑前后值不符时，不传猜测的来源', () => {
		const { node, tracker, edit, history } = trackedInput(original);
		edit(5, 19);
		history('historyUndo', original, 5, 19);
		edit(0, 2, '查阅');
		history('historyRedo', shortened, 19);
		expect(tracker.read(node.value)).toBeUndefined();
		history('historyUndo', original, 0, 2);
		expect(tracker.read(original)?.[5]).toBe(5);
		edit(19, 33);
		history('historyUndo', '新' + shortened, 1);
		expect(tracker.read(node.value)).toBeUndefined();
		history('historyUndo', original, 19, 33);
		node.value = '错' + original;
		edit(0, 1);
		expect(tracker.read(original)).toBeUndefined();
	});

	it('联想后撤销、重做或浏览器未改变文本时，保留之前删除的确切位置', () => {
		const { node, tracker, edit, history } = trackedInput(original);
		edit(19, 33);
		edit(0, 0, '[[项');
		const query = node.value;
		const accepted = '[[项目]]' + shortened;
		node.value = accepted;
		tracker.replace(accepted, 6, { value: query, start: 0, end: 3 });
		history('historyUndo', accepted, 6);
		expect(tracker.read(accepted)?.[11]).toBe(5);
		history('historyUndo', query, 0, 3);
		expect(tracker.read(query)?.[8]).toBe(5);
		history('historyRedo', accepted, 0, 6);
		expect(tracker.read(accepted)?.[11]).toBe(5);
		edit(6, 8, '查阅');
		expect(tracker.read(node.value)?.[11]).toBe(5);
	});

	it('按 UTF-16 保留选区外的下标，裁剪前后、连续改字和项目联想均可追踪', () => {
		const day = '@2026-12-26';
		const text = `📝 核对 V2${day} 交稿${day} 交稿 复核@2026-12-27 前确认`;
		const { node, tracker, edit, destroy } = trackedInput(text);
		const at = text.indexOf(day);
		edit(at, text.indexOf(day, at + 1));
		edit(0, 0, '  ');
		edit(node.value.length, node.value.length, ' [[项');
		node.value += '目]]  ';
		tracker.replace(node.value, node.value.length);
		const line = '- [ ] 09:00 ' + text + ' 🔁 every week ^ref';
		const expected = '- [ ] 09:00 ' + node.value.trim().replace(day, ' ' + day) + ' 🔁 every week ^ref';
		for (const input of [node.value, node.value.trim()]) {
			const origins = tracker.read(input)!;
			expect(origins[input.indexOf(day)]).toBe(text.indexOf(day, at + 1));
			expect(setText(line, input, origins)).toBe(expected);
		}
		destroy();
	});

	it('新输入和替换过数字的编号不继承原排期，即使替换前后的日期相同', () => {
		const text = '交稿@2026-12-26 复核@2026-12-27 前确认';
		const { node, tracker, edit } = trackedInput(text);
		edit(0, 2, 'V2');
		const save = () => setText('- [ ] ' + text, node.value, tracker.read(node.value));
		expect(save()).toBe('- [ ] V2 @2026-12-26 复核@2026-12-27 前确认');
		edit(12, 13, '6');
		expect(tracker.read(node.value)?.[12]).toBe(-1);
		expect(save()).toBe('- [ ] ' + node.value);
		edit(12, 13, '9');
		expect(save()).toBe('- [ ] V2@2026-12-29 复核@2026-12-27 前确认');
		edit(0, 0, 'Build@2026-12-27 ');
		expect(save()).toBe('- [ ] ' + node.value);
	});

	it('删左再补同词与只删日期结果相同，优先采用有效来源', () => {
		const { node, tracker, edit } = trackedInput(original);
		edit(5, 19);
		edit(16, 16, ' 交稿');
		const input = original.slice(0, 19) + original.slice(30);
		expect(node.value).toBe(input);
		const origins = tracker.read(input)!;
		expect(origins[5]).toBe(19);
		expect(setText('- [ ] ' + original, input, origins)).toBe('- [ ] ' + input.replace('V2', 'V2 '));
		expect(setText('- [ ] ' + original, input, origins.slice(1))).toBe('- [ ] ' + input);
		expect(setText('- [ ] ' + original, input)).toBe('- [ ] ' + input);
	});

	it('没有 beforeinput 时用光标定位，无法核对的选区与错位映射回退到纯文本规则', () => {
		const text = '核对 V2@2026-12-26 交稿@2026-12-26 交稿 复核@2026-12-27 前确认';
		const { node, tracker } = trackedInput(text);
		node.value = text.slice(0, 19) + text.slice(33);
		node.selectionStart = 19;
		node.dispatchEvent(new Event('input'));
		const input = node.value;
		const origins = tracker.read(input)!;
		expect(setText('- [ ] ' + text, input, origins)).toBe('- [ ] ' + input);
		const fallback = '- [ ] ' + input.replace('V2', 'V2 ');
		expect(setText('- [ ] ' + text, input, origins.slice(1))).toBe(fallback);
		expect(setText('- [ ] ' + text, input, origins.map(() => 0))).toBe(fallback);
		tracker.replace(input + '尾', 0);
		expect(tracker.read(input)).toBeUndefined();
	});
});

describe('待办的行内日期和项目', () => {
	it.each(['![[2026-12-25]]', '![[日记/2026-12-25|周四]]', '![[2026-12-25.png]]', '![[附件]]'])(
		'改标题后 %s 保持完整，继承所在项目并留在收集箱', async (embed) => {
			const source = HEADER.replace('type: 项目', 'type: 项目\nproject: 业务名') + '- [ ] 收集 ' + embed;
			const { plugin, contents } = await fixture({ [HOME]: source, '附件.md': HEADER });
			const task = todayModel(plugin).inbox.items[0]!;
			expect(task).toMatchObject({ display: '收集 ' + embed, project: '业务名', links: [] });
			expect(plugin.projects.ofTask(task)?.path).toBe(HOME);
			const edited = editableTaskText(task).replace('收集', '整理');
			expect(await plugin.actions.editTaskText(task, edited)).toBe(true);
			expect(contents.get(HOME)).toBe(source.replace('收集', '整理'));
			await plugin.index.build();
			const [updated] = todoModel(plugin, 'month', TODAY).inbox;
			expect(updated).toMatchObject({ project: '业务名', links: [], due: undefined });
			expect(plugin.projects.allOfTask(updated!).map((p) => p.path)).toEqual([HOME]);
			expect(setText('- [ ] 收集 ' + embed, '整理')).toBe('- [ ] 整理 ' + embed);
		});

	it('嵌入与同名日期双链分别保留，只有真正的日期参与改期和清除', () => {
		const line = '- [ ] 收集 ![[2026-12-25]] [[2026-12-25]]';
		const edited = setText(line, editableTaskText(parseTaskLine(line)!).replace('收集', '整理'))!;
		expect(edited).toBe('- [ ] 整理 ![[2026-12-25]] [[2026-12-25]]');
		expect(setDue(edited, '2026-12-29')).toBe('- [ ] 整理 ![[2026-12-25]] [[2026-12-29]]');
		expect(removeDue(edited)).toBe('- [ ] 整理 ![[2026-12-25]]');
	});

	it.each([
		['交稿', '@2026-12-26@2026-12-27'],
		['交稿', '[[2026-12-25|V2]]@2026-12-26@2026-12-27'],
		['交稿', '@2026-12-26[[甲]]'],
		['交稿 https://example.org/@2026-12-26', '@2026-12-26'],
		['交稿 <https://example.org/@2026-12-26>', '@2026-12-26'],
		['交稿 a@2026-12-26.com', '@2026-12-26'],
	])('改标题时保留 %s 后面的排期和链接 %s，不和正文中的同名日期混淆', (title, fields) => {
		const line = `- [ ] ${title} ${fields} 🔁 every week ^ref`;
		const edit = editableTaskText(parseTaskLine(line)!);
		expect(edit).toBe(title);
		const updated = setText(line, edit.replace('交稿', 'Draft'))!;
		expect(updated).toBe(line.replace('交稿', 'Draft'));
		expect(parseTaskLine(updated)?.due).toBe('2026-12-26');
	});

	it.each(['@2026-12-26', '@2026-12-26@2026-12-27', '@2026-12-26'.repeat(3)])(
		'只分开原位 %s 的左边界，保留同名邮箱、网址、代码和行尾项目', (dates) => {
			const title = '核对 a@2026-12-26.com www.example.org/' + dates + ' `' + dates + '` 交稿' + dates + ' 前确认';
			const line = '- [ ] 09:00 ' + title + ' [[甲]] 🔁 every week ^ref';
			const input = editableTaskText(parseTaskLine(line)!).replace('交稿', 'V2');
			const updated = setText(line, input)!;
			expect(updated).toBe(line.replace('交稿', 'V2 '));
			expect(removeDue(updated)).toBe(line.replace('交稿' + dates, 'V2'));
			expect(setText(updated, editableTaskText(parseTaskLine(updated)!))).toBe(updated);
		});

	it('可见日期确已从输入中删去时只补一个生效字段，不把同名邮箱和网址当成原排期', () => {
		const line = '- [ ] 交稿@2026-12-26@2026-12-27 前确认 🔁 every week ^ref';
		const text = 'Draft a@2026-12-26.com https://example.org/@2026-12-26 前确认';
		expect(setText(line, text)).toBe(`- [ ] ${text} @2026-12-26 🔁 every week ^ref`);
		expect(setText('- [ ] 交稿@2026-12-26 前确认', 'a@2026-12-26.com')).toBe('- [ ] a@2026-12-26.com @2026-12-26');
		expect(setText('- [ ] V2@2026-12-26 交稿@2026-12-26 前确认', 'V2@2026-12-26 初稿')).toBe('- [ ] V2@2026-12-26 初稿 @2026-12-26');
	});

	it('编辑框只有日期时，在原日期前写英文也不追加第二份', () => {
		const line = '- [ ] @2026-12-26@2026-12-27 🔁 every week';
		const input = 'Draft' + editableTaskText(parseTaskLine(line)!);
		expect(setText(line, input)).toBe('- [ ] Draft @2026-12-26@2026-12-27 🔁 every week');
	});

	it('同日隐藏日期和项目按原间隔与次数保留，删完可见排期后只使用仍在的尾部日期', () => {
		const hidden = '  @2026-12-24@2026-12-24\t[[甲]] [[甲]] 🔁 every week ^ref';
		const title = '交稿@2026-12-24 前确认';
		const line = '- [ ] ' + title + hidden;
		expect(setText(line, title.replace('前', '后'))).toBe(line.replace('前', '后'));
		expect(setText(line.replace('交稿@2026-12-24', '交稿@2026-12-26'), '交稿 后确认')).toBe('- [ ] 交稿 后确认' + hidden);
		expect(setText('- [ ] 交稿@2026-12-26 前确认@2026-12-24', '交稿@2026-12-24 后确认'))
			.toBe('- [ ] 交稿@2026-12-24 后确认@2026-12-24');
	});

	it('删去编号后前缀与日期后缀有重叠，仍能保住整串原位排期', () => {
		const line = '- [ ] 核对 V2@2026-12-24 交稿@2026-12-26@2026-12-27 前确认';
		const input = editableTaskText(parseTaskLine(line)!).replace('V2@2026-12-24 交稿', 'V2');
		const edited = setText(line, input)!;
		expect(edited).toBe('- [ ] 核对 V2 @2026-12-26@2026-12-27 前确认');
		expect(removeDue(edited)).toBe('- [ ] 核对 V2 前确认');
	});

	it('保留未改动的前缀日期，增删同名编号不改变后缀日期的身份', () => {
		const line = '- [ ] 定稿@2026-12-25 交稿@2026-12-26 前确认';
		const input = editableTaskText(parseTaskLine(line)!).replace('交稿', 'V2@2026-12-26 Draft');
		const edited = setText(line, input)!;
		expect(edited).toBe('- [ ] 定稿@2026-12-25 V2@2026-12-26 Draft @2026-12-26 前确认');
		expect(removeDue(edited)).toBe('- [ ] 定稿 V2@2026-12-26 Draft 前确认');
	});

	it('已转义的 @ 日期不占用同日排期的位置', () => {
		const original = '- [ ] 交稿@2026-12-26 前确认';
		const input = 'Draft@2026-12-26 \\@2026-12-26 后确认';
		const saved = setText(original, input)!;
		expect(saved).toBe('- [ ] Draft @2026-12-26 \\@2026-12-26 后确认');
		expect(removeDue(saved)).toBe('- [ ] Draft \\@2026-12-26 后确认');
	});

	it('后缀从相同数字开始时，前一处排期的末位和编号的末位不能互换', () => {
		const line = '- [ ] 交稿@2026-12-26@2026-12-27 前确认';
		const edited = setText(line, 'Draft@2026-12-26 Review@2026-12-27 V6@2026-12-27 前确认')!;
		expect(edited).toBe('- [ ] Draft @2026-12-26 Review @2026-12-27 V6@2026-12-27 前确认');
		expect(removeDue(edited)).toBe('- [ ] Draft Review V6@2026-12-27 前确认');
	});

	it('共同前缀末尾在原编号里还有数字时，编辑后的完整日期仍参与配对', () => {
		const line = '- [ ] 核对 V2@2026-12-261 交稿@2026-12-26 前确认';
		const edited = setText(line, '核对 V2@2026-12-26 后确认')!;
		expect(edited).toBe('- [ ] 核对 V2 @2026-12-26 后确认');
		expect(removeDue(edited)).toBe('- [ ] 核对 V2 后确认');
	});

	it.each(['V2', 'Build', 'v_7'])('原编号 %s 没有同日排期时，改字不拆开编号', (code) => {
		const title = '核对 ' + code + '@2026-12-26 ';
		const line = '- [ ] ' + title + '交稿';
		expect(setText(line, title + 'Draft')).toBe(line.replace('交稿', 'Draft'));
		expect(setText(line + '@2026-12-27 前确认', title + 'Draft@2026-12-27 前确认'))
			.toBe('- [ ] ' + title + 'Draft @2026-12-27 前确认');
	});

	it.each([1, 2, 3, 32])('多个相同编号和 %i 个同日排期按原序配对，保留多出的编号', (n) => {
		const day = '@2026-12-26';
		const dates = day.repeat(n);
		for (const code of ['V2', 'Draft']) {
			const kept = `${code}${day} ${code}`;
			for (const sequence of [dates, Array<string>(n).fill(day).join(' 复核')]) {
				const line = `- [ ] ${kept}${day} 交稿${sequence} 前确认`;
				const edited = setText(line, `${kept}${dates} 后确认`)!;
				expect(edited).toBe(`- [ ] ${kept} ${dates} 后确认`);
				expect(removeDue(edited)).toBe(`- [ ] ${kept} 后确认`);
				const changed = setText(line, `${kept}${day} Review${dates} 后确认`)!;
				expect(removeDue(changed)).toBe(`- [ ] ${kept}${day} Review 后确认`);
			}
		}
	});

	it('同日编号和连续排期从 256 增到 1024 个，改字只分隔首个排期，耗时不超过 8 倍', () => {
		const day = '@2026-12-26';
		function sample(count: number) {
			const title = ('V2' + day + ' ').repeat(count) + '交稿' + day.repeat(count) + ' 前确认';
			const line = '- [ ] ' + title;
			const input = title.replace('交稿', 'Draft');
			const expected = line.replace('交稿', 'Draft ');
			const times: number[] = [];
			return {
				measure() {
					const start = performance.now();
					const edited = setText(line, input);
					const elapsed = performance.now() - start;
					expect(edited).toBe(expected);
					times.push(elapsed);
				},
				median() {
					const middle = times.slice(2).sort((a, b) => a - b)[2];
					if (middle === undefined) throw new Error('缺少改字耗时样本');
					return middle;
				},
			};
		}
		// 两组交替测，分别去掉前两次热身。输入变成四倍，平方级算法会慢到约十六倍。
		const small = sample(256), large = sample(1024);
		for (let i = 0; i < 7; i++) {
			small.measure();
			large.measure();
		}
		const ms = large.median();
		expect(ms).toBeLessThanOrEqual(8 * small.median());
		expect(ms).toBeLessThan(1000);
	});

	it.each([3, 1024])('行首增删编号并改行尾时，%i 个同日排期仍在原编号之后', (n) => {
		const day = '@2026-12-26', code = 'V2' + day + ' ', dates = day.repeat(n);
		const line = `- [ ] 核对 ${code.repeat(n)}交稿${dates} 前确认`;
		for (const codes of [code.repeat(n - 1), 'Build' + day + ' ' + code.repeat(n)]) {
			const input = `查阅 ${codes}V2${dates} 再检查`;
			expect(setText(line, input)).toBe(`- [ ] 查阅 ${codes}V2 ${dates} 再检查`);
		}
	});

	it.each([254, 255, 256, 1023, 4096])('保留 %i 个同日编号，增删另外 255 个编号都只分隔改过的词', (n) => {
		const day = '@2026-12-26', prefix = ('V1' + day + ' ').repeat(n), extra = ('V2' + day + ' ').repeat(255);
		for (const add of [true, false]) {
			const line = `- [ ] 核对 ${prefix}交稿${day} ${add ? '' : extra}前确认`;
			const input = `查阅 ${prefix}${add ? extra : ''}Draft${day} 后确认`;
			expect(setText(line, input)).toBe('- [ ] ' + input.replace('Draft', 'Draft '));
		}
	});

	it.each(['前确认', '后确认'])('删除编号日期后，余下排期与行尾「%s」前的编号不能互换', (tail) => {
		const day = '@2026-12-26';
		const line = `- [ ] 核对 V1${day} V2${day} 交稿${day} 交付@2026-12-27 V3${day} 前确认`;
		const input = `核对 V1${day} V2${day} 交付@2026-12-27 V3${day} ${tail}`;
		const saved = setText(line, input)!;
		expect(saved).toBe('- [ ] ' + input.replace('V2', 'V2 '));
		expect(removeDue(saved)).toBe(`- [ ] 核对 V1${day} V2 交付 V3${day} ${tail}`);
	});

	it.each(['V2', 'v_7', 'Draft', 'Build'])('插入 %s 后同时改动两处排期前的词，只恢复缺少的分隔', (name) => {
		const day = '@2026-12-26';
		const line = `- [ ] 核对 交稿${day} 复核${day} 前确认`;
		for (const first of ['交稿', 'Draft']) {
			for (const second of ['复核', 'Review']) {
				const input = `核对 ${name}${day} ${first}${day} ${second}${day} 后确认`;
				const saved = setText(line, input)!;
				const field = (word: string) => word + (/^[A-Z]/.test(word) ? ' ' : '') + day;
				expect(saved).toBe(`- [ ] 核对 ${name}${day} ${field(first)} ${field(second)} 后确认`);
				expect(removeDue(saved)).toBe(`- [ ] 核对 ${name}${day} ${first} ${second} 后确认`);
			}
		}
	});

	it.each(['', ' 复核'])('同日排期之间有无「%s」时，保留两侧编号并按整串排期决定分隔', (middle) => {
		const day = '@2026-12-26';
		for (const second of [day, '@2026-12-27']) {
			const dates = `交稿${day}${middle}${second}`;
			for (const ending of ['前确认', '后确认']) {
				for (const between of ['', ' Review']) {
					const input = `Draft${day}${between}${second} V2${second} ${ending}`;
					const line = '- [ ] ' + dates + ' 前确认';
					const saved = setText(line, input)!;
					expect(saved).toBe('- [ ] ' + input.replace('Draft', 'Draft ').replace('Review', 'Review '));
					expect(removeDue(saved)).toBe(`- [ ] Draft${between} V2${second} ${ending}`);
				}
				const original = `- [ ] V2${day} ${dates} V3${second} 前确认`;
				const saved = setText(original, `V2${day}${second} V3${second} ${ending}`)!;
				expect(saved).toBe(`- [ ] V2 ${day}${second} V3${second} ${ending}`);
				expect(removeDue(saved)).toBe(`- [ ] V2 V3${second} ${ending}`);
			}
		}
	});

	it('同时修改日期两边的文字时，分开各段可见排期，保留原有的邮箱和英文编号', () => {
		const prefix = 'a@2026-12-26.com V2@2026-12-26 ';
		const line = '- [ ] ' + prefix + '交稿@2026-12-26@2026-12-27 复查@2026-12-28 前确认';
		const edit = editableTaskText(parseTaskLine(line)!).replace('交稿', 'Draft').replace('复查', 'Review').replace('前确认', '后确认');
		const edited = setText(line, edit)!;
		expect(edited).toBe('- [ ] ' + prefix + 'Draft @2026-12-26@2026-12-27 Review @2026-12-28 后确认');
		expect(removeDue(edited)).toBe('- [ ] ' + prefix + 'Draft Review 后确认');
	});

	it('按原位顺序区分重复排期、保留的编号与新加入的受保护文字', () => {
		const date = '@2026-12-26';
		const protectedText = `a${date}.com https://example.org/${date} \`${date}\` [图](附件/${date})`;
		const line = `- [ ] 交稿${date} 编号 V2${date} 复核${date} 前确认`;
		const input = `${protectedText} Draft${date} 编号 V2${date} Review${date} 后确认`;
		const edited = setText(line, input)!;
		expect(edited).toBe(`- [ ] ${protectedText} Draft ${date} 编号 V2${date} Review ${date} 后确认`);
		expect(removeDue(edited)).toBe(`- [ ] ${protectedText} Draft 编号 V2${date} Review 后确认`);
	});

	it('同日排期中已经有分隔的也占原位置，连续日期仅在整串前补空格', () => {
		const dates = '@2026-12-26@2026-12-27';
		const line = `- [ ] 交稿${dates} 复核${dates} 前确认`;
		expect(setText(line, `Draft ${dates} Review${dates} 后确认`)).toBe(`- [ ] Draft ${dates} Review ${dates} 后确认`);
		expect(setText(line, `Draft${dates} Review ${dates} 后确认`)).toBe(`- [ ] Draft ${dates} Review ${dates} 后确认`);
	});

	it.each(['交付', '交稿材料'])('保留「%s」后的排期时，新增的行尾排期不能替代开头粘连的日期', (word) => {
		const line = `- [ ] 核对 V2@2026-12-26 交稿@2026-12-26 ${word}@2026-12-27 Build@2026-12-26 前确认`;
		const input = `查阅 V2@2026-12-26 ${word}@2026-12-27 Build@2026-12-26 后确认 @2026-12-30 再核对`;
		const saved = setText(line, input)!;
		expect(saved).toBe('- [ ] ' + input.replace('V2', 'V2 '));
		expect(removeDue(saved)).toBe(`- [ ] 查阅 V2 ${word} Build@2026-12-26 后确认 再核对`);
	});

	it.each(['核对', '查阅'])('行首为「%s」时保留间隔正文，只删中间排期也不拆左右编号', (head) => {
		const line = '- [ ] 核对 V2@2026-12-26 交稿@2026-12-26 Build@2026-12-26 前确认';
		const input = `${head} V2@2026-12-26 交稿 Build@2026-12-26 后确认`;
		expect(setText(line, input)).toBe(`- [ ] ${input} @2026-12-26`);
		const changed = input.replace('交稿', '交稿@2026-12-24');
		const saved = setText(line, changed)!;
		expect(saved).toBe('- [ ] ' + changed);
		expect(setDue(saved, '2026-12-29')).toBe('- [ ] ' + changed.replace('12-24', '12-29'));
		expect(nextInstanceLine(saved, '2026-12-31')).toBe('- [ ] ' + changed.replace('12-24', '12-31'));
		expect(removeDue(saved)).toBe('- [ ] ' + input);
	});

	it.each([
		['编号 V2@2026-12-26 交稿', '编号 V2@2026-12-26 V2'],
		['交稿', 'V2@2026-12-26 Draft'],
		['V2@2026-12-26 交稿', 'Draft'],
	])('日期后也有改动时按保留的上下文区分 %s 和 %s 的同名编号', (before, after) => {
		const line = `- [ ] ${before}@2026-12-26 前确认`;
		const edited = setText(line, `${after}@2026-12-26 前确认 a@2026-12-26.com`)!;
		expect(edited).toBe(`- [ ] ${after} @2026-12-26 前确认 a@2026-12-26.com`);
		expect(removeDue(edited)).toBe(`- [ ] ${after} 前确认 a@2026-12-26.com`);
	});

	it.each([
		['[[2026-12-25]]', '提交审核'],
		['[[日记/2026-12-25]]', '提交审核'],
		['[[2026/12/2026-12-25]]', '提交审核'],
		['[[2026-12-25|节点]]', '提交审核 节点'],
		['[[日记/2026-12-25|平安夜节点]]', '提交审核 平安夜节点'],
	])('%s 继承所在项目，日期不进入项目链接或标题', async (link, display) => {
		const { plugin } = await fixture({ [HOME]: HEADER + '- [ ] 提交审核 ' + link });
		const [task] = plugin.index.tasksOn('2026-12-25');
		expect(task).toMatchObject({ date: '2026-12-25', project: '发版计划', display, links: [] });
		expect(plugin.projects.ofTask(task!)?.path).toBe(HOME);
		expect(plugin.projects.allOfTask(task!).map((p) => p.path)).toEqual([HOME]);
	});

	it.each(['2026-02-29', '2026-99-01', '2026-13-40', '2026-04-31', '2026年度规划', '2026-12-25 会议'])('%s 仍按普通链接处理', (target) => {
		const task = parseTaskLine(`- [ ] 跟进 [[项目/${target}]]`)!;
		expect(task.due).toBeUndefined();
		expect(task.project).toBe(target);
		expect(task.links).toEqual(['项目/' + target]);
	});

	it('只用目标文件名，日期与项目双链互不占位，别名和项目名重合也不会错认', async () => {
		const { plugin } = await fixture({
			[HOME]: HEADER,
			'其他.md': '---\ntype: 项目\naliases: ["2028-02-29"]\n---\n',
			[DAILY]: '- [ ] 复查 [[日记/2028-02-29|其他]] 结果 [[发版计划]]\n- [ ] 排期 [[2028-02-29]]',
		});
		const [review, plan] = plugin.index.tasksOn('2026-12-28');
		expect(review).toMatchObject({ display: '复查 [[日记/2028-02-29|其他]] 结果', project: '发版计划', links: ['发版计划'] });
		expect(plan).toMatchObject({ display: '排期 [[2028-02-29]]', links: [], due: undefined });
		expect(plugin.index.tasksOn('2028-02-29')).toEqual([]);
		expect(plan?.project).toBeUndefined();
		expect(plugin.projects.ofTask(plan!)).toBeUndefined();
		expect(plugin.projects.allOfTask(plan!)).toEqual([]);
		expect(parseTaskLine('- [ ] 约 [[发版计划|2026-12-25]]')!.due).toBeUndefined();
	});

	it('输入合法日期不会联想到新建项目，只有双链的标题也不会回退到原始日期', () => {
		expect(projectLinkSuggestions([], [], '日记/2026-12-25|节点')).toEqual([]);
		expect(extractPendingNewProjects('[[2026-12-25]] [[2026年度规划]]', ['2026-12-25', '2026年度规划'])).toEqual(['2026年度规划']);
		expect(taskParts(parseTaskLine('- [ ] [[2026-12-25]]')!, []).text).toBe('');
		expect(taskParts(parseTaskLine('- [ ] [[发版计划]] [[2026-12-25]]')!, []).text).toBe('发版计划');
	});

	it.each(['2026-12-25', ' 2028-02-29 ', '日记/2026-12-25.md', '2026-12-25|节点', '2026-12-25?',
		'项目/2026-12-25?.md', '项目\\2028-02-29.md', '项目/2026-12-25?.md#章节|节点'])(
		'项目选择、联想和直接写入都拒绝日期目标 %s', async (name) => {
			const { plugin, contents } = await fixture({ [DAILY]: '- [ ] 交稿' });
			const task = plugin.index.tasksOn('2026-12-28')[0]!;
			expect(projectChoices([], name)).toEqual([]);
			expect(new ProjectPicker(plugin, vi.fn()).getSuggestions(name)).toEqual([]);
			expect(new ProjectSwitchModal(plugin).getSuggestions(name)).toEqual([]);
			expect(projectLinkSuggestions([], [], name)).toEqual([]);
			expect(await plugin.actions.setTaskProject(task, name, () => false, true)).toBe(false);
			expect(await plugin.actions.addTask(TODAY, '交稿', { project: { name, create: true } })).toBe(false);
			expect(await plugin.actions.createProject(name)).toBeNull();
			expect([...contents]).toEqual([[DAILY, '- [ ] 交稿']]);
			expect(showToast).not.toHaveBeenCalled();
		});

	it.each([
		'#业务名', '业务名?', '业务名?.md', '业务名.MD', '业务别名?', '业务别名?.Md', 'alias.md', 'Alias', '待定?',
	])('原名或清理后的 %s 指向日期文件，选择、联想、归属和新建待办都拒绝', async (name) => {
		const files = {
			'项目/2026-12-25.md': HEADER.replace('type: 项目', 'type: 项目\nproject: 业务名\naliases: ["业务别名", "Alias", "待定?"]'),
			[DAILY]: '- [ ] 交稿',
		};
		const { plugin, contents } = await fixture(files);
		const task = plugin.index.tasksOn('2026-12-28')[0]!;
		expect.soft(new ProjectPicker(plugin, vi.fn()).getSuggestions(name)).toEqual([]);
		expect.soft(projectLinkSuggestions(plugin.projects.list(), [], name)).toEqual([]);
		expect.soft(await plugin.actions.setTaskProject(task, name, () => false, true)).toBe(false);
		expect.soft(await plugin.actions.addTask(TODAY, '交稿', { project: { name, create: true } })).toBe(false);
		expect.soft([...contents]).toEqual(Object.entries(files));
		expect(showToast).not.toHaveBeenCalled();
	});

	it('已有日期文件仍可查看，不能通过项目名把它写成排期，普通项目照常归属', async () => {
		const path = '项目/2026-12-25.md';
		const before = '- [ ] 交稿 ![[附件]] `[[附件]]` [图](目录/[[附件]]) [[2026-12-26]]';
		const { plugin, contents } = await fixture({ [path]: HEADER.replace('type: 项目', 'type: 项目\nproject: 业务名'),
			[DAILY]: before, '项目/附件.md': HEADER });
		const picker = new ProjectPicker(plugin, vi.fn());
		expect(picker.getSuggestions('业务名')).toEqual([]);
		expect(projectLinkSuggestions(plugin.projects.list(), [], '业务名')).toEqual([]);
		expect(new ProjectSwitchModal(plugin).getSuggestions('业务名')).toMatchObject([{ project: { path }, create: false }]);
		const task = plugin.index.tasksOn('2026-12-28')[0]!;
		const isProject = (name: string) => !!plugin.projects.resolve(name);
		expect(await plugin.actions.setTaskProject(task, '业务名', isProject)).toBe(false);
		expect(await plugin.actions.addProjectTask(path, TODAY, '交稿')).toBe(false);
		expect(contents.get(DAILY)).toBe(before);
		expect(picker.getSuggestions('2026年度规划')).toEqual([{ name: '2026年度规划', create: true }]);
		expect(await plugin.actions.setTaskProject(task, '2026年度规划', isProject, true)).toBe(true);
		expect(contents.get(DAILY)).toBe(before + ' [[项目/2026年度规划|2026年度规划]]');
		await plugin.index.build();
		expect(plugin.projects.allOfTask(plugin.index.tasksOn('2026-12-28')[0]!).map((p) => p.name)).toEqual(['2026年度规划']);
	});

	it('连续两次归到路径含 www. 的项目，重建索引后仍只有一个链接，一次撤销还原', async () => {
		const website = '项目/www.example.org.md';
		const original = '- [ ] 核对 📅 2026-12-25';
		const linked = '- [ ] 核对 [[项目/www.example.org|网站]] 📅 2026-12-25';
		const { plugin, contents } = await fixture({
			[website]: '---\ntype: 项目\nproject: 网站\n---\n', [DAILY]: original,
		});
		const current = () => plugin.index.tasksOn('2026-12-25')[0]!;
		const assign = async () => {
			expect(await plugin.actions.setTaskProject(current(), '网站', (name) => !!plugin.projects.resolve(name))).toBe(true);
			await plugin.index.build();
			expect(contents.get(DAILY)).toBe(linked);
			expect(current().links).toEqual(['项目/www.example.org']);
			expect(plugin.projects.ofTask(current())?.path).toBe(website);
		};
		await assign();
		await assign();
		expect(showToast).toHaveBeenCalledTimes(1);
		await vi.mocked(showToast).mock.calls[0]![1]!();
		expect(contents.get(DAILY)).toBe(original);
	});

	it('最终链接文字变成日期时，联想不插入，归属和添加待办在事务内拒绝并回滚', async () => {
		const files = { [HOME]: HEADER, [DAILY]: '- [ ] 交稿' };
		const { plugin, contents, fileToLinktext } = await fixture(files);
		const target = '项目/2026-12-25.md';
		const choice = projectLinkSuggestions(plugin.projects.list(), [], '发版计划')[0]!;
		const query = '[[发版';
		expect.soft(applyLinkSuggestion(query, { start: 0, end: 4, query: '发版' }, choice, target).value).toBe(query);
		fileToLinktext.mockReturnValue(target);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const task = plugin.index.tasksOn('2026-12-28')[0]!;
		expect.soft(await plugin.actions.setTaskProject(task, '发版计划', () => false)).toBe(false);
		expect.soft(await plugin.actions.addTask(TODAY, '交稿', { project: { name: '新项目', create: true } })).toBe(false);
		expect.soft(await plugin.actions.addProjectTask(HOME, TODAY, '交稿')).toBe(false);
		expect.soft([...contents]).toEqual(Object.entries(files));
		expect(vi.mocked(showToast).mock.calls.map(([message]) => message)).toEqual(Array(3).fill(expect.stringContaining('项目名不能是日期')));
	});

	it('日记里 📅 优先于 @，没有显式日期时继承日记日期，所有日期链接都保留', async () => {
		const { plugin } = await fixture({ [DAILY]: [
			'- [ ] 甲 [[2026-12-25]] @2026-12-26 📅 2026-12-27',
			'- [ ] 乙 [[2026-12-25]] @2026-12-26',
			'- [ ] 丙 [[2026-12-25]]',
			'- [ ] 丁',
		].join('\n') });
		const titles = (day: string) => plugin.index.tasksOn('2026-12-' + day).map((t) => t.display);
		expect(titles('27')).toEqual(['甲 [[2026-12-25]]']);
		expect(titles('26')).toEqual(['乙 [[2026-12-25]]']);
		expect(titles('25')).toEqual([]);
		expect(titles('28')).toEqual(['丙 [[2026-12-25]]', '丁']);
	});

	it('来源、注释、行内代码、普通链接别名和邮箱不会设置日期，也不会被改写', () => {
		const line = '- [ ] `[[2026-12-25]]` a@2026-12-25.com [[A|@2026-12-25]] (来源: [[2026-12-25]]) <!-- [[2026-12-25]] -->';
		expect(parseTaskLine(line)?.due).toBeUndefined();
		expect(removeDue(line)).toBe(line);
		const actual = line.replace('a@', '[[2026-12-25]] a@');
		expect(parseTaskLine(actual)?.due).toBeUndefined();
		expect(setDue(actual, '2026-12-28')).toBe(actual.replace('<!--', '📅 2026-12-28 <!--'));
	});
});

describe('沿用原日期写法，在原行改期、去掉日期和撤销', () => {
	const suffixes = [...'.,;:!?', '![[附件]]', '![图](附件.png)'];
	const icons = [...'⏳🛫✅❌➕⏫🔼🔽🔺⏬🆔⛔🏁👤📅🔁'];
	const addresses = ['@2026-12-26', '@2026-12-26@2026-12-27'].flatMap((suffix) => {
		const url = 'https://example.org/' + suffix;
		return [url, `<${url}>`, `[账号](${url})`, '`' + url + '`',
			'www.example.org/' + suffix, `<ftp://example.org/${suffix}>`, 'obsidian://open?file=' + suffix];
	});
	const urlPaths = [
		'_https://example.org/@2026-12-26_', '__http://example.org/@2026-12-26__',
		'_www.example.org/@2026-12-26_', '*ftp://example.org/@2026-12-26*', '**obsidian://open?file=@2026-12-26**',
		'https://example.org/?tag[]=@2026-12-26', 'https://example.org/?filter[user]=@2026-12-26',
		'https://example.org/文档（附件）/@2026-12-26', 'https://example.org/[草图]/@2026-12-26',
		...icons.map((icon) => `https://example.org/${icon}/@2026-12-26`),
		...['.pdf', '?download=1', '&lang=zh', '#page=1', '-v2.pdf', '_final.png', '%20file.png', '+backup.zip']
			.map((suffix) => 'https://example.org/📅2026-12-26' + suffix),
		...['?day=', '&day=', '#', '_backup/'].map((part) => `https://example.org/⏳2026-12-24${part}@2026-12-26`),
		'https://example.org/?file=📅2026-12-26&lang=zh',
		...['https://example.org/', 'http://example.org/', 'ftp://example.org/', 'obsidian://open?file=']
			.map((url) => '链接:' + url + '@2026-12-26'),
	];
	const neighbors = [
		'(https://example.org/)[附件 1](附件/@2026-12-26.png)',
		'https://example.org/<!-- @2026-12-26 -->',
		'https://example.org/，`示例 @2026-12-26`',
		'https://example.org/（[校验](<附件/说明 @2026-12-26.png>)）',
	];

	const chains = [
		'📅2026-12-26', '📅2026-12-26📅2026-12-27', '📅2026-12-26.📅2026-12-27',
		'📅2026-12-26@2026-12-27', '⏳2026-12-24.📅2026-12-26', '@2026-12-26.📅2026-12-27',
		'📅2026-12-26📅2026-12-27📅2026-12-28', '📅2026-12-26.📅2026-12-27.📅2026-12-28',
		'⏳2026-12-24📅2026-12-26@2026-12-27', '🛫2026-12-24.➕2026-12-26.📅2026-12-27',
		'✅2026-12-24@2026-12-26❌2026-12-27',
	];
	const filenames = chains.flatMap((chain) => [
		...['.pdf', '.png', '.zip', '.pdf?download=1', '.png#page=1', '?download=1', '&lang=zh', '#page=1',
			'-v2.pdf', '_final.png', '%20file', '+backup', '/subpath'].map((suffix) => chain + suffix),
		'?file=' + chain, '?file=' + chain + '&lang=zh', '?tag=x&day=' + chain,
	]);
	const a = '📅2026-12-26', b = '📅2026-12-27', c = '📅2026-12-28', d = '@2026-12-27';
	for (const prefix of ['#file=', 'doc?download=1#attachment=', '#ref=']) {
		for (const value of [a + b, a + '.' + b, a + '.' + b + '.' + c, a + d + b, (a + '.' + d).repeat(4), a.repeat(16)]) {
			filenames.push(prefix + value);
		}
	}
	// 查询、片段首参及后续参数里的斜杠与编码斜杠等价，单个或连续的日期都是值。
	const iconKeys = [...'📅⏳🛫➕✅❌'].flatMap((icon) => [`filter[${icon}]`, `filter[${encodeURIComponent(icon)}]`]);
	for (const prefix of ['?', '#lang=zh&', '#']) {
		for (const key of ['meta/date', 'filter[doc/date]', 'meta%2Fdate', ...iconKeys, 'meta/📅', 'filter[doc/📅]']) {
			for (const value of [a, a + b]) filenames.push(prefix + key + '=' + value);
		}
	}
	// 首个 ? 之后的问号可以是键名的一部分。按查询与片段、首项与后续项分别覆盖。
	const bracketKeys = ['filter[[📅]]', 'filter[[doc/📅]]', 'filter[📅](a)', 'filter[doc/📅](x)',
		'filter[📅?]', 'filter[doc/📅]?x', 'filter[0][📅]', '[filter[doc/📅]]'];
	const composite = ['[0]', '[]?', '/date?', '日期?'];
	it.each(bracketKeys)('复合括号键 %s 保留原始网址与编码网址，外部链接单独解析', (key) => {
		for (const suffix of ['', '?', '?x', '%3F', ...composite, '[a(b)][]/日期?x%3F', '(a[1])', '[[子项]]']) {
			for (const name of [key + suffix, encodeURIComponent(key + suffix)]) {
				for (const prefix of ['?', '?q=1&', '#', '#lang=zh&', '#/route?']) {
					const url = 'https://example.org/' + prefix + name + '=' + a + b;
					if (prefix.startsWith('?')) expect(new URL(url).searchParams.get(decodeURIComponent(name))).toBe(a + b);
					const title = '- [ ] 核对 ' + url;
					const line = title + '[[2026-12-25]]';
					expect(parseTaskLine(line)).toMatchObject({ links: [], due: '2026-12-25' });
					expect(setDue(line, '2026-12-29')).toBe(title + '[[2026-12-29]]');
					expect(removeDue(line)).toBe(title);
					expect(nextInstanceLine(line + ' 🔁 every week ^ref', '2027-01-01')).toBe(title + '[[2027-01-01]] 🔁 every week');
				}
			}
		}
	});
	it('外部双链不跨参数、片段、空白或未配对括号向右借用等号', () => {
		for (const anchor of ['#section', '#/route?', '?', '?key=value', '#/route?key=value', '#锚点', '#/route']) {
			const url = '- [ ] 核对 https://example.org/' + anchor;
			for (const suffix of ['', '&q=x', '#q=x', ' q=x', '(a=x', '[0=x', ')a=x', ']a=x', '[0)=x', '（x=y', '）x=y']) {
				const line = url + '[[2026-12-25]]' + suffix;
				expect(parseTaskLine(line)?.due).toBe(suffix ? undefined : '2026-12-25');
				expect(setDue(line, '2026-12-29')).toBe(suffix ? line + ' 📅 2026-12-29' : line.replace('2026-12-25', '2026-12-29'));
				if (suffix) expect(parseTaskLine(line)?.display).toContain('[[2026-12-25]]');
			}
		}
	});
	for (const prefix of ['?', '?q=1&', '#', '#lang=zh&']) {
		for (const value of [a, a + b]) {
			for (const key of ['filter[📅]', 'meta/📅', 'filter[doc/📅]', 'due', 'filter[doc/📅2026-12-26]', 'meta/date']) {
				for (const suffix of ['?', '%3F', '?x', '']) filenames.push(prefix + key + suffix + '=' + value);
			}
			for (const key of bracketKeys) filenames.push(prefix + key + '=' + value);
		}
	}
	const compositeNames: string[] = [];
	for (const key of bracketKeys.slice(0, 4)) {
		for (const suffix of composite) {
			for (const prefix of ['?', '?q=1&', '#', '#lang=zh&', '#/route?']) {
				for (const value of [a, a + b]) compositeNames.push(prefix + key + suffix + '=' + value);
			}
		}
	}
	const fields = ['', ' [[2026-12-25]]', ' @2026-12-25', ' 📅 2026-12-25'];
	const urlCases = (urls: string[], dates: string[]) => [HOME, DAILY].flatMap((path) => urls.flatMap((filename) =>
		dates.map((field) => ({ path, filename, field }))));
	async function verifyUrl({ path, filename, field }: { path: string; filename: string; field: string }) {
		const title = '核对 https://example.org/' + filename;
		const header = path === HOME ? HEADER : '## 待办\n';
		const line = `- [ ] ${title}${field} 🔁 every week`;
		const block = line + ' ^ref\n  - [ ] 子项';
		const original = header + block;
		const { plugin, contents } = await fixture({ [path]: original });
		const { actions, index } = plugin;
		const mention = path === DAILY && field.includes('[[');
		const inherited = path === DAILY && (!field || mention);
		const display = mention ? title + field : title;
		const date = inherited ? '2026-12-28' : field ? '2026-12-25' : undefined;
		const [task] = date ? index.tasksOn(date) : todayModel(plugin).inbox.items;
		expect(task).toMatchObject({ display, links: [], due: inherited ? undefined : date, date, repeat: 'every week' });
		if (!field) expect(todoModel(plugin, 'month', TODAY).inbox.map((t) => t.path)).toEqual(inherited ? [] : [HOME]);
		expect(editableTaskText(task!)).toBe(title);
		const undo = async () => {
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect([...contents]).toEqual([[path, original]]);
		};
		expect(await actions.editTaskText(task!, title.replace('核对', 'Draft'))).toBe(true);
		// 改标题沿用 joinInline 的分隔；日期写回保持相邻的原始写法。
		const renamed = original.replace('核对', 'Draft');
		expect(contents.get(path)).toBe(field.startsWith('[[') ? renamed.replace(field, ' ' + field) : renamed);
		await undo();
		expect(await actions.reschedule(task!, '2026-12-29')).toBe(true);
		if (inherited) {
			expect(contents.get(path)).not.toContain('- [ ]');
			expect(contents.get(index.dailyPath('2026-12-29')!)).toContain(block);
		} else {
			expect(contents.get(path)).toBe(field ? original.replace('2026-12-25', '2026-12-29')
				: original.replace('^ref', '📅 2026-12-29 ^ref'));
		}
		await index.build();
		expect(index.tasksOn('2026-12-29')[0]).toMatchObject({
			path: inherited ? index.dailyPath('2026-12-29') : path, display, due: inherited ? undefined : '2026-12-29',
		});
		await undo();
		const calls = vi.mocked(showToast).mock.calls.length;
		expect(await actions.clearDue(task!)).toBe(true);
		expect(contents.get(path)).toBe(mention ? original : original.replace(field, ''));
		await index.build();
		const cleared = path === HOME ? todayModel(plugin).inbox.items : index.tasksOn('2026-12-28');
		expect(cleared[0]).toMatchObject({ path, display, due: undefined });
		expect(todoModel(plugin, 'month', TODAY).inbox.map((t) => t.path)).toEqual(path === HOME ? [HOME] : []);
		if (field && !mention) await undo();
		else expect(showToast).toHaveBeenCalledTimes(calls);
		expect(await actions.toggle(task!)).toBe(true);
		const done = original.replace('[ ]', '[x]').replace('^ref', '✅ 2026-12-20 ^ref');
		if (inherited) {
			expect(contents.get(path)).toBe(done);
			expect(contents.get(index.dailyPath('2027-01-04')!)).toContain(line);
		} else {
			const next = field ? line.replace('2026-12-25', '2027-01-01') : line + ' 📅 2026-12-27';
			expect([...contents]).toEqual([[path, done + '\n' + next]]);
		}
		await index.build();
		const due = inherited ? '2027-01-04' : field ? '2027-01-01' : '2026-12-27';
		expect(index.tasksOn(due)[0]).toMatchObject({
			path: inherited ? index.dailyPath(due) : path, display, due: inherited ? undefined : due,
		});
		await undo();
	}
	matrix(urlCases(filenames, fields))('裸网址与外部日期分别处理，保留子项并逐次撤销', verifyUrl);
	matrix(urlCases(compositeNames, [...fields, '[[2026-12-25]]']), { timeout: 15_000 })('复合括号键和紧贴的外部日期逐次写回和撤销', verifyUrl);
	const nestedNames: string[] = [];
	for (const key of ['filter[opt[[📅]]]', 'filter[opt[📅](a)]', 'filter([📅](a))', 'filter([[📅]])',
		'filter[[[📅]]]', 'filter[meta/[[📅]]]', 'a[foo[[doc/📅]]bar]', 'filter[[x=y]]', 'filter[[x&y]]',
		'filter[x=y](a)', 'filter[x&y](a)', 'filter[[📅]][k=v]', 'filter[[📅]][k&v]', 'filter[中=?&([[条目]])]']) {
		for (const suffix of ['', '[0]']) {
			const name = key + suffix;
			const encoded = /[=&]/.test(name) ? name.replaceAll('=', '%3D').replaceAll('&', '%26') : encodeURIComponent(name);
			for (const prefix of ['?', '?q=1&', '#', '#lang=zh&', '#/route?']) {
				for (const variant of [name, encoded]) nestedNames.push(prefix + variant + '=' + a);
			}
		}
	}
	matrix(urlCases(nestedNames, [' [[2026-12-25]]', '[[2026-12-25]]']))('嵌套括号及内含分隔符的网址仍与外部日期分开写回', verifyUrl);

	matrix([HOME, DAILY].flatMap((path) => [...addresses, ...neighbors, ...urlPaths].flatMap((address) =>
		['[[2026-12-25]]', '📅 2026-12-25', '@2026-12-25'].map((field) => ({ path, address, field })),
	)))('地址保持原样，改期、清除和续期只处理外部日期', async ({ path, address, field }) => {
		const title = '- [ ] 核对 ' + address;
		const header = path === HOME ? HEADER : '## 待办\n';
		const original = header + title + ' ' + field + ' 🔁 every week ^ref';
		const { plugin, contents } = await fixture({ [path]: original });
		const mention = path === DAILY && field.startsWith('[[');
		const task = plugin.index.tasksOn(mention ? '2026-12-28' : '2026-12-25')[0]!;
		const display = title.slice(6).split('<!--')[0] + (mention ? ' ' + field : '');
		expect(task).toMatchObject({ display, due: mention ? undefined : '2026-12-25', repeat: 'every week' });
		const undo = async () => {
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect([...contents]).toEqual([[path, original]]);
		};
		expect(await plugin.actions.editTaskText(task, editableTaskText(task).replace('核对', '查阅'))).toBe(true);
		expect(contents.get(path)).toBe(original.replace('核对', '查阅'));
		await undo();
		if (urlPaths.includes(address)) {
			expect(editableTaskText(task)).toBe('核对 ' + address);
			expect(await plugin.actions.editTaskText(task, editableTaskText(task).replace('核对', 'Draft'))).toBe(true);
			expect(contents.get(path)).toBe(original.replace('核对', 'Draft'));
			const renamed = contents.get(path)!.slice(header.length);
			expect(setText(renamed, editableTaskText(parseTaskLine(renamed, path === DAILY)!).replace('Draft', '核对'), undefined, path === DAILY)).toBe(original.slice(header.length));
			await undo();
		}
		expect(await plugin.actions.reschedule(task, '2026-12-29')).toBe(true);
		if (mention) {
			expect(contents.get(path)).not.toContain(title);
			expect(contents.get(plugin.index.dailyPath('2026-12-29')!)).toContain(original.slice(header.length));
		} else expect(contents.get(path)).toBe(original.replace('2026-12-25', '2026-12-29'));
		await undo();
		const calls = vi.mocked(showToast).mock.calls.length;
		expect(await plugin.actions.clearDue(task)).toBe(true);
		expect(contents.get(path)).toBe(mention ? original : header + title + ' 🔁 every week ^ref');
		if (mention) expect(showToast).toHaveBeenCalledTimes(calls);
		else await undo();
		expect(await plugin.actions.toggle(task)).toBe(true);
		const done = original.replace('[ ]', '[x]').replace('^ref', '✅ 2026-12-20 ^ref');
		if (mention) {
			expect(contents.get(path)).toBe(done);
			expect(contents.get(plugin.index.dailyPath('2027-01-04')!)).toContain(title + ' ' + field + ' 🔁 every week');
		} else expect(contents.get(path)).toBe(done + '\n' + title + ' ' + field.replace('2026-12-25', '2027-01-01') + ' 🔁 every week');
		await undo();
	});

	it.each([
		['https://example.org/a(b(c))', ' '],
		['https://example.org/文档（附件（初稿））', ' '],
		['（https://example.org/文档（附件））', ''],
		['__https://example.org/文档（附件）__', ''],
		['*www.example.org/a(b)*', ''],
		['https://example.org/name_', ' '],
		['(https://example.org/a(b(c)))', ''],
		['((https://example.org/))', ''],
		['https://example.org/a(b).,;:!?', ''],
		['(https://example.org/.)!', ''],
		['WWW.example.org/a(b)', ' '],
	])('移除项目链接时，%s 只有以网址本身结尾才需隔开后文', (left, gap) => {
		expect(withProjectLink(left + ' [[甲]]正文', null, () => true)).toBe(left + gap + '正文');
	});

	it.each([...'，。；：！？、“”‘’（）【】《》<>', ' ', '\t', ']'])('裸网址在「%s」前结束，内外日期分开处理', (stop) => {
		const title = '- [ ] ftp://example.org/(文档/@2026-12-26)' + stop;
		const line = title + '@2026-12-25';
		expect(parseTaskLine(line)?.due).toBe('2026-12-25');
		expect(setDue(line, '2026-12-29')).toBe(title + '@2026-12-29');
		expect(removeDue(line)).toBe(title.trimEnd());
	});

	it('仅在同一个网址内配对全角括号，正文里的右括号不参与配对', () => {
		const title = '- [ ] https://example.org/（@2026-12-26）/文档';
		expect(parseTaskLine(title)?.due).toBeUndefined();
		const line = title + '（@2026-12-25 交稿）';
		expect(setDue(line, '2026-12-29')).toBe(title + '（@2026-12-29 交稿）');
	});

	it.each(['(https://example.org/a(b))', '（https://example.org/文档（附件））'])(
		'%s 外的日期和文字不属于网址', (url) => {
			const title = '- [ ] ' + url + '正文';
			expect(removeDue(title + '@2026-12-26.')).toBe(title + '.');
			expect(setDue(title + '📅2026-12-26!', '2026-12-29')).toBe(title + '📅2026-12-29!');
		});

	const endings = [...suffixes, ...'。，；：！？、', '', ' 正文', '[[甲]]', '[图](附件.png)', '`代码`', '<!-- 注 -->',
		'.![[附件]]', '?![图](附件.png)', '.[[甲]]', '?[图](附件.png)'];
	it.each(endings)(
		'紧贴裸网址的日期在「%s」前生效，保留后面的标点和链接', (suffix) => {
			const url = 'https://example.org/⏳/@2026-12-24';
			for (const dates of ['📅2026-12-26', '📅2026-12-26📅2026-12-27', '📅2026-12-26@2026-12-27📅2026-12-28']) {
				const line = `- [ ] ${url}${dates}${suffix}`;
				expect(parseTaskLine(line)).toMatchObject({ description: url, due: '2026-12-26' });
				expect(setDue(line, '2026-12-29')).toBe(line.replace('2026-12-26', '2026-12-29'));
				expect(removeDue(line)).toBe(['- [ ] ' + url, suffix.trim()].filter(Boolean).join(' '));
			}
		});

	const base = 'https://example.org/doc';
	const urls = [base, 'https://example.org/⏳/@2026-12-24', 'https://example.org/📅2026-12-24.📅2026-12-25.pdf',
		`(${base})`, `（${base}）`, `(${base}(a))`, `（${base}（附件））`, base + '?download=1#section',
		'https://example.org/#section', 'https://example.org/#/route', 'https://example.org/#锚点'];
	matrix([HOME, DAILY].flatMap((path) => urls.flatMap((url) => endings.map((suffix) => ({ path, url, suffix })))), { timeout: 15_000 })(
		'网址与后文之间紧接 1 至 4 个排期，逐次写回与撤销', async ({ path, url, suffix }) => {
			const header = path === HOME ? HEADER : '## 待办\n';
			for (const n of [1, 2, 3, 4]) {
				const dates = a + b.repeat(n - 1);
				const line = `- [ ] 核对 ${url}${dates}${suffix} 🔁 every week`;
				const original = header + line + ' ^ref\n  - [ ] 子项';
				const { plugin, contents } = await fixture({ [path]: original });
				const { actions, index } = plugin;
				const [task] = index.tasksOn('2026-12-26');
				expect(task).toMatchObject({ due: '2026-12-26', display: '核对 ' + url, repeat: 'every week' });
				const undo = async () => {
					await vi.mocked(showToast).mock.calls.at(-1)![1]!();
					expect([...contents]).toEqual([[path, original]]);
				};
				expect(await actions.editTaskText(task!, editableTaskText(task!).replace('核对', 'Draft'))).toBe(true);
				expect(contents.get(path)).toBe(original.replace('核对', 'Draft'));
				await undo();
				expect(await actions.reschedule(task!, '2026-12-29')).toBe(true);
				expect(contents.get(path)).toBe(original.replace('2026-12-26', '2026-12-29'));
				await undo();
				expect(await actions.clearDue(task!)).toBe(true);
				const gap = /^[（(]/.test(url) ? '' : ' ';
				expect(contents.get(path)).toBe(original.replace(dates, /^\S/.test(suffix) ? gap : ''));
				await index.build();
				const cleared = path === HOME ? todayModel(plugin).inbox.items : index.tasksOn('2026-12-28');
				expect(cleared[0]).toMatchObject({ path, due: undefined });
				await undo();
				expect(await actions.toggle(task!)).toBe(true);
				const done = original.replace('[ ]', '[x]').replace('^ref', '✅ 2026-12-20 ^ref');
				expect([...contents]).toEqual([[path, done + '\n' + line.replace('2026-12-26', '2027-01-02')]]);
				await undo();
			}
		});

	it.each(['https://example.org/doc', '(https://example.org/doc)', '（https://example.org/doc）',
		'https://example.org/📅2026-12-24.📅2026-12-25.pdf'])('%s 末尾的连续排期一次清除，文件名原样保留', (url) => {
		for (const n of [1, 2, 3, 64]) {
			const dates = '📅2026-12-26' + '📅2026-12-27'.repeat(n - 1);
			const line = `- [ ] ${url}${dates} 🔁 every week`;
			expect(parseTaskLine(line)).toMatchObject({ description: url, due: '2026-12-26' });
			expect(nextInstanceLine(line, '2027-01-02')).toBe(line.replace('2026-12-26', '2027-01-02'));
			expect(removeDue(line)).toBe(`- [ ] ${url} 🔁 every week`);
		}
	});

	it('长串日期的右侧决定整串是否属于文件名，括号外的 @ 排期一次清除', () => {
		const chain = '📅2026-12-26.@2026-12-27'.repeat(32);
		const title = `- [ ] (https://example.org/${chain}.zip)`;
		const line = title + '@2026-12-25'.repeat(64);
		expect(parseTaskLine(line)?.due).toBe('2026-12-25');
		expect(removeDue(line)).toBe(title);
	});

	it.each(['2026-12-261', '2026-12-26a', '2026-12-26/文件', '2026-02-29.',
		'2026-12-26=value', '2026-12-26?[tag]=1', '2026-12-26![tag]/file', '2026-12-26;v=2'])(
		'裸网址里的 📅%s 不引出排期', (path) => {
			const title = '- [ ] https://example.org/📅' + path;
			expect(removeDue(title + ' [[2026-12-25]]')).toBe(title);
			expect(parseTaskLine(title)?.due).toBeUndefined();
		});

	it.each(['?file=', '?file=doc-', '?a=1&file=', '#/route?file=', '#lang=zh&file=', '#file=', '#attachment='])('裸网址查询值 %s 以日期结尾时只处理外部日期', (query) => {
		const title = `- [ ] https://example.org/${query}📅2026-12-26`;
		expect(parseTaskLine(title)?.due).toBeUndefined();
		expect(removeDue(title + ' [[2026-12-25]]')).toBe(title);
		expect(setDue(title + ' @2026-12-25', '2026-12-29')).toBe(title + ' @2026-12-29');
	});

	it.each(['#section', '#/route', '#=', '?download=1#section'])('片段 %s 没有有效键值时，紧贴的排期属于正文', (anchor) => {
		const title = '- [ ] https://example.org/' + anchor;
		expect(parseTaskLine(title + a + b)?.due).toBe('2026-12-26');
		expect(removeDue(title + a + b)).toBe(title);
	});

	it.each(['?', '#lang=zh&', '#'])('网址 %s 参数的键和值都能含日期串', (prefix) => {
		const url = `https://example.org/${prefix}filter[doc/${a}]=${a}${b}`;
		const line = `- [ ] 核对 ${url} [[2026-12-25]]`;
		expect(parseTaskLine(line)).toMatchObject({ display: '核对 ' + url, due: '2026-12-25' });
		expect(removeDue(line)).toBe('- [ ] 核对 ' + url);
	});

	it.each([HOME, DAILY].flatMap((path) => suffixes.map((suffix) => ({ path, suffix }))))(
		'$path 括号外的日期后接「$suffix」，改期和续期保留原篇和缩进子项', async ({ path, suffix }) => {
			const header = path === HOME ? HEADER : '## 待办\n';
			const line = `- [ ] 核对 (https://example.org/)📅2026-12-26${suffix} 🔁 every week`;
			const original = header + line + ' ^ref\n  - [ ] 子项';
			const { plugin, contents } = await fixture({ [path]: original });
			const [task] = plugin.index.tasksOn('2026-12-26');
			expect(task).toMatchObject({ due: '2026-12-26', repeat: 'every week' });
			expect(await plugin.actions.reschedule(task!, '2026-12-29')).toBe(true);
			expect([...contents]).toEqual([[path, original.replace('2026-12-26', '2026-12-29')]]);
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect([...contents]).toEqual([[path, original]]);
			expect(await plugin.actions.toggle(task!)).toBe(true);
			const done = original.replace('[ ]', '[x]').replace('^ref', '✅ 2026-12-20 ^ref');
			expect([...contents]).toEqual([[path, done + '\n' + line.replace('2026-12-26', '2027-01-02')]]);
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect([...contents]).toEqual([[path, original]]);
		});

	it('裸网址后的双链和日历标记均参与排期，尖括号内的同一段是地址', () => {
		const linked = 'https://example.org/[[2026-12-26]]';
		const url = linked + '/📅2026-12-27';
		expect(parseTaskLine('- [ ] ' + url)?.due).toBe('2026-12-27');
		expect(parseTaskLine('- [ ] ' + linked)?.due).toBe('2026-12-26');
		expect(parseTaskLine(`- [ ] <${url}>`)?.due).toBeUndefined();
		expect(parseTaskLine('- [ ] <https://example.org/📅 2026-12-26/@2026-12-27>')?.due).toBe('2026-12-26');
	});

	it.each(['', ' ', '（', '：', '_', '**', '中文'])('在「%s」之后识别裸网址，只留下其后的完整链接和排期', (left) => {
		const url = left + 'www.example.org/?filter[user]=@2026-12-26';
		const title = '- [ ] ' + url + '![图](<附件/@2026-12-27.png>)![[www.example.org/2026-12-28.md]]';
		const line = title + '[[www.example.org/2026-12-25.md#段|周五]]';
		expect(parseTaskLine(line)).toMatchObject({ due: '2026-12-25', links: [], display: title.slice(6).trim() + '周五' });
		expect(setDue(line, '2026-12-29')).toBe(title + '[[www.example.org/2026-12-29.md#段|周五]]');
		expect(removeDue(line)).toBe(title + '周五');
	});

	it.each(['x', '1', '/', '.', ':', '@'])('紧接 %s 的 www. 不是裸网址开头', (left) => {
		const title = '- [ ] ' + left + 'www.example.org/';
		expect(removeDue(title + '@2026-12-25')).toBe(title);
	});

	it.each([':', '/', '@', '+', '-', '.', '1'])('完整协议在 %s 后按协议名边界识别', (left) => {
		const title = '- [ ] 链接' + left + 'X+1.a-b://example.org/';
		const line = title + '@2026-12-26';
		expect(removeDue(line)).toBe(':/@'.includes(left) ? line : title);
	});

	it('邮件地址中的日期和 @ 后含点号的完整协议都不会变成排期', () => {
		const title = '- [ ] a+@2026-12-26.com label@web.app://open/@2026-12-26';
		expect(parseTaskLine(title)?.due).toBeUndefined();
		expect(removeDue(title + ' [[2026-12-25]]')).toBe(title);
	});

	it.each(icons)('裸网址中的 %s 后接路径、查询或片段时保留整个地址', (icon) => {
		for (const part of ['/', '?', '&', '=', '#', '文字/', '2026-02-30/', '2026-12-24/', '\uFE0F?', '👤/', '🔼/', '2026-12-24⏳/']) {
			const title = `- [ ] https://example.org/?key=${icon}${part}@2026-12-26`;
			expect(parseTaskLine(title)).toMatchObject({ description: title.slice(6), due: undefined, repeat: undefined });
			expect(removeDue(title + ' [[2026-12-25]]')).toBe(title);
		}
	});

	it.each([
		...['⏳', '🛫', '✅', '❌', '➕', '📅'].map((icon) => icon + ' 2026-12-25'),
		'⏫', '🔼', '🔽', '🔺', '⏬', '🆔 abc123', '⛔ abc123', '🏁 delete', '👤 张三', '🔁 every week',
		'⏫⏳2026-12-24📅2026-12-25', '📅2026-12-25@2026-12-27',
	])('裸网址后紧贴的有效字段 %s 留在描述之外', (field) => {
		const url = 'https://example.org/@2026-12-26';
		const line = `- [ ] ${url}${field} ^ref`;
		expect(parseTaskLine(line)).toMatchObject({ description: url, tail: field + ' ^ref' });
		expect(setText(line, 'Draft ' + url)).toBe(line.replace(url, 'Draft ' + url));
	});

	it.each([4000, 16000].flatMap((depth) => [
		{ depth, name: '方括号', tail: ']'.repeat(depth) },
		{ depth, name: '未闭合方括号', tail: '' },
		{ depth, name: '方括号与圆括号混排', tail: '](a'.repeat(depth) + ')'.repeat(depth) },
		{ depth, name: '未闭合圆括号', tail: '](a'.repeat(depth) },
	]))('裸网址内 $depth 层$name复用配对结果', ({ depth, tail }) => {
		const query = '['.repeat(depth) + 'x' + tail;
		const url = 'https://example.org/?q=' + query;
		const line = `- [ ] 交稿 ${url} [[2026-12-25]]`;
		parseTaskLine(line);
		const times = Array.from({ length: 5 }, () => {
			const start = performance.now();
			const task = parseTaskLine(line);
			const elapsed = performance.now() - start;
			expect(task?.due).toBe('2026-12-25');
			return elapsed;
		});
		expect(times.sort((a, b) => a - b)[2]).toBeLessThan(40 * depth / 4000);
	});

	it('Markdown 显示文字里的日期可改期，标签中的代码和链接目标保持不变', () => {
		const title = '- [ ] https://example.org/?tag[]=@2026-12-26';
		const line = title + '[`@2026-12-27` 交稿@2026-12-25](<文档/[[www.example.org/2026-12-28.md]]>)';
		expect(parseTaskLine(line)).toMatchObject({ due: '2026-12-25', links: [] });
		expect(setDue(line, '2026-12-29')).toBe(line.replace('交稿@2026-12-25', '交稿@2026-12-29'));
		expect(removeDue(line)).toBe(line.replace('交稿@2026-12-25', '交稿'));
	});

	it.each(['(https://example.org/)', 'www.example.org/', 'ftp://example.org/a(b)', '<obsidian://open?file=@2026-12-25>'])(
		'%s 后紧贴的日期和重复规则都留给待办', (url) => {
			const title = '- [ ] 核对 ' + url;
			const line = title + '📅 2026-12-26@2026-12-27 🔁 every week ^ref';
			expect(parseTaskLine(line)?.due).toBe('2026-12-26');
			expect(setDue(line, '2026-12-29')).toBe(title + '📅 2026-12-29@2026-12-27 🔁 every week ^ref');
			expect(nextInstanceLine(line, '2027-01-02')).toBe(title + '📅 2027-01-02@2026-12-27 🔁 every week');
			expect(removeDue(line)).toBe(title + ' 🔁 every week ^ref');
			expect(parseTaskLine(title + '🔁 every week')?.repeat).toBe('every week');
		});

	it.each(['@', '📅 '])('在代码、地址和行尾注释之间只处理有效的 %s 日期', (mark) => {
		const title = '- [ ] `<!-- 📅 2026-12-26 -->` ![图](附件/@2026-12-27.png)';
		const tail = ' ^ref <!-- [[2026-12-28]] -->';
		const line = title + ' ' + mark + '2026-12-25' + tail;
		expect(parseTaskLine(line)?.due).toBe('2026-12-25');
		expect(setDue(line, '2026-12-29')).toBe(title + ' ' + mark + '2026-12-29' + tail);
		expect(removeDue(line)).toBe(title + tail);
		expect(setDue(title + tail, '2026-12-29')).toBe(title + ' 📅 2026-12-29' + tail);
	});

	it.each([
		...addresses,
		...urlPaths,
		'\\https://example.org/@2026-12-26',
		'[[https://example.org/@2026-12-26]]',
		'HTTP://example.org/path?user=@2026-12-26#@2026-12-27',
		'<https://example.org/[[2026-12-26]]/📅2026-12-27>',
		'<https://example.org/📅%202026-12-26/@2026-12-27>',
		'<obsidian://open?file=@2026-12-26>',
		'<X+1.a-b://open?file=@2026-12-26>',
		'X+1.a-b://open?file=@2026-12-26',
		'https://[2001:db8::1]:8080/(@2026-12-26)',
		'https://example.org/(@2026-12-26)`示例 @2026-12-27`',
		'[https://example.org/@2026-12-26](<附件/📅 2026-12-27.png>)',
		'![图](附件/@2026-12-26.png)',
		'[截图](assets/shot@2026-12-25.png)',
		'[链接](目录/(草图)/[[2026-12-26]].md)',
		'![图](附件/转义\\)/@2026-12-26.png)',
		'[资料](<附件/📅 2026-12-26.png> "版本 (初稿)")',
		'![图](<附件/🆔 @2026-12-26.png>)',
		'![[附件.png|@2026-12-26 ✅ 2026-12-27]]',
		'`🔁 every day ✅ 2026-12-26 ^ref @2026-12-26`',
		'`@2026-12-26 [[2026-12-26]] 📅 2026-12-26`',
		'``示例 ` @2026-12-26 [[2026-12-26]] 📅 2026-12-26 ``',
		'``示例 ``` [[2026-12-26]] ``` 📅 2026-12-26 ``',
	])('只改正文日期，保留 %s 的内容、标题边界和重复规则', async (literal) => {
		const title = '- [ ] 核对 ' + literal;
		expect(parseTaskLine(title)).toMatchObject({ due: undefined, links: [], description: title.slice(6) });
		expect(removeDue(title)).toBe(title);
		expect(setDue(title, '2026-12-29')).toBe(title + ' 📅 2026-12-29');
		const original = title + ' [[2026-12-25]] 🔁 every week';
		const { plugin, contents } = await fixture({ [HOME]: HEADER + original });
		const task = plugin.index.tasksOn('2026-12-25')[0]!;
		expect(task.display).toBe(title.slice(6));
		expect(await plugin.actions.reschedule(task, '2026-12-29')).toBe(true);
		expect(contents.get(HOME)).toBe(HEADER + title + ' [[2026-12-29]] 🔁 every week');
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(contents.get(HOME)).toBe(HEADER + original);
		expect(await plugin.actions.clearDue(task)).toBe(true);
		expect(contents.get(HOME)).toBe(HEADER + title + ' 🔁 every week');
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(contents.get(HOME)).toBe(HEADER + original);
		expect(await plugin.actions.toggle(task)).toBe(true);
		expect(contents.get(HOME)).toContain(title.replace('[ ]', '[x]') + ' [[2026-12-25]] 🔁 every week ✅ 2026-12-20');
		expect(contents.get(HOME)?.split('\n').at(-1)).toBe(title + ' [[2027-01-01]] 🔁 every week');
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(contents.get(HOME)).toBe(HEADER + original);
	});

	it.each([
		['[[2026-12-25]]', '[[2026-12-28]]', ''],
		['[[2026-12-25/2026-12-25|节点]]', '[[2026-12-25/2026-12-28|节点]]', ' 节点'],
		['@2026-12-25', '@2026-12-28', ''],
	])('%s 在正文中改期、清除时保留子待办、项目、块 ID 和注释', async (link, moved, rest) => {
		const source = (field: string, extra = '') => HEADER + `- [ ] 核对${field} 清单 [[甲]]${extra} ^ref <!-- 注 -->\n  - [ ] 子项\n`;
		const { plugin, contents } = await fixture({ [HOME]: source(' ' + link) });
		const mention = link.startsWith('[[');
		const task = (mention ? todayModel(plugin).inbox.items : plugin.index.tasksOn('2026-12-25'))[0]!;
		const after = mention ? source(' ' + link, ' 📅 2026-12-28') : source(' ' + moved);
		expect(await plugin.actions.reschedule(task, '2026-12-28')).toBe(true);
		expect(contents.get(HOME)).toBe(after);
		expect(await plugin.actions.clearDue(task)).toBe(true);
		expect(contents.get(HOME)).toBe(source(mention ? ' ' + link : rest));
		expect(parseTaskLine(contents.get(HOME)!.split('\n')[4]!)?.due).toBeUndefined();
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(contents.get(HOME)).toBe(after);
	});

	it('日记里的引用随待办搬动，去掉日期保留引用，撤销后继承原日记日期', async () => {
		const original = '- [ ] 复查 [[日记/2026-12-25]]';
		const { plugin, contents } = await fixture({ [DAILY]: original });
		const task = plugin.index.tasksOn('2026-12-28')[0]!;
		expect(await plugin.actions.reschedule(task, '2026-12-29')).toBe(true);
		await plugin.index.build();
		const moved = plugin.index.tasksOn('2026-12-29')[0]!;
		expect(moved).toMatchObject({ raw: original, due: undefined, path: plugin.index.dailyPath('2026-12-29') });
		expect(await plugin.actions.clearDue(moved)).toBe(true);
		expect(contents.get(moved.path)).toContain(original);
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		await plugin.index.build();
		expect(plugin.index.tasksOn('2026-12-28')[0]?.raw).toBe(original);
	});

	it('去掉日期后别名末尾的感叹号不会把日记中的项目链接变成嵌入', async () => {
		const original = '- [ ] 交稿 🔁 every week [[2026-12-25|周四!]][[甲]] @2026-12-26 📅 2026-12-27';
		const { plugin, contents } = await fixture({ [DAILY]: original, '项目/甲.md': HEADER });
		const task = plugin.index.tasksOn('2026-12-27')[0]!;
		expect(plugin.projects.allOfTask(task).map((p) => p.name)).toEqual(['甲']);
		expect(await plugin.actions.clearDue(task)).toBe(true);
		expect(contents.get(DAILY)).toBe('- [ ] 交稿 [[2026-12-25|周四!]][[甲]] 🔁 every week');
		await plugin.index.build();
		const updated = plugin.index.tasksOn('2026-12-28')[0]!;
		expect(updated).toMatchObject({ links: ['甲'], repeat: 'every week', due: undefined });
		expect(plugin.projects.allOfTask(updated).map((p) => p.name)).toEqual(['甲']);
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(contents.get(DAILY)).toBe(original);
	});

	it('移除项目链接和续期时去掉完成日期也保留相邻标记的分隔', () => {
		expect(withProjectLink('Go! [[甲]][[乙]]', null, (name) => name === '甲')).toBe('Go! [[乙]]');
		expect(withProjectLink('`a`[[甲]]`b`', null, () => true)).toBe('`a` `b`');
		expect(nextInstanceLine('- [x] `a`✅ 2026-12-25`b` 🔁 every week')).toBe('- [ ] `a` `b` 🔁 every week');
	});

	it('日记里的引用不提供去掉日期，清除显式排期后保留引用', async () => {
		const { plugin, contents } = await fixture({ [DAILY]: '- [ ] 复查 [[2026-12-25]]\n- [ ] 归档' });
		const menuFor = (date: string) => {
			taskMenu(plugin, plugin.index.tasksOn(date)[0]!, { x: 0, y: 0 });
			Menu.latest.items.find((item) => item.title === '改日期')!.click!();
			return Menu.latest.items.find((item) => item.title === '去掉日期');
		};
		expect(menuFor('2026-12-28')).toBeUndefined();
		expect(plugin.index.tasksOn('2026-12-28').map((task) => task.due)).toEqual([undefined, undefined]);
		expect(await plugin.actions.editText(plugin.index.tasksOn('2026-12-28')[0]!, '复查 [[2026-12-25]] 📅 2026-12-25')).toBe(true);
		await plugin.index.build();
		const clear = vi.spyOn(plugin.actions, 'clearDue');
		menuFor('2026-12-25')!.click!();
		expect(await clear.mock.results[0]!.value).toBe(true);
		expect(contents.get(DAILY)).toBe('- [ ] 复查 [[2026-12-25]]\n- [ ] 归档');
	});

	it('改期和续期只换生效日期，去掉日期则一次清完所有显式排期', () => {
		const line = '- [ ] 交稿 [[2026-12-25]] @2026-12-26 📅 2026-12-27';
		expect(setDue(line, '2027-01-01')).toBe('- [ ] 交稿 [[2026-12-25]] @2026-12-26 📅 2027-01-01');
		expect(nextInstanceLine(line + ' 🔁 every day', '2026-12-28')).toBe('- [ ] 交稿 [[2026-12-25]] @2026-12-26 📅 2026-12-28 🔁 every day');
		expect(removeDue(line)).toBe('- [ ] 交稿');
		expect(removeDue('- [ ] [[日记/2026-12-25]] 交稿')).toBe('- [ ] 交稿');
		expect(removeDue('- [ ] 交稿 [[2026-12-25|`初稿`]]')).toBe('- [ ] 交稿 `初稿`');
	});

	it('正文只有紧邻的日期时，一次清空后保留复选框', () => {
		const line = '- [ ] ' + '@2026-12-25'.repeat(64);
		expect(removeDue(line)).toBe('- [ ]');
	});

	it.each([
		['交稿 V2📅 2026-12-26@2026-12-27@2026-12-28', '交稿 V2'],
		['交稿 [[2026-12-25|Draft]]@2026-12-26@2026-12-27[[甲]]', '交稿 Draft[[甲]]'],
		['交稿 [[2026-12-25|https://example.org/@2026-12-26]]@2026-12-27', '交稿 https://example.org/@2026-12-26'],
		['交稿 [[2026-12-25|https://example.org/@2026-12-26]][[甲]]', '交稿 https://example.org/@2026-12-26 [[甲]]'],
		['交稿 [[2026-12-25|https://example.org/@2026-12-26]]🔁 every week', '交稿 https://example.org/@2026-12-26 🔁 every week'],
		['交稿 <https://example.org/@2026-12-25>@2026-12-26@2026-12-27', '交稿 <https://example.org/@2026-12-25>'],
		['交稿 [[2026-12-25]] a@2026-12-26.com v2@2026-12-27 @@2026-12-28', '交稿 [[2026-12-25]] a@2026-12-26.com v2@2026-12-27 @@2026-12-28'],
		['交稿 [[2026-12-25]] @2026-02-29@2026-12-26', '交稿 [[2026-12-25]] @2026-02-29@2026-12-26'],
		['交稿 @2026-12-25@2026-12-26', '交稿'],
		['交稿 🔁 every week 📅 2026-12-26@2026-12-27@2026-12-28 ^ref', '交稿 🔁 every week ^ref'],
		['交稿 `示例`@2026-12-25@2026-12-26``[[2026-12-27]]`` 🔁 every week', '交稿 `示例` ``[[2026-12-27]]`` 🔁 every week'],
		['交稿 [[2026-12-25|周四!]]@2026-12-26@2026-12-27[[甲]]', '交稿 周四! [[甲]]'],
		['交稿 @2026-12-25@2026-12-26 a@2026-12-27.com [图](附件/@2026-12-28)', '交稿 a@2026-12-27.com [图](附件/@2026-12-28)'],
		['[[2026-12-25|Go!]][[Project]]', 'Go! [[Project]]'],
		['[[2026-12-25|Go!]][文档](path)', 'Go! [文档](path)'],
		['Go!@2026-12-25[[Project]]', 'Go! [[Project]]'],
		['Go!📅 2026-12-25[文档](path)', 'Go! [文档](path)'],
		['[[2026-12-25|Go!]]@2026-12-26[[Project]]', 'Go! [[Project]]'],
		['[文档]@2026-12-25(path)', '[文档] (path)'],
		['*甲*[[2026-12-25]]*乙*', '*甲*[[2026-12-25]]*乙*'],
		['@[[2026-12-25|2026-12-26]]', '@ 2026-12-26'],
		['交稿 📅 [[2026-12-25|2026-12-26]]', '交稿 2026-12-26'],
		['交稿 🔁 every week 📅 [[2026-12-25]]2026-12-26', '交稿 🔁 every week 📅 [[2026-12-25]]2026-12-26'],
		['交稿 📅 2026-[[2026-12-25]]12-26', '交稿 📅 2026-[[2026-12-25]]12-26'],
		['交稿[[2026-12-25|前]]复查', '交稿[[2026-12-25|前]]复查'],
		['交稿 `a` 📅 2026-12-25 `b`', '交稿 `a` `b`'],
		['交稿 `a`📅 2026-12-25`b`', '交稿 `a` `b`'],
		['交稿 ``示例``[[2026-12-25]]`@2026-12-26`', '交稿 ``示例``[[2026-12-25]]`@2026-12-26`'],
		['交稿 `a`[[2026-12-25|`初稿`]]`b`', '交稿 `a`[[2026-12-25|`初稿`]]`b`'],
		['清点 [[日记/2026-12-25|@2026-12-26]]', '清点 2026-12-26'],
		['清点 [[2026-12-25|节点 📅 2026-12-26]]', '清点 节点 2026-12-26'],
		['[[2026-12-25|节点]] @2026-12-26 清点 [[2026-12-27|复查]] 📅 2026-12-28 📅 2026-12-29', '节点 清点 复查'],
		['清点 @2026-12-26 🔁 every week [[2026-12-25|节点]] 清单 [[甲]] ^ref', '清点 [[2026-12-25|节点]] 清单 [[甲]] 🔁 every week ^ref'],
		['清点 🔁 every week 📅 2026-12-25 [[2026-12-26|节点]] ✅ 2026-12-20 ^ref', '清点 节点 🔁 every week ✅ 2026-12-20 ^ref'],
		['清点 🔁 every week[[2026-12-25|@2026-12-26]] ^ref', '清点 2026-12-26 🔁 every week ^ref'],
		['清点 [[2026-12-25|🔁 every day]] 🔁 every week', '清点 `🔁 every day` 🔁 every week'],
		['清点 🔁 every week [[2026-12-25|🔁 every day]]', '清点 `🔁 every day` 🔁 every week'],
	])('去掉日期后不激活别名、次级日期或覆盖重复规则：%s', (input, expected) => {
		const line = '- [ ] ' + input;
		const cleared = removeDue(line)!;
		expect(cleared).toBe('- [ ] ' + expected);
		expect(parseTaskLine(cleared)?.due).toBeUndefined();
		expect(parseTaskLine(cleared)?.repeat).toBe(parseTaskLine(line)?.repeat);
		expect(removeDue(cleared)).toBe(cleared);
	});

	type TitleChange = {
		text: string; title: string; from: string; to: string; display?: string;
		daily?: { title: string; display?: string; from?: string; to?: string };
		label?: string; hidden?: string; selection?: [number, number];
		firstEdit?: { before: string; after: string; expected: string; due?: string; nextDue?: string; appended?: boolean };
	};
	const changes = ['', ' '].flatMap<TitleChange>((gap) => [
		...['V2', 'Draft'].flatMap((name) => [
			`交稿 [[2026-12-25|${name}]]${gap}@2026-12-26@2026-12-27`,
			`交稿 [[2026-12-25|${name}]]${gap}📅 2026-12-26@2026-12-27`,
			`交稿 ${name}${gap}📅 2026-12-26@2026-12-27`,
		].map((text) => ({
			text, title: '交稿 ' + name, from: name, to: '初稿',
			// 日记保留完整链接，改正文不应改动别名。
			daily: text.includes('[[') ? { title: `交稿 [[2026-12-25|${name}]]`, from: '交稿', to: '提交' } : undefined,
		}))),
		{
			text: `核对 (https://example.org/)${gap}📅 2026-12-26@2026-12-27 [[2026-12-25]]`,
			title: '核对 (https://example.org/)', from: ')', to: ') 初稿',
			daily: { title: '核对 (https://example.org/) [[2026-12-25]]' },
		},
		...([
			['交稿', 'Draft'],
			['V2@2026-12-24 交稿', 'Draft'],
			['交稿', 'V2@2026-12-24 Draft'],
			['V1@2026-12-26 V2@2026-12-24 交稿', 'Draft'],
			['交稿', 'V1@2026-12-26 V2@2026-12-24 Draft'],
		] as const).flatMap(([before, after]) => ['', ' @2026-12-30 再核对'].map((extra) => ({
			text: `核对 ${before}${gap}@2026-12-26@2026-12-27 前确认${extra}`,
			firstEdit: { before, after, expected: `核对 ${after} @2026-12-26@2026-12-27 前确认${extra}` },
			title: `核对 ${after} 前确认` + (extra ? ' 再核对' : ''), from: 'Draft', to: '初稿',
		}))),
		...[true, false].flatMap((twice) => ['', ' @2026-12-30 再核对'].map((extra) => {
			const before = '交稿@2026-12-26' + (twice ? ' 复核@2026-12-26' : '') + ' 前确认';
			const email = twice ? '' : ' a@2026-12-26.com';
			const edited = (space: string) => `Draft${space}@2026-12-26` + (twice ? ` Review${space}@2026-12-26` : '') + ' 后确认' + email;
			return {
				text: `核对 ${before}${extra}`,
				firstEdit: { before, after: edited(gap), expected: `核对 ${edited(' ')}${extra}` },
				title: '核对 Draft' + (twice ? ' Review' : '') + ' 后确认' + email + (extra ? ' 再核对' : ''),
				from: 'Draft', to: '初稿',
			};
		})),
		...['@2026-12-26', '@2026-12-27'].flatMap((second) => [true, false].flatMap((merge) =>
			['', ' @2026-12-30 再核对'].map((extra) => {
				const before = '交稿@2026-12-26' + (merge ? ' 复核' : '') + second + ' 前确认';
				const edited = (space: string) => `Draft${space}@2026-12-26` + (merge ? '' : ' Review' + space) + second + ' 后确认';
				return {
					text: `核对 ${before}${extra}`,
					firstEdit: { before, after: edited(gap), expected: `核对 ${edited(' ')}${extra}` },
					title: '核对 Draft' + (merge ? '' : ' Review') + ' 后确认' + (extra ? ' 再核对' : ''),
					from: 'Draft', to: '初稿',
				};
			}))),
	]);
	// 每组 2 个来源 × 间隔文字 × 结尾 × 后续排期 × 编号后的空格。对照保留编号，只改「交稿」。
	for (const [code, second] of [['24', '27'], ['26', '27'], ['26', '26']] as const) {
		const prefix = `核对 V2@2026-12-${code} `;
		const dates = `@2026-12-26@2026-12-${second}`;
		for (const middle of ['', ' 复核']) {
			const before = `${prefix}交稿@2026-12-26${middle}@2026-12-${second} 前确认`;
			changes.push({
				text: before, firstEdit: { before: '交稿', after: 'Draft', expected: before.replace('交稿', 'Draft ') },
				title: prefix + 'Draft' + middle + ' 前确认', from: 'Draft', to: '初稿',
			});
			for (const ending of ['前确认', '后确认']) {
				for (const extra of ['', ' @2026-12-30 再核对']) {
					for (const gap of ['', ' ']) {
						changes.push({
							text: before + extra,
							firstEdit: { before, after: `核对 V2${gap}${dates} ${ending}`, expected: `核对 V2 ${dates} ${ending}${extra}` },
							title: '核对 V2 ' + ending + (extra ? ' 再核对' : ''), from: 'V2', to: '初稿',
						});
					}
				}
			}
		}
	}
	for (const [before, after, expected, title] of [
		['V1@2026-12-26 V2@2026-12-26 交稿@2026-12-26', 'V1@2026-12-26 V2@2026-12-26',
			'V1@2026-12-26 V2 @2026-12-26', 'V1@2026-12-26 V2'],
		['V2@2026-12-26 交稿@2026-12-26 复核@2026-12-27@2026-12-26', 'V2@2026-12-26@2026-12-27@2026-12-26',
			'V2 @2026-12-26@2026-12-27@2026-12-26', 'V2'],
		['V2@2026-12-26 交稿@2026-12-26@2026-12-27@2026-12-26 V3@2026-12-26', 'V2@2026-12-26@2026-12-27@2026-12-26 V3@2026-12-26',
			'V2 @2026-12-26@2026-12-27@2026-12-26 V3@2026-12-26', 'V2 V3@2026-12-26'],
	] as const) {
		changes.push({
			text: before + ' 前确认', firstEdit: { before, after, expected: expected + ' 前确认' },
			title: title + ' 前确认', from: 'V2', to: '初稿',
		});
	}
	changes.push({
		text: '交稿@2026-12-26 前确认', title: 'V2@2026-12-26 Draft 后确认', from: 'Draft', to: '初稿',
		firstEdit: {
			before: '交稿@2026-12-26 前确认', after: 'V2@2026-12-26 Draft@2026-12-26 后确认',
			expected: 'V2@2026-12-26 Draft @2026-12-26 后确认',
		},
	}, {
		text: '交稿@2026-12-26 复核@2026-12-26 前确认', title: 'V2@2026-12-26 Draft 后确认', from: 'Draft', to: '初稿',
		firstEdit: {
			before: '交稿@2026-12-26 复核@2026-12-26 前确认', after: 'V2@2026-12-26 Draft@2026-12-26@2026-12-26 后确认',
			expected: 'V2@2026-12-26 Draft @2026-12-26@2026-12-26 后确认',
		},
	}, {
		text: '交稿@2026-12-26@2026-12-27 前确认', title: 'Draft Review V2@2026-12-27 前确认', from: 'Review', to: '复核',
		firstEdit: {
			before: '交稿@2026-12-26@2026-12-27', after: 'Draft@2026-12-26 Review@2026-12-27 V2@2026-12-27',
			expected: 'Draft @2026-12-26 Review @2026-12-27 V2@2026-12-27 前确认',
		},
	});
	for (const suffix of suffixes) {
		const display = '核对 (https://example.org/)';
		changes.push({
			text: display + '📅2026-12-26' + suffix + ' [[2026-12-25]]',
			display, title: display + suffix, from: ')', to: ') 初稿 ',
			daily: { display: display + ' [[2026-12-25]]', title: display + suffix + ' [[2026-12-25]]' },
		});
	}

	// 两侧编号近似时，分别只改中间词、同时改动行首和行尾。第二次改字必须仍只选中间词。
	function betweenCodes(left: string, right: string, before: string, after: string, second: string, review: string) {
		const prefix = `${left}@2026-12-26${before}`;
		const suffix = `${after}${right}@2026-12-26`;
		const text = `核对 ${prefix}交稿@2026-12-26${second}${suffix}${review} 前确认`;
		for (const both of [false, true]) {
			const start = (both ? '查阅 ' : '核对 ') + prefix;
			const ending = both ? ' 后确认' : ' 前确认';
			const end = suffix + review + ending;
			const input = `${start}${right}@2026-12-26${second}${end}`;
			const expected = `${start}${right} @2026-12-26${second}${end}`;
			const title = start + right + (second.startsWith(' 复核') ? ' 复核' : '') + suffix + (review ? ' 复核' : '') + ending;
			changes.push({
				text, title, from: ' ' + right + ' ', to: ' 初稿 ',
				firstEdit: both ? { before: text, after: input, expected } : { before: '交稿', after: right, expected },
			});
		}
	}
	for (const name of ['Draft', 'V2', 'v_7']) {
		for (const separator of [' ', ' 与 ']) {
			for (const review of ['', ' 复核@2026-12-26', ' 复核@2026-12-27']) {
				betweenCodes(name, name, separator, separator, '', review);
			}
		}
	}
	for (const left of ['Draft', 'Build']) {
		for (const middle of ['', ' 复核']) {
			for (const second of ['@2026-12-26', '@2026-12-27']) {
				betweenCodes(left, 'V2', ' 和 ', ' 对比 ', middle + second, '');
			}
		}
	}

	const names = ['Draft', 'V2', 'v_7', 'Build'];
	const day = '@2026-12-26';
	for (const name of names) {
		for (const word of ['交稿 复核', '交稿 材料', '交稿 / 复核', '交稿材料', '交付 复核', '交稿']) {
			for (const right of ['', ' V2' + day, ' Draft' + day]) {
				for (const second of [day, '@2026-12-27']) {
					const before = `核对 ${name}${day} 交稿${day} ${word}${second}${right} 前确认`;
					for (const ending of ['前确认', '后确认']) {
						const after = `核对 ${name}${day} ${word}${second}${right} ${ending}`;
						changes.push({
							label: '扣除完整间隔 ' + after, text: before,
							firstEdit: { before, after, expected: after.replace(day, ' ' + day), nextDue: '2027-01-02' },
							title: `核对 ${name} ${word}${right} ${ending}`, from: name, to: '初稿',
						});
					}
				}
			}
		}
	}
	// 原文和输入结果都相同，只有实际删除的选区能区分留下的是哪一个 @ 日期。
	for (const removeCode of [true, false]) {
		const before = `核对 V2${day} 交稿${day} 交稿 复核@2026-12-27 Build${day} 前确认`;
		const after = `核对 V2${day} 交稿 复核@2026-12-27 Build${day} 前确认`;
		changes.push({
			label: removeCode ? '选中编号日期和交稿' : '选中排期和交稿', text: before,
			selection: removeCode ? [5, 19] : [19, 33],
			firstEdit: { before, after, expected: removeCode ? after.replace(day, ' ' + day) : after,
				due: removeCode ? '2026-12-26' : '2026-12-27', nextDue: removeCode ? '2027-01-02' : '2027-01-03' },
			title: `核对 V2${removeCode ? '' : day} 交稿 复核 Build${day} 前确认`, from: removeCode ? 'V2' : '交稿', to: '初稿',
		});
	}
	for (const name of ['', ...names]) {
		const start = name ? `核对 ${name}${day} 交稿` : '核对 交稿';
		for (const date of ['@2026-12-24', '@2026-12-29']) {
			for (const hidden of [' ' + date, ' ' + date + ' [[发版说明]]', ' ' + date + '@2026-12-30', ' @2026-12-27', '']) {
				const review = hidden ? '' : ' 复核' + date;
				const before = start + day + review + ' 前确认';
				for (const ending of ['前确认', '后确认']) {
					const after = start + date + review + ' ' + ending;
					const display = start + (review ? ' 复核 ' : ' ') + ending;
					changes.push({
						label: '改可见日期 ' + after + '，隐藏 ' + hidden, text: before, hidden, display,
						firstEdit: { before, after, expected: after + hidden, due: date.slice(1),
							nextDue: date.endsWith('24') ? '2026-12-31' : '2027-01-05' },
						title: display + (hidden.includes('[[') ? ' [[发版说明]]' : ''), from: '交稿', to: '初稿',
					});
				}
			}
		}
	}
	for (const name of names) {
		// 保留编号与排期之间的「交稿」，只删排期或原位改日期。没有后续排期时才补回原日期。
		for (const review of ['', ' 复核@2026-12-27']) {
			const start = `核对 ${name}${day} 交稿`;
			const before = start + day + review + ' 前确认';
			for (const ending of ['前确认', '后确认']) {
				for (const replacement of ['', '@2026-12-24', '@2026-12-29']) {
					const after = `${start}${replacement}${review} ${ending}`;
					const expected = replacement || review ? after : after + ' ' + day;
					const due = replacement ? replacement.slice(1) : review ? '2026-12-27' : '2026-12-26';
					changes.push({
						label: `保留交稿 ${name} ${replacement || '删日期'}${review} ${ending}`, text: before,
						firstEdit: { before, after, expected, due },
						title: start + (review ? ' 复核 ' : ' ') + ending, from: '交稿', to: '初稿',
					});
				}
			}
		}
		// 删去编号日期和「交稿」，其后的两个排期都还在。另测异日编号和手动留空格。
		for (const word of ['交付', '交付材料', '复核']) {
			for (const second of [day, '@2026-12-27']) {
				for (const extra of ['', ' @2026-12-30 再核对']) {
					// 第二个排期分开左右两个编号。左侧删掉日期和「交稿」时，右侧编号始终完整。
					for (const right of names) {
						const middle = ` ${word}${second} ${right}${day} `;
						const before = `核对 ${name}${day} 交稿${day}${middle}前确认${extra}`;
						for (const ending of ['前确认', '后确认']) {
							const after = `核对 ${name}${day}${middle}${ending}${extra}`;
							changes.push({
								label: `保留右侧编号 ${name} ${word}${second} ${right} ${ending}${extra}`, text: before,
								firstEdit: { before, after, expected: after.replace(day, ' ' + day) },
								title: `核对 ${name} ${word} ${right}${day} ${ending}` + (extra ? ' 再核对' : ''), from: name, to: '初稿',
							});
						}
					}
					const variants: [string, string, string][] = [[day, '', '前确认'], [day, '', '后确认']];
					if (word !== '复核') variants.push(['@2026-12-24', '', '前确认'], [day, ' ', '前确认']);
					for (const [code, gap, ending] of variants) {
						const before = `核对 ${name}${code} 交稿${day} ${word}${second} 前确认${extra}`;
						const after = (space: string) => `核对 ${name}${space}${day} ${word}${second} ${ending}${extra}`;
						changes.push({
							label: `删除编号日期 ${name} ${code.slice(-2)} ${gap ? '留空格' : '紧贴'} ${word} ${second.slice(-2)} ${ending}${extra ? ' 再核对' : ''}`,
							text: before,
							firstEdit: { before, after: after(gap), expected: after(' ') },
							title: `核对 ${name} ${word} ${ending}` + (extra ? ' 再核对' : ''), from: name, to: '初稿',
						});
					}
				}
			}
		}
		// 插入编号时只改尾词、只改编号日期、保留单个排期等对照。
		for (const [code, second, ending] of [
			[day, day, '后确认'], [day, day, '前确认'], [day, '@2026-12-27', '后确认'],
			['@2026-12-24', day, '后确认'], [day, '', '后确认'],
		] as const) {
			const dates = '交稿' + day + (second ? ' 复核' + second : '');
			const before = `核对 ${dates} 前确认`;
			const after = `核对 ${name}${code} ${dates} ${ending}`;
			changes.push({
				label: `插入编号 ${name}${code} ${second || '无复核'} ${ending}`, text: before,
				firstEdit: { before, after, expected: after },
				title: `核对 ${name}${code} 交稿` + (second ? ' 复核 ' : ' ') + ending, from: '交稿', to: '初稿',
			});
		}
		for (const n of [254, 255, 256, 1023]) {
			const prefix = 'V1@2026-12-24 '.repeat(n);
			const before = `核对 ${prefix}交稿${day} 前确认`;
			for (const word of ['Draft', '交稿']) {
				const start = `查阅 ${prefix}${name}${day} ${word}`;
				const after = start + day + ' 后确认';
				const expected = start + (word === 'Draft' ? ' ' : '') + day + ' 后确认';
				changes.push({
					label: `插入编号 ${name}，${n} 个异日编号，${word}`, text: before,
					firstEdit: { before, after, expected }, title: start + ' 后确认', from: ' ' + word + ' ', to: ' 初稿 ',
				});
			}
		}
	}

	const reviewDay = '@2026-12-27';
	const mixed = day + '@2026-12-29';
	const leftCode = '核对 V2' + day + ' 交稿';
	const rightCode = ' Build' + day + ' 复核';
	it.each(['核对', '📝查阅'])('三段同日同词删一段，行首为「%s」时无来源保留排期，有来源尊重选区', (head) => {
		const part = day + ' 交稿';
		const raw = '- [ ] 核对 V2' + part.repeat(3) + ' 前确认';
		const input = head + ' V2' + part.repeat(2) + ' 前确认';
		const origins = (cut: number) => Array.from({ length: input.length }, (_, i) => {
			const j = i - head.length + '核对'.length;
			return i < head.length ? -1 : j < cut ? j : j + part.length;
		});
		const first = '核对 V2'.length;
		const saved = '- [ ] ' + input.replace(day, ' ' + day);
		expect(setText(raw, input, origins(first))).toBe(saved);
		expect(setText(raw, input, origins(first + part.length))).toBe('- [ ] ' + input);
		expect(setText(raw, input, origins(first + part.length).slice(1))).toBe(saved);
		const actual = setText(raw, input)!;
		expect(actual).toBe(saved);
		expect(setDue(actual, '2026-12-30')).toBe(saved.replace(day, '@2026-12-30'));
		expect(nextInstanceLine(actual, '2027-01-02')).toBe(saved.replace(day, '@2027-01-02'));
		expect(removeDue(actual)).toBe('- [ ] ' + head + ' V2 交稿 交稿 前确认');
	});

	it.each([day, day + day, mixed, day + '、@2026-12-29'])('删去 %s 并改一个词，保留两份同词、前段排期和两侧编号', (cut) => {
		for (const end of [reviewDay + ' 完', ' 完']) {
			for (const [left, right, change, replacement] of [
				[leftCode, ' 交稿 复核', '复核', '查阅'],
				[leftCode, '、交稿 复核', '复核', '查阅'],
				[leftCode, rightCode, '交稿', '初稿'],
				[leftCode, ' 复核' + rightCode, '交稿', '初稿'],
				[leftCode + day + ' 交稿', ' 复核', '交稿', '初稿'],
			] as const) {
				const raw = '- [ ] ' + left + cut + right + end;
				const plain = left + right + end, pos = plain.lastIndexOf(change);
				const input = plain.slice(0, pos) + replacement + plain.slice(pos + change.length);
				const origins = Array.from({ length: input.length }, (_, i) =>
					i >= pos && i < pos + change.length ? -1 : i < left.length ? i : i + cut.length);
				const early = left !== leftCode;
				const first = early ? '交稿' + day : end.includes(reviewDay) ? reviewDay : ' ' + day;
				const saved = '- [ ] ' + input + (first === ' ' + day ? first : '');
				expect(setText(raw, input, origins)).toBe(saved);
				expect(setText(raw, input, origins.slice(1))).toBe(saved);
				const actual = setText(raw, input)!;
				expect(actual).toBe(saved);
				expect(setDue(actual, '2026-12-30')).toBe(saved.replace(first, first.replace(/@.*/, '@2026-12-30')));
				expect(removeDue(actual)).toBe('- [ ] ' + input.replace('交稿' + day, '交稿').replace(reviewDay, ''));
			}
		}
	});

	it.each(['', ' ', '、', ' / '])('删去以「%s」相隔的两个排期，再改同词或后文，改期和续期跳过编号', (separator) => {
		const line = (text: string) => '- [ ] ' + text + ' 🔁 every week ^ref';
		for (const cut of [day + separator + day, day + separator + '@2026-12-29']) {
			for (const later of [reviewDay, '']) for (const [before, after, word, replacement] of [
				[' 交稿 交稿 复核', ' 交稿 交稿 复审', '核', '审'],
				[' 交稿 复核', ' 初稿 复核', '交', '初'],
				[' 交稿 复核', ' 📝初稿待审 复核', '交稿', '📝初稿待审'],
			] as const) {
				const raw = line(leftCode + cut + before + later + ' 完');
				const input = leftCode + after + later + ' 完';
				const pos = leftCode.length + before.indexOf(word);
				const origins = Array.from({ length: input.length }, (_, i) => {
					if (i < leftCode.length) return i;
					if (i < pos) return i + cut.length;
					return i < pos + replacement.length ? -1 : i + cut.length + word.length - replacement.length;
				});
				const target = later || ' ' + day;
				const saved = line(input + (later ? '' : target));
				const change = (date: string) => saved.replace(target, (later ? '' : ' ') + '@' + date);
				expect(setText(raw, input, origins)).toBe(saved);
				expect(setText(raw, input, origins.slice(1))).toBe(saved);
				expect(setText(raw, input, [1, ...origins.slice(1)])).toBe(saved);
				expect(setText(raw, input, [...origins.slice(0, -1), 0])).toBe(saved);
				const actual = setText(raw, input)!;
				expect(actual).toBe(saved);
				expect(setDue(actual, '2026-12-30')).toBe(change('2026-12-30'));
				const next = later ? '2027-01-03' : '2027-01-02';
				expect(nextInstanceLine(actual, next)).toBe(change(next).replace(' ^ref', ''));
				expect(removeDue(actual)).toBe(line(leftCode + after + ' 完'));
			}
		}
	});

	it.each([2, 3, 12])('排期右侧有 %i 份同词，后文改了两处时按完整份数区分删左和删右', (count) => {
		const repeated = ' 交稿'.repeat(count);
		const raw = '- [ ] ' + leftCode + day + day + repeated + ' 复核 待发' + reviewDay + ' 完';
		const tail = ' 回看通知 定稿' + reviewDay + ' 完';
		const both = leftCode + repeated + tail;
		const oneLess = '核对 V2' + day + repeated + tail;
		expect(setText(raw, both)).toBe('- [ ] ' + both);
		expect(setText(raw, oneLess)).toBe('- [ ] ' + oneLess.replace(day, ' ' + day));
	});

	it.each([' 交稿，送审 复核', ' 交稿 初审 复审'])('删去排期并把重复短语改为「%s」，保留编号和右侧排期位置', (changed) => {
		const line = (text: string) => '- [ ] ' + text + ' 🔁 every week ^ref';
		for (const gap of [' 交稿 送审', ' 交稿、送审']) for (const count of [1, 3]) for (const later of [reviewDay, '']) {
			const left = '核对 V2' + day + gap;
			const before = left + day + gap.repeat(count) + ' 复核' + later + ' 完';
			const input = left + gap.repeat(count - 1) + changed + later + ' 完';
			const origins = Array.from({ length: input.length }, (_, i) => {
				const j = i < left.length ? i : i + day.length;
				return input[i] === before[j] ? j : -1;
			});
			const target = later || ' ' + day;
			const saved = line(input + (later ? '' : target));
			const actual = setText(line(before), input)!;
			expect(actual).toBe(saved);
			for (const map of [origins, origins.slice(1), [1, ...origins.slice(1)], [...origins.slice(0, -1), 0]]) {
				expect(setText(line(before), input, map)).toBe(saved);
			}
			const next = later ? '2027-01-03' : '2027-01-02';
			const change = (date: string) => saved.replace(target, (later ? '' : ' ') + '@' + date);
			expect(parseTaskLine(actual)?.due).toBe(later ? '2026-12-27' : '2026-12-26');
			expect(setDue(actual, '2026-12-30')).toBe(change('2026-12-30'));
			expect(nextInstanceLine(actual, next)).toBe(change(next).replace(' ^ref', ''));
			expect(removeDue(actual)).toBe(line(input.replace(reviewDay, '')));
		}
	});

	function checkSeparatorEdit(left: string, cut: string, right: string, from: string, to: string, tail: string) {
		const line = (text: string) => '- [ ] ' + text + ' 🔁 every week ^ref';
		const raw = line(left + cut + right + from + tail);
		const input = left + right + to + tail;
		const pos = left.length + right.length;
		const origins = Array.from({ length: input.length }, (_, i) => {
			if (i < left.length) return i;
			if (i < pos) return i + cut.length;
			return i < pos + to.length ? -1 : i + cut.length + from.length - to.length;
		});
		// 第二个 2 指向第一个 2，字符相同但来源逆序。
		const reversed = origins.slice();
		const second = input.indexOf(day) + 3;
		reversed[second] = second - 2;
		const actual = setText(raw, input)!;
		expect(actual).toBe(line(input));
		for (const map of [origins, origins.slice(1), [1, ...origins.slice(1)], reversed]) {
			expect(setText(raw, input, map)).toBe(line(input));
		}
		expect(parseTaskLine(actual)?.due).toBe('2026-12-27');
		expect(setDue(actual, '2026-12-30')).toBe(line(input.replace(reviewDay, '@2026-12-30')));
		expect(nextInstanceLine(actual, '2027-01-03')).toBe(line(input.replace(reviewDay, '@2027-01-03')).replace(' ^ref', ''));
		expect(removeDue(actual)).toBe(line(input.replace(reviewDay, '')));
	}

	it.each(['\u{10100}', '\u{10101}', '\u{10102}', '、'])('删排期后以「%s」为词界，另改句尾标点仍保留编号', (sep) => {
		const gap = sep + '交稿';
		const left = '核对 V2' + day + gap;
		const right = gap + ' 归档' + reviewDay;
		checkSeparatorEdit(left, day, right + ' 完', '。', '！', '');
		// 改两处，不能靠单处替换推断来源，仍需在接缝识别完整词界。
		const input = left + right + ' 好！';
		expect(setText('- [ ] ' + left + day + right + ' 完。', input)).toBe('- [ ] ' + input);
	});

	it.each(['改首份', '改末份', '尾段同首词', '尾段不同首词'] as const)('删排期并改一处重复短语分隔，%s 时不拆编号', (kind) => {
		// 分别覆盖两个标点共用高代理项、共用低代理项，以及替换前后宽度不同。
		for (const [from, to] of [
			[' ', '，'], ['、', '，'], ['\u{10100}', '\u{10101}'], ['\u{1104B}', '\u{1144B}'], ['，', ' \u{10102}'],
		] as const) {
			const gap = ' 交稿' + from + '送审';
			const left = '核对 V2' + day + gap;
			const right = (kind === '改末份' ? gap : '') + ' 交稿';
			const rest = { 改首份: gap, 改末份: '', 尾段同首词: ' 交稿', 尾段不同首词: ' 交付' }[kind];
			const tail = '送审' + rest + ' 复核' + reviewDay + ' 完';
			for (const cut of [day, day + '\u{10100}' + day]) {
				checkSeparatorEdit(left, cut, right, from, to, tail);
			}
		}
	});

	it('删同日重复段并改标点时，编号和排期都可能被删，只有有效选区能指定保留编号', () => {
		const part = day + ' 交稿';
		const head = '核对 V2', tail = ' 归档' + reviewDay + ' 完';
		const raw = '- [ ] ' + head + part + part + tail + '。';
		const input = head + part + tail + '！';
		const origins = Array.from({ length: input.length }, (_, i) =>
			i === input.length - 1 ? -1 : i < head.length + part.length ? i : i + part.length);
		expect(setText(raw, input, origins)).toBe('- [ ] ' + input);
		const saved = '- [ ] ' + input.replace(day, ' ' + day);
		expect(setText(raw, input)).toBe(saved);
		expect(setText(raw, input, origins.slice(1))).toBe(saved);
	});

	it('两份短语紧贴且没有词界时，仍按相接后的完整原文保留编号', () => {
		const head = '核对 V2' + day + '交稿';
		const raw = '- [ ] ' + head + day + day + '交稿 归档' + reviewDay + ' 完';
		const input = head + '交稿 归档@2026-12-28 好';
		expect(setText(raw, input)).toBe('- [ ] ' + input);
	});

	it.each([' 交', ' '])('多个同日编号与间隔「%s」匹配时，后文扫描次数至多线性增长', (gap) => {
		const code = ' V2' + day;
		for (const n of [32, 128]) {
			const rest = (code + ' 交稿').repeat(n) + reviewDay + ' 完';
			const raw = '- [ ] 核对' + code + gap + day + gap.repeat(n) + ' 归档' + rest;
			const input = '查阅' + code + ' 交稿' + rest;
			// 用正偏移比较次数约束耗时，避免机器负载影响。空格能整份匹配，「交」只是「交稿」的前缀。
			const probe = vi.spyOn(String.prototype, 'startsWith');
			const saved = setText(raw, input);
			const scans = probe.mock.calls.filter(([part, offset]) => part === gap && offset && offset > 0).length;
			probe.mockRestore();
			expect(saved).toBe('- [ ] ' + input.replace(day, ' ' + day));
			expect(scans).toBeLessThanOrEqual(gap === ' ' ? 4 * (n + 1) : 0);
		}
	});

	it('改字与删除之间还隔着一个同日排期，按原位保留该排期及两边编号', () => {
		const end = ' 交稿' + rightCode + reviewDay + ' 完';
		const raw = '- [ ] ' + leftCode + day + ' 交稿' + mixed + end;
		const input = '核对 V2' + day + ' 发货通知' + day + ' 交稿' + end;
		const saved = setText(raw, input)!;
		expect(saved).toBe('- [ ] ' + input);
		expect(setDue(saved, '2026-12-30')).toBe('- [ ] ' + input.replace('通知' + day, '通知@2026-12-30'));
		expect(removeDue(saved)).toBe('- [ ] 核对 V2' + day + ' 发货通知 交稿 交稿' + rightCode + ' 完');
	});

	it.each([
		{ head: leftCode + day + ' 交稿 复核', cut: day, tail: ' 前确认',
			first: '交稿' + day, cleared: leftCode + ' 交稿 复核 前确认' },
		{ head: leftCode + mixed + '前复核', cut: day, tail: rightCode + reviewDay + ' 前确认',
			first: '交稿' + day, cleared: leftCode + '前复核' + rightCode + ' 前确认' },
		{ head: '核对', cut: day, tail: rightCode + reviewDay + ' 前确认',
			first: reviewDay, cleared: '核对' + rightCode + ' 前确认' },
		{ head: '核对', cut: day + day, tail: rightCode + ' 前确认',
			first: ' ' + day, cleared: '核对' + rightCode + ' 前确认' },
		{ head: '核对', cut: mixed, tail: rightCode + reviewDay + ' 前确认',
			first: reviewDay, cleared: '核对' + rightCode + ' 前确认' },
		...[' ', '、', ' / ', '，', ',\t', '、' + day + ' / '].flatMap((gap) => [reviewDay, ''].map((later) => ({
			head: '📝核对', cut: day + gap + '@2026-12-29', tail: rightCode + later + ' 前确认',
			first: later || ' ' + day, cleared: '📝核对' + rightCode + ' 前确认',
		}))),
	])('从「$head」后只删 $cut，保留两侧编号，改期和续期只改首个剩余排期', ({ head, cut, tail, first, cleared }) => {
		const before = head + cut + tail, input = head + tail;
		const line = (text: string) => '- [ ] ' + text + ' 🔁 every week ^ref';
		const raw = line(before);
		const origins = Array.from({ length: input.length }, (_, i) => i < head.length ? i : i + cut.length);
		const saved = line(first === ' ' + day ? input + first : input);
		const change = (date: string) => saved.replace(first, first.slice(0, first.indexOf('@')) + '@' + date);
		expect(setText(raw, input, origins)).toBe(saved);
		expect(setText(raw, input, origins.slice(1))).toBe(saved);
		expect(setText(raw, input, [1, ...origins.slice(1)])).toBe(saved);
		const actual = setText(raw, input)!;
		expect(actual).toBe(saved);
		expect(setDue(actual, '2026-12-30')).toBe(change('2026-12-30'));
		const next = first === reviewDay ? '2027-01-03' : '2027-01-02';
		expect(nextInstanceLine(actual, next)).toBe(change(next).replace(' ^ref', ''));
		expect(removeDue(actual)).toBe(line(cleared));
	});

	it.each([
		['前确认', '后确认'], ['12-21', '12-22'], ['12-27', '12-28'], ['核对', '查阅'],
	])('删后段或仅留右侧编号时同时把 %s 改成 %s，保留未动的编号和排期', (word, replacement) => {
		const head = '早查@2026-12-21 ';
		const tail = rightCode + reviewDay + ' 前确认';
		for (const dates of [day, day + day, mixed]) {
			for (const [left, cut, right] of [
				[leftCode + dates + ' 交稿 复核', day, tail],
				[leftCode + dates + ' 交稿', day, ' 前确认'],
				[leftCode + dates + '前复核', day, ' 前确认' + rightCode + reviewDay + ' 待审'],
				['核对', dates, tail],
			] as const) {
				const start = head + left;
				if (!(start + right).includes(word)) continue;
				const raw = '- [ ] ' + start + cut + right;
				const { node, tracker, edit, destroy } = trackedInput(start + cut + right);
				edit(start.length, start.length + cut.length);
				const at = node.value.indexOf(word);
				edit(at, at + word.length, replacement);
				const input = (start + right).replace(word, replacement);
				expect(node.value).toBe(input);
				const origins = tracker.read(input)!;
				expect(setText(raw, input, origins)).toBe('- [ ] ' + input);
				expect(setText(raw, input, origins.slice(1))).toBe('- [ ] ' + input);
				expect(setText(raw, input)).toBe('- [ ] ' + input);
				destroy();
			}
		}
	});

	const removedDates: TitleChange[] = [];
	for (const name of names) for (const dates of [day, day + day, day + '@2026-12-29']) {
		const left = `核对 ${name}${day} 交稿`;
		for (const right of [' 交稿 复核', ' 交稿 / 复核', '前复核', '再提交']) {
			for (const review of [reviewDay, '']) {
				const before = left + dates + right + review + ' 前确认';
				for (const tail of right.startsWith(' ') ? [' 前确认'] : [' 前确认', ' 后确认']) {
					const after = left + right + review + tail;
					removedDates.push({
						text: before, title: left + right + tail, from: '核对', to: '查阅',
						firstEdit: { before, after, expected: review ? after : after + ' ' + day, appended: !review,
							due: review ? '2026-12-27' : '2026-12-26', nextDue: review ? '2027-01-03' : '2027-01-02' },
					});
				}
			}
		}
	}
	it('另一处改期时仍保留编号，紧贴排期的首词必须完整保留', () => {
		const left = `核对 V2${day} 交稿`;
		for (const dates of [day, day + day, day + '@2026-12-29']) {
			const line = '- [ ] ' + left + dates + '前复核 前确认' + reviewDay + ' 结束';
			for (const separator of [' ', '、']) {
				const input = left + '前复核' + separator + '后确认@2026-12-28 结束';
				expect(setText(line, input)).toBe('- [ ] ' + input);
			}
			const extended = left + '前复核完 后确认' + reviewDay + ' 结束';
			expect(setText(line, extended)).toBe('- [ ] ' + extended.replace(day, ' ' + day));
		}
	});
	it('改动另一段日期并删除连续排期，左右两侧的同日编号都保留', () => {
		const left = `早查@2026-12-21 核对 V2${day} 交稿`;
		for (const dates of [day + day, day + '@2026-12-29']) {
			for (const right of [' 交稿 复核', '前复核']) {
				const end = right + ' Build' + day + ' 校对' + reviewDay + ' 前确认';
				const line = '- [ ] ' + left + dates + end;
				for (const input of [left.replace('12-21', '12-22') + end, left + end.replace('12-27', '12-28')]) {
					expect(setText(line, input)).toBe('- [ ] ' + input);
				}
			}
		}
	});

	const wordChanges: TitleChange[] = [];
	for (const [left, right] of [['交稿', '初稿'], ['交稿', '审稿'], ['整理', '重新整理'], ['确认', '待确认'],
		['交稿', '交付'], ['整理', '整理完']] as const) {
		const base = `核对 V2${day} ${left}`;
		for (const seq of [day, day + day, day + '@2026-12-29']) {
			for (const review of ['', ' 复核' + reviewDay, ' 复核' + reviewDay + '@2026-12-28',
				' 复核' + reviewDay + ' Final' + day + ' 审核@2026-12-29']) {
				const end = review + ' 前确认';
				const before = base + seq + ' ' + right + end, after = base + end;
				const title = base + end.replace(/@2026-12-2[789]/g, '');
				for (const mapped of [false, true]) {
					wordChanges.push({
						text: before, title, from: left, to: '查验', selection: mapped ? [base.length, before.length - end.length] : undefined,
						firstEdit: { before, after, expected: review ? after : after + ' ' + day, appended: !review,
							due: review ? '2026-12-27' : '2026-12-26', nextDue: review ? '2027-01-03' : '2027-01-02' },
					});
				}
			}
		}
	}
	for (const name of names) for (const right of ['', ' V2' + day, ' Draft' + day]) {
		for (const second of [day, reviewDay]) for (const ending of ['前确认', '后确认']) {
			for (const [word, changed] of [['交稿 复核', '交稿 确认'], ['交稿 材料', '交稿 文件'], ['交稿 / 复核', '交稿 / 确认']] as const) {
				const before = `核对 ${name}${day} 交稿${day} ${word}${second}${right} 前确认`;
				for (const kept of [word, changed]) {
					const after = `核对 ${name}${day} ${kept}${second}${right} ${ending}`;
					wordChanges.push({
						text: before, title: `核对 ${name} ${kept}${right} ${ending}`, from: name, to: '查验',
						firstEdit: { before, after, expected: after.replace(day, ' ' + day), nextDue: '2027-01-02' },
					});
				}
			}
		}
	}
	it('以完整词区分删左和删右，标点、行尾或后文再改字均不拆词', () => {
		for (const separator of [' ', '、', '/', '，']) {
			const base = '核对 V2' + day;
			for (const anchor of ['', reviewDay, day, day + reviewDay]) {
				for (const replacement of ['确认', '整理']) {
					const input = base + ' 整理' + separator + replacement + (anchor ? anchor + ' 后确认' : '');
					const line = (word: string) => '- [ ] ' + base + ' 整理' + (anchor.startsWith(day) ? anchor : day) + ' ' + word
						+ separator + '复核' + (anchor ? anchor + ' 前确认' : '');
					expect(setText(line('整理'), input)).toBe('- [ ] ' + input.replace(day, ' ' + day));
					for (const word of ['整理完', '重新整理']) {
						expect(setText(line(word), input)).toBe('- [ ] ' + input + (anchor ? '' : ' ' + day));
						expect(setText(line(word), input.replace('整理', word))).toBe('- [ ] ' + input.replace('整理', word).replace(day, ' ' + day));
					}
				}
			}
		}
	});
	const removedWords: TitleChange[] = [];
	for (const name of names) {
		const start = `核对 ${name}${day} 交稿`;
		for (const word of ['待', '待定', '提交', '材料']) {
			for (const right of ['', ' Build' + day, ' Draft' + day]) {
				const before = `${start}${day} ${word} 复核@2026-12-27${right} 前确认`;
				for (const ending of ['前确认', '后确认']) {
					const after = `${start} 复核@2026-12-27${right} ${ending}`;
					removedWords.push({
						text: before, title: `${start} 复核${right} ${ending}`, from: '交稿', to: '初稿',
						firstEdit: { before, after, expected: after, due: '2026-12-27', nextDue: '2027-01-03' },
					});
				}
			}
		}
	}
	it('删除不同词及其前面的连续排期，只为下一锚点或行尾实际留下的后文留位', () => {
		for (const seq of [day, day.repeat(2), day + '@2026-12-29']) {
			for (const review of ['', ' 复核@2026-12-27', ' 复核@2026-12-27@2026-12-28']) {
				const start = '核对 V2' + day + ' 交稿';
				const line = '- [ ] ' + start + seq + ' 待定' + review + ' 前确认';
				const input = start + review + ' 前确认';
				expect(setText(line, input)).toBe('- [ ] ' + input + (review ? '' : ' ' + day));
			}
		}
	});

	describe('改标题后逐步写回和撤销', () => {
		async function verifyTitle(sample: TitleChange & { path: string }) {
			const { path, text, title, from, to, firstEdit, display } = sample.path === DAILY ? { ...sample, ...sample.daily } : sample;
			const header = path === HOME ? HEADER : '## 待办\n';
			const source = (body: string) => header + '- [ ] ' + body + ' 🔁 every week ^ref\n  - [ ] 子项';
			const original = source(text + (sample.hidden ?? ''));
			const { plugin, contents } = await fixture({ [path]: original });
			const scheduled = () => plugin.index.tasksOn(firstEdit?.due ?? '2026-12-26')[0]!;
			let undoTitle;
			if (firstEdit) {
				const task = plugin.index.tasksOn('2026-12-26')[0]!;
				expect(editableTaskText(task)).toBe(text);
				const input = editableTaskText(task).replace(firstEdit.before, firstEdit.after);
				if (sample.selection) {
					const [start, end] = sample.selection;
					const { node, tracker, edit } = trackedInput(text);
					edit(start, end);
					expect(node.value).toBe(input);
					const origins = tracker.read(input)!;
					expect(origins[input.indexOf(day)]).toBe(start === 5 ? end : 5);
					expect(setText(task.raw, input, origins)).toBe(task.raw.replace(text, firstEdit.expected));
					expect(await plugin.actions.editTaskText(task, input, origins)).toBe(true);
				} else {
					expect(setText(task.raw, input)).toBe(task.raw.replace(text + (sample.hidden ?? ''), firstEdit.expected));
					expect(await plugin.actions.editTaskText(task, input)).toBe(true);
				}
				undoTitle = vi.mocked(showToast).mock.calls.at(-1)![1]!;
				expect(contents.get(path)).toBe(source(firstEdit.expected));
				await plugin.index.build();
				expect(scheduled().due).toBe(firstEdit.due ?? '2026-12-26');
				if (firstEdit.nextDue) {
					const due = firstEdit.due ?? '2026-12-26';
					const saved = source(firstEdit.expected);
					const undo = async () => {
						await vi.mocked(showToast).mock.calls.at(-1)![1]!();
						expect([...contents]).toEqual([[path, saved]]);
						await plugin.index.build();
					};
					expect(await plugin.actions.reschedule(scheduled(), '2026-12-30')).toBe(true);
					const update = (value: string, date: string) => firstEdit.appended
						? value.replace(' @' + due, ' @' + date) : value.replace(due, date);
					expect(contents.get(path)).toBe(update(saved, '2026-12-30'));
					await undo();
					expect(await plugin.actions.toggle(scheduled())).toBe(true);
					const done = saved.replace('[ ]', '[x]').replace('^ref', '✅ 2026-12-20 ^ref');
					const next = '- [ ] ' + update(firstEdit.expected, firstEdit.nextDue) + ' 🔁 every week';
					expect(contents.get(path)).toBe(done + '\n' + next);
					await undo();
				}
			}
			expect(scheduled().display).toBe(display ?? title);
			expect(await plugin.actions.clearDue(scheduled())).toBe(true);
			const undoClear = vi.mocked(showToast).mock.calls.at(-1)![1]!;
			expect(contents.get(path)).toBe(source(title));
			const reindex = async () => {
				await plugin.index.build();
				const [current] = path === HOME ? todayModel(plugin).inbox.items : plugin.index.tasksOn('2026-12-28');
				expect(current).toMatchObject({ due: undefined, repeat: 'every week' });
				for (const items of [todayModel(plugin).inbox.items, todoModel(plugin, 'month', TODAY).inbox]) {
					expect(items.map((t) => t.path)).toEqual(path === HOME ? [HOME] : []);
				}
				expect(plugin.index.tasksOn('2026-12-27')).toEqual([]);
				return current!;
			};
			const updated = await reindex();
			expect(removeDue(updated.raw, updated.isDaily)).toBe(updated.raw);
			expect(await plugin.actions.editTaskText(updated, editableTaskText(updated).replace(from, to))).toBe(true);
			const undoEdit = vi.mocked(showToast).mock.calls.at(-1)![1]!;
			const renamed = title.replace(from, to);
			const edited = source(renamed);
			expect(contents.get(path)).toBe(edited);
			expect(await plugin.actions.toggle(await reindex())).toBe(true);
			await plugin.index.build();
			const [next] = plugin.index.tasksOn(path === HOME ? '2026-12-27' : '2027-01-04');
			expect(next?.path).toBe(path === HOME ? HOME : plugin.index.dailyPath('2027-01-04'));
			expect(next?.raw).toBe(`- [ ] ${renamed} 🔁 every week` + (path === HOME ? ' 📅 2026-12-27' : ''));
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect([...contents]).toEqual([[path, edited]]);
			await undoEdit();
			expect([...contents]).toEqual([[path, source(title)]]);
			await undoClear();
			if (firstEdit) {
				expect([...contents]).toEqual([[path, source(firstEdit.expected)]]);
				if (!undoTitle) throw new Error('首次改标题没有撤销操作');
				await undoTitle();
			}
			expect([...contents]).toEqual([[path, original]]);
		}
		matrix([HOME, DAILY].flatMap((path) => changes.map((change) => ({ path, ...change }))))(
			'清除后改标题不会再排期，续期和撤销沿用清除后的日期', verifyTitle);
		matrix([HOME, DAILY].flatMap((path) => removedWords.map((change) => ({ path, ...change }))))(
			'无选区删除排期和不同词，左侧编号不参与改期、清除和续期', verifyTitle);
		matrix([HOME, DAILY].flatMap((path) => removedDates.map((change) => ({ path, ...change }))))(
			'只删排期并保留两侧正文，同词和紧贴中文均保留原编号', verifyTitle);
		matrix([HOME, DAILY].flatMap((path) => wordChanges.map((change) => ({ path, ...change }))))(
			'同词改后文和不同词共享词尾，按实际选区或完整词保留日期', verifyTitle);
	});

	it.each([HOME, DAILY].flatMap((path) => [
		{ path, fields: '[[www.example.org/2026-12-25.md#段|周五]] 🔁 every week' },
		{ path, fields: '🔁 every week [[日记/2026-12-25|周四]]' },
		{ path, fields: '[[日记/2026-12-25|周四]] 🔁 every week' },
		{ path, fields: '🔁 every week [[2026-12-25]]' },
		{ path, fields: '[[2026-12-25]] 🔁 every week' },
	]))('$path 改期后按 $fields 的格式续期，保留子项与原行并可逐次撤销', async ({ path, fields }) => {
		const header = path === HOME ? HEADER : '## 待办\n';
		const original = header + '- [ ] 交稿 ' + fields + ' ^ref\n  - [ ] 子项';
		const { plugin, contents } = await fixture({ [path]: original });
		const task = plugin.index.tasksOn(path === DAILY ? '2026-12-28' : '2026-12-25')[0]!;
		expect(await plugin.actions.reschedule(task, '2026-12-29')).toBe(true);
		const undoMove = vi.mocked(showToast).mock.calls.at(-1)![1]!;
		await plugin.index.build();
		const destination = path === DAILY ? plugin.index.dailyPath('2026-12-29')! : path;
		const moved = contents.get(destination)!;
		if (path === DAILY) {
			expect(contents.get(path)).not.toContain('交稿');
			expect(moved).toContain(original.slice(header.length));
		} else expect(moved).toBe(original.replace('2026-12-25', '2026-12-29'));
		expect(await plugin.actions.toggle(plugin.index.tasksOn('2026-12-29')[0]!)).toBe(true);
		const done = moved.replace('[ ]', '[x]').replace('^ref', '✅ 2026-12-20 ^ref');
		if (path === DAILY) {
			expect(contents.get(destination)).toBe(done);
			await plugin.index.build();
			expect(plugin.index.tasksOn('2027-01-05')[0]).toMatchObject({ raw: '- [ ] 交稿 ' + fields, due: undefined });
		} else expect([...contents]).toEqual([[path, done + '\n- [ ] 交稿 ' + fields.replace('2026-12-25', '2027-01-05')]]);
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(contents.get(destination)).toBe(moved);
		await undoMove();
		expect([...contents]).toEqual([[path, original]]);
	});

	it.each([HOME, DAILY].flatMap((path) => [
		{ path, fields: '🔁 every week [[日记/2026-12-25|周四]]', due: '2026-12-25', title: '交稿 周四' },
		{ path, fields: '[[日记/2026-12-25|周四]] 🔁 every week', due: '2026-12-25', title: '交稿 周四' },
		{ path, fields: '🔁 every week [[日记/2026-12-25|周四]] @2026-12-26 📅 2026-12-27', due: '2026-12-27', title: '交稿 周四' },
		{ path, fields: '🔁 every week [[2026-12-25|周四]] `示例`@2026-12-26``[[2026-12-27]]``',
			due: '2026-12-26', title: '交稿 [[2026-12-25|周四]] `示例` ``[[2026-12-27]]``' },
		...['📅 2026-12-26', '@2026-12-26'].flatMap((first) => ['', ' '].map((gap) => ({
			path, fields: `[[2026-12-25|周四]] ${first}${gap}@2026-12-27 🔁 every week`, due: '2026-12-26', title: '交稿 周四',
		}))),
	]))('$path 清除 $fields 后，重建索引、勾选生成下一期并逐次撤销', async ({ path, fields, due, title }) => {
		const header = path === HOME ? HEADER : '## 待办\n';
		const original = header + '- [ ] 交稿 ' + fields + ' ^ref\n  - [ ] 子项';
		const { plugin, contents } = await fixture({ [path]: original });
		const inherited = path === DAILY && due === '2026-12-25';
		const task = plugin.index.tasksOn(inherited ? '2026-12-28' : due)[0]!;
		if (path === DAILY && title === '交稿 周四') title = fields.includes('日记/') ? '交稿 [[日记/2026-12-25|周四]]' : '交稿 [[2026-12-25|周四]]';
		expect(await plugin.actions.clearDue(task)).toBe(true);
		const undoClear = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		expect(!!undoClear).toBe(!inherited);
		const body = inherited ? '交稿 ' + fields : title + ' 🔁 every week';
		const cleared = header + '- [ ] ' + body + ' ^ref\n  - [ ] 子项';
		expect(contents.get(path)).toBe(cleared);
		await plugin.index.build();
		const inbox = todayModel(plugin).inbox.items;
		const [updated] = path === HOME ? inbox : plugin.index.tasksOn('2026-12-28');
		expect(updated).toMatchObject({ repeat: 'every week', due: undefined, display: title, date: path === HOME ? undefined : '2026-12-28' });
		expect(removeDue(updated!.raw, updated!.isDaily)).toBe(updated!.raw);
		for (const items of [inbox, todoModel(plugin, 'month', TODAY).inbox]) {
			expect(items.map((t) => t.path)).toEqual(path === HOME ? [HOME] : []);
		}
		expect(await plugin.actions.toggle(updated!)).toBe(true);
		await plugin.index.build();
		const next = plugin.index.tasksOn(path === HOME ? '2026-12-27' : '2027-01-04');
		expect(next.map((t) => t.raw)).toEqual(['- [ ] ' + body + (path === HOME ? ' 📅 2026-12-27' : '')]);
		expect(next[0]?.path).toBe(path === HOME ? HOME : plugin.index.dailyPath('2027-01-04'));
		expect(contents.get(path)).toContain('- [x] ' + body + ' ✅ 2026-12-20 ^ref\n  - [ ] 子项');
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect([...contents]).toEqual([[path, cleared]]);
		await undoClear?.();
		expect([...contents]).toEqual([[path, original]]);
	});

	it('改字、设重复和生成下一期保留日期语法', () => {
		const line = '- [ ] 交稿 🔁 every day [[2026-12-25]]';
		expect(parseTaskLine(line)?.repeat).toBe('every day');
		expect(setRepeat(line, 'every week')).toBe('- [ ] 交稿 🔁 every week [[2026-12-25]]');
		expect(nextInstanceLine(line, '2026-12-26')).toBe('- [ ] 交稿 🔁 every day [[2026-12-26]]');
		expect(setText('- [ ] 交稿 [[2026-12-25]]', '提交')).toBe('- [ ] 提交 [[2026-12-25]]');
	});
});

it('未来日记和项目待办只在对应日期出现，Todo 周、月、项目和项目详情逐行渲染日期', async () => {
	const { plugin } = await fixture({
		[HOME]: HEADER + '- [ ] 提交审核 [[2026-12-25]]\n- [ ] 跨年复盘 [[2027-01-02]]\n- [ ] 待安排',
		[DAILY]: '## 待办\n- [ ] 回看意见 [[发版计划]]',
	});
	expect(plugin.index.tasksOn('2026-12-28')[0]).toMatchObject({ isDaily: true, date: '2026-12-28', display: '回看意见' });
	const side = todayModel(plugin);
	expect(side.inbox.items.map((r) => r.display)).toEqual(['待安排']);
	expect([...side.todays, ...side.overdue]).toEqual([]);
	expect(todoModel(plugin, 'month', TODAY).inbox.map((r) => r.display)).toEqual(['待安排']);
	const detail = projectDetail(plugin, HOME, TODAY)!;
	const todo = (mode: 'week' | 'month' | 'projects', anchor = TODAY) => render(TodoList, { props: { plugin, mode, anchor, tick: 0 } }).body;
	const project = render(ProjectDetail, { props: { plugin, detail, today: TODAY } }).body;
	const dates = (html: string) => [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<time [^>]*datetime="([^"]+)"[^>]*>([^<]+)<\/time>/g)]
		.map((m) => [m[1], m[2]]);
	const december = [['2026-12-25', '12-25'], ['2026-12-28', '12-28']];
	expect(dates(todo('month'))).toEqual(december);
	expect(dates(todo('week', '2026-12-25'))).toEqual([december[0]]);
	expect(dates(todo('week', '2026-12-28'))).toEqual([december[1], ['2027-01-02', '2027-01-02']]);
	for (const html of [todo('projects'), project]) {
		expect(dates(html)).toEqual([...december, ['2027-01-02', '2027-01-02']]);
		expect(html).toContain('提交审核');
		expect(html).toContain('回看意见');
	}
});
