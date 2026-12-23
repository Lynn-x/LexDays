// 月视图要显示的东西（界面稿 视图-月-你的 Composer.png；native_views.month_view）：
// 6 周（或 5 周）一行一周；每格最多 4 条，多的「+n」；期间画成横跨几格的长条；高度够时每周一样高（用户 11-26）；
// 下面一条放本月目标（月记「## 本月目标」）和习惯（每天日记属性「习惯」）。
import type LexDaysPlugin from '../main';
import type { Task } from '../data/index';
import { listHabits } from '../data/habits';
import { readPeriodicEntries } from '../data/periodicNotes';
import { addDays, daysInMonth, isoWeek, lunarShort, todayYmd, weekStart, weekday } from '../domain/dates';
import { moodSticker, type MoodSticker } from '../domain/mood';
import { rangesInRow, spanNames, spansInRow, type SpanSeg } from '../domain/spans';
import { isMultiDay, scheduleKey, type Schedule } from '../domain/schedule';
import { isDone } from '../domain/task';
import { activeRange, expectedCheckins, parseFrequency, showHabitInMonth } from '../domain/habit';
import { t, words } from '../i18n';
import { externalOn, type ExternalEvent } from '../data/caldav/external';
import { externalEvents } from './external';

export const MONTH_CELL_MAX = 4;
/** 每格最多叠几条外部日程，多的收成「+n」，不撑高格子 */
export const MONTH_EXTERNAL_MAX = 2;

/** 月目标的完整原行模型；展示限额由前端决定，编辑动作必须传回同一快照。 */
export async function loadMonthlyGoals(plugin: LexDaysPlugin, anchor: string, missing?: string[]) {
	await plugin.index.refreshStorageSettings();
	return readPeriodicEntries(plugin.app, plugin.index, 'monthly', anchor.slice(0, 7) + '-01', missing);
}

export interface MonthDay {
	date: string; n: number; inMonth: boolean; today: boolean; cls: string; lunar: string;
	tasks: Task[]; more: number; dailyPath?: string;
	schedules: Schedule[];
	/** 那天记了心情才有：贴哪枚贴纸、悬停显示的心情名 */
	mood?: MoodSticker;
	/** 外部日历的日程（只读）；extMore 是没放下的条数 */
	external: ExternalEvent[];
	extMore: number;
}

export interface MonthSpan extends SpanSeg {
	/** 从上一周延续过来（行首承接） */
	contL?: boolean;
	/** 延续到下一周（行尾延续） */
	contR?: boolean;
}

export interface MonthRow {
	wk: number; days: MonthDay[]; spans: MonthSpan[]; lanes: number;
	/** 跨天的日程：横跨几格的一条（11-27 用户：「连起来」），放在期间下面几道 */
	scheds: (SpanSeg & { s: Schedule; cont: boolean })[]; schedLanes: number;
}

export interface HabitDots {
	name: string; path: string; tags: string[]; cells: ('on' | '' | 'fu')[]; count: number;
	/** 每周 N 次、每 N 天的习惯：本月该打几次 */
	target?: number;
}

