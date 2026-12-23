import { describe, expect, it } from 'vitest';
import { pendingSegment, pendingSpanWidth, rangeCells, rangesInRow, spanNames, spansInRow, spanTag, spanCells, WEEK_GRID_LAYOUT, WEEK_TIMELINE_LAYOUT } from '../src/domain/spans';
import { ownSummary, summaryOf } from '../src/domain/note';

describe('期间', () => {
	const days = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6'];
	const tags: Record<string, string[]> = {
		d0: ['期间/出差深圳'], d1: ['期间/出差深圳', '工作'], d2: ['期间/出差深圳', '期间/开庭'],
		d3: ['期间/开庭'], d5: ['期间/出差深圳'],
	};
	it('只认带前缀的标签', () => {
		expect(spanNames(['期间/a', '日程/b', '期间/'], '期间/')).toEqual(['a']);
	});
	it('连着几天连成一条，中间断了就分两段；重叠的放到下一道', () => {
		expect(spansInRow(days, (d) => tags[d] ?? [], '期间/')).toEqual([
			{ name: '出差深圳', start: 0, end: 2, lane: 0 },
			{ name: '开庭', start: 2, end: 3, lane: 1 },
			{ name: '出差深圳', start: 5, end: 5, lane: 0 },
		]);
	});
	it('标签名不能有空格', () => {
		expect(spanTag('期间/', ' 出差 深圳 ')).toBe('期间/出差-深圳');
	});
});

describe('今日总结', () => {
	it('「## 今日总结」下第一段', () => {
		const content = '---\na: 1\n---\n\n## 今日总结\n\n交了方案。\n下午去江边。\n\n下一段。\n\n## 待办\n';
		for (const read of [ownSummary, summaryOf]) expect(read(content, '## 今日总结')).toBe('交了方案。 下午去江边。');
	});
	it('分点写的一条一行，不并成一段', () => {
		const content = '## 今日总结\n\n- 交了方案\n- 下午去江边\n* 晚上看书\n\n下一段。\n\n## 待办\n- [ ] 待办\n';
		for (const read of [ownSummary, summaryOf]) expect(read(content, '## 今日总结')).toBe('- 交了方案\n- 下午去江边\n* 晚上看书');
	});
	it('分点之间隔着空行、带下一级、前面有一句总述，都留着', () => {
		expect(ownSummary('## 今日总结\n- 一\n\n- 二\n\n\n- 三\n\n别的话\n', '## 今日总结')).toBe('- 一\n- 二\n- 三');
		expect(ownSummary('## 今日总结\n- 一\n\t- 细项\n- 二\n', '## 今日总结')).toBe('- 一\n\t- 细项\n- 二');
		expect(ownSummary('## 今日总结\n今天三件事：\n- 一\n- 二\n', '## 今日总结')).toBe('今天三件事：\n- 一\n- 二');
		expect(ownSummary('## 今日总结\n先写一段。\n\n- 一\n- 二\n', '## 今日总结')).toBe('先写一段。');
		expect(ownSummary('## 今日总结\r\n- 一\r\n- 二\r\n', '## 今日总结')).toBe('- 一\n- 二');
	});
	it('早先的「## 五年日记」也认', () => {
		for (const read of [ownSummary, summaryOf]) expect(read('## 五年日记\n旧的一句\n', '## 今日总结')).toBe('旧的一句');
	});
	it('都没有时取第一段，不算列表', () => {
		const content = '- [ ] 待办\n\n下午去江边走了一圈。\n第二行。\n\n下一段。\n';
		expect(ownSummary(content, '## 今日总结')).toBe('');
		expect(summaryOf(content, '## 今日总结')).toBe('下午去江边走了一圈。');
	});
	it('配置标题优先于旧标题，非配置的今日总结不算', () => {
		const content = '## 五年日记\n旧的一句\n\n## 回顾\n配置的总结\n';
		for (const read of [ownSummary, summaryOf]) expect(read(content, '## 回顾')).toBe('配置的总结');
		expect(ownSummary('## 今日总结\n未配置的总结\n', '## 回顾')).toBe('');
	});
	it.each(['## 今日总结', '## 五年日记'])('空总结节 %s 不退回正文', (heading) => {
		const content = `普通正文\n\n${heading}\n\n## 其它\n其它内容\n`;
		for (const read of [ownSummary, summaryOf]) expect(read(content, '## 今日总结')).toBe('');
	});
	it('配置总结节为空时不转取旧标题', () => {
		const content = '## 今日总结\n\n## 五年日记\n旧的一句\n';
		for (const read of [ownSummary, summaryOf]) expect(read(content, '## 今日总结')).toBe('');
	});
	it('没有正文时返回空串', () => {
		for (const read of [ownSummary, summaryOf]) expect(read('---\na: 1\n---\n\n## 待办\n- [ ] 待办\n', '## 今日总结')).toBe('');
	});
});

