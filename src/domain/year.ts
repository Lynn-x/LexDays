import { addDays, daysInMonth, diffDays, toDate, ymd, type Ymd } from './dates';
import type { Category } from './category';
import type { Tone } from './colors';
import { stripInlineMarkdown } from './markdown';
import type { StickerKind } from './mood';
import type { StatsTask } from './project-stats';
import { categoryShare } from './share';
import { isCancelled, isDone } from './task';

export type MoodLevel = 1 | 2 | 3 | 4 | 5;
export type YearMark = 'none' | 'note' | 'word' | 'mood' | 'future';
export interface YearDayInput { hasNote: boolean; hasEntry: boolean; mood?: number; moodWord?: string; summary: string }
export interface YearCell { date: Ymd; day: number; mark: YearMark; level?: MoodLevel; word?: string; summaryFirst: string; today: boolean }
export interface YearMonthRow { month: number; cells: YearCell[] }
export interface YearFigures { noteDays: number; doneTasks: number; minutes: number; spans: number }

export function isLeapYear(year: number): boolean { return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0); }
export function yearBounds(year: number): { from: Ymd; to: Ymd; days: 365 | 366 } {
	return { from: `${year}-01-01`, to: `${year}-12-31`, days: isLeapYear(year) ? 366 : 365 };
}
export function yearCutoff(year: number, today: Ymd): Ymd {
	const { from, to } = yearBounds(year);
	return today < from ? addDays(from, -1) : today > to ? to : today;
}
export function stickerLevel(kind: StickerKind): MoodLevel | undefined {
	const levels: Record<StickerKind, MoodLevel | undefined> = { upset: 1, sad: 2, tired: 2, flat: 3, calm: 4, bright: 4, love: 5, happy: 5, plain: undefined };
	return levels[kind];
}
export function yearMoodGrid(year: number, today: Ymd, dayOf: (date: Ymd) => YearDayInput | undefined, stickerOf: (word: string) => StickerKind | undefined): YearMonthRow[] {
	return Array.from({ length: 12 }, (_, m) => ({ month: m + 1, cells: Array.from({ length: daysInMonth(year, m + 1) }, (_, d): YearCell => {
		const date = `${year}-${String(m + 1).padStart(2, '0')}-${String(d + 1).padStart(2, '0')}`;
		const base = { date, day: d + 1, today: date === today, summaryFirst: '' };
		if (date > today) return { ...base, mark: 'future' };
		const input = dayOf(date);
		if (!input) return { ...base, mark: 'none' };
		const word = input.moodWord?.trim() || undefined;
		const kind = word ? stickerOf(word) : undefined;
		const level = Number.isInteger(input.mood) && input.mood! >= 1 && input.mood! <= 5 ? input.mood as MoodLevel : kind ? stickerLevel(kind) : undefined;
		return { ...base, mark: level ? 'mood' : word ? 'word' : input.hasNote && input.hasEntry ? 'note' : 'none', level, word, summaryFirst: input.summary ? firstSentence(input.summary) : '' };
	}) }));
}

/** Seven-day mean centred on each date. Preserve the two edges of a constant run for interpolation. */
export function moodTrendStops(days: readonly YearCell[]): { position: number; strength: number | null }[] {
	const strengths = days.map((cell, i) => {
		if (cell.mark === 'future') return null;
		let sum = 0, count = 0;
		for (let j = Math.max(0, i - 3); j <= Math.min(days.length - 1, i + 3); j++) {
			const level = days[j]!.level;
			if (level) { sum += level; count++; }
		}
		return count ? Math.round((sum / count - 3) * 50) : null;
	});
	return strengths.flatMap((strength, i) => strength === strengths[i - 1] && strength === strengths[i + 1]
		? [] : [{ position: (i + 0.5) * 100 / days.length, strength }]);
}

const validDate = (date: string | undefined): date is string => !!date && /^\d{4}-\d{2}-\d{2}$/.test(date) && ymd(toDate(date)) === date;
export function doneTasksByMonth(tasks: Iterable<StatsTask>, from: Ymd, to: Ymd): number[] {
	const counts = Array<number>(12).fill(0);
	const months = new Map<Ymd, number>();
	for (const task of tasks) {
		const date = task.done ?? task.date ?? task.noteDate;
		if (isCancelled(task.status) || !isDone(task.status) || !date || date < from || date > to) continue;
		let month = months.get(date);
		if (month === undefined) {
			month = validDate(date) ? Number(date.slice(5, 7)) - 1 : -1;
			months.set(date, month);
		}
		if (month >= 0) counts[month]!++;
	}
	return counts;
}

