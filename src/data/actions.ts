// 前端的每一种改动在 md 里怎么变。界面只调这里。
import { travelEnabled } from '../domain/travel';
import { withMood } from '../domain/mood';
import { type App, parseYaml, TFile } from 'obsidian';
import { addDays, diffDays, hhmm, todayYmd } from '../domain/dates';
import { getLang, monthDay, t } from '../i18n';
import type { LexDaysSettings } from '../settings/tab';
import { INBOX_NOTE_PATH, type MilestoneSource, type Task, type TaskIndex } from './index';
import { addSectionEntry, addSubLine, blockChildren, blockRange, changeSectionEntry, editSubLine, removeSubLine, toggleSubLine, type SubTask, ensureEntryHeading, sectionEntryLine, editLine, insertAfterBlock, insertTaskLines, insertUnderHeading, insertUnderHeadingBefore, ownSummary, summaryOf, parseFileTasks, parseSchedules, removeLine, removeTaskInstance, replaceBlock, setFirstParagraph, splitBom, splitLines, takeBlock, withProjectLink, type FileMemo, type SectionEntry, type SectionEntryChange } from '../domain/note';
import { editedScheduleLine, movedSchedule, parseScheduleLine, scheduleLine, schedulePath, setScheduleTimes, splitActual, withActual, type ActualRange, type Schedule } from '../domain/schedule';
import { calendarFields } from '../domain/calendarFields';
import { indexSource, locateSourceRow, updateSourceRow, type SourceSnapshot } from '../domain/focus';
import { renameSpanTag, spanTag, withSpanTag, withoutSpanTag } from '../domain/spans';
import { renameTripPeriod } from './travel';
import { focusId, focusMarker, splitSuffix, isOpen, isDone, isCancelled, linkDate, linkTargets, markCancelled, markDone, markOpen, memoLines, newTaskLine, nextInstanceLine, parseTaskLine, removeDue, setDescription, setDue, setRepeat, setText, setTime } from '../domain/task';
import { appendRule, changeOccurrence, parseRecurringSchedules, prepareScheduleRepeat, recurringLine, retainsOriginal, setRetainedRule, withSeriesTitle, withUntil, type RecurringSchedule, type ScheduleFields, type ScheduleScope } from '../domain/recurringSchedule';
import { nextDate, parseRepeat } from '../domain/repeat';
import { LineChangedError, type MoveTarget, type TaskSnapshot, type Tx, Writer } from './writer';
import { habitNote, toggleInList } from '../domain/habit';
import { categoryOf, extractTags, noteTagNames, projectCategory, PROJECT_CATEGORY, tagsOf, withCategoryTag, withCategoryTags, withSpanCategory } from '../domain/category';
import { frequencyForLanguage, propertyKey, propertySnapshot, scalarProperty, setScalarProperty } from '../domain/properties';
import { cleanProjectName, DEADLINE_KEYS, goalOf, isDateProjectName, matchesProjectType, noteLang, PROJECT_ARCHIVE_FOLDER, projectNotePath, projectTemplate, STATUS_KEYS, statusOf, statusValue, withGoal, withMilestone, type Goal, type ProjectStatus } from '../domain/project';
import { showToast } from './toast';
import { projectCreationError, registerProjectHome, type Project, type ProjectMoveSelection, Projects } from './projects';
import { checkProjectFolder, moveProject } from './projectMoves';
import { projectCategoryEdit } from './projectCategory';
import { propertiesForEdit } from './noteTags';
import { applyTemplate, dailyDateOf, normalizeFolder, readTemplate, type PeriodicNoteKind } from './dailyNotes';
import { habitFolders } from './habits';

export interface SummaryDraft {
	date: string;
	/** null 表示打开时还没有日记，空字符串表示已有日记但总结为空。 */
	original: string | null;
	path: string;
}

type FocusSource = { kind: 'task'; task: Task } | { kind: 'schedule'; schedule: Schedule };
export type FocusTarget = (FocusSource & { snapshotAtStart?: Promise<SourceSnapshot | null> }) | null;
export interface FocusDay { date: string; ranges: ActualRange[] }
export interface FocusRecord extends FocusDay { following?: FocusDay[]; title: string; target: FocusTarget }

