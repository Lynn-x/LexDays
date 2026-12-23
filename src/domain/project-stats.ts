// 项目图表的纯数据接口：只接收已归集的内存记录，不访问笔记或 Obsidian。
import type { Tone } from './colors';
import { addDays, addMonths, diffDays, toDate, weekStart, ymd } from './dates';
import { stripInlineMarkdown } from './markdown';
import { scheduleMinutes, type Schedule } from './schedule';
import { isCancelled, isDone, type ParsedTask } from './task';
import { toMinutes } from './timeline';

export type ActivityLevel = 0 | 1 | 2 | 3 | 4;
export type StatsTask = Pick<ParsedTask, 'status' | 'done' | 'time' | 'end'> & { date?: string; noteDate?: string; focusRecorded?: boolean };
export interface ProjectRecords { tasks: readonly StatsTask[]; schedules: readonly Schedule[] }
export interface ActivityDay { date: string; doneTasks: number; eventCount: number; minutes: number; score: number }
export interface HeatmapCell extends ActivityDay { level: ActivityLevel }
export interface TrendPoint { key: string; label: string; hours: number; doneTasks: number }
export interface ProjectTrend { weekly: TrendPoint[]; monthly: TrendPoint[] }
export interface SparklineCell { date: string; level: ActivityLevel }
export interface MilestoneTrack {
	startDate: string;
	endDate: string;
	todayRatio: number;
	nodes: { text: string; date: string; done: boolean; overdue: boolean; ratio: number }[];
}
export interface ShareProject { projectPath: string; name: string; color: Tone; activity: readonly ActivityDay[] }
export interface ProjectShare {
	mode: 'hours' | 'tasks';
	total: number;
	segments: { projectPath: string; name: string; color: Tone; value: number; ratio: number }[];
}

const validDate = (date: string | undefined): date is string => !!date && /^\d{4}-\d{2}-\d{2}$/.test(date) && ymd(toDate(date)) === date;
const clock = (time: string, end = false) => /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(time) || (end && time === '24:00') ? toMinutes(time) : null;
const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

/** 只统计截至今天的活动。完成按 ✅ 日期（缺省用显示日/日记日期），钟点按实际排期日。
 * 日程缺结束按既有规则计 60 分钟；待办缺结束只记次数。跨天按自然日拆分且裁切窗口。
 * score = 完成数 + 日程/时间块次数 + 小时数；它是相对活跃度，不是工时。 */
export function projectActivity(records: ProjectRecords, today: string, firstDay: 0 | 1 = 1): ActivityDay[] {
	const from = [addMonths(monthStart(today), -5), addDays(weekStart(today, firstDay), -15 * 7), addDays(today, -55)].sort()[0]!;
	const days = new Map<string, ActivityDay>();
	for (let date = from; date <= today; date = addDays(date, 1)) days.set(date, { date, doneTasks: 0, eventCount: 0, minutes: 0, score: 0 });
	const event = (date: string | undefined, start: string, end?: string, endDate?: string, defaultMinutes = 0) => {
		if (!validDate(date) || (endDate !== undefined && !validDate(endDate))) return;
		const startMinute = clock(start), endMinute = end ? clock(end, true) : null;
		if (startMinute === null || (end && endMinute === null)) return;
		const duration = endMinute === null ? defaultMinutes : diffDays(date, endDate ?? date) * 1440 + endMinute - startMinute;
		if (duration < 0) return;
		if (duration === 0) { const day = days.get(date); if (day) day.eventCount++; return; }
		const lastDate = addDays(date, Math.floor((startMinute + duration - 1) / 1440));
		const stop = lastDate < today ? lastDate : today;
		for (let d = date > from ? date : from; d <= stop; d = addDays(d, 1)) {
			const offset = diffDays(date, d) * 1440;
			const minutes = Math.max(0, Math.min(startMinute + duration, offset + 1440) - Math.max(startMinute, offset));
			const day = days.get(d)!;
			if (minutes > 0) { day.minutes += minutes; day.eventCount++; }
		}
	};
	for (const task of records.tasks) {
		if (isCancelled(task.status)) continue;
		if (isDone(task.status)) {
			const date = task.done ?? task.date ?? task.noteDate;
			const day = validDate(date) ? days.get(date) : undefined;
			if (day) day.doneTasks++;
		}
		if (task.time && !task.focusRecorded) event(task.date ?? task.noteDate, task.time, task.end);
	}
	for (const schedule of records.schedules) {
		if (schedule.focusRecorded) continue;
		if (schedule.actualRanges?.length) {
			const day = days.get(schedule.date);
			if (day) { day.minutes += scheduleMinutes(schedule); day.eventCount++; }
		} else event(schedule.date, schedule.start, schedule.end, schedule.endDate, 60);
	}
	return [...days.values()].map((d) => ({ ...d, score: d.doneTasks + d.eventCount + d.minutes / 60 }));
}

