import { TFile } from 'obsidian';
import { readForDisplay } from '../data/periodicNotes';
import type LexDaysPlugin from '../main';
import type { DayInfo } from '../data/index';
import { habitFolders, listHabits } from '../data/habits';
import { projectCategory, parseSpanTag, withSpanCategory, categoryTone } from '../domain/category';
import { addDays, todayYmd, type Ymd } from '../domain/dates';
import { moodSticker } from '../domain/mood';
import type { StatsTask } from '../domain/project-stats';
import { isCancelled } from '../domain/task';
import { effectiveRanges } from '../domain/schedule';
import { capSpans, doneTasksByMonth, monthSummarySentence, moodTrendStops, yearTimedMinutes, yearBounds, yearCutoff, yearHabitRow, yearMoodGrid, yearShare, yearSpans,
	type YearFigures, type YearMonthRow, type YearShare, type YearSpan, type YearHabitRow, type YearAllocation } from '../domain/year';
import { displayCategoryName, getLang, MONTHLY_SUMMARY_FALLBACKS, t } from '../i18n';

const MONTH_HIGHLIGHT_LIMIT = 2;
export const YEAR_EXPORT_MAX_HABITS = 10;
export { MONTHLY_SUMMARY_FALLBACKS };
export interface YearHabit extends YearHabitRow { name: string; path: string; tags: string[] }
export interface YearModel {
	year: number; from: Ymd; to: Ymd; cutoff: Ymd; today: Ymd; isCurrent: boolean;
	figures: YearFigures; share: YearShare; months: (YearMonthRow & { anchor: Ymd; current: boolean; noteDays: number; doneTasks: number; highlights: YearSpan[] })[]; habits: YearHabit[]; spans: YearSpan[];
	days: YearMonthRow['cells']; moodStops: ReturnType<typeof moodTrendStops>;
	dailyPath: (date: Ymd) => string | undefined;
}
const caches = new WeakMap<LexDaysPlugin, Map<string, YearModel>>();

