import { describe, expect, it } from 'vitest';
import {
	locateLine, markCancelled, markDone, markOpen, memoLines, newTaskLine, parseTaskLine, setDescription, setDue, setTime,
} from '../src/domain/task';

const T = '2026-11-26';

describe('解析待办行', () => {
	it('普通待办', () => {
		const p = parseTaskLine('- [ ] 练琴')!;
		expect(p.status).toBe(' ');
		expect(p.display).toBe('练琴');
		expect(p.due).toBeUndefined();
	});

	it('钟点、📅、项目链接', () => {
		const p = parseTaskLine('- [ ] 14:00 首页初稿评审 📅 2026-11-27 [[客户官网改版]]')!;
		expect(p.time).toBe('14:00');
		expect(p.due).toBe('2026-11-27');
		expect(p.project).toBe('客户官网改版');
		expect(p.display).toBe('首页初稿评审');
		expect(p.description).toBe('14:00 首页初稿评审');
	});

	it('做完、不做的日期', () => {
		expect(parseTaskLine('- [x] 练琴 ✅ 2026-11-26')!.done).toBe('2026-11-26');
		const c = parseTaskLine('- [-] 咖啡豆风味调研 ❌ 2026-11-26')!;
		expect(c.status).toBe('-');
		expect(c.cancelled).toBe('2026-11-26');
	});

	it('LexVoice 的来源和注释不算项目，也不进正文', () => {
		const line = '- [ ] 客户官网改版 Web 交第一版 📅 2026-09-19 (来源: [[收件/会议·官网改版讨论|官网改版讨论]]) <!-- lexvoice-todo:lv-demo-todo-0001 -->';
		const p = parseTaskLine(line)!;
		expect(p.display).toBe('客户官网改版 Web 交第一版');
		expect(p.fromMinutes).toBe(true);
		expect(p.project).toBeUndefined();
		expect(p.due).toBe('2026-09-19');
	});

	it('Dataview 行内字段不进正文；来源后面带时长也认', () => {
		const p = parseTaskLine('- [ ] 后天集中执行验证 [截止:: 后天执行，周五沟通] (来源: [[a/2026-11-03 1530 · 会|2026-11-03 1530 · 会]] · 38:03) <!-- lexvoice-todo:x -->')!;
		expect(p.display).toBe('后天集中执行验证');
		expect(p.fromMinutes).toBe(true);
		expect(p.project).toBeUndefined();
	});

	it('描述中间的链接换成显示名', () => {
		const p = parseTaskLine('- [ ] 和 [[伙伴/阿哲|阿哲]] 聊读书会')!;
		expect(p.display).toBe('和 阿哲 聊读书会');
		expect(p.project).toBe('阿哲');
	});

	it('缩进、星号、序号列表', () => {
		expect(parseTaskLine('  * [ ] a')!.indent).toBe('  ');
		expect(parseTaskLine('1. [ ] a')!.bullet).toBe('1.');
		expect(parseTaskLine('- [ ]')!.display).toBe('');
		expect(parseTaskLine('- 普通列表')).toBeNull();
		expect(parseTaskLine('- [ ]没空格')).toBeNull();
	});
});

