import { describe, expect, it } from 'vitest';
import {
	addSubLine, blockRange, editSubLine, listContainers, removeSubLine, toggleSubLine, replaceBlock, setFirstParagraph,
	editLine, findHeading, firstParagraph, insertAfterBlock, insertUnderHeading, parseFileTasks, parseMemos, removeLine, scanBody, sectionEnd, sectionItems, takeBlock, withProjectLink,
} from '../src/domain/note';
import { goalOf, milestoneRanges, withGoal, withMilestone } from '../src/domain/project';
import { markDone } from '../src/domain/task';
import { moodOf, withMood } from '../src/domain/mood';

describe('逐行保留混合换行符', () => {
	it.each(['', '  ', '\t', ' \t '])('首行 BOM 不计入缩进 %j，剪下的块不携带文件头', (indent) => {
		const first = indent + '* [ ] First', child = indent + '\t* [ ] Child';
		const raw = '\uFEFF' + first, tail = indent + '* [ ] Second\nTail\n';
		const content = raw + '\r\n' + child + '\n' + tail;
		const tasks = parseFileTasks(content);
		expect(tasks.map((t) => t.display)).toEqual(['First', 'Second']);
		expect(tasks[0]).toMatchObject({ indent, raw, subtasks: [{ text: 'Child', raw: child, depth: 0 }] });
		expect(takeBlock(content, 0, first)).toBeNull();
		expect(takeBlock(content, 0, raw)).toEqual({ content: '\uFEFF' + tail, block: [first, child] });
		expect(addSubLine(content, 0, raw, 'Probe')).toBe(raw + '\r\n' + child + '\n' + indent + '\t* [ ] Probe\n' + tail);
	});

	it('剪去唯一待办、删除首行或整块保留一个 BOM', () => {
		const raw = '\uFEFF- [ ] First';
		expect(takeBlock(raw, 0, raw)).toEqual({ content: '\uFEFF', block: ['- [ ] First'] });
		expect(removeLine(raw + '\r\nTail', 0, raw)).toBe('\uFEFFTail');
		expect(replaceBlock(raw + '\r\n  Child\nTail', 0, [raw, '  Child'], [])).toBe('\uFEFFTail');
	});

	const parent = '- [ ] P', child = '\t- [ ] C';
	const prefix = 'Goal\n## Milestones\r\n', suffix = 'End\r\nTail\n';
	const content = prefix + parent + '\r\n' + child + '\n' + suffix;
	it('只改选中的正文，新增沿用相邻行的换行', () => {
		expect(editLine(content, 2, parent, () => 'Changed')).toBe(content.replace(parent, 'Changed'));
		expect(toggleSubLine(content, 2, parent, 3, child)).toBe(content.replace(child, '\t- [x] C'));
		expect(editSubLine(content, 2, parent, 3, child, 'D')).toBe(content.replace(child, '\t- [ ] D'));
		expect(addSubLine(content, 2, parent, 'D')).toBe(content.replace(suffix, '\t- [ ] D\n' + suffix));
		expect(insertAfterBlock(content, 2, parent, ['A'])).toBe(content.replace(suffix, 'A\n' + suffix));
		expect(withMilestone(content, 'M', undefined, 'en')).toBe(content + '- [ ] M\n');
		expect(withGoal(content, goalOf(content), 'New')).toBe(content.replace('Goal', 'New'));
		expect(setFirstParagraph('Intro\r\n## Summary\nOld\n\nTail\r\n', 'Summary', 'New')).toBe('Intro\r\n## Summary\nNew\n\nTail\r\n');
	});
	it('块替换保留对应行的换行，删除只去掉被删行的分隔符', () => {
		expect(replaceBlock(content, 2, [parent, child], ['A', '  B'])).toBe(prefix + 'A\r\n  B\n' + suffix);
		expect(takeBlock(content, 2, parent)?.content).toBe(prefix + suffix);
		expect(removeSubLine(content, 2, parent, 3, child)).toBe(prefix + parent + '\r\n' + suffix);
		expect(removeLine(content, 4, 'End')).toBe(content.replace('End\r\n', ''));
		expect(removeLine('One\r\nTwo\nThree', 2, 'Three')).toBe('One\r\nTwo\n');
	});
});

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

	it('标题和章节终点都按正文定位，未闭合的示例不能插入', () => {
		const prefix = '  - ~~~md\n    ## 待办\n    ~~~\n## 待办\n说明 %% 示例\n## 资料\n%%\n';
		expect(insertUnderHeading(prefix + '## 其他', '待办', ['- [ ] a'])).toBe(prefix + '- [ ] a\n## 其他');
		expect(insertUnderHeading(prefix + '<!-- 示例', '待办', ['- [ ] a'])).toBeNull();
	});

	it('CRLF 保持 CRLF', () => {
		const out = insertUnderHeading(TEMPLATE.replace(/\n/g, '\r\n'), '## 待办', ['- [ ] a']);
		expect(out).toContain('\r\n- [ ] a\r\n');
		expect(out).not.toMatch(/(^|[^\r])\n/);
	});

	it.each([
		['<div>\r\n示例\n</div>', ' \t\n\n待办\n---', ' \t\n- 10:00 Free\r\n\n待办\n---'],
		['<details open>\n示例\n</details>', '\n## 待办', '\n- 10:00 Free\n## 待办'],
		['<x-box name="demo">\n正文', '', '\n- 10:00 Free\n'],
		['<code>\n</code>', ' \t', ' \t\n- 10:00 Free'],
	])('R9-2 节尾 %j 只保留或补足第一条结束空行', (block, tail, expected) => {
		const prefix = '## 日程\n' + block + '\n';
		expect(insertUnderHeading(prefix + tail, '日程', ['- 10:00 Free'])).toBe(prefix + expected);
	});

	it('R9-2 数字列表不能打断普通段落，保留空行后才是独立列表项', () => {
		const prefix = '## 待办\n说明\n续行\n\n';
		expect(insertUnderHeading(prefix + '## 快速笔记', '待办', ['2. [ ] 新增'])).toBe(prefix + '2. [ ] 新增\n## 快速笔记');
	});

	it.each(['---', '==='])('R10-2 HTML 后保留多行 Setext %s 和后续同名节，混合换行原样保留', (underline) => {
		const head = '## 日程\r\n<div>\n</div>\n \t\n';
		const tail = '快速\n笔记\r\n' + underline + '\n- 07:00 Record\n## 日程\n## 待办';
		expect(insertUnderHeading(head + tail, '日程', ['- 10:00 Free'])).toBe(head + '- 10:00 Free\r\n\r\n' + tail);
	});
	it.each([['<!--'], ['%%'], ['~~~'], ['## 新节']])('R10-2 新行有效但后文标题被遮蔽或增加 %s 时拒写', (boundary) => {
		const note = '## 日程\n- 08:00 早会\n\n## 快速笔记\n- 07:00 Record\n## 待办';
		expect(insertUnderHeading(note, '日程', ['- 10:00 Free', boundary])).toBeNull();
	});

	it.each(['<pre>', '<script>', '<style>', '<textarea>', '<!--', '<?xml', '<!DOCTYPE', '<![CDATA[', '~~~', '```', '%%'])(
		'R9-2 顶格 %s 不能靠空行闭合', (open) => {
			for (const end of ['', '\n', '\n \t\n\n']) {
				expect(insertUnderHeading('## 日程\n' + open + '\n示例' + end, '日程', ['- 10:00 Free'])).toBeNull();
			}
		});
});

