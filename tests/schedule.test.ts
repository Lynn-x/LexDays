import { describe, expect, it } from 'vitest';
import { defaultTimes, movedSchedule, parseScheduleLine, scheduleCovers, scheduleLine, setScheduleTimes } from '../src/domain/schedule';
import { insertUnderHeadingBefore, parseMemos, parseSchedules } from '../src/domain/note';

describe('日程一行', () => {
	it('开始 - 结束', () => {
		expect(parseScheduleLine('- 14:00 - 15:00 评审')).toEqual({ start: '14:00', end: '15:00', endDate: undefined, title: '评审', links: [] });
	});
	it('跨天：结束带日期', () => {
		expect(parseScheduleLine('- 08:00 - 2026-11-04 18:00 出差深圳')).toEqual({ start: '08:00', end: '18:00', endDate: '2026-11-04', title: '出差深圳', links: [] });
	});
	it('只有开始', () => {
		expect(parseScheduleLine('- 9:30 站会')).toEqual({ start: '09:30', end: undefined, endDate: undefined, title: '站会', links: [] });
	});
	it('写回来', () => {
		expect(scheduleLine({ start: '14:00', end: '15:00', title: '评审' }, '2026-11-27')).toBe('- 14:00 - 15:00 评审');
		expect(scheduleLine({ start: '08:00', end: '18:00', endDate: '2026-11-04', title: '出差深圳' }, '2026-11-02')).toBe('- 08:00 - 2026-11-04 18:00 出差深圳');
		expect(scheduleLine({ start: '08:00', end: '18:00', endDate: '2026-11-02', title: 'a' }, '2026-11-02')).toBe('- 08:00 - 18:00 a');
	});
	it('跨天覆盖哪几天', () => {
		const s = { date: '2026-11-02', endDate: '2026-11-04' };
		expect(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'].map((d) => scheduleCovers(s, d))).toEqual([false, true, true, true, false]);
	});
	it('默认下一个整点、一小时', () => {
		expect(defaultTimes(new Date(2026, 10, 26, 14, 20))).toEqual({ start: '15:00', end: '16:00' });
	});
});

describe('日程在日记里', () => {
	const note = '## 日程\n\n- 14:00 - 15:00 评审\n\n## 待办\n\n## 快速笔记\n\n- 16:05 想到一件事\n';
	it('只读「## 日程」下的', () => {
		expect(parseSchedules(note, '## 日程')).toEqual([{ line: 2, raw: '- 14:00 - 15:00 评审' }]);
	});
	it('快速笔记不把日程算进去', () => {
		expect(parseMemos(note, ['## 日程']).map((m) => m.text)).toEqual(['想到一件事']);
	});
	it('没有「## 日程」时补在「## 待办」前面', () => {
		expect(insertUnderHeadingBefore('## 今日总结\n\n## 待办\n\n- [ ] a\n', '## 日程', ['- 14:00 - 15:00 评审'], '## 待办'))
			.toBe('## 今日总结\n\n## 日程\n\n- 14:00 - 15:00 评审\n\n## 待办\n\n- [ ] a\n');
	});
});

describe('改日程起止', () => {
	it('同一天的日程换起止，名字不动', () => {
		expect(setScheduleTimes('- 14:00 - 15:00 评审', '2026-11-27', '13:30', '16:00')).toBe('- 13:30 - 16:00 评审');
	});
});

describe('拖动日程', () => {
	it('同一天换钟点：时长不变', () => {
		expect(movedSchedule({ date: '2026-11-27', start: '14:00', end: '15:30', title: '评审' }, '2026-11-27', '09:00').line).toBe('- 09:00 - 10:30 评审');
	});
	it('换到另一天、钟点不变', () => {
		expect(movedSchedule({ date: '2026-11-27', start: '14:00', end: '15:00', title: '评审' }, '2026-11-30').line).toBe('- 14:00 - 15:00 评审');
	});
	it('跨天的：结束那天跟着平移', () => {
		const m = movedSchedule({ date: '2026-11-11', start: '12:00', end: '13:00', endDate: '2026-11-12', title: '出差' }, '2026-11-13');
		expect(m.line).toBe('- 12:00 - 2026-11-14 13:00 出差');
	});
});
