// Full Calendar 文件转换规则；YAML 解码和库 IO 留在 data/importers。
import { addDays, weekday } from './dates';
import { calendarDate, calendarFields, calendarLastDay, calendarTime } from './calendarFields';
import { frontmatterEnd, parseFileTasks, splitLines } from './note';
import { parseScheduleLine, scheduleLine } from './schedule';
import { linkTargets } from './task';
import { spanTag } from './spans';
import { tagsOf } from './category';

export interface CalendarEntry {
	kind: 'schedule' | 'task' | 'span';
	date: string;
	endDate?: string;
	title: string;
	source: string;
	line: string;
	start?: string;
	end?: string;
	rule?: string;
	marker: string;
}
export type CalendarNote = 'split-weekdays' | 'scan-start' | 'invalid-end';
export interface CalendarConversion { entries: CalendarEntry[]; notes: CalendarNote[] }
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
const present = (v: unknown) => v !== undefined && v !== null && v !== '';

export function fullCalendarEvent(fm: Record<string, unknown>, source: string, body: string, anchor: string): CalendarConversion {
	const notes: CalendarNote[] = [];
	const entries: CalendarEntry[] = [];
	const result = { entries, notes };
	if (fm.type && fm.type !== 'single' && fm.type !== 'recurring') return result;
	const name = oneLine(typeof fm.title === 'string' ? fm.title : source.split('/').pop()!.replace(/\.md$/, ''));
	if (!name) return result;
	const link = source.replace(/\.md$/, '');
	const title = body.trim() && !linkTargets(name).includes(link) ? `${name} [[${link}]]` : name;
	const allDay = fm.allDay === true;
	if (present(fm.allDay) && typeof fm.allDay !== 'boolean') return result;
	const start = allDay ? undefined : calendarTime(fm.startTime), end = allDay ? undefined : calendarTime(fm.endTime);
	if (!allDay && ((present(fm.startTime) && !start) || (present(fm.endTime) && !end) || (end && !start) || (fm.allDay === false && !start))) return result;
	const completed = fm.completed === true || !!calendarDate(fm.completed);
	const add = (kind: CalendarEntry['kind'], date: string, rule?: string, endDate?: string, slot = 'single') => {
		const marker = `<!-- lexdays-fc:${encodeURIComponent(source)}:${slot} -->`;
		const clock = start ? `${start}${end ? ` - ${endDate && endDate !== date ? endDate + ' ' : ''}${end}` : ''} ` : '';
		const line = kind === 'span' ? '' : kind === 'schedule' && !completed
			? scheduleLine({ start: start!, end, endDate, title }, date)
			: `- [${completed ? 'x' : ' '}] ${clock}${title}${rule ? ` 🔁 ${rule}` : ''}${completed && calendarDate(fm.completed) ? ` ✅ ${calendarDate(fm.completed)!}` : ''}`;
		entries.push({ kind, date, endDate, title, source, line: line ? `${line} ${marker}` : '', start, end, rule, marker });
	};
	if (fm.type === 'recurring') {
		const startRecur = calendarDate(fm.startRecur), endRecur = calendarDate(fm.endRecur);
		if ((present(fm.startRecur) && !startRecur) || (present(fm.endRecur) && !endRecur) || !calendarDate(anchor)) return result;
		const raw = fm.daysOfWeek ?? [0, 1, 2, 3, 4, 5, 6];
		if (!Array.isArray(raw) || !raw.length) return result;
		const days = [...new Set(raw.map((v: unknown) => typeof v === 'number' ? v : typeof v === 'string' && /^[0-6]$/.test(v) ? Number(v) : typeof v === 'string' ? 'UMTWRFS'.indexOf(v) : -1))].sort();
		if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return result;
		const first = startRecur ?? anchor;
		// FullCalendar endRecur 与 endDate 一样 exclusive；LexDays until 为含末日。
		const suffix = endRecur ? ` until ${addDays(endRecur, -1)}` : '';
		const rule = days.length === 7 ? 'every day' : days.join() === '1,2,3,4,5' ? 'every weekday' : undefined;
		if (!rule && days.length > 1) notes.push('split-weekdays');
		if (!startRecur) notes.push('scan-start');
		for (const day of rule ? [null] : days) {
			let date = first;
			while (day === null ? !days.includes(weekday(date)) : weekday(date) !== day) date = addDays(date, 1);
			if (endRecur && date >= endRecur) continue;
			add('task', date, (rule ?? 'every week') + suffix, undefined, day === null ? 'repeat' : `weekday-${day}`);
		}
		return result;
	}
	const date = calendarDate(fm.date), endDate = calendarDate(fm.endDate);
	if (!date || (present(fm.endDate) && !endDate)) return result;
	if (start) {
		if (endDate && endDate < date || end && (!endDate || endDate === date) && end <= start) return result;
		add('schedule', date, undefined, endDate);
	} else {
		const last = calendarLastDay(date, endDate);
		if (endDate && endDate <= date) notes.push('invalid-end');
		if (last > date) {
			add('span', date, undefined, last);
			// Span 标准是 tags，备注双链以开始日的一条待办保留，不能塞进标签。
			if (body.trim()) add('task', date, undefined, undefined, 'notes');
		} else add('task', date);
	}
	return result;
}

/** YAML 分界按整行判断，正文中的 --- 不会截断备注。 */
export function calendarFrontmatter(content: string): { yaml: string; body: string } | null {
	const { lines } = splitLines(content.replace(/^\uFEFF/, ''));
	const end = frontmatterEnd(lines);
	return end ? { yaml: lines.slice(1, end - 1).join('\n'), body: lines.slice(end).join('\n') } : null;
}

const normalized = (text: string) => text.replace(/<!--[\s\S]*?-->/g, '').replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1').replace(/\s+/g, ' ').trim();
function identityTitle(text: string, source: string): string {
	const title = calendarFields(text).clean.replace(/^\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?\s+/, '')
		.replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (raw, target: string) => target === source ? '' : raw);
	return normalized(title);
}
export function calendarSpanTag(entry: CalendarEntry, prefix: string): string {
	return spanTag(prefix, identityTitle(entry.title, entry.source.replace(/\.md$/, '')));
}
export function calendarEntryExists(content: string, entry: CalendarEntry, prefix: string, frontmatterTags?: unknown): boolean {
	if (entry.kind === 'span') return tagsOf(frontmatterTags).includes(calendarSpanTag(entry, prefix));
	if (content.includes(entry.marker)) return true;
	const source = entry.source.replace(/\.md$/, '');
	const title = identityTitle(entry.title, source);
	const tasks = new Map(parseFileTasks(content).map((t) => [t.line, t]));
	let fence = false;
	const { lines } = splitLines(content);
	for (let i = frontmatterEnd(lines); i < lines.length; i++) {
		const raw = lines[i]!;
		if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
		if (fence) continue;
		const task = tasks.get(i), schedule = parseScheduleLine(raw);
		if (!task && !schedule) continue;
		const time = task?.time ?? schedule?.start;
		if (linkTargets(raw).includes(source)) return true;
		if (time !== entry.start || (task?.end ?? schedule?.end) !== entry.end) continue;
		const shown = task?.description ?? schedule?.title ?? '';
		if (identityTitle(shown, source) === title && task?.repeat === entry.rule) return true;
	}
	return false;
}
