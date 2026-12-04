import { describe, expect, it } from 'vitest';
import { addDays, isoWeek, lunarFull, lunarShort, monthGrid, weekDays, weekNumber, weekStart } from '../src/domain/dates';

describe('日期', () => {
	it('一周从周一开始', () => {
		expect(weekStart('2026-11-26', 1)).toBe('2026-11-23');
		expect(weekDays('2026-11-29', 1)).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
	});
	it('一周从周日开始', () => {
		expect(weekStart('2026-11-26', 0)).toBe('2026-11-22');
		expect(weekStart('2026-11-22', 0)).toBe('2026-11-22');
	});
	it('跨月、跨年加减', () => {
		expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
		expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
	});
	it('周数', () => {
		expect(isoWeek('2026-11-26')).toEqual({ year: 2026, week: 48 });
		expect(isoWeek('2027-01-01')).toEqual({ year: 2026, week: 53 });
		expect(weekNumber('2026-11-26', 1)).toBe(48);
		expect(weekNumber('2026-11-22', 0)).toBe(48);
	});
	it('农历', () => {
		expect(lunarFull('2026-11-26')).toBe('十月十八');
		expect(lunarShort('2026-11-23')).toBe('十五');
		expect(lunarShort('2026-11-09')).toBe('十月');
	});
	it('日历选择器的一页：固定 6 周，按周起始日补前后月', () => {
		const mon = monthGrid('2026-12', 1);
		expect(mon).toHaveLength(6);
		expect(mon.every((w) => w.length === 7)).toBe(true);
		expect(mon[0]).toEqual(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
		expect(mon[5]![6]).toBe('2027-01-10');
		const sun = monthGrid('2026-12', 0);
		expect(sun[0]![0]).toBe('2026-11-29');
		expect(sun[0]![2]).toBe('2026-12-01');
	});
	it('日历选择器的一页：1 号正好是周起始日时不多补一周；闰年 2 月完整', () => {
		expect(monthGrid('2026-06', 1)[0]![0]).toBe('2026-06-01');
		expect(monthGrid('2026-11', 0)[0]![0]).toBe('2026-11-01');
		const feb = monthGrid('2028-02', 1).flat();
		expect(feb).toContain('2028-02-29');
		expect(new Set(feb).size).toBe(42);
		expect(feb.filter((d) => d.startsWith('2028-02'))).toHaveLength(29);
	});
});
