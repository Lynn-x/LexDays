import { parseDiaryImages, type DiaryImage } from '../domain/stickers';
import { asList } from '../domain/habit';
// 待办和快速笔记的索引（数据存储调研交接第 1 条）：元数据缓存的 listItems 定位有待办的笔记，
// cachedRead 取正文；metadataCache 'changed' 直接带新内容，按篇更新；不遍历读全库。
import { type App, Events, TFile, type CachedMetadata } from 'obsidian';
import { blockChildren, blockRange, canShiftDraft, dailySchedules, locateDraft, ownSummary, parseMemos, scanNote, splitLines, summaryOf, tasksInNote, type DraftHistory, type FileMemo, type FileTask, type SubTask } from '../domain/note';
import type { TaskSnapshot } from './writer';
import { noteProperties } from './noteTags';
import { indexSource, type ReadSource } from '../domain/focus';
import { goalOf, inMilestones, isProjectType, matchesProjectType, milestoneRanges, type Goal } from '../domain/project';
import { beginProjectHomeRead, beginProjectScan, discardProjectResidence, forgetMovedHome, locateProject, trackRenamedDocument, vacateProjectHome, type ProjectHomeEvent } from './projects';
import { parseSpanTag, withSpanCategory } from '../domain/category';
import { scheduleCovers, type Schedule } from '../domain/schedule';
import { propertySnapshot, propertyValue, scalarProperty } from '../domain/properties';
import { isOverdue, taskDate } from '../domain/rules';
import { focusId, isOpen, locateLine } from '../domain/task';
import { dailyDateOf, dailyNotePaths, dailyNoteSettings, normalizeFolder, periodicNotePaths, periodicNoteSettings, type DailyStorageSettings, type DailyNoteSettings, type PeriodicNoteKind } from './dailyNotes';
import { instances, parseRecurringSchedules, retainedRule, type RecurringSchedule } from '../domain/recurringSchedule';
import { addDays } from '../domain/dates';
import type { DayFacts } from '../domain/random-day';
import { getLang, recurringFileNames } from '../i18n';
import type { LexDaysSettings } from '../settings/tab';

/** 无日期待办的固定录入位置，独立于语言和日记路径。 */
export const INBOX_NOTE_PATH = 'LexDays Inbox.md';

export interface Task extends FileTask {
	path: string;
	focusSource?: ReadSource;
	/** 只在索引中仍存在关联专注日程时，略过这条待办的计划工时。 */
	focusRecorded?: boolean;
	/** 同一文件每次解析产生一批快照，和异步读取请求的版本分开计数。 */
	readonly taskParseGen?: number;
	/** 行内日期优先，否则日记里的待办继承日记日期。 */
	date?: string;
	isDaily: boolean;
	noteDate?: string;
	/** 写在项目笔记「里程碑」标题下的待办 */
	milestone?: boolean;
	/** 解析项目笔记内待办时的全文行数，用来区分上方增删行和原地替换。 */
	milestoneLineCount?: number;
	/** 和 raw 一起固定解析时的整块原文，包含所有从属行。 */
	milestoneChildren?: string;
	sameBlockCount?: number;
	/** 多个完整块相同时，份数相等还须核对原位置。 */
	sameBlockLines?: readonly number[];
	/** 项目待办原文在全文中重复时，记下这一版的所有同文行号，包含未收进索引的行。 */
	sameRawLines?: readonly number[];
}

export type MilestoneSource = Pick<Task, 'line' | 'raw' | 'milestoneChildren' | 'milestoneLineCount' | 'sameBlockCount' | 'sameBlockLines' | 'sameRawLines'>;

interface TaskHistory extends DraftHistory {
	raw: string;
	children: string;
	otherLines: Set<number>;
}

function milestoneHistory(source: MilestoneSource): TaskHistory {
	const copies = source.sameBlockCount ?? 1;
	const otherLines = new Set(source.sameRawLines);
	otherLines.delete(source.line);
	return {
		raw: source.raw, children: source.milestoneChildren ?? '', currentLine: source.line, currentLineCount: source.milestoneLineCount,
		initialCopies: copies, initialBlockLines: source.sameBlockLines, maxCopies: copies, otherLines,
	};
}

interface LiveTaskState {
	task: Task;
	file: TFile;
	ref?: WeakRef<LiveTaskState>;
	history: TaskHistory;
	/** 外部失效不可逆。自身删除仅由同一笔已落盘的逆操作恢复。 */
	invalidated: boolean;
	deletedBy?: symbol;
	// 原位改名仍可核对目标同值。收到又一次恢复旧文的通知后，不能再接回原引用。
	renamed?: string;
}

interface LiveSubState {
	parent: LiveTaskState;
	relIndex: number;
	subLines: string[];
	deletedBy?: symbol;
}

interface MilestoneEdit extends TaskHistory {
	users: number;
	onRemoved: Set<(replacement?: Task) => void>;
}

/** 直接从索引启动时保留所选版本。重复实例沿用规则文件的快照。 */
function bindSource(content: string, rows: (Task | Schedule)[]): void {
	const read = indexSource(content, rows);
	for (const row of rows) {
		if ('isDaily' in row && !row.time) continue;
		row.focusSource = read;
	}
}

/** 每篇日记属性里的东西和「今日总结」：月视图的期间长条、习惯格，五年视图、侧栏心情用 */
export interface DayInfo {
	tags: string[];
	habits: string[];
	mood?: number;
	/** 属性「心情」里手写的词或表情（不是 1–5 时才有），五年与月视图贴纸用 */
	moodWord?: string;
	summary: string;
	ownSummary: string;
}

/** 新手引导用的一篇示例日记：只进内存，不对应库里的文件 */
export interface SandboxNote { date: string; content: string; frontmatter?: Record<string, unknown> }

/** 一份索引的全部内容 */
class Shelf {
	/** 只保留同一文件最近成功的快照，不能套给同名的替身。 */
	readonly sources = new WeakMap<TFile, string>();
	restore(file: TFile, previous: Shelf, recurring: boolean) {
		const path = file.path;
		if (previous.sources.get(file) !== path) return;
		this.sources.set(file, path);
		function copy<T>(from: Map<string, T>, to: Map<string, T>) {
			const value = from.get(path);
			if (value !== undefined) to.set(path, value);
			else to.delete(path);
		}
		copy(previous.tasks, this.tasks);
		copy(previous.memos, this.memos);
		copy(previous.days, this.days);
		copy(previous.images, this.images);
		copy(previous.goals, this.goals);
		copy(previous.schedules, this.schedules);
		if (recurring) this.recurring = previous.recurring;
	}
	tasks = new Map<string, Task[]>();
	memos = new Map<string, FileMemo[]>();
	images = new Map<string, DiaryImage[]>();
	daily = new Map<string, string>(); // 日期 → 路径
	days = new Map<string, DayInfo>(); // 路径 → 属性和今日总结；同日多篇时跟随所选日记
	recurring: RecurringSchedule[] = [];
	schedules = new Map<string, Schedule[]>(); // 日记路径 → 日程
	goals = new Map<string, Goal>(); // 项目笔记路径 → 终点那句话（没有待办的项目笔记也在这里）
}

// 索引随主窗口生存；无窗口的内存测试使用测试进程的计时器。
export function indexTimers(): Pick<Window, 'setTimeout' | 'clearTimeout'> {
	return typeof window !== 'undefined' && 'setTimeout' in window && 'clearTimeout' in window ? window : { setTimeout, clearTimeout };
}

export class TaskIndex extends Events {
	private readonly parseGenerations = new WeakMap<{ path: string }, number>();

	taskParseGen(file: { path: string }): number {
		return this.parseGenerations.get(file) ?? 0;
	}

	// 里程碑和主页内待办也能从项目页菜单写回，保留解析这行时的主页对象。
	private readonly projectSources = new WeakMap<Task, { file: TFile; typed: boolean }>();
	private readonly projectHeaders = new WeakMap<TFile, string[]>();

	/** 入队时固定上次解析的原始属性行。索引还没建好时只读选中的这一篇。 */
	async projectPropertySnapshot(file: TFile, keys: readonly string[]) {
		const lines = this.projectHeaders.get(file) ?? splitLines(await this.app.vault.cachedRead(file)).lines;
		return propertySnapshot(lines, keys);
	}

