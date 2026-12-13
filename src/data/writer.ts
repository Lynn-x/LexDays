// 写回笔记 + 撤销（数据存储调研交接第 2 条：正文用 Vault.process，属性用 FileManager.processFrontMatter）。
// 规矩（AGENTS.md 硬规则 4）：每次只动核对过的那一行或那一块；核对不上就不写；
// 记下每篇笔记改前、改后的全文，撤销时笔记仍是「改后」才写回「改前」。
import { type App, TFile } from 'obsidian';
import { t } from '../i18n';
import { applyTemplate, ensureFolder, readTemplate, type PeriodicNoteKind } from './dailyNotes';
import { dailySkeleton } from '../domain/note';
import type { TaskIndex } from './index';
import { showToast } from './toast';
import { withNoteTags } from './noteTags';

export class LineChangedError extends Error {
	constructor() { super(t('这一行在笔记里已经变了，没有改动')); }
}

interface Change {
	file: TFile;
	before: string;
	after: string;
	created: boolean;
}

interface Effect {
	apply: () => Promise<void>;
	unchanged: () => boolean;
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

	constructor(private app: App, private index: TaskIndex) {}

	/** 新手引导的示例期间一个字都不许写：四个会动库的入口都先过这里。 */
	private writable(): void {
		if (this.index.sandboxed) throw new Error('LexDays: the tour sandbox is read-only');
	}

	private record(file: TFile, before: string, after: string, created = false) {
		const c = this.changes.find((x): x is Change => 'file' in x && x.file === file);
		if (c) c.after = after;
		else this.changes.push({ file, before, after, created });
	}

	/** 设置这类笔记外的持久化也加入同一事务：失败回滚，一次提示可一起撤销。 */
	async effect(effect: Effect): Promise<void> {
		this.changes.push(effect);
		await effect.apply();
	}

	/** 改一篇笔记：fn 返回 null 表示核对不上，整个改动作废 */
	async modify(file: TFile, fn: (content: string) => string | null): Promise<void> {
		this.writable();
		return enqueue(this.app, file.path, () => this.modifyUnlocked(file, fn));
	}

	private async modifyUnlocked(file: TFile, fn: (content: string) => string | null): Promise<void> {
		let failed = false;
		let before = '';
		let after = '';
		await this.app.vault.process(file, (data) => {
			before = data;
			const next = fn(data);
			if (next === null) { failed = true; return data; }
			after = next;
			return next;
		});
		if (failed) throw new LineChangedError();
		if (before !== after) this.record(file, before, after);
	}

	/** 改属性（心情、习惯……） */
	async frontmatter(file: TFile, fn: (fm: Record<string, unknown>) => void): Promise<void> {
		this.writable();
		return enqueue(this.app, file.path, async () => {
			const before = await this.app.vault.read(file);
			await this.app.fileManager.processFrontMatter(file, fn);
			const after = await this.app.vault.read(file);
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
		await this.index.onCreated(file);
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

	async note(path: string, initial: string | (() => Promise<string>), { tags, createOnly, update }: {
		tags?: string; createOnly?: boolean; update?: (content: string) => string | null;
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
	run(message: string | null | (() => string | null), work: (tx: Tx) => Promise<void>): Promise<boolean> {
		// 示例期间界面上点到的任何改动都不执行，也不提示。
		if (this.index.sandboxed) return Promise.resolve(false);
		// 多文件事务和撤销再共用一个入口锁，避免 A→B、B→A 的锁次序和半事务交错。
		return enqueue(this.app, '\0transaction', () => this.execute(message, work));
	}

	private async execute(message: string | null | (() => string | null), work: (tx: Tx) => Promise<void>): Promise<boolean> {
		const tx = new Tx(this.app, this.index);
		try {
			await work(tx);
			for (const c of tx.changes) if ('file' in c) await this.index.onCreated(c.file);
		} catch (e) {
			// 已经写进去的一半先退回，免得只改了一半
			try { await this.revert(tx.changes, true); }
			catch (rollbackError) { console.error('LexDays: rollback failed', rollbackError); }
			const msg = e instanceof LineChangedError ? e.message : t('无法保存笔记：{e}', { e: e instanceof Error ? e.message : String(e) });
			console.error('LexDays:', e);
			showToast(msg);
			return false;
		}
		const label = typeof message === 'function' ? message() : message;
		if (tx.changes.length === 0 || label === null) return true;
		showToast(label, async () => {
			if (this.index.sandboxed) return;
			try {
				const ok = await enqueue(this.app, '\0transaction', () => this.revert(tx.changes, false));
				if (this.index.sandboxed) return;
				showToast(ok ? t('已撤销') : t('笔记在这之后又改过，没有撤销'));
			} catch (e) {
				showToast(t('无法保存笔记：{e}', { e: e instanceof Error ? e.message : String(e) }));
			}
		});
		return true;
	}

	/** 按相反顺序退回；force＝出错时的回滚（不比对） */
	private async revert(changes: UndoChange[], force: boolean): Promise<boolean> {
		if (!force && this.index.sandboxed) return false;
		if (!force) {
			for (const c of changes) {
				if (!('file' in c)) { if (!c.unchanged()) return false; continue; }
				const cur = await this.app.vault.read(c.file).catch(() => null);
				if (cur !== c.after) return false;
			}
		}
		let rollbackError: Error | undefined;
		for (const c of [...changes].reverse()) {
			try {
				if (!force && this.index.sandboxed) return false;
				if (!('file' in c)) {
					await c.revert();
				} else if (c.created) {
					await enqueue(this.app, c.file.path, () => this.app.fileManager.trashFile(c.file));
					this.index.onDeleted(c.file.path);
				} else {
					let restored = false;
					await enqueue(this.app, c.file.path, () => this.app.vault.process(c.file, (content) => {
						// 预读之后仍可能有外部编辑；最终核对必须和写回在同一次 process 内。
						if (!force && (this.index.sandboxed || content !== c.after)) return content;
						restored = true;
						return c.before;
					}));
					if (!restored) return false;
					await this.index.onCreated(c.file);
				}
			} catch (e) {
				if (!force) throw e;
				// 设置磁盘仍不可写时，也继续还原已经写进笔记的部分。
				rollbackError = e instanceof Error ? e : new Error(String(e));
			}
		}
		if (rollbackError) throw rollbackError;
		return true;
	}
}
