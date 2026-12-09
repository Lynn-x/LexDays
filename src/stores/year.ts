import { TFile } from 'obsidian';
import type LexDaysPlugin from '../main';
import type { DayInfo } from '../data/index';
import { listHabits } from '../data/habits';
import { categoryOf, extractTags, parseSpanTag, withSpanCategory } from '../domain/category';
import { addDays, todayYmd, type Ymd } from '../domain/dates';
import { moodSticker } from '../domain/mood';
import type { StatsTask } from '../domain/project-stats';
import { isCancelled } from '../domain/task';
import { countDoneTasks, monthSummarySentence, splitTimed, yearBounds, yearCutoff, yearHabitRow, yearMoodGrid, yearShare, yearSpans,
	type YearDayInput, type YearFigures, type YearMonthRow, type YearShare, type YearSpan, type YearHabitRow, type YearTimedItem } from '../domain/year';
import { displayCategoryName, getLang, MONTHLY_SUMMARY_FALLBACKS, t } from '../i18n';

export const YEAR_EXPORT_MAX_SPANS = 24;
export const YEAR_EXPORT_MAX_HABITS = 10;
export { MONTHLY_SUMMARY_FALLBACKS };
export interface YearHabit extends YearHabitRow { name: string; path: string; tags: string[] }
export interface YearModel {
	year: number; from: Ymd; to: Ymd; cutoff: Ymd; today: Ymd; isCurrent: boolean;
	figures: YearFigures; share: YearShare; months: YearMonthRow[]; habits: YearHabit[]; spans: YearSpan[];
	dailyPath: (date: Ymd) => string | undefined;
}
const caches = new WeakMap<LexDaysPlugin, Map<string, YearModel>>();