	projectSource(task: Task): TFile | undefined {
		return this.projectSources.get(task)?.file;
	}

	// 菜单和浮层可以跨多次刷新持有原 task。按路径只留弱引用，失效后不再跟踪。
	private readonly liveTasks = new WeakMap<Task, LiveTaskState>();
	private readonly liveSubs = new WeakMap<SubTask, LiveSubState>();
	private readonly watched = new Map<string, Set<WeakRef<LiveTaskState>>>();

	private watch(state: LiveTaskState) {
		const path = state.task.path;
		const refs = this.watched.get(path) ?? new Set<WeakRef<LiveTaskState>>();
		this.watched.set(path, refs);
		refs.add(state.ref ??= new WeakRef(state));
	}

	private trackTask(file: TFile, task: Task, history: TaskHistory) {
		const state = { task, file, history, invalidated: false };
		this.liveTasks.set(task, state);
		this.watch(state);
		if (task.subtasks) {
			const children = history.children.split('\n');
			for (const sub of task.subtasks) {
				const relIndex = sub.line - task.line - 1;
				const subLines = children.slice(...blockRange(children, relIndex));
				this.liveSubs.set(sub, { parent: state, relIndex, subLines });
			}
		}
		return state;
	}

	/** 刷新前的父项可以配刷新后的子项，但须证明两份引用仍指向同一文件、同一父块。 */
	subtaskSource(task: Task, item: SubTask) {
		const sub = this.liveSubs.get(item), state = this.liveTasks.get(task);
		if (!sub || !state || state.invalidated || state.deletedBy || sub.deletedBy || sub.parent.invalidated || sub.parent.deletedBy || sub.parent.renamed
			|| state.file !== sub.parent.file || !!task.milestone !== !!sub.parent.task.milestone) return null;
		const a = state.history, b = sub.parent.history;
		if (a.currentLine !== b.currentLine || a.raw !== b.raw || a.children !== b.children) return null;
		return { relIndex: sub.relIndex, subLines: sub.subLines };
	}

	private *states(path: string) {
		const refs = this.watched.get(path);
		if (!refs) return;
		for (const ref of refs) {
			const state = ref.deref();
			if (state && !state.invalidated) yield state;
			if (!state || state.invalidated) refs.delete(ref);
		}
		if (!refs.size) this.watched.delete(path);
	}

	projectTask(task: Task) {
		const history = this.liveTasks.get(task)?.history;
		return history && { line: history.currentLine, raw: history.raw, children: history.children };
	}

	/** 刷新后只认仍指向同一主页、同一整块的两份引用。旧位置可能已被另一条占用。 */
	sameMilestone(a: Task, b: Task): boolean {
		if (a === b) return true;
		const x = this.liveTasks.get(a), y = this.liveTasks.get(b);
		if (!x || !y || x.file !== y.file || a.path !== b.path || x.invalidated || y.invalidated || x.deletedBy || y.deletedBy) return false;
		return x.history.currentLine === y.history.currentLine && x.history.raw === y.history.raw && x.history.children === y.history.children;
	}

	// 详情和排队中的写回可能短暂持有同一份原行。最后一个使用者退出时结束跟踪。
	private readonly milestoneEdits = new Map<Task, MilestoneEdit>();
	// 已经结束的编辑即使还在等失焦，也不能在同一位置重新出现原文后继续写。
	private readonly removedMilestones = new WeakSet<Task>();

	beginMilestoneEdit(task: Task, onRemoved?: (replacement?: Task) => void) {
		const history = this.liveTasks.get(task)?.history ?? milestoneHistory(task);
		const edit: MilestoneEdit = this.milestoneEdits.get(task) ?? {
			...history, otherLines: new Set(history.otherLines), users: 0, onRemoved: new Set(),
		};
		this.milestoneEdits.set(task, edit);
		edit.users++;
		// 打开编辑框或提交时详情可能落后于索引；changed 等待发布时则是索引落后，不能倒推位置。
		const file = this.projectSource(task);
		if (file && !this.fileVersions.get(file)?.changing && !this.staged.has(file)) {
			const rows = this.live.tasks.get(task.path) ?? [];
			const matches = rows.filter((row) => row.raw === edit.raw && this.projectSource(row) === file);
			const current = matches.find((row) => row.milestoneChildren === edit.children);
			const positions = matches.find((row) => row.sameRawLines)?.sameRawLines ?? matches.map((row) => row.line);
			edit.maxCopies = Math.max(edit.maxCopies, current?.sameBlockCount ?? 1);
			this.observeMilestone(task, edit, positions, rows);
		}
		// 关闭编辑框只释放它自己的引用。已排队的 Writer 仍需跟踪到 process 结束。
		let active = true;
		const stop = () => {
			if (!active) return;
			active = false;
			edit.onRemoved.delete(removed);
			if (--edit.users === 0) this.milestoneEdits.delete(task);
		};
		const removed = (replacement?: Task) => { stop(); onRemoved?.(replacement); };
		if (onRemoved) edit.onRemoved.add(removed);
		return { history: edit, stop, isRemoved: () => this.removedMilestones.has(task) };
	}

	/** 正向和逆向都从本次全文核对文件、来源、节归属及可解析性。 */
	private canUseTask(task: Task, file: TFile, lines: string[], at: number, state?: LiveTaskState, deletion?: symbol) {
		if (file.path !== task.path || this.app.vault.getAbstractFileByPath(task.path) !== file) return false;
		if (state && (state.file !== file || state.invalidated || state.deletedBy !== deletion || this.removedMilestones.has(state.task))) return false;
		const project = this.projectSources.get(task);
		if (project && (project.file !== file || !matchesProjectType(lines, project.typed)
			|| !locateProject(this.app, file, normalizeFolder(this.settings().projectFolder), scalarProperty(lines, 'type')?.value))) return false;
		const note = scanNote(lines, this.settings().skipHeadings);
		if (project && inMilestones(milestoneRanges(note), at) !== !!task.milestone) return false;
		return tasksInNote(note).some((row) => row.line === at);
	}

	locateTask(task: Task, file: TFile, lines: string[], line: number, raw: string, target?: string | null) {
		const state = this.liveTasks.get(task);
		const project = this.projectSource(task) || task.milestone;
		const h = project ? this.milestoneEdits.get(task) : state?.history;
		if ((project && !h) || this.removedMilestones.has(task) || (h && h.raw !== raw)) return null;
		const at = h ? locateDraft(lines, raw, h.children, h, target) : locateLine(lines, line, raw);
		if (at === null || at === -1 || (state?.renamed && at !== 'unchanged' && state.renamed !== target)) return null;
		// 草稿已在原处时仅确认同值，不写盘，也不恢复任何失效引用。
		if (at === 'unchanged') return this.canUseTask(task, file, lines, h!.currentLine) ? at : null;
		return this.canUseTask(task, file, lines, at, state) ? at : null;
	}

	private *histories(path: string): Generator<[Task, TaskHistory]> {
		for (const state of this.states(path)) yield [state.task, state.history];
		for (const [task, edit] of this.milestoneEdits) if (task.path === path) yield [task, edit];
	}

	// 同一文件的 process 由 Writer 串行执行。正文完全一致的提前通知由落盘后的刷新统一发布。
	private readonly staged = new WeakMap<TFile, string>();

	stageTaskWrite(file: TFile, proposedText: string, changes: TaskSnapshot[], undo: boolean) {
		const originals = new Map<Task, string | undefined>();
		for (const [task] of this.histories(file.path)) originals.set(task, this.liveTasks.get(task)?.renamed);
		this.staged.set(file, proposedText);
		return (confirmed: boolean) => {
			this.staged.delete(file);
			if (confirmed) for (const change of changes) change.commit(undo, originals);
		};
	}

