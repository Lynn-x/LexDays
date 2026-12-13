// 拖动改期（日记模板设计第八节）：从侧栏、周视图、月视图拖一条待办，松手在周视图某天或月历某天，就改到那天。
// 用浏览器自带的拖放（HTML5 drag and drop），不引库。
import type LexDaysPlugin from '../main';
import type { Task } from '../data/index';
import { schedulePath, type Schedule } from '../domain/schedule';
import { toMinutes } from '../domain/timeline';

let dragged: Task | null = null;
/** 拖的是日程（11-27 用户：「日程无法拖动」） */
let draggedSched: { s: Schedule; path: string } | null = null;

export function startDrag(e: DragEvent, task: Task): void {
	dragged = task;
	draggedSched = null;
	e.dataTransfer?.setData('text/plain', task.display || task.description);
	if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
}

export function startDragSchedule(e: DragEvent, plugin: LexDaysPlugin, s: Schedule): void {
	const path = schedulePath(s, plugin.index);
	if (!path) { e.preventDefault(); return; }
	dragged = null;
	draggedSched = { s, path };
	e.dataTransfer?.setData('text/plain', s.title);
	if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
}

export function endDrag(): void {
	dragged = null;
	draggedSched = null;
}

export function isDragging(): boolean {
	return dragged !== null || draggedSched !== null;
}

export function isDraggingInboxTask(): boolean {
	return !!dragged && !dragged.date && !dragged.isDaily;
}

/** 当前拖动项自身时长（分钟）；无有效结束钟点时默认 60 分钟。 */
export function dragDuration(): number {
	if (dragged?.time && dragged.end) {
		const diff = toMinutes(dragged.end) - toMinutes(dragged.time);
		if (diff > 0) return diff;
	}
	if (draggedSched?.s.start && draggedSched.s.end && (!draggedSched.s.endDate || draggedSched.s.endDate === draggedSched.s.date)) {
		const diff = toMinutes(draggedSched.s.end) - toMinutes(draggedSched.s.start);
		if (diff > 0) return diff;
	}
	return 60;
}

/** 松手在时间轴某个钟点（或「全天」那条，time 为 null）：改日期和钟点 */
export function dropAt(plugin: LexDaysPlugin, date: string, time: string | null): void {
	const task = dragged, sc = draggedSched;
	dragged = null;
	draggedSched = null;
	if (task) void plugin.actions.rescheduleAt(task, date, time);
	// 日程拖到「全天」那条：只换日期、钟点不变
	else if (sc) void plugin.actions.moveSchedule(sc.s, sc.path, date, time);
}

/** 松手在某天：改到那天（规则见 Actions.reschedule） */
export function dropOn(plugin: LexDaysPlugin, date: string): void {
	const task = dragged, sc = draggedSched;
	dragged = null;
	draggedSched = null;
	if (task && task.date !== date) void plugin.actions.reschedule(task, date);
	else if (sc && sc.s.date !== date) void plugin.actions.moveSchedule(sc.s, sc.path, date);
}
