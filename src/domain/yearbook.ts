// 全年计划本：一整年的页序和页内跳转目标（纯函数）。
// 页序：年总览 → My 100 → 1–12 月 → 覆盖全年每一天的周页（按用户的周首日，53 或 54 页）。
import { addDays, diffDays, weekNumber, weekStart, type Ymd } from './dates';

export type YearbookContent = 'records' | 'blank';
export type YearbookPage =
	| { kind: 'year'; year: number }
	| { kind: 'my100'; year: number }
	| { kind: 'month'; year: number; month: number }
	| { kind: 'week'; year: number; start: Ymd; end: Ymd; num: number; week: number };

export interface YearbookPlan { year: number; firstDay: 0 | 1; pages: YearbookPage[]; weekStarts: Ymd[] }

export const YEARBOOK_MIN_YEAR = 1900;
export const YEARBOOK_MAX_YEAR = 2199;
export const YEARBOOK_YEAR_PAGE = 0;
export const YEARBOOK_MY100_PAGE = 1;

export function validYearbookYear(year: number): boolean {
	return Number.isInteger(year) && year >= YEARBOOK_MIN_YEAR && year <= YEARBOOK_MAX_YEAR;
}

export function yearbookPlan(year: number, firstDay: 0 | 1): YearbookPlan {
	const pages: YearbookPage[] = [{ kind: 'year', year }, { kind: 'my100', year }];
	for (let month = 1; month <= 12; month++) pages.push({ kind: 'month', year, month });
	const weekStarts: Ymd[] = [];
	const last = `${year}-12-31`;
	for (let start = weekStart(`${year}-01-01`, firstDay); start <= last; start = addDays(start, 7)) weekStarts.push(start);
	weekStarts.forEach((start, index) => pages.push({ kind: 'week', year, start, end: addDays(start, 6), num: weekNumber(start, firstDay), week: index }));
	return { year, firstDay, pages, weekStarts };
}

export function monthPageIndex(month: number): number {
	return 1 + Math.min(12, Math.max(1, month));
}

/** 日期所在的周页；不在本年计划本里的日期返回 null。 */
export function weekPageIndex(plan: YearbookPlan, date: Ymd): number | null {
	const first = plan.weekStarts[0];
	if (!first) return null;
	const offset = Math.floor(diffDays(first, date) / 7);
	if (offset < 0 || offset >= plan.weekStarts.length) return null;
	return 14 + offset;
}

/** 周页所属月份：跨年的首尾周归到本年那一侧的月份。 */
export function weekMonth(page: Extract<YearbookPage, { kind: 'week' }>): number {
	const startYear = Number(page.start.slice(0, 4));
	if (startYear < page.year) return 1;
	return Number(page.start.slice(5, 7));
}

// 二十四节气（2001–2099，寿星公式 + 已知例外）。超出范围不显示。
const TERMS: readonly [string, number][] = [
	['小寒', 5.4055], ['大寒', 20.12], ['立春', 3.87], ['雨水', 18.73], ['惊蛰', 5.63], ['春分', 20.646],
	['清明', 4.81], ['谷雨', 20.1], ['立夏', 5.52], ['小满', 21.04], ['芒种', 5.678], ['夏至', 21.37],
	['小暑', 7.108], ['大暑', 22.83], ['立秋', 7.5], ['处暑', 23.13], ['白露', 7.646], ['秋分', 23.042],
	['寒露', 8.318], ['霜降', 23.438], ['立冬', 7.438], ['小雪', 22.36], ['大雪', 7.18], ['冬至', 21.94],
];
// 键为「年份-节气序号」，序号对应上表（0 = 小寒）。
const TERM_FIX: Record<string, number> = {
	'2019-0': -1, '2082-1': 1, '2026-3': -1, '2084-5': 1, '2008-9': 1, '2016-12': 1,
	'2002-14': 1, '2089-19': 1, '2089-20': 1, '2021-23': -1,
};

/** 一年里每个节气落在哪天：{ 'YYYY-MM-DD': '立春' }。 */
export function solarTerms(year: number): Map<Ymd, string> {
	const result = new Map<Ymd, string>();
	if (year < 2001 || year > 2099) return result;
	const y = year - 2000;
	TERMS.forEach(([name, c], index) => {
		const month = Math.floor(index / 2) + 1;
		const leap = index < 4 ? Math.floor((y - 1) / 4) : Math.floor(y / 4);
		const day = Math.floor(y * 0.2422 + c) - leap + (TERM_FIX[`${year}-${index}`] ?? 0);
		result.set(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, name);
	});
	return result;
}