describe('正文中的列表、围栏与行内代码', () => {
	it.each([
		['  - 子项', '    - 孙项'], ['  - [ ] 子项'], ['  ~~~md', '  内容', '  ~~~'],
		['      缩进代码'], ['  <div>', '  内容', '  </div>'], ['  > 引用', '引用续行'],
	])('R9-1 父列表经懒续行、空行仍包含 %s，裁掉尾随空行并在同级前结束', (...child) => {
		const block = ['- 甲', '  项目说明', '续行', '', ' \t', ...child];
		const lines = [...block, '', ' ', '- 乙', '末尾续行', '', ''];
		const body = scanBody(lines);
		expect(body.listItemEnds.get(0)).toBe(block.length);
		expect(body.listItemEnds.get(block.length + 2)).toBe(lines.length - 2);
		expect(takeBlock(lines.join('\n'), 0, '- 甲')!.block).toEqual(['- 甲', '  项目说明']);
	});

	it.each([
		['~~~md', 0], ['   ~~~md', 0], ['- ~~~md', 2], ['  - - ~~~md', 6], ['1. - ~~~md', 5], ['-\t~~~md', 4],
		['- Title\n    ~~~md', 2], ['1) Title\n   + ~~~md', 5],
	] as const)('%j 按列表内容列 %i 判定闭合，空行不退出，四列不闭合，三列闭合', (open, base) => {
		const pad = ' '.repeat(base);
		const lines = [...open.split('\n'), '', pad + '    ~~~', pad + '- [ ] 示例', pad + '   ~~~~\t', pad + '- [ ] 真待办'];
		const body = scanBody(lines);
		expect(body.rows.at(-3)).toBeUndefined();
		expect(body.rows.at(-1)).toBe(lines.at(-1));
		expect(parseFileTasks(lines.join('\n')).map((t) => t.display)).toEqual(['真待办']);
	});

	it('退缩到外层时重新处理当前行，外层列表还可以另开围栏', () => {
		const lines = ['1. - ```md', '     abc', '   - ~~~md', '     - [ ] 示例', '   - [ ] 真待办', '## 日程'];
		const body = scanBody(lines);
		expect(body.rows[3]).toBeUndefined();
		expect(body.rows[4]).toBe(lines[4]);
		expect(body.findHeading('日程')).toBe(5);
	});

	it.each([
		'说明 \\%% 符号', '说明 \\<!-- 和 \\`', '查看 \\` 和 `<!--` 语法',
		'示例 ``abc\nxyz ` <!-- %%`` 示例', '示例 `abc\nxyz <!--` 示例', '示例 `abc <!--\\`',
	])('转义和段落内等长的反引号不引入注释 %j', (prefix) => {
		const note = prefix + '\n## 日程\n\n## 待办\n';
		expect(insertUnderHeading(note, '日程', ['- 10:00 Free'])).toBe(prefix + '\n## 日程\n\n- 10:00 Free\n\n## 待办\n');
	});

	it.each([
		'说明 \\\\<!--', '说明 \\\\%%', '示例 `abc <!--\n\nxyz`', '示例 `abc %%\n## 标题\nxyz`',
		'示例 ``abc\nxyz <!--`', '~~~md\n    ~~~', '```md\n\t```', '示例 `abc\n- xyz <!--`',
	])('真正未闭合的注释和顶格围栏拒绝追加 %j', (prefix) => {
		const note = prefix + '\n## 日程\n- [ ] 示例\n';
		expect(parseFileTasks(note)).toEqual([]);
		expect(insertUnderHeading(note, '日程', ['- 10:00 Free'])).toBeNull();
	});
});

