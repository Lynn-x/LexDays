// 项目页要显示的东西：总览里每个项目的概况、单个项目的统计和时间线。
// 全部从内存索引里挑：一次遍历待办和日程，每条的每个链接查一次名字表；结果按索引版本号缓存，打开页面不读盘。
import type { Task, TaskIndex } from '../data/index';
import type { Project, Projects } from '../data/projects';
import { projectCategory, type Category, categoryTone } from '../domain/category';
import { diffDays, todayYmd } from '../domain/dates';
import { nextOpenTask, overdueDays, progressOf, stalledDays, startOf, upcomingNodes, upcomingSchedules, type FeedItem as DomainFeedItem, type Goal, type ProjectStatus, type UpcomingNode } from '../domain/project';
import { scheduleMinutes, type Schedule } from '../domain/schedule';
import { isCancelled, isDone, isOpen } from '../domain/task';
import { toMinutes } from '../domain/timeline';
import { projectActivity, projectHeatmap, projectMilestoneTrack, projectOverviewFigures, projectOverviewShare, projectOverviewTrend, projectSparkline, projectTrend, type ActivityDay, type HeatmapCell, type MilestoneTrack, type OverviewTrend, type PortfolioFigures, type PortfolioProject, type ProjectShare, type ProjectTrend, type SparklineCell } from '../domain/project-stats';

export type FeedItem = DomainFeedItem<Task>;

/** 只用到插件的这三样，测试里不用搭整个插件 */
export interface ProjectsHost {
	settings: { categories: readonly Category[]; weekStart?: 0 | 1 };
	index: Pick<TaskIndex, 'version' | 'eachTask' | 'eachSchedule' | 'projectGoal' | 'spanRuns'>;
	projects: Pick<Projects, 'version' | 'list' | 'byPath' | 'ofLinks' | 'allOfTask'>;
}

export interface ProjectSummary {
	project: Project;
	category: Category | null;
	goal: string;
	/** daysLeft：离截止还有几天（当天是 0，过了是负数）；overdue：超期几天，只有还在进行中才算，0＝没超期 */
	deadline?: { date: string; daysLeft: number; overdue: number };
	milestones: { done: number; total: number };
	/** 挂在它上面的待办（不含里程碑，取消的不算） */
	tasks: { done: number; total: number };
	/** 日程条数；分钟数还加上写了起止钟点的待办 */
	schedules: { count: number; minutes: number };
	/** 最早一条记录、最近一次动静的日期；从没挂过事就没有 */
	first?: string;
	last?: string;
	/** 没动的天数，0＝不提示 */
	stalled: number;
	/** 下一条待办：只有进行中的项目算；前端按 projectWidgets.cardNextTask 显隐 */
	next?: Task;
	/** 近 56 天，旧到新；前端按 projectWidgets.cardSparkline 显隐。 */
	cardSparkline: SparklineCell[];
}

export interface ProjectDetailModel extends ProjectSummary {
	/** 16 周 × 7 天；每周从设置的 weekStart 开始，未来格为 0。 */
	heatmap: HeatmapCell[][];
	trend: ProjectTrend;
	milestoneTrack: MilestoneTrack | null;
	goalEditable: boolean;
	/** 和显示文本来自同一次读取，保留写回时要核对的原行。 */
	goalSnapshot: Goal | null;
	/** 时间过了几成（0–1）；没有截止就没有 */
	time?: number;
	/** 按日期排，没日期的在后 */
	milestoneList: Task[];
	/** 界面拿去 groupFeed */
	items: FeedItem[];
}

interface Bucket { tasks: Task[]; schedules: Schedule[] }

const activityCache = new WeakMap<Bucket, { today: string; firstDay: 0 | 1; days: ActivityDay[] }>();
function activityOf(host: ProjectsHost, bucket: Bucket | undefined, today: string): ActivityDay[] {
	const firstDay = host.settings.weekStart ?? 1;
	const hit = bucket ? activityCache.get(bucket) : undefined;
	if (hit && hit.today === today && hit.firstDay === firstDay) return hit.days;
	const days = projectActivity(bucket ?? { tasks: [], schedules: [] }, today, firstDay);
	if (bucket) activityCache.set(bucket, { today, firstDay, days });
	return days;
}

const buckets = new WeakMap<object, { index: number; projects: number; today?: string; map: Map<string, Bucket> }>();

/** 每个项目挂着哪些待办和日程：整个索引走一遍，按版本号缓存 */
function collect(host: ProjectsHost, today: string): Map<string, Bucket> {
	const hit = buckets.get(host.index);
	if (hit && (!hit.today || hit.today === today) && hit.index === host.index.version && hit.projects === host.projects.version) return hit.map;
	const map = new Map<string, Bucket>();
	const bucket = (path: string) => {
		let b = map.get(path);
		if (!b) { b = { tasks: [], schedules: [] }; map.set(path, b); }
		return b;
	};
	host.index.eachTask((task) => { for (const p of host.projects.allOfTask(task)) bucket(p.path).tasks.push(task); });
	let hasSeries = false;
	host.index.eachSchedule((s) => {
		hasSeries ||= !!s.series;
		for (const p of host.projects.ofLinks(s.links, s.path)) bucket(p.path).schedules.push(s);
	}, { from: '', to: today, upcoming: true });
	buckets.set(host.index, { index: host.index.version, projects: host.projects.version, today: hasSeries ? today : undefined, map });
	return map;
}