export interface YearAllocation { minutes: number; category: Category | null; project?: { path: string; name: string; color: Tone } }

/** Duration inside the inclusive date window. Work per item is independent of the number of midnights it crosses. */
export function yearTimedMinutes(from: Ymd, to: Ymd) {
	const dates = new Map<Ymd, number>(), clocks = new Map<string, number>();
	const midnight = (date: Ymd): number => {
		let value = dates.get(date);
		if (value === undefined) {
			value = validDate(date) ? Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8))) / 60000 : NaN;
			dates.set(date, value);
		}
		return value;
	};
	const clock = (text: string): number => {
		let value = clocks.get(text);
		if (value === undefined) {
			value = text === '24:00' ? 1440 : /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(text)
				? Number(text.slice(0, -3)) * 60 + Number(text.slice(-2)) : NaN;
			clocks.set(text, value);
		}
		return value;
	};
	const first = midnight(from), limit = midnight(to) + 1440;
	return (date: Ymd, start: string, end?: string, endDate?: Ymd): number => {
		const day = midnight(date), endDay = endDate === undefined ? day : midnight(endDate);
		const startMinute = clock(start);
		if (startMinute >= 1440 || !Number.isFinite(endDay)) return 0;
		const begin = day + startMinute, stop = end === undefined ? begin + 60 : endDay + clock(end);
		const minutes = Math.min(stop, limit) - Math.max(begin, first);
		return minutes > 0 ? minutes : 0;
	};
}
export interface YearShare { mode: 'category' | 'project' | 'none'; totalMinutes: number; segments: { id: string; name: string; color: Tone; minutes: number; percent: number }[] }
export function yearShare(allocations: readonly YearAllocation[], categories: readonly Category[]): YearShare {
	const ids = new Set(categories.map((c) => c.id));
	const categoryTotals = new Map<string | null, number>();
	let totalMinutes = 0;
	for (const { category, minutes } of allocations) {
		const id = category && ids.has(category.id) ? category.id : null;
		totalMinutes += minutes;
		categoryTotals.set(id, (categoryTotals.get(id) ?? 0) + minutes);
	}
	const categoriesShare = categoryShare(categoryTotals, categories);
	if (categoriesShare.length) return { mode: 'category', totalMinutes, segments: categoriesShare.map((s) => ({ ...s, id: s.id ?? '', name: s.id === null ? '' : s.name })) };
	const projects = new Map<string, YearShare['segments'][number]>();
	for (const { project, minutes } of allocations) {
		const id = project?.path ?? '';
		const segment = projects.get(id) ?? { id, name: project?.name ?? '', color: project?.color ?? 'gray', minutes: 0, percent: 0 };
		segment.minutes += minutes;
		projects.set(id, segment);
	}
	if (![...projects.keys()].some(Boolean)) return { mode: 'none', totalMinutes, segments: [] };
	const other = projects.get('');
	const segments = [...projects.values()].filter((s) => s.id);
	if (other) segments.push(other);
	const raw = segments.map((s) => s.minutes / totalMinutes * 1000), tenths = raw.map(Math.floor);
	const order = raw.map((n, i) => ({ i, remainder: n - tenths[i]! })).sort((a, b) => b.remainder - a.remainder || a.i - b.i);
	const left = 1000 - tenths.reduce((sum, n) => sum + n, 0);
	for (let i = 0; i < left; i++) tenths[order[i]!.i]!++;
	return { mode: 'project', totalMinutes, segments: segments.map((s, i) => ({ ...s, percent: tenths[i]! / 10 })) };
}