describe('块边界和段落内的注释', () => {
	it.each([
		['- 父项 `示例', '%%`'], ['- 父项', '  > > 说明 ``示例', '  > %% `', '  > > 结束``'],
		['- 父项', '  > 说明 \\``示例', '%%\\`'], ['- 父项', '  > 说明 \\\\`示例', '%%', '%%`'],
		['- 父项', '  > 说明 %% ` %% ``示例', '%%`', '  > 结束``'],
		['- 父项', '  > 说明 <!-- ` --> `示例', '%% <!-- lexvoice-daily-overview:a -->`'],
		['- 父项', '  > 说明 `一', '%%`', '  > 说明 ``二', '  > <!--`` 和 `三', '%%`'],
	])('R12 懒续行按段内转义、注释及等长代码串的次序保留容器 %#', (...prefix) => {
		const body = scanBody([...prefix, '', '  - 甲', '', '- 正文', '', '%%', '- 示例', '%%']);
		expect(body.rows.filter(Boolean)).toEqual([prefix[0], '  - 甲', '- 正文']);
		expect(body.listItemEnds.get(0)).toBe(prefix.length + 2);
		expect(body.overview.size).toBe(0);
	});

	it.each(['', ' \t', '## 标题', '~~~', '```', '---', '- 列表', '1. 列表', '> 新引用',
		'<pre>', '<!--', '<?xml', '<!DOCTYPE', '<![CDATA[', '<div>', '  > ## 标题', '  > ---', '  >'])(
		'R12 真正块边界 %j 之后的反引号不能闭合前段，顶格百分号开启独立注释', (boundary) => {
			const lines = ['- 父项', '  > 说明 `示例', '%%', boundary, '结束`', '- 示例', '%%', '- 正文'];
			const body = scanBody(lines);
			expect(body.listItemEnds.get(0)).toBe(2);
			expect(body.rows.filter(Boolean)).toEqual(['- 父项', '- 正文']);
		});

	it.each(['\\`', '``', '`已闭合`', '<!-- ` -->', '%% ` %%'])('R12 %s 不开启单反引号跨行代码', (open) => {
		const lines = ['- 父项', '  > 说明 ' + open, '%%`', '- 示例', '%%', '- 正文'];
		expect(scanBody(lines).rows.filter(Boolean)).toEqual(['- 父项', '- 正文']);
	});

	it.each(['  > <!-- 说明 -->', '  > <!--\n  > 说明\n  > -->', '  > <div>', '  > ~~~', '  >'])(
		'R12 顶格百分号之前的引用内块边界 %j 也会中断配对', (boundary) => {
			const lines = ['- 父项', '  > 说明 `示例', ...boundary.split('\n'), '%%`', '- 示例', '%%', '- 正文'];
			expect(scanBody(lines).rows.filter(Boolean)).toEqual(['- 父项', '- 正文']);
		});

	describe.each([1, 2, 3])('R13 引用 %i 层', (depth) => {
		const quote = '  ' + '> '.repeat(depth);
		function checkBlock(ticks: string, html: string, continuation: string) {
			const start = quote + '说明 ' + ticks + '示例';
			const block = html.split('\n').map((line) => quote + line);
			const lines = ['- Primary', start, ...block, start, continuation + ticks, '', '  - 甲', '', '- Review', '', '%%', '- Example', '%%'];
			const body = scanBody(lines);
			expect(body.overview.size).toBe(0);
			expect(body.rows.filter(Boolean)).toEqual(['- Primary', '  - 甲', '- Review']);
			expect(body.listItemEnds.get(0)).toBe(lines.indexOf('  - 甲') + 1);
		}

		it.each(['`', '``', '```'])('独立注释内的 %s 不打断下一段的代码，概要标识不生效', (ticks) => {
			checkBlock(ticks, '<!-- ' + ticks + '备注' + ticks + ' -->', '%% 备注 %% <!-- lexvoice-daily-overview:a -->');
		});

		it.each([
			'<pre>`备注`</pre>', '<!--\n`备注`\n-->', '<!-- `备注`\n%%\n-->', '<!-- `备注\n` -->',
			'<?x `备注` ?>', '<!DOCTYPE `备注`>', '<![CDATA[`备注`]]>', '<div>\n`备注`\n</div>\n',
		])('独立 HTML 块 %j 只在块内解释，下一段的百分号仍在代码内', (html) => {
			checkBlock('`', html, '%%');
		});

		it('带引用前缀的空行不结束 HTML 注释', () => {
			checkBlock('`', '<!-- `备注\n\n%%\n` -->', '%%');
		});

		it('引用外的结束符不能把段内代码改判为 HTML 注释', () => {
			const lines = ['- 父项', quote + '说明 ``示例', quote + '<!-- ` 符号``', quote + '说明 %% 备注', '%%',
				'', '- 正文', '', '%%', '- 示例', '%%', '<!-- 另一个注释 -->'];
			expect(scanBody(lines).rows.filter(Boolean)).toEqual(['- 父项', '- 正文']);
		});

		it('第七类标签不能中断已开始的段落', () => {
			const body = scanBody(['- 父项', quote + '说明 `示例', quote + '<span title="备注">', '%%`', '', '  - 甲', '', '- 正文']);
			expect(body.rows.filter(Boolean)).toEqual(['- 父项', '  - 甲', '- 正文']);
			expect(body.listItemEnds.get(0)).toBe(6);
		});
	});

	describe.each(['> ', '> > '])('引用 %j', (quote) => {
		it('R12-1 顶格懒续行中的概要标识是行内代码，后续章节与注释范围不变', () => {
			const lines = ['## 日程', '- Primary', '  ' + quote + '说明 `示例', '%% 备注 %% <!-- lexvoice-daily-overview:a -->`',
				'', '  - 甲', '', '- Review', '', '%%', '- Example', '%%', '## 待办', '- [ ] Task'];
			const body = scanBody(lines);
			expect(body.overview.size).toBe(0);
			expect([...body.headings.keys()]).toEqual([0, 12]);
			expect(body.rows.filter(Boolean)).toEqual(['## 日程', '- Primary', '  - 甲', '- Review', '## 待办', '- [ ] Task']);
			expect(body.listItemEnds.get(1)).toBe(6);
		});

		it.each([['<!--', '-->'], ['%%', '%%']])('R11-2 段内 %s 跨行续写不退出外层列表，也不暴露内容', (open, close) => {
			const lines = ['- 父项', '  - 子项', '    ' + quote + '说明 ' + open + ' 备注', '补充', '## 伪标题',
				'- [ ] 示例', '~~~', '    ' + quote, close, '', '    - 孙项', '', '  - 同级子项', '', '- 同级父项'];
			const body = scanBody(lines);
			expect(body.listItemEnds.get(0)).toBe(13);
			expect(body.listItemEnds.get(1)).toBe(11);
			expect(body.rows.filter(Boolean)).toEqual(['- 父项', '  - 子项', '    - 孙项', '  - 同级子项', '- 同级父项']);
			expect(body.headings.size).toBe(0);
			expect(takeBlock(lines.join('\n'), 0, '- 父项')!.block).toEqual(lines.slice(0, 3));
		});

		it.each(['说明 %% 未闭合', '说明 <!-- 未闭合', '%% 独立块', '<!-- 独立块'])(
			'R11-3 无引用标记的空行结束引用，%s 不影响下一段', (sample) => {
				const lines = ['- 父项', '  ' + quote + sample, ' \t', '  - 子项', '', '- 正文', '', '%%', '- 示例', '%%'];
				const body = scanBody(lines);
				expect(body.listItemEnds.get(0)).toBe(4);
				expect(body.rows.filter(Boolean)).toEqual(['- 父项', '  - 子项', '- 正文']);
			});

		it.each(['%%', '<!--'])('R11-3 跨行代码中的行首 %s 不抢占后面的行内注释', (token) => {
			const lines = [quote + '说明 ``示例', quote + token + ' ` 符号``', quote + '说明 %% 备注', '%%',
				'', '- 正文', '', '%%', '- 示例', '%%'];
			expect(scanBody(lines).rows.filter(Boolean)).toEqual(['- 正文']);
		});

		it.each(['%%', '<!--'])('R11-3 引用中另起的独立 %s 块不能跨出引用', (open) => {
			const lines = [quote + '说明', quote + open, '- 正文', '', '%%', '- 示例', '%%'];
			expect(scanBody(lines).rows.filter(Boolean)).toEqual(['- 正文']);
		});

		it.each([
			'~~~md\n%%\n~~~', '```md\n<!--\n```', '    %%\n    <!--', '<pre>\n%%\n</pre>', '<div>\n文字 <!--\n</div>',
			'<!--\n文字 %%\n-->', '%%\n文字 <!--\n%%', '说明 `%%` 和 `<!--`', '说明 ``示例\n文字 ` %% <!--``',
			'说明 \\%% 和 \\<!--', '说明 <!-- lexvoice-daily-overview:a -->', '说明 <!-- lexvoice-daily-overview:a\n-->',
		])('R11-3 引用里的 %j 不改变后续注释开闭和概要状态', (sample) => {
			const quoted = sample.split('\n').map((line) => '  ' + quote + line);
			const lines = ['- 父项', ...quoted, '', '  - 子项', '', '- [ ] 正文', '', '%%', '- [ ] 示例', '%%', '## 日程'];
			const body = scanBody(lines);
			expect(body.listItemEnds.get(0)).toBe(quoted.length + 3);
			expect(body.rows.filter(Boolean)).toEqual(['- 父项', '  - 子项', '- [ ] 正文', '## 日程']);
			expect(body.overview.size).toBe(0);
			expect(body.findHeading('日程')).toBe(lines.length - 1);
		});

		it('R11-3 顶层引用和省略引用标记的续行不进入任何正文索引', () => {
			const lines = ['## 快速笔记', quote + '## 日程', quote + '- [ ] 引用里的待办', quote + '- 09:10 速记',
				quote + '- 10:00 - 11:30 示例 🔁 every day 📅 2026-12-18', quote + '说明 %% 备注', '续行',
				'<!-- lexvoice-daily-overview:a -->', '%%', '', '- 11:40 正文', '%%', '- 11:45 示例', '%%'];
			for (const mode of ['note', 'entry'] as const) {
				const body = scanBody(lines, mode);
				expect(body.rows.filter(Boolean)).toEqual(['## 快速笔记', '- 11:40 正文']);
				expect([...body.headings.keys()]).toEqual([0]);
				expect(body.overview.size).toBe(0);
			}
			expect(parseMemos(lines.join('\n')).map((memo) => memo.text)).toEqual(['正文']);
			expect(parseFileTasks(lines.join('\n'))).toEqual([]);
		});
	});

	it.each([['<!--', '-->'], ['%%', '%%']])('R10-3 %s 行内注释不退栈，忽略其中的伪标题、围栏和同级列表', (open, close) => {
		const lines = ['- 父项', '  项目说明 ' + open, '## 示例', '~~~', '- 假项', '', close, '', '  - 子项', '', '- 乙'];
		const body = scanBody(lines);
		expect(body.listItemEnds.get(0)).toBe(9);
		expect(body.rows.filter(Boolean)).toEqual(['- 父项', '  - 子项', '- 乙']);
		expect(body.headings.size).toBe(0);
		// 与 #243 的剪块边界合并：列表项内开启的注释整段随父项剪走，不把注释从中间劈开。
		expect(takeBlock(lines.join('\n'), 0, '- 父项')!.block).toEqual(lines.slice(0, 7));
	});
	it.each(['<!-- 备注\n-->', '%% 备注\n%%', '~~~\n  <!--\n~~~'])('R10-3 独立块 %j 退出列表后不认领后文', (sample) => {
		const lines = ['- 父项', '  项目说明', ...sample.split('\n'), '', '  - 另一项'];
		expect(scanBody(lines).listItemEnds.get(0)).toBe(2);
	});
	it.each([
		['1. 甲\n0. ~~~', 3], ['1. 甲\n2)', 3], ['1. 甲\n\n33) ~~~', 4],
		['  1. 甲\n   9. ~~~', 6], ['- 1. 甲\n  2. ~~~', 5], ['1. 甲\n   - 乙\n2. ~~~', 3],
		['1) 甲\n2)     示例', 7], ['1. 甲\n2.\t   示例', 7], ['- 1. 甲\n  2.\t 示例', 9],
	] as const)('同级列表项 %j 可换序号、换标记或留空后另起代码', (prefix, columns) => {
		const pad = ' '.repeat(columns);
		const open = prefix.endsWith(')') ? prefix + '\n' + pad + '~~~' : prefix;
		const lines = [...open.split('\n'), pad + '- [ ] 示例', pad + '<!--', pad + '~~~', '- [ ] 正文'];
		expect(scanBody(lines).rows.at(-4)).toBeUndefined();
		expect(parseFileTasks(lines.join('\n')).map((t) => t.display)).toEqual(['正文']);
	});

	it.each(['1. 说明 `abc\n   2. <!--`', '1) 说明 `abc\n   0) %%`', '- 说明 `abc\n  3. <!--`'])(
		'列表内容列内另起的数字不能打断段落 %j', (prefix) => {
			expect(findHeading([...prefix.split('\n'), '## 日程'], '日程')).toBe(2);
		});

	it.each([
		['<pRe class="x">', '</PRE>'], ['<script', '</ScRiPt>'], ['<style\tmedia=all>', '</style>'],
		['<TEXTAREA>', '</textarea>'], ['<!-- 注释', '-->'], ['<?xml', '?>'], ['<!DOCTYPE', '>'], ['<![CDATA[', ']]>'],
	])('HTML 块 %s 打断段落，跨空行，结束行内反斜杠和代码不延长块', (open, close) => {
		for (const pad of ['', '   ', '  - ']) {
			const inner = pad.includes('-') ? '    ' : '';
			const lines = ['上文', pad + open, '', inner + '- [ ] 示例', inner + '## 日程',
				inner + '`\\' + close + '` <!--', '## 日程', '- [ ] 正文'];
			const body = scanBody(lines);
			expect([...body.headings.keys()]).toEqual([6]);
			expect(body.rows.filter(Boolean)).toEqual(['上文', '## 日程', '- [ ] 正文']);
			if (!inner) expect(insertUnderHeading(lines.slice(0, 5).join('\n'), '日程', ['- 10:00 Free'])).toBeNull();
		}
	});

	it.each(['<pre>%%</pre>', '<script><!--</script>', '<style>`</style>', '<textarea>~~~</textarea>',
		'<!-- 注释 \\-->', '<!-- 注释 `-->`', '说明 <!-- 注释 \\-->', '说明 <!-- 注释 `-->`',
		'说明 %% 注释 \\%%', '说明 %% 注释 `%%`', '%% 注释 \\%%', '%% 注释 `%%`',
		'<?xml `?>`', '<!a \\>', '<![CDATA[`]]>`'])('按原文在本行闭合 %j', (prefix) => {
		expect(findHeading([prefix, '## 日程'], '日程')).toBe(1);
	});

	it('预格式块可异名闭合，容器退缩后恢复解析，普通标签前缀不触发预格式块', () => {
		const lines = ['<pre>', '</style>', '## 正文', '</PRE>', '- <style>', '  ## 假', '## 真', '<prefix', '## 另一节'];
		// 独立的 </PRE> 又开启第七类块，须用空行结束。
		expect([...scanBody(lines).headings.keys()]).toEqual([2]);
		lines.splice(4, 0, '');
		expect([...scanBody(lines).headings.keys()]).toEqual([2, 7, 9]);
	});

	it.each([['<pre>', '</style>'], ['<textarea>', '</script>'], ['<script>', '</pre>'], ['<style>', '</textarea>']])(
		'R9-3 %s 在包含 %s 的行结束，大小写不敏感', (open, close) => {
			for (const block of [[open, close], [open + '内容' + close.toUpperCase()], [open, '', '内容 ' + close.toUpperCase() + ' 结束']]) {
				const lines = [...block, '', '## 日程', '- 10:00 正文'];
				expect(scanBody(lines).rows.filter(Boolean)).toEqual(['## 日程', '- 10:00 正文']);
			}
		});

	it.each(['上文\n<DIV class="x">', '上文\n</table>', '<details><summary>示例</summary>', '<section',
		'<x-tag data-id="1" lang=zh compact />', '</x-tag>', '  <code>'])('HTML 块 %j 到空行结束', (prefix) => {
		const lines = [...prefix.split('\n'), '## 假', '- [ ] 示例', '<!--', ' \t', '## 真', '- [ ] 正文'];
		expect([...scanBody(lines).headings.keys()]).toEqual([lines.length - 2]);
		expect(parseFileTasks(lines.join('\n')).map((t) => t.display)).toEqual(['正文']);
	});
	it.each(['上文\n<code>', '<diverse', '<span>正文</span>', '<x attr="未闭合>', '<https://example.org>'])(
		'段内普通标签、不完整标签和自动链接 %j 不打开 HTML 块', (prefix) => {
			const lines = [...prefix.split('\n'), '## 真'];
			expect(findHeading(lines, '真')).toBe(lines.length - 1);
		});

	it.each([
		'', '上文\n\n', '## 示例\n', '标题\n---\n', '标题\n===\n', '*\t* *\n', '~~~\n~~~\n',
		'<!-- 示例\n-->\n', '%% 示例\n%%\n', '说明 <!-- 示例\n-->\n',
		'<!-- 示例\n结束 -->\n', '%% 示例\n结束 %%\n', '<!--\n    -->\n', '%%\n    %%\n',
		'<!-- 示例\n~~~\n-->\n', '%% 示例\n```\n%%\n',
	])('%j 后的四列缩进及中间空行都是代码，非空退缩行恢复正文', (prefix) => {
		const content = prefix + '    ## 日程\n\t- [ ] 示例\n\n \t<!--\n    %%\n    <!-- lexvoice-daily-overview:a -->\n## 日程\n- [ ] 正文';
		const lines = content.split('\n');
		const body = scanBody(lines);
		expect(body.findHeading('日程')).toBe(lines.length - 2);
		expect(body.overview.size).toBe(0);
		expect(parseFileTasks(content).map((task) => task.display)).toEqual(['正文']);
	});

	it.each([
		['-     示例', 2], ['+\t  示例', 2], ['*     示例', 2], ['1)     示例', 3],
		['2.     示例', 3], ['  -\t    示例', 4], ['- -     示例', 4],
	] as const)('宽空白按一列归入列表，%j 的内容列为 %i', (marker, base) => {
		const pad = ' '.repeat(base);
		const lines = [marker, pad + '    - [ ] 示例', '', pad + '    <!--', pad + '   - [ ] 正文'];
		const body = scanBody(lines);
		for (const i of [0, 1, 3]) expect(body.rows[i]).toBeUndefined();
		expect(body.rows[4]).toBe(lines[4]);
	});

	it.each(['_ _ _', '__ _', '_\t_\t_', '* * *', '- - -', '  ***\t', '---', '===', '# 标题', '1. 一', '1) 一', '01. 一', '> 引用'])(
		'%j 中断段落，首段未配对的反引号不能吞掉注释', (boundary) => {
			const note = ['说明 `abc <!--', boundary, '结尾 `', '## 日程'].join('\n');
			expect(findHeading(note.split('\n'), '日程')).toBe(-1);
		});

	it.each(['2. ', '2) ', '3. ', '0) ', '    ', '\t', '*\n', '+\n', '1.\n'])(
		'%j 不能单独中断活动段落，闭合串必须等长', (continuation) => {
			const lines = ['说明 ``abc', continuation + '` <!-- %% `` 结束', '## 日程'].join('\n').split('\n');
			expect(findHeading(lines, '日程')).toBe(lines.length - 1);
		});

	it.each([
		'> - 组\n> 续行\n>     ~~~\n>     <!--\n>     ~~~\n', '> - 组\n续行\n>     ```\n>     %%\n',
		'- > 示例\n  > ```\n  > <!--\n', '> <!-- lexvoice-daily-overview:a -->\n', '%%\n<!-- lexvoice-daily-overview:a -->\n%%\n',
		'%% 示例 %% 后 `<!--`\n', '说明 `未闭合 <!-- 真注释\n## 假标题\n-->\n',
	])('引用退出和注释结束后不隐藏正文 %j', (prefix) => {
		const lines = (prefix + '## 日程\n- [ ] 正文').split('\n');
		const body = scanBody(lines);
		expect(body.headings.size).toBe(1);
		expect(body.findHeading('日程')).toBe(lines.length - 2);
		expect(body.overview.size).toBe(0);
		expect(body.rows.at(-1)).toBe('- [ ] 正文');
	});

	it('Setext 标题两行保持相邻，补节和追加都不能拆开标题', () => {
		const tail = '待办\n---\n- [ ] 正文';
		const result = '## 日程\n\n- 10:00 Free\n\n' + tail;
		expect(insertUnderHeading(tail, '日程', ['- 10:00 Free'], '待办')).toBe(result);
		expect(insertUnderHeading('## 日程\n\n' + tail, '日程', ['- 10:00 Free'])).toBe(result);
		expect(insertUnderHeading('日程\n---\n\n' + tail, '日程', ['- 10:00 Free'])).toBe(result.replace('## 日程', '日程\n---'));
	});

	it('开头的四列缩进分隔线不会打开属性区，标题末尾没有空格的井号属于原文', () => {
		const lines = ['    ---', '    ## 日程', '## 日程#', '  ## 日程 ###', '##'];
		const body = scanBody(lines);
		expect(body.findHeading('日程')).toBe(3);
		expect(body.sectionEnd(3)).toBe(4);
	});
});

