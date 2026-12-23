import { addDays, addMonths, diffDays, weekday } from './dates';
import { dailySchedules, scanBody, splitLines } from './note';
import { locateSourceRow, type SourceSnapshot } from './focus';
import { parseRepeat, validDate } from './repeat';
import { parseScheduleLine, scheduleLine, type Schedule, type ScheduleFields } from './schedule';
import { splitSuffix } from './task';

export type ScheduleScope = 'once' | 'following';
export type { ScheduleFields };
const skipLine = /^[ \t]+- ❌ (\d{4}-\d{2}-\d{2})[ \t]*$/;
const ruleLine = /^(- \d{1,2}:\d{2} .+) 🔁 (.+?) 📅 (\d{4}-\d{2}-\d{2})([ \t]*)$/;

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
	/** 专注核对到最后一次实际采纳的跳过行。删除仍逐行按 skipLines 处理。 */
	schedule: Schedule & { lastSkipLine?: number };
	rule: string;
	skips: Set<string>;
	/** 规则及其有效缩进行的结束位置（不含）。 */
	endLine: number;
	/** 按原行保留归属和原文，不能用已去重的日期集合决定删哪几行。 */
	skipLines: Map<number, { raw: string; date: string }>;
}

// 兼容旧规则把注释写在 🔁 前的格式。尾部注释内的日期或重复符号不属于规则。
function readRule(raw: string) {
	const { base, suffix = '' } = splitSuffix(raw);
	const match = ruleLine.exec(base);
	if (!match || !validDate(match[3]!) || !parseRepeat(match[2]!)) return null;
	const fields = parseScheduleLine(match[1]! + suffix);
	if (!fields || (fields.endDate && (!validDate(fields.endDate) || fields.endDate < match[3]!))) return null;
	return { fields, date: match[3]!, rule: match[2]! };
}

export function parseRecurringSchedules(content: string, path: string): RecurringSchedule[] {
	const { lines } = splitLines(content);
	const result: RecurringSchedule[] = [];
	let current: RecurringSchedule | undefined;
	for (const [line, raw] of scanBody(lines).rows.entries()) {
		if (raw === undefined) { current = undefined; continue; }
		if (/^[ \t]/.test(raw)) {
			if (!current) continue;
			current.endLine = line + 1;
			const skip = skipLine.exec(raw)?.[1];
			if (skip && validDate(skip)) {
				current.skips.add(skip);
				current.skipLines.set(line, { raw, date: skip });
				current.schedule.lastSkipLine = line;
			}
			continue;
		}
		current = undefined;
		const parsed = readRule(raw);
		if (!parsed) continue;
		current = { schedule: { ...parsed.fields, date: parsed.date, path, line, raw }, rule: parsed.rule,
			skips: new Set(), skipLines: new Map(), endLine: line + 1 };
		result.push(current);
	}
	return result;
}

export function* instances(row: RecurringSchedule, from: string, to: string): Generator<Schedule, void> {
	const s = row.schedule;
	const durationDays = s.endDate ? diffDays(s.date, s.endDate) : 0;
	const earliest = durationDays && from > s.date ? addDays(from, -durationDays) : from;
	for (const date of occurrences(row.rule, s.date, earliest, to, row.skips)) {
		// 旧规则可能带原行的注释、块标识或实测，实例只继承排期。
		yield { ...s, suffix: undefined, actualRanges: undefined, date, endDate: s.endDate ? addDays(date, durationDays) : undefined,
			series: { path: s.path!, line: s.line, date, anchor: s.date, rule: row.rule } };
	}
}

export function recurringLine(fields: ScheduleFields, date: string, rule: string): string {
	return formatRule({ ...fields, actualRanges: undefined, suffix: undefined }, date, rule);
}

/** 仅原地编辑既有规则时保留它自己的行尾。 */
function formatRule(fields: ScheduleFields, date: string, rule: string): string {
	return `${scheduleLine({ ...fields, suffix: undefined }, date)} 🔁 ${rule} 📅 ${date}${fields.suffix ?? ''}`;
}

export function withSeriesTitle(raw: string, title: string): string | null {
	const parsed = readRule(raw);
	return parsed ? formatRule({ ...parsed.fields, title }, parsed.date, parsed.rule) : null;
}

export function withSeriesRule(raw: string, rule: string): string | null {
	const { base, suffix = '' } = splitSuffix(raw);
	const match = ruleLine.exec(base);
	if (!match || !parseRepeat(rule)) return null;
	const original = splitSuffix(match[1]! + suffix);
	return original.base + ' 🔁 ' + rule + ' 📅 ' + match[3] + match[4] + (original.suffix ?? '');
}

function samePlan(s: Schedule, plan: Schedule): boolean {
	return plan.date === s.date
		&& plan.title === s.title && plan.start === s.start && plan.end === s.end
		&& (plan.endDate ?? plan.date) === (s.endDate ?? s.date);
}

export function retainsOriginal(s: Schedule): boolean {
	return !s.series && !!(s.actualRanges?.length || s.suffix);
}

/** 原行必须仍在原位置，且没有第二条能关联同一规则的日程。 */
function uniqueOriginal(s: Schedule, originals: Iterable<Schedule[]>): boolean {
	let found = false;
	for (const list of originals) for (const other of list) {
		if (!retainsOriginal(other) || !samePlan(s, other)) continue;
		if (found || other.line !== s.line || other.path !== s.path || other.raw !== s.raw) return false;
		found = true;
	}
	return found;
}

