// 项目的纯规则（认宽写窄）：识别、状态、截止、终点、里程碑、进度、时间线分组。不读库、不写回。
// 个人手账不考核：进度比时间慢不算「落后」，输出里没有这个字段；只有「过了截止日还在进行中」算超期。
import type { Lang } from '../i18n';
import { addDays, diffDays } from './dates';
import { frontmatterEnd, insertUnderHeading, joinLines, parseFileTasks, parseHeading, sectionEnd, splitLines } from './note';
import { propertyValue } from './properties';
import type { Schedule } from './schedule';
import { isOpen, locateLine, newTaskLine, setDue } from './task';
import { toMinutes } from './timeline';

export type ProjectStatus = 'active' | 'paused' | 'done';

const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

export function isProjectType(value: unknown): boolean {
	const v = norm(value);
	return v === '项目' || v === 'project';
}

/** 模板不是项目（「项目主页模板」也写着 type: 项目）：模板文件夹里的和名字带「模板」的都跳过 */
export function isTemplatePath(path: string): boolean {
	const name = path.split('/').pop() ?? path;
	return /(^|\/)[^/]*(模板|template)[^/]*\//i.test(path) || /模板|template/i.test(name);
}

const PAUSED = ['暂停', 'paused', 'on hold', 'on-hold'];
const DONE = ['已交付', '已完成', '完成', 'delivered', 'done', 'completed', '归档', 'archived'];

/** 没写或认不出当进行中 */
export function statusOf(value: unknown): ProjectStatus {
	const v = norm(value);
	return PAUSED.includes(v) ? 'paused' : DONE.includes(v) ? 'done' : 'active';
}

/** 新写进笔记的值：跟着那篇笔记的语言 */
export function statusValue(status: ProjectStatus, lang: Lang): string {
	return lang === 'zh' ? { active: '进行中', paused: '暂停', done: '已完成' }[status] : status;
}

/** 界面上的中文原文，显示时再经 t() */
export function statusLabel(status: ProjectStatus): string {
	return { active: '进行中', paused: '暂停', done: '已完成' }[status];
}

export const STATUS_KEYS = ['状态', 'status'] as const;
export const DEADLINE_KEYS = ['截止', 'deadline', 'due', '截止日期'] as const;
const START_KEYS = ['开始', 'start'] as const;

const dateOf = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.trim()) ? v.trim().slice(0, 10) : undefined);
const firstOf = (fm: Record<string, unknown>, keys: readonly string[]) => {
	for (const k of keys) if (Object.prototype.hasOwnProperty.call(fm, k) && fm[k] !== null && fm[k] !== '') return fm[k];
	return undefined;
};

export function deadlineOf(fm: Record<string, unknown>): string | undefined {
	return dateOf(firstOf(fm, DEADLINE_KEYS));
}

export function projectProperties(fm: Record<string, unknown>): { start?: string; deadline?: string; status: ProjectStatus } {
	return { start: dateOf(firstOf(fm, START_KEYS)), deadline: deadlineOf(fm), status: statusOf(propertyValue(fm, '状态')) };
}

/** 项目笔记的语言：type 写「项目」是中文，「project」是英文，都不是用界面语言 */
export function noteLang(type: unknown, fallback: Lang): Lang {
	const v = norm(type);
	return v === '项目' ? 'zh' : v === 'project' ? 'en' : fallback;
}

// ---------- 里程碑 ----------

const MILESTONE_NAMES = ['里程碑', 'milestones', 'milestone'];

