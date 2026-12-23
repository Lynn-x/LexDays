// 什么时候显示、什么算过期（纯函数）。
import { isOpen } from './task';

/** 显式日期优先，没写时日记里的待办继承所在日记的日期。 */
export function taskDate(due: string | undefined, isDaily: boolean, noteDate: string | undefined): string | undefined {
	return due ?? (isDaily ? noteDate : undefined);
}

/** 日期链接从支持它的版本首次运行那天起算，其他待办仍从安装日算起。 */
export function isOverdue(t: { date?: string; status: string; dueFromLink?: boolean }, today: string, since: string, linkSince?: string): boolean {
	const start = t.dueFromLink && linkSince ? linkSince : since;
	return !!t.date && t.date < today && (!start || t.date >= start) && isOpen(t.status);
}

/** 侧栏「已过期」默认显示几条，多的折叠 */
export const OVERDUE_PREVIEW = 3;
