import { describe, expect, it } from 'vitest';
import { EDGE_GUTTER_EM, fromMinutes, laneBox, placeLanes, pos, segmentOn, timeAt, toMinutes } from '../src/domain/timeline';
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

describe('时间轴并排：按连通重叠簇各自分栏', () => {
	const at = (from: string, to: string, key: string) => ({ key, from: toMinutes(from), to: toMinutes(to) });
	const lay = (...items: ReturnType<typeof at>[]) => Object.fromEntries(placeLanes(items).map((b) => [b.key, [b.lane, b.lanes]]));

	it('只有一块：占满整列', () => {
		expect(lay(at('09:00', '10:00', 'a'))).toEqual({ a: [0, 1] });
	});
	it('首尾相接不算重叠：各自占满', () => {
		expect(lay(at('09:00', '10:00', 'a'), at('10:00', '11:00', 'b'))).toEqual({ a: [0, 1], b: [0, 1] });
	});
	it('早上两块并行各占一半，同一天下午不冲突的块仍占满', () => {
		expect(lay(at('09:30', '10:30', 'b'), at('14:00', '15:00', 'c'), at('09:00', '10:00', 'a')))
			.toEqual({ a: [0, 2], b: [1, 2], c: [0, 1] });
	});
	it('传递重叠（A 叠 B、B 叠 C，A 与 C 不叠）是一簇，C 复用 A 空出来的栏', () => {
		expect(lay(at('09:00', '10:00', 'a'), at('09:30', '11:00', 'b'), at('10:00', '11:30', 'c')))
			.toEqual({ a: [0, 2], b: [1, 2], c: [0, 2] });
	});
	it('一天多簇：每簇按自己的最大栏数，互不连累', () => {
		expect(lay(
			at('08:00', '09:00', 'a1'), at('08:00', '09:00', 'a2'), at('08:30', '09:30', 'a3'),
			at('11:00', '12:00', 'b1'),
			at('15:00', '17:00', 'c1'), at('16:00', '16:30', 'c2'),
		)).toEqual({ a1: [0, 3], a2: [1, 3], a3: [2, 3], b1: [0, 1], c1: [0, 2], c2: [1, 2] });
	});
	it('长块罩住后面几块：后面的块都挂在这一簇里', () => {
		expect(lay(at('09:00', '12:00', 'long'), at('09:00', '09:30', 'x'), at('11:00', '11:30', 'y'), at('12:00', '13:00', 'z')))
			.toEqual({ long: [0, 2], x: [1, 2], y: [1, 2], z: [0, 1] });
	});
	it('同开始时长的在前；不改动传入的数组', () => {
		const input = [at('09:00', '09:30', 'short'), at('09:00', '11:00', 'long')];
		expect(placeLanes(input).map((b) => b.key)).toEqual(['long', 'short']);
		expect(input.map((b) => b.key)).toEqual(['short', 'long']);
		expect(placeLanes([])).toEqual([]);
	});
});

describe('laneBox：并排的块整列只扣一次钟点栏', () => {
	it('一栏：和原来一样贴着钟点栏、占满整列', () => {
		expect(laneBox(0, 1)).toEqual({ left: '1.6em', width: 'calc(100% - 1.8em)' });
	});
	it('两栏：等分扣掉钟点栏后的宽度，栏间只留一道缝', () => {
		const col = '(100% - 1.8em - 1 * var(--lp-sp-0)) / 2';
		expect(laneBox(0, 2)).toEqual({ left: '1.6em', width: `calc(${col})` });
		expect(laneBox(1, 2)).toEqual({ left: `calc(1.6em + (${col} + var(--lp-sp-0)) * 1)`, width: `calc(${col})` });
	});
	it('没有钟点数字栏的栏（不是每页第一栏）：左边只留和右边一样的 .2em 缝', () => {
	expect(laneBox(0, 1, undefined, EDGE_GUTTER_EM)).toEqual({ left: '0.2em', width: 'calc(100% - 0.4em)' });
	const col = '(100% - 0.4em - 1 * var(--lp-sp-0)) / 2';
	expect(laneBox(1, 2, undefined, EDGE_GUTTER_EM)).toEqual({ left: `calc(0.2em + (${col} + var(--lp-sp-0)) * 1)`, width: `calc(${col})` });
});
it('每栏不再各自扣 1.6em：按 1000px 宽、1em = 16px 算，两栏加起来正好铺满', () => {
		const px = (expr: string) => Function(`return ${expr.replace(/^calc/, '').replace(/100%/g, '1000').replace(/([\d.]+)em/g, (_, n) => String(Number(n) * 16)).replace(/var\(--lp-sp-0\)/g, '2')}`)() as number;
		const [a, b] = [laneBox(0, 2), laneBox(1, 2)];
		expect(px(a.left)).toBeCloseTo(25.6);
		expect(px(a.left) + px(a.width) + 2).toBeCloseTo(px(b.left));
		expect(px(b.left) + px(b.width)).toBeCloseTo(1000 - 3.2);
		expect(px(a.width)).toBeCloseTo((1000 - 28.8 - 2) / 2);
	});
});