/** 待办排在时间线哪天：手账里显示在哪天就排哪天；没日期但做完（或取消）了的用那个日期 */
function feedDate(task: Task): string | undefined {
	return task.date ?? task.done ?? task.cancelled;
}

const min = (a: string | undefined, b: string | undefined) => (!a ? b : !b ? a : a < b ? a : b);
const max = (a: string | undefined, b: string | undefined) => (!a ? b : !b ? a : a > b ? a : b);

function summarize(host: ProjectsHost, project: Project, bucket: Bucket | undefined, today: string) {
	const tasks = bucket?.tasks ?? [];
	const schedules = bucket?.schedules ?? [];
	const milestoneList = tasks.filter((t) => t.milestone);
	const plain = tasks.filter((t) => !t.milestone && !isCancelled(t.status));
	let first: string | undefined, last: string | undefined, minutes = 0;
	let hasUpcoming = false;
	for (const t of tasks) {
		const d = feedDate(t);
		first = min(first, d);
		// 动静：勾掉或取消的那天；排在今天和以前的日期
		for (const x of [t.done, t.cancelled, t.date]) if (x && x <= today) last = max(last, x);
		if (isOpen(t.status) && t.date && t.date >= today) hasUpcoming = true;
		if (t.time && t.end && !t.focusRecorded) minutes += Math.max(0, toMinutes(t.end) - toMinutes(t.time));
	}
	for (const s of schedules) {
		first = min(first, s.date);
		if (s.date <= today) last = max(last, s.date);
		if ((s.endDate ?? s.date) >= today) hasUpcoming = true;
		if (!s.series || s.date <= today) {
			minutes += scheduleMinutes(s.series && s.endDate && s.endDate > today ? { ...s, endDate: today, end: '24:00' } : s);
		}
	}
	const everUsed = tasks.length + schedules.length > 0;
	const goal = host.index.projectGoal(project.path);
	const progress = progressOf(milestoneList, today, startOf(project.start, first, project.created), project.deadline);
	const summary: ProjectSummary = {
		project,
		category: projectCategory(project, host.settings.categories),
		goal: goal?.text ?? '',
		...(project.deadline ? { deadline: { date: project.deadline, daysLeft: diffDays(today, project.deadline), overdue: overdueDays(project.status, today, project.deadline) } } : {}),
		milestones: { done: progress.done, total: progress.total },
		tasks: { done: plain.filter((t) => isDone(t.status)).length, total: plain.length },
		schedules: { count: schedules.filter((s) => !s.focusRecorded && (!s.series || s.date <= today)).length, minutes },
		first, last,
		// 停滞多认一种动静：项目笔记自己最后修改的那天
		stalled: stalledDays({ status: project.status, lastActivity: max(last, project.modified <= today ? project.modified : undefined), hasUpcoming, everUsed }, today),
		cardSparkline: projectSparkline(activityOf(host, bucket, today), today),
	};
	const next = project.status === 'active' ? nextOpenTask(tasks) : undefined;
	if (next) summary.next = next;
	return { summary, tasks, schedules, milestoneList, goal, time: progress.time };
}

/** 归档按目录单列，原有状态在取消归档后继续生效。 */
export function projectsOverview(host: ProjectsHost, today = todayYmd()): Record<ProjectStatus | 'archived', ProjectSummary[]> {
	const map = collect(host, today);
	const out: Record<ProjectStatus | 'archived', ProjectSummary[]> = { active: [], paused: [], done: [], archived: [] };
	for (const project of host.projects.list(true)) {
		out[project.location?.archived ? 'archived' : project.status].push(summarize(host, project, map.get(project.path), today).summary);
	}
	const key = (s: ProjectSummary) => s.last ?? s.project.modified;
	for (const list of Object.values(out)) list.sort((a, b) => key(b).localeCompare(key(a)) || a.project.name.localeCompare(b.project.name));
	return out;
}

/** 每个项目的名字、分类色、是否进行中和每日活动：占比、关键数字、趋势共用。 */
function shareProjects(host: ProjectsHost, today: string): PortfolioProject[] {
	const map = collect(host, today);
	return host.projects.list().map((p) => ({ projectPath: p.path, name: p.name, active: p.status === 'active',
		color: categoryTone(projectCategory(p, host.settings.categories)), activity: activityOf(host, map.get(p.path), today) }));
}

/** 总览的近 30 天投入占比；与详情共用归集和每日活动缓存，不增加索引遍历或读盘。 */
export function projectsShare(host: ProjectsHost, today = todayYmd()): ProjectShare {
	return projectOverviewShare(shareProjects(host, today), today);
}

