// #188 习惯每 N 天 / 每周 N 次、归档与打卡记录。
import { describe, expect, it } from 'vitest';
import { activeRange, expectedCheckins, frequencyText, isArchived, parseFrequency, showHabitInMonth, type Frequency } from '../src/domain/habit';
import { habitStats, habitYear, type HabitInput } from '../src/domain/habit-stats';
import { frequencyForLanguage, frequencyValue } from '../src/domain/properties';

const TODAY = '2026-12-21';
const dates = (from: string, n: number, step = 1) => {
	const out: string[] = [];
	const d = new Date(from + 'T12:00:00Z');
	for (let i = 0; i < n; i++) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + step); }
	return out;
};

describe('#188 频率：每天、工作日、每周 N 次、每 N 天', () => {
	it.each([
		['每天', { kind: 'daily' }], ['daily', { kind: 'daily' }], [undefined, { kind: 'daily' }],
		['工作日', { kind: 'weekdays' }], ['weekdays', { kind: 'weekdays' }],
		['每周3次', { kind: 'weekly', n: 3 }], ['每周 3 次', { kind: 'weekly', n: 3 }], ['3 times a week', { kind: 'weekly', n: 3 }], ['每周9次', { kind: 'weekly', n: 7 }],
		['每2天', { kind: 'interval', n: 2 }], ['every 5 days', { kind: 'interval', n: 5 }], ['每1天', { kind: 'daily' }],
	] as const)('笔记里的 %j 解析成 %j', (value, expected) => {
		expect(parseFrequency(value)).toEqual(expected);
	});

	it('写回的原值规范化，英文笔记换成英文写法', () => {
		const all: Frequency[] = [{ kind: 'daily' }, { kind: 'weekdays' }, { kind: 'weekly', n: 3 }, { kind: 'interval', n: 4 }];
		expect(all.map(frequencyText)).toEqual(['每天', '工作日', '每周3次', '每4天']);
		expect(all.map((f) => frequencyForLanguage(frequencyText(f), 'en'))).toEqual(['daily', 'weekdays', '3 times a week', 'every 4 days']);
		expect(frequencyForLanguage('每周1次', 'en')).toBe('1 time a week');
		expect(frequencyText({ kind: 'weekly', n: 0 })).toBe('每周1次');
		expect(frequencyText({ kind: 'interval', n: 1 })).toBe('每天');
		for (const f of all) expect(parseFrequency(frequencyForLanguage(frequencyText(f), 'en'))).toEqual(f);
		expect(frequencyValue('  每 3 天 ')).toBe('每3天');
	});

	it('一段时间里该打几次卡', () => {
		// 2026-12-14（周一）到 12-20（周日）
		expect(expectedCheckins({ kind: 'daily' }, '2026-12-14', '2026-12-20')).toBe(7);
		expect(expectedCheckins({ kind: 'weekdays' }, '2026-12-14', '2026-12-20')).toBe(5);
		expect(expectedCheckins({ kind: 'weekly', n: 3 }, '2026-12-14', '2026-12-20')).toBe(3);
		expect(expectedCheckins({ kind: 'weekly', n: 3 }, '2026-12-01', '2026-12-28')).toBe(12);
		expect(expectedCheckins({ kind: 'interval', n: 2 }, '2026-12-14', '2026-12-20')).toBe(4);
		expect(expectedCheckins({ kind: 'interval', n: 3 }, '2026-12-01', '2026-12-30')).toBe(10);
		expect(expectedCheckins({ kind: 'daily' }, '2026-12-20', '2026-12-14')).toBe(0);
	});
});