import { isListSummary, setFirstParagraph, summaryLines } from '../src/domain/note';
describe('写今日总结', () => {
	const T = '---\n心情:\n---\n\n## 今日总结\n\n## 待办\n';
	it('模板里是空的：写进标题下', () => {
		expect(setFirstParagraph(T, '## 今日总结', '交了方案。')).toBe('---\n心情:\n---\n\n## 今日总结\n\n交了方案。\n\n## 待办\n');
	});
	it('已有一段：换掉', () => {
		const c = setFirstParagraph(T, '## 今日总结', '旧的');
		expect(setFirstParagraph(c, '## 今日总结', '新的')).toBe(T.replace('## 今日总结\n', '## 今日总结\n\n新的\n'));
	});
	it('分点写的一条一行写进去，读回来一样', () => {
		const text = '- 交了方案\n- 下午去江边\n- 晚上看书';
		const c = setFirstParagraph(T, '## 今日总结', text);
		expect(c).toBe('---\n心情:\n---\n\n## 今日总结\n\n- 交了方案\n- 下午去江边\n- 晚上看书\n\n## 待办\n');
		expect(ownSummary(c, '## 今日总结')).toBe(text);
		expect(setFirstParagraph(c, '## 今日总结', ownSummary(c, '## 今日总结'))).toBe(c);
	});
	it('改分点：整组换掉，不留旧的几条，别的段落不动', () => {
		const c = '## 今日总结\n\n- 一\n\n- 二\n- 三\n\n别的话\n\n## 待办\n- [ ] 待办\n';
		expect(setFirstParagraph(c, '## 今日总结', '- 一\n- 新的')).toBe('## 今日总结\n\n- 一\n- 新的\n\n别的话\n\n## 待办\n- [ ] 待办\n');
		expect(setFirstParagraph(c, '## 今日总结', '改成一句')).toBe('## 今日总结\n\n改成一句\n\n别的话\n\n## 待办\n- [ ] 待办\n');
		expect(setFirstParagraph(c, '## 今日总结', '')).toBe('## 今日总结\n\n\n别的话\n\n## 待办\n- [ ] 待办\n');
	});
	it('一句换成分点、带总述和下一级、空行丢掉、换行符照原文', () => {
		const one = setFirstParagraph(T, '## 今日总结', '旧的');
		expect(setFirstParagraph(one, '## 今日总结', '总述：\n\n- 一\n  - 细项\n- 二\n')).toBe(T.replace('## 今日总结\n', '## 今日总结\n\n总述：\n- 一\n  - 细项\n- 二\n'));
		expect(setFirstParagraph('## 今日总结\r\n\r\n旧的\r\n', '## 今日总结', '- 一\n- 二')).toBe('## 今日总结\r\n\r\n- 一\r\n- 二\r\n');
	});
	it('不带分点的多行还是并成一行', () => {
		expect(setFirstParagraph(T, '## 今日总结', '第一行\n第二行')).toBe(T.replace('## 今日总结\n', '## 今日总结\n\n第一行 第二行\n'));
	});
	it('显示用的几行：分点去掉符号，下一级和普通行分得出', () => {
		expect(summaryLines('- 一\n  * 细项\n总述\n1. 第一')).toEqual([
			{ text: '一', bullet: true, quote: false, sub: false, level: 0, gap: false },
			{ text: '细项', bullet: true, quote: false, sub: true, level: 1, gap: false },
			{ text: '总述', bullet: false, quote: false, sub: false, level: 0, gap: false },
			{ text: '第一', bullet: false, ordered: '1.', quote: false, sub: false, level: 0, gap: false },
		]);
		expect(summaryLines('> 引一句\n\n另起一段\n- 顶\n    - 二级\n        - 三级').map((l) => [l.text, l.quote, l.gap, l.level])).toEqual([
			['引一句', true, false, 0], ['另起一段', false, true, 0], ['顶', false, false, 0], ['二级', false, false, 1], ['三级', false, false, 2],
		]);
		expect(summaryLines('2) 第二\n10. 第十').map((l) => l.ordered)).toEqual(['2)', '10.']);
		expect(summaryLines('')).toEqual([]);
		expect([isListSummary('一句话'), isListSummary('- 一条'), isListSummary('总述\n1. 第一'), isListSummary('')]).toEqual([false, true, true, false]);
		expect([isListSummary('> 引用'), isListSummary('1. 一条'), isListSummary('**粗体一句**')]).toEqual([true, true, false]);
	});
	it('没有标题：补在属性区后面', () => {
		expect(setFirstParagraph('---\na: 1\n---\n\n## 待办\n', '## 今日总结', '一句')).toBe('---\na: 1\n---\n\n## 今日总结\n\n一句\n\n## 待办\n');
	});
});

