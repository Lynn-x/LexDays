// 什么时候显示、什么算过期（纯函数）。日记模板设计第三节、PRD 不做清单。
import { isOpen } from './task';

/** 待办在哪天显示：写了 📅 就是那天；没写时日记里的＝那篇日记的日期，别处的＝无日期 */
export function taskDate(due: string | undefined, isDaily: boolean, noteDate: string | undefined): string | undefined {
	return due ?? (isDaily ? noteDate : undefined);
}

/** 已过期：日期在今天以前、还开着，且不早于「从哪天算起」（不批量迁移旧待办，从装插件那天起算） */
export function isOverdue(t: { date?: string; status: string }, today: string, since: string): boolean {
	return !!t.date && t.date < today && (!since || t.date >= since) && isOpen(t.status);
}

/** 侧栏「已过期」默认显示几条，多的折叠（docs/BACKLOG.md 11-26） */
export const OVERDUE_PREVIEW = 3;
