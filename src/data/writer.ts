// 写回笔记 + 撤销（数据存储调研交接第 2 条：正文用 Vault.process，属性用 FileManager.processFrontMatter）。
// 规矩：每次只动核对过的那一行或那一块；核对不上就不写；
// 逐笔记录。两次写入之间若夹有外部编辑，撤销和回滚都只还原自己的改动。
import { type App, TFile } from 'obsidian';
import { t } from '../i18n';
import { applyTemplate, ensureFolder, readTemplate, type PeriodicNoteKind } from './dailyNotes';
import { bodyStart, dailySkeleton, listContainers, listContextStart, noteLines, splitBom, splitLines } from '../domain/note';
import type { Task, TaskIndex } from './index';
import { showToast } from './toast';
import { propertiesForEdit, PropertyFormatError, withNoteTags } from './noteTags';

export class LineChangedError extends Error {
	constructor(message = t('这一行在笔记里已经变了，没有改动')) { super(message); }
}

/** 回滚没能归位时，优先提示用户到哪里找回原笔记。 */
export class RecoveryError extends Error {}

function failureMessage(error: unknown): string {
	return error instanceof LineChangedError || error instanceof RecoveryError || error instanceof PropertyFormatError ? error.message
		: t('无法保存笔记：{e}', { e: error instanceof Error ? error.message : String(error) });
}

export interface TaskSnapshot {
	/** 逆操作所对应的任务仍是同一来源，并在同一节内。 */
	canRestore: (lines: string[], shift: number) => boolean;
	/** 只在宿主确认落盘后提交，排除等待期间新解析出的引用。 */
	commit: (undo: boolean, originals: ReadonlyMap<Task, string | undefined>) => void;
}

export interface MoveTarget {
	file: TFile;
	insert: (content: string) => string | null;
}

interface Change {
	file: TFile;
	before: string;
	after: string;
	created: boolean;
	snapshots?: TaskSnapshot[];
	/** 手动撤销同一文件只写一次，仍须在 process 中按原步骤再核对一次。 */
	steps?: Change[];
}

// 回调只登记候选正文。宿主可以先派发 changed，再确认写盘或报错。
async function processWithSnapshots(app: App, index: TaskIndex, file: TFile, fn: (s: string) => string, updates: TaskSnapshot[], undo = false, uncertain?: Set<TFile>) {
	let settle: ((confirmed: boolean) => void) | undefined;
	let confirmed = false;
	let proposed: string | undefined;
	let original: string | undefined;
	try {
		await app.vault.process(file, (content) => {
			original = content;
			const next = fn(content);
			if (next !== content) proposed = next;
			if (next !== content && updates.length) settle = index.stageTaskWrite(file, next, updates, undo);
			return next;
		});
		confirmed = true;
	} catch (error) {
		// 宿主可能落盘后才报错。此时再退回另一篇会丢失或复制待办。
		if (proposed === undefined) throw error;
		const actual = await app.vault.read(file).catch(() => null);
		if (actual !== proposed || app.vault.getAbstractFileByPath(file.path) !== file) {
			// 只有确认仍是原文，才可以放心撤掉另一篇里的副本。
			if (actual !== original) uncertain?.add(file);
			throw error;
		}
		confirmed = true;
	} finally {
		settle?.(confirmed);
	}
}

