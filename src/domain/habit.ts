// 习惯的规则（纯函数）：日记模板设计第十二节。
import { weekday } from './dates';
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

export function toggleInList(list: unknown, name: string): string[] {
	const arr = Array.isArray(list) ? list.map(String) : typeof list === 'string' && list ? [list] : [];
	return arr.includes(name) ? arr.filter((x) => x !== name) : [...arr, name];
}

export function habitNote(h: { frequency: string; start: string; end: string; sidebar: boolean }, lang: Lang = 'zh'): string {
	const key = (name: '频率' | '开始' | '结束' | '显示在侧栏') => propertyKey({}, name, lang);
	return ['---', `${key('频率')}: ${frequencyForLanguage(h.frequency, lang)}`, `${key('开始')}: ${h.start}`,
		`${key('结束')}: ${h.end}`, `${key('显示在侧栏')}: ${h.sidebar}`, '---', ''].join('\n');
}