/** name 保留分类前缀供取色；界面通过 spanDisplayName 取显示名。 */
export interface YearSpan { name: string; start: Ymd; end: Ymd; days: number }
const spanOrder = (a: YearSpan, b: YearSpan) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name);
export function yearSpans(runs: readonly { name: string; start: Ymd; end: Ymd }[], from: Ymd, to: Ymd): YearSpan[] {
	if (from > to) return [];
	return runs.filter((r) => validDate(r.start) && validDate(r.end) && r.end >= r.start && r.start <= to && r.end >= from)
		.map((r) => ({ ...r, days: diffDays(r.start, r.end) + 1 })).sort(spanOrder);
}
export function capSpans(spans: readonly YearSpan[], max: number): { shown: YearSpan[]; more: number } {
	const limit = Math.max(0, Math.floor(max));
	const shown = [...spans].sort((a, b) => b.days - a.days || spanOrder(a, b)).slice(0, limit).sort(spanOrder);
	return { shown, more: spans.length - shown.length };
}
export type HabitDay = 'on' | 'off' | 'out' | 'future';
export interface YearHabitRow { months: { days: HabitDay[]; on: number; active: number; percent: number }[]; count: number }
export function yearHabitRow(grid: readonly YearMonthRow[], today: Ymd, habit: { start?: Ymd; end?: Ymd }, checked: (date: Ymd) => boolean): YearHabitRow {
	const months = grid.map((m) => {
		const days = m.cells.map(({ date }): HabitDay => {
			if ((habit.start && date < habit.start) || (habit.end && date > habit.end)) return 'out';
			return date > today ? 'future' : checked(date) ? 'on' : 'off';
		});
		const on = days.filter((d) => d === 'on').length;
		const active = days.filter((d) => d === 'on' || d === 'off').length;
		return { days, on, active, percent: active ? Math.round(on / active * 100) : 0 };
	});
	return { months, count: months.reduce((sum, m) => sum + m.on, 0) };
}
export function firstSentence(text: string, max = 60): string {
	const plain = stripInlineMarkdown(text).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
	const stop = /[。！？!?]|\.(?=\s|$)/.exec(plain);
	const sentence = stop ? plain.slice(0, stop.index + 1) : plain;
	const chars = [...sentence];
	if (chars.length <= max) return sentence;
	const limit = Math.max(0, Math.floor(max));
	let clipped = chars.slice(0, limit).join('').trimEnd();
	if (/[A-Za-z]/.test(chars[limit - 1] ?? '') && /[A-Za-z]/.test(chars[limit] ?? '')) {
		const space = clipped.lastIndexOf(' ');
		if (space > 0) clipped = clipped.slice(0, space);
	}
	return clipped + '…';
}