/** 用行正文核对容器。只从原文剪取还原区，前后缀连同各自换行都沿用现文。 */
function restoreStep(step: Change, content: string): string | null {
	if (content === step.after) {
		if (step.snapshots?.some((s) => !s.canRestore(splitLines(content).lines, 0))) return null;
		return step.before;
	}
	if (step.created) return null;
	if (step.before === step.after) return content;
	const old = noteLines(step.before), live = noteLines(content);
	const before = old.lines, after = splitLines(step.after).lines, lines = live.lines;
	let start = 0, end = after.length, oldEnd = before.length;
	while (start < end && after[start] === before[start]) start++;
	while (end > start && oldEnd > start && after[end - 1] === before[oldEnd - 1]) { end--; oldEnd--; }
	const rawStart = start, rawEnd = end, rawOldEnd = oldEnd;

	// 改主行时子行常在公共后缀，改子行时父项常在公共前缀。两版锁步扩回整块。
	const oldBlocks = listContainers(before), blocks = listContainers(after);
	const from = Math.min(start < oldEnd ? listContextStart(before, oldBlocks, start) : start,
		start < end ? listContextStart(after, blocks, start) : start);
	const extra = Math.max(oldEnd > from ? (oldBlocks[oldEnd - 1]?.[1] ?? oldEnd) - oldEnd : 0,
		end > from ? (blocks[end - 1]?.[1] ?? end) - end : 0);
	start = from;
	end += extra;

	const above = after.slice(0, end).every((row, i) => row === lines[i]);
	const delta = lines.length - after.length;
	const below = after.slice(start).every((row, i) => row === lines[start + delta + i]);
	if (above && below && delta !== 0) return null;
	const at = below ? start + delta : start;
	// 删除没有留下可比对的行，必须同时保有删除点的两侧边界。
	if (start === end) {
		if ((!above && !below) || lines[at - 1] !== after[start - 1] || lines[at] !== after[end]) return null;
	} else {
		const block = after.slice(start, end);
		const positions = (rows: string[], ranges: ReturnType<typeof listContainers>) => {
			const hits: number[] = [];
			rows.forEach((row, i) => {
				if (row !== block[0] || !block.every((s, j) => rows[i + j] === s)) return;
				// 主行相同但多出子行，或在另一父项、围栏、属性区中，均不算完整副本。
				if (blocks[start] && ranges[i]?.[0] !== i) return;
				const stop = i + block.length;
				if (blocks[end - 1] && ranges[stop - 1]?.[1] !== stop) return;
				hits.push(i);
			});
			return hits;
		};
		const original = positions(after, blocks), current = positions(lines, listContainers(lines));
		if (!current.includes(at) || current.length < original.length) return null;
		// 连续前缀/后缀必须覆盖目标及同侧副本。两边都变了只认原位唯一整块。
		if (above && original.indexOf(start) !== current.indexOf(at)) return null;
		if (below && original.length - original.indexOf(start) !== current.length - current.indexOf(at)) return null;
		if (!above && !below && (original.length !== 1 || current.length !== 1 || !block[0]!.trim())) return null;
	}
	const shift = at - start;
	if (step.snapshots?.some((s) => !s.canRestore(lines, shift))) return null;
	// 只剪接实际变化的行。扩展到的父行和后代仅用于核验，保留它们现在的换行符。
	const tail = rawEnd + shift;
	const restored = old.slice(rawStart, rawOldEnd);
	// 原末行可能没有换行，后来追加的外部正文仍需保留它前面的分隔符。
	const separator = restored && !restored.endsWith('\n') && tail < lines.length ? live.eolAt(tail - 1) : '';
	return live.slice(0, rawStart + shift) + restored + separator + live.slice(tail);
}

interface Effect {
	apply: () => Promise<void>;
	unchanged: () => boolean | Promise<boolean>;
	revert: () => Promise<void>;
}

type UndoChange = Change | Effect;

// 每个库共享队列；同一路径的 process、属性更新、新建和撤销都不会相互覆盖。
const queues = new WeakMap<App, Map<string, Promise<unknown>>>();
function enqueue<T>(app: App, path: string, work: () => Promise<T>): Promise<T> {
	let paths = queues.get(app);
	if (!paths) { paths = new Map(); queues.set(app, paths); }
	const queue = paths;
	const next = (queue.get(path) ?? Promise.resolve()).catch(() => {}).then(work);
	queue.set(path, next);
	void next.finally(() => { if (queue.get(path) === next) queue.delete(path); }).catch(() => {});
	return next;
}

export class Tx {
	changes: UndoChange[] = [];
	/** 一次改期只移向同一天。记下来源和目标，日程也和待办用同一套回退顺序。 */
	readonly moves = new Map<TFile, TFile>();
	readonly uncertain = new Set<TFile>();

	constructor(private app: App, private index: TaskIndex) {}

	/** 新手引导的示例期间一个字都不许写：四个会动库的入口都先过这里。 */
	private writable(): void {
		if (this.index.sandboxed) throw new Error('LexDays: the tour sandbox is read-only');
		if (this.index.notesReadOnly) throw new LineChangedError(t('无法确认笔记的保存位置，暂时只能查看。请检查设置。'));
	}

	private record(file: TFile, before: string, after: string, created = false) {
		this.changes.push({ file, before, after, created });
	}

	/** 设置这类笔记外的持久化也加入同一事务：失败回滚，一次提示可一起撤销。 */
	async effect(effect: Effect): Promise<void> {
		this.writable();
		this.changes.push(effect);
		await effect.apply();
	}

	/** 改一篇笔记：fn 返回 null 表示核对不上，整个改动作废 */
	async modify(file: TFile, fn: (content: string) => string | null, snapshot?: () => TaskSnapshot | undefined): Promise<void> {
		this.writable();
		return enqueue(this.app, file.path, () => this.modifyUnlocked(file, fn, snapshot));
	}

