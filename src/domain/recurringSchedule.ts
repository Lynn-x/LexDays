import { addDays, addMonths, diffDays, weekday } from './dates';
import { frontmatterEnd, splitLines } from './note';
import { parseRepeat, validDate } from './repeat';
import { parseScheduleLine, scheduleLine, type Schedule } from './schedule';
import { locateLine } from './task';

export type ScheduleScope = 'once' | 'following';
export type ScheduleFields = Pick<Schedule, 'start' | 'end' | 'endDate' | 'title'>;
const skipLine = /^[ \t]+- ❌ (\d{4}-\d{2}-\d{2})[ \t]*$/;
const ruleLine = /^(- \d{1,2}:\d{2} .+) 🔁 (.+?) 📅 (\d{4}-\d{2}-\d{2})[ \t]*$/;

export function withUntil(rule: string, until?: string): string {
	return rule.replace(/ until \d{4}-\d{2}-\d{2}$/i, '') + (until ? ` until ${until}` : '');
}

/** Seek from the original anchor, so a short February never shifts later months. */
export function* occurrences(rule: string, anchor: string, from: string, to: string, skips: ReadonlySet<string>): Generator<string, void> {
	const r = parseRepeat(rule);
	if (!r || !validDate(anchor)) return;
	const first = from > anchor ? from : anchor;
	const last = r.until && r.until < to ? r.until : to;
	if (first > last) return;
	const monthly = r.unit === 'month' || r.unit === 'year';
	const step = r.every * (r.unit === 'week' ? 7 : r.unit === 'year' ? 12 : 1);
	const distance = monthly
		? (Number(first.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12 + Number(first.slice(5, 7)) - Number(anchor.slice(5, 7))
		: diffDays(anchor, first);
	const advance = monthly ? addMonths : addDays;
	for (let i = Math.floor(distance / step); ; i++) {
		const date = advance(anchor, i * step);
		if (date.length !== 10 || date > last) return;
		if (date < first || skips.has(date)) continue;
		if (r.unit === 'weekday' && [0, 6].includes(weekday(date))) continue;
		yield date;
	}
}

export interface RecurringSchedule {
	schedule: Schedule;
	rule: string;
	skips: Set<string>;
}

export function parseRecurringSchedules(content: string, path: string): RecurringSchedule[] {
	const { lines } = splitLines(content);
	const result: RecurringSchedule[] = [];
	let current: RecurringSchedule | undefined;
	let fence = '';
	const start = lines[0]?.trim() === '---' ? frontmatterEnd(lines) || lines.length : 0;
	let commentEnd = '';
	for (let line = start; line < lines.length; line++) {
		const raw = lines[line]!;
		if (commentEnd) { if (raw.includes(commentEnd)) commentEnd = ''; continue; }
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
		if (marker && !fence) { fence = marker; current = undefined; continue; }
		if (fence) { if (raw.trim().startsWith(fence) && /^([`]+|~+)$/.test(raw.trim())) fence = ''; continue; }
		const trimmed = raw.trimStart();
		if (trimmed.startsWith('%%') || trimmed.startsWith('<!--')) {
			const close = trimmed.startsWith('%%') ? '%%' : '-->';
			if (!trimmed.slice(2).includes(close)) commentEnd = close;
			current = undefined;
			continue;
		}
		if (/^[ \t]/.test(raw)) {
			const skip = skipLine.exec(raw)?.[1];
			if (skip && validDate(skip)) current?.skips.add(skip);
			continue;
		}
		current = undefined;
		const m = ruleLine.exec(raw);
		if (!m || !validDate(m[3]!) || !parseRepeat(m[2]!)) continue;
		const fields = parseScheduleLine(m[1]!);
		if (!fields || (fields.endDate && (!validDate(fields.endDate) || fields.endDate < m[3]!))) continue;
		current = { schedule: { ...fields, date: m[3]!, path, line, raw }, rule: m[2]!, skips: new Set() };
		result.push(current);
	}
	return result;
}

export function* instances(row: RecurringSchedule, from: string, to: string): Generator<Schedule, void> {
	const s = row.schedule;
	const durationDays = s.endDate ? diffDays(s.date, s.endDate) : 0;
	const earliest = durationDays && from > s.date ? addDays(from, -durationDays) : from;
	for (const date of occurrences(row.rule, s.date, earliest, to, row.skips)) {
		yield { ...s, date, endDate: s.endDate ? addDays(date, durationDays) : undefined,
			series: { path: s.path!, line: s.line, date, anchor: s.date, rule: row.rule } };
	}
}

export function recurringLine(fields: ScheduleFields, date: string, rule: string): string {
	return `${scheduleLine(fields, date)} 🔁 ${rule} 📅 ${date}`;
}

export function withSeriesTitle(raw: string, title: string): string | null {
	const match = ruleLine.exec(raw);
	if (!match) return null;
	const fields = parseScheduleLine(match[1]!);
	return fields ? recurringLine({ ...fields, title }, match[3]!, match[2]!) : null;
}

export function appendRule(content: string, line: string, path: string): string | null {
	const { lines, eol } = splitLines(content);
	const separated = !content || content.endsWith('\n');
	const at = separated ? lines.length - 1 : lines.length;
	const result = content + (separated ? '' : eol) + line + eol;
	// A dangling code fence or comment must not swallow the new event.
	return parseRecurringSchedules(result, path).some((row) => row.schedule.line === at) ? result : null;
}

/** Check the live rule and the occurrence before changing anything. Other Markdown is retained. */
export function changeOccurrence(content: string, s: Schedule, scope: ScheduleScope,
	next?: { date: string; fields: ScheduleFields; rule: string }): string | null {
	const series = s.series;
	if (!series) return null;
	const { lines, eol } = splitLines(content);
	const at = locateLine(lines, s.line, s.raw);
	const row = parseRecurringSchedules(content, series.path).find((r) => r.schedule.line === at);
	if (!row || occurrences(row.rule, series.anchor, s.date, s.date, row.skips).next().done) return null;
	if (scope === 'once') {
		lines.splice(at + 1, 0, `\t- ❌ ${s.date}`);
		return lines.join(eol);
	}
	const first = occurrences(row.rule, series.anchor, series.anchor, s.date, new Set()).next().value;
	const before = first !== s.date;
	const pastRule = recurringLine(row.schedule, series.anchor, withUntil(row.rule, addDays(s.date, -1)));
	const replacement = next ? recurringLine(next.fields, next.date, next.rule) : undefined;
	if (!before && next?.date === s.date && replacement) {
		lines[at] = replacement;
		return lines.join(eol);
	}
	const past: string[] = [], future: string[] = [];
	let end = at + 1;
	for (; end < lines.length && /^[ \t]/.test(lines[end]!); end++) {
		const child = lines[end]!;
		const skip = skipLine.exec(child)?.[1];
		if (!skip || !validDate(skip) || (before && skip < s.date)) past.push(child);
		else if (next && skip >= s.date) future.push(child.replace(skip, addDays(skip, diffDays(s.date, next.date))));
	}
	const block = before ? [pastRule, ...past] : [];
	if (replacement) block.push(replacement);
	if (!before) block.push(...past);
	block.push(...future);
	lines.splice(at, end - at, ...block);
	return lines.join(eol);
}
