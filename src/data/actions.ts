// 前端的每一种改动在 md 里怎么变（docs/DESIGN.md「交互模式」表）。界面只调这里。
import { withMood } from '../domain/mood';
import { type App, TFile } from 'obsidian';
import { addDays, diffDays, hhmm, todayYmd } from '../domain/dates';
import { getLang, monthDay, t } from '../i18n';
import type { LexDaysSettings } from '../settings/tab';
import { INBOX_NOTE_PATH, type Task, type TaskIndex } from './index';
import { addSectionEntry, addSubLine, changeSectionEntry, editSubLine, removeSubLine, toggleSubLine, type SubTask, ensureEntryHeading, sectionEntryLine, editLine, insertAfterBlock, insertUnderHeading, insertUnderHeadingBefore, removeLine, replaceBlock, setFirstParagraph, splitLines, takeBlock, withProjectLink, type FileMemo, type SectionEntry, type SectionEntryChange } from '../domain/note';
import { movedSchedule, parseScheduleLine, scheduleLine, setScheduleTimes, type Schedule } from '../domain/schedule';
import { renameSpanTag, spanTag } from '../domain/spans';
import { isOpen, isDone, isCancelled, locateLine, markCancelled, markDone, markOpen, memoLines, newTaskLine, nextInstanceLine, parseTaskLine, removeDue, setDescription, setDue, setRepeat, setText, setTime } from '../domain/task';
import { appendRule, changeOccurrence, recurringLine, withSeriesTitle, withUntil, type ScheduleFields, type ScheduleScope } from '../domain/recurringSchedule';
import { nextDate, parseRepeat } from '../domain/repeat';
import { LineChangedError, type Tx, Writer } from './writer';
import { habitNote, toggleInList } from '../domain/habit';
import { categoryOf, extractTags, projectCategory, tagsOf, withCategoryTag, withCategoryTags, withSpanCategory } from '../domain/category';
import { frequencyForLanguage, propertyKey, scalarProperty, setScalarProperty } from '../domain/properties';
import { cleanProjectName, DEADLINE_KEYS, noteLang, projectTemplate, STATUS_KEYS, statusOf, statusValue, withGoal, withMilestone, type ProjectStatus } from '../domain/project';
import { showToast } from './toast';
import { Projects } from './projects';
import { writeProjectCategory } from './projectCategory';
import { normalizeFolder, type PeriodicNoteKind } from './dailyNotes';
import { habitFolders } from './habits';

export type CategoryTarget =
	| { kind: 'task'; task: Task }
	| { kind: 'schedule'; schedule: Schedule; path: string }
	| { kind: 'span'; name: string; dates: string[] }
	| { kind: 'habit' | 'project'; path: string };

export class Actions {
	readonly writer: Writer;
	private recent = new Map<string, string>();
	private spawned = new Map<string, { path: string; raw: string; line: number; sourcePath: string; sourceRaw: string }>();
	private pending = 0;
	private clearRecent = false;

	/** projects：和界面共用同一份项目名录；不传就自己建一份 */
	constructor(private app: App, private index: TaskIndex, private settings: () => LexDaysSettings, private projects: Projects = new Projects(app),
		private chooseScope?: () => Promise<ScheduleScope | null>) {
		this.writer = new Writer(app, index);
		index.on('updated', () => {
			if (this.pending) this.clearRecent = true;
			else this.recent.clear();
		});
	}

	private async run(message: Parameters<Writer['run']>[0], work: Parameters<Writer['run']>[1]): Promise<boolean> {
		this.pending++;
		try { return await this.writer.run(message, work); }
		finally {
			this.pending--;
			// 正在排队的点击仍可能拿旧快照；等它们都用完后再按索引通知清理。
			if (!this.pending && this.clearRecent) { this.recent.clear(); this.clearRecent = false; }
		}
	}

