// 习惯的打卡统计（纯函数）：只读每天日记属性「习惯」里的打卡和习惯笔记的频率、起止日期，不另存数据。
// 连续按频率算单位：每天 / 工作日按天，每周 N 次按周，每 N 天按次（两次打卡间隔不超过 N 天算连着）。
import { addDays, daysInMonth, diffDays, weekStart, weekday } from './dates';
import { activeRange, expectedCheckins, type Frequency } from './habit';

export type StreakUnit = 'day' | 'week' | 'time';

export interface HabitStats {
	/** 近 30 天（含今天）完成率 0–100；这段时间习惯不在起止日期内为 null */
	rate30: number | null;
	/** 选中年份里打卡的天数 */
	yearDays: number;
	current: number;
	longest: number;
	unit: StreakUnit;
}

export interface HabitInput {
	frequency: Frequency;
	start?: string;
	end?: string;
}

export type DotState = 'on' | 'off' | 'fu' | 'out' | 'none';

export interface HabitYear {
	year: number;
	/** 12 行 × 31 列；none 表示这个月没有这一天 */
	rows: { month: number; cells: { date: string; state: DotState }[]; count: number }[];
	total: number;
}

const unitOf = (f: Frequency): StreakUnit => (f.kind === 'weekly' ? 'week' : f.kind === 'interval' ? 'time' : 'day');
const weekend = (d: string) => { const w = weekday(d); return w === 0 || w === 6; };
const sorted = (set: ReadonlySet<string>) => [...set].sort();

function dayStreaks(h: HabitInput, checked: ReadonlySet<string>, today: string): { current: number; longest: number } {
	const all = sorted(checked);
	if (!all.length) return { current: 0, longest: 0 };
	const skip = (d: string) => h.frequency.kind === 'weekdays' && weekend(d);
	let longest = 0, run = 0;
	for (let d = all[0]!; d <= today; d = addDays(d, 1)) {
		if (skip(d)) continue;
		if (checked.has(d)) longest = Math.max(longest, ++run);
		else if (d !== today) run = 0;
	}
	// 今天还没打卡不算断：从昨天往回数
	let current = 0;
	let d = checked.has(today) ? today : addDays(today, -1);
	for (; d >= all[0]!; d = addDays(d, -1)) {
		if (skip(d)) continue;
		if (!checked.has(d)) break;
		current++;
	}
	return { current, longest };
}

function weekStreaks(n: number, checked: ReadonlySet<string>, today: string, firstDay: 0 | 1): { current: number; longest: number } {
	const all = sorted(checked);
	if (!all.length) return { current: 0, longest: 0 };
	const counts = new Map<string, number>();
	for (const d of all) if (d <= today) { const w = weekStart(d, firstDay); counts.set(w, (counts.get(w) ?? 0) + 1); }
	const met = (w: string) => (counts.get(w) ?? 0) >= n;
	const thisWeek = weekStart(today, firstDay);
	let longest = 0, run = 0;
	for (let w = weekStart(all[0]!, firstDay); w <= thisWeek; w = addDays(w, 7)) {
		if (met(w)) longest = Math.max(longest, ++run);
		else if (w !== thisWeek) run = 0;
	}
	// 本周还没凑够不算断：从上周往回数
	let current = 0;
	for (let w = met(thisWeek) ? thisWeek : addDays(thisWeek, -7); w >= weekStart(all[0]!, firstDay); w = addDays(w, -7)) {
		if (!met(w)) break;
		current++;
	}
	return { current, longest };
}

function intervalStreaks(n: number, checked: ReadonlySet<string>, today: string): { current: number; longest: number } {
	const all = sorted(checked).filter((d) => d <= today);
	if (!all.length) return { current: 0, longest: 0 };
	let longest = 1, run = 1;
	for (let i = 1; i < all.length; i++) {
		run = diffDays(all[i - 1]!, all[i]!) <= n ? run + 1 : 1;
		longest = Math.max(longest, run);
	}
	// 离上次打卡还没超过 N 天，连续还在
	const current = diffDays(all[all.length - 1]!, today) <= n ? run : 0;
	return { current, longest };
}

export function habitStats(h: HabitInput, checked: ReadonlySet<string>, today: string, year: number, firstDay: 0 | 1 = 1): HabitStats {
	const f = h.frequency;
	const streak = f.kind === 'weekly' ? weekStreaks(f.n, checked, today, firstDay)
		: f.kind === 'interval' ? intervalStreaks(f.n, checked, today)
		: dayStreaks(h, checked, today);
	const range = activeRange(h, addDays(today, -29), today);
	let rate30: number | null = null;
	if (range) {
		let done = 0;
		for (let d = range[0]; d <= range[1]; d = addDays(d, 1)) if (checked.has(d) && !(f.kind === 'weekdays' && weekend(d))) done++;
		const expected = expectedCheckins(f, range[0], range[1]);
		rate30 = expected > 0 ? Math.min(100, Math.round((100 * done) / expected)) : null;
	}
	const prefix = `${year}-`;
	let yearDays = 0;
	for (const d of checked) if (d.startsWith(prefix) && d <= today) yearDays++;
	return { rate30, yearDays, ...streak, unit: unitOf(f) };
}

/** 一年 12 个月 × 31 天的打卡点阵和每月打卡次数 */
export function habitYear(h: HabitInput, checked: ReadonlySet<string>, today: string, year: number): HabitYear {
	let total = 0;
	const rows = Array.from({ length: 12 }, (_, mi) => {
		const month = mi + 1;
		const nDays = daysInMonth(year, month);
		let count = 0;
		const cells = Array.from({ length: 31 }, (_, di) => {
			const date = `${year}-${String(month).padStart(2, '0')}-${String(di + 1).padStart(2, '0')}`;
			if (di >= nDays) return { date, state: 'none' as const };
			if (checked.has(date) && date <= today) { count++; return { date, state: 'on' as const }; }
			if (date > today) return { date, state: 'fu' as const };
			if ((h.start && date < h.start) || (h.end && date > h.end)) return { date, state: 'out' as const };
			return { date, state: 'off' as const };
		});
		total += count;
		return { month, cells, count };
	});
	return { year, rows, total };
}
