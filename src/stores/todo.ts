import type LexDaysPlugin from '../main';
import { INBOX_NOTE_PATH, type Task } from '../data/index';
import { addDays, addMonths, todayYmd, weekStart, weekNumber, weekday, numericMonthDay } from '../domain/dates';
import { projectCategory, categoryTone } from '../domain/category';
import { isOverdue } from '../domain/rules';
import { isDone, isOpen } from '../domain/task';
import { t, words } from '../i18n';

type Dimension = 'week' | 'month' | 'projects';
export type TodoShortcut = 'today' | 'tomorrow' | 'week' | 'month';

export function shortcutDate(choice: TodoShortcut, anchor: string, firstDay: 0 | 1, today: string): string {
	switch (choice) {
		case 'today': return today;
		case 'tomorrow': return addDays(today, 1);
		case 'week': return addDays(weekStart(anchor, firstDay), 6);
		case 'month': return addDays(addMonths(anchor.slice(0, 7) + '-01', 1), -1);
	}
}

export interface TodoGroup {
	key: string;
	title: string;
	sub?: string;
	today?: boolean;
	warn?: boolean;
	tone?: string;
	rows: Task[];
}

function projectGroups(plugin: LexDaysPlugin, rows: Task[]): TodoGroup[] {
	const byProject = new Map<string, TodoGroup>();
	const unassigned: TodoGroup = { key: '', title: t('没有项目'), rows: [] };
	for (const task of rows) {
		const owners = plugin.projects.allOfTask(task);
		if (!owners.length) unassigned.rows.push(task);
		for (const p of owners) {
			const group = byProject.get(p.path) ?? { key: p.path, title: p.shortName || p.name,
				tone: categoryTone(projectCategory(p, plugin.settings.categories)), rows: [] };
			group.rows.push(task);
			byProject.set(p.path, group);
		}
	}
	return [...[...byProject.values()].sort((a, b) => a.title.localeCompare(b.title)), unassigned];
}

// 同篇笔记插入一行会改变后面所有行号。相同正文和排期的待办按原文中的出现顺序区分。
function rowKeys(rows: Task[]): Map<Task, string> {
	const occurrences = new Map<string, number>();
	return new Map(rows.map((task) => {
		const key = [task.path, task.date, task.description].join('\0');
		const occurrence = occurrences.get(key) ?? 0;
		occurrences.set(key, occurrence + 1);
		return [task, key + '\0' + occurrence];
	}));
}

export function todoModel(plugin: LexDaysPlugin, mode: Dimension, anchor: string, today = todayYmd(),
	previous?: ReadonlyMap<string, number>) {
	const rows: Task[] = [];
	plugin.index.eachTask((task) => { if (isDone(task.status) || isOpen(task.status)) rows.push(task); });
	rows.sort((a, b) => Number(!a.date) - Number(!b.date) || (a.date ?? '').localeCompare(b.date ?? '') || (a.time ?? '').localeCompare(b.time ?? '')
		|| a.path.localeCompare(b.path) || a.line - b.line);
	const groups: TodoGroup[] = [];
	const positions = new Map<string, number>();
	let projects: TodoGroup[] = [];
	let completed: Task[] = [];
	let inbox: Task[] = [];
	let scoped = rows;
	if (mode === 'projects') {
		groups.push(...projectGroups(plugin, rows));
	} else {
		const firstDay = plugin.settings.weekStart;
		const start = mode === 'week' ? weekStart(anchor, firstDay) : anchor.slice(0, 7) + '-01';
		const end = shortcutDate(mode, anchor, firstDay, today);
		const current = start <= today && today <= end;
		scoped = rows.filter((r) => r.date && r.date >= start && r.date <= end);
		const keys = rowKeys(rows);
		const retained = new Map<Task, number>();
		for (const [task, key] of keys) {
			const position = previous?.get(key);
			if (position !== undefined && isDone(task.status)) retained.set(task, position);
		}
		const listed = (r: Task) => isOpen(r.status) || retained.has(r);
		completed = scoped.filter((r) => isDone(r.status) && !retained.has(r));
		// 刚勾选的行照原排期分组和排序；复选框和进度始终使用索引里的真实状态。
		const { overdueSince, linkOverdueSince } = plugin.settings;
		const isLate = (r: Task) => current && isOverdue(retained.has(r) ? { ...r, status: ' ' } : r, today, overdueSince, linkOverdueSince);
		const late = (mode === 'week' ? rows : scoped).filter(isLate);
		if (late.length) groups.push({ key: 'overdue', title: t('已过期'), warn: true, rows: late });
		const scheduled = scoped.filter((r) => listed(r) && !isLate(r));
		if (mode === 'week') {
			const now = scheduled.filter((r) => r.date === today);
			if (now.length) groups.push({ key: 'today', title: t('今天'), sub: words.weekday(weekday(today)) + ' ' + numericMonthDay(today), today: true, rows: now });
			const rest = current ? scheduled.filter((r) => r.date! > today) : scheduled;
			if (rest.length) groups.push({ key: 'week', title: current ? t('接下来') : t('本周'), sub: current ? t('本周内') : undefined, rows: rest });
		} else {
			projects = projectGroups(plugin, scoped).filter((g) => g.rows.length);
			for (let date = start; date <= end;) {
				const weekEnd = addDays(weekStart(date, firstDay), 6);
				const last = weekEnd < end ? weekEnd : end;
				const tasks = scheduled.filter((r) => r.date! >= date && r.date! <= last);
				const active = date <= today && today <= last;
				const number = t('第 {n} 周', { n: weekNumber(date, firstDay) });
				if (tasks.length) groups.push({ key: date, title: active ? t('本周') : number, today: active,
					sub: (active ? number + ' ' : '') + numericMonthDay(date) + '–' + numericMonthDay(last), rows: tasks });
				date = addDays(last, 1);
			}
		}
		const s = plugin.settings;
		const eligible = plugin.index.inbox({ since: s.overdueSince, exclude: s.inboxExclude, hidden: s.inboxHidden }, listed).items.filter((r) => !r.date);
		const pending = eligible.filter((r) => isOpen(r.status));
		// 新录入的行紧跟输入框，即使收集箱已经有几页也能马上排期。
		inbox = [...pending.filter((r) => r.path === INBOX_NOTE_PATH).reverse(), ...pending.filter((r) => r.path !== INBOX_NOTE_PATH)];
		// 收集箱按文件修改时间排序。写回会改变它，因此刚完成的行沿用原来的位置。
		const checkedInbox = eligible.filter((r) => retained.has(r)).map((task) => ({ task, at: retained.get(task)! }));
		for (const { task, at } of checkedInbox.sort((a, b) => a.at - b.at)) inbox.splice(at, 0, task);
		for (const list of [...groups.map((g) => g.rows), inbox]) {
			list.forEach((task, position) => positions.set(keys.get(task)!, position));
		}
	}
	return { groups, projects, completed, inbox, positions, done: scoped.filter((r) => isDone(r.status)).length, total: scoped.length };
}

export function filterTodo(model: ReturnType<typeof todoModel>, project: string | null, openOnly: boolean) {
	const selected = project === null ? null : new Set(model.projects.find((p) => p.key === project)?.rows);
	const visible = (rows: Task[]) => rows.filter((r) => (!selected || selected.has(r)) && (!openOnly || isOpen(r.status)));
	return {
		groups: model.groups.map((g) => ({ ...g, rows: visible(g.rows) })).filter((g) => g.rows.length),
		completed: openOnly ? [] : visible(model.completed),
		inbox: openOnly ? model.inbox.filter((r) => isOpen(r.status)) : model.inbox,
	};
}