/** 任意级标题，去掉开头的表情和空格后是「里程碑 / Milestones / Milestone」 */
export function milestoneRanges(lines: string[]): { start: number; end: number }[] {
	const out: { start: number; end: number }[] = [];
	let fence = false;
	for (let i = frontmatterEnd(lines); i < lines.length; i++) {
		const l = lines[i] ?? '';
		if (/^\s*(```|~~~)/.test(l)) fence = !fence;
		if (fence) continue;
		const h = parseHeading(l);
		if (h && MILESTONE_NAMES.includes(h.text.replace(/^[^\p{L}\p{N}]+/u, '').trim().toLowerCase())) out.push({ start: i, end: sectionEnd(lines, i) });
	}
	return out;
}

export function inMilestones(ranges: { start: number; end: number }[], line: number): boolean {
	return ranges.some(({ start, end }) => start < line && line < end);
}

export function milestonesOf(content: string) {
	const ranges = milestoneRanges(splitLines(content).lines);
	return parseFileTasks(content).filter((task) => inMilestones(ranges, task.line));
}

/** 加一条里程碑：写在已有的里程碑标题下最后；没有这个标题就在文末补上（按笔记语言） */
export function withMilestone(content: string, text: string, date: string | undefined, lang: Lang): string | null {
	const name = text.replace(/[\r\n]+/g, ' ').trim();
	if (!name) return null;
	let line = newTaskLine(name);
	if (date) line = setDue(line, date) ?? line;
	const { lines } = splitLines(content);
	const first = milestoneRanges(lines)[0];
	return insertUnderHeading(content, first ? lines[first.start]! : lang === 'zh' ? '## 里程碑' : '## Milestones', [line]);
}

// ---------- 终点那句话 ----------

export interface Goal {
	text: string;
	/** 那一行的行号和原文，写回时核对；没有终点时是 -1 和空串 */
	line: number;
	raw: string;
	/** 多行的老写法只读 */
	editable: boolean;
}

const NO_GOAL: Goal = { text: '', line: -1, raw: '', editable: true };
const CALLOUT_RE = /^>\s*\[!\w+\][-+]?\s*(.*)$/;
const GOAL_NAMES = ['定位', '目标', '终点', '愿景', 'goal'];
const unquote = (l: string) => l.replace(/^\s*>\s?/, '');

/** 标题是「定位 / 目标 / 终点 / 愿景 / Goal」的提示框里的正文；没有就取属性区之后第一段正文 */
export function goalOf(content: string): Goal {
	const { lines } = splitLines(content);
	const from = frontmatterEnd(lines);
	const pick = (rows: number[]): Goal => {
		const body = rows.filter((i) => unquote(lines[i]!).trim());
		if (!body.length) return NO_GOAL;
		return { text: body.map((i) => unquote(lines[i]!).trim()).join(' '), line: body[0]!, raw: lines[body[0]!]!, editable: body.length === 1 };
	};
	let fence = false;
	for (let i = from; i < lines.length; i++) {
		const l = lines[i] ?? '';
		if (/^\s*(```|~~~)/.test(l)) fence = !fence;
		const m = fence ? null : CALLOUT_RE.exec(l);
		if (!m || !GOAL_NAMES.includes(m[1]!.trim().toLowerCase())) continue;
		const rows: number[] = [];
		for (let j = i + 1; j < lines.length && /^\s*>/.test(lines[j] ?? ''); j++) rows.push(j);
		const goal = pick(rows);
		if (goal.text) return goal;
	}
	fence = false;
	for (let i = from; i < lines.length; i++) {
		const l = lines[i] ?? '';
		if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
		if (fence || !l.trim() || parseHeading(l)) continue;
		// 别的提示框整块跳过；列表、表格、注释、分隔线不是正文
		if (CALLOUT_RE.test(l)) { while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1] ?? '')) i++; continue; }
		if (/^\s*([-*+]\s|\d+[.)]\s|\||<!--|---+\s*$|\*\*\*+\s*$)/.test(l)) continue;
		const quote = /^\s*>/.test(l);
		const rows = [i];
		for (let j = i + 1; j < lines.length; j++) {
			const n = lines[j] ?? '';
			if (!n.trim() || parseHeading(n) || /^\s*(```|~~~|[-*+]\s|\d+[.)]\s|\|)/.test(n) || /^\s*>/.test(n) !== quote) break;
			rows.push(j);
		}
		return pick(rows);
	}
	return NO_GOAL;
}

/**
 * 改终点：expected 是页面读到的那一行（没有终点时传 null）。
 * 单行的换掉那一行（引用里的保留「> 」）；还没有的在属性区后插一行；核对不上或是多行的返回 null。
 */
export function withGoal(content: string, expected: { line: number; raw: string } | null, text: string): string | null {
	const one = text.replace(/[\r\n]+/g, ' ').trim();
	const { lines, eol } = splitLines(content);
	const now = goalOf(content);
	if (!expected || expected.line < 0) {
		if (now.text) return null;
		if (!one) return content;
		const end = frontmatterEnd(lines);
		const pos = end > 0 && lines[end] === '' ? end + 1 : end;
		lines.splice(pos, 0, one, ...(lines[pos] === '' || lines[pos] === undefined ? [] : ['']));
		return joinLines(lines, eol);
	}
	const at = locateLine(lines, expected.line, expected.raw);
	if (at < 0 || !now.editable || now.line !== at) return null;
	const prefix = /^\s*>\s?/.exec(lines[at]!)?.[0] ?? '';
	if (one || prefix) lines[at] = (prefix + one).trimEnd();
	else lines.splice(at, lines[at + 1] === '' ? 2 : 1);
	return joinLines(lines, eol);
}

// ---------- 新建 ----------

/** 文件名里不能有的字符去掉 */
export function cleanProjectName(raw: string): string {
	return raw.replace(/[\\/:*?"<>|[\]#^]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
}

export function projectTemplate(lang: Lang, opts: { tag?: string } = {}): string {
	const tags = opts.tag ? [`tags: [${opts.tag}]`] : [];
	return (lang === 'zh'
		? ['---', 'type: 项目', '状态: 进行中', '截止:', ...tags, '---', '', '## 里程碑', '', '']
		: ['---', 'type: project', 'status: active', 'deadline:', ...tags, '---', '', '## Milestones', '', '']).join('\n');
}

// ---------- 进度、超期、停滞 ----------

/** 时间过了几成（0–1）；没有截止就没有 */
export function timeRatio(today: string, start: string, deadline?: string): number | undefined {
	if (!deadline) return undefined;
	const span = diffDays(start, deadline);
	if (span <= 0) return today >= deadline ? 1 : 0;
	return Math.min(1, Math.max(0, diffDays(start, today) / span));
}

/** 里程碑做完几个 / 共几个（取消的不算）；有截止时并排一条时间进度。两条只并排，不比较 */
export function progressOf(milestones: { status: string }[], today: string, start: string, deadline?: string): { done: number; total: number; time?: number } {
	const counted = milestones.filter((m) => m.status !== '-');
	const time = timeRatio(today, start, deadline);
	return { done: counted.filter((m) => m.status === 'x' || m.status === 'X').length, total: counted.length, ...(time === undefined ? {} : { time }) };
}

/** 开始：属性写了就用；没写取最早一条关联记录的日期；再没有用笔记创建日期 */
export function startOf(start: string | undefined, first: string | undefined, created: string): string {
	return start ?? first ?? created;
}

/** 过了截止日还在进行中才算超期；0＝没超期 */
export function overdueDays(status: ProjectStatus, today: string, deadline?: string): number {
	return status === 'active' && deadline && deadline < today ? diffDays(deadline, today) : 0;
}

export const STALL_DAYS = 14;

/** 进行中、挂过事、今天往后没有排好的事、近 threshold 天没动静：返回没动的天数；否则 0 */
export function stalledDays(p: { status: ProjectStatus; lastActivity?: string; hasUpcoming: boolean; everUsed: boolean }, today: string, threshold = STALL_DAYS): number {
	if (p.status !== 'active' || !p.everUsed || p.hasUpcoming || !p.lastActivity) return 0;
	const days = diffDays(p.lastActivity, today);
	return days >= threshold ? days : 0;
}

// ---------- 时间线 ----------

export type FeedKind = 'task' | 'schedule' | 'milestone' | 'span';
export interface FeedItem<T = unknown> {
	kind: FeedKind;
	date?: string;
	time?: string;
	/** 没做完的待办、里程碑；还没过去的日程、期间 */
	open: boolean;
	task?: T;
	schedule?: Schedule;
	span?: { name: string; start: string; end: string };
}
export interface FeedDay<T = unknown> { date: string; items: FeedItem<T>[] }
/** ym = 'YYYY-MM' */
export interface FeedMonth<T = unknown> { ym: string; days: FeedDay<T>[] }
export interface Feed<T = unknown> {
	/** 没有日期的（还没排期的事） */
	undated: FeedItem<T>[];
	/** 今天以后：日期从近到远 */
	upcoming: FeedMonth<T>[];
	/** 今天和以前：日期从近到远 */
	past: FeedMonth<T>[];
}
export interface FeedFilter { kind: 'all' | 'task' | 'schedule' | 'milestone'; openOnly: boolean }

function months<T>(items: FeedItem<T>[], asc: boolean): FeedMonth<T>[] {
	const byDay = new Map<string, FeedItem<T>[]>();
	for (const it of items) byDay.set(it.date!, [...(byDay.get(it.date!) ?? []), it]);
	const out: FeedMonth<T>[] = [];
	for (const date of [...byDay.keys()].sort((a, b) => (asc ? a.localeCompare(b) : b.localeCompare(a)))) {
		// 一天里：期间在前，写了钟点的按钟点，其余照原来的顺序
		const rank = (it: FeedItem<T>) => (it.kind === 'span' ? 0 : it.time ? 1 : 2);
		const list = byDay.get(date)!.map((it, i) => ({ it, i })).sort((a, b) => rank(a.it) - rank(b.it)
			|| (a.it.time ?? '').localeCompare(b.it.time ?? '') || a.i - b.i).map((x) => x.it);
		const ym = date.slice(0, 7);
		const last = out[out.length - 1];
		if (last?.ym === ym) last.days.push({ date, items: list });
		else out.push({ ym, days: [{ date, items: list }] });
	}
	return out;
}

/** 以今天为界两头排，按年月、再按日期分组；期间算在「日程」这一类里 */
export function groupFeed<T>(items: FeedItem<T>[], today: string, filter: FeedFilter): Feed<T> {
	const kept = items.filter((it) => (filter.kind === 'all' || it.kind === filter.kind || (filter.kind === 'schedule' && it.kind === 'span'))
		&& (!filter.openOnly || it.open));
	return {
		undated: kept.filter((it) => !it.date),
		upcoming: months(kept.filter((it) => it.date && it.date > today), true),
		past: months(kept.filter((it) => it.date && it.date <= today), false),
	};
}

// ---------- 总览：下一条待办、近期里程碑和截止日、近期日程 ----------

/** 下一条待办：普通待办先于里程碑；有日期的先于没日期的，日期从早到晚；再按 path、line。没有没做完的返回 undefined */
export function nextOpenTask<T extends { status: string; date?: string; milestone?: boolean; path: string; line: number }>(tasks: readonly T[]): T | undefined {
	let best: T | undefined;
	const before = (a: T, b: T) => {
		if (!!a.milestone !== !!b.milestone) return !a.milestone;
		if (!!a.date !== !!b.date) return !!a.date;
		if (a.date && b.date && a.date !== b.date) return a.date < b.date;
		return a.path !== b.path ? a.path < b.path : a.line < b.line;
	};
	for (const task of tasks) if (isOpen(task.status) && (!best || before(task, best))) best = task;
	return best;
}

export interface UpcomingNode<T = unknown> {
	kind: 'milestone' | 'deadline';
	date: string;
	/** 里程碑：没做完且日期早于今天；截止：已经过了 */
	overdue: boolean;
	projectPath: string;
	/** kind 是 milestone 时有 */
	task?: T;
}

/** 调用方只传进行中的项目。收：没做完、有日期的里程碑 + 项目截止日；日期 ≤ today + days 的全要（已过期的也在）。
 *  按日期从早到晚，同一天里程碑在前，再按 projectPath。 */
export function upcomingNodes<T extends { status: string; date?: string }>(
	projects: readonly { path: string; deadline?: string; milestones: readonly T[] }[], today: string, days = 30): UpcomingNode<T>[] {
	const until = addDays(today, days);
	const out: UpcomingNode<T>[] = [];
	for (const p of projects) {
		for (const task of p.milestones) {
			if (isOpen(task.status) && task.date && task.date <= until) out.push({ kind: 'milestone', date: task.date, overdue: task.date < today, projectPath: p.path, task });
		}
		if (p.deadline && p.deadline <= until) out.push({ kind: 'deadline', date: p.deadline, overdue: p.deadline < today, projectPath: p.path });
	}
	// sort 是稳定的：同一个项目同一天的几个里程碑保持笔记里的先后
	return out.sort((a, b) => a.date.localeCompare(b.date) || (a.kind === b.kind ? 0 : a.kind === 'milestone' ? -1 : 1) || a.projectPath.localeCompare(b.projectPath));
}

/** 调用方只传进行中的项目。收：开始日在 today 到 today + days − 1 之间的，以及已经开始、(endDate ?? date) ≥ today 的。
 *  同一条日程在几个项目的篮子里是同一个对象，按对象去重，projectPaths 记下它挂在哪几个项目上。按 date、start 排。 */
export function upcomingSchedules(
	projects: readonly { path: string; schedules: readonly Schedule[] }[], today: string, days = 14): { schedule: Schedule; projectPaths: string[] }[] {
	const last = addDays(today, days - 1);
	const seen = new Map<Schedule, string[]>();
	for (const p of projects) {
		for (const s of p.schedules) {
			if (s.date > last || (s.endDate ?? s.date) < today) continue;
			const paths = seen.get(s);
			if (paths) { if (!paths.includes(p.path)) paths.push(p.path); } else seen.set(s, [p.path]);
		}
	}
	return [...seen].map(([schedule, projectPaths]) => ({ schedule, projectPaths }))
		.sort((a, b) => a.schedule.date.localeCompare(b.schedule.date) || toMinutes(a.schedule.start) - toMinutes(b.schedule.start) || a.schedule.line - b.schedule.line);
}