/** 菜单只认当时那一行，不在别处按文本找替身。带实测或尾缀的原行留在日记。 */
export function prepareScheduleRepeat(content: string, heading: string, path: string, noteDate: string, s: Schedule): string | null {
	const rows = dailySchedules(content, heading, path, noteDate);
	if (retainsOriginal(s)) return uniqueOriginal(s, [rows]) ? content : null;
	if (!rows.some((r) => r.line === s.line && r.raw === s.raw && r.date === s.date)) return null;
	return removeScheduleRows(content, s.line);
}

/** 偶数位是原文，奇数位是该行自己的换行符，保留相邻正文的混合换行。 */
function removeScheduleRows(content: string, at: number, skips?: RecurringSchedule['skipLines']): string {
	return content.split(/(\r?\n)/).filter((_, i) => {
		const line = Math.floor(i / 2);
		return line !== at && !skips?.has(line);
	}).join('');
}

/** 只替换 [start, end) 的正文，最后一行的换行符留在原处。 */
function replaceRows(content: string, start: number, end: number, replacement: string): string {
	const parts = content.split(/(\r?\n)/);
	parts.splice(start * 2, (end - start) * 2 - 1, replacement);
	return parts.join('');
}

function updateRule(content: string, row: RecurringSchedule, rule: string): string | null {
	const updated = withSeriesRule(row.schedule.raw, rule);
	return updated && replaceRows(content, row.schedule.line, row.schedule.line + 1, updated);
}

/** 只关联跳过首日且排期和完整标题都一致的规则。原行或规则有歧义时返回 null，拒绝猜配。 */
export function retainedRule(rows: readonly RecurringSchedule[], s: Schedule, originals?: Iterable<Schedule[]>): RecurringSchedule | null | undefined {
	if (!retainsOriginal(s)) return;
	if (originals && !uniqueOriginal(s, originals)) return null;
	const matches = rows.filter(({ schedule, skips }) => skips.has(s.date) && samePlan(s, schedule));
	return matches.length > 1 ? null : matches[0];
}

/** 首日在日记里独立存在，不是规则投影。改频保留跳过日期，停用只移除规则及所属的跳过记录。 */
export function setRetainedRule(content: string, path: string, s: Schedule, expected: RecurringSchedule | undefined, rule: string | null): string | null {
	const row = retainedRule(parseRecurringSchedules(content, path), s);
	if (row === null) return null;
	if (!expected && !row) return rule ? appendRule(content, recurringLine(s, s.date, rule), path, s.date) : content;
	if (!expected || !row || row.schedule.path !== expected.schedule.path || row.schedule.line !== expected.schedule.line
		|| row.schedule.raw !== expected.schedule.raw || row.skipLines.size !== expected.skipLines.size) return null;
	for (const [line, skip] of row.skipLines) if (expected.skipLines.get(line)?.raw !== skip.raw) return null;
	return rule ? updateRule(content, row, rule) : removeScheduleRows(content, row.schedule.line, row.skipLines);
}

export function appendRule(content: string, line: string, path: string, skipDate?: string): string | null {
	const { lines, eol } = splitLines(content);
	const separated = !content || content.endsWith('\n');
	const at = separated ? lines.length - 1 : lines.length;
	const result = content + (separated ? '' : eol) + line + eol + (skipDate ? `\t- ❌ ${skipDate}${eol}` : '');
	// A dangling code fence or comment must not swallow the new event.
	return parseRecurringSchedules(result, path).some((row) => row.schedule.line === at) ? result : null;
}

/** Check the live rule and the occurrence before changing anything. Other Markdown is retained. */
export function changeOccurrence(content: string, s: Schedule, scope: ScheduleScope | 'repeat',
	next?: { date: string; fields: ScheduleFields; rule: string }, start?: SourceSnapshot): string | null {
	const series = s.series;
	if (!series) return null;
	const { lines, eol } = splitLines(content);
	const rows = parseRecurringSchedules(content, series.path);
	const matches = rows.filter((r) => r.schedule.raw === s.raw);
	const at = start ? locateSourceRow(lines, rows.map((r) => r.schedule), start)
		: scope !== 'repeat' && matches.length === 1 ? matches[0]!.schedule.line : s.line;
	const row = rows.find((r) => r.schedule.line === at);
	if (!row || row.schedule.raw !== s.raw || occurrences(row.rule, series.anchor, s.date, s.date, row.skips).next().done) return null;
	if (scope === 'repeat' && (!next || withUntil(next.rule) === withUntil(series.rule))) {
		return updateRule(content, row, next?.rule ?? withUntil(series.rule, s.date));
	}
	if (scope === 'once') {
		return replaceRows(content, at, at + 1, s.raw + eol + `\t- ❌ ${s.date}`);
	}
	const first = occurrences(row.rule, series.anchor, series.anchor, s.date, new Set()).next().value;
	const before = first !== s.date;
	if (!before && !next) return removeScheduleRows(content, at, row.skipLines);
	const pastRule = formatRule(row.schedule, series.anchor, withUntil(row.rule, addDays(s.date, -1)));
	const replacement = next && (before ? recurringLine(next.fields, next.date, next.rule)
		: formatRule({ ...next.fields, suffix: row.schedule.suffix }, next.date, next.rule));
	if (!before && next?.date === s.date && replacement) {
		return replaceRows(content, at, at + 1, replacement);
	}
	const past: string[] = [], future: string[] = [];
	for (let i = at + 1; i < row.endLine; i++) {
		const child = lines[i]!;
		const skip = row.skipLines.get(i)?.date;
		if (!skip || (before && skip < s.date)) past.push(child);
		else if (next && skip >= s.date) future.push(child.replace(skip, addDays(skip, diffDays(s.date, next.date))));
	}
	const block = before ? [pastRule, ...past] : [];
	if (replacement) block.push(replacement);
	if (!before) block.push(...past);
	block.push(...future);
	return replaceRows(content, at, row.endLine, block.join(eol));
}
