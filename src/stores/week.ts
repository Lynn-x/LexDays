// 周视图要显示的东西：七天各自的待办、快速笔记，标题，周记在哪。
import type LexDaysPlugin from '../main';
import type { Task } from '../data/index';
import type { FileMemo } from '../domain/note';
import type { Schedule } from '../domain/schedule';
import { rangeCells, spanCells, WEEK_GRID_LAYOUT, WEEK_TIMELINE_LAYOUT, type SpanCell } from '../domain/spans';
import { effectiveRanges, isMultiDay, scheduleKey } from '../domain/schedule';
import { weekShare, type TimedCategoryItem } from '../domain/share';
import { toMinutes } from '../domain/timeline';
import { listHabits } from '../data/habits';
import { readWeeklyNote, weeklyNoteLocation, type WeeklyNoteState } from '../data/periodicNotes';
import { addDays, lunarShort, todayYmd, weekDays, weekNumber, weekday } from '../domain/dates';
import { dateRange, displayCategoryName, t } from '../i18n';
import { externalOn, type ExternalEvent } from '../data/caldav/external';
import { externalEvents } from './external';

export interface WeekDay {
	date: string; wd: number; n: number; cls: string; lunar: string; today: boolean;
	tasks: Task[]; memos: FileMemo[]; dailyPath?: string;
	summary: string;
	schedules: Schedule[];
	/** 时间轴：每道一格，几天连成一支箭头（左右两页各写一次名字） */
	spans: (SpanCell | null)[];
	/** 八格：每道一格，同一页同一排连着的几天画成一笔（上排 周一 | 周二 周三，下排 周四 周五 | 周六 周日） */
	spanGrid: (SpanCell | null)[];
	/** 八格：跨天的日程，按道对齐连成一条（name 是日程的 id：日期:行号） */
	schedGrid: (SpanCell | null)[];
	/** 八格：只在这一天的日程（跨天的画在 schedGrid） */
	daySchedules: Schedule[];
	/** schedGrid 里 id 对应的日程 */
	schedMap: Map<string, Schedule>;
	/** 外部日历的日程（只读，不在笔记里） */
	external: ExternalEvent[];
}

