// 日程（期间与日程.md 第一、二节）：写进日记正文「## 日程」下一行，不带勾选框，带开始 - 结束时间；
// 跨天的只写在第一天，结束时间前面带日期：`- 08:00 - 2026-11-04 18:00 出差深圳`。照 Day Planner 的「开始 - 结束」时间格式。

import { linkTargets } from './task';
import { calendarClock, calendarFields } from './calendarFields';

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

export function parseScheduleLine(line: string): Omit<Schedule, 'date' | 'line' | 'raw'> | null {
	const fields = calendarFields(line);
	if (/^[-*+] (?!\[.\])/.test(line) && fields.start) {
		const title = fields.clean.replace(/^[-*+]\s+/, '');
		return { start: fields.start, end: fields.end, endDate: fields.endDate, eventDate: fields.date, title, links: linkTargets(title) };
	}
	const m = RE.exec(line);
	if (!m) return null;
	return { start: pad(m[1]!), end: m[3] ? pad(m[3]) : undefined, endDate: m[2], title: m[4]!.trim(), links: linkTargets(m[4]!) };
}

export function scheduleLine(s: { start: string; end?: string; endDate?: string; title: string }, date: string): string {
	const title = s.title.replace(/[\r\n]+/g, ' ').trim();
	if (!s.end) return `- ${pad(s.start)} ${title}`;
	const end = s.endDate && s.endDate !== date ? `${s.endDate} ${pad(s.end)}` : pad(s.end);
	return `- ${pad(s.start)} - ${end} ${title}`;
}

/** 这条日程在某天出现吗：写在那天，或者跨天覆盖到那天 */
export function scheduleCovers(s: Pick<Schedule, 'date' | 'endDate'>, day: string): boolean {
	return day === s.date || (!!s.endDate && s.date < day && day <= s.endDate);
}

/** 新建日程的默认时间：下一个整点，时长 1 小时（期间与日程.md 第三节） */
export function defaultTimes(now: Date = new Date()): { start: string; end: string } {
	const h = Math.min(now.getHours() + 1, 23);
	const e = Math.min(h + 1, 23);
	return { start: `${String(h).padStart(2, '0')}:00`, end: `${String(e).padStart(2, '0')}:${h === 23 ? '59' : '00'}` };
}

/** 改一条同一天日程的起止（时间轴上拖上下边）；不是日程行就返回 null */
export function setScheduleTimes(line: string, date: string, start: string, end: string): string | null {
	const p = parseScheduleLine(line);
	if (!p) return null;
	if (calendarFields(line).start) return calendarClock(line, start, end);
	return scheduleLine({ ...p, start, end }, date);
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
export function movedSchedule(s: Pick<Schedule, 'date' | 'start' | 'end' | 'endDate' | 'title'>, date: string, time?: string | null): { line: string; start: string; end?: string; endDate?: string } {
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
	return { line: scheduleLine({ start, end, endDate, title: s.title }, date), start, end, endDate };
}

/** 一条日程多少分钟：没写结束按 1 小时算（和周视图占比条同一个规则）；跨天的按起止实际相隔算 */
export function scheduleMinutes(s: Pick<Schedule, 'date' | 'start' | 'end' | 'endDate'>): number {
	if (!s.end) return 60;
	return Math.max(0, dayDiff(s.date, s.endDate ?? s.date) * 1440 + toMin(s.end) - toMin(s.start));
}