	/** 子树移动量取自已核对的操作位置。即使兄弟子树逐字相同也不能用公共前缀推断删除点。 */
	private advanceSubs(task: Task, children: string, at: number, delta: number, token: symbol, deleted: LiveSubState[]) {
		const rows = children ? children.split('\n') : [];
		for (const item of task.subtasks ?? []) {
			const sub = this.liveSubs.get(item)!;
			if (sub.deletedBy) continue;
			if (sub.relIndex >= at) {
				if (sub.relIndex < at - delta) {
					sub.deletedBy = token;
					deleted.push(sub);
					continue;
				}
				sub.relIndex += delta;
			}
			sub.subLines = rows.slice(...blockRange(rows, sub.relIndex));
		}
	}

	taskSnapshot(task: Task, file: TFile, line: number, before: MilestoneSource | null, after: MilestoneSource | null,
		delta: number, subStart?: number): TaskSnapshot {
		const project = this.projectSources.get(task), token = Symbol();
		const deleted: LiveSubState[] = [], removed: LiveTaskState[] = [];
		let source = before ? this.liveTasks.get(task) : undefined;
		return {
			canRestore: (lines, shift) => {
				if (source?.renamed) return false;
				const at = line + shift;
				if (after && (lines[at] !== after.raw || blockChildren(lines, at) !== after.milestoneChildren)) return false;
				// 同一批中另一条也可能改成相同文本。只有本次写回或后续已证明的副本可保留。
				if (after && source) {
					const known = new Set([...(after.sameBlockLines ?? [line]).map((i) => i + shift),
						...(source.history.initialBlockLines ?? [source.history.currentLine])]);
					if (lines.some((s, i) => s === after.raw && !known.has(i) && blockChildren(lines, i) === after.milestoneChildren)) return false;
				}
				// 删除整块时核对插回点的节归属，下一行可能正好是新标题。
				const rows = after ? lines : [...lines.slice(0, at), before!.raw, ...lines.slice(at)];
				return this.canUseTask(task, file, rows, at, source, after ? undefined : token);
			},
			commit: (undo, originals) => {
				this.advanceMilestone(task, line, undo ? after : before, undo ? before : after, undo ? -delta : delta,
					subStart, originals, token, undo ? [] : deleted, undo ? [] : removed);
				if (!undo && after && !source) {
					// 新插入的同级任务需要它自己的来源，不能借用前一行的身份。
					const row = { ...task, ...after, subtasks: undefined };
					if (project) this.projectSources.set(row, project);
					source = this.trackTask(file, row, milestoneHistory(after));
				}
				if (!undo) return;
				for (const sub of deleted) {
					if (sub.deletedBy === token && !sub.parent.invalidated) sub.deletedBy = undefined;
				}
				for (const state of removed) {
					if (state.deletedBy === token && !state.invalidated) state.deletedBy = undefined;
				}
			},
		};
	}

	/** 只结算本次 process 核实的那一份。其余副本仍须按原记录核对，不能拿最新正文重建基线。 */
	private advanceMilestone(task: Task, line: number, before: MilestoneSource | null, change: MilestoneSource | null, delta: number,
		subStart: number | undefined, originals: ReadonlyMap<Task, string | undefined>, token: symbol, deleted: LiveSubState[], removed: LiveTaskState[]) {
		const file = this.projectSource(task);
		const shift = (i: number) => i > line || (!before && i === line) ? i + delta : i;
		for (const [other, edit] of this.histories(task.path)) {
			const state = this.liveTasks.get(other);
			if (!originals.has(other) || this.projectSource(other) !== file || this.removedMilestones.has(other)
				|| state?.invalidated || state?.deletedBy || (state?.renamed && state.renamed !== originals.get(other))) continue;
			const sameChildren = edit.children === before?.milestoneChildren;
			if (before && edit.raw === before.raw && sameChildren && !!other.milestone === !!task.milestone
				&& (edit.currentLine === line || canShiftDraft(edit, line, before.milestoneLineCount, before.sameBlockLines))) {
				if (!change) {
					if (state) {
						state.deletedBy = token;
						removed.push(state);
					}
				} else if (edit.maxCopies === edit.initialCopies) {
					if (state?.history === edit && edit.children !== change.milestoneChildren) {
						const length = edit.children ? edit.children.split('\n').length : 0;
						this.advanceSubs(other, change.milestoneChildren ?? '', subStart ?? length + Math.min(0, delta), delta, token, deleted);
					}
					Object.assign(edit, milestoneHistory(change));
					if (state) state.renamed = undefined;
				}
				continue;
			}
			if (edit.raw === before?.raw) {
				edit.otherLines.delete(line);
				if (sameChildren && edit.initialBlockLines?.includes(line)) {
					edit.initialBlockLines = edit.initialBlockLines.filter((i) => i !== line);
					edit.initialCopies--;
					edit.maxCopies--;
				}
			}
			if (delta) {
				edit.currentLine = shift(edit.currentLine);
				if (edit.currentLineCount !== undefined) edit.currentLineCount += delta;
				edit.initialBlockLines = edit.initialBlockLines?.map(shift);
				edit.otherLines = new Set([...edit.otherLines].map(shift));
			}
			// 新增子行时主行没变，同一行可能退出一种整块副本、又加入另一种。
			if (change && edit.raw === change.raw) {
				edit.otherLines.add(line);
				if (edit.children === change.milestoneChildren) {
					edit.initialBlockLines = [...(edit.initialBlockLines ?? [edit.currentLine]), line];
					edit.initialCopies++;
					edit.maxCopies++;
				}
			}
		}
	}

	/** 只在整块唯一平移时跟随。原位仅主行改变时保留输入，由 Writer 核对同值或冲突。 */
	milestoneForEdit(task: Task, rows: Task[]): Task | undefined {
		if (this.removedMilestones.has(task) || this.liveTasks.get(task)?.deletedBy) return undefined;
		const source = this.projectSource(task);
		const edit = this.milestoneEdits.get(task);
		const raw = edit?.raw ?? task.raw;
		const same = (row: Task) => !!row.milestone === !!task.milestone && row.path === task.path && this.projectSource(row) === source
			&& (isOpen(row.status) || row.raw === raw) && row.milestoneChildren === (edit?.children ?? task.milestoneChildren);
		const line = edit?.currentLine ?? task.line;
		const at = rows.find((row) => row.line === line && same(row));
		if (at?.raw === raw || !edit) return at;
		return rows.find((row) => row.raw === raw && same(row)
			&& canShiftDraft(edit, row.line, row.milestoneLineCount, row.sameBlockLines)) ?? at;
	}

	private observeMilestone(task: Task, edit: MilestoneEdit, matches: readonly number[], rows: Task[]) {
		const current = this.milestoneForEdit(task, rows);
		// 只有解析到唯一原块才推进。界面可能还在显示上一版，不能让渲染倒推位置。
		if (current?.raw === edit.raw && (edit.maxCopies === 1 || current.line !== edit.currentLine)) {
			if (current.line !== edit.currentLine) edit.initialBlockLines = current.sameBlockLines;
			edit.currentLine = current.line;
			edit.currentLineCount = current.milestoneLineCount;
		}
		for (const i of matches) if (i !== edit.currentLine) edit.otherLines.add(i);
		return current;
	}

	private removeMilestone(task: Task, edit: MilestoneEdit, replacement?: Task) {
		this.removedMilestones.add(task);
		for (const close of edit.onRemoved) close(replacement);
	}

	// 设置重建会清空 live.tasks 和 goals，仍要核对正在编辑或等候写回的那篇正文。
	private hasMilestoneEdit(file: TFile): boolean {
		if (this.watched.has(file.path)) return true;
		for (const task of this.milestoneEdits.keys()) if (this.projectSource(task) === file) return true;
		return false;
	}

	// 空文件、非项目和删除也代表原块已消失。只关闭界面，已入队的 Writer 自行释放引用。
	private clearMilestoneEdits(file: TFile | string, path = typeof file === 'string' ? file : file.path) {
		for (const state of this.states(path)) {
			if (typeof file === 'string' || state.file === file) state.invalidated = true;
		}
		for (const [task, edit] of this.milestoneEdits) {
			const source = this.projectSource(task);
			if (task.path === path && (typeof file === 'string' || source === file)) this.removeMilestone(task, edit);
		}
	}