export function weekModel(plugin: LexDaysPlugin, anchor: string, options?: { weekStart?: 0 | 1 }) {
	const s = plugin.settings;
	const firstDay = options?.weekStart ?? s.weekStart;
	const today = todayYmd();
	const weekDates = weekDays(anchor, firstDay);
	const ext = externalEvents(plugin, weekDates[0]!, weekDates[6]!);
	const days: WeekDay[] = weekDates.map((date) => {
		const wd = weekday(date);
		return {
			date, wd,
			n: Number(date.slice(8)),
			cls: wd === 6 ? 'is-sat' : wd === 0 ? 'is-sun' : '',
			lunar: plugin.showLunar() ? lunarShort(date) : '',
			today: date === today,
			tasks: plugin.index.tasksOn(date),
			memos: plugin.index.memosOn(date),
			summary: plugin.index.dayInfo(date)?.ownSummary ?? '',
			dailyPath: plugin.index.dailyPath(date),
			schedules: plugin.index.schedulesOn(date),
			spans: [], spanGrid: [], schedGrid: [], daySchedules: [], schedMap: new Map(),
			external: ext.length ? externalOn(ext, date) : [],
		};
	});
	const first = days[0]!.date;
	const last = days[6]!.date;
	const dates = days.map((d) => d.date);
	const tagsOf = (d: string) => plugin.index.dayInfo(d)?.tags ?? [];
	const prev = addDays(first, -1), next = addDays(last, 1);
	// 时间轴：周四和周五之间是中缝；八格：周一 | 周二、周五 | 周六之间是中缝，周三到周四换排要断开
	const tl = spanCells(dates, tagsOf, s.spanPrefix, prev, next, WEEK_TIMELINE_LAYOUT.rowBreaks, WEEK_TIMELINE_LAYOUT.foldCols);
	const grid = spanCells(dates, tagsOf, s.spanPrefix, prev, next, WEEK_GRID_LAYOUT.rowBreaks, WEEK_GRID_LAYOUT.foldCols);
	// 跨天的日程：八格里连成一条
	const multi = new Map<string, Schedule>();
	for (const d of days) for (const sc of d.schedules) if (isMultiDay(sc)) multi.set(scheduleKey(sc), sc);
	const sg = rangeCells(dates, [...multi].map(([id, sc]) => ({ id, start: sc.date, end: sc.endDate! })), WEEK_GRID_LAYOUT.rowBreaks, WEEK_GRID_LAYOUT.foldCols);
	days.forEach((d, i) => {
		d.spans = tl.cells[i]!; d.spanGrid = grid.cells[i]!;
		d.schedGrid = sg.cells[i]!; d.daySchedules = d.schedules.filter((sc) => !isMultiDay(sc)); d.schedMap = multi;
	});
	const schedById = multi;
	const timed: TimedCategoryItem[] = [];
	for (const day of days) {
		for (const sc of day.schedules) for (const range of effectiveRanges(sc)) {
			if (day.date > (range.endDate ?? sc.date)) continue;
			// 每天只累计落在本周的实际钟点；跨天中段按整天算，不按时间轴的可见起点裁切。
			const startMin = day.date === sc.date ? toMinutes(range.start) : 0;
			const endMin = day.date === (range.endDate ?? sc.date)
				? (range.end ? toMinutes(range.end) : day.date === sc.date ? Math.min(startMin + 60, 1440) : 1440) : 1440;
			timed.push({ startMin, endMin, category: plugin.projects.categoryFor(sc.title, s.categories, sc.path) });
		}
		for (const task of day.tasks) {
			if (!task.time || task.focusRecorded) continue;
			const startMin = toMinutes(task.time);
			timed.push({ startMin, endMin: task.end ? toMinutes(task.end) : undefined,
				category: plugin.projects.categoryFor(task.body, s.categories, task.path) });
		}
	}
	const share = weekShare(timed, s.categories).map((seg) => ({
		...seg,
		name: seg.id === null ? t('其他') : displayCategoryName(seg.name),
	}));
	// 一周跨两个月时按中间那天算月份
	const mid = days[3]!.date;
	// 本周的习惯打卡格（用户 11-27 参考的纸质周计划右下角那张 m t w t f s s 小格子）：这周有效的习惯，每天一个点
	const habits = (plugin.index.sandboxed ? [] : listHabits(plugin.app, s))
		.filter((h) => (!h.start || h.start <= last) && (!h.end || h.end >= first))
		.map((h) => ({
			...h,
			cells: days.map((d) => (d.date > today ? 'fu' : (plugin.index.dayInfo(d.date)?.habits ?? []).includes(h.name) ? 'on' : '')),
		}));
	return {
		days, first, last, mid, habits, share, spanLanes: tl.lanes, schedById,
		title: weekTitle(first, last),
		weeklyPath: plugin.index.periodicPath('weekly', mid),
		...weeklyNoteLocation(plugin.app, plugin.index, mid),
		num: weekNumber(anchor, firstDay),
		month: Number(mid.slice(5, 7)),
		year: Number(mid.slice(0, 4)),
	};
}

/** 与 weekModel 相同的 anchor（不是路径）；前端在刷新/翻周时加载，以返回的期望路径校验异步结果。 */
export function loadWeeklyNote(plugin: LexDaysPlugin, anchor: string, options?: { weekStart?: 0 | 1; missing?: string[] }): Promise<WeeklyNoteState> {
	const mid = weekDays(anchor, options?.weekStart ?? plugin.settings.weekStart)[3]!;
	return readWeeklyNote(plugin.app, plugin.index, mid, options?.missing);
}

/** 「2026 年 11 月 23 日 – 29 日」/「Nov 23 – 29, 2026」；跨月、跨年补上月、年 */
export function weekTitle(a: string, b: string): string {
	return dateRange(a, b);
}
