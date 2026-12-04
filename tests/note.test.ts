import { describe, expect, it } from 'vitest';
import {
	editLine, findHeading, firstParagraph, insertAfterBlock, insertUnderHeading, parseFileTasks, parseMemos, removeLine, sectionItems, takeBlock, withProjectLink,
} from '../src/domain/note';
import { markDone } from '../src/domain/task';
import { moodOf, withMood } from '../src/domain/mood';

const TEMPLATE = ['---', '心情:', '习惯: []', '---', '', '## 今日总结', '', '## 待办', '', '## 快速笔记', ''].join('\n');

const FULL = `---
心情: 4
习惯: [复盘, 练琴练笛]
---

## 今日总结

交了首页配色方案，设计组说先用着。

## 待办

- [x] 练琴 ✅ 2026-11-26
- [ ] 14:00 首页初稿评审 📅 2026-11-27 [[客户官网改版]]
  - [ ] 准备材料
- [-] 咖啡豆风味调研 ❌ 2026-11-26

## 快速笔记

- 14:20 对开页的点阵改成 3.45
- 16:05 ! 五年日记要能在手账里直接写
  第二行

## 今日会议概要

<!-- lexvoice-daily-overview:lv-1 -->
### 12:02 · [[官网入口调整]]
#### 待办
- [ ] 事项：交首页配色方案
<!-- lexvoice-daily-overview-end:lv-1 -->
`;

describe('插到标题下', () => {
	it('模板刚建好、标题下是空的', () => {
		const out = insertUnderHeading(TEMPLATE, '## 待办', ['- [ ] 练琴']);
		expect(out).toBe(['---', '心情:', '习惯: []', '---', '', '## 今日总结', '', '## 待办', '', '- [ ] 练琴', '', '## 快速笔记', ''].join('\n'));
	});

	it('标题下已有内容：接在最后一条后面', () => {
		const out = insertUnderHeading(FULL, '## 快速笔记', ['- 17:30 周报']);
		expect(out).toContain('  第二行\n- 17:30 周报\n\n## 今日会议概要');
	});

	it('没有这个标题：在文末补上', () => {
		const out = insertUnderHeading('# 日记\n\n随便写写\n', '## 待办', ['- [ ] a']);
		expect(out).toBe('# 日记\n\n随便写写\n\n## 待办\n\n- [ ] a\n');
	});

	it('空文件', () => {
		expect(insertUnderHeading('', '## 快速笔记', ['- 09:00 a'])).toBe('## 快速笔记\n\n- 09:00 a\n');
	});

	it('只认同级标题：会议概要里的 #### 待办 不算', () => {
		const note = '## 今日会议概要\n\n#### 待办\n- [ ] 事项：x\n';
		const out = insertUnderHeading(note, '## 待办', ['- [ ] a']);
		expect(out).toBe('## 今日会议概要\n\n#### 待办\n- [ ] 事项：x\n\n## 待办\n\n- [ ] a\n');
	});

	it('标题写法宽松：「待办」等于「## 待办」', () => {
		expect(findHeading(TEMPLATE.split('\n'), '待办')).toBe(7);
	});

	it('CRLF 保持 CRLF', () => {
		const out = insertUnderHeading(TEMPLATE.replace(/\n/g, '\r\n'), '## 待办', ['- [ ] a']);
		expect(out.includes('\r\n- [ ] a\r\n')).toBe(true);
		expect(out.replace(/\r\n/g, '').includes('\n')).toBe(false);
	});
});

