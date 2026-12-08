// Full Calendar / Time Ruler 的适配只在解析边界；raw 保留供定位和写回。
import { addDays, toDate, ymd } from './dates';

const FIELD = /\[\s*(startTime|endTime|allDay|date|endDate)\s*::\s*([^\x5B\x5D]*?)\s*\]|\(\s*(startTime|endTime|allDay|date|endDate)\s*::\s*([^()]*?)\s*\)/gi;
export function calendarDate(value: unknown): string | undefined {
	if (value instanceof Date && Number.isFinite(value.getTime())) value = value.toISOString().slice(0, 10);
	return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && ymd(toDate(value)) === value ? value : undefined;
}
export function calendarTime(value: unknown): string | undefined {
	return typeof value === 'string' && /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(value) ? value.padStart(5, '0') : undefined;
}
/** FullCalendar endDate 是 exclusive；相等/倒置时按开始日一天兜底。
 * https://fullcalendar.io/docs/event-parsing#events-and-dates */
export function calendarLastDay(start: string, end?: string): string {
	return end && end > start ? addDays(end, -1) : start;
}
export function calendarFields(text: string) {
	const fields: Record<string, string> = {};
	const clean = text.replace(FIELD, (_m, a: string, b: string, c: string, d: string) => {
		fields[(a ?? c).toLowerCase()] = (b ?? d).trim(); return '';
	}).replace(/ {2,}/g, ' ').trim();
	const allDay = fields.allday?.toLowerCase() === 'true';
	const date = calendarDate(fields.date), endDate = calendarDate(fields.enddate);
	return { clean, start: allDay ? undefined : calendarTime(fields.starttime), end: allDay ? undefined : calendarTime(fields.endtime),
		allDay, date, endDate: allDay ? date ? calendarLastDay(date, endDate) : endDate ? addDays(endDate, -1) : undefined : endDate,
		fields: [...text.matchAll(FIELD)].map((m) => m[0]) };
}

/** 钟点编辑仍保留原字段语法。 */
export function calendarClock(text: string, start: string | null, end?: string | null): string {
	let hasEnd = false;
	const next = text.replace(FIELD, (raw, a: string, _b: string, c: string) => {
		const key = (a ?? c).toLowerCase();
		if (key !== 'starttime' && key !== 'endtime') return raw;
		if (key === 'endtime') hasEnd = true;
		const value = key === 'starttime' ? start : start ? end : null;
		return value === undefined ? raw : value === null ? '' : raw.replace(/(::\s*)[^\])]+/, `$1${value}`);
	}).trim();
	return start && end && !hasEnd ? `${next} [endTime:: ${end}]` : next;
}