	/** 先试取原行，写好目标再从来源删。整库突然拒写时，两篇里至少还有一份。 */
	async transfer(file: TFile, remove: (text: string) => string | null, target: MoveTarget, snapshot?: () => TaskSnapshot | undefined) {
		this.writable();
		const from = file.path, to = target.file.path;
		const current = () => this.app.vault.getAbstractFileByPath(from) === file && this.app.vault.getAbstractFileByPath(to) === target.file;
		if (file === target.file) return this.modify(file, text => {
			const next = current() ? remove(text) : null;
			return next === null ? null : target.insert(next);
		}, snapshot);
		const before = await this.app.vault.read(file);
		const after = remove(before);
		if (after === null || after === before || !current()) throw new LineChangedError();
		await this.modify(target.file, text => {
			const next = current() ? target.insert(text) : null;
			return next === text ? null : next;
		});
		this.moves.set(file, target.file);
		// 属性或其他段落可能已更新。用最新正文重新定位和核对原块，不能写回预读时的全文。
		await this.modify(file, text => current() ? remove(text) : null, snapshot);
	}

	private async modifyUnlocked(file: TFile, fn: (content: string) => string | null, snapshot?: () => TaskSnapshot | undefined): Promise<void> {
		let failed = false;
		let before = '';
		let after = '';
		const snapshots: TaskSnapshot[] = [];
		await processWithSnapshots(this.app, this.index, file, (data) => {
			before = data;
			const next = fn(data);
			if (next === null) { failed = true; return data; }
			after = next;
			const update = snapshot?.();
			if (update) snapshots.push(update);
			return next;
		}, snapshots, false, this.moves.has(file) ? this.uncertain : undefined);
		if (failed) throw new LineChangedError();
		if (before !== after) this.changes.push({ file, before, after, created: false, snapshots });
	}

	/** 改属性（心情、习惯……）。文首的属性区只写了开头的 --- 还没闭合时不写：
	 *  processFrontMatter 认不出这半块，会在文首再插一块属性区。 */
	async frontmatter(file: TFile, fn: (fm: Record<string, unknown>) => void): Promise<void> {
		this.writable();
		return enqueue(this.app, file.path, async () => {
			const before = await this.app.vault.read(file);
			if (bodyStart(splitLines(splitBom(before).body).lines) === null) throw new PropertyFormatError();
			propertiesForEdit(before);
			await this.app.fileManager.processFrontMatter(file, fn);
			// 属性已写入。临时读不到时再取一次实际正文，避免这一步漏出撤销记录。
			const after = await this.app.vault.read(file).catch(() => this.app.vault.read(file));
			if (before !== after) this.record(file, before, after);
		});
	}

	/** 那天的日记；索引和写回先同步路径规则，没有模板时套稳定的内置骨架。 */
	async daily(date: string, expectedPath?: string): Promise<TFile> {
		this.writable();
		await this.index.refreshStorageSettings();
		const key = this.index.dailyWritePath(date);
		if (expectedPath !== undefined && key !== expectedPath) throw new LineChangedError();
		return enqueue(this.app, key, () => this.dailyUnlocked(date, expectedPath));
	}

	private async dailyUnlocked(date: string, expectedPath?: string): Promise<TFile> {
		const path = this.index.dailyWritePath(date);
		if (expectedPath !== undefined && path !== expectedPath) throw new LineChangedError();
		const existing = this.index.dailyPath(date);
		const f0 = existing ? this.app.vault.getAbstractFileByPath(existing) : null;
		if (f0 instanceof TFile) return f0;
		const cfg = this.index.dailySettings();
		const f1 = this.app.vault.getAbstractFileByPath(path);
		if (f1 instanceof TFile) return f1;
		const title = path.split('/').pop()!.replace(/\.md$/, '');
		const s = this.index.settingsSnapshot();
		const template = await readTemplate(this.app, cfg.template);
		const initial = template ? applyTemplate(template, date, title)
			: dailySkeleton([s.summaryHeading, s.scheduleHeading, s.tasksHeading, s.notesHeading]);
		const content = withNoteTags(initial, s.dailyNoteTags);
		await ensureFolder(this.app, path);
		const file = await this.app.vault.create(path, content);
		this.record(file, '', content, true);
		await this.index.onCreated(file, 'create', false, true);
		return file;
	}