describe('#188 连续打卡与完成率', () => {
	it('每天：今天没打不算断，漏一天就断', () => {
		const checked = new Set([...dates('2026-12-10', 5), ...dates('2026-12-17', 4)]);
		const s = habitStats({ frequency: { kind: 'daily' } }, checked, TODAY, 2026);
		expect(s).toMatchObject({ current: 4, longest: 5, unit: 'day', yearDays: 9 });
		expect(habitStats({ frequency: { kind: 'daily' } }, new Set([...checked, TODAY]), TODAY, 2026).current).toBe(5);
	});

	it('工作日：周末不打也不断', () => {
		// 12-14 周一 … 12-18 周五，跳过周末，12-21 周一
		const checked = new Set([...dates('2026-12-14', 5), TODAY]);
		expect(habitStats({ frequency: { kind: 'weekdays' } }, checked, TODAY, 2026)).toMatchObject({ current: 6, longest: 6 });
	});

	it('每周 N 次：按周凑够才算一周，本周没凑够不算断', () => {
		const checked = new Set(['2026-11-30', '2026-12-02', '2026-12-04', '2026-12-07', '2026-12-09', '2026-12-14', '2026-12-16', '2026-12-18', '2026-12-21']);
		const s = habitStats({ frequency: { kind: 'weekly', n: 3 } }, checked, TODAY, 2026);
		// 11-30 那周 3 次、12-07 那周 2 次、12-14 那周 3 次、本周 1 次
		expect(s).toMatchObject({ unit: 'week', current: 1, longest: 1 });
		checked.add('2026-12-11');
		expect(habitStats({ frequency: { kind: 'weekly', n: 3 } }, checked, TODAY, 2026)).toMatchObject({ current: 3, longest: 3 });
	});

	it('每 N 天：间隔不超过 N 天连续，离上次超过 N 天就断', () => {
		const every2 = new Set(['2026-12-11', '2026-12-13', '2026-12-15', '2026-12-17', '2026-12-19']);
		expect(habitStats({ frequency: { kind: 'interval', n: 2 } }, every2, TODAY, 2026)).toMatchObject({ unit: 'time', current: 5, longest: 5 });
		expect(habitStats({ frequency: { kind: 'interval', n: 2 } }, every2, '2026-12-22', 2026).current).toBe(0);
		expect(habitStats({ frequency: { kind: 'interval', n: 2 } }, new Set(['2026-12-01', '2026-12-04', '2026-12-05']), TODAY, 2026).longest).toBe(2);
	});

	it('近 30 天完成率按频率算，起止日期外的天不算', () => {
		const daily30 = new Set(dates('2026-11-22', 30));
		expect(habitStats({ frequency: { kind: 'daily' } }, daily30, TODAY, 2026).rate30).toBe(100);
		expect(habitStats({ frequency: { kind: 'daily' } }, new Set(dates('2026-11-22', 15)), TODAY, 2026).rate30).toBe(50);
		expect(habitStats({ frequency: { kind: 'interval', n: 3 } }, new Set(dates('2026-11-22', 10, 3)), TODAY, 2026).rate30).toBe(100);
		expect(habitStats({ frequency: { kind: 'daily' }, start: '2027-01-01' }, daily30, TODAY, 2026).rate30).toBeNull();
		expect(activeRange({ start: '2026-12-10', end: '2026-12-15' }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-10', '2026-12-15']);
		expect(activeRange({ end: '2026-11-30' }, '2026-12-01', '2026-12-31')).toBeNull();
	});
});

describe('#188 归档习惯在月视图的去留', () => {
	const archived = { start: '2026-01-01', end: '2026-10-15' };
	it('结束日期在今天之前就是已归档', () => {
		expect(isArchived(archived, TODAY)).toBe(true);
		expect(isArchived({ end: TODAY }, TODAY)).toBe(false);
		expect(isArchived({}, TODAY)).toBe(false);
	});
	it('当前月和以后的月不列，有打卡的历史月保留，0 打卡的历史月不列', () => {
		expect(showHabitInMonth(archived, '2026-12-01', '2026-12-31', TODAY, 3)).toBe(false);
		expect(showHabitInMonth(archived, '2027-01-01', '2027-01-31', TODAY, 0)).toBe(false);
		expect(showHabitInMonth(archived, '2026-10-01', '2026-10-31', TODAY, 4)).toBe(true);
		expect(showHabitInMonth(archived, '2026-09-01', '2026-09-30', TODAY, 0)).toBe(false);
		// 起止日期之外的月份本来就不列；没归档的照常列
		expect(showHabitInMonth(archived, '2025-12-01', '2025-12-31', TODAY, 5)).toBe(false);
		expect(showHabitInMonth({ start: '2026-01-01' }, '2026-12-01', '2026-12-31', TODAY, 0)).toBe(true);
	});
});

describe('#188 打卡记录：多习惯总览与 12×31 年度点阵', () => {
	const habits: [string, HabitInput, Set<string>][] = [
		['早起', { frequency: { kind: 'daily' } }, new Set(dates('2026-12-01', 21))],
		['跑步', { frequency: { kind: 'weekly', n: 3 }, start: '2026-06-01' }, new Set(['2026-05-20', ...dates('2026-12-01', 7, 3)])],
		['阅读', { frequency: { kind: 'interval', n: 2 }, end: '2026-06-30' }, new Set(dates('2026-06-01', 15, 2))],
	];

	it('总览每行的年内天数与连续口径各自独立', () => {
		const rows = habits.map(([name, h, checked]) => ({ name, ...habitStats(h, checked, TODAY, 2026) }));
		expect(rows.map((r) => [r.name, r.yearDays, r.unit])).toEqual([['早起', 21, 'day'], ['跑步', 8, 'week'], ['阅读', 15, 'time']]);
		expect(rows[0]!.current).toBe(21);
		expect(rows[2]!.current).toBe(0);
	});

	it('年度点阵 12 行 × 31 格，打卡、未来、范围外和不存在的日子分开', () => {
		const [, h, checked] = habits[1]!;
		const year = habitYear(h, checked, TODAY, 2026);
		expect(year.rows).toHaveLength(12);
		for (const row of year.rows) expect(row.cells).toHaveLength(31);
		expect(year.rows[1]!.cells.slice(28).map((c) => c.state)).toEqual(['none', 'none', 'none']);
		expect(year.rows[3]!.cells[30]!.state).toBe('none');
		expect(year.rows[4]!.cells[19]).toEqual({ date: '2026-05-20', state: 'on' });
		expect(year.rows[4]!.cells[18]!.state).toBe('out');
		expect(year.rows[11]!.cells[21]!.state).toBe('fu');
		expect(year.rows[11]!.cells[1]!.state).toBe('off');
		expect(year.rows[11]!.count).toBe(7);
		expect(year.total).toBe(year.rows.reduce((n, r) => n + r.count, 0));
		expect(year.total).toBe(8);
		// 闰年二月有 29 号
		expect(habitYear(h, checked, TODAY, 2028).rows[1]!.cells[28]!.state).not.toBe('none');
	});
});