function newFocusId(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export type CategoryTarget =
	| { kind: 'task'; task: Task }
	| { kind: 'schedule'; schedule: Schedule; path: string }
	| { kind: 'span'; name: string; dates: string[] }
	| { kind: 'habit'; path: string }
	| { kind: 'project'; path: string; expectedFile?: TFile | null };

interface RecentEdit {
	file: TFile;
	task: Task;
	maxSourceParseGen: number;
	actualLine: number;
	children: string;
	raw: string;
	next: string;
}

function taskChildren(task: Task): string {
	return task.milestoneChildren ?? task.subtasks?.map((s) => s.raw).join('\n') ?? '';
}

/** 主行改写和新增子行都只以 process 中已核实的位置及其实际写入结果为准。 */
function projectTaskSource(lines: readonly string[], line: number): MilestoneSource {
	const raw = lines[line]!;
	const milestoneChildren = blockChildren(lines, line);
	const sameRawLines = [line], sameBlockLines = [line];
	lines.forEach((other, i) => {
		if (i === line || other !== raw) return;
		sameRawLines.push(i);
		if (blockChildren(lines, i) === milestoneChildren) sameBlockLines.push(i);
	});
	return { line, raw, milestoneChildren, milestoneLineCount: lines.length, sameRawLines, sameBlockLines, sameBlockCount: sameBlockLines.length };
}

export class Actions {
	readonly writer: Writer;
	// 值为 true 表示索引已通知，只有仍在排队的同篇操作需要这笔映射。
	private recent = new Map<RecentEdit, boolean>();
	private pendingByPath = new Map<string, number>();
	private spawned = new Map<string, { path: string; raw: string; line: number; sourcePath: string; sourceRaw: string }>();
	private pending = 0;

	/** projects：和界面共用同一份项目名录；不传就自己建一份 */
	constructor(private app: App, private index: TaskIndex, private settings: () => LexDaysSettings, private projects: Projects = new Projects(app, settings),
		private chooseScope?: () => Promise<ScheduleScope | null>) {
		this.writer = new Writer(app, index);
		const expire = () => {
			for (const edit of this.recent.keys()) {
				if (this.pendingByPath.has(edit.task.path)) this.recent.set(edit, true);
				else this.recent.delete(edit);
			}
		};
		index.on('updated', (source) => { if (source !== 'write') expire(); });
		index.on('expire-edits', expire);
	}

	private async run(message: Parameters<Writer['run']>[0], work: Parameters<Writer['run']>[1]): Promise<boolean> {
		this.pending++;
		try { return await this.writer.run(message, work); }
		finally { this.pending--; }
	}

	private async runTask(input: Task | Task[], message: Parameters<Writer['run']>[0], work: Parameters<Writer['run']>[1]) {
		const tasks = Array.isArray(input) ? input : [input];
		const edits = tasks.filter((task) => task.milestone || this.index.projectSource(task))
			.map((task) => this.index.beginMilestoneEdit(task));
		const paths = new Set(tasks.map((task) => task.path));
		for (const path of paths) this.pendingByPath.set(path, (this.pendingByPath.get(path) ?? 0) + 1);
		try { return await this.run(message, work); }
		finally {
			for (const edit of edits) edit.stop();
			for (const path of paths) {
				const left = this.pendingByPath.get(path)! - 1;
				if (left) this.pendingByPath.set(path, left);
				else this.pendingByPath.delete(path);
			}
			for (const [edit, expired] of this.recent) {
				if (expired && !this.pendingByPath.has(edit.task.path)) this.recent.delete(edit);
			}
		}
	}

	private file(path: string): TFile {
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) throw new LineChangedError();
		return f;
	}

	// 按写入顺序衔接旧快照，每笔只用一次，勾选再取消也不会形成循环。
	private currentTask(task: Task) {
		const source = this.index.projectTask(task);
		if (source) return source;
		let { line, raw } = task;
		const children = taskChildren(task);
		if (!this.recent.size) return { line, raw, children };
		const file = this.app.vault.getAbstractFileByPath(task.path);
		for (const edit of this.recent.keys()) {
			if (edit.file !== file || edit.task.path !== task.path || edit.raw !== raw || edit.children !== children) continue;
			// 写后才解析出的同文行已有自己的原文，不能接上这笔改动。
			if (task.taskParseGen === undefined ? edit.task !== task : task.taskParseGen > edit.maxSourceParseGen) continue;
			// 只有发起写入的原快照可跨行跟随。重解析出的其他快照必须命中实际写入行。
			if (edit.task !== task && edit.actualLine !== line) continue;
			line = edit.actualLine;
			raw = edit.next;
		}
		return { line, raw, children };
	}

	private currentRaw(task: Task): string {
		return this.currentTask(task).raw;
	}

	private modifyTask(tx: Tx, task: Task, edit: (content: string, line: number, raw: string, file: TFile) => string | null,
		target?: string | null, kind: 'edit' | 'remove' | 'insert' | MoveTarget = 'edit', subStart?: number): Promise<void> {
		// locateTask 用索引记录的主页和本次 process 的正文核对类型，不能再问正在重建的缓存。
		const file = this.index.projectSource(task) ?? this.file(task.path);
		let snapshot: TaskSnapshot | undefined;
		let original: MilestoneSource | undefined;
		const change = (content: string) => {
			const { line, raw } = this.currentTask(task);
			const old = splitLines(content).lines;
			const at = this.index.locateTask(task, file, old, line, raw, target);
			if (at === null) return null;
			if (at === 'unchanged') return content;
			const next = edit(content, at, raw, file);
			if (next !== null && next !== content) {
				// 只描述本次核对过的差异。由 Writer 等待宿主确认后推进引用。
				const rows = splitLines(next).lines;
				const hit = kind === 'insert' ? blockRange(old, at)[1] : at;
				const before = kind === 'insert' ? null : projectTaskSource(old, hit);
				if (typeof kind === 'object' && before) {
					// 预读和实际剪取必须是同一块。原块被改后，不能接手剩下的同文副本。
					if (original && (original.raw !== before.raw || original.milestoneChildren !== before.milestoneChildren
						|| original.sameBlockCount !== before.sameBlockCount)) return null;
					original = before;
				}
				const after = kind === 'remove' || typeof kind === 'object' ? null : projectTaskSource(rows, hit);
				snapshot = this.index.taskSnapshot(task, file, hit, before, after, rows.length - old.length, subStart);
			}
			return next;
		};
		return typeof kind === 'object' ? tx.transfer(file, change, kind, () => snapshot) : tx.modify(file, change, () => snapshot);
	}

	private async editTask(tx: Tx, task: Task, fn: (l: string) => string | null, target?: string | null) {
		let change: RecentEdit | undefined;
		await this.modifyTask(tx, task, (c, line, raw, file) => editLine(c, line, raw, (l, actualLine) => {
			const next = fn(l);
			if (next === null || next === raw) return next;
			const children = this.currentTask(task).children;
			change = { file, task, actualLine, children, raw, next, maxSourceParseGen: this.index.taskParseGen(file) };
			return next;
		}), target);
		if (change) await this.rememberRaw(tx, change);
	}

	private rememberRaw(tx: Tx, change: RecentEdit) {
		return tx.effect({ apply: async () => { this.recent.set(change, false); }, unchanged: () => true,
			revert: async () => { this.recent.delete(change); } });
	}

	/** 点复选框：开着的勾掉，勾掉的或不做的回到开着 */
	/** 勾选不出底部提示：再点一下就是撤销（11-26 用户：「不需要」；Things、Todoist、苹果提醒事项同样不提示）。写失败照样提示 */
	toggle(task: Task): Promise<boolean> {
		return this.finishTask(task, false);
	}

	cancel(task: Task): Promise<boolean> {
		return this.finishTask(task, true);
	}

	private finishTask(task: Task, cancel: boolean): Promise<boolean> {
		let message: string | null = cancel ? t('已标为不做') : null;
		return this.runTask(task, () => message, async (tx) => {
			const raw = this.currentRaw(task);
			const source = splitBom(raw).body;
			const p = parseTaskLine(source, task.isDaily);
			if (!p) throw new LineChangedError();
			const key = `${task.path}\0${task.line}\0${markOpen(source)}`;
			if (!cancel && (isDone(p.status) || isCancelled(p.status))) {
				let ownedKey = key;
				let next = this.spawned.get(key);
				// 前面加了属性或别的行，源行号会变；只在源原文仍唯一时重新定位。
				if (!next) {
					const matches = [...this.spawned].filter(([, value]) => value.sourcePath === task.path && value.sourceRaw === source);
					if (matches.length === 1) {
						const content = await this.app.vault.cachedRead(this.file(task.path));
						if (splitLines(splitBom(content).body).lines.filter((l) => l === source).length === 1) [ownedKey, next] = matches[0]!;
					}
				}
				await this.editTask(tx, task, markOpen);
				if (next) {
					const f = this.app.vault.getAbstractFileByPath(next.path);
					if (f instanceof TFile) await tx.modify(f, (c) => removeTaskInstance(c, next.line, next.raw));
					const owned = next;
					await tx.effect({ apply: async () => { this.spawned.delete(ownedKey); }, unchanged: () => true,
						revert: async () => { this.spawned.set(ownedKey, owned); } });
				}
				return;
			}
			await this.editTask(tx, task, (l) => cancel ? markCancelled(l, todayYmd()) : markDone(l, todayYmd()));
			if (!p.repeat || !isOpen(p.status)) return;
			const today = todayYmd();
			const date = nextDate(p.repeat, p.due ?? task.noteDate ?? today, today);
			if (!date) { if (!parseRepeat(p.repeat)?.until) message = t('已做完，重复规则不支持'); return; }
			const otherDay = task.isDaily && !p.due;
			const line = nextInstanceLine(source, otherDay ? undefined : date, task.isDaily);
			if (line === null) throw new LineChangedError();
			const target = otherDay ? await tx.daily(date) : null;
			let added = false;
			let at = -1;
			const append = (c: string, sourceLine = task.line) => {
				if (splitLines(splitBom(c).body).lines.includes(line)) return c;
				const result = otherDay ? insertTaskLines(c, this.settings().tasksHeading, [line])
					: insertAfterBlock(c, sourceLine, this.currentRaw(task), [line]);
				if (result !== null) { added = true; at = splitLines(result).lines.indexOf(line); }
				return result;
			};
			if (target) await tx.modify(target, append);
			else await this.modifyTask(tx, task, append, undefined, 'insert');
			if (added) {
				const next = { path: target?.path ?? task.path, raw: line, line: at, sourcePath: task.path, sourceRaw: splitBom(this.currentRaw(task)).body };
				await tx.effect({ apply: async () => { this.spawned.set(key, next); }, unchanged: () => true,
					revert: async () => { this.spawned.delete(key); } });
				message = t('已做完，下一条在 {d}', { d: monthDay(date) });
			}
		});
	}

	/** 改期：日记里没有显式日期的整块移到新日期日记，其余只改原行的日期。 */
	/** time：undefined＝钟点不动；字符串＝改成这个钟点；null＝去掉钟点（拖到「全天」） */
	private async move(tx: Tx, task: Task, date: string, time?: string | null) {
		const raw = this.currentRaw(task);
		const parsed = parseTaskLine(raw, task.isDaily);
		if (!parsed) throw new LineChangedError();
		const retime = (l: string) => (time === undefined ? l : (setTime(l, time) ?? l));
		if ((parsed.due ?? task.noteDate) === date) {
			if (time !== undefined && (time ?? undefined) !== parsed.time) await this.editTask(tx, task, (l) => setTime(l, time));
			return;
		}
		if (task.isDaily && !parsed.due) {
			const target = await tx.daily(date);
			if (target.path === task.path) return;
			let block: string[] = [];
			await this.modifyTask(tx, task, (c, line) => {
				const r = takeBlock(c, line, raw);
				if (!r) return null;
				block = r.block;
				if (block[0] !== undefined) block[0] = retime(block[0]);
				return r.content;
			}, undefined, { file: target, insert: c => insertTaskLines(c, this.settings().tasksHeading, block) });
			return;
		}
		await this.editTask(tx, task, (l) => { const d = setDue(l, date, task.isDaily); return d === null ? null : retime(d); });
	}

	reschedule(task: Task, date: string): Promise<boolean> {
		return this.runTask(task, t('已改到 {d}', { d: monthDay(date) }), (tx) => this.move(tx, task, date));
	}

	/** 拖到周视图时间轴的某个钟点（time）或「全天」那条（null）：改日期，同时改钟点 */
	rescheduleAt(task: Task, date: string, time: string | null): Promise<boolean> {
		const d = time ? `${monthDay(date)} ${time}` : monthDay(date);
		return this.runTask(task, t('已改到 {d}', { d }), (tx) => this.move(tx, task, date, time));
	}

	/** 全部改到今天：同一篇里的从下往上改，行号不互相影响；一次撤销全部还原 */
	rescheduleAll(tasks: Task[], date: string): Promise<boolean> {
		const since = this.settings().linkOverdueSince;
		const ordered = tasks.filter((t) => this.index.canMoveTask(t) && !(t.dueFromLink && t.date && t.date < since))
			.sort((a, b) => (a.path === b.path ? b.line - a.line : a.path < b.path ? -1 : 1));
		if (!ordered.length) return Promise.resolve(false);
		let moved = 0;
		return this.runTask(ordered, () => t('已把 {n} 条改到今天', { n: moved }), async (tx) => {
			for (const task of ordered) if (this.index.canMoveTask(task)) {
				await this.move(tx, task, date);
				moved++;
			}
			if (!moved) throw new LineChangedError(t('无法读取笔记'));
		});
	}

	/** 周视图点字改：只换描述 */
	editText(task: Task, text: string): Promise<boolean> {
		if (text.trim() === task.description.trim()) return Promise.resolve(true);
		return this.runTask(task, t('已改好'), (tx) => this.editTask(tx, task, (l) => setDescription(l, text)));
	}

	editTaskText(task: Task, text: string, opts: { newProjects?: string[]; origins?: readonly number[] } | readonly number[] = {}): Promise<boolean> {
		const { origins, newProjects } = 'length' in opts ? { origins: opts, newProjects: undefined } : opts;
		let clash = false;
		return this.runTask(task, () => (clash ? t('已有同名笔记，没有新建项目') : t('已改好')), async (tx) => {
			if (await this.ensureNewProjects(tx, newProjects)) clash = true;
			const edit = (line: string) => setText(line, text, origins, task.isDaily);
			await this.editTask(tx, task, edit, task.milestone ? edit(task.raw) : undefined);
		});
	}

	setRepeat(task: Task, rule: string | null): Promise<boolean> {
		return this.runTask(task, t('已改好'), (tx) => this.editTask(tx, task, (l) => setRepeat(l, rule)));
	}

	clearDue(task: Task): Promise<boolean> {
		return this.runTask(task, t('已改好'), (tx) => this.editTask(tx, task, (line) => {
			const next = removeDue(line, task.isDaily);
			if (next === null && linkTargets(line).filter(linkDate).length >= 2) {
				throw new LineChangedError(t('这一行有两个日期链接，请在笔记里修改'));
			}
			return next;
		}));
	}

	setTaskTime(task: Task, start: string | null, end?: string | null): Promise<boolean> {
		return this.runTask(task, t('已改好'), (tx) => this.editTask(tx, task, (l) => setTime(l, start, end)));
	}

	/** 在某天日记「## 待办」最后加一条；没有日记就按模板新建 */
	/** newProjects：文字里刚写的 [[新项目]]，同一次写入里把项目笔记建出来（一次撤销两步都退） */
	addTask(date: string, text: string, opts: { newProjects?: string[]; project?: Project | { name: string; create: boolean } } = {}): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		const name = this.projects.linkName(opts.project?.name ?? null);
		if (name === undefined) return Promise.resolve(false);
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : t('已添加待办')), async (tx) => {
			const item = opts.project;
			if (item) await this.index.refreshStorageSettings();
			const path = item ? this.index.dailyWritePath(date) : undefined;
			const group = opts.newProjects?.length && item ? this.projects.forCreation() : undefined;
			const link = item ? await this.projectLink(tx, 'path' in item ? item : name, path!, 'create' in item && item.create, text, undefined, group) : null;
			if (await this.ensureNewProjects(tx, opts.newProjects, group)) clash = true;
			const f = await tx.daily(date, path);
			clash ||= !!link?.clash;
			await tx.modify(f, (c) => insertTaskLines(c, this.settings().tasksHeading, [newTaskLine(link ? link.apply(text) : text)]));
		});
	}

	/** 无日期待办写进固定的普通笔记，切换界面语言后仍使用同一个文件。 */
	addInboxTask(text: string): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(false);
		const path = INBOX_NOTE_PATH;
		const settings = this.settings();
		if (settings.inboxHidden.includes(path) || settings.inboxExclude.some((folder) => normalizeFolder(folder) === path)) {
			showToast(t('收集箱笔记已隐藏'));
			return Promise.resolve(false);
		}
		return this.run(t('已添加待办'), async (tx) => {
			const file = await tx.note(path, '');
			await tx.modify(file, (c) => insertTaskLines(c, settings.tasksHeading, [newTaskLine(text.trim())]));
		});
	}

	/** 周视图编辑时回车：在这一条下面插一条（缩进一样） */
	addTaskAfter(task: Task, text: string, opts: { newProjects?: string[] } = {}): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		let clash = false;
		return this.runTask(task, () => (clash ? t('已有同名笔记，没有新建项目') : t('已添加待办')), async (tx) => {
			if (await this.ensureNewProjects(tx, opts.newProjects)) clash = true;
			await this.modifyTask(tx, task,
				(c, line, raw) => insertAfterBlock(c, line, raw, [newTaskLine(text, task.indent, task.bullet)]), undefined, 'insert');
		});
	}

	/** 侧栏输入框：记成快速笔记（今天日记「## 快速笔记」下 - HH:mm 内容），或记成待办。
	 *  心情已在点击表情时保存。这里只给快速笔记加表情，避免覆盖后来在别处修改的心情。 */
	addMemo(text: string, asTask: boolean, mood?: number, opts: { newProjects?: string[] } = {}): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		const today = todayYmd();
		if (asTask) return this.addTask(today, text.replace(/\n+/g, ' '), opts);
		const lines = memoLines(hhmm(), withMood(text.trim(), mood));
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : t('已记下')), async (tx) => {
			if (await this.ensureNewProjects(tx, opts.newProjects)) clash = true;
			const f = await tx.daily(today);
			await tx.modify(f, (c) => insertUnderHeading(c, this.settings().notesHeading, lines));
		});
	}

	editMemo(date: string, memo: FileMemo, text: string): Promise<boolean> {
		if (!text.trim()) return this.deleteMemo(date, memo);
		return this.run(t('已改好'), async (tx) => {
			this.requireDay(date);
			const path = this.index.dailyPath(date);
			if (!path) throw new LineChangedError();
			const first = memo.raw[0]!;
			let prefix = /^(?:[-*+]|\d+[.)])\s+/.exec(first)?.[0];
			if (!prefix) throw new LineChangedError();
			if (memo.timed) prefix += /^\d{1,2}:\d{2}(?:\s+|$)/.exec(first.slice(prefix.length))?.[0] ?? '';
			prefix += /^(?:😠|🙁|😐|🙂|😄)\s*/u.exec(first.slice(prefix.length))?.[0] ?? '';
			if (!/\s$/.test(prefix)) prefix += ' ';
			const [head = '', ...rest] = text.replace(/\r/g, '').trim().split('\n');
			const next = [prefix + head, ...rest.map((s) => s ? '  ' + s : '')];
			await tx.modify(this.file(path), (c) => replaceBlock(c, memo.line, memo.raw, next));
		});
	}

	deleteMemo(date: string, memo: FileMemo): Promise<boolean> {
		return this.run(t('已删除'), async (tx) => {
			this.requireDay(date);
			const path = this.index.dailyPath(date);
			if (!path) throw new LineChangedError();
			await tx.modify(this.file(path), (c) => replaceBlock(c, memo.line, memo.raw, []));
		});
	}

	private async openNote(getFile: (tx: Tx) => Promise<TFile>, newLeaf: boolean): Promise<void> {
		let file: TFile | undefined;
		const ok = await this.run(null, async (tx) => { file = await getFile(tx); });
		if (ok && file) await this.app.workspace.getLeaf(newLeaf).openFile(file);
	}

	/** 打开某天的日记；没有就按模板新建（同 Obsidian「打开今天的日记」，不出提示） */
	openDaily(date: string, newLeaf = false): Promise<void> {
		return this.openNote((tx) => tx.daily(date), newLeaf);
	}

	/** 打开并定位重点。缺标题时定位文末，等实际新增重点时再补。 */
	async openWeekly(date: string): Promise<void> {
		if (this.index.sandboxed) return;
		const heading = this.settings().focusHeading;
		let file: TFile | undefined;
		const ok = await this.run(t('已新建周记'), async (tx) => {
			const initial = ensureEntryHeading('', heading);
			if (initial === null) throw new LineChangedError();
			file = await tx.periodic('weekly', date, initial);
		});
		if (!ok || !file) return;
		const content = await this.app.vault.cachedRead(file);
		await this.app.workspace.getLeaf(false).openFile(file, { active: true, eState: { line: sectionEntryLine(content, heading), ch: 0, focus: true } });
	}

	/** 新增周重点/月目标：日期重新解析路径，统一经 Writer 排队、撤销。 */
	addPeriodicEntry(kind: PeriodicNoteKind, date: string, text: string): Promise<boolean> {
		return this.run(t('已记下'), async (tx) => {
			const heading = this.settings()[kind === 'weekly' ? 'focusHeading' : 'goalsHeading'];
			const initial = addSectionEntry('', heading, text, kind === 'monthly');
			if (initial === null) throw new LineChangedError();
			const f = await tx.periodic(kind, date, initial);
			await tx.modify(f, (content) => addSectionEntry(content, heading, text, kind === 'monthly'));
		});
	}

	/** path 和 entry 来自 Store 快照；设置变化后不重定向到另一篇笔记。 */
	changePeriodicEntry(kind: PeriodicNoteKind, path: string, entry: SectionEntry, change: SectionEntryChange, newProjects?: string[]): Promise<boolean> {
		return this.run('remove' in change ? t('已删除') : t('已改好'), async (tx) => {
			if (newProjects?.length) await this.ensureNewProjects(tx, newProjects);
			await tx.modify(this.file(path), (content) =>
				changeSectionEntry(content, this.settings()[kind === 'weekly' ? 'focusHeading' : 'goalsHeading'], entry, change));
		});
	}

	toggleHabit(name: string, checked: boolean): Promise<boolean> {
		const today = todayYmd();
		return this.run(checked ? t('已取消打卡') : t('已打卡'), async (tx) => {
			this.requireDay(today);
			const f = await tx.daily(today);
			await tx.frontmatter(f, (fm) => {
				const key = propertyKey(fm, '习惯', getLang());
				const next = toggleInList(fm[key], name);
				if (next.includes(name) === checked) throw new LineChangedError();
				fm[key] = next;
			});
		});
	}

	/** 心情 1–5，写进那天日记属性「心情」；再点同一个就清掉（侧栏「心情」） */
	setMood(date: string, mood: number, current: number | null | undefined = this.index.dayInfo(date)?.mood): Promise<boolean> {
		return this.run(null, async (tx) => {
			this.requireDay(date);
			const f = await tx.daily(date);
			await tx.frontmatter(f, (fm) => {
				const key = propertyKey(fm, '心情', getLang());
				fm[key] = current === mood ? null : mood;
			});
		});
	}

	private requireDay(date: string) {
		if (this.index.dayUnreadable(date)) throw new LineChangedError(t('无法读取这天的日记，暂时无法编辑'));
	}

	private summaryConflicts = new WeakSet<SummaryDraft>();

	beginSummary(date: string, original: string): SummaryDraft | null {
		if (this.index.dayUnreadable(date) || this.index.dayPending(date)) return null;
		const path = this.index.dailyWritePath(date);
		return { date, path, original: original || this.app.vault.getAbstractFileByPath(path) ? original : null };
	}

	/** 今日总结：换掉那天日记「## 今日总结」下第一段（五年视图、底部输入框都写这里） */
	setSummary(date: string, text: string, opened?: SummaryDraft | null): Promise<boolean> {
		if (opened && text.trim() === (opened.original ?? '').trim()) return Promise.resolve(true);
		return this.run(t('已记下'), async (tx) => {
			await this.index.refreshStorageSettings();
			this.requireDay(date);
			const draft = opened === undefined ? this.beginSummary(date, this.index.dayInfo(date)?.ownSummary ?? '') : opened;
			if (!draft || draft.date !== date) throw new LineChangedError();
			if (!text.trim() && !this.index.dailyPath(date)) return;
			const f = await tx.daily(date, draft.path);
			const { summaryHeading: heading, summaryAliases: aliases } = this.settings();
			// 本次创建的模板有精确快照。输入期间才建的日记也允许把模板提示替换掉。
			let prompt = '';
			if (draft.original === null) {
				const created = tx.changes[0];
				if (created && 'file' in created && created.created) prompt = ownSummary(created.after, heading, aliases);
				else {
					const source = await readTemplate(this.app, this.index.dailySettings().template).catch(() => null);
					if (source) prompt = ownSummary(applyTemplate(source, date, f.basename), heading, aliases);
				}
			}
			await tx.modify(f, (c) => {
				this.requireDay(date);
				if (f.path !== draft.path) return null;
				const value = draft.original ? summaryOf(c, heading, aliases) : ownSummary(c, heading, aliases);
				if (value !== (draft.original ?? '') && !(draft.original === null && value === prompt)) {
					const repeated = this.summaryConflicts.has(draft);
					this.summaryConflicts.add(draft);
					throw new LineChangedError(repeated ? '' : t('总结已在别处改过，请复制后重新打开'));
				}
				return setFirstParagraph(c, heading, text);
			});
		});
	}

	/** 新建期间：往这几天日记的 tags 里各加一个「期间/名字」（选中分类时写「期间/分类id/名字」），哪天没有日记就按模板新建 */
	addSpan(name: string, dates: string[], categoryId?: string | null): Promise<boolean> {
		const categories = this.settings().categories;
		const category = categoryId ? categories.find((c) => c.id.toLowerCase() === categoryId.toLowerCase()) : null;
		const target = category ? withSpanCategory(name, category.id) : name;
		const tag = spanTag(this.settings().spanPrefix, target);
		return this.run(t('已新建期间'), async (tx) => {
			if (!this.index.ready) await this.index.refreshStorageSettings();
			if (!this.index.canChangeSpan(dates, true)) throw new LineChangedError(t('日记没读全，暂时无法修改整段期间'));
			for (const d of dates) {
				const f = await tx.daily(d);
				await tx.frontmatter(f, (fm) => { const next = withSpanTag(fm['tags'], tag); if (next !== fm['tags']) fm['tags'] = next; });
			}
		});
	}

	// ---------- 右键菜单（11-27 用户：「考虑一下右键可以干嘛，删除日程还是要做的」；照 Google 日历、苹果日历、Todoist 的右键：删除、归到别的日历 / 清单）----------
	// 删除照轻操作的规矩：不弹确认，底部提示带「撤销」（Gmail、Google 日历删除后同样给撤销）

	/** 点击开始时只读来源文件。读不到或旧菜单所指的块已失效时，不降级成按行号猜测。 */
	bindFocusTarget(target: FocusTarget): FocusTarget {
		if (!target || (target.kind === 'task' && !target.task.time)) return target;
		const source: FocusSource = target.kind === 'task' ? { kind: 'task', task: { ...target.task } }
			: { kind: 'schedule', schedule: { ...target.schedule } };
		return { ...source, snapshotAtStart: this.snapshotFocusSource(source).catch(() => null) };
	}

	private async snapshotFocusSource(source: FocusSource): Promise<SourceSnapshot | null> {
		const row = source.kind === 'task' ? source.task : source.schedule;
		const path = source.kind === 'task' ? source.task.path : source.schedule.series?.path ?? schedulePath(source.schedule, this.index);
		if (!path) return null;
		const settings = this.settings();
		const content = await this.app.vault.cachedRead(this.file(path));
		const rows = source.kind === 'task' ? parseFileTasks(content, settings.skipHeadings)
			: source.schedule.series ? parseRecurringSchedules(content, path).map((r) => r.schedule)
				: parseSchedules(content, settings.scheduleHeading);
		const indexed = row.focusSource?.(row);
		if (indexed && locateSourceRow(splitLines(content).lines, rows, indexed) !== row.line) return null;
		return indexSource(content, rows)(row);
	}

	/** 整次专注只有一个事务。仅开始日匹配的日程可改原行，续段一律按自然日入账。 */
	recordFocus({ date, ranges, following = [], target, title }: FocusRecord): Promise<boolean> {
		const days = [{ date, ranges }, ...following];
		if (days.some((day) => !day.ranges.length)) return Promise.resolve(false);
		return this.run(t('已记入日程'), async (tx) => {
			const s = target?.kind === 'schedule' ? target.schedule : undefined;
			const source = target?.kind === 'task' ? target.task : s;
			const start = target?.snapshotAtStart ? await target.snapshotAtStart : source?.focusSource?.(source);
			const names = days.map(day => target?.kind === 'task' ? this.taskFocusTitle(target.task, day.date, title) : s?.title ?? title);
			function snapshot(): SourceSnapshot {
				if (!start || start.startLineNo !== source?.line || start.startRawLine !== source.raw) throw new LineChangedError();
				return start;
			}
			let id = s && !s.series ? focusId(s.suffix ?? '') : undefined;
			if (target?.kind === 'task' && target.task.time) {
				// 只给有计划工时的待办加一次标识。原行核对、关联日程及跨日写入一起撤销。
				const task = target.task;
				await tx.modify(this.file(task.path), (c) => updateSourceRow(c, parseFileTasks(c, this.settings().skipHeadings), snapshot(), (raw) => {
					const existing = focusId(raw);
					id = existing ?? newFocusId();
					const parts = splitSuffix(raw);
					return existing ? raw : parts.base + ' ' + focusMarker(id) + (parts.suffix ?? '');
				}));
			} else if (s && s.date !== date) {
				// 选中的重复实例独立落盘，关联只属于这一期。普通计划仍在原行显示。
				const key = id ?? newFocusId();
				const marker = ' ' + focusMarker(key, 'plan');
				if (s.series) {
					await this.editSeries(tx, s, (c) => changeOccurrence(c, s, 'once', undefined, snapshot()));
					await this.writeSchedule(tx, s.date, { ...s, suffix: marker });
				} else {
					const path = schedulePath(s, this.index);
					if (!path) throw new LineChangedError();
					await tx.modify(this.file(path), (c) => updateSourceRow(c, parseSchedules(c, this.settings().scheduleHeading), snapshot(), (raw) => {
						if (id) return raw;
						const parts = splitSuffix(raw);
						return parts.base + marker + (parts.suffix ?? '');
					}));
				}
				id = key;
			}
			for (const [i, day] of days.entries()) {
				if (s && s.date === date && day.date === date) {
					if (s.series) {
						await this.editSeries(tx, s, (c) => changeOccurrence(c, s, 'once', undefined, snapshot()));
						await this.writeSchedule(tx, date, { ...s, suffix: undefined, actualRanges: day.ranges });
					} else {
						const path = schedulePath(s, this.index);
						if (!path) throw new LineChangedError();
						// 单段专注只写了一次起止，首次追加时把这段实做也移入括号。
						const added = s.end && !s.actualRanges?.length && focusId(s.suffix ?? '', 'actual')
							? [{ start: s.start, end: s.end }, ...day.ranges] : day.ranges;
						await tx.modify(this.file(path), (c) => updateSourceRow(c, parseSchedules(c, this.settings().scheduleHeading), snapshot(), (raw) => withActual(raw, added)));
					}
					continue;
				}
				const name = names[i]!;
				await this.writeSchedule(tx, day.date, {
					start: day.ranges[0]!.start, end: day.ranges[day.ranges.length - 1]!.end, title: name,
					suffix: ' ' + focusMarker(id ?? newFocusId()),
					actualRanges: day.ranges.length > 1 ? day.ranges : undefined,
				});
			}
		});
	}

	private taskFocusTitle(task: Task, date: string, fallback: string): string {
		const categories = this.settings().categories;
		const category = this.projects.categoryFor(task.body, categories, task.path);
		// 保留原有双链（含别名），只补字段后面的链接、项目笔记自身和继承的分类。
		let title = calendarFields(task.description.replace(/^\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?\s+/, '')).clean || fallback;
		if (category && !categoryOf(extractTags(title), categories)) title += ' #' + category.id;
		const links = linkTargets(title);
		for (const link of new Set(task.links)) if (!links.includes(link)) {
			const original = [...task.tail.matchAll(/\[\[([^\]|#]+)[^\]]*\]\]/g)].find((m) => m[1]!.trim() === link);
			title += ' ' + (original?.[0] ?? `[[${link}]]`);
		}
		const own = this.projects.byPath(task.path);
		if (own && !this.projects.ofLinks(task.links).includes(own)) {
			const path = this.index.dailyWritePath(date);
			title += ` [[${this.app.metadataCache.fileToLinktext(this.file(own.path), path, true)}]]`;
		}
		return title;
	}

	private async writeSchedule(tx: Tx, date: string, fields: ScheduleFields, rule?: string): Promise<void> {
		if (rule) {
			const parsed = parseRepeat(rule);
			if (!parsed || (parsed.until && parsed.until < date)) throw new Error(t('结束日期早于开始日期'));
			await this.index.refreshStorageSettings();
			const line = recurringLine(fields, date, rule);
			const path = this.index.recurringPath();
			await tx.note(path, '', { update: (content) => appendRule(content, line, path) });
		} else {
			const file = await tx.daily(date);
			const set = this.settings();
			await tx.modify(file, (c) => insertUnderHeadingBefore(c, set.scheduleHeading, [scheduleLine(fields, date)], set.tasksHeading));
		}
	}

	private async modifyInstance(s: Schedule, message: string, next?: { date: string; fields: ScheduleFields }, newProjects?: string[]): Promise<boolean> {
		const series = s.series!;
		const scope = await this.chooseScope?.();
		if (!scope) return false;
		let clash = false;
		return this.run(() => clash ? t('已有同名笔记，没有新建项目') : message, async (tx) => {
			const until = parseRepeat(series.rule)?.until;
			const rule = next && until && next.date !== s.date
				? withUntil(series.rule, addDays(until, diffDays(s.date, next.date))) : series.rule;
			clash = await this.ensureNewProjects(tx, newProjects);
			await this.editSeries(tx, s, (c) => changeOccurrence(c, s, scope, next && { ...next, rule }));
			if (next && scope === 'once') await this.writeSchedule(tx, next.date, { ...next.fields, suffix: undefined });
		});
	}

	private async editSeries(tx: Tx, s: Schedule, edit: (content: string) => string | null): Promise<void> {
		await this.index.refreshStorageSettings();
		if (this.index.recurringPath() !== s.series?.path) throw new LineChangedError();
		await tx.modify(this.file(s.series.path), edit);
	}

	setScheduleRepeat(s: Schedule, path: string, rule: string | null, ...snapshot: [retained?: RecurringSchedule | null]): Promise<boolean> {
		s = { ...s, path: s.path ?? path };
		// 菜单显式传入 undefined 表示打开时没有规则。只有省略第四个参数的直接调用才在此取快照。
		const retained = snapshot.length ? snapshot[0] : this.index.retainedScheduleRule(s);
		return this.run(t('已改好'), async (tx) => {
			const parsed = rule && parseRepeat(rule);
			if (rule && (!parsed || (parsed.until && parsed.until < s.date))) throw new Error(t('结束日期早于开始日期'));
			if (s.series) {
				const next = rule ? { date: s.date, fields: s, rule } : undefined;
				return this.editSeries(tx, s, (c) => changeOccurrence(c, s, 'repeat', next));
			}
			const keep = retainsOriginal(s);
			if (!keep && !rule) return;
			await this.index.refreshStorageSettings();
			const file = this.index.recurringPath();
			const current = this.index.retainedScheduleRule(s);
			const noteDate = dailyDateOf(path, this.index.dailySettings());
			if (!noteDate || path !== s.path || file === path) throw new LineChangedError();
			if (retained === null || current === null || !!current !== !!retained) throw new LineChangedError();
			// 索引能发现跨笔记的歧义。原文件可能还没触发索引更新，在事务内再核对正文。
			await tx.modify(this.file(path), (c) => prepareScheduleRepeat(c, this.settings().scheduleHeading, path, noteDate, s));
			if (!keep && rule) return this.writeSchedule(tx, s.date, s, rule);
			if (!retained && !rule && !this.app.vault.getAbstractFileByPath(file)) return;
			await tx.note(file, '', { update: (c) => setRetainedRule(c, file, s, retained, rule) });
		});
	}

	/** 拖动日程（11-27 用户：「日程无法拖动」）：同一天只换钟点；换了天就从原来那篇删掉、写进那天日记「## 日程」下；时长不变 */
	moveSchedule(s: Schedule, path: string, date: string, time?: string | null): Promise<boolean> {
		const m = movedSchedule(s, date, time);
		const d = time ? `${monthDay(date)} ${time}` : monthDay(date);
		if (s.series) return this.modifyInstance(s, t('已改到 {d}', { d }), { date, fields: { ...m, title: s.title } });
		const set = this.settings();
		return this.run(t('已改到 {d}', { d }), async (tx) => {
			if (date === s.date) {
				await tx.modify(this.file(path), (c) => editLine(c, s.line, s.raw, () => m.line));
				return;
			}
			const f = await tx.daily(date);
			let copies: number | undefined;
			await tx.transfer(this.file(path), c => {
				const count = splitLines(c).lines.filter(line => line === s.raw).length;
				if (copies !== undefined && copies !== count) return null;
				copies = count;
				return removeLine(c, s.line, s.raw);
			}, {
				file: f, insert: c => insertUnderHeadingBefore(c, set.scheduleHeading, [m.line], set.tasksHeading),
			});
		});
	}

	/** 删掉一条待办（连同它下面缩进的子行） */
	deleteTask(task: Task): Promise<boolean> {
		return this.runTask(task, t('已删除'), (tx) => this.modifyTask(tx, task, (c, line, raw) => takeBlock(c, line, raw)?.content ?? null, undefined, 'remove'));
	}

	// ---------- 子待办：父待办下面缩进的行。先核对父待办那一行和子行本身，再只动那一行 ----------

	private modifySubtask(task: Task, item: SubTask, message: string | null, edit: typeof toggleSubLine) {
		return this.runTask(task, message, (tx) => {
			// 排队期间上一笔可能已经删掉兄弟子树。到本笔开始时才读取最新相对位置。
			const sub = this.index.subtaskSource(task, item);
			if (!sub) throw new LineChangedError();
			return this.modifyTask(tx, task, (c, line, raw) => edit(c, line, raw, line + 1 + sub.relIndex, sub.subLines),
				undefined, 'edit', sub.relIndex);
		});
	}

	/** 子待办 [ ] ↔ [x]；和勾选待办一样不出提示 */
	toggleSubtask(task: Task, sub: SubTask): Promise<boolean> {
		return this.modifySubtask(task, sub, null, toggleSubLine);
	}

	addSubtask(task: Task, text: string): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		return this.runTask(task, t('已添加子任务'), (tx) => this.modifyTask(tx, task,
			(c, line, raw) => addSubLine(c, line, raw, text, this.settings().skipHeadings)));
	}

	editSubItem(task: Task, item: SubTask, text: string): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		return this.modifySubtask(task, item, t('已改好'), (...args) => editSubLine(...args, text));
	}

	deleteSubItem(task: Task, item: SubTask): Promise<boolean> {
		return this.modifySubtask(task, item, t('已删除'), removeSubLine);
	}

	/** 删掉一条日程（那一行） */
	deleteSchedule(s: Schedule, path: string): Promise<boolean> {
		if (s.series) return this.modifyInstance(s, t('已删除'));
		return this.run(t('已删除'), (tx) => tx.modify(this.file(path), (c) => removeLine(c, s.line, s.raw)));
	}

	/** 删掉一段期间：连着这几天日记属性 tags 里的「期间/名字」都去掉 */
	deleteSpan(name: string, dates: string[]): Promise<boolean> {
		const tag = spanTag(this.settings().spanPrefix, name);
		return this.run(t('已删除'), async (tx) => {
			for (const d of dates) {
				if (!this.index.canChangeSpan(dates)) throw new LineChangedError(t('日记没读全，暂时无法修改整段期间'));
				const path = this.index.dailyPath(d);
				if (!path) throw new LineChangedError();
				await tx.frontmatter(this.file(path), (fm) => { const next = withoutSpanTag(fm['tags'], tag); if (next !== fm['tags']) fm['tags'] = next; });
			}
		});
	}

	renameSpan(oldName: string, nextName: string, dates: string[]): Promise<boolean> {
		const name = spanTag(this.settings().spanPrefix, nextName).slice(this.settings().spanPrefix.length);
		if (!name || name === oldName) return Promise.resolve(true);
		const trip = travelEnabled(this.settings())
			? renameTripPeriod({ app: this.app, settings: this.settings(), index: this.index }, oldName, name).catch(() => null)
			: undefined;
		return this.run(t('已改好'), async (tx) => {
			const link = await trip;
			if (link === null) throw new LineChangedError();
			for (const date of new Set(dates)) {
				if (!this.index.canChangeSpan(dates)) throw new LineChangedError(t('日记没读全，暂时无法修改整段期间'));
				const path = this.index.dailyPath(date);
				if (!path) throw new LineChangedError();
				const file = this.file(path);
				await tx.frontmatter(file, (fm) => {
					const tags = tagsOf(fm.tags), prefix = this.settings().spanPrefix;
					if (!tags.some(tag => tag.replace(/^#/, '').toLowerCase() === spanTag(prefix, oldName).toLowerCase())) throw new LineChangedError();
					fm.tags = renameSpanTag(tags, prefix, oldName, name);
				});
			}
			// 关联的旅行笔记跟着改「期间」属性，同一次撤销
			await link?.(tx);
		});
	}

	// ---------- 项目：一篇笔记一个项目；每次只动核对过的那一行，全部带撤销 ----------

	/** 项目名录的缓存跟着写入作废；撤销时再作废一次 */
	private touchProjects(tx: Tx): Promise<void> {
		return tx.effect({ apply: async () => { this.projects.invalidate(); }, unchanged: () => true, revert: async () => { this.projects.invalidate(); } });
	}

	/**
	 * 没有这个项目就在项目文件夹里建一篇；返回项目笔记（或同名的普通笔记）。
	 * 路径上已有文件：不建、不覆盖，created 为 false。
	 */
	private async ensureProject(tx: Tx, rawName: string, tags = this.settings().projectNoteTags, group?: ReturnType<Projects['forCreation']>) {
		const name = cleanProjectName(rawName);
		if (!name) return null;
		const { projectFolder, createProjectFolder } = this.settings();
		const root = normalizeFolder(projectFolder);
		const path = projectNotePath(root, name, createProjectFolder);
		// 用户选中「新建」到真正写入之间，归档区可能已同步进同名笔记。
		const checkName = () => {
			const lookup = group?.lookup ?? this.projects;
			lookup.invalidate();
			const known = lookup.find(name);
			const error = projectCreationError(path, known);
			if (error) throw new Error(error);
			return known;
		};
		const known = checkName();
		if (known) return { file: this.file(known.path), created: false, project: known };
		if (createProjectFolder && name === PROJECT_ARCHIVE_FOLDER) throw new Error(t('已有同名文件或文件夹'));
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) return { file: existing, created: false, project: (group?.lookup ?? this.projects).byPath(path) };
		if (createProjectFolder) checkProjectFolder(this.app, root, name);
		const beforeCreate = () => {
			if (checkName()) throw new Error(t('已有同名笔记，没有新建项目'));
			if (createProjectFolder) checkProjectFolder(this.app, root, name);
		};
		// effect 先入栈，撤销时先移除笔记，确实离开原位后再恢复子文档标记。
		let file!: TFile;
		let unregister: (() => void) | undefined;
		await tx.effect({
			apply: async () => {
				file = await tx.note(path, projectTemplate(getLang()), { tags, createOnly: true, beforeCreate });
				unregister = registerProjectHome(this.app, file, root, createProjectFolder ? 'folder' : 'flat', 'create');
				this.projects.invalidate();
			},
			unchanged: () => this.app.vault.getAbstractFileByPath(path) === file,
			revert: async () => {
				if (this.app.vault.getAbstractFileByPath(path) !== file) unregister?.();
				this.projects.invalidate();
			},
		});
		group?.created(file);
		return { file, created: true, project: { tags: noteTagNames(tags) } };
	}

	/** 活动项目重名可沿用已有链接。归档重名时整次提交中止。 */
	private async ensureNewProjects(tx: Tx, names?: string[], group = names && names.length > 1 ? this.projects.forCreation() : undefined): Promise<boolean> {
		let clash = false;
		for (const raw of new Set(names)) {
			const made = await this.ensureProject(tx, raw, undefined, group);
			if (made && !made.created) clash = true;
		}
		group?.release(); // 撤销只需文件身份，不必留着整份名录。
		return clash;
	}

	/** 新建项目笔记，返回它的路径；已有同名笔记时不建、不覆盖，返回 null */
	async createProject(rawName: string, tags?: string): Promise<string | null> {
		const name = cleanProjectName(rawName);
		if (!name) return null;
		let path: string | null = null;
		let clash = false;
		const ok = await this.run(() => (path ? t('已新建项目 {p}', { p: name }) : null), async (tx) => {
			const made = await this.ensureProject(tx, name, tags);
			if (made?.created) path = made.file.path;
			else clash = true;
		});
		if (ok && clash) showToast(t('已有同名笔记，没有新建项目'));
		return ok ? path : null;
	}

	renameProject(path: string, rawName: string, selection?: ProjectMoveSelection): Promise<string | null> {
		const name = cleanProjectName(rawName);
		return name ? this.moveProject(path, { name }, t('已改好'), selection) : Promise.resolve(null);
	}

	archiveProject(path: string, archived = true, selection?: ProjectMoveSelection): Promise<string | null> {
		return this.moveProject(path, { archived }, archived ? t('已归档') : t('已取消归档'), selection);
	}

	private async moveProject(path: string, change: { name: string } | { archived: boolean }, message: string,
		selection = this.projects.selectForMove(path)): Promise<string | null> {
		// 只传路径时也在排队前固定移动范围。
		let result: string | null = null;
		const ok = await this.run(message, async (tx) => {
			if (!selection) throw new LineChangedError();
			result = await moveProject(this.app, this.index, this.projects, tx, path, change, selection);
		});
		return ok ? result : null;
	}

	/** undefined 是仅传路径，null 是界面选中的主页已失效。排队前固定文件，执行和 process 内再核对。 */
	private projectGuard(path: string, expectedFile?: TFile | null) {
		const home = this.projects.selectedHome(path);
		if (!home || (expectedFile !== undefined && expectedFile !== home.file)) return;
		const { file, typed } = home, root = this.settings().projectFolder;
		return (content?: string) => {
			if (this.app.vault.getAbstractFileByPath(path) !== file || root !== this.settings().projectFolder ||
				(content !== undefined && !matchesProjectType(content, typed))) throw new LineChangedError();
			return file;
		};
	}

	private modifyProject(path: string, expectedFile: TFile | null | undefined, message: string,
		prepare: () => ((content: string) => string | null) | undefined, keys?: readonly string[]): Promise<boolean> {
		const check = this.projectGuard(path, expectedFile);
		if (!check || this.index.sandboxed) return Promise.resolve(false);
		const snapshot = keys && this.index.projectPropertySnapshot(check(), keys).catch(() => null);
		return this.run(message, async (tx) => {
			const file = check();
			const edit = prepare();
			if (!edit) return;
			const expected = await snapshot;
			await tx.modify(file, (content) => {
				if (keys) propertiesForEdit(content);
				check(content);
				if (keys && propertySnapshot(splitLines(content).lines, keys) !== expected) return null;
				return edit(content);
			});
			await this.touchProjects(tx);
		});
	}

	/** 读到的那一行还是页面上的值才写；键跟着笔记里已有的写法，没有就按笔记语言新加 */
	private writeProjectProperty(path: string, expectedFile: TFile | null | undefined, keys: readonly string[],
		same: (raw: string) => boolean, value: (lang: 'zh' | 'en') => string | null): Promise<boolean> {
		return this.modifyProject(path, expectedFile, t('已改好'), () => (c) => {
			const lang = noteLang(scalarProperty(c, 'type')?.value, getLang());
			const key = keys.find((k) => scalarProperty(c, k)) ?? keys[lang === 'zh' ? 0 : 1]!;
			const cur = scalarProperty(c, key);
			if (!same(cur?.value ?? '')) return null;
			return setScalarProperty(parseYaml, c, key, undefined, value(key === keys[0] ? 'zh' : key === keys[1] ? 'en' : lang), keys);
		}, keys);
	}

	/** 改状态：属性区 `状态:` / `status:` 那一行 */
	setProjectStatus(path: string, status: ProjectStatus, expectedFile?: TFile | null, selected = this.projects.byPath(path)): Promise<boolean> {
		if (!selected || (expectedFile && this.projects.selectedFile(selected) !== expectedFile)) return Promise.resolve(false);
		return this.writeProjectProperty(path, expectedFile, STATUS_KEYS, (raw) => statusOf(raw) === selected.status, (lang) => statusValue(status, lang));
	}

	/** 设、改、清截止（date 为 null＝清掉，键留着） */
	setProjectDeadline(path: string, date: string | null, expectedFile?: TFile | null): Promise<boolean> {
		const project = this.projects.byPath(path);
		const day = (raw: string) => (/^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : undefined);
		return this.writeProjectProperty(path, expectedFile, DEADLINE_KEYS, (raw) => day(raw) === project?.deadline, () => date);
	}

	/** 改终点那句话：单行的换那一行，还没有的插在属性区后面；多行的老写法不写 */
	async setProjectGoal(path: string, text: string, expectedFile?: TFile | null, goal = this.index.projectGoal(path) ?? null,
		confirmed?: (goal: Goal) => void): Promise<boolean> {
		// 详情传入开始编辑时的原行（null 表示当时没有目标），仅传路径时才取当前索引。
		if (goal && !goal.editable) return false;
		let proposal: string | null = null;
		const ok = await this.modifyProject(path, expectedFile, t('已改好'), () => (c) => {
			proposal = withGoal(c, goal, text);
			return proposal;
		});
		// 只确认这笔实际提交的原文，不能用期间可能已被外部改动的索引代替。
		if (ok && proposal !== null) confirmed?.(goalOf(proposal));
		return ok;
	}

	/** 在项目笔记的里程碑标题下最后加一条（没有这个标题就在文末补上） */
	addProjectMilestone(path: string, text: string, date?: string, expectedFile?: TFile | null): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		return this.modifyProject(path, expectedFile, t('已添加里程碑'),
			() => (c) => withMilestone(c, text, date, noteLang(scalarProperty(c, 'type')?.value, getLang()), this.settings().skipHeadings));
	}

	/** 项目时间线的「添加待办」：写进那天日记的待办里，带上项目链接 */
	addProjectTask(path: string, date: string, text: string, expectedFile?: TFile | null): Promise<boolean> {
		const project = this.projects.byPath(path);
		if (linkDate(path)) return Promise.resolve(false);
		const check = this.projectGuard(path, expectedFile);
		if (!project || !check) return Promise.resolve(false);
		if (!text.trim()) return Promise.resolve(true);
		return this.run(t('已添加待办'), async (tx) => {
			check();
			await this.index.refreshStorageSettings();
			const source = this.index.dailyWritePath(date);
			const linktext = this.projectLinkText(check(), source);
			const f = await tx.daily(date, source);
			await tx.modify(f, (c) => {
				check();
				const line = newTaskLine(withProjectLink(text.replace(/[\r\n]+/g, ' ').trim(), project.shortName, () => false, linktext));
				return insertTaskLines(c, this.settings().tasksHeading, [line]);
			});
		});
	}

	/** 事务内复核实际文件和 Obsidian 给出的最终链接，拒绝把项目写成排期。 */
	private projectLinkText(file: TFile, sourcePath: string): string {
		const target = this.app.metadataCache.fileToLinktext(file, sourcePath, true);
		if (linkDate(file.basename) || isDateProjectName(target)) throw new Error(t('项目名不能是日期'));
		return target;
	}

	/** 已选的主页按原文件核对。只有新建或直接传入的项目名需要查名录。 */
	private async projectLink(tx: Tx, target: Project | string | null, source: string, create: boolean, original: string, isProject?: (name: string) => boolean, group?: ReturnType<Projects['forCreation']>) {
		let shown: string | null = null;
		let project: Pick<Project, 'tags' | 'categoryId'> | undefined;
		let selected: Project | undefined;
		let made: TFile | undefined;
		let clash = false;
		const links = linkTargets(original);
		const matches = new Set(links.filter(name => isProject && !name.includes('/') ? isProject(name) : this.projects.resolve(name, source)));
		if (typeof target === 'string' && create) {
			shown = cleanProjectName(target);
			if (links.includes(shown) && !this.app.vault.getMarkdownFiles().some(f => f.basename === shown)) matches.add(shown);
			const result = await this.ensureProject(tx, shown, undefined, group);
			if (!result) throw new LineChangedError();
			made = result.file;
			project = result.project;
			clash = !result.created;
		} else if (target) {
			selected = typeof target === 'string' ? this.projects.find(target) : target;
			if (!selected) throw new LineChangedError();
			const current = this.projects.byPath(selected.path);
			if (!current) throw new LineChangedError();
			if (current.location?.archived) throw new Error(t('已有同名归档项目，请换个名字或先取消归档'));
			shown = typeof target === 'string' ? target : current.name;
			project = current;
		}
		// 先算链接，真正落笔时只复核原对象还在原路径。
		const file = selected ? this.projects.selectedFile(selected) : made;
		if (shown && !file) throw new LineChangedError();
		const path = file?.path;
		const linktext = file ? this.projectLinkText(file, source) : null;
		const apply = (text: string) => {
			if (path && this.file(path) !== file) throw new LineChangedError();
			return withProjectLink(text, shown, n => matches.has(n), linktext);
		};
		return { shown, project, clash, apply };
	}

	/** 待办归到项目：描述末尾换成 [[项目名]]（target 为空＝不归任何项目）；create＝没有就新建项目 */
	setTaskProject(task: Task, target: Project | string | null, isProject: (n: string) => boolean, create = false): Promise<boolean> {
		if (typeof target === 'string') {
			const linked = this.projects.linkName(target);
			if (linked === undefined) return Promise.resolve(false);
			target = linked;
		}
		let shown: string | null = null;
		let clash = false;
		return this.runTask(task, () => (clash ? t('已有同名笔记，没有新建项目') : shown ? t('已归到 {p}', { p: shown }) : t('已改好')), async (tx) => {
			const link = await this.projectLink(tx, target, task.path, create, this.currentRaw(task), isProject);
			shown = link.shown;
			clash = link.clash;
			const drop = this.staleCategory(link.project);
			await this.editTask(tx, task, (l) => {
				const p = parseTaskLine(l);
				const next = p ? setDescription(l, link.apply(p.description)) : null;
				return next === null ? null : drop(next);
			});
		});
	}

	/**
	 * 归到一个自己有分类的项目时，行内原来的分类标签会压过项目的颜色（行内分类优先），这里一并去掉；
	 * 和项目同一个分类的、非分类标签（#Claude）、嵌套标签都不动。项目没有分类、或不归项目时原样返回。
	 * 之后再用「分类…」给这一行单独指定分类，照样写回行内、照样优先。
	 */
	private staleCategory(project?: Pick<Project, 'tags' | 'categoryId'>): (text: string) => string {
		const categories = this.settings().categories;
		const target = projectCategory(project, categories);
		if (!target) return (text) => text;
		return (text) => {
			const own = categoryOf(extractTags(text), categories);
			return own && own.id.toLowerCase() !== target.id.toLowerCase() ? withCategoryTag(text, null, categories) : text;
		};
	}

	/** 日程归到项目：名字末尾换成 [[项目名]] */
	setScheduleProject(s: Schedule, path: string, target: Project | string | null, isProject: (n: string) => boolean, create = false): Promise<boolean> {
		if (typeof target === 'string') {
			const linked = this.projects.linkName(target);
			if (linked === undefined) return Promise.resolve(false);
			target = linked;
		}
		let shown: string | null = null;
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : shown ? t('已归到 {p}', { p: shown }) : t('已改好')), async (tx) => {
			const link = await this.projectLink(tx, target, s.series?.path ?? path, create, s.title, isProject);
			shown = link.shown;
			clash = link.clash;
			const drop = this.staleCategory(link.project);
			const title = (text: string) => drop(link.apply(text));
			if (s.series) {
				await this.editSeries(tx, s, (c) => editLine(c, s.line, s.raw, (raw) => withSeriesTitle(raw, title(s.title))));
				return;
			}
			await tx.modify(this.file(path), (c) => editLine(c, s.line, s.raw, (l) => {
				const p = parseScheduleLine(l);
				return p ? editedScheduleLine(l, s.date, { ...p, title: title(p.title) }) : null;
			}));
		});
	}

	/** 分类写回它所归属的原行或项目属性。 */
	async setCategory(target: CategoryTarget, nextCategoryId: string | null): Promise<boolean> {
		const categories = this.settings().categories;
		const category = nextCategoryId === null ? null : categories.find((c) => c.id.toLowerCase() === nextCategoryId.toLowerCase());
		if (nextCategoryId !== null && !category) return Promise.resolve(false);
		const id = category?.id ?? null;
		if (target.kind === 'span') return this.renameSpan(target.name, withSpanCategory(target.name, id), target.dates);
		if (target.kind === 'project') {
			const file = this.app.vault.getAbstractFileByPath(target.path);
			if (!(file instanceof TFile)) return Promise.resolve(false);
			const content = await this.app.vault.cachedRead(file).catch(() => null);
			if (content === null) return false;
			let fm;
			try { fm = propertiesForEdit(content); }
			catch (error) { if (error instanceof Error) showToast(error.message); return false; }
			// 仅按路径清空本来就没有的分类，无需写入。
			if (target.expectedFile === undefined && id === null && fm[PROJECT_CATEGORY] === undefined && !fm.tags) return Promise.resolve(true);
			return this.modifyProject(target.path, target.expectedFile === undefined ? file : target.expectedFile, t('已改好'), () => projectCategoryEdit(fm, id, categories), [PROJECT_CATEGORY, 'tags']);
		}
		if (target.kind === 'task') {
			return this.runTask(target.task, t('已改好'), (tx) => this.editTask(tx, target.task, (raw) => withCategoryTag(raw, id, categories)));
		}
		return this.run(t('已改好'), async (tx) => {
			if (target.kind === 'schedule') {
				const sc = target.schedule;
				if (sc.series) {
					await this.editSeries(tx, sc, (c) => editLine(c, sc.line, sc.raw, (raw) => withSeriesTitle(raw, withCategoryTag(sc.title, id, categories))));
					return;
				}
				await tx.modify(this.file(target.path), (c) => editLine(c, sc.line, sc.raw, (raw) => {
					const { base, actualRanges, suffix } = splitActual(raw);
					return withActual(withCategoryTag(base, id, categories), actualRanges) + (suffix ?? '');
				}));
			} else {
				const file = this.file(target.path);
				const expected = propertiesForEdit(await this.app.vault.cachedRead(file)).tags;
				const before = tagsOf(expected);
				const after = withCategoryTags(before, id, categories);
				if (JSON.stringify(before) === JSON.stringify(after)) return;
				await tx.frontmatter(file, (fm) => {
					if (JSON.stringify(fm.tags) !== JSON.stringify(expected)) throw new LineChangedError();
					fm.tags = after;
				});
			}
		});
	}

	/** 时间轴上拖待办的上下边：改起止钟点（「14:00 - 15:30 内容」，照 Day Planner） */
	setTaskRange(task: Task, start: string, end: string): Promise<boolean> {
		return this.runTask(task, t('已改到 {d}', { d: `${start} – ${end}` }), (tx) => this.editTask(tx, task, (l) => setTime(l, start, end)));
	}

	/** 时间轴上拖日程的上下边：改那一行的起止（只改同一天的日程） */
	setScheduleRange(s: Schedule, path: string, start: string, end: string): Promise<boolean> {
		if (s.series) return this.modifyInstance(s, t('已改好'), { date: s.date, fields: { ...s, start, end } });
		return this.run(t('已改到 {d}', { d: `${start} – ${end}` }), (tx) => tx.modify(this.file(path),
			(c) => editLine(c, s.line, s.raw, (l) => setScheduleTimes(l, s.date, start, end))));
	}

	editSchedule(s: Schedule, path: string, patch: { title?: string; start?: string; end?: string }, opts: { newProjects?: string[] } = {}): Promise<boolean> {
		if (s.series) return this.modifyInstance(s, t('已改好'), {
			date: s.date, fields: { ...s, ...patch, end: patch.end === '' ? undefined : patch.end ?? s.end },
		}, opts.newProjects);
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : t('已改好')), async (tx) => {
			if (await this.ensureNewProjects(tx, opts.newProjects)) clash = true;
			await tx.modify(this.file(path), (c) => editLine(c, s.line, s.raw, (line) => {
				const p = parseScheduleLine(line);
				return p ? editedScheduleLine(line, s.date, { ...p, ...patch, end: patch.end === '' ? undefined : patch.end ?? p.end }) : null;
			}));
		});
	}

	/** 新建日程：写进第一天日记「## 日程」下一行（没有这个标题就补在「## 待办」前面）；跨天的结束时间带日期 */
	addSchedule(date: string, s: ScheduleFields, opts: { newProjects?: string[]; rule?: string } = {}): Promise<boolean> {
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : t('已添加日程')), async (tx) => {
			if (await this.ensureNewProjects(tx, opts.newProjects)) clash = true;
			await this.writeSchedule(tx, date, s, opts.rule);
		});
	}

	/** 打开这个月的月记；没有就用模板或默认的月目标与总结新建。 */
	async openMonthly(date: string): Promise<void> {
		if (this.index.sandboxed) return;
		const s = this.settings();
		await this.openNote((tx) => tx.periodic('monthly', date, `${s.goalsHeading}\n\n1. \n\n${s.monthlySummaryHeading}\n\n`), false);
	}

	createHabit(h: { name: string; frequency: string; start: string; end: string; sidebar: boolean }, tags = this.settings().habitNoteTags): Promise<boolean> {
		return this.run(t('已建好习惯'), async (tx) => {
			const paths = habitFolders(this.settings()).map(folder => `${folder ? folder + '/' : ''}${h.name}.md`);
			if (paths.some(path => this.app.vault.getAbstractFileByPath(path))) return;
			await tx.note(paths[0]!, habitNote(h, getLang()), { tags });
		});
	}

	updateHabit(path: string, patch: { frequency?: string; start?: string; end?: string; sidebar?: boolean }): Promise<boolean> {
		return this.writeHabit(path, patch, t('已改好'));
	}

	archiveHabit(path: string): Promise<boolean> {
		return this.writeHabit(path, { end: addDays(todayYmd(), -1) }, t('已归档'));
	}

	private writeHabit(path: string, patch: { frequency?: string; start?: string; end?: string; sidebar?: boolean }, message: string): Promise<boolean> {
		return this.run(message, (tx) => tx.frontmatter(this.file(path), (fm) => {
			const fields = { frequency: '频率', start: '开始', end: '结束', sidebar: '显示在侧栏' } as const;
			for (const field of Object.keys(fields) as (keyof typeof fields)[]) {
				const value = patch[field];
				if (value === undefined) continue;
				const key = propertyKey(fm, fields[field], getLang());
				fm[key] = field === 'frequency' && typeof value === 'string'
					? frequencyForLanguage(value, key === 'frequency' ? 'en' : 'zh') : value;
			}
		}));
	}
}