describe('spanCells（周视图期间连成一笔）', () => {
	const days = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'];
	const tags: Record<string, string[]> = {
		'2026-11-22': ['期间/出差'],
		'2026-11-23': ['期间/出差'],
		'2026-11-24': ['期间/出差', '期间/考试周'],
		'2026-11-25': ['期间/考试周'],
		'2026-11-26': ['期间/考试周'],
		'2026-11-27': ['期间/考试周'],
		'2026-11-28': ['期间/考试周'],
	};
	const of = (d: string) => tags[d] ?? [];
	const at = (r: ReturnType<typeof spanCells>, i: number, n: string) => r.cells[i]!.find((x) => x?.name === n)!;

	it('时间轴：中缝不断开，整段一笔，记下跨过一道中缝', () => {
		const r = spanCells(days, of, '期间/', '2026-11-22', '2026-11-30', [], [4]);
		expect(at(r, 0, '出差').start).toBe(false);
		expect(at(r, 0, '出差').cols).toBe(2);
		expect(at(r, 1, '考试周').cols).toBe(5);
		expect(at(r, 1, '考试周').folds).toBe(1);
		expect(at(r, 1, '考试周').tail).toBe(true);
		expect([2, 3, 4, 5].map((i) => at(r, i, '考试周').cols)).toEqual([0, 0, 0, 0]);
		const ks = r.cells.map((day) => day.findIndex((x) => x?.name === '考试周')).filter((i) => i >= 0);
		expect(new Set(ks).size).toBe(1);
	});

	it('八格：周三到周四换排要断开，周五到周六隔中缝不断', () => {
		const r = spanCells(days, of, '期间/', '2026-11-22', '2026-11-30', [3], [1, 5]);
		expect(at(r, 1, '考试周').cols).toBe(2);
		expect(at(r, 1, '考试周').tail).toBe(false);
		expect(at(r, 3, '考试周').cols).toBe(3);
		expect(at(r, 3, '考试周').folds).toBe(1);
		expect(at(r, 3, '考试周').start).toBe(false);
		expect(at(r, 0, '出差').folds).toBe(1);
	});

	it('延续到下一周：最后一天 more，收笔平切', () => {
		const d2 = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
		const o2 = (d: string) => (['a5', 'a6', 'nx'].includes(d) ? ['期间/旅行'] : []);
		const r = spanCells(d2, o2, '期间/', 'pv', 'nx', [], [4]);
		const c = r.cells[5]!.find((x) => x)!;
		expect(c.tail).toBe(false);
		expect(r.cells[6]!.find((x) => x)!.more).toBe(true);
	});
});

