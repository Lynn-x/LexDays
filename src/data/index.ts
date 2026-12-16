// 待办和快速笔记的索引（数据存储调研交接第 1 条）：元数据缓存的 listItems 定位有待办的笔记，
// cachedRead 取正文；metadataCache 'changed' 直接带新内容，按篇更新；不遍历读全库。
import { type App, Events, TFile, debounce, type CachedMetadata } from 'obsidian';
import { ownSummary, parseFileTasks, parseMemos, parseSchedules, splitLines, summaryOf, type FileMemo, type FileTask } from '../domain/note';
import { goalOf, inMilestones, isProjectType, isTemplatePath, milestoneRanges, type Goal } from '../domain/project';
import { parseSpanTag, withSpanCategory } from '../domain/category';
import { parseScheduleLine, scheduleCovers, type Schedule } from '../domain/schedule';
import { propertyValue, scalarProperty } from '../domain/properties';
import { isOverdue, taskDate } from '../domain/rules';
import { isOpen } from '../domain/task';
import { dailyDateOf, dailyNotePaths, dailyNoteSettings, normalizeFolder, periodicNotePaths, periodicNoteSettings, type DailyStorageSettings, type DailyNoteSettings, type PeriodicNoteKind } from './dailyNotes';
import { instances, parseRecurringSchedules, type RecurringSchedule } from '../domain/recurringSchedule';
import { addDays } from '../domain/dates';
import { getLang, recurringFileNames } from '../i18n';
import type { LexDaysSettings } from '../settings/tab';

/** 无日期待办的固定录入位置，独立于语言和日记路径。 */
export const INBOX_NOTE_PATH = 'LexDays Inbox.md';