	private file(path: string): TFile {
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) throw new LineChangedError();
		return f;
	}

	private currentRaw(task: Task): string {
		let raw = task.raw;
		const seen = new Set<string>();
		while (!seen.has(raw)) {
			seen.add(raw);
			const next = this.recent.get(`${task.path}\0${task.line}\0${raw}`);
			if (next === undefined || next === raw) break;
			raw = next;
		}
		return raw;
	}

	private async editTask(tx: Tx, task: Task, fn: (l: string) => string | null) {
		const raw = this.currentRaw(task);
		let next = raw;
		await tx.modify(this.file(task.path), (c) => editLine(c, task.line, raw, (l) => { const n = fn(l); if (n !== null) next = n; return n; }));
		if (raw !== next) {
			const prefix = `${task.path}\0${task.line}\0`;
			const key = prefix + raw;
			const before = this.recent.get(key);
			// 更新所有旧别名，避免 勾上→取消 后形成环；失败/撤销时清空即可重新取索引。
			for (const [k, v] of this.recent) if (k.startsWith(prefix) && v === raw) this.recent.set(k, next);
			await tx.effect({ apply: async () => { this.recent.set(key, next); }, unchanged: () => true,
				revert: async () => { this.recent.clear(); if (before !== undefined) this.recent.set(key, before); } });
		}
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
		return this.run(() => message, async (tx) => {
			const raw = this.currentRaw(task);
			const p = parseTaskLine(raw);
			if (!p) throw new LineChangedError();
			const key = `${task.path}\0${task.line}\0${markOpen(raw)}`;
			if (!cancel && (isDone(p.status) || isCancelled(p.status))) {
				let ownedKey = key;
				let next = this.spawned.get(key);
				// 前面加了属性或别的行，源行号会变；只在源原文仍唯一时重新定位。
				if (!next) {
					const matches = [...this.spawned].filter(([, value]) => value.sourcePath === task.path && value.sourceRaw === raw);
					if (matches.length === 1) {
						const content = await this.app.vault.cachedRead(this.file(task.path));
						if (splitLines(content).lines.filter((l) => l === raw).length === 1) [ownedKey, next] = matches[0]!;
					}
				}
				await this.editTask(tx, task, markOpen);
				if (next) {
					const f = this.app.vault.getAbstractFileByPath(next.path);
					if (f instanceof TFile) await tx.modify(f, (c) => {
						const { lines } = splitLines(c);
						const at = locateLine(lines, next.line, next.raw);
						// 后续已被编辑或加了子行，不动它。
						return at < 0 ? c : replaceBlock(c, at, [next.raw], []) ?? c;
					});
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
			const line = nextInstanceLine(raw, otherDay ? undefined : date);
			if (line === null) throw new LineChangedError();
			const target = otherDay ? await tx.daily(date) : this.file(task.path);
			let added = false;
			let at = -1;
			await tx.modify(target, (c) => {
				if (splitLines(c).lines.includes(line)) return c;
				const result = otherDay ? insertUnderHeading(c, this.settings().tasksHeading, [line])
					: insertAfterBlock(c, task.line, this.currentRaw(task), [line]);
				if (result !== null) { added = true; at = splitLines(result).lines.indexOf(line); }
				return result;
			});
			if (added) {
				const next = { path: target.path, raw: line, line: at, sourcePath: task.path, sourceRaw: this.currentRaw(task) };
				await tx.effect({ apply: async () => { this.spawned.set(key, next); }, unchanged: () => true,
					revert: async () => { this.spawned.delete(key); } });
				message = t('已做完，下一条在 {d}', { d: monthDay(date) });
			}
		});
	}

	/** 改期（日记模板设计第八节）：日记里没写 📅 的整块剪到新日期日记「## 待办」下；写了 📅 的只改 📅 */
	/** time：undefined＝钟点不动；字符串＝改成这个钟点；null＝去掉钟点（拖到「全天」） */
	private async move(tx: Tx, task: Task, date: string, time?: string | null) {
		const raw = this.currentRaw(task);
		const parsed = parseTaskLine(raw);
		if (!parsed) throw new LineChangedError();
		task = { ...task, ...parsed, raw, date: parsed.due ?? task.noteDate };
		const retime = (l: string) => (time === undefined ? l : (setTime(l, time) ?? l));
		if (task.date === date) {
			if (time !== undefined && (time ?? undefined) !== task.time) await this.editTask(tx, task, (l) => setTime(l, time));
			return;
		}
		if (task.isDaily && !task.due) {
			const target = await tx.daily(date);
			if (target.path === task.path) return;
			// 先在源笔记里核对并剪下，再写目标；目标写失败时 Writer 会把源退回
			let block: string[] = [];
			await tx.modify(this.file(task.path), (c) => {
				const r = takeBlock(c, task.line, task.raw);
				if (!r) return null;
				block = r.block;
				if (block[0] !== undefined) block[0] = retime(block[0]);
				return r.content;
			});
			await tx.modify(target, (c) => insertUnderHeading(c, this.settings().tasksHeading, block));
			return;
		}
		await this.editTask(tx, task, (l) => { const d = setDue(l, date); return d === null ? null : retime(d); });
	}

	reschedule(task: Task, date: string): Promise<boolean> {
		return this.run(t('已改到 {d}', { d: monthDay(date) }), (tx) => this.move(tx, task, date));
	}

	/** 拖到周视图时间轴的某个钟点（time）或「全天」那条（null）：改日期，同时改钟点（日记模板设计第八节） */
	rescheduleAt(task: Task, date: string, time: string | null): Promise<boolean> {
		const d = time ? `${monthDay(date)} ${time}` : monthDay(date);
		return this.run(t('已改到 {d}', { d }), (tx) => this.move(tx, task, date, time));
	}

	/** 全部改到今天：同一篇里的从下往上改，行号不互相影响；一次撤销全部还原 */
	rescheduleAll(tasks: Task[], date: string): Promise<boolean> {
		const ordered = [...tasks].sort((a, b) => (a.path === b.path ? b.line - a.line : a.path < b.path ? -1 : 1));
		return this.run(t('已把 {n} 条改到今天', { n: tasks.length }), async (tx) => {
			for (const task of ordered) await this.move(tx, task, date);
		});
	}

	/** 周视图点字改：只换描述（日记模板设计第十节） */
	editText(task: Task, text: string): Promise<boolean> {
		if (text.trim() === task.description.trim()) return Promise.resolve(true);
		return this.run(t('已改好'), (tx) => this.editTask(tx, task, (l) => setDescription(l, text)));
	}

	editTaskText(task: Task, text: string, opts: { newProjects?: string[] } = {}): Promise<boolean> {
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : t('已改好')), async (tx) => {
			if (await this.ensureNewProjects(tx, opts.newProjects)) clash = true;
			await this.editTask(tx, task, (l) => setText(l, text));
		});
	}

	setRepeat(task: Task, rule: string | null): Promise<boolean> {
		return this.run(t('已改好'), (tx) => this.editTask(tx, task, (l) => setRepeat(l, rule)));
	}

	clearDue(task: Task): Promise<boolean> {
		return this.run(t('已改好'), (tx) => this.editTask(tx, task, removeDue));
	}

	setTaskTime(task: Task, start: string | null, end?: string | null): Promise<boolean> {
		return this.run(t('已改好'), (tx) => this.editTask(tx, task, (l) => setTime(l, start, end)));
	}

	/** 在某天日记「## 待办」最后加一条；没有日记就按模板新建 */
	/** newProjects：文字里刚写的 [[新项目]]，同一次写入里把项目笔记建出来（一次撤销两步都退） */
	addTask(date: string, text: string, opts: { newProjects?: string[]; project?: { name: string; create: boolean } } = {}): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : t('已添加待办')), async (tx) => {
			if (await this.ensureNewProjects(tx, opts.newProjects)) clash = true;
			const f = await tx.daily(date);
			if (opts.project) {
				const name = this.linkName(opts.project.name);
				const link = await this.projectLink(tx, name, f.path, opts.project.create);
				clash ||= link.clash;
				text = withProjectLink(text, name, (n) => !!this.projects.resolve(n), link.linktext);
			}
			await tx.modify(f, (c) => insertUnderHeading(c, this.settings().tasksHeading, [newTaskLine(text)]));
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
			await tx.modify(file, (c) => insertUnderHeading(c, settings.tasksHeading, [newTaskLine(text.trim())]));
		});
	}

	/** 周视图编辑时回车：在这一条下面插一条（缩进一样） */
	addTaskAfter(task: Task, text: string, opts: { newProjects?: string[] } = {}): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : t('已添加待办')), async (tx) => {
			if (await this.ensureNewProjects(tx, opts.newProjects)) clash = true;
			await tx.modify(this.file(task.path),
				(c) => insertAfterBlock(c, task.line, this.currentRaw(task), [newTaskLine(text, task.indent, task.bullet)]));
		});
	}

	/** 侧栏输入框：记成快速笔记（今天日记「## 快速笔记」下 - HH:mm 内容），或记成待办。
	 *  选了心情：那条前面带心情表情，同一次写入把那天日记属性「心情」改成它（一次撤销全部还原） */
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
			if (mood) await tx.frontmatter(f, (fm) => { fm[propertyKey(fm, '心情', getLang())] = mood; });
		});
	}

	editMemo(date: string, memo: FileMemo, text: string): Promise<boolean> {
		if (!text.trim()) return this.deleteMemo(date, memo);
		return this.run(t('已改好'), async (tx) => {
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
	changePeriodicEntry(kind: PeriodicNoteKind, path: string, entry: SectionEntry, change: SectionEntryChange): Promise<boolean> {
		return this.run('remove' in change ? t('已删除') : t('已改好'), (tx) => tx.modify(this.file(path), (content) =>
			changeSectionEntry(content, this.settings()[kind === 'weekly' ? 'focusHeading' : 'goalsHeading'], entry, change)));
	}

	toggleHabit(name: string, checked: boolean): Promise<boolean> {
		const today = todayYmd();
		return this.run(checked ? t('已取消打卡') : t('已打卡'), async (tx) => {
			const f = await tx.daily(today);
			await tx.frontmatter(f, (fm) => {
				const key = propertyKey(fm, '习惯', getLang());
				fm[key] = toggleInList(fm[key], name);
			});
		});
	}

	/** 心情 1–5，写进那天日记属性「心情」；再点同一个就清掉（侧栏「心情」，日记模板设计第三节） */
	setMood(date: string, mood: number, current?: number): Promise<boolean> {
		return this.run(null, async (tx) => {
			const f = await tx.daily(date);
			await tx.frontmatter(f, (fm) => { fm[propertyKey(fm, '心情', getLang())] = current === mood ? null : mood; });
		});
	}

	/** 今日总结：换掉那天日记「## 今日总结」下第一段（五年视图、底部输入框都写这里） */
	setSummary(date: string, text: string): Promise<boolean> {
		return this.run(t('已记下'), async (tx) => {
			await this.index.refreshStorageSettings();
			if (!text.trim() && !this.index.dailyPath(date)) return;
			const f = await tx.daily(date);
			await tx.modify(f, (c) => setFirstParagraph(c, this.settings().summaryHeading, text));
		});
	}

	/** 新建期间：往这几天日记的 tags 里各加一个「期间/名字」（选中分类时写「期间/分类id/名字」），哪天没有日记就按模板新建（日记模板设计第九节） */
	addSpan(name: string, dates: string[], categoryId?: string | null): Promise<boolean> {
		const categories = this.settings().categories;
		const category = categoryId ? categories.find((c) => c.id.toLowerCase() === categoryId.toLowerCase()) : null;
		const target = category ? withSpanCategory(name, category.id) : name;
		const tag = spanTag(this.settings().spanPrefix, target);
		return this.run(t('已新建期间'), async (tx) => {
			for (const d of dates) {
				const f = await tx.daily(d);
				await tx.frontmatter(f, (fm) => {
					const raw: unknown = fm['tags'];
					const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw ? raw.split(/[,\s]+/) : [];
					if (!list.includes(tag)) list.push(tag);
					fm['tags'] = list;
				});
			}
		});
	}

	// ---------- 右键菜单（11-27 用户：「考虑一下右键可以干嘛，删除日程还是要做的」；照 Google 日历、苹果日历、Todoist 的右键：删除、归到别的日历 / 清单）----------
	// 删除照轻操作的规矩：不弹确认，底部提示带「撤销」（Gmail、Google 日历删除后同样给撤销）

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
			await this.editSeries(tx, s, (c) => changeOccurrence(c, s, scope, next && { ...next, rule }));
			if (next && scope === 'once') await this.writeSchedule(tx, next.date, next.fields);
			clash = await this.ensureNewProjects(tx, newProjects);
		});
	}

	private async editSeries(tx: Tx, s: Schedule, edit: (content: string) => string | null): Promise<void> {
		await this.index.refreshStorageSettings();
		if (this.index.recurringPath() !== s.series?.path) throw new LineChangedError();
		await tx.modify(this.file(s.series.path), edit);
	}

	setScheduleRepeat(s: Schedule, path: string, rule: string | null): Promise<boolean> {
		return this.run(t('已改好'), async (tx) => {
			const series = s.series;
			if (!series) {
				if (!rule) return;
				await tx.modify(this.file(path), (c) => removeLine(c, s.line, s.raw));
				await this.writeSchedule(tx, s.date, s, rule);
				return;
			}
			const until = rule && parseRepeat(rule)?.until;
			if (until && until < s.date) throw new Error(t('结束日期早于开始日期'));
			if (!rule || withUntil(rule) === withUntil(series.rule)) {
				const updated = rule ?? withUntil(series.rule, s.date);
				await this.editSeries(tx, s, (c) => editLine(c, s.line, s.raw, (line) => line.replace('🔁 ' + series.rule + ' 📅', '🔁 ' + updated + ' 📅')));
			} else {
				await this.editSeries(tx, s, (c) => changeOccurrence(c, s, 'following', { date: s.date, fields: s, rule }));
			}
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
			await tx.modify(this.file(path), (c) => removeLine(c, s.line, s.raw));
			const f = await tx.daily(date);
			await tx.modify(f, (c) => insertUnderHeadingBefore(c, set.scheduleHeading, [m.line], set.tasksHeading));
		});
	}

	/** 删掉一条待办（连同它下面缩进的子行） */
	deleteTask(task: Task): Promise<boolean> {
		return this.run(t('已删除'), (tx) => tx.modify(this.file(task.path), (c) => takeBlock(c, task.line, this.currentRaw(task))?.content ?? null));
	}

	// ---------- 子待办：父待办下面缩进的行。先核对父待办那一行和子行本身，再只动那一行 ----------

	/** 子待办 [ ] ↔ [x]；和勾选待办一样不出提示 */
	toggleSubtask(task: Task, sub: SubTask): Promise<boolean> {
		return this.run(null, (tx) => tx.modify(this.file(task.path), (c) => toggleSubLine(c, task.line, this.currentRaw(task), sub.line, sub.raw)));
	}

	addSubtask(task: Task, text: string): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		return this.run(t('已添加子任务'),
			(tx) => tx.modify(this.file(task.path), (c) => addSubLine(c, task.line, this.currentRaw(task), text)));
	}

	editSubItem(task: Task, item: SubTask, text: string): Promise<boolean> {
		if (!text.trim() || text.trim() === item.text) return Promise.resolve(true);
		return this.run(t('已改好'), (tx) => tx.modify(this.file(task.path), (c) => editSubLine(c, task.line, this.currentRaw(task), item.line, item.raw, text)));
	}

	deleteSubItem(task: Task, item: SubTask): Promise<boolean> {
		return this.run(t('已删除'), (tx) => tx.modify(this.file(task.path), (c) => removeSubLine(c, task.line, this.currentRaw(task), item.line, item.raw)));
	}

	/** 删掉一条日程（那一行） */
	deleteSchedule(s: Schedule, path: string): Promise<boolean> {
		if (s.series) return this.modifyInstance(s, t('已删除'));
		return this.run(t('已删除'), (tx) => tx.modify(this.file(path), (c) => removeLine(c, s.line, s.raw)));
	}

	/** 删掉一段期间：连着这几天日记属性 tags 里的「期间/名字」都去掉 */
	deleteSpan(name: string, dates: string[]): Promise<boolean> {
		const tag = spanTag(this.settings().spanPrefix, name).toLowerCase();
		return this.run(t('已删除'), async (tx) => {
			for (const d of dates) {
				const path = this.index.dailyPath(d);
				if (!path) continue;
				await tx.frontmatter(this.file(path), (fm) => {
					const raw: unknown = fm['tags'];
					if (Array.isArray(raw)) fm['tags'] = raw.map(String).filter((x) => x.replace(/^#/, '').toLowerCase() !== tag);
				});
			}
		});
	}

	renameSpan(oldName: string, nextName: string, dates: string[]): Promise<boolean> {
		const name = spanTag(this.settings().spanPrefix, nextName).slice(this.settings().spanPrefix.length);
		if (!name || name === oldName) return Promise.resolve(true);
		return this.run(t('已改好'), async (tx) => {
			for (const date of new Set(dates)) {
				const path = this.index.dailyPath(date);
				if (!path) continue;
				const file = this.file(path);
				const expected: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.tags;
				await tx.frontmatter(file, (fm) => {
					if (JSON.stringify(fm.tags) !== JSON.stringify(expected)) throw new LineChangedError();
					fm.tags = renameSpanTag(tagsOf(fm.tags), this.settings().spanPrefix, oldName, name);
				});
			}
		});
	}

	// ---------- 项目：一篇笔记一个项目；每次只动核对过的那一行，全部带撤销 ----------

	private projectPath(name: string): string {
		const folder = normalizeFolder(this.settings().projectFolder);
		return `${folder ? folder + '/' : ''}${name}.md`;
	}

	/** 项目名录的缓存跟着写入作废；撤销时再作废一次 */
	private touchProjects(tx: Tx): Promise<void> {
		return tx.effect({ apply: async () => { this.projects.invalidate(); }, unchanged: () => true, revert: async () => { this.projects.invalidate(); } });
	}

	/**
	 * 没有这个项目就在「新项目放在」里建一篇；返回项目笔记（或同名的普通笔记）。
	 * 路径上已有文件：不建、不覆盖，created 为 false。
	 */
	private async ensureProject(tx: Tx, rawName: string, tags = this.settings().projectNoteTags): Promise<{ file: TFile; name: string; created: boolean } | null> {
		const name = cleanProjectName(rawName);
		if (!name) return null;
		const known = this.projects.find(name);
		if (known) return { file: this.file(known.path), name: known.name, created: false };
		const path = this.projectPath(name);
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) return { file: existing, name, created: false };
		const file = await tx.note(path, projectTemplate(getLang()), { tags });
		await this.touchProjects(tx);
		return { file, name, created: true };
	}

	/** 同一次写入里批量建出 `[[` 联想待新建的项目；若路径上已有同名普通笔记则返回 true 提示不建 */
	private async ensureNewProjects(tx: Tx, names?: string[]): Promise<boolean> {
		let clash = false;
		for (const raw of names ?? []) {
			const clean = cleanProjectName(raw);
			if (!clean || this.projects.find(clean)) continue;
			const made = await this.ensureProject(tx, clean);
			if (made && !made.created) clash = true;
		}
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
		return path;
	}

	/** 读到的那一行还是页面上的值才写；键跟着笔记里已有的写法，没有就按笔记语言新加 */
	private writeProjectProperty(path: string, keys: readonly string[], same: (raw: string) => boolean, value: (lang: 'zh' | 'en') => string | null, message: string): Promise<boolean> {
		return this.run(message, async (tx) => {
			await tx.modify(this.file(path), (c) => {
				const lang = noteLang(scalarProperty(c, 'type')?.value, getLang());
				const key = keys.find((k) => scalarProperty(c, k)) ?? keys[lang === 'zh' ? 0 : 1]!;
				const cur = scalarProperty(c, key);
				if (!same(cur?.value ?? '')) return null;
				return setScalarProperty(c, key, undefined, value(key === keys[0] ? 'zh' : key === keys[1] ? 'en' : lang));
			});
			await this.touchProjects(tx);
		});
	}

	/** 改状态：属性区 `状态:` / `status:` 那一行 */
	setProjectStatus(path: string, status: ProjectStatus): Promise<boolean> {
		const known = this.projects.byPath(path)?.status;
		return this.writeProjectProperty(path, STATUS_KEYS, (raw) => known === undefined || statusOf(raw) === known, (lang) => statusValue(status, lang), t('已改好'));
	}

	/** 设、改、清截止（date 为 null＝清掉，键留着） */
	setProjectDeadline(path: string, date: string | null): Promise<boolean> {
		const project = this.projects.byPath(path);
		const day = (raw: string) => (/^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : undefined);
		return this.writeProjectProperty(path, DEADLINE_KEYS, (raw) => !project || day(raw) === project.deadline, () => date, t('已改好'));
	}

	/** 改终点那句话：单行的换那一行，还没有的插在属性区后面；多行的老写法不写 */
	setProjectGoal(path: string, text: string): Promise<boolean> {
		const goal = this.index.projectGoal(path);
		if (goal && !goal.editable) return Promise.resolve(false);
		return this.run(t('已改好'), (tx) => tx.modify(this.file(path), (c) => withGoal(c, goal && goal.line >= 0 ? goal : null, text)));
	}

	/** 在项目笔记的里程碑标题下最后加一条（没有这个标题就在文末补上） */
	addProjectMilestone(path: string, text: string, date?: string): Promise<boolean> {
		if (!text.trim()) return Promise.resolve(true);
		return this.run(t('已添加里程碑'), (tx) => tx.modify(this.file(path),
			(c) => withMilestone(c, text, date, noteLang(scalarProperty(c, 'type')?.value, getLang()))));
	}

	/** 项目时间线的「添加待办」：写进那天日记的待办里，带上项目链接 */
	addProjectTask(path: string, date: string, text: string): Promise<boolean> {
		const project = this.projects.byPath(path);
		if (!text.trim() || !project) return Promise.resolve(!project ? false : true);
		return this.run(t('已添加待办'), async (tx) => {
			const f = await tx.daily(date);
			const linktext = this.app.metadataCache.fileToLinktext(this.file(path), f.path, true);
			const line = newTaskLine(withProjectLink(text.replace(/[\r\n]+/g, ' ').trim(), project.shortName, () => false, linktext));
			await tx.modify(f, (c) => insertUnderHeading(c, this.settings().tasksHeading, [line]));
		});
	}

	/** 归到项目时链接怎么写：用 Obsidian 自己算的链接文字，保证点得开；create＝没有这个项目就在同一次写入里新建 */
	private async projectLink(tx: Tx, name: string | null, sourcePath: string, create: boolean): Promise<{ linktext: string | null; clash: boolean }> {
		if (!name) return { linktext: null, clash: false };
		const project = this.projects.find(name);
		// 刚建的笔记元数据还没进缓存：直接拿新文件算链接，不再回头查名录
		const made = project ? null : create ? await this.ensureProject(tx, name) : null;
		const file = project ? this.file(project.path) : made?.file;
		if (!file) throw new LineChangedError();
		return { linktext: this.app.metadataCache.fileToLinktext(file, sourcePath, true), clash: !!made && !made.created };
	}

	/** 已有的项目用它原来的名字；要新建的先去掉文件名里不能有的字符 */
	private linkName(name: string | null): string | null {
		return name && !this.projects.find(name) ? cleanProjectName(name) || name : name;
	}

	/** 待办归到项目：描述末尾换成 [[项目名]]（name 为空＝不归任何项目）；create＝没有就新建项目 */
	setTaskProject(task: Task, name: string | null, isProject: (n: string) => boolean, create = false): Promise<boolean> {
		const shown = this.linkName(name);
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : shown ? t('已归到 {p}', { p: shown }) : t('已改好')), async (tx) => {
			const link = await this.projectLink(tx, shown, task.path, create);
			clash = link.clash;
			const drop = this.staleCategory(shown);
			await this.editTask(tx, task, (l) => { const p = parseTaskLine(l); const next = p ? setDescription(l, withProjectLink(p.description, shown, isProject, link.linktext)) : null; return next === null ? null : drop(next); });
		});
	}

	/**
	 * 归到一个自己有分类的项目时，行内原来的分类标签会压过项目的颜色（行内分类优先），这里一并去掉；
	 * 和项目同一个分类的、非分类标签（#Claude）、嵌套标签都不动。项目没有分类、或不归项目时原样返回。
	 * 之后再用「分类…」给这一行单独指定分类，照样写回行内、照样优先。
	 */
	private staleCategory(shown: string | null): (text: string) => string {
		const categories = this.settings().categories;
		const target = shown ? projectCategory(this.projects.resolve(shown), categories) : null;
		if (!target) return (text) => text;
		return (text) => {
			const own = categoryOf(extractTags(text), categories);
			return own && own.id.toLowerCase() !== target.id.toLowerCase() ? withCategoryTag(text, null, categories) : text;
		};
	}

	/** 日程归到项目：名字末尾换成 [[项目名]] */
	setScheduleProject(s: Schedule, path: string, name: string | null, isProject: (n: string) => boolean, create = false): Promise<boolean> {
		const shown = this.linkName(name);
		let clash = false;
		return this.run(() => (clash ? t('已有同名笔记，没有新建项目') : shown ? t('已归到 {p}', { p: shown }) : t('已改好')), async (tx) => {
			const link = await this.projectLink(tx, shown, path, create);
			clash = link.clash;
			const drop = this.staleCategory(shown);
			if (s.series) {
				await this.editSeries(tx, s, (c) => editLine(c, s.line, s.raw, (raw) => withSeriesTitle(raw, drop(withProjectLink(s.title, shown, isProject, link.linktext)))));
				return;
			}
			await tx.modify(this.file(path), (c) => editLine(c, s.line, s.raw, (l) => {
				const p = parseScheduleLine(l);
				return p ? scheduleLine({ ...p, title: drop(withProjectLink(p.title, shown, isProject, link.linktext)) }, s.date) : null;
			}));
		});
	}

	/** 分类写回它所归属的原行或项目属性。 */
	setCategory(target: CategoryTarget, nextCategoryId: string | null): Promise<boolean> {
		const categories = this.settings().categories;
		const category = nextCategoryId === null ? null : categories.find((c) => c.id.toLowerCase() === nextCategoryId.toLowerCase());
		if (nextCategoryId !== null && !category) return Promise.resolve(false);
		const id = category?.id ?? null;
		if (target.kind === 'span') return this.renameSpan(target.name, withSpanCategory(target.name, id), target.dates);
		return this.run(t('已改好'), async (tx) => {
			if (target.kind === 'task') {
				await this.editTask(tx, target.task, (raw) => withCategoryTag(raw, id, categories));
			} else if (target.kind === 'schedule') {
				const sc = target.schedule;
				if (sc.series) {
					await this.editSeries(tx, sc, (c) => editLine(c, sc.line, sc.raw, (raw) => withSeriesTitle(raw, withCategoryTag(sc.title, id, categories))));
					return;
				}
				await tx.modify(this.file(target.path), (c) => editLine(c, sc.line, sc.raw, (raw) => withCategoryTag(raw, id, categories)));
			} else if (target.kind === 'project') {
				const file = this.file(target.path);
				const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
				if (await writeProjectCategory(tx, file, fm, id, categories)) await this.touchProjects(tx);
			} else {
				const file = this.file(target.path);
				const expected: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.tags;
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
		return this.run(t('已改到 {d}', { d: `${start} – ${end}` }), (tx) => this.editTask(tx, task, (l) => setTime(l, start, end)));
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
				return p ? scheduleLine({ ...p, ...patch, end: patch.end === '' ? undefined : patch.end ?? p.end }, s.date) : null;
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