describe('spanCells 中缝位置', () => {
	const days = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6'];
	const of = (d: string) => (['d2', 'd3', 'd4', 'd5'].includes(d) ? ['期间/x'] : []);
	it('时间轴：周三开始的一笔，中缝在第 2 栏之后', () => {
		const r = spanCells(days, of, '期间/', 'pv', 'nx', [], [4]);
		expect(r.cells[2]!.find((x) => x)!.foldCol).toBe(2);
	});
	it('没跨中缝是 0', () => {
		const r = spanCells(days, (d) => (['d0', 'd1'].includes(d) ? ['期间/y'] : []), '期间/', 'pv', 'nx', [], [4]);
		expect(r.cells[0]!.find((x) => x)!.foldCol).toBe(0);
	});
});

describe('跨天日程连成一条', () => {
	const days = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15'];
	it('11 日到 12 日：月历一行里从第 2 格到第 3 格', () => {
		const segs = rangesInRow(days, [{ id: 'a', start: '2026-11-11', end: '2026-11-12' }]);
		expect(segs).toEqual([{ name: 'a', start: 2, end: 3, lane: 0 }]);
	});
	it('八格周三到周四换排：断成两截，第二截接着上一截（不是起点）', () => {
		const r = rangeCells(days, [{ id: 'a', start: '2026-11-11', end: '2026-11-12' }], [3], [1, 5]);
		const at = (i: number) => r.cells[i]!.find((x) => x)!;
		expect([at(2).cols, at(3).cols]).toEqual([1, 1]);
		expect(at(2).start).toBe(true);
		expect(at(3).start).toBe(false);
		expect(at(3).tail).toBe(true);
	});
	it('从上周延续过来：第一格不是起点', () => {
		const r = rangeCells(days, [{ id: 'b', start: '2026-11-07', end: '2026-11-10' }], [3], [1, 5]);
		expect(r.cells[0]!.find((x) => x)!.start).toBe(false);
	});
});