describe('整篇解析', () => {
	it('待办：跳过会议概要和子待办', () => {
		const ts = parseFileTasks(FULL, ['## 今日会议概要']);
		expect(ts.map((t) => t.display)).toEqual(['练琴', '首页初稿评审', '咖啡豆风味调研']);
		expect(ts[1]!.line).toBe(12);
	});

	it('LexVoice 概要块没有标题也跳过', () => {
		const note = '<!-- lexvoice-daily-overview:a -->\n- [ ] 里面\n<!-- lexvoice-daily-overview-end:a -->\n- [ ] 外面\n';
		expect(parseFileTasks(note).map((t) => t.display)).toEqual(['外面']);
	});

	it('挂在普通列表下的待办照样算', () => {
		const note = '- 项目 A\n  - [ ] 子事项\n';
		expect(parseFileTasks(note).map((t) => t.display)).toEqual(['子事项']);
	});

	it('代码块里的不算', () => {
		expect(parseFileTasks('```\n- [ ] 代码\n```\n- [ ] 真的\n').map((t) => t.display)).toEqual(['真的']);
	});

	it('快速笔记：带续行', () => {
		const ms = parseMemos(FULL, ['## 今日会议概要']);
		expect(ms).toMatchObject([
			{ line: 18, time: '14:20', text: '对开页的点阵改成 3.45' },
			{ line: 19, time: '16:05', text: '! 五年日记要能在手账里直接写\n第二行' },
		]);
	});

	it('本周重点', () => {
		const w = '## 本周重点\n\n- ① 客户官网改版入口收敛 → 交首页配色方案 📅 2026-11-26\n- ② 读书会选书\n\n## 每周小结\n- 身体：';
		expect(sectionItems(w, '## 本周重点')).toEqual(['客户官网改版入口收敛 → 交首页配色方案 📅 2026-11-26', '读书会选书']);
	});

	it('今日总结', () => {
		expect(firstParagraph(FULL, '## 今日总结')).toBe('交了首页配色方案，设计组说先用着。');
	});
});

describe('对某一行的改动', () => {
	it('勾掉第 12 行', () => {
		const out = editLine(FULL, 12, '- [ ] 14:00 首页初稿评审 📅 2026-11-27 [[客户官网改版]]', (l) => markDone(l, '2026-11-26'))!;
		expect(out.split('\n')[12]).toBe('- [x] 14:00 首页初稿评审 📅 2026-11-27 [[客户官网改版]] ✅ 2026-11-26');
		expect(out.split('\n').length).toBe(FULL.split('\n').length);
	});

	it('原行变了就不改', () => {
		expect(editLine(FULL, 12, '- [ ] 不存在的', (l) => l + 'x')).toBeNull();
	});

	it('剪走整块（连子待办）', () => {
		const r = takeBlock(FULL, 12, '- [ ] 14:00 首页初稿评审 📅 2026-11-27 [[客户官网改版]]')!;
		expect(r.block).toEqual(['- [ ] 14:00 首页初稿评审 📅 2026-11-27 [[客户官网改版]]', '  - [ ] 准备材料']);
		expect(r.content).not.toContain('准备材料');
		expect(r.content).toContain('- [x] 练琴 ✅ 2026-11-26\n- [-] 咖啡豆风味调研');
	});

	it('在一条（连子待办）下面插一行', () => {
		const out = insertAfterBlock(FULL, 12, '- [ ] 14:00 首页初稿评审 📅 2026-11-27 [[客户官网改版]]', ['- [ ] 新的'])!;
		expect(out).toContain('  - [ ] 准备材料\n- [ ] 新的\n- [-] 咖啡豆风味调研');
	});
});

describe('快速笔记里的心情', () => {
	it('时间后面的表情拆成心情，内容去掉表情', () => {
		const memos = parseMemos('## 快速笔记\n- 12:58 🙂 不好看\n- 13:00 没心情\n');
		expect(memos[0]).toMatchObject({ time: '12:58', text: '不好看', mood: 4 });
		expect(memos[1]!.mood).toBeUndefined();
	});
	it('存的时候加在内容前面', () => {
		expect(withMood('不好看', 1)).toBe('😠 不好看');
		expect(withMood('不好看')).toBe('不好看');
		expect(moodOf('😄 好').mood).toBe(5);
	});
});

describe('右键：删除、归到项目', () => {
	it('删掉一行日程，先核对原文', () => {
		expect(removeLine('## 日程\n- 14:00 - 15:00 评审\n- 16:00 散会\n', 1, '- 14:00 - 15:00 评审')).toBe('## 日程\n- 16:00 散会\n');
		expect(removeLine('## 日程\n- 14:00 改过了\n', 1, '- 14:00 - 15:00 评审')).toBeNull();
	});
	it('归到项目：换掉原来指向项目的链接，别的链接不动', () => {
		const isP = (n: string) => n === '甲项目' || n === '乙项目';
		expect(withProjectLink('写周报 [[甲项目]]', '乙项目', isP)).toBe('写周报 [[乙项目]]');
		expect(withProjectLink('读 [[某本书]]', '甲项目', isP)).toBe('读 [[某本书]] [[甲项目]]');
		expect(withProjectLink('写周报 [[甲项目]]', null, isP)).toBe('写周报');
	});
});