/** Index traversals are once per model; interval differences avoid a task scan per day. */
export function yearModel(plugin: LexDaysPlugin, anchor: Ymd): YearModel {
	const idx = plugin.index, s = plugin.settings, today = todayYmd(), year = Number(anchor.slice(0, 4));
	const key = `${idx.version}|${year}|${today}|${s.weekStart}|${plugin.projects.version}|${idx.sandboxed}|${getLang()}|${s.habitFolder}|${s.spanPrefix}|${JSON.stringify(s.categories)}`;
	const cache = caches.get(plugin) ?? new Map<string, YearModel>();
	caches.set(plugin, cache);
	const previous = cache.get(key);
	if (previous) { cache.delete(key); cache.set(key, previous); return previous; }
	const { from, to } = yearBounds(year), cutoff = yearCutoff(year, today);
	const tasks: StatsTask[] = [], timed: YearTimedItem[] = [];
	const deltas = new Map<Ymd, number>();
	const nextDays = new Map<Ymd, Ymd>();
	const presence = (start: Ymd | undefined, end?: Ymd) => {
		if (!start || start > cutoff || (end ?? start) < from) return;
		const a = start < from ? from : start, b = (end ?? start) > cutoff ? cutoff : end ?? start;
		if (b < a) return;
		deltas.set(a, (deltas.get(a) ?? 0) + 1);
		if (!nextDays.has(b)) nextDays.set(b, addDays(b, 1));
		const after = nextDays.get(b)!;
		deltas.set(after, (deltas.get(after) ?? 0) - 1);
	};
	const projectInfo = (p: ReturnType<typeof plugin.projects.ofTask>): YearTimedItem['project'] => p ? { path: p.path, name: p.name, color: categoryOf(p.tags, s.categories)?.color ?? 'gray' } : undefined;
	idx.eachTask((task) => {
		tasks.push(task);
		const date = task.date ?? task.noteDate;
		presence(date, task.eventEndDate);
		if (!date || !task.time || isCancelled(task.status)) return;
		const project = plugin.projects.ofTask(task);
		timed.push({ date, start: task.time, end: task.end, endDate: task.eventEndDate,
			category: categoryOf(extractTags(task.body), s.categories, project?.tags), project: projectInfo(project) });
	});
	idx.eachSchedule((sc, path) => {
		presence(sc.date, sc.endDate);
		timed.push({ date: sc.date, start: sc.start, end: sc.end, endDate: sc.endDate,
			category: categoryOf(extractTags(sc.title), s.categories, plugin.projects.tagsOfText(sc.title)),
			project: projectInfo(plugin.projects.ofTask({ body: sc.title, path })) });
	});
	const inputs = new Map<Ymd, YearDayInput>(), infos = new Map<Ymd, DayInfo | undefined>(), names = new Set<string>();
	let occupied = 0, noteDays = 0;
	for (let date = from; date <= to; date = addDays(date, 1)) {
		occupied += deltas.get(date) ?? 0;
		const info = idx.dayInfo(date);
		infos.set(date, info);
		const hasNote = !!idx.dailyPath(date);
		const hasEntry = !!(info?.mood || info?.moodWord?.trim() || info?.habits.length || info?.ownSummary.trim() || idx.memosOn(date).length || occupied > 0);
		inputs.set(date, { hasNote, hasEntry, mood: info?.mood, moodWord: info?.moodWord, summary: info?.ownSummary ?? '' });
		if (date <= cutoff && hasNote && hasEntry) noteDays++;
		if (date <= cutoff) for (const tag of info?.tags ?? []) {
			const parsed = parseSpanTag(tag, s.spanPrefix);
			if (parsed) names.add(withSpanCategory(parsed.name, parsed.categoryId));
		}
	}
	const share = yearShare(splitTimed(timed, from, cutoff), s.categories);
	share.segments = share.segments.map((seg) => ({ ...seg, name: !seg.id ? t('其他') : share.mode === 'category' ? displayCategoryName(seg.name) : seg.name }));
	const spans = yearSpans(idx.spanRuns([...names], { preserveCategory: true }), from, cutoff);
	const habits = (idx.sandboxed ? [] : listHabits(plugin.app, s.habitFolder))
		.filter((h) => (!h.start || h.start <= to) && (!h.end || h.end >= from))
		.map((h): YearHabit => ({ name: h.name, path: h.path, tags: h.tags,
			...yearHabitRow(year, today, h, (date) => infos.get(date)?.habits.includes(h.name) ?? false) }));
	const model: YearModel = { year, from, to, cutoff, today, isCurrent: year === Number(today.slice(0, 4)),
		figures: { noteDays, doneTasks: countDoneTasks(tasks, from, cutoff), minutes: share.totalMinutes, spans: spans.length },
		share, spans, habits, months: yearMoodGrid(year, today, (date) => inputs.get(date), (word) => moodSticker(word)?.kind),
		dailyPath: (date) => idx.dailyPath(date) };
	cache.set(key, model);
	if (cache.size > 3) cache.delete(cache.keys().next().value!);
	return model;
}

export interface YearMonthNote { month: number; path: string; exists: boolean; sentence: string }
export async function loadYearNotes(plugin: LexDaysPlugin, year: number): Promise<YearMonthNote[]> {
	const empty = (): YearMonthNote[] => Array.from({ length: 12 }, (_, m) => ({ month: m + 1, path: '', exists: false, sentence: '' }));
	if (plugin.index.sandboxed) return empty();
	await plugin.index.refreshStorageSettings();
	if (plugin.index.sandboxed) return empty();
	const headings = [plugin.settings.monthlySummaryHeading, ...MONTHLY_SUMMARY_FALLBACKS];
	const notes = await Promise.all(Array.from({ length: 12 }, async (_, m): Promise<YearMonthNote> => {
		const month = m + 1, path = plugin.index.periodicPath('monthly', `${year}-${String(month).padStart(2, '0')}-01`);
		const file = plugin.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return { month, path, exists: false, sentence: '' };
		const content = await plugin.app.vault.cachedRead(file);
		return { month, path, exists: true, sentence: monthSummarySentence(content, headings) };
	}));
	return plugin.index.sandboxed ? empty() : notes;
}
