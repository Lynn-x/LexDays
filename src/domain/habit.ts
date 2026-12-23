// 习惯的规则（纯函数）。
import { addDays, diffDays, weekday } from './dates';
import { frequencyValue, frequencyForLanguage, propertyKey } from './properties';
import type { Lang } from '../i18n';

export const HABIT_PROP = '习惯';

export interface Habit {
	name: string;
	path: string;
	frequency: string;
	start?: string;
	end?: string;
	sidebar: boolean;
	tags: string[];
}

/** 侧栏只列「今天在起止日期之内、且勾了显示在侧栏」的习惯；频率是工作日的，周末不列 */
export function habitsForDay(habits: Habit[], date: string): Habit[] {
	const wd = weekday(date);
	return habits.filter((h) => h.sidebar
		&& (!h.start || h.start <= date)
		&& (!h.end || date <= h.end)
		&& !(frequencyValue(h.frequency) === '工作日' && (wd === 0 || wd === 6)));
}

function entries(list: unknown): string[] {
	return Array.isArray(list) ? list.map(String) : typeof list === 'string' ? list.split(/[,\s]+/).filter(Boolean) : [];
}
const label = (s: string) => s.trim().replace(/^#/, '').trim();
export function asList(list: unknown): string[] {
	return entries(list).map(label).filter(Boolean);
}

export function toggleInList(list: unknown, name: string): string[] {
	const arr = entries(list);
	const rest = arr.filter(x => label(x) !== name);
	return rest.length < arr.length ? rest : [...arr, name];
}

export function habitNote(h: { frequency: string; start: string; end: string; sidebar: boolean }, lang: Lang = 'zh'): string {
	const key = (name: '频率' | '开始' | '结束' | '显示在侧栏') => propertyKey({}, name, lang);
	return ['---', `${key('频率')}: ${frequencyForLanguage(h.frequency, lang)}`, `${key('开始')}: ${h.start}`,
		`${key('结束')}: ${h.end}`, `${key('显示在侧栏')}: ${h.sidebar}`, '---', ''].join('\n');
}

// ---------- 频率：每天、工作日、每周 N 次、每 N 天 ----------

export type Frequency =
	| { kind: 'daily' }
	| { kind: 'weekdays' }
	| { kind: 'weekly'; n: number }
	| { kind: 'interval'; n: number };

export function parseFrequency(value: unknown): Frequency {
	const v = frequencyValue(value);
	if (v === '工作日') return { kind: 'weekdays' };
	const weekly = /^每周(\d+)次$/.exec(v);
	if (weekly) return { kind: 'weekly', n: Number(weekly[1]) };
	const every = /^每(\d+)天$/.exec(v);
	if (every) return { kind: 'interval', n: Number(every[1]) };
	return { kind: 'daily' };
}

/** 写进习惯笔记的中文原值（frequencyForLanguage 再按文件语言换成英文） */
export function frequencyText(f: Frequency): string {
	if (f.kind === 'weekdays') return '工作日';
	if (f.kind === 'weekly') return `每周${Math.min(7, Math.max(1, Math.round(f.n)))}次`;
	if (f.kind === 'interval') return f.n >= 2 ? `每${Math.round(f.n)}天` : '每天';
	return '每天';
}

const isWeekend = (date: string) => { const wd = weekday(date); return wd === 0 || wd === 6; };

/** 习惯在 from..to（含两端，已按起止日期截好）里该打几次卡；没有有效日子时为 0 */
export function expectedCheckins(f: Frequency, from: string, to: string): number {
	if (to < from) return 0;
	const days = diffDays(from, to) + 1;
	if (f.kind === 'weekdays') {
		let n = 0;
		for (let d = from; d <= to; d = addDays(d, 1)) if (!isWeekend(d)) n++;
		return n;
	}
	if (f.kind === 'weekly') return Math.max(1, Math.round((f.n * days) / 7));
	if (f.kind === 'interval') return Math.ceil(days / f.n);
	return days;
}

/** 习惯起止日期和 from..to 的交集；不相交返回 null */
export function activeRange(h: { start?: string; end?: string }, from: string, to: string): [string, string] | null {
	const a = h.start && h.start > from ? h.start : from;
	const b = h.end && h.end < to ? h.end : to;
	return a <= b ? [a, b] : null;
}

/** 已归档：结束日期在今天之前（右键「归档」就是把结束日期设成昨天） */
export function isArchived(h: { end?: string }, today: string): boolean {
	return !!h.end && h.end < today;
}

/**
 * 月视图要不要列这个习惯：起止日期和这个月不相交的不列；
 * 已归档的习惯，本月和以后的月份不列，过去的月份当月打过卡才列（照实保留历史手账）。
 */
export function showHabitInMonth(h: { start?: string; end?: string }, first: string, last: string, today: string, checkins: number): boolean {
	if (!activeRange(h, first, last)) return false;
	if (!isArchived(h, today)) return true;
	return last < today && checkins >= 1;
}