// 代码、链接、注释、转义整块跳过，里面的句号不算句末
const SKIP_RE = /(`+)[\s\S]*?\1|!?\[\[[^\]]*\]\]|!?\[[^\]]*\]\([^)]*\)|<!--[\s\S]*?-->|\\./y;
const STOP_RE = /[。！？!?]|\.(?=\s|$)/y;

const DELIM_RE = /\*{1,3}|_{1,3}|~~|==/y;

/** 截下来的一句里还没收尾的格式符号，按后开先关的顺序补上收尾（「**第一句。第二句**」→「**第一句。**」） */
function closeOpenMarks(text: string): string {
	const stack: string[] = [];
	for (let i = 0; i < text.length;) {
		SKIP_RE.lastIndex = i;
		const skip = SKIP_RE.exec(text);
		if (skip) { i += skip[0].length; continue; }
		DELIM_RE.lastIndex = i;
		const d = DELIM_RE.exec(text);
		if (!d) { i++; continue; }
		const run = d[0];
		const prev = text[i - 1] ?? ' ';
		const next = text[i + run.length] ?? ' ';
		i += run.length;
		const top = stack[stack.length - 1];
		if (top === run) { stack.pop(); continue; }
		// ***：同时收掉里外两层（* 和 **）
		if (run === '***' && stack.length >= 2 && [stack.at(-1), stack.at(-2)].sort().join() === '*,**') { stack.length -= 2; continue; }
		// 只有能开头的才算：后面紧跟文字；_ 不在单词中间（foo_bar）
		if (/\s/.test(next) || (run[0] === '_' && /[\p{L}\p{N}]/u.test(prev))) continue;
		stack.push(run);
	}
	return stack.length ? text.trimEnd() + stack.reverse().join('') : text;
}

/** 第一句的 Markdown 原文（交给界面按格式画）：句末后面紧跟的收尾符号（「一束花。 **」的 **）一并带上；
 * 格式跨到后面句子的，在截断处补上收尾，不露出半截符号 */
export function sourceSentence(text: string): string {
	const src = text.replace(/\s+/g, ' ').trim();
	let cut = src.length;
	for (let i = 0; i < src.length;) {
		SKIP_RE.lastIndex = i;
		const skip = SKIP_RE.exec(src);
		if (skip) { i += skip[0].length; continue; }
		STOP_RE.lastIndex = i;
		if (STOP_RE.exec(src)) { cut = i + 1; break; }
		i++;
	}
	let out = src.slice(0, cut);
	const plainPart = out.replace(new RegExp(SKIP_RE.source, 'g'), '');
	const tail = /^\s*(\*{1,3}|_{1,3}|~~|==)/.exec(src.slice(cut));
	if (tail) {
		const mark = tail[1]!;
		const count = plainPart.split(mark).length - 1;
		if (count % 2 === 1) out += tail[0];
	}
	return closeOpenMarks(out.trim());
}

/** Masks non-content without letting headings inside code/comments become sections. */
function summaryLines(content: string): string[] {
	let yaml = false, fence = '', fenceSize = 0, comment = '', html = '';
	return content.replace(/^\uFEFF/, '').split(/\r?\n/).map((line, i) => {
		if (i === 0 && line.trim() === '---') { yaml = true; return ''; }
		if (yaml) { if (/^(?:---|\.\.\.)\s*$/.test(line)) yaml = false; return ''; }
		if (html) { if (new RegExp(`</${html}\\s*>`, 'i').test(line)) html = ''; return ''; }
		if (!comment) {
			const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
			if (match) {
				if (!fence) { fence = match[1]![0]!; fenceSize = match[1]!.length; }
				else if (match[1]![0] === fence && match[1]!.length >= fenceSize && !line.slice(match[0].length).trim()) fence = '';
				return '';
			}
		}
		if (fence) return '';
		if (/^(?: {4}|\t)\S/.test(line)) return '';
		let visible = '';
		for (let pos = 0; pos < line.length;) {
			if (comment) { const end = line.indexOf(comment, pos); if (end < 0) break; pos = end + comment.length; comment = ''; }
			else if (line.startsWith('<!--', pos)) { comment = '-->'; pos += 4; }
			else if (line.startsWith('%%', pos)) { comment = '%%'; pos += 2; }
			else visible += line[pos++];
		}
		const block = /^\s*<(div|table|pre|script|style|details|section|article|blockquote)\b/i.exec(visible)?.[1];
		if (block) { if (!new RegExp(`</${block}\\s*>`, 'i').test(visible)) html = block; return ''; }
		return visible;
	});
}
export function monthSummarySentence(content: string, headings: readonly string[]): string {
	const lines = summaryLines(content);
	for (const candidate of headings) {
		const title = candidate.replace(/^\s*#+\s*/, '').trim().toLowerCase();
		if (!title) continue;
		const start = lines.findIndex((line) => { const h = /^\s{0,3}(#{2,6})\s+(.+?)\s*#*\s*$/.exec(line); return h?.[2]?.toLowerCase() === title; });
		if (start < 0) continue;
		const level = /^\s*(#+)/.exec(lines[start]!)![1]!.length;
		const paragraph: string[] = [];
		for (const line of lines.slice(start + 1)) {
			const heading = /^\s{0,3}(#{1,6})\s+/.exec(line);
			if (heading && heading[1]!.length <= level) break;
			if (heading) { if (paragraph.length) break; continue; }
			if (/^\s*(?:[-*_]\s*){3,}$/.test(line) || /^\s*</.test(line)) { if (paragraph.length) break; continue; }
			const text = line.replace(/^\s*(?:>\s*)+/, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s*/, '').trim();
			if (!text || /^(?:[-*_]\s*){3,}$/.test(text) || /^<[^>]+>\s*$/.test(text)) { if (paragraph.length) break; continue; }
			if (/^#{1,6}\s/.test(text)) continue;
			paragraph.push(text);
		}
		return sourceSentence(paragraph.join(' '));
	}
	return '';
}