	// updated 会合并相邻刷新。先记下这一版全部同文位置，再按完整块区分同名里程碑。
	private indexMilestones(file: TFile, lines: string[], tasks: Task[], publish: boolean, project: boolean) {
		const positions = new Map<string, number[]>();
		for (const task of tasks) {
			positions.set(task.raw, []);
		}
		const edits = [...this.milestoneEdits].filter(([task]) => this.projectSource(task) === file && !this.liveTasks.get(task)?.deletedBy);
		for (const [, edit] of edits) positions.set(edit.raw, []);
		const previous = [...this.states(file.path)].filter((state) => !state.deletedBy);
		for (const state of previous) positions.set(state.history.raw, []);
		if (!positions.size) return;
		lines.forEach((line, i) => positions.get(line)?.push(i));
		const blocks = new Map<string, number[]>();
		for (const [raw, matches] of positions) {
			if (matches.length < 2) continue;
			for (const i of matches) {
				const block = raw + '\n' + blockChildren(lines, i);
				const occurrences = blocks.get(block);
				if (occurrences) occurrences.push(i);
				else blocks.set(block, [i]);
			}
		}
		const copies = (raw: string, children?: string) => blocks.get(raw + '\n' + children);
		const children = (row: Task) => row.milestoneChildren ?? blockChildren(lines, row.line);
		if (project) for (const task of tasks) {
			const matches = positions.get(task.raw)!;
			if (matches.length > 1) {
				task.sameRawLines = matches;
				task.sameBlockLines = copies(task.raw, task.milestoneChildren);
				task.sameBlockCount = task.sameBlockLines?.length ?? 1;
			}
		}
		const byLine = new Map(tasks.map((row) => [row.line, row]));
		for (const state of previous) {
			const { task, history: h } = state;
			const matches = positions.get(h.raw)!;
			const hits = matches.length > 1 ? copies(h.raw, h.children) ?? [] : matches.filter((i) => blockChildren(lines, i) === h.children);
			const at = hits.includes(h.currentLine) ? h.currentLine : hits.find((i) => canShiftDraft(h, i, lines.length, hits));
			const row = byLine.get(at ?? h.currentLine);
			if (state.file !== file || !!this.projectSource(task) !== project || !row || !!row.milestone !== !!task.milestone || children(row) !== h.children) {
				state.invalidated = true;
			} else if (row.raw !== h.raw && lines.length === h.currentLineCount && isOpen(row.status) && (!state.renamed || state.renamed === row.raw)) {
				state.renamed = row.raw;
			} else if (state.renamed || at === undefined || hits.length !== h.initialCopies || h.otherLines.has(at)
				|| (at === h.currentLine && h.initialBlockLines?.some((i) => !hits.includes(i)))) {
				state.invalidated = true;
			} else {
				h.currentLine = at;
				h.currentLineCount = lines.length;
				h.initialBlockLines = hits.length > 1 ? hits : undefined;
				for (const i of matches) if (i !== at) h.otherLines.add(i);
			}
		}
		if (publish) {
			for (const task of tasks) {
				if (project) this.trackTask(file, task, milestoneHistory(task));
				else if (task.subtasks) {
					const block = children(task), same = copies(task.raw, block);
					this.trackTask(file, task, milestoneHistory({ ...task, milestoneChildren: block, milestoneLineCount: lines.length,
						sameRawLines: positions.get(task.raw), sameBlockLines: same, sameBlockCount: same?.length }));
				}
			}
		}
		for (const [task, edit] of edits) {
			const count = copies(edit.raw, edit.children)?.length ?? 1;
			edit.maxCopies = Math.max(edit.maxCopies, count);
			const current = this.observeMilestone(task, edit, positions.get(edit.raw)!, tasks);
			// 两份相同块少了一份，另一份可能正好顶到原位。后续恢复也不能抹去这次缺失。
			if (current && !(current.raw === edit.raw && count < edit.initialCopies && lines.length !== edit.currentLineCount)) continue;
			const at = tasks.find((row) => !!row.milestone === !!task.milestone && row.line === edit.currentLine && isOpen(row.status));
			this.removeMilestone(task, edit, at);
		}
	}

	/** 跟着库更新的真实索引 */
	private live = new Shelf();
	/** 新手引导的示例；有它时读的一侧全走这一份，写的一侧（解析、增删）仍只动 live */
	private demo: Shelf | null = null;
	private get shown(): Shelf { return this.demo ?? this.live; }
	private recorded = new Set<string>();
	private recordedVersion = -1;
	/** 索引每变一次加一：项目页按它缓存聚合结果 */
	version = 0;
	private dailyCfg: DailyStorageSettings;
	private storageKey = '';
	private rulePath = '';
	private building: Promise<void> | null = null;
	private readonly fileVersions = new WeakMap<TFile, { version: number; changing: boolean }>();
	private built = false;
	private readonly failures = new Map<string, TFile>();
	private retryTimer?: number;
	private retryDelay = 2_000;
	private disposed = false;
	get ready(): boolean { return this.built && !this.failures.size && !this.error; }
	get failedPaths(): string[] { return [...this.failures.keys()]; }

	private missingDays?: Set<string>;
	private get unreadDays() {
		return this.missingDays ??= new Set(this.failedPaths.map(path => dailyDateOf(path, this.dailyCfg) ?? '').filter(Boolean));
	}

	dayUnreadable(date: string): boolean {
		return !!this.error || (this.failures.size > 0 && this.unreadDays.has(date));
	}

	dayPending(date: string): boolean {
		return !this.built && !this.sandboxed && !this.dayInfo(date);
	}

	canMoveTask(task: Task): boolean {
		return !this.error && !this.failures.has(task.path);
	}

	/** 整段操作要知道前后边界。新建只依赖所选日期。 */
	canChangeSpan(dates: readonly string[], creating = false): boolean {
		if (this.ready) return true;
		if (!this.built || this.error || !dates.length) return false;
		if (!this.unreadDays.size) return true;
		if (creating) return !dates.some(d => this.unreadDays.has(d));
		const sorted = [...dates].sort();
		const from = addDays(sorted[0]!, -1), to = addDays(sorted[sorted.length - 1]!, 1);
		for (const date of this.unreadDays) if (date >= from && date <= to) return false;
		return true;
	}
	dispose(): void {
		this.disposed = true;
		indexTimers().clearTimeout(this.retryTimer);
		indexTimers().clearTimeout(this.notifyTimer);
		this.written.clear();
	}
	private failed(file: TFile) {
		this.missingDays = undefined;
		this.failures.set(file.path, file);
		this.scheduleRetry();
	}
	private retrying?: Promise<void>;
	private scheduleRetry() {
		if (this.failures.size && !this.retrying && !this.retryTimer && !this.disposed) {
			this.retryTimer = indexTimers().setTimeout(() => { void this.retryFailed(); }, this.retryDelay);
			this.retryDelay = Math.min(60_000, this.retryDelay * 2);
		}
	}
	private recovered(path: string) {
		if (!this.failures.delete(path)) return;
		this.missingDays = undefined;
		if (!this.failures.size) {
			indexTimers().clearTimeout(this.retryTimer);
			this.retryTimer = undefined;
			this.retryDelay = 2_000;
		}
	}
	retryFailed(): Promise<void> {
		if (this.retrying) return this.retrying;
		indexTimers().clearTimeout(this.retryTimer);
		this.retryTimer = undefined;
		return this.retrying = this.retryBatch().finally(() => {
			this.retrying = undefined;
			this.scheduleRetry();
		});
	}
	private async retryBatch(): Promise<void> {
		if (this.building) await this.building;
		if (this.disposed) return;
		if (this.error) return this.build();
		const files = [...this.failures];
		let changed = false;
		for (const [path, file] of files) {
			if (this.disposed || this.building) return;
			if (this.failures.get(path) !== file || this.fileVersions.get(file)?.changing) continue;
			if (this.app.vault.getAbstractFileByPath(path) !== file || file.path !== path) {
				this.recovered(path);
				changed = true;
				continue;
			}
			const read = this.beginFileRead(file, false);
			await this.readCandidate(file, read.version);
			if (read === this.fileVersions.get(file) && !this.failures.has(path)) changed = true;
		}
		if (!this.disposed && changed && !this.deferRefresh()) this.trigger('updated');
	}
	error: string | null = null;
	private notifyTimer?: number;
	private writing = false;
	private dirty = false;
	private readonly written = new Map<TFile, { path: string; content: string; metadata: string }>();

