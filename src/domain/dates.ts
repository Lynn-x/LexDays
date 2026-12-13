// 日期工具（纯函数）。数据层一律用 'YYYY-MM-DD' 字符串，按本地时区算。

export type Ymd = string;

const pad = (n: number) => String(n).padStart(2, '0');

export function ymd(d: Date): Ymd {
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function toDate(s: Ymd): Date {
	const [y, m, d] = s.split('-').map(Number);
	return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12);
}

export function todayYmd(now: Date = new Date()): Ymd {
	return ymd(now);
}

export function addDays(s: Ymd, n: number): Ymd {
	const d = toDate(s);
	d.setDate(d.getDate() + n);
	return ymd(d);
}

/** 纸本清单行尾的短日期；行内只有月份和日期。 */
export function numericMonthDay(date: Ymd): string {
	return Number(date.slice(5, 7)) + '/' + Number(date.slice(8));
}

/** 0＝周日 … 6＝周六 */
export function weekday(s: Ymd): number {
	return toDate(s).getDay();
}

/** 这一周的第一天。firstDay：1＝周一，0＝周日 */
export function weekStart(s: Ymd, firstDay: 0 | 1): Ymd {
	const diff = (weekday(s) - firstDay + 7) % 7;
	return addDays(s, -diff);
}

export function weekDays(s: Ymd, firstDay: 0 | 1): Ymd[] {
	const start = weekStart(s, firstDay);
	return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** ISO 周数（周一开头的那一周里取周四所在年） */
export function isoWeek(s: Ymd): { year: number; week: number } {
	const d = toDate(s);
	const day = (d.getDay() + 6) % 7;
	d.setDate(d.getDate() - day + 3);
	const year = d.getFullYear();
	const jan4 = new Date(year, 0, 4, 12);
	const jan4day = (jan4.getDay() + 6) % 7;
	const week1 = new Date(year, 0, 4 - jan4day, 12);
	const week = 1 + Math.round((d.getTime() - week1.getTime()) / (7 * 86400000));
	return { year, week };
}

/** 一周的周数：周一开头用 ISO 周；周日开头用这周周一的 ISO 周 */
export function weekNumber(s: Ymd, firstDay: 0 | 1): number {
	const start = weekStart(s, firstDay);
	return isoWeek(firstDay === 1 ? start : addDays(start, 1)).week;
}

export function diffDays(a: Ymd, b: Ymd): number {
	return Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400000);
}

const CN_DAY = ['初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
	'十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
	'廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];

let lunarFmt: Intl.DateTimeFormat | null | undefined;

/** 农历：浏览器自带的中国历。返回 { month: '十月', day: '十八' }；不支持时返回 null */
export function lunarParts(s: Ymd): { month: string; day: string } | null {
	if (lunarFmt === undefined) {
		try {
			lunarFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' });
		} catch {
			lunarFmt = null;
		}
	}
	if (!lunarFmt) return null;
	const parts = lunarFmt.formatToParts(toDate(s));
	const month = parts.find((p) => p.type === 'month')?.value ?? '';
	const dayNum = Number(parts.find((p) => p.type === 'day')?.value);
	if (!month || !dayNum) return null;
	return { month, day: CN_DAY[dayNum - 1] ?? String(dayNum) };
}

/** 格子里的农历小字：初一写月份（「十月」），其余写日（「十八」） */
export function lunarShort(s: Ymd): string {
	const p = lunarParts(s);
	if (!p) return '';
	return p.day === '初一' ? p.month : p.day;
}

/** 完整农历：「十月十八」 */
export function lunarFull(s: Ymd): string {
	const p = lunarParts(s);
	return p ? p.month + p.day : '';
}

export function hhmm(now: Date = new Date()): string {
	return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** 加减几个月，日子超出就落到那个月最后一天 */
export function addMonths(s: Ymd, n: number): Ymd {
	const d = toDate(s);
	const day = d.getDate();
	d.setDate(1);
	d.setMonth(d.getMonth() + n);
	const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
	d.setDate(Math.min(day, last));
	return ymd(d);
}

export function daysInMonth(year: number, month: number): number {
	return new Date(year, month, 0).getDate();
}

/** 日历选择器的一页：ym = 'YYYY-MM'，固定 6 周 × 7 天（翻月时高度不跳），含前后月补位；每周从 firstDay 开始 */
export function monthGrid(ym: string, firstDay: 0 | 1): Ymd[][] {
	const start = weekStart(`${ym}-01`, firstDay);
	return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)));
}