export function monthModel(plugin: LexDaysPlugin, anchor: string, options?: { unlimited?: boolean }) {
	const s = plugin.settings;
	const unlimited = options?.unlimited === true;
	const idx = plugin.index;
	const today = todayYmd();
	const year = Number(anchor.slice(0, 4));
	const month = Number(anchor.slice(5, 7));
	const first = `${year}-${String(month).padStart(2, '0')}-01`;
	const nDays = daysInMonth(year, month);
	const last = `${year}-${String(month).padStart(2, '0')}-${String(nDays).padStart(2, '0')}`;
	const tagsOf = (d: string) => idx.dayInfo(d)?.tags ?? [];
	const rows: MonthRow[] = [];
	const ext = externalEvents(plugin, first, last);
	let start = weekStart(first, s.weekStart);
	while (start <= last) {
		const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
		const days: MonthDay[] = dates.map((date) => {
			const wd = weekday(date);
			const inMonth = date.slice(0, 7) === first.slice(0, 7);
			const all = inMonth ? idx.tasksOn(date) : [];
			const info = inMonth ? idx.dayInfo(date) : undefined;
			const sticker = moodSticker(info?.mood ?? info?.moodWord);
			const external = inMonth && ext.length ? externalOn(ext, date) : [];
			return {
				date, inMonth,
				n: Number(date.slice(8)),
				today: date === today,
				cls: date === today ? 'is-today' : wd === 6 ? 'is-sat' : wd === 0 ? 'is-sun' : '',
				lunar: inMonth && plugin.showLunar() ? lunarShort(date) : '',
				tasks: unlimited ? all : all.slice(0, MONTH_CELL_MAX),
				more: unlimited ? 0 : Math.max(0, all.length - MONTH_CELL_MAX),
				dailyPath: idx.dailyPath(date),
				schedules: inMonth ? idx.schedulesOn(date).filter((sc) => !isMultiDay(sc)) : [],
				mood: sticker && info?.mood ? { ...sticker, label: t(sticker.label) } : sticker,
				external: unlimited ? external : external.slice(0, MONTH_EXTERNAL_MAX),
				extMore: unlimited ? 0 : Math.max(0, external.length - MONTH_EXTERNAL_MAX),
			};
		});
		const prevSpans = new Set(spanNames(tagsOf(addDays(dates[0]!, -1)), s.spanPrefix));
		const nextSpans = new Set(spanNames(tagsOf(addDays(dates[6]!, 1)), s.spanPrefix));
		const spans: MonthSpan[] = spansInRow(dates, tagsOf, s.spanPrefix).map((sp) => ({
			...sp,
			contL: sp.start === 0 && prevSpans.has(sp.name),
			contR: sp.end === 6 && nextSpans.has(sp.name),
		}));
		const lanes = spans.reduce((m, x) => Math.max(m, x.lane + 1), 0);
		const multi = new Map<string, Schedule>();
		for (const date of dates) for (const sc of idx.schedulesOn(date)) if (isMultiDay(sc)) multi.set(scheduleKey(sc), sc);
		const scheds = rangesInRow(dates, [...multi].map(([id, sc]) => ({ id, start: sc.date, end: sc.endDate! })))
			.map((seg) => { const sc = multi.get(seg.name)!; return { ...seg, s: sc, cont: sc.date < dates[0]! }; });
		const schedLanes = scheds.reduce((m, x) => Math.max(m, x.lane + 1), 0);
		rows.push({ wk: isoWeek(s.weekStart === 1 ? start : addDays(start, 1)).week, days, spans, lanes, scheds, schedLanes });
		start = addDays(start, 7);
	}
	const head = Array.from({ length: 7 }, (_, i) => words.weekdayShort((s.weekStart + i) % 7));

	// 习惯：这个月有效的全部习惯（不截断）；每天一个点，打了卡实心，今天以后空心（新手引导沙盒内不混入真实习惯）。
	// 已归档的：本月和以后不列，过去的月份当月打过卡才列。每周 N 次、每 N 天的习惯另算本月该打几次。
	const habits: HabitDots[] = (idx.sandboxed ? [] : listHabits(plugin.app, s))
		.map((h) => {
			const cells = Array.from({ length: nDays }, (_, i) => {
				const d = addDays(first, i);
				if (d > today) return 'fu' as const;
				return (idx.dayInfo(d)?.habits ?? []).includes(h.name) ? 'on' as const : '' as const;
			});
			const count = cells.filter((c) => c === 'on').length;
			const f = parseFrequency(h.frequency);
			const range = activeRange(h, first, last);
			const target = range && (f.kind === 'weekly' || f.kind === 'interval') ? expectedCheckins(f, range[0], range[1]) : undefined;
			return { habit: h, dots: { name: h.name, path: h.path, tags: h.tags, cells, count, target } };
		})
		.filter(({ habit, dots }) => showHabitInMonth(habit, first, last, today, dots.count))
		.map(({ dots }) => dots);

	return {
		year, month, first, last, rows, head, habits,
		monthlyPath: idx.periodicPath('monthly', first),
	};
}

/** 本月目标的进度：这个月日期落在本月、项目链接是这个目标的待办，做完几条 / 共几条 */
export function goalProgress(plugin: LexDaysPlugin, first: string, last: string, project: string): { done: number; total: number } {
	let done = 0;
	let total = 0;
	for (let d = first; d <= last; d = addDays(d, 1)) {
		for (const t of plugin.index.tasksOn(d)) {
			if (t.project !== project) continue;
			total++;
			if (isDone(t.status)) done++;
		}
	}
	return { done, total };
}

/** 目标一行里取项目名：第一个 [[链接]] 的显示名；没有链接就取整行 */
export function goalName(line: string): { name: string; project?: string } {
	const m = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/.exec(line);
	if (!m) return { name: line.replace(/^\d+[.)]\s*/, '').trim() };
	const project = (m[2] ?? m[1]!.split('/').pop() ?? '').trim();
	return { name: project, project };
}