	async periodic(kind: PeriodicNoteKind, date: string, fallback: string): Promise<TFile> {
		await this.index.refreshStorageSettings();
		const path = this.index.periodicPath(kind, date);
		const settings = this.index.settingsSnapshot();
		return this.note(path, async () => {
			const templatePath = settings[`${kind}Template`];
			const template = await readTemplate(this.app, templatePath).catch(() => null);
			const title = path.split('/').pop()!.replace(/\.md$/, '');
			return template === null ? fallback : applyTemplate(template, date, title, true);
		}, { tags: settings[`${kind}NoteTags`] });
	}

	async note(path: string, initial: string | (() => Promise<string>), { tags, createOnly, beforeCreate, update }: {
		tags?: string; createOnly?: boolean; beforeCreate?: () => void; update?: (content: string) => string | null;
	} = {}): Promise<TFile> {
		this.writable();
		return enqueue(this.app, path, async () => {
			const f = this.app.vault.getAbstractFileByPath(path);
			if (f && createOnly) throw new LineChangedError();
			if (f instanceof TFile) {
				if (update) await this.modifyUnlocked(f, update);
				return f;
			}
			const seed = withNoteTags(typeof initial === 'string' ? initial : await initial(), tags);
			const content = update ? update(seed) : seed;
			if (content === null) throw new LineChangedError();
			await ensureFolder(this.app, path);
			beforeCreate?.();
			const file = await this.app.vault.create(path, content);
			this.record(file, '', content, true);
			return file;
		});
	}
}

export class Writer {
	constructor(private app: App, private index: TaskIndex) {}

	/** 跑一组改动；成功后底部提示 message 带「撤销」。返回是否成功 */
	/** message 为 null：成功时不出提示（勾选这类再点一下就能撤的）；失败照样提示 */
	run(message: string | null | (() => string | null), work: (tx: Tx) => Promise<void>, silentFailure = false): Promise<boolean> {
		// 示例期间界面上点到的任何改动都不执行，也不提示。
		if (this.index.sandboxed) return Promise.resolve(false);
		// 多文件事务和撤销再共用一个入口锁，避免 A→B、B→A 的锁次序和半事务交错。
		return enqueue(this.app, '\0transaction', () => this.index.withWrite(() => this.execute(message, work, silentFailure)));
	}

	private async execute(message: string | null | (() => string | null), work: (tx: Tx) => Promise<void>, silentFailure: boolean): Promise<boolean> {
		if (this.index.notesReadOnly) {
			if (!silentFailure) showToast(t('无法确认笔记的保存位置，暂时只能查看。请检查设置。'));
			return false;
		}
		const tx = new Tx(this.app, this.index);
		try {
			await work(tx);
			const refreshed = new Set<TFile>();
			for (const c of tx.changes) if ('file' in c && !refreshed.has(c.file)) {
				refreshed.add(c.file);
				await this.index.onCreated(c.file, c.created ? 'create' : 'refresh', true);
			}
		} catch (e) {
			// 已经写进去的一半先退回，免得只改了一半
			let msg = failureMessage(e);
			try { await this.revert(tx, true); }
			catch (rollbackError) {
				console.error('LexDays: rollback failed', rollbackError);
				if (rollbackError instanceof RecoveryError) msg = rollbackError.message;
				if (rollbackError instanceof LineChangedError) msg = t('笔记在这之后又改过，没有撤销');
			}
			if (silentFailure) return false;
			console.error('LexDays:', e);
			if (msg) showToast(msg);
			return false;
		}
		const label = typeof message === 'function' ? message() : message;
		if (tx.changes.length === 0 || label === null) return true;
		showToast(label, async () => {
			if (this.index.sandboxed) return;
			try {
				const ok = await enqueue(this.app, '\0transaction', () => this.index.withWrite(() => this.revert(tx, false)));
				if (this.index.sandboxed) return;
				showToast(ok ? t('已撤销') : t('笔记在这之后又改过，没有撤销'));
			} catch (e) {
				showToast(failureMessage(e));
			}
		});
		return true;
	}