export interface Task extends FileTask {
	path: string;
	/** 在哪天显示：📅；没有 📅 时日记里的＝那篇日记的日期，别处的＝无日期 */
	date?: string;
	isDaily: boolean;
	noteDate?: string;
	/** 写在项目笔记「里程碑」标题下的待办 */
	milestone?: boolean;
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

function asList(v: unknown): string[] {
	if (Array.isArray(v)) return v.map((x) => String(x).replace(/^#/, '').trim()).filter(Boolean);
	if (typeof v === 'string' && v.trim()) return v.split(/[,\s]+/).map((x) => x.replace(/^#/, '').trim()).filter(Boolean);
	return [];
}

/** 新手引导用的一篇示例日记：只进内存，不对应库里的文件 */
export interface SandboxNote { date: string; content: string; frontmatter?: Record<string, unknown> }

/** 一份索引的全部内容 */
class Shelf {
	tasks = new Map<string, Task[]>();
	memos = new Map<string, FileMemo[]>();
	daily = new Map<string, string>(); // 日期 → 路径
	days = new Map<string, DayInfo>(); // 路径 → 属性和今日总结；同日多篇时跟随所选日记
	recurring: RecurringSchedule[] = [];
	schedules = new Map<string, Schedule[]>(); // 日记路径 → 日程
	goals = new Map<string, Goal>(); // 项目笔记路径 → 终点那句话（没有待办的项目笔记也在这里）
}

export class TaskIndex extends Events {
	/** 跟着库更新的真实索引 */
	private live = new Shelf();
	/** 新手引导的示例；有它时读的一侧全走这一份，写的一侧（解析、增删）仍只动 live */
	private demo: Shelf | null = null;
	private get shown(): Shelf { return this.demo ?? this.live; }
	/** 索引每变一次加一：项目页按它缓存聚合结果 */
	version = 0;
	private dailyCfg: DailyStorageSettings;
	private storageKey = '';
	private rulePath = '';
	private building: Promise<void> | null = null;
	ready = false;
	error: string | null = null;
	private notify = debounce(() => this.trigger('updated'), 120, true);

	constructor(private app: App, private settings: () => LexDaysSettings) {
		super();
		this.dailyCfg = dailyNoteSettings(app, settings());
	}

	async build(): Promise<void> {
		if (this.building) { await this.building; await this.refreshStorageSettings(); return; }
		this.building = this.rebuild();
		try { await this.building; } finally { this.building = null; }
		// 重建期间设置又变了，再按最终规则建一次，避免旧的异步读取盖住新目录。
		await this.refreshStorageSettings();
	}

	private configurationKey(): string {
		const s = this.settings();
		const daily = dailyNoteSettings(this.app, s);
		return JSON.stringify([daily, this.recurringPath(daily), s.dailyMode, s.dailyFolder, s.dailyFormat, s.dailyTemplate, s.monthlyFolder,
			periodicNoteSettings('weekly', s, daily), periodicNoteSettings('monthly', s, daily), s.habitFolder, s.tasksHeading, s.notesHeading,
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

	private async rebuild(): Promise<void> {
		try {
			this.storageKey = this.configurationKey();
			this.dailyCfg = dailyNoteSettings(this.app, this.settings());
			this.rulePath = this.recurringPath();
			this.live.recurring = [];
			this.live.tasks.clear();
			this.live.memos.clear();
			this.live.daily.clear();
			this.live.days.clear();
			this.live.schedules.clear();
			this.live.goals.clear();
			this.version++;
			const files = this.app.vault.getMarkdownFiles();
			const todo: TFile[] = [];
			for (const f of files) {
				if (this.isWishPath(f.path)) continue;
				const d = dailyDateOf(f.path, this.dailyCfg);
				if (f.path === this.rulePath) { todo.push(f); continue; }
				if (d) this.rememberDaily(d, f.path);
				const cache = this.app.metadataCache.getFileCache(f);
				// 一条待办都没有的项目笔记也要解析：终点那句话、空项目都靠它
				if (d || this.hasTasks(cache) || this.isProject(f.path, cache)) todo.push(f);
			}
			for (let i = 0; i < todo.length; i += 40) {
				await Promise.all(todo.slice(i, i + 40).map(async (f) => this.parse(f, await this.app.vault.cachedRead(f))));
			}
			this.ready = true;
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

	private isProject(path: string, cache: CachedMetadata | null): boolean {
		return isProjectType(cache?.frontmatter?.type) && !isTemplatePath(path);
	}

	private parse(file: TFile | { path: string }, content: string, cache?: Pick<CachedMetadata, 'frontmatter'> | null, shelf = this.live): void {
		// cachedRead 等待期间，Obsidian 可能已把同一个 TFile 重命名为年度愿望。
		if (this.isWishPath(file.path)) return;
		this.version++;
		if (file.path === this.rulePath && shelf === this.live) {
			shelf.recurring = parseRecurringSchedules(content, file.path);
			return;
		}
		// 刚新建的笔记元数据缓存可能还没好：是不是项目直接看正文属性区的 type
		const project = isProjectType(scalarProperty(content, 'type')?.value) && !isTemplatePath(file.path);
		const ranges = project ? milestoneRanges(splitLines(content).lines) : [];
		if (project) shelf.goals.set(file.path, goalOf(content)); else shelf.goals.delete(file.path);
		const noteDate = dailyDateOf(file.path, this.dailyCfg) ?? undefined;
		const isDaily = !!noteDate;
		const skip = this.settings().skipHeadings;
		const ts = parseFileTasks(content, skip).map((t): Task => ({
			...t, path: file.path, isDaily, noteDate,
			date: taskDate(t.due ?? t.eventDate, isDaily, noteDate),
			...(inMilestones(ranges, t.line) ? { milestone: true } : {}),
		}));
		if (ts.length) shelf.tasks.set(file.path, ts); else shelf.tasks.delete(file.path);
		if (isDaily) {
			this.rememberDaily(noteDate, file.path, shelf);
			// 「## 日程」下的 - HH:mm 行是日程，不算快速笔记
			const sh = this.settings().scheduleHeading;
			shelf.memos.set(file.path, parseMemos(content, skip, this.settings().notesHeading, [sh, this.settings().tasksHeading]));
			const sc: Schedule[] = [];
			for (const r of parseSchedules(content, sh)) {
				const s = parseScheduleLine(r.raw);
				if (s) sc.push({ ...s, path: file.path, date: s.eventDate ?? noteDate, line: r.line, raw: r.raw });
			}
			if (sc.length) shelf.schedules.set(file.path, sc); else shelf.schedules.delete(file.path);
			const fm = (cache ?? (file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null))?.frontmatter ?? {};
			const moodRaw = propertyValue(fm, '心情');
			const mood = Number(moodRaw);
			const level = Number.isFinite(mood) && mood >= 1 && mood <= 5 ? mood : undefined;
			const word: unknown = Array.isArray(moodRaw) ? moodRaw[0] : moodRaw;
			shelf.days.set(file.path, {
				tags: asList(fm['tags']),
				habits: asList(propertyValue(fm, '习惯')),
				mood: level,
				moodWord: level === undefined && typeof word === 'string' && word.trim() ? word.trim() : undefined,
				summary: summaryOf(content, this.settings().summaryHeading, this.settings().summaryAliases),
				ownSummary: ownSummary(content, this.settings().summaryHeading, this.settings().summaryAliases),
			});
		}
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

	/** 文件变了（Obsidian 已经给了新内容）就重新解析这一篇 */
	async onChanged(file: TFile, content: string, cache: CachedMetadata): Promise<void> {
		await this.refreshStorageSettings();
		if (this.isWishPath(file.path)) { this.notify(); return; }
		const isDaily = !!dailyDateOf(file.path, this.dailyCfg);
		if (file.path !== this.rulePath && !isDaily && !this.hasTasks(cache) && !this.live.tasks.has(file.path) && !this.isProject(file.path, cache) && !this.live.goals.has(file.path)) return;
		this.parse(file, content, cache);
		this.notify();
	}

	onDeleted(path: string): void {
		// 重建进行中：等它读完再删，免得这篇在重建里被读回来
		if (this.building) { void this.building.then(() => this.onDeleted(path)); return; }
		this.version++;
		this.live.schedules.delete(path);
		if (path === this.rulePath) { this.live.recurring = []; this.notify(); }
		const had = [this.live.tasks.delete(path), this.live.memos.delete(path), this.live.goals.delete(path)].some(Boolean);
		this.live.days.delete(path);
		for (const [d, p] of this.live.daily) if (p === path) {
			this.live.daily.delete(d);
			for (const candidate of this.live.memos.keys()) if (dailyDateOf(candidate, this.dailyCfg) === d) this.rememberDaily(d, candidate);
			this.notify();
		}
		if (had || this.isWishPath(path)) this.notify();
	}

	async onRenamed(file: TFile, oldPath: string): Promise<void> {
		this.onDeleted(oldPath);
		await this.onCreated(file);
	}

	async onCreated(file: TFile): Promise<void> {
		if (file.extension !== 'md') return;
		await this.refreshStorageSettings();
		if (!this.isWishPath(file.path)) this.parse(file, await this.app.vault.cachedRead(file));
		this.notify();
	}

	/** 某天覆盖到的全部日程（含跨天），按开始时间排。 */
	schedulesOn(date: string): Schedule[] {
		const out: Schedule[] = [];
		for (const list of this.shown.schedules.values()) for (const s of list) if (scheduleCovers(s, date)) out.push(s);
		for (const row of this.shown.recurring) for (const s of instances(row, date, date)) out.push(s);
		return out.sort((a, b) => (a.date === b.date ? a.start.localeCompare(b.start) : a.date < b.date ? -1 : 1));
	}

	dayInfo(date: string): DayInfo | undefined {
		const path = this.shown.daily.get(date);
		return path ? this.shown.days.get(path) : undefined;
	}

	dailyPath(date: string): string | undefined {
		return this.shown.daily.get(date);
	}

	/** 某天的待办：日记里时间排前（带钟点的按钟点），其余按笔记里的顺序 */
	tasksOn(date: string): Task[] {
		const out: Task[] = [];
		for (const ts of this.shown.tasks.values()) for (const t of ts) if (t.date === date || (t.date && t.eventEndDate && t.date < date && date <= t.eventEndDate)) out.push(t);
		return sortTasks(out);
	}

	/** 已过期：日期在今天以前、还开着，且不早于「从哪天算起」 */
	overdue(today: string, since: string): Task[] {
		const out: Task[] = [];
		for (const ts of this.shown.tasks.values()) {
			for (const t of ts) {
				if (isOverdue(t, today, since)) out.push(t);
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
			for (const task of tasks) if (!task.isDaily && !task.due && visible(task)) rows.push({ task, mtime: file.stat.mtime });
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
		for (const ts of this.shown.tasks.values()) for (const t of ts) fn(t);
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
			if ((s.endDate ?? s.date) >= range.from && (range.upcoming || s.date <= range.to)) fn(s, path);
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
