// 重复日期只做可确定的规则；不猜带星期、自然语言等未支持的修饰。
import { addDays, toDate, weekday, ymd } from './dates';

export const REPEATS = {
	daily: 'every day', weekday: 'every weekday', weekly: 'every week',
	biweekly: 'every 2 weeks', monthly: 'every month', yearly: 'every year',
} as const;

export interface RepeatRule {
	unit: 'day' | 'weekday' | 'week' | 'month' | 'year';
	every: number;
	whenDone: boolean;
	until?: string;
}

export function parseRepeat(rule: string): RepeatRule | null {
	const m = /^every (?:(\d+) )?(day|weekday|week|month|year)(s)?( when done)?(?: until (\d{4}-\d{2}-\d{2}))?$/i.exec(rule.trim());
	if (!m) return null;
	const every = Number(m[1] ?? 1);
	if (!Number.isSafeInteger(every) || every < 1 || (m[2]!.toLowerCase() === 'weekday' && (m[1] || m[3]))) return null;
	if (m[5] && !validDate(m[5])) return null;
	return { unit: m[2]!.toLowerCase() as RepeatRule['unit'], every, whenDone: !!m[4], ...(m[5] ? { until: m[5] } : {}) };
}

export function validDate(s: string): boolean {
	return /^\d{4}-\d{2}-\d{2}$/.test(s) && ymd(toDate(s)) === s;
}

export function nextDate(rule: string, base: string, today: string): string | null {
	const r = parseRepeat(rule);
	if (!r || !validDate(base) || !validDate(today)) return null;
	const origin = r.whenDone ? today : base;
	const advance = (date: string): string => {
		if (r.unit === 'weekday') {
			let d = addDays(date, 1);
			while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, 1);
			return d;
		}
		if (r.unit === 'day' || r.unit === 'week') return addDays(date, r.every * (r.unit === 'week' ? 7 : 1));
		const d = toDate(date);
		const day = toDate(origin).getDate();
		d.setDate(1);
		if (r.unit === 'month') d.setMonth(d.getMonth() + r.every);
		else d.setFullYear(d.getFullYear() + r.every);
		const last = new Date(d.getFullYear(), d.getMonth() + 1, 0, 12).getDate();
		d.setDate(Math.min(day, last));
		return ymd(d);
	};
	let next = advance(origin);
	while (next < today) {
		const previous = next;
		next = advance(next);
		if (next <= previous) return null;
	}
	return validDate(next) && (!r.until || next <= r.until) ? next : null;
}