	/** 手动撤销先核对整组。失败回滚直接逐步核对，单步冲突也继续尝试其他改动。 */
	private async revert({ changes, moves, uncertain }: Tx, force: boolean): Promise<boolean> {
		if (!force && (this.index.sandboxed || this.index.notesReadOnly)) return false;
		// 同步可能用逐字相同的新对象替换原文件。比较内容不能代替核对身份。
		const current = (file: TFile) => this.app.vault.getAbstractFileByPath(file.path) === file;
		let steps = [...changes].reverse();
		if (!force) {
			// 按逆序逐步预演，整组核对成功后每篇只提交一次。保留预演时的全文，供 process 再核对。
			const pending = new Map<TFile, Change>();
			const plan: UndoChange[] = [];
			for (const c of steps) {
				if (!('file' in c)) {
					if (!await c.unchanged()) return false;
					plan.push(c);
					continue;
				}
				if (!current(c.file)) return false;
				let file = pending.get(c.file);
				if (!file) {
					const live = await this.app.vault.read(c.file).catch(() => null);
					if (live === null || !current(c.file) || (!moves.size && live !== c.after)) return false;
					// 跨篇移动按下面的 restoreStep 逐块核对，保留其他插件刚写入的修改时间。
					file = { ...c, before: live, after: live, snapshots: [], steps: [] };
					pending.set(c.file, file);
					plan.push(file);
				}
				const restored = restoreStep(c, file.before);
				if (restored === null) return false;
				file.before = restored;
				file.steps!.push(c);
				file.created = c.created;
				if (c.snapshots) file.snapshots!.push(...c.snapshots);
			}
			steps = plan;
		}
		// 自动回滚和手动撤销都先还原来源。每篇内仍按逆序逐笔处理。
		if (moves.size || !force) {
			const source = (c: UndoChange) => 'file' in c && (moves.size ? moves.has(c.file) : !c.created && !!c.snapshots?.length);
			steps = [...steps.filter(source), ...steps.filter(c => !source(c))];
		}
		let rollbackError: Error | undefined;
		const done: Change[] = [];
		const refresh = new Set<TFile>(uncertain);
		const keep = new Set<TFile>();
		for (const [from, to] of moves) if (uncertain.has(from)) keep.add(to);
		for (const c of steps) {
			if ('file' in c && keep.has(c.file)) { refresh.add(c.file); continue; }
			try {
				if (!force && this.index.sandboxed) throw new LineChangedError();
				if (!('file' in c)) {
					await c.revert();
				} else if (c.created) {
					await enqueue(this.app, c.file.path, async () => {
						if (!current(c.file) || await this.app.vault.read(c.file) !== c.after || !current(c.file)) throw new LineChangedError();
						if (!force && this.index.sandboxed) throw new LineChangedError();
						try { await this.app.fileManager.trashFile(c.file); }
						catch (error) { if (current(c.file)) throw error; }
					});
					refresh.add(c.file);
				} else {
					const snapshots = [...(c.snapshots ?? [])];
					await enqueue(this.app, c.file.path, () => processWithSnapshots(this.app, this.index, c.file, (content) => {
						// 预读之后仍可能有外部编辑；最终核对必须和写回在同一次 process 内。
						if (!current(c.file) || (!force && (this.index.sandboxed || content !== c.after))) throw new LineChangedError();
						let previous = content;
						for (const step of c.steps ?? [c]) {
							const restored = restoreStep(step, previous);
							if (restored === null) throw new LineChangedError();
							previous = restored;
						}
						// 有外部编辑的失败回滚可能已移位，不把原位置的快照套过去。
						if (content !== c.after && splitLines(content).lines.length !== splitLines(c.after).lines.length) snapshots.length = 0;
						return previous;
					}, snapshots, true, moves.size ? uncertain : undefined));
					refresh.add(c.file);
				}
				if (!force && 'file' in c) done.push(c);
			} catch (e) {
				// 设置磁盘仍不可写时，也继续还原已经写进笔记的部分。
				rollbackError = e instanceof Error ? e : new Error(String(e));
				if (moves.size && 'file' in c) {
					refresh.add(c.file);
					// 没放回来源时，目标连同新建的日记都保留。
					const target = moves.get(c.file);
					if (target) keep.add(target);
				}
				if (!force) break;
			}
		}
		// 手动撤销中途写失败，只补回已经撤掉的步骤。其间已有外部编辑就不覆盖。
		if (rollbackError) for (const c of done.reverse()) {
			const target = moves.get(c.file);
			if (target && uncertain.has(target)) continue;
			try {
				if (c.created) {
					refresh.delete(c.file);
					refresh.add(await this.app.vault.create(c.file.path, c.after));
				} else {
					await enqueue(this.app, c.file.path, () => processWithSnapshots(this.app, this.index, c.file, text => {
						if (!current(c.file) || text !== c.before) throw new LineChangedError();
						return c.after;
					}, [...(c.snapshots ?? [])].reverse()));
				}
			} catch (error) { console.error('LexDays: undo recovery failed', error); }
		}
		for (const file of refresh) {
			if (current(file)) await this.index.onCreated(file, 'refresh', true);
			else if (!this.app.vault.getAbstractFileByPath(file.path)) this.index.onDeleted(file.path);
		}
		if (!force && rollbackError instanceof LineChangedError) return false;
		if (rollbackError) throw rollbackError;
		return true;
	}
}