describe('拖选新建期间分段与跨中缝延伸', () => {
	const sel = (...idx: number[]) => Array.from({ length: WEEK_GRID_LAYOUT.length }, (_, i) => idx.includes(i));
	const gridSeg = (col: number, s: boolean[]) => pendingSegment(col, s, WEEK_GRID_LAYOUT.rowBreaks, WEEK_GRID_LAYOUT.foldCols);
	const tlSeg = (col: number, s: boolean[]) => pendingSegment(col, s, WEEK_TIMELINE_LAYOUT.rowBreaks, WEEK_TIMELINE_LAYOUT.foldCols);

	it('导出周八格与周时间轴布局常量', () => {
		expect(WEEK_GRID_LAYOUT).toEqual({ length: 7, rowBreaks: [3], foldCols: [1, 5] });
		expect(WEEK_TIMELINE_LAYOUT).toEqual({ length: 7, rowBreaks: [], foldCols: [4] });
	});

	it('未选中与单天选中不延伸也不指定宽', () => {
		expect(tlSeg(2, sel(0, 1))).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: false, foldR: false });
		const one = tlSeg(3, sel(3));
		expect(one).toEqual({ isSegStart: true, cols: 1, folds: 0, foldL: false, foldR: false });
		expect(pendingSpanWidth(one)).toBeUndefined();
	});

	it('时间轴跨中缝（周四~周六）：周四 foldR、周五 foldL，总宽含 1 个栏缝与 1 个中缝', () => {
		const s = sel(3, 4, 5);
		const thu = tlSeg(3, s);
		const fri = tlSeg(4, s);
		const sat = tlSeg(5, s);
		expect(thu).toEqual({ isSegStart: true, cols: 3, folds: 1, foldL: false, foldR: true });
		expect(pendingSpanWidth(thu)).toBe('calc(300% + 1 * var(--lp-gap) + 1 * var(--lp-fold))');
		expect(fri).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: true, foldR: false });
		expect(sat).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: false, foldR: false });
	});

	it('八格上排跨中缝（周一~周二）：仅 1 个中缝，不含栏缝项', () => {
		const s = sel(0, 1);
		const mon = gridSeg(0, s);
		const tue = gridSeg(1, s);
		expect(mon).toEqual({ isSegStart: true, cols: 2, folds: 1, foldL: false, foldR: true });
		expect(pendingSpanWidth(mon)).toBe('calc(200% + 1 * var(--lp-fold))');
		expect(tue).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: true, foldR: false });
	});

	it('八格跨排（周二~周五）：周三到周四在断点处断开，上下两段起点各算同行总宽，后续格不输出宽', () => {
		const s = sel(1, 2, 3, 4);
		const tue = gridSeg(1, s);
		const wed = gridSeg(2, s);
		const thu = gridSeg(3, s);
		const fri = gridSeg(4, s);
		expect(tue).toEqual({ isSegStart: true, cols: 2, folds: 0, foldL: false, foldR: false });
		expect(pendingSpanWidth(tue)).toBe('calc(200% + 1 * var(--lp-gap))');
		expect(wed).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: false, foldR: false });
		expect(pendingSpanWidth(wed)).toBeUndefined();
		expect(thu).toEqual({ isSegStart: true, cols: 2, folds: 0, foldL: false, foldR: false });
		expect(pendingSpanWidth(thu)).toBe('calc(200% + 1 * var(--lp-gap))');
		expect(fri).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: false, foldR: false });
		expect(pendingSpanWidth(fri)).toBeUndefined();
	});

	it('八格跨排且下排仅单格（周三~周四）：下排起点 cols=1 不输出内联宽', () => {
		const s = sel(2, 3);
		const wed = gridSeg(2, s);
		const thu = gridSeg(3, s);
		expect(wed).toEqual({ isSegStart: true, cols: 1, folds: 0, foldL: false, foldR: false });
		expect(thu).toEqual({ isSegStart: true, cols: 1, folds: 0, foldL: false, foldR: false });
		expect(pendingSpanWidth(wed)).toBeUndefined();
		expect(pendingSpanWidth(thu)).toBeUndefined();
	});

	it('八格跨排并跨下排中缝（周二~周日）：上排两格、下排四格含 1 个中缝且周五 foldR、周六 foldL', () => {
		const s = sel(1, 2, 3, 4, 5, 6);
		const tue = gridSeg(1, s);
		const thu = gridSeg(3, s);
		expect(tue).toEqual({ isSegStart: true, cols: 2, folds: 0, foldL: false, foldR: false });
		expect(pendingSpanWidth(tue)).toBe('calc(200% + 1 * var(--lp-gap))');
		expect(thu).toEqual({ isSegStart: true, cols: 4, folds: 1, foldL: false, foldR: false });
		expect(pendingSpanWidth(thu)).toBe('calc(400% + 2 * var(--lp-gap) + 1 * var(--lp-fold))');
		expect(gridSeg(2, s).isSegStart).toBe(false);
		expect(gridSeg(4, s)).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: false, foldR: true });
		expect(gridSeg(5, s)).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: true, foldR: false });
		expect(gridSeg(6, s)).toEqual({ isSegStart: false, cols: 0, folds: 0, foldL: false, foldR: false });
	});

	it('八格下排跨中缝（周四~周日）：周五 foldR、周六 foldL，总宽含 2 个栏缝与 1 个中缝', () => {
		const s = sel(3, 4, 5, 6);
		const thu = gridSeg(3, s);
		expect(thu).toEqual({ isSegStart: true, cols: 4, folds: 1, foldL: false, foldR: false });
		expect(pendingSpanWidth(thu)).toBe('calc(400% + 2 * var(--lp-gap) + 1 * var(--lp-fold))');
		expect(gridSeg(4, s).foldR).toBe(true);
		expect(gridSeg(5, s).foldL).toBe(true);
	});
});
