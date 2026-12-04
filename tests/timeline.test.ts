import { describe, expect, it } from 'vitest';
import { fromMinutes, pos, segmentOn, timeAt, toMinutes } from '../src/domain/timeline';
import { setTime } from '../src/domain/task';

describe('时间轴', () => {
	it('钟点和分钟互换', () => {
		expect(toMinutes('13:45')).toBe(825);
		expect(fromMinutes(825)).toBe('13:45');
	});
	it('位置：6 点在顶、24 点在底、15 点在一半', () => {
		expect(pos(6 * 60)).toBe(0);
		expect(pos(24 * 60)).toBe(1);
		expect(pos(15 * 60)).toBe(0.5);
		expect(pos(3 * 60)).toBe(0);
	});
	it('按 15 分钟吸附', () => {
		expect(timeAt(0.5)).toBe('15:00');
		expect(timeAt((13 * 60 + 7 - 360) / 1080)).toBe('13:00');
		expect(timeAt((13 * 60 + 8 - 360) / 1080)).toBe('13:15');
	});
	it('跨天日程每天画哪段', () => {
		const s = { date: '2026-11-02', start: '08:00', end: '18:00', endDate: '2026-11-04' };
		expect(segmentOn('2026-11-02', s)).toEqual({ from: 480, to: 1440 });
		expect(segmentOn('2026-11-03', s)).toEqual({ from: 360, to: 1440 });
		expect(segmentOn('2026-11-04', s)).toEqual({ from: 360, to: 1080 });
		expect(segmentOn('2026-11-05', s)).toBeNull();
		expect(segmentOn('2026-11-02', { date: '2026-11-02', start: '14:00' })).toEqual({ from: 840, to: 900 });
	});
});

describe('改钟点', () => {
	it('加上、换掉、去掉', () => {
		expect(setTime('- [ ] 申请样例试用', '13:00')).toBe('- [ ] 13:00 申请样例试用');
		expect(setTime('- [ ] 14:00 评审 📅 2026-11-27', '15:30')).toBe('- [ ] 15:30 评审 📅 2026-11-27');
		expect(setTime('- [ ] 14:00 评审 📅 2026-11-27', null)).toBe('- [ ] 评审 📅 2026-11-27');
	});
});
