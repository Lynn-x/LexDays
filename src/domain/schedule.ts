// 日程：写进日记正文「## 日程」下一行，不带勾选框，带开始 - 结束时间；
// 跨天的只写在第一天，结束时间前面带日期：`- 08:00 - 2026-11-04 18:00 出差深圳`。照 Day Planner 的「开始 - 结束」时间格式。

import { linkTargets, splitSuffix } from './task';
import { calendarClock, calendarFields } from './calendarFields';
import { ACTUAL_MARK, getLang } from '../i18n';
import type { ReadSource } from './focus';

export interface ActualRange { start: string; end: string }

export interface Schedule {
	/** 解析来源；事件日期可与所在日记日期不同，写回和跳转必须用此路径。 */
	path?: string;
	/** A projected occurrence points back to its Markdown rule. */
	series?: { path: string; line: number; date: string; anchor: string; rule: string };
	/** 写在哪天（第一天） */
	date: string;
	start: string;
	end?: string;
	/** 跨天时结束那天 */
	endDate?: string;
	eventDate?: string;
	title: string;
	actualRanges?: ActualRange[];
	/** 仅索引标注。异日已有实测的计划仍可查看和编辑，但不再贡献计划工时。 */
	focusRecorded?: boolean;
	/** 直接从索引启动专注时，实例沿用原规则的快照。 */
	focusSource?: ReadSource;
	/** 正文之外的行尾注释和块引用，改名、改时间时原样带回。 */
	suffix?: string;
	/** 名字里全部链接的目标；链到几个项目就属于几个项目 */
	links: string[];
	line: number;
	raw: string;
}

const RE = /^[-*+] (\d{1,2}:\d{2})(?:\s*[-–]\s*(?:(\d{4}-\d{2}-\d{2})\s+)?(\d{1,2}:\d{2}))?\s+(.+)$/;

const pad = (t: string) => t.padStart(5, '0');

export function schedulePath(s: Schedule, daily: { dailyPath(date: string): string | undefined }): string | undefined {
	return s.path ?? daily.dailyPath(s.date);
}
export function scheduleKey(s: Schedule): string { return `${s.path ?? s.date}:${s.line}${s.series ? `:${s.date}` : ''}`; }

const ACTUAL_SUFFIX = new RegExp(String.raw`\s*[(（](?:${ACTUAL_MARK.zh}|${ACTUAL_MARK.en})\s+([^()（）]+)[)）]\s*$`, 'i');

// 只认完整且合法的行尾时段。残缺的手写括号仍属于标题，不能只吞掉其中几段。
export function splitActual(line: string): { base: string; suffix?: string; actualRanges?: ActualRange[] } {
	const parts = splitSuffix(line);
	const match = ACTUAL_SUFFIX.exec(parts.base);
	if (!match) return parts;
	const actualRanges: ActualRange[] = [];
	for (const part of match[1]!.split(/[,，]/)) {
		const range = /^\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*[-–]\s*((?:[01]\d|2[0-3]):[0-5]\d|24:00)\s*$/.exec(part);
		if (!range || range[2]! <= range[1]!) return parts;
		actualRanges.push({ start: range[1]!, end: range[2]! });
	}
	// 旧版可能把实测写在块引用之后。合并括号两侧的注释后，再把块引用放回行尾。
	const original = parts.base.slice(0, match.index) + (parts.suffix ?? '');
	return { ...splitSuffix(original), actualRanges };
}

export function withActual(line: string, ranges?: readonly ActualRange[]): string {
	if (!ranges?.length) return line;
	const { base, suffix = '', actualRanges = [] } = splitActual(line);
	const times = [...actualRanges, ...ranges].map((r) => `${r.start}-${r.end}`).join(', ');
	return `${base.trimEnd()} (${ACTUAL_MARK[getLang()]} ${times})${suffix}`;
}

export function parseScheduleLine(raw: string): Omit<Schedule, 'date' | 'line' | 'raw'> | null {
	const { base: line, suffix, actualRanges } = splitActual(raw);
	const fields = calendarFields(line);
	if (/^[-*+] (?!\[.\])/.test(line) && fields.start) {
		const title = fields.clean.replace(/^[-*+]\s+/, '');
		return { start: fields.start, end: fields.end, endDate: fields.endDate, eventDate: fields.date, title, links: linkTargets(title), actualRanges, suffix };
	}
	const m = RE.exec(line);
	if (!m) return null;
	return { start: pad(m[1]!), end: m[3] ? pad(m[3]) : undefined, endDate: m[2], title: m[4]!.trim(), links: linkTargets(m[4]!), actualRanges, suffix };
}

export type ScheduleFields = Pick<Schedule, 'start' | 'end' | 'endDate' | 'title' | 'actualRanges' | 'suffix'>;

export function scheduleLine(s: ScheduleFields, date: string): string {
	const title = withActual(s.title.replace(/[\r\n]+/g, ' ').trim(), s.actualRanges) + (s.suffix ?? '');
	if (!s.end) return `- ${pad(s.start)} ${title}`;
	const end = s.endDate && s.endDate !== date ? `${s.endDate} ${pad(s.end)}` : pad(s.end);
	return `- ${pad(s.start)} - ${end} ${title}`;
}