/** 总览的关键数字里要算的两项合计和「本周活跃」；「进行中」「没做完的待办」界面从 projectsOverview 直接得。 */
export function projectsFigures(host: ProjectsHost, today = todayYmd()): PortfolioFigures {
	return projectOverviewFigures(shareProjects(host, today), today, host.settings.weekStart ?? 1);
}

/** 总览的近 8 周跨项目趋势：每周一根柱，柱内一个项目一段。 */
export function projectsTrend(host: ProjectsHost, today = todayYmd()): OverviewTrend {
	return projectOverviewTrend(shareProjects(host, today), today, host.settings.weekStart ?? 1);
}

export interface UpcomingRow { node: UpcomingNode<Task>; project: Project; category: Category | null }

/** 总览的近期里程碑：进行中项目里没做完、有日期的里程碑和项目截止日，今天往后 30 天以内，过期的也在。 */
export function projectsUpcoming(host: ProjectsHost, today = todayYmd()): UpcomingRow[] {
	const map = collect(host, today);
	const active = host.projects.list().filter((p) => p.status === 'active');
	const byPath = new Map(active.map((p) => [p.path, p]));
	return upcomingNodes(active.map((p) => ({ path: p.path, deadline: p.deadline, milestones: (map.get(p.path)?.tasks ?? []).filter((t) => t.milestone) })), today)
		.map((node) => { const project = byPath.get(node.projectPath)!; return { node, project, category: projectCategory(project, host.settings.categories) }; });
}

export interface UpcomingScheduleRow { schedule: Schedule; projects: { project: Project; category: Category | null }[] }

/** 总览的近期日程：进行中项目上今天起 14 天内开始的，和已经开始还没结束的；挂几个项目也只出一条。 */
export function projectsSchedules(host: ProjectsHost, today = todayYmd()): UpcomingScheduleRow[] {
	const map = collect(host, today);
	const active = host.projects.list().filter((p) => p.status === 'active');
	const byPath = new Map(active.map((p) => [p.path, p]));
	return upcomingSchedules(active.map((p) => ({ path: p.path, schedules: map.get(p.path)?.schedules ?? [] })), today)
		.map(({ schedule, projectPaths }) => ({ schedule, projects: projectPaths.map((path) => { const project = byPath.get(path)!; return { project, category: projectCategory(project, host.settings.categories) }; }) }));
}

/** 单个项目：统计、里程碑、时间线的全部条目。同步，不读盘；不是项目返回 null */
export function projectDetail(host: ProjectsHost, path: string, today = todayYmd()): ProjectDetailModel | null {
	const project = host.projects.byPath(path);
	if (!project) return null;
	const { summary, tasks, schedules, milestoneList, goal, time } = summarize(host, project, collect(host, today).get(path), today);
	const activity = activityOf(host, collect(host, today).get(path), today);
	const items: FeedItem[] = [
		...tasks.map((task): FeedItem => ({ kind: task.milestone ? 'milestone' : 'task', date: feedDate(task), time: task.time, open: isOpen(task.status), task })),
		...schedules.map((schedule): FeedItem => ({ kind: 'schedule', date: schedule.date, time: schedule.start, open: (schedule.endDate ?? schedule.date) >= today, schedule })),
		// 期间名字和项目同名就跟项目走（现有行为），连着的几天合成一条，放在开始那天
		...host.index.spanRuns([project.name, project.shortName, ...project.aliases]).map((span): FeedItem => ({ kind: 'span', date: span.start, open: span.end >= today, span })),
	];
	return {
		...summary,
		heatmap: projectHeatmap(activity, today, host.settings.weekStart),
		trend: projectTrend(activity, today, host.settings.weekStart),
		milestoneTrack: projectMilestoneTrack(project, milestoneList, today),
		goalEditable: goal?.editable ?? true,
		goalSnapshot: goal ?? null,
		...(time === undefined ? {} : { time }),
		milestoneList: [...milestoneList].sort((a, b) => (a.date && b.date ? a.date.localeCompare(b.date) : a.date ? -1 : b.date ? 1 : 0) || a.line - b.line),
		items,
	};
}

/** 某天格子里的截止行：这天截止的项目（已完成的不画；新手引导沙盒内不混入真实项目） */
export function dayDeadlines(host: ProjectsHost, date: string, today = todayYmd()): { project: Project; category: Category | null; overdue: boolean }[] {
	if ((host.index as { sandboxed?: boolean }).sandboxed) return [];
	return host.projects.list().filter((p) => p.deadline === date && p.status !== 'done')
		.map((project) => ({ project, category: projectCategory(project, host.settings.categories), overdue: overdueDays(project.status, today, project.deadline) > 0 }));
}

/** 「本周重点」下面的提醒：进行中且很久没动、或已经超期的项目 */
export function stalledProjects(host: ProjectsHost, today = todayYmd()): { project: Project; category: Category | null; days: number; overdue: number }[] {
	if ((host.index as { sandboxed?: boolean }).sandboxed) return [];
	return projectsOverview(host, today).active.filter((s) => s.stalled > 0 || (s.deadline?.overdue ?? 0) > 0)
		.map((s) => ({ project: s.project, category: s.category, days: s.stalled, overdue: s.deadline?.overdue ?? 0 }));
}