	/** Writer 已把写入和撤销串行化。一个事务的多篇变化只发布最终状态。 */
	async withWrite<T>(work: () => Promise<T>): Promise<T> {
		this.writing = true;
		try { return await work(); }
		finally {
			this.writing = false;
			if (this.dirty) {
				this.dirty = false;
				indexTimers().clearTimeout(this.notifyTimer);
				if (!this.disposed) {
					// 界面立即更新。旧行快照仍按原来的 120ms 窗口失效，失效时不再重画。
					this.notifyTimer = indexTimers().setTimeout(() => this.trigger('expire-edits'), 120);
					this.trigger('updated', 'write');
				}
			}
		}
	}

	private notify() {
		if (this.writing) { this.dirty = true; return; }
		indexTimers().clearTimeout(this.notifyTimer);
		this.notifyTimer = indexTimers().setTimeout(() => { if (!this.disposed) this.trigger('updated'); }, 120);
	}

	/** 只合并同一文件、同一版正文及相同属性的回声。元数据稍后补齐时仍要重算。 */
	isEcho(file: TFile, content: string, cache: CachedMetadata) {
		if (this.staged.get(file) === content) return true;
		const last = this.written.get(file);
		return !!last && last.path === file.path && last.content === content &&
			last.metadata === this.metadataKey(cache);
	}

	private metadataKey(cache: CachedMetadata | null) {
		try { return JSON.stringify([cache?.frontmatter ?? {}, cache?.embeds ?? []]); }
		catch { return null; }
	}

	deferRefresh(): boolean {
		if (!this.writing) return false;
		this.dirty = true;
		return true;
	}

	constructor(private app: App, private settings: () => LexDaysSettings, private beforeFirstBuild?: () => void,
		private readOnly?: () => boolean) {
		super();
		this.dailyCfg = dailyNoteSettings(app, settings());
	}
	get notesReadOnly(): boolean { return !!this.readOnly?.(); }

	async build(): Promise<void> {
		if (this.building) { await this.building; await this.refreshStorageSettings(); return; }
		this.beforeFirstBuild?.();
		this.beforeFirstBuild = undefined;
		this.building = this.rebuild();
		try { await this.building; } finally { this.building = null; }
		// 重建期间设置又变了，再按最终规则建一次，避免旧的异步读取盖住新目录。
		await this.refreshStorageSettings();
	}

	private configurationKey(): string {
		const s = this.settings();
		const daily = dailyNoteSettings(this.app, s);
		return JSON.stringify([daily, this.recurringPath(daily), s.dailyMode, s.dailyFolder, s.dailyFormat, s.dailyTemplate, s.monthlyFolder,
			periodicNoteSettings('weekly', s, daily), periodicNoteSettings('monthly', s, daily), s.habitFolder, s.projectFolder, s.tasksHeading, s.notesHeading,
			s.summaryHeading, s.summaryAliases, s.scheduleHeading, s.focusHeading, s.goalsHeading, s.monthlySummaryHeading, s.spanPrefix, s.skipHeadings]);
	}

	/** 设置保存、核心日记配置变化、写回之前均走这里；索引和 Writer 共用同一份路径规则。 */
	async refreshStorageSettings(): Promise<void> {
		if (this.building) await this.building;
		if (this.storageKey !== this.configurationKey()) await this.build();
	}

	recurringPath(daily = this.dailyCfg): string {
		const configured = this.settings().recurringFile;
		const custom = typeof configured === 'string' ? normalizeFolder(configured) : '';
		if (custom) return /\.md$/i.test(custom) ? custom : custom + '.md';
		for (const folder of daily.readFolders) {
			for (const name of Object.values(recurringFileNames)) {
				const path = folder ? `${folder}/${name}` : name;
				if (this.app.vault.getAbstractFileByPath(path) instanceof TFile) return path;
			}
		}
		return [daily.folder, recurringFileNames[getLang()]].filter(Boolean).join('/');
	}

	dailySettings(): DailyStorageSettings { return { ...this.dailyCfg }; }
	/** 优先复用已有日记；不存在时才返回当前组织方式的规范新建路径。 */
	dailyWritePath(date: string): string {
		const existing = this.dailyPath(date);
		return existing && this.app.vault.getAbstractFileByPath(existing) instanceof TFile ? existing
			: this.existingOrFirst(dailyNotePaths(date, this.dailyCfg));
	}
	private existingOrFirst(paths: string[]): string {
		return paths.find((p) => this.app.vault.getAbstractFileByPath(p) instanceof TFile) ?? paths[0]!;
	}
	periodicSettings(kind: PeriodicNoteKind): Pick<DailyNoteSettings, 'folder' | 'format'> {
		return periodicNoteSettings(kind, this.settings(), this.dailyCfg);
	}
	periodicPath(kind: PeriodicNoteKind, date: string): string {
		return this.existingOrFirst(periodicNotePaths(kind, date, this.settings(), this.dailyCfg));
	}
	wishPath(year: string): string {
		if (!/^\d{4}$/.test(year)) throw new Error('Invalid year');
		const folder = normalizeFolder(this.settings().monthlyFolder) || this.periodicSettings('monthly').folder;
		return [folder, year + '-My100.md'].filter(Boolean).join('/');
	}
	private isWishPath(path: string): boolean {
		const year = /(?:^|\/)(\d{4})-My100\.md$/.exec(path)?.[1];
		return !!year && path === this.wishPath(year);
	}
	settingsSnapshot(): LexDaysSettings { return this.settings(); }

	/** 同一对象的新正文使上一次等待失效。其他文件的更新不影响这一篇。 */
	private beginFileRead(file: TFile, changing: boolean) {
		this.written.delete(file);
		const version = (this.fileVersions.get(file)?.version ?? 0) + 1;
		const read = { version, changing };
		this.fileVersions.set(file, read);
		return read;
	}

	private async readCandidate(file: TFile, version: number, previous?: Shelf) {
		const path = file.path;
		const current = () => !this.disposed && this.fileVersions.get(file)?.version === version &&
			file.path === path && this.app.vault.getAbstractFileByPath(path) === file;
		if (!current()) return;
		try {
			const verify = beginProjectScan(this.app, file);
			const content = await this.app.vault.cachedRead(file);
			if (current() && verify(content)) this.parse(file, content);
		} catch {
			if (!current()) return;
			if (previous) this.live.restore(file, previous, path === this.rulePath);
			this.failed(file);
		}
	}