/** 这条日程在某天出现吗：写在那天，或者跨天覆盖到那天 */
export function scheduleCovers(s: Pick<Schedule, 'date' | 'endDate'>, day: string): boolean {
	return day === s.date || (!!s.endDate && s.date < day && day <= s.endDate);
}

/** 新建日程的默认时间：下一个整点，时长 1 小时 */
export function defaultTimes(now: Date = new Date()): { start: string; end: string } {
	const h = Math.min(now.getHours() + 1, 23);
	const e = Math.min(h + 1, 23);
	return { start: `${String(h).padStart(2, '0')}:00`, end: `${String(e).padStart(2, '0')}:${h === 23 ? '59' : '00'}` };
}

/** 改一条同一天日程的起止（时间轴上拖上下边）；不是日程行就返回 null */
export function setScheduleTimes(line: string, date: string, start: string, end: string): string | null {
	const p = parseScheduleLine(line);
	if (!p) return null;
	return editedScheduleLine(line, date, { ...p, start, end });
}

/** 改标题、项目或钟点时保留行内日历日期，避免实测被移回笔记所属日。 */
export function editedScheduleLine(raw: string, date: string, fields: ScheduleFields): string {
	const { base } = splitActual(raw);
	const calendar = calendarFields(base);
	if (!calendar.start) return scheduleLine(fields, date);
	const title = fields.title.replace(/[\r\n]+/g, ' ').trim();
	const original = calendar.clean.replace(/^[-*+]\s+/, '');
	const line = title === original ? base : [base[0], title, ...calendar.fields].join(' ');
	const edited = fields.start === calendar.start && fields.end === calendar.end
		? line : calendarClock(line, fields.start, fields.end ?? null);
	return withActual(edited, fields.actualRanges) + (fields.suffix ?? '');
}

/** 跨天的日程（结束那天比开始晚） */
export function isMultiDay(s: Pick<Schedule, 'date' | 'endDate'>): boolean {
	return !!s.endDate && s.endDate > s.date;
}

const toMin = (t: string) => { const [h = 0, m = 0] = t.split(':').map(Number); return h * 60 + m; };
const fromMin = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const dayShift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00`); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const dayDiff = (a: string, b: string) => Math.round((new Date(`${b}T00:00:00`).getTime() - new Date(`${a}T00:00:00`).getTime()) / 86_400_000);

/** 日程挪到 date（time 为空＝钟点不变）：时长不变；跨天的结束那天跟着平移。返回新的一行（写在新的那天） */
export function movedSchedule(s: ScheduleFields & { date: string }, date: string, time?: string | null): { line: string; start: string; end?: string; endDate?: string } {
	const start = time ?? s.start;
	let end = s.end;
	let endDate = s.endDate;
	const shift = dayDiff(s.date, date);
	if (end && (!endDate || endDate === s.date)) {
		// 同一天的：结束钟点跟着挪，超过 24 点就停在 23:59
		end = fromMin(Math.min(24 * 60 - 1, toMin(start) + toMin(end) - toMin(s.start)));
		endDate = undefined;
	} else if (endDate) {
		endDate = dayShift(endDate, shift);
	}
	return { line: scheduleLine({ ...s, start, end, endDate }, date), start, end, endDate };
}

/** 一条日程多少分钟：没写结束按 1 小时算（和周视图占比条同一个规则）；跨天的按起止实际相隔算 */
export function plannedMinutes(s: Pick<Schedule, 'date' | 'start' | 'end' | 'endDate'>): number {
	if (!s.end) return 60;
	return Math.max(0, dayDiff(s.date, s.endDate ?? s.date) * 1440 + toMin(s.end) - toMin(s.start));
}

/** 原笔记保留用户输入顺序。仅在统计和绘制时合并相交段，相接的两笔仍可分辨。 */
export function actualUnion(ranges: readonly ActualRange[]): ActualRange[] {
	const result: ActualRange[] = [];
	for (const r of [...ranges].sort((a, b) => a.start.localeCompare(b.start))) {
		const last = result.at(-1);
		if (!last || last.end <= r.start) result.push({ ...r });
		else if (last.end < r.end) last.end = r.end;
	}
	return result;
}

/** 窗口统计按日期裁切每一段。有实测时不把原计划再计一次。 */
type TimedSchedule = Pick<Schedule, 'start' | 'end' | 'endDate' | 'actualRanges' | 'focusRecorded'>;
export function effectiveRanges(s: TimedSchedule): Pick<Schedule, 'start' | 'end' | 'endDate'>[] {
	if (s.focusRecorded) return [];
	return s.actualRanges?.length ? actualUnion(s.actualRanges) : [s];
}

export function scheduleMinutes(s: TimedSchedule & { date: string }): number {
	return effectiveRanges(s).reduce((n, range) => n + plannedMinutes({ ...range, date: s.date }), 0);
}
