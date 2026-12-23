import { describe, expect, it } from 'vitest';
import { nextDate, parseRepeat, REPEATS } from '../src/domain/repeat';
import { nextInstanceLine, parseTaskLine, removeDue, setRepeat, setText } from '../src/domain/task';

describe('重复规则和下一期', () => {
	it.each([
		['every day', 'day', 1, false], ['every weekday', 'weekday', 1, false],
		['every week', 'week', 1, false], ['every month', 'month', 1, false], ['every year', 'year', 1, false],
		['every 2 days', 'day', 2, false], ['every 3 weeks when done', 'week', 3, true],
		['every 2 months', 'month', 2, false], ['every 4 years', 'year', 4, false],
	] as const)('解析 %s', (rule, unit, every, whenDone) => {
		expect(parseRepeat(rule)).toEqual({ unit, every, whenDone });
	});
	it('菜单六种规则都可计算', () => {
		expect(Object.values(REPEATS)).toEqual(['every day', 'every weekday', 'every week', 'every 2 weeks', 'every month', 'every year']);
		for (const rule of Object.values(REPEATS)) expect(nextDate(rule, '2026-11-30', '2026-11-30')).not.toBeNull();
	});
	it('每年重复包含结束日，但不延长到结束日之后的闰日', () => {
		expect(nextDate('every year until 2028-02-29', '2024-02-29', '2028-02-28')).toBe('2028-02-29');
		expect(nextDate('every year until 2028-02-28', '2024-02-29', '2028-02-28')).toBeNull();
	});
	it.each(['', '每天', 'every 0 days', 'every -1 days', 'every 2 weeks on Tuesday', 'every weekday when unknown'])('不猜规则 %s', (rule) => {
		expect(parseRepeat(rule)).toBeNull();
		expect(nextDate(rule, '2026-11-30', '2026-11-30')).toBeNull();
	});
	it.each([
		['every month', '2026-01-31', '2026-01-31', '2026-02-28'],
		['every month', '2024-01-31', '2024-01-31', '2024-02-29'],
		['every month', '2026-01-31', '2026-03-01', '2026-03-31'],
		['every year', '2024-02-29', '2024-02-29', '2025-02-28'],
		['every year', '2024-02-29', '2025-03-01', '2026-02-28'],
		['every year', '2024-02-29', '2026-03-01', '2027-02-28'],
		['every year', '2024-02-29', '2027-03-01', '2028-02-29'],
		['every year', '2024-02-29', '2028-02-29', '2028-02-29'],
		['every year', '2024-02-29', '2028-03-01', '2029-02-28'],
		['every year', '2027-02-28', '2027-02-28', '2028-02-28'],
		['every year when done', '2023-03-01', '2024-02-29', '2025-02-28'],
		['every weekday', '2026-11-27', '2026-11-27', '2026-11-30'],
		['every weekday', '2026-11-28', '2026-11-28', '2026-11-30'],
		['every day', '2026-11-25', '2026-11-30', '2026-11-30'],
		['every 2 days', '2026-11-25', '2026-11-30', '2026-12-01'],
		['every week', '2026-11-02', '2026-11-30', '2026-11-30'],
		['every day when done', '2026-11-25', '2026-11-30', '2026-12-01'],
		['every month when done', '2026-10-10', '2026-11-30', '2026-12-30'],
	])('%s：%s、今天 %s → %s', (rule, base, today, result) => {
		expect(nextDate(rule, base, today)).toBe(result);
	});
	it.each(['2026-02-30', 'invalid', '2026-13-01'])('非法日期 %s 不生成', (base) => {
		expect(nextDate('every day', base, '2026-11-30')).toBeNull();
	});
});

describe('重复与轻编辑写回', () => {
	it('解析规则原文，截止日期、注释和块 ID 不混入规则', () => {
		expect(parseTaskLine('- [ ] a 🔁 every 2 weeks when done 📅 2026-12-01 ^abc')?.repeat).toBe('every 2 weeks when done');
		expect(parseTaskLine('- [ ] a 🔁 every month ^abc <!-- 注 -->')?.repeat).toBe('every month');
	});
	it('替换 / 新增 / 移除重复，不改其它字段', () => {
		const line = '- [ ] 09:00 a [[项目]] 🔁 every day 📅 2026-12-01 ^abc';
		expect(setRepeat(line, 'every week')).toBe(line.replace('every day', 'every week'));
		expect(setRepeat(line, null)).toBe('- [ ] 09:00 a [[项目]] 📅 2026-12-01 ^abc');
		expect(setRepeat('- [ ] a ^abc', 'every month')).toBe('- [ ] a 🔁 every month ^abc');
	});
	it('续期去掉完成、取消、两个 ID，保留钟点、链接、缩进、重复和其它日期', () => {
		const line = '  * [X] 09:00 - 10:00 a [[项目]] 🔁 every day 📅 2026-11-30 ✅ 2026-11-30 ❌ 2026-11-29 🆔 abcd ^block';
		expect(nextInstanceLine(line, '2026-12-01')).toBe('  * [ ] 09:00 - 10:00 a [[项目]] 🔁 every day 📅 2026-12-01');
		expect(nextInstanceLine('- [-] a 🔁 every day ❌ 2026-11-30 ^block')).toBe('- [ ] a 🔁 every day');
	});
	it('去掉日期不改完成 / 重复 / ID', () => {
		expect(removeDue('- [x] a 📅 2026-11-30 🔁 every day ✅ 2026-11-30 ^x')).toBe('- [x] a 🔁 every day ✅ 2026-11-30 ^x');
		expect(removeDue('- [ ] a')).toBe('- [ ] a');
	});
	it('setText 保留原钟点、项目链接、重复和全部尾部字段', () => {
		const line = '- [ ] 09:00 - 10:00 原文 [[项目|别名]] 📅 2026-11-30 🔁 every week ^id';
		expect(setText(line, '新正文')).toBe(line.replace('原文', '新正文'));
		expect(setText(line, '新正文 [[项目|别名]]')).toBe(line.replace('原文', '新正文'));
	});
	it('非待办安全返回 null', () => {
		for (const value of [setRepeat('正文', 'every day'), removeDue('正文'), nextInstanceLine('正文'), setText('正文', '新')]) expect(value).toBeNull();
	});
});