/** 非零 score 的四分位阈值，相同投入永远同档；零活动单独为 0。 */
function levels(days: readonly ActivityDay[]): Map<string, ActivityLevel> {
	const scores = days.map((d) => d.score).filter((s) => s > 0).sort((a, b) => a - b);
	const thresholds = [0.25, 0.5, 0.75].map((q) => scores[Math.max(0, Math.ceil(scores.length * q) - 1)] ?? 0);
	return new Map(days.map((d) => [d.date, d.score <= 0 ? 0 : (1 + thresholds.filter((t) => d.score > t).length) as ActivityLevel]));
}

/** 16 列 × 7 天，列按周、每列从 firstDay 开始；本周未来格补 0。 */
export function projectHeatmap(activity: readonly ActivityDay[], today: string, firstDay: 0 | 1 = 1): HeatmapCell[][] {
	const from = addDays(weekStart(today, firstDay), -15 * 7);
	const days = activity.filter((d) => d.date >= from && d.date <= today);
	const byDate = new Map(days.map((d) => [d.date, d]));
	const intensity = levels(days);
	return Array.from({ length: 16 }, (_, w) => Array.from({ length: 7 }, (_, d) => {
		const date = addDays(from, w * 7 + d);
		return { ...(byDate.get(date) ?? { date, doneTasks: 0, eventCount: 0, minutes: 0, score: 0 }), level: intensity.get(date) ?? 0 };
	}));
}

/** 近 8 个自然周和近 6 个自然月（包含未结束的本周/本月），补齐空桶；label 是无语言日期。 */
export function projectTrend(activity: readonly ActivityDay[], today: string, firstDay: 0 | 1 = 1): ProjectTrend {
	const series = (starts: string[], monthly: boolean): TrendPoint[] => starts.map((start) => {
		const end = monthly ? addMonths(start, 1) : addDays(start, 7);
		const days = activity.filter((d) => d.date >= start && d.date < end && d.date <= today);
		const key = monthly ? start.slice(0, 7) : start;
		return { key, label: monthly ? key : start.slice(5), hours: days.reduce((n, d) => n + d.minutes, 0) / 60, doneTasks: days.reduce((n, d) => n + d.doneTasks, 0) };
	});
	return {
		weekly: series(Array.from({ length: 8 }, (_, i) => addDays(weekStart(today, firstDay), (i - 7) * 7)), false),
		monthly: series(Array.from({ length: 6 }, (_, i) => addMonths(monthStart(today), i - 5)), true),
	};
}

/** 近 56 天，从旧到新，含今天；和详情热力图同样的 score/分档规则，按自己的窗口取分位。 */
export function projectSparkline(activity: readonly ActivityDay[], today: string): SparklineCell[] {
	const from = addDays(today, -55);
	const intensity = levels(activity.filter((d) => d.date >= from && d.date <= today));
	return Array.from({ length: 56 }, (_, i) => { const date = addDays(from, i); return { date, level: intensity.get(date) ?? 0 }; });
}

/** 输入只传里程碑；取消/无日期节点不画。边界容纳开始日、截止日和全部有效节点，今天位置截在 0–1。 */
export function projectMilestoneTrack(project: { start?: string; created: string; deadline?: string }, milestones: readonly { date?: string; status: string; display: string; description: string }[], today: string): MilestoneTrack | null {
	const dated = milestones.filter((m) => !isCancelled(m.status) && validDate(m.date));
	if (!dated.length) return null;
	const dates = dated.map((m) => m.date!);
	const start = validDate(project.start) ? project.start : project.created;
	const bounds = [...dates, ...(validDate(start) ? [start] : []), ...(validDate(project.deadline) ? [project.deadline] : [])].sort();
	const startDate = bounds[0]!, endDate = bounds[bounds.length - 1]!;
	const duration = diffDays(startDate, endDate);
	const ratio = (date: string) => duration === 0 ? (date >= endDate ? 1 : 0) : Math.min(1, Math.max(0, diffDays(startDate, date) / duration));
	return { startDate, endDate, todayRatio: ratio(today), nodes: [...dated].sort((a, b) => a.date!.localeCompare(b.date!)).map((m) => ({
		text: stripInlineMarkdown(m.display || m.description), date: m.date!, done: isDone(m.status), overdue: !isDone(m.status) && m.date! < today, ratio: ratio(m.date!),
	})) };
}