describe('整篇解析', () => {
	it.each([
		['- [ ] First', ' '], ['10. [ ] First', '   '], ['-\t[ ] First', '   '], ['\uFEFF   + [ ] First', '\t'],
	])('内容列外的围栏、续行和相邻待办均不属于 %j', (first, gap) => {
		const sibling = gap + '- [ ] New';
		// 顶层围栏至多缩进三列。Tab 占四列，单独验证它与相邻项、续行的边界。
		const fence = gap === '\t' ? [] : ['~~~md\n- [ ] Example\n' + gap + '~~~\n'];
		for (const outside of ['', ...fence, '* * *\n', 'Text\n']) {
			const tail = (outside && gap + outside) + sibling + '\r\nTail';
			const note = first + '\r\n' + tail, lines = note.split(/\r?\n/);
			expect(takeBlock(note, 0, first)?.content).toBe((first.startsWith('\uFEFF') ? '\uFEFF' : '') + tail);
			expect(parseFileTasks(note).map((t) => t.display)).toEqual(['First', 'New']);
			expect(listContainers(lines)[0]).toEqual([0, 1]);
			expect(toggleSubLine(note, 0, first, lines.length - 2, sibling)).toBeNull();
		}
	});

	it('子项退出后，外层的围栏和兄弟项留在父块中，不能跟随原子项删除', () => {
		const rows = ['- [ ] Parent', '  - [ ] Child', '    - [ ] Grandchild', '   - - -', '   ~~~', '  - [ ] Example', '   ~~~', '   - [ ] Next'];
		expect(parseFileTasks(rows)[0]!.subtasks?.map((s) => [s.text, s.depth])).toEqual([['Child', 0], ['Grandchild', 1], ['Next', 0]]);
		expect(removeSubLine(rows.join('\n'), 0, rows[0]!, 1, rows.slice(1, 3))).toBe([rows[0], ...rows.slice(3)].join('\n'));
		expect(blockRange(rows, 0)).toEqual([0, rows.length]);
	});

	it.each([['<!--', '-->'], ['%%', '%%']])('内容列内开启的 %s 注释包含空行和退缩行，闭合后恢复缩进判断', (open, close) => {
		const rows = ['- [ ] First', '  ' + open, '', '- [ ] Hidden', close, '  - [ ] Child', ' - [ ] Next'];
		expect(blockRange(rows, 0)).toEqual([0, 6]);
		expect(parseFileTasks(rows)[0]!.subtasks?.map((s) => s.text)).toEqual(['Child']);
		expect(takeBlock(rows.join('\n'), 0, rows[0]!)?.content).toBe(rows[6]);
	});

	it('内容列内的整段围栏随块删除，有序标记过宽时新增子行也必须达到内容列', () => {
		const first = '   10. [ ] First', tail = '\t- [ ] Next';
		const rows = [first, '\t   - - -', '\t   ~~~md', '', '\t   code', '\t   ~~~', tail];
		expect(takeBlock(rows.join('\n'), 0, first)?.content).toBe(tail);
		const next = addSubLine(first + '\n' + tail, 0, first, 'Child');
		expect(next).not.toBeNull();
		expect(parseFileTasks(next!)[0]!.subtasks?.[0]?.text).toBe('Child');
	});

	it.each(['_ _ _', '___', '_\t_ _', ' * ** ', '-\t- -', '***'])('分隔线 %j 既不是目标也不是上一段目标的续行', (rule) => {
		for (const header of ['\uFEFF', '---\r\ntype: project\n---\r\n']) {
			const tail = rule + '\r\n\n## Tasks\n- [ ] Next';
			const body = header + tail;
			expect(goalOf(body).line).toBe(-1);
			expect(withGoal(body, null, 'Draft')).toBe(header + 'Draft\r\n\r\n' + tail);
			expect(withGoal(body, { line: header.length === 1 ? 0 : 3, raw: header.length === 1 ? body.split('\r')[0]! : rule }, 'Draft')).toBeNull();
			const existing = header + 'Real\n' + tail;
			expect(withGoal(existing, goalOf(existing), 'Draft')).toBe(header + 'Draft\n' + tail);
		}
	});

	it.each(['- - -', '* * *', '- - - -', '-  -   -', '_\t_ _\t', ' -\t-\t-  ', '   * * *'])('分隔线 %j 不给后续围栏增加列表层级', (rule) => {
		const rows = ['## Tasks', '', rule, '  ~~~md', '- [ ] A'];
		expect(parseFileTasks(rows)).toEqual([]);
		expect(parseFileTasks([...rows, '  ~~~', '- [ ] B']).map((t) => t.display)).toEqual(['B']);
	});

	it.each(['  - - -', '  * * *', '  1. - - -'])('分隔线 %j 只保留实际外层列表，退缩后真实兄弟项可见', (rule) => {
		const base = rule.includes('1.') ? '     ' : '  ';
		const rows = ['- [ ] Parent', '  - inner', rule, base + '  ~~~md', base + '- [ ] A', base + '  ~~~', '  - [ ] B'];
		expect(parseFileTasks(rows)[0]!.subtasks?.map((s) => s.text)).toEqual(['B']);
	});

	it('分隔线退出同级旧列表，不充当后续待办的父项', () => {
		const rows = ['  - [ ] First', '  - - -', '   - [ ] Second'];
		expect(parseFileTasks(rows).map((t) => t.display)).toEqual(['First', 'Second']);
		const nested = ['- [ ] Parent', '  - [ ] First', '  - - -', '    - [ ] Second'];
		expect(parseFileTasks(nested)[0]!.subtasks?.map((s) => s.depth)).toEqual([0, 0]);
	});

	it('紧邻段落的横线仍为 Setext 标题下划线，围栏之后可正常退出跳过节', () => {
		const rows = ['Private', '---', '  ~~~md', '- [ ] A', '  ~~~', '- [ ] B', '## Public', '- [ ] C'];
		expect(findHeading(rows, '## Private')).toBe(0);
		expect(parseFileTasks(rows, ['Private']).map((t) => t.display)).toEqual(['C']);
	});

	it.each([
		'  - ~~~md\n    code\n  ~~~\n  - [ ] A\n  ~~~',
		'  - ~~~md\n    code\n  ~~~txt\n  - [ ] A\n  ~~~',
		'  - - ~~~md\n      - [ ] A\n      ~~~',
		'  1. - ~~~md\n       - [ ] A\n       ~~~',
		'  - - ~~~md\n\t  - [ ] A\n\t  ~~~',
		'  -\t-\t~~~md\n\t\t- [ ] A\n\t\t~~~',
		'  - - ~~~md\n      code\n    ~~~\n    - [ ] A\n    ~~~',
	])('退缩后按所在列表重新开栏，同一行的标记逐层计列 %j', (block) => {
		const parent = '- [ ] First', rows = [parent, ...block.split('\n'), '  - [ ] B'];
		const at = rows.findIndex((row) => row.endsWith('] A'));
		expect(parseFileTasks(rows)[0]!.subtasks?.map((s) => s.text)).toEqual(['B']);
		expect(removeSubLine(rows.join('\n'), 0, parent, at, rows[at]!)).toBeNull();
	});

	it('从父列表退到顶格的同字符围栏开启新块，退到普通兄弟项不吞行', () => {
		const rows = ['- [ ] First', '  ~~~md', '  code', '~~~', '- [ ] A', '~~~', '- [ ] B'];
		expect(parseFileTasks(rows).map((t) => t.display)).toEqual(['First', 'B']);
		expect(parseFileTasks(['- [ ] First', '  - ~~~md', '    code', '  - [ ] A'])[0]!.subtasks?.[0]?.text).toBe('A');
	});

	it.each(['## Tasks', '~~~md', '## Private', '## Milestones'])('文件首字符 BOM 不遮挡 %s，写入保留原文', (first) => {
		const body = '\uFEFF' + first + '\r\n- [ ] A\n' + (first === '~~~md' ? '~~~\n' : '');
		expect(goalOf(body).text).toBe('');
		expect(withGoal(body, null, 'Probe')).toBe('\uFEFFProbe\r\n\r\n' + body.slice(1));
		expect(parseFileTasks(body, ['## Private'])).toHaveLength(['~~~md', '## Private'].includes(first) ? 0 : 1);
		if (first === '## Milestones') expect(withMilestone(body, 'New', undefined, 'en')).toBe(body + '- [ ] New\n');
	});

	it('带 BOM 的首行提示框仍优先于普通段落，非首行不剥 BOM', () => {
		const body = '\uFEFF> [!info] Goal\n> Original\n\nText';
		expect(withGoal(body, goalOf(body), 'New')).toBe(body.replace('Original', 'New'));
		expect(findHeading(['text', '\uFEFF## Tasks'], 'Tasks')).toBe(-1);
	});

	it.each(['  ~~~md\n  example', '  <!--', '  text %%', '  ## Private', '  - ~~~md\n    code'])('相同旧子项不能证明新子项可见 %j', (tail) => {
		const parent = '- [ ] First';
		expect(addSubLine(parent + '\n  - [ ] Probe\n' + tail, 0, parent, 'Probe', ['## Private'])).toBeNull();
	});

	it('即使直接提供围栏中示例的行号和原文也不能删改', () => {
		const parent = '- [ ] First', child = '    - [ ] A';
		const note = [parent, '    ~~~', child, '    ~~~', '  - [ ] B'].join('\n');
		expect(removeSubLine(note, 0, parent, 2, child)).toBeNull();
		expect(toggleSubLine(note, 0, parent, 2, [child])).toBeNull();
		expect(editSubLine(note, 0, parent, 2, child, 'Changed')).toBeNull();
	});

	it.each(['---', '\uFEFF---'])('属性区 %j 未闭合时不向首尾或块标量里的待办写入', (open) => {
		const parent = '  - [ ] P', child = '    - [ ] A';
		const note = [open, 'about: |', parent, child, '  ---', '  ...', ''].join('\r\n');
		expect(parseFileTasks(note)).toEqual([]);
		expect(withGoal(note, null, 'New')).toBeNull();
		expect(withMilestone(note, 'New', undefined, 'en')).toBeNull();
		expect(editLine(note, 2, parent, () => 'Changed')).toBeNull();
		expect(takeBlock(note, 2, parent)).toBeNull();
		expect(insertAfterBlock(note, 2, parent, ['new'])).toBeNull();
		expect(addSubLine(note, 2, parent, 'New')).toBeNull();
		expect(toggleSubLine(note, 2, parent, 3, child)).toBeNull();
		expect(editSubLine(note, 2, parent, 3, child, 'New')).toBeNull();
		expect(removeSubLine(note, 2, parent, 3, child)).toBeNull();
	});

	it.each(['    ', '     ', '\t', ' \t ', '  \t '])('列表内按内容列判断围栏，缩进 %j', (indent) => {
		const rows = ['- [ ] First', indent + '~~~~md', indent + '~~~', indent + '~~~ extra',
			indent + '三行示例', indent + '- [ ] A', '  ~~~~~\t', '  - [ ] B'];
		const tasks = parseFileTasks(rows, ['Private']);
		expect(tasks.map((t) => t.display)).toEqual(['First']);
		expect(tasks[0]!.subtasks?.map((s) => s.text)).toEqual(['B']);
	});

	it.each(['      ~~~', '  \t   ~~~', '    ~~~'])('嵌套列表的围栏 %j 随容器退缩结束，重新处理同一行', (open) => {
		const rows = ['- [ ] First', '  - [ ] Parent', open, '    - [ ] A', '  - [ ] B', '  ## Private', '  - [ ] C'];
		expect(parseFileTasks(rows, ['Private'])[0]!.subtasks?.map((s) => s.text)).toEqual(['Parent', 'B']);
	});

	it('有序列表使用标记和空白后的列，顶层围栏仍只允许三列缩进', () => {
		const rows = ['10. [ ] First', '       ~~~', '    - [ ] A', '    ~~~', '    - [ ] B', 'End', '    ~~~', '- [ ] C'];
		const tasks = parseFileTasks(rows);
		expect(tasks.map((t) => t.display)).toEqual(['First', 'C']);
		expect(tasks[0]!.subtasks?.map((s) => s.text)).toEqual(['B']);
	});

	it.each([
		'~~~~md\n~~~\n### Milestones\n~~~~',
		'~~~~\n~~~\n~~~~ extra\n## Fake\n    ~~~~\n## Fake\n~~~~~',
		'~~~\n```\n## Fake\n~~~',
		'<!--\n## Fake\n-->',
		'text <!--\n## Fake\n-->',
		'text %%\n## Fake\n%%',
		'<!-- lexvoice-daily-overview -->\n## Fake\n<!-- lexvoice-daily-overview-end -->',
	])('跳过节、真实标题与里程碑边界共用同一结构 %s', (block) => {
		const lines = ['## Private', ...block.split('\n'), '- [ ] hidden', '## Milestones', '- [ ] visible'];
		const at = lines.length - 2;
		expect(parseFileTasks(lines, ['Private']).map((t) => t.display)).toEqual(['visible']);
		expect(findHeading(lines, 'Fake')).toBe(-1);
		expect(sectionEnd(lines, 0)).toBe(at);
		expect(milestoneRanges(lines)).toEqual([{ start: at, end: lines.length }]);
	});

	it.each(['<!--', '%%'])('正文行尾 %s 可开启跨行注释，行内代码中的标记不生效', (marker) => {
		const note = ['text `' + marker + '`', '- [ ] first', 'text ``a ` ' + marker + '``', '- [ ] second',
			'text ' + marker, '- [ ] hidden', marker === '%%' ? '%%' : '-->', '- [ ] third'];
		expect(parseFileTasks(note).map((t) => t.display)).toEqual(['first', 'second', 'third']);
	});

	it('Setext 标题按级别划分跳过节，插入里程碑保留标题下划线', () => {
		const note = 'Private\n---\n### Child\n- [ ] hidden\nMilestones\n---\n\n## Next\n';
		expect(parseFileTasks(note, ['Private'])).toEqual([]);
		expect(milestoneRanges(note.split('\n'))).toEqual([{ start: 4, end: 7 }]);
		expect(withMilestone(note, 'M', undefined, 'en')).toBe(note.replace('## Next', '- [ ] M\n\n## Next'));
	});

	it('反引号围栏信息不能含反引号，列表项后分隔线不结束跳过节', () => {
		const note = '## Private\n- [ ] A\n---\n- [ ] B\n```x`y\n## Public\n- [ ] C';
		expect(parseFileTasks(note, ['Private']).map((t) => t.display)).toEqual(['C']);
	});

	it('待办：跳过会议概要和子待办', () => {
		const ts = parseFileTasks(FULL, ['## 今日会议概要']);
		expect(ts.map((t) => t.display)).toEqual(['练琴', '首页初稿评审', '咖啡豆风味调研']);
		expect(ts[1]!.line).toBe(12);
	});

	it('LexVoice 概要块没有标题也跳过', () => {
		const note = '<!-- lexvoice-daily-overview:a -->\n- [ ] 里面\n<!-- lexvoice-daily-overview-end:a -->\n- [ ] 外面\n';
		expect(parseFileTasks(note).map((t) => t.display)).toEqual(['外面']);
	});

	it.each(['\\<!-- lexvoice-daily-overview:a -->', '说明 `<!-- lexvoice-daily-overview:a -->`', '~~~\n<!-- lexvoice-daily-overview:a -->\n~~~'])(
		'转义或代码中的概要注释示例不隐藏后续待办和快速笔记 %j', (prefix) => {
			const note = prefix + '\n- [ ] Write\n- 07:00 Record';
			expect(parseFileTasks(note)).toMatchObject([{ display: 'Write' }]);
			expect(parseMemos(note)).toMatchObject([{ text: 'Record' }]);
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