describe('写回一行', () => {
	it('勾掉：加 ✅ 今天', () => {
		expect(markDone('- [ ] 练琴', T)).toBe('- [x] 练琴 ✅ 2026-11-26');
		expect(markDone('- [ ] 评审 📅 2026-11-27 [[客户官网改版]]', T)).toBe('- [x] 评审 📅 2026-11-27 [[客户官网改版]] ✅ 2026-11-26');
	});

	it('勾掉：✅ 放在行尾注释和块 ID 前面', () => {
		expect(markDone('- [ ] a 📅 2026-09-19 (来源: [[x]]) <!-- lexvoice-todo:1 -->', T))
			.toBe('- [x] a 📅 2026-09-19 (来源: [[x]]) ✅ 2026-11-26 <!-- lexvoice-todo:1 -->');
		expect(markDone('- [ ] a ^abc', T)).toBe('- [x] a ✅ 2026-11-26 ^abc');
	});

	it('不做：[-] 加 ❌ 今天，去掉 ✅', () => {
		expect(markCancelled('- [ ] 咖啡豆风味调研', T)).toBe('- [-] 咖啡豆风味调研 ❌ 2026-11-26');
		expect(markCancelled('- [x] a ✅ 2026-11-20', T)).toBe('- [-] a ❌ 2026-11-26');
	});

	it('取消勾：回到 [ ]，去掉日期', () => {
		expect(markOpen('- [x] 练琴 ✅ 2026-11-26')).toBe('- [ ] 练琴');
		expect(markOpen('- [-] a 📅 2026-11-27 ❌ 2026-11-26')).toBe('- [ ] a 📅 2026-11-27');
	});

	it('勾掉再取消勾，回到原样', () => {
		const lines = ['- [ ] 练琴', '- [ ] 评审 📅 2026-11-27 [[客户官网改版]]', '  - [ ] 子待办'];
		for (const l of lines) expect(markOpen(markDone(l, T)!)).toBe(l);
	});

	it('改 📅：有就改，没有就加', () => {
		expect(setDue('- [ ] a 📅 2026-11-27 [[p]]', '2026-12-01')).toBe('- [ ] a 📅 2026-12-01 [[p]]');
		expect(setDue('- [ ] a', '2026-12-01')).toBe('- [ ] a 📅 2026-12-01');
		expect(setDue('- [ ] a <!-- c -->', '2026-12-01')).toBe('- [ ] a 📅 2026-12-01 <!-- c -->');
	});

	it('改字：只换描述，后面原样', () => {
		expect(setDescription('- [ ] 14:00 评审 📅 2026-11-27 [[客户官网改版]]', '15:00 第一版评审'))
			.toBe('- [ ] 15:00 第一版评审 📅 2026-11-27 [[客户官网改版]]');
		expect(setDescription('  - [x] a ✅ 2026-11-26', 'b')).toBe('  - [x] b ✅ 2026-11-26');
		expect(setDescription('- [ ] a', '多\n行')).toBe('- [ ] 多 行');
	});

	it('新待办行', () => {
		expect(newTaskLine('写周复盘')).toBe('- [ ] 写周复盘');
		expect(newTaskLine(' x ', '  ')).toBe('  - [ ] x');
	});
});

describe('快速笔记', () => {
	it('一行', () => {
		expect(memoLines('14:20', '对开页的点阵改成 3.45')).toEqual(['- 14:20 对开页的点阵改成 3.45']);
	});
	it('多行：后面几行缩进两格', () => {
		expect(memoLines('09:40', '第一行\n第二行\n')).toEqual(['- 09:40 第一行', '  第二行']);
	});
	it('灵感带感叹号原样', () => {
		expect(memoLines('16:05', '! 五年日记')).toEqual(['- 16:05 ! 五年日记']);
	});
});

describe('核对原行', () => {
	const lines = ['a', '- [ ] x', 'b', '- [ ] y'];
	it('行号对得上', () => expect(locateLine(lines, 1, '- [ ] x')).toBe(1));
	it('行号挪了但原文唯一', () => expect(locateLine(lines, 0, '- [ ] y')).toBe(3));
	it('原文不在了', () => expect(locateLine(lines, 1, '- [ ] z')).toBe(-1));
	it('原文有两处，不猜', () => expect(locateLine(['- [ ] x', '- [ ] x'], 5, '- [ ] x')).toBe(-1));
});

describe('待办的起止钟点（时间轴上拖上下边）', () => {
	it('读出「14:00 - 15:30 内容」', () => {
		const p = parseTaskLine('- [ ] 14:00 - 15:30 写报告 📅 2026-11-27')!;
		expect(p.time).toBe('14:00');
		expect(p.end).toBe('15:30');
		expect(p.display).toBe('写报告');
	});
	it('改起止', () => {
		expect(setTime('- [ ] 14:00 写报告', '09:00', '10:15')).toBe('- [ ] 09:00 - 10:15 写报告');
	});
	it('只改开始：照原来的时长挪', () => {
		expect(setTime('- [ ] 14:00 - 15:30 写报告', '09:00')).toBe('- [ ] 09:00 - 10:30 写报告');
	});
	it('拖到全天：起止都去掉', () => {
		expect(setTime('- [ ] 14:00 - 15:30 写报告', null)).toBe('- [ ] 写报告');
	});
});