/** 近 30 天（含今天）。所有项目都没有时长才退化成完成数；多项目链接在各项目分别计入。 */
export function projectOverviewShare(projects: readonly ShareProject[], today: string): ProjectShare {
	const from = addDays(today, -29);
	const totals = projects.map((p) => {
		const days = p.activity.filter((d) => d.date >= from && d.date <= today);
		return { projectPath: p.projectPath, name: p.name, color: p.color, minutes: days.reduce((n, d) => n + d.minutes, 0), tasks: days.reduce((n, d) => n + d.doneTasks, 0) };
	});
	const mode = totals.some((p) => p.minutes > 0) ? 'hours' : 'tasks';
	const values = totals.map((p) => ({ projectPath: p.projectPath, name: p.name, color: p.color, value: mode === 'hours' ? p.minutes / 60 : p.tasks }));
	const total = values.reduce((n, p) => n + p.value, 0);
	return { mode, total, segments: values.filter((p) => p.value > 0).map((p) => ({ ...p, ratio: p.value / total })).sort((a, b) => b.value - a.value || a.projectPath.localeCompare(b.projectPath)) };
}

// ---------- 总览：关键数字、近 8 周跨项目趋势 ----------

/** active：状态是进行中 */
export interface PortfolioProject extends ShareProject { active: boolean }

export interface PortfolioFigures {
	/** 近 30 天（含今天）全部项目合计；口径同 projectOverviewShare，多项目链接在各项目分别计入 */
	hours: number;
	doneTasks: number;
	/** 进行中的项目里，本周（每周起始日到今天）有任何一天 score > 0 的个数 */
	weekActive: number;
}

export function projectOverviewFigures(projects: readonly PortfolioProject[], today: string, firstDay: 0 | 1 = 1): PortfolioFigures {
	const from = addDays(today, -29), week = weekStart(today, firstDay);
	let minutes = 0, doneTasks = 0, weekActive = 0;
	for (const p of projects) {
		let active = false;
		for (const d of p.activity) {
			if (d.date > today) continue;
			if (d.date >= from) { minutes += d.minutes; doneTasks += d.doneTasks; }
			if (d.date >= week && d.score > 0) active = true;
		}
		if (p.active && active) weekActive++;
	}
	return { hours: minutes / 60, doneTasks, weekActive };
}

export interface OverviewTrendSeries { projectPath: string; name: string; color: Tone; hours: number[]; doneTasks: number[] }
export interface OverviewTrend {
	/** 8 个自然周，旧到新；key、label 和 projectTrend().weekly 逐项相同 */
	weeks: { key: string; label: string }[];
	/** 只留 8 周里有过时长或完成数的项目；按 8 周时长合计、完成数合计从大到小，再按路径 */
	series: OverviewTrendSeries[];
	/** 每周合计，长度 8 */
	hours: number[];
	doneTasks: number[];
}

/** 每个项目各自走 projectTrend 的周分桶，再按周相加；不重写分桶规则。 */
export function projectOverviewTrend(projects: readonly ShareProject[], today: string, firstDay: 0 | 1 = 1): OverviewTrend {
	const weeks = projectTrend([], today, firstDay).weekly.map((w) => ({ key: w.key, label: w.label }));
	const sum = (list: number[]) => list.reduce((n, v) => n + v, 0);
	const series = projects.map((p) => {
		const weekly = projectTrend(p.activity, today, firstDay).weekly;
		return { projectPath: p.projectPath, name: p.name, color: p.color, hours: weekly.map((w) => w.hours), doneTasks: weekly.map((w) => w.doneTasks) };
	}).filter((s) => sum(s.hours) > 0 || sum(s.doneTasks) > 0)
		.sort((a, b) => sum(b.hours) - sum(a.hours) || sum(b.doneTasks) - sum(a.doneTasks) || a.projectPath.localeCompare(b.projectPath));
	return {
		weeks, series,
		hours: weeks.map((_, i) => sum(series.map((s) => s.hours[i]!))),
		doneTasks: weeks.map((_, i) => sum(series.map((s) => s.doneTasks[i]!))),
	};
}
