// 周视图要显示的东西：七天各自的待办、快速笔记，标题，周记在哪。
import type LexDaysPlugin from '../main';
import type { Task } from '../data/index';
import type { FileMemo } from '../domain/note';
import type { Schedule } from '../domain/schedule';
import { rangeCells, spanCells, type SpanCell } from '../domain/spans';
import { isMultiDay } from '../domain/schedule';
import { categoryOf, extractTags } from '../domain/category';
import { weekShare, type TimedCategoryItem } from '../domain/share';
import { toMinutes } from '../domain/timeline';
import { listHabits } from '../data/habits';
import { addDays, lunarShort, todayYmd, weekDays, weekNumber, weekday } from '../domain/dates';
import { getLang, t, words } from '../i18n';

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
}

export function weekModel(plugin: LexDaysPlugin, anchor: string) {
	const s = plugin.settings;
	const today = todayYmd();
	const days: WeekDay[] = weekDays(anchor, s.weekStart).map((date) => {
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
		};
	});
	const first = days[0]!.date;
	const last = days[6]!.date;
	const dates = days.map((d) => d.date);
	const tagsOf = (d: string) => plugin.index.dayInfo(d)?.tags ?? [];
	const prev = addDays(first, -1), next = addDays(last, 1);
	// 时间轴：周四和周五之间是中缝；八格：周一 | 周二、周五 | 周六之间是中缝，周三到周四换排要断开
	const tl = spanCells(dates, tagsOf, s.spanPrefix, prev, next, [], [4]);
	const grid = spanCells(dates, tagsOf, s.spanPrefix, prev, next, [3], [1, 5]);
	// 跨天的日程：八格里连成一条
	const multi = new Map<string, Schedule>();
	for (const d of days) for (const sc of d.schedules) if (isMultiDay(sc)) multi.set(`${sc.date}:${sc.line}`, sc);
	const sg = rangeCells(dates, [...multi].map(([id, sc]) => ({ id, start: sc.date, end: sc.endDate! })), [3], [1, 5]);
	days.forEach((d, i) => {
		d.spans = tl.cells[i]!; d.spanGrid = grid.cells[i]!;
		d.schedGrid = sg.cells[i]!; d.daySchedules = d.schedules.filter((sc) => !isMultiDay(sc)); d.schedMap = multi;
	});
	const schedById = multi;
	const timed: TimedCategoryItem[] = [];
	for (const day of days) {
		for (const sc of day.schedules) {
			// 每天只累计落在本周的实际钟点；跨天中段按整天算，不按时间轴的可见起点裁切。
			const startMin = day.date === sc.date ? toMinutes(sc.start) : 0;
			const endMin = day.date === (sc.endDate ?? sc.date)
				? (sc.end ? toMinutes(sc.end) : day.date === sc.date ? Math.min(startMin + 60, 1440) : 1440) : 1440;
			timed.push({ startMin, endMin, category: categoryOf(extractTags(sc.title), s.categories, plugin.projects.tagsOfText(sc.title)) });
		}
		for (const task of day.tasks) {
			if (!task.time) continue;
			const startMin = toMinutes(task.time);
			timed.push({ startMin, endMin: task.end ? toMinutes(task.end) : undefined,
				category: categoryOf(extractTags(task.body), s.categories, plugin.projects.ofTask(task)?.tags) });
		}
	}
	const share = weekShare(timed, s.categories).map((seg) => seg.id === null ? { ...seg, name: t('其他') } : seg);
	// 一周跨两个月时按中间那天算月份
	const mid = days[3]!.date;
	// 本周的习惯打卡格（用户 11-27 参考的纸质周计划右下角那张 m t w t f s s 小格子）：这周有效的习惯，每天一个点
	const habits = (plugin.index.sandboxed ? [] : listHabits(plugin.app, s.habitFolder))
		.filter((h) => (!h.start || h.start <= last) && (!h.end || h.end >= first))
		.map((h) => ({
			...h,
			cells: days.map((d) => (d.date > today ? 'fu' : (plugin.index.dayInfo(d.date)?.habits ?? []).includes(h.name) ? 'on' : '')),
		}));
	return {
		days, first, last, mid, habits, share, spanLanes: tl.lanes, schedById,
		title: weekTitle(first, last),
		weeklyPath: plugin.index.periodicPath('weekly', mid),
		num: weekNumber(anchor, s.weekStart),
		month: Number(mid.slice(5, 7)),
		year: Number(mid.slice(0, 4)),
	};
}

/** 「2026 年 11 月 23 日 – 29 日」/「Nov 23 – 29, 2026」；跨月、跨年补上月、年 */
export function weekTitle(a: string, b: string): string {
	const [y1, m1, d1] = a.split('-').map(Number) as [number, number, number];
	const [y2, m2, d2] = b.split('-').map(Number) as [number, number, number];
	if (getLang() === 'zh') {
		if (y1 !== y2) return `${y1} 年 ${m1} 月 ${d1} 日 – ${y2} 年 ${m2} 月 ${d2} 日`;
		if (m1 !== m2) return `${y1} 年 ${m1} 月 ${d1} 日 – ${m2} 月 ${d2} 日`;
		return `${y1} 年 ${m1} 月 ${d1} 日 – ${d2} 日`;
	}
	const ms = words.monthEnShort;
	if (y1 !== y2) return `${ms(m1)} ${d1}, ${y1} – ${ms(m2)} ${d2}, ${y2}`;
	if (m1 !== m2) return `${ms(m1)} ${d1} – ${ms(m2)} ${d2}, ${y1}`;
	return `${ms(m1)} ${d1} – ${d2}, ${y1}`;
}