/** Index traversals are once per model; interval differences avoid a task scan per day. */
export function yearModel(plugin: LexDaysPlugin, anchor: Ymd): YearModel {
	const idx = plugin.index, s = plugin.settings, today = todayYmd(), year = Number(anchor.slice(0, 4));
	const key = `${idx.version}|${year}|${today}|${s.weekStart}|${plugin.projects.version}|${idx.sandboxed}|${getLang()}|${JSON.stringify(habitFolders(s))}|${s.spanPrefix}|${JSON.stringify(s.categories)}`;
	const cache = caches.get(plugin) ?? new Map<string, YearModel>();
	caches.set(plugin, cache);
	const previous = cache.get(key);
	if (previous) { cache.delete(key); cache.set(key, previous); return previous; }
	const { from, to } = yearBounds(year), cutoff = yearCutoff(year, today);
	const tasks: StatsTask[] = [], allocations: YearAllocation[] = [];
	const minutesInYear = yearTimedMinutes(from, cutoff);
	const singleDays = new Set<Ymd>(), deltas = new Map<Ymd, number>();
	const nextDays = new Map<Ymd, Ymd>();
	const presence = (start: Ymd | undefined, end?: Ymd) => {
		if (!start || start > cutoff || (end ?? start) < from) return;
		const a = start < from ? from : start, b = (end ?? start) > cutoff ? cutoff : end ?? start;
		if (b < a) return;
		if (a === b) { singleDays.add(a); return; }
		deltas.set(a, (deltas.get(a) ?? 0) + 1);
		if (!nextDays.has(b)) nextDays.set(b, addDays(b, 1));
		const after = nextDays.get(b)!;
		deltas.set(after, (deltas.get(after) ?? 0) - 1);
	};
	// Repeated events in the same note inherit the same project and category.
	// Keep the lookup local to this index/settings snapshot.
	const attributions = new Map<string, Map<string, YearAllocation>>();
	const addTimed = (path: string, body: string, date: Ymd, start: string, end?: string, endDate?: Ymd) => {
		const minutes = minutesInYear(date, start, end, endDate);
		if (!minutes) return;
		let byText = attributions.get(path);
		if (!byText) { byText = new Map(); attributions.set(path, byText); }
		let attribution = byText.get(body);
		if (!attribution) {
			const p = plugin.projects.ofTask({ body, path });
			attribution = { minutes: 0, category: plugin.projects.categoryFor(body, s.categories, path),
				project: p ? { path: p.path, name: p.name, color: categoryTone(projectCategory(p, s.categories)) } : undefined };
			byText.set(body, attribution);
			allocations.push(attribution); // Preserve first occurrence order across notes.
		}
		attribution.minutes += minutes;
	};
	idx.eachTask((task) => {
		tasks.push(task);
		const date = task.date ?? task.noteDate;
		presence(date, task.eventEndDate);
		if (!date || !task.time || task.focusRecorded || isCancelled(task.status)) return;
		addTimed(task.path, task.body, date, task.time, task.end, task.eventEndDate);
	});
	idx.eachSchedule((sc, path) => {
		presence(sc.date, sc.endDate);
		for (const r of effectiveRanges(sc)) addTimed(path, sc.title, sc.date, r.start, r.end, r.endDate);
	}, { from, to: cutoff });
	const infos = new Map<Ymd, DayInfo>(), names = new Set<string>();
	let occupied = 0;
	const noteDays = Array<number>(12).fill(0);
	const grid = yearMoodGrid(year, today, (date) => {
		occupied += deltas.get(date) ?? 0;
		const info = idx.dayInfo(date);
		if (info) infos.set(date, info);
		const hasNote = !!idx.dailyPath(date);
		const hasEntry = hasNote && !!(occupied > 0 || singleDays.has(date) || info?.mood || info?.moodWord?.trim()
			|| info?.habits.length || info?.ownSummary.trim() || idx.memosOn(date).length);
		if (hasEntry) noteDays[Number(date.slice(5, 7)) - 1]!++;
		for (const tag of info?.tags ?? []) {
			const parsed = parseSpanTag(tag, s.spanPrefix);
			if (parsed) names.add(withSpanCategory(parsed.name, parsed.categoryId));
		}
		return { hasNote, hasEntry, mood: info?.mood, moodWord: info?.moodWord, summary: info?.ownSummary ?? '' };
	}, (word) => moodSticker(word)?.kind);
	const share = yearShare(allocations, s.categories);
	share.segments = share.segments.map((seg) => ({ ...seg, name: !seg.id ? t('其他') : share.mode === 'category' ? displayCategoryName(seg.name) : seg.name }));
	const spans = yearSpans(idx.spanRuns([...names], { preserveCategory: true }), from, cutoff);
	const habits = (idx.sandboxed ? [] : listHabits(plugin.app, s))
		.filter((h) => (!h.start || h.start <= to) && (!h.end || h.end >= from))
		.map((h): YearHabit => ({ name: h.name, path: h.path, tags: h.tags,
			...yearHabitRow(grid, today, h, (date) => infos.get(date)?.habits.includes(h.name) ?? false) }));
	const doneTasks = doneTasksByMonth(tasks, from, cutoff);
	const months = grid.map((row, i) => {
		const first = row.cells[0]!.date, last = row.cells[row.cells.length - 1]!.date;
		const overlapping = spans.filter((span) => span.start <= last && span.end >= first);
		return { ...row, anchor: first, current: first <= today && today <= last, noteDays: noteDays[i]!, doneTasks: doneTasks[i]!, highlights: capSpans(overlapping, MONTH_HIGHLIGHT_LIMIT).shown };
	});
	const days = months.flatMap((row) => row.cells);
	const model: YearModel = { year, from, to, cutoff, today, isCurrent: year === Number(today.slice(0, 4)),
		figures: { noteDays: noteDays.reduce((a, b) => a + b, 0), doneTasks: doneTasks.reduce((a, b) => a + b, 0), minutes: share.totalMinutes, spans: spans.length },
		share, spans, habits, months, days, moodStops: moodTrendStops(days),
		dailyPath: (date) => idx.dailyPath(date) };
	cache.set(key, model);
	if (cache.size > 3) cache.delete(cache.keys().next().value!);
	return model;
}

export interface YearMonthNote { month: number; path: string; exists: boolean; sentence: string }
export async function loadYearNotes(plugin: LexDaysPlugin, year: number, missing?: string[]): Promise<YearMonthNote[]> {
	const empty = (): YearMonthNote[] => Array.from({ length: 12 }, (_, m) => ({ month: m + 1, path: '', exists: false, sentence: '' }));
	if (plugin.index.sandboxed) return empty();
	await plugin.index.refreshStorageSettings();
	if (plugin.index.sandboxed) return empty();
	const headings = [plugin.settings.monthlySummaryHeading, ...MONTHLY_SUMMARY_FALLBACKS];
	const notes = await Promise.all(Array.from({ length: 12 }, async (_, m): Promise<YearMonthNote> => {
		const month = m + 1, path = plugin.index.periodicPath('monthly', `${year}-${String(month).padStart(2, '0')}-01`);
		const file = plugin.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return { month, path, exists: false, sentence: '' };
		const content = await readForDisplay(plugin.app, file, missing);
		return { month, path, exists: true, sentence: content === undefined ? '' : monthSummarySentence(content, headings) };
	}));
	return plugin.index.sandboxed ? empty() : notes;
}
