// 子任务的展开状态（跨组件共享；用 SvelteMap 而不是 $state，测试里的服务端渲染不用另外编译这一篇）。
// 有子待办的默认展开；只记用户手动收起的（collapsed）。scope 区分视图：侧栏、待办页、周八格各自收起。
import { SvelteMap } from 'svelte/reactivity';
import type { Task } from '../data/index';

export type SubScope = 'today' | 'todo' | 'week';

const collapsed = new SvelteMap<string, boolean>();
/** 正在输入的那一处：最多一处，键固定为 now */
const editing = new SvelteMap<'now', string>();

function keyOf(scope: SubScope, task: Task): string {
	return `${scope}\0${task.path}\0${task.line}`;
}

export function hasSubItems(task: Task): boolean {
	return !!task.subtasks?.length;
}

export function isSubOpen(scope: SubScope, task: Task): boolean {
	const key = keyOf(scope, task);
	return (hasSubItems(task) && !collapsed.get(key)) || editing.get('now') === key;
}

export function toggleSubOpen(scope: SubScope, task: Task): void {
	const key = keyOf(scope, task);
	const was = isSubOpen(scope, task);
	if (was) collapsed.set(key, true); else collapsed.delete(key);
	if (was && editing.get('now') === key) editing.delete('now');
}

/** 右键「添加子任务」：展开并打开输入框 */
export function startSubAdd(scope: SubScope, task: Task): void {
	const key = keyOf(scope, task);
	collapsed.delete(key);
	editing.set('now', key);
}

export function isSubAdding(scope: SubScope, task: Task): boolean {
	return editing.get('now') === keyOf(scope, task);
}

export function stopSubAdd(scope: SubScope, task: Task): void {
	if (editing.get('now') === keyOf(scope, task)) editing.delete('now');
}

/** 待办页输入框按 Tab 时的父待办：那天里刚加的那条（同字的取最后一条） */
export function subParent(tasks: Task[], text: string): Task | null {
	for (let i = tasks.length - 1; i >= 0; i--) {
		const task = tasks[i]!;
		if (task.description.trim().startsWith(text)) return task;
	}
	return null;
}

/** 提交输入框时取字：上一次写入还没结束（busy）返回 null，调用方原样留着输入框和字；否则返回去掉首尾空白的字（可能是空串） */
export function takeDraft(draft: string, busy: boolean): string | null {
	return busy ? null : draft.trim();
}