	private async rebuild(): Promise<void> {
		this.built = false;
		this.written.clear();
		const previous = this.live;
		const previousKey = this.storageKey;
		indexTimers().clearTimeout(this.retryTimer);
		this.retryTimer = undefined;
		this.failures.clear();
		this.missingDays = undefined;
		try {
			this.storageKey = this.configurationKey();
			const sameSettings = previousKey === this.storageKey;
			this.dailyCfg = dailyNoteSettings(this.app, this.settings());
			this.rulePath = this.recurringPath();
			this.live = new Shelf();
			this.version++;
			for (const path of this.watched.keys()) this.checkSource(path);
			const files = this.app.vault.getMarkdownFiles();
			const todo: { file: TFile; version: number }[] = [];
			const enqueue = (file: TFile) => {
				// changed 自身也可能触发设置重建。它已带正文，等新设置生效后自行解析。
				if (this.fileVersions.get(file)?.changing) return;
				todo.push({ file, version: this.beginFileRead(file, false).version });
			};
			for (const f of files) {
				if (this.isWishPath(f.path)) continue;
				const d = dailyDateOf(f.path, this.dailyCfg);
				if (f.path === this.rulePath) { enqueue(f); continue; }
				if (d) this.rememberDaily(d, f.path);
				let cache: CachedMetadata | null;
				try { cache = this.app.metadataCache.getFileCache(f); }
				catch { enqueue(f); continue; }
				// 一条待办都没有的项目笔记也要解析：终点那句话、空项目都靠它
				if (d || this.hasTasks(cache) || this.isProject(f, cache) || this.hasMilestoneEdit(f)) enqueue(f);
			}
			// 各批在开始重建时统一取版本，后续批次不能越过等待期间收到的 changed。
			for (let i = 0; i < todo.length; i += 40) {
				await Promise.all(todo.slice(i, i + 40).map(({ file, version }) =>
					this.readCandidate(file, version, sameSettings ? previous : undefined)));
			}
			this.built = true;
			this.error = null;
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e);
			console.error('LexDays: failed to build index', e);
		}
		this.trigger('updated');
	}

	private hasTasks(cache: CachedMetadata | null): boolean {
		if (!cache) return true; // 还没缓存的先读一遍
		return !!cache.listItems?.some((li) => li.task !== undefined);
	}

	/** 同日有两篇时用固定优先级，避免 cachedRead 的返回顺序决定显示内容。 */
	private rememberDaily(date: string, path: string, shelf = this.live): void {
		const previous = shelf.daily.get(date);
		if (previous === path) return;
		if (!previous) { shelf.daily.set(date, path); return; }
		const paths = dailyNotePaths(date, this.dailyCfg);
		const rank = (p: string) => { const i = paths.indexOf(p); return i < 0 ? paths.length : i; };
		if (rank(path) < rank(previous) || (rank(path) === rank(previous) && path < previous)) shelf.daily.set(date, path);
	}

	private isProject(file: TFile, cache: CachedMetadata | null): boolean {
		return !!locateProject(this.app, file, normalizeFolder(this.settings().projectFolder), cache?.frontmatter?.type, 'candidate');
	}

	// 逐版核对正在编辑的原块，不发布到索引。设置变化后仍由 parse 按最新规则生成展示数据。
	private readTasks(file: TFile | { path: string }, content: string, publish = true) {
		const taskParseGen = this.taskParseGen(file) + 1;
		this.parseGenerations.set(file, taskParseGen);
		// 刚新建的笔记元数据缓存可能还没好：是不是项目直接看正文属性区的 type
		const skip = this.settings().skipHeadings;
		const note = scanNote(splitLines(content).lines, skip);
		const type = scalarProperty(note.lines, 'type')?.value;
		const project = locateProject(this.app, file, normalizeFolder(this.settings().projectFolder), type, 'body');
		const projectLines = project ? note.lines : undefined;
		const ranges = projectLines ? milestoneRanges(note) : [];
		// 写明项目类型的笔记里，只写了日期双链的待办显示项目名，不回退成日期。按目录识别的主页只认显式链接。
		const projectName = projectLines && isProjectType(type)
			? scalarProperty(note.lines, 'project')?.value.trim() || file.path.split('/').pop()?.replace(/\.md$/, '') : undefined;
		const noteDate = dailyDateOf(file.path, this.dailyCfg) ?? undefined;
		const isDaily = !!noteDate;
		// 代数只标识快照来源，不参与视图数据比较或序列化。
		const ts = tasksInNote(note, isDaily).map((t): Task => Object.defineProperty({
			...t, path: file.path, isDaily, noteDate,
			project: t.project ?? projectName,
			date: taskDate(t.due ?? t.eventDate, isDaily, noteDate),
			...(projectLines ? {
				...(inMilestones(ranges, t.line) ? { milestone: true } : {}),
				milestoneLineCount: projectLines.length, milestoneChildren: blockChildren(projectLines, t.line),
			} : {}),
		}, 'taskParseGen', { value: taskParseGen }));
		if (file instanceof TFile) {
			if (projectLines) {
				const source = { file, typed: isProjectType(type) };
				for (const task of ts) this.projectSources.set(task, source);
				this.projectHeaders.set(file, projectLines.slice(0, note.from));
			} else this.projectHeaders.delete(file);
			if (projectLines || ts.some((t) => t.subtasks) || this.hasMilestoneEdit(file)) {
				this.indexMilestones(file, note.lines, ts, publish, !!projectLines);
			}
		}
		return { project, ts, noteDate, note };
	}

	private parse(file: TFile | { path: string }, content: string, cache?: Pick<CachedMetadata, 'frontmatter' | 'embeds'> | null, shelf = this.live): void {
		if (file instanceof TFile && this.staged.get(file) === content) return;
		this.parseContent(file, content, cache, shelf);
		if (file instanceof TFile && shelf === this.live) {
			shelf.sources.set(file, file.path);
			this.recovered(file.path);
		}
	}

	private parseContent(file: TFile | { path: string }, content: string, cache: Pick<CachedMetadata, 'frontmatter' | 'embeds'> | null | undefined, shelf: Shelf): void {
		// cachedRead 等待期间，Obsidian 可能已把同一个 TFile 重命名为年度愿望。
		if (this.isWishPath(file.path)) {
			if (file instanceof TFile) this.clearMilestoneEdits(file);
			return;
		}
		this.version++;
		if (file.path === this.rulePath && shelf === this.live) {
			if (file instanceof TFile) this.clearMilestoneEdits(file);
			shelf.recurring = parseRecurringSchedules(content, file.path);
			bindSource(content, shelf.recurring.map((r) => r.schedule));
			return;
		}
		const { project, ts, noteDate, note } = this.readTasks(file, content);
		const goal = project ? goalOf(note) : undefined;
		bindSource(content, ts);
		if (noteDate) {
			const meta = cache ?? (file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null);
			const images = shelf === this.live ? parseDiaryImages(content, file.path, noteDate, meta?.embeds) : [];
			// 「## 日程」下的 - HH:mm 行是日程，不算快速笔记
			const sh = this.settings().scheduleHeading;
			const memos = parseMemos(note, [], this.settings().notesHeading, [sh, this.settings().tasksHeading]);
			const sc = dailySchedules(note, sh, file.path, noteDate);
			bindSource(content, sc);
			const fm = meta?.frontmatter ?? {};
			const moodRaw = propertyValue(fm, '心情');
			const word: unknown = Array.isArray(moodRaw) ? moodRaw[0] : moodRaw;
			const mood = Number(word);
			const level = mood >= 1 && mood <= 5 ? mood : undefined;
			const day = {
				tags: asList(fm['tags']),
				habits: asList(propertyValue(fm, '习惯')),
				mood: level,
				moodWord: level === undefined && typeof word === 'string' && word.trim() ? word.trim() : undefined,
				summary: summaryOf(note, this.settings().summaryHeading, this.settings().summaryAliases),
				ownSummary: ownSummary(note, this.settings().summaryHeading, this.settings().summaryAliases),
			};
			// 全部解析完成再替换，属性读取异常也不能发布一半新、一半旧的日记。
			this.rememberDaily(noteDate, file.path, shelf);
			shelf.days.set(file.path, day);
			shelf.memos.set(file.path, memos);
			if (images.length) shelf.images.set(file.path, images); else shelf.images.delete(file.path);
			if (sc.length) shelf.schedules.set(file.path, sc); else shelf.schedules.delete(file.path);
		}
		if (goal !== undefined) shelf.goals.set(file.path, goal); else shelf.goals.delete(file.path);
		if (ts.length) shelf.tasks.set(file.path, ts); else shelf.tasks.delete(file.path);
	}

	// ---------- 新手引导的示例沙盒：只在内存里，一个字都不写进库 ----------

	get sandboxed(): boolean { return this.demo !== null; }

	/** 读的一侧换成这几篇示例日记；路径按当前日记设置算，只是个名字，库里没有这个文件。 */
	enterSandbox(notes: SandboxNote[]): void {
		const shelf = new Shelf();
		for (const n of notes) this.parse({ path: dailyNotePaths(n.date, this.dailyCfg)[0]! }, n.content, { frontmatter: n.frontmatter ?? {} }, shelf);
		this.demo = shelf;
		this.version++;
		this.trigger('updated');
	}

	/** 丢掉示例，读的一侧回到真实索引（示例期间它一直照常跟着库更新）。 */
	leaveSandbox(): void {
		if (!this.demo) return;
		this.demo = null;
		this.version++;
		this.trigger('updated');
	}

	private needsIndex(file: TFile, cache: CachedMetadata | null): boolean {
		const { path } = file;
		return path === this.rulePath || !!dailyDateOf(path, this.dailyCfg) || this.hasTasks(cache)
			|| this.live.tasks.has(path) || this.isProject(file, cache) || this.live.goals.has(path);
	}

	private checkSource(path: string) {
		if (!this.watched.has(path)) return;
		const file = this.app.vault.getAbstractFileByPath(path);
		for (const state of this.states(path)) {
			if (state.file !== file) state.invalidated = true;
		}
	}

	/** 文件变了（Obsidian 已经给了新内容）就重新解析这一篇 */
	async onChanged(file: TFile, content: string, cache: CachedMetadata): Promise<void> {
		if (this.isEcho(file, content, cache)) return;
		this.written.delete(file);
		const { path } = file;
		this.checkSource(path);
		const change = this.beginFileRead(file, true);
		try {
			if (this.app.vault.getAbstractFileByPath(path) !== file) return;
			// changed 已带正文，比还在等待的 create 读取更新。
			beginProjectHomeRead(this.app, file, normalizeFolder(this.settings().projectFolder))?.(content);
			// 等待期间可能马上收到恢复原文的下一版。即使这一版不发布，也不能丢掉已送达的删除或副本。
			if (this.hasMilestoneEdit(file)) {
				if (!content || this.isWishPath(path) || path === this.rulePath) this.clearMilestoneEdits(file);
				else this.readTasks(file, content, false);
			}
			await this.refreshStorageSettings();
		} finally {
			change.changing = false;
		}
		if (this.fileVersions.get(file)?.version !== change.version || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file) return;
		if (this.isWishPath(file.path)) { this.clearMilestoneEdits(file); this.notify(); return; }
		if (!this.failures.has(path) && !this.needsIndex(file, cache) && !this.hasMilestoneEdit(file)) return;
		try { this.parse(file, content, cache); }
		catch { this.failed(file); }
		this.notify();
	}

	onDeleted(path: string, deleted?: TFile): void {
		this.checkSource(path);
		if (deleted) {
			this.written.delete(deleted);
			this.clearMilestoneEdits(deleted, path);
			discardProjectResidence(deleted);
		}
		// 迟到的删除或重建结束后的延迟清理，不能清掉替身的索引。
		if (this.app.vault.getAbstractFileByPath(path) instanceof TFile) return;
		if (this.failures.has(path)) { this.recovered(path); this.notify(); }
		if (!deleted) this.clearMilestoneEdits(path);
		vacateProjectHome(this.app, path);
		// 重建进行中：等它读完再删，免得这篇在重建里被读回来
		if (this.building) { void this.building.then(() => this.onDeleted(path)); return; }
		this.version++;
		this.live.schedules.delete(path);
		if (path === this.rulePath) { this.live.recurring = []; this.notify(); }
		const had = [this.live.tasks.delete(path), this.live.memos.delete(path), this.live.goals.delete(path)].some(Boolean);
		this.live.days.delete(path);
		this.live.images.delete(path);
		for (const [d, p] of this.live.daily) if (p === path) {
			this.live.daily.delete(d);
			for (const candidate of this.live.memos.keys()) if (dailyDateOf(candidate, this.dailyCfg) === d) this.rememberDaily(d, candidate);
			this.notify();
		}
		if (had || this.isWishPath(path)) this.notify();
	}

	requiresRead(file: TFile): boolean {
		return this.isWishPath(file.path) || this.failures.has(file.path) || this.hasMilestoneEdit(file)
			|| this.needsIndex(file, this.app.metadataCache.getFileCache(file));
	}

	async onRenamed(file: TFile, oldPath: string, optional = false): Promise<void> {
		if (oldPath !== file.path) this.clearMilestoneEdits(file, oldPath);
		this.checkSource(file.path);
		trackRenamedDocument(this.app, file, oldPath, normalizeFolder(this.settings().projectFolder));
		forgetMovedHome(this.app, file, oldPath);
		// 迟到的改名通知不能清掉已经占用旧路径的新笔记。
		const other = this.app.vault.getAbstractFileByPath(oldPath);
		if (!(other instanceof TFile)) this.onDeleted(oldPath);
		// 两边都可能是已登记的空位，必须在等待任一正文之前同时保护。
		// 来源已由 trackRenamedDocument 核对，重读目标路径本身不证明独立身份。
		const pending = optional && !this.requiresRead(file) ? Promise.resolve() : this.onCreated(file, 'refresh');
		if (other instanceof TFile && other !== file) await Promise.all([pending, this.onCreated(other, 'refresh')]);
		else await pending;
	}

	hasIndexedTasks(path: string): boolean {
		return this.live.tasks.has(path);
	}

	/** 移动前有待办的原文件即使元数据滞后也要补读。旧位的新文件仍按实际占用单独核对。 */
	async refreshProjectPaths(paths: ReadonlySet<string>, skipped: ReadonlySet<TFile>, recovering = false): Promise<void> {
		await this.refreshStorageSettings();
		const refresh = async (path: string) => {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) this.onDeleted(path);
			else if (!skipped.has(file) || this.needsIndex(file, {})) await this.onCreated(file, 'refresh', false, true);
		};
		for (const path of paths) {
			try { await refresh(path); }
			catch (cause) {
				if (!recovering) throw cause;
				try { await refresh(path); }
				catch (error) { console.error('LexDays: project index recovery', path, error); }
			}
		}
	}

	async onCreated(file: TFile, event: ProjectHomeEvent = 'create', written = false, fromBody = written): Promise<void> {
		if (file.extension !== 'md') return;
		const { path } = file;
		this.checkSource(path);
		const current = () => file.path === path && this.app.vault.getAbstractFileByPath(path) === file;
		const confirm = beginProjectHomeRead(this.app, file, normalizeFolder(this.settings().projectFolder), event);
		await this.refreshStorageSettings();
		if (!current()) return;
		if (!this.isWishPath(path)) {
			const read = this.beginFileRead(file, false);
			const valid = () => current() && read === this.fileVersions.get(file);
			try {
				const content = await this.app.vault.cachedRead(file);
				if (!valid() || (confirm && !confirm(content))) return;
				const cache = fromBody ? { frontmatter: noteProperties(content) } : this.app.metadataCache.getFileCache(file);
				this.parse(file, content, cache);
				const metadata = written && this.metadataKey(cache);
				if (metadata) {
					this.written.delete(file);
					if (this.written.size >= 16) this.written.delete(this.written.keys().next().value!);
					this.written.set(file, { path, content, metadata });
				}
			} catch (error) {
				if (valid()) { this.failed(file); this.notify(); }
				// 日记落盘或撤销后的刷新失败只需补读。新建项目等仍需读回确认归属。
				if (!written || (event === 'create' && !dailyDateOf(path, this.dailyCfg))) throw error;
			}
		}
		this.notify();
	}

	/** 某天覆盖到的全部日程（含跨天），按开始时间排。 */
	schedulesOn(date: string): Schedule[] {
		const out: Schedule[] = [];
		for (const list of this.shown.schedules.values()) for (const s of list) if (scheduleCovers(s, date)) out.push(this.withScheduleFocus(s));
		for (const row of this.shown.recurring) for (const s of instances(row, date, date)) out.push(s);
		return out.sort((a, b) => (a.date === b.date ? a.start.localeCompare(b.start) : a.date < b.date ? -1 : 1));
	}

	/** 只在操作重复菜单时查，日记原行的专注、编辑和统计仍按单次日程处理。 */
	retainedScheduleRule(s: Schedule): RecurringSchedule | null | undefined {
		return retainedRule(this.shown.recurring, s, this.shown.schedules.values());
	}

	dayInfo(date: string): DayInfo | undefined {
		const path = this.shown.daily.get(date);
		return path ? this.shown.days.get(path) : undefined;
	}

	diaryImages(date?: string): DiaryImage[] {
		if (date) return this.shown.images.get(this.dailyPath(date) ?? '') ?? [];
		const refs: DiaryImage[] = [];
		for (const [path, images] of this.shown.images) if (this.dailyPath(images[0]!.date) === path) refs.push(...images);
		return refs;
	}

	dailyPath(date: string): string | undefined {
		return this.shown.daily.get(date);
	}

	/** 有日记的日期（内存索引里的，不扫库） */
	dailyDates(): string[] {
		return [...this.shown.daily.keys()];
	}

	/** 在内存索引按版本关联，跨周、跨年或删掉最后一段时也不依赖当前视图窗口。 */
	private withFocus(task: Task): Task {
		const id = task.time && focusId(task.tail);
		return id && this.hasRecording(id) ? { ...task, focusRecorded: true } : task;
	}

	private withScheduleFocus(s: Schedule): Schedule {
		const id = !s.actualRanges?.length && s.suffix && focusId(s.suffix, 'plan');
		return id && this.hasRecording(id) ? { ...s, focusRecorded: true } : s;
	}

	private hasRecording(id: string): boolean {
		if (this.recordedVersion !== this.version) {
			this.recorded.clear();
			for (const list of this.shown.schedules.values()) for (const s of list) {
				const key = s.suffix && focusId(s.suffix, 'actual');
				if (key) this.recorded.add(key);
			}
			this.recordedVersion = this.version;
		}
		return this.recorded.has(id);
	}

	/** 某天的待办：日记里时间排前（带钟点的按钟点），其余按笔记里的顺序 */
	tasksOn(date: string): Task[] {
		const out: Task[] = [];
		for (const ts of this.shown.tasks.values()) for (const t of ts) if (t.date === date || (t.date && t.eventEndDate && t.date < date && date <= t.eventEndDate)) out.push(this.withFocus(t));
		return sortTasks(out);
	}

	/** 已过期：日期在今天以前、还开着，且不早于「从哪天算起」 */
	overdue(today: string, since: string): Task[] {
		const out: Task[] = [];
		const linkSince = this.settings().linkOverdueSince;
		for (const ts of this.shown.tasks.values()) {
			for (const t of ts) {
				if (isOverdue(t, today, since, linkSince)) out.push(t);
			}
		}
		return out.sort((a, b) => (a.date! < b.date! ? -1 : a.date! > b.date! ? 1 : a.line - b.line));
	}

	/** 全部在已有内存索引中筛，不增加正文读取；since 按本地安装日零点算。 */
	inbox({ since, exclude, hidden }: { since: string; exclude: string[]; hidden: string[] },
		visible = (task: Task) => isOpen(task.status)): { items: Task[]; total: number } {
		const cutoff = since ? new Date(`${since}T00:00:00`).getTime() : 0;
		const hiddenPaths = new Set(hidden);
		const folders = exclude.map((p) => p.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean);
		const rows: { task: Task; mtime: number }[] = [];
		for (const [path, tasks] of this.shown.tasks) {
			if (hiddenPaths.has(path) || folders.some((f) => path === f || path.startsWith(f + '/'))) continue;
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile) || file.stat.mtime < cutoff) continue;
			for (const task of tasks) if (!task.isDaily && !task.date && visible(task)) rows.push({ task, mtime: file.stat.mtime });
		}
		rows.sort((a, b) => b.mtime - a.mtime || a.task.path.localeCompare(b.task.path) || a.task.line - b.task.line);
		return { items: rows.map((r) => r.task), total: rows.length };
	}

	memosOn(date: string): FileMemo[] {
		const p = this.shown.daily.get(date);
		return p ? [...(this.shown.memos.get(p) ?? [])].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.line - b.line)) : [];
	}

	// ---------- 项目页：全部在内存里遍历，不读盘 ----------

	eachTask(fn: (task: Task) => void): void {
		for (const ts of this.shown.tasks.values()) for (const t of ts) fn(this.withFocus(t));
	}

	/** 推送到外部日历用：真实库里与窗口相交的单次日程和重复规则（不含新手引导的示例）。 */
	pushSource(range: { from: string; to: string }): { once: Schedule[]; series: RecurringSchedule[] } {
		const once: Schedule[] = [];
		for (const list of this.live.schedules.values()) for (const s of list) {
			if ((s.endDate ?? s.date) >= range.from && s.date <= range.to) once.push(s);
		}
		const series = this.live.recurring.filter((row) => !instances(row, range.from, range.to).next().done);
		return { once, series };
	}

	eachSchedule(fn: (schedule: Schedule, path: string) => void,
		range: { from: string; to: string; upcoming?: boolean }): void {
		for (const [path, list] of this.shown.schedules) for (const s of list) {
			if ((s.endDate ?? s.date) >= range.from && (range.upcoming || s.date <= range.to)) fn(this.withScheduleFocus(s), path);
		}
		for (const row of this.shown.recurring) {
			for (const s of instances(row, range.from, range.to)) fn(s, row.schedule.path!);
			if (range.upcoming) {
				const tomorrow = addDays(range.to, 1);
				for (const s of instances(row, tomorrow, '9999-12-31')) {
					if (s.date >= tomorrow) { fn(s, row.schedule.path!); break; }
				}
			}
		}
	}

	/** 项目笔记的终点那句话；不是项目笔记返回 undefined */
	projectGoal(path: string): Goal | undefined {
		return this.shown.goals.get(path);
	}

	/** 连续日期合成期间；默认按显示名匹配项目，年视图保留完整分类标识。 */
	spanRuns(names: string[], options: { preserveCategory?: boolean } = {}): { name: string; start: string; end: string }[] {
		const want = new Set(names.map((n) => n.trim().replace(/\s+/g, '-').toLowerCase()).filter(Boolean));
		if (!want.size) return [];
		const prefix = this.settings().spanPrefix;
		const byName = new Map<string, string[]>();
		for (const [date, path] of this.shown.daily) {
			const info = this.shown.days.get(path);
			if (!info) continue;
			for (const tag of info.tags) {
				const parsed = parseSpanTag(tag, prefix);
				const name = parsed && (options.preserveCategory ? withSpanCategory(parsed.name, parsed.categoryId) : parsed.name);
				if (name && want.has(name.toLowerCase())) byName.set(name, [...(byName.get(name) ?? []), date]);
			}
		}
		const out: { name: string; start: string; end: string }[] = [];
		for (const [name, dates] of byName) {
			dates.sort();
			let start = dates[0]!, end = start;
			for (const d of dates.slice(1)) {
				if (Math.round((new Date(`${d}T12:00:00`).getTime() - new Date(`${end}T12:00:00`).getTime()) / 86_400_000) === 1) { end = d; continue; }
				out.push({ name, start, end });
				start = end = d;
			}
			out.push({ name, start, end });
		}
		return out.sort((a, b) => a.start.localeCompare(b.start));
	}

	/** 随便翻一天用：每篇日记写过哪些东西。只看内存索引和元数据缓存，不读正文 */
	dayFacts(): DayFacts[] {
		const out: DayFacts[] = [];
		// 列表不算：模板里常留空的「- 」「- [ ] 」；写了字的待办、快速笔记上面已经数过
		const PROSE = new Set(['paragraph', 'blockquote', 'table', 'code', 'callout', 'math']);
		for (const [date, path] of this.shown.daily) {
			const info = this.shown.days.get(path);
			const sections = this.sandboxed ? undefined : this.app.metadataCache.getCache(path)?.sections;
			out.push({
				date,
				tasks: this.shown.tasks.get(path)?.length ?? 0,
				memos: this.shown.memos.get(path)?.length ?? 0,
				schedules: this.shown.schedules.get(path)?.length ?? 0,
				images: this.shown.images.get(path)?.length ?? 0,
				summary: info?.summary ?? '',
				mood: info?.mood !== undefined || !!info?.moodWord,
				prose: !!sections?.some((sec) => PROSE.has(sec.type)),
			});
		}
		return out;
	}

	/** 测试和排查用：索引里的数量 */
	stats(): { files: number; tasks: number; daily: number } {
		let n = 0;
		for (const ts of this.shown.tasks.values()) n += ts.length;
		return { files: this.shown.tasks.size, tasks: n, daily: this.shown.daily.size };
	}
}

export function sortTasks(ts: Task[]): Task[] {
	return ts.sort((a, b) => {
		// 里程碑排在普通待办前面
		if (!!a.milestone !== !!b.milestone) return a.milestone ? -1 : 1;
		if (a.time && b.time) return a.time < b.time ? -1 : a.time > b.time ? 1 : 0;
		if (a.time) return -1;
		if (b.time) return 1;
		if (a.path !== b.path) return a.isDaily === b.isDaily ? (a.path < b.path ? -1 : 1) : a.isDaily ? -1 : 1;
		return a.line - b.line;
	});
}
