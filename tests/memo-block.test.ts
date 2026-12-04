import { describe, expect, it } from 'vitest';
import { parseMemos, replaceBlock } from '../src/domain/note';
import { renameSpanTag } from '../src/domain/spans';

describe('快速笔记读取边界和整块核对', () => {
	it('节内带钟点和不带钟点都读，节外只读钟点；排除待办、日程、重复标题、代码、YAML 和缩进列表', () => {
		const content = [
			'---', 'note: - 10:00 YAML', '---', '- 08:00 节外', '- 节外普通列表',
			'## 快速笔记', '- 🙂 没有钟点', '  续行', '- 09:00 带钟点', '- [ ] 待办',
			'  - 子列表', '```', '- 10:00 代码', '```', '## 日程', '- 09:00 - 10:00 会',
			'## 待办', '- 11:00 不读', '## 跳过', '- 12:00 跳过', '## 其它', '- 13:00 老数据',
			'## 跳过', '- 14:00 第二个跳过',
		].join('\n');
		const ms = parseMemos(content, ['## 跳过']);
		expect(ms.map((m) => m.text)).toEqual(['节外', '没有钟点\n续行', '带钟点', '老数据']);
		expect(ms[1]).toMatchObject({ timed: false, time: '', mood: 4, end: 8, raw: ['- 🙂 没有钟点', '  续行'] });
		expect(ms[2]?.timed).toBe(true);
	});
	it('自定义英文标题和排除节', () => {
		expect(parseMemos('## Notes\n- untimed\n## Tasks\n- 12:00 not memo\n## Events\n- 14:00 event', [], '## Notes', ['## Tasks', '## Events']).map((m) => m.text)).toEqual(['untimed']);
	});
	it('快速笔记节里的有序列表项也读，节外有序列表不扩张旧规则', () => {
		const memos = parseMemos('1. 08:00 节外不读\n## 快速笔记\n1. 有序正文\n2) 09:00 有序钟点\n3. [ ] 待办\n');
		expect(memos.map((m) => [m.text, m.timed])).toEqual([['有序正文', false], ['有序钟点', true]]);
	});
	it('多段续行原样保留，删除后其它正文与 CRLF 不变', () => {
		const block = ['- 09:00 🙂 原文', '  续行', '', '  后一段'];
		const content = ['## 快速笔记', ...block, '', '- 下一条', ''].join('\r\n');
		const memo = parseMemos(content)[0]!;
		expect(memo.raw).toEqual(block);
		expect(replaceBlock(content, 1, memo.raw, [])).toBe('## 快速笔记\r\n\r\n- 下一条\r\n');
		expect(replaceBlock(content, 1, memo.raw, ['- 09:00 🙂 新文'])).toBe('## 快速笔记\r\n- 09:00 🙂 新文\r\n\r\n- 下一条\r\n');
	});
	it('续行改过、增加或减少都拒绝覆盖；行号变动但唯一整块可定位', () => {
		const original = ['- 09:00 a', '  b'];
		expect(replaceBlock('- 09:00 a\n  c\n', 0, original, [])).toBeNull();
		expect(replaceBlock('- 09:00 a\n  b\n  c\n', 0, original, [])).toBeNull();
		expect(replaceBlock('- 09:00 a\n', 0, original, [])).toBeNull();
		expect(replaceBlock('前言\n- 09:00 a\n  b\n', 0, original, [])).toBe('前言\n');
		expect(replaceBlock('- 09:00 a\n  b\n- 09:00 a\n  b\n', 9, original, [])).toBeNull();
	});
});

describe('期间标签改名', () => {
	it('只换准确前缀和名字，兼容 #，合并已有目标去重，输入不变', () => {
		const list = ['工作', '#期间/旧', '期间/新', '期间/旧后缀', '其它/旧'];
		expect(renameSpanTag(list, '期间/', '旧', '新')).toEqual(['工作', '期间/新', '期间/旧后缀', '其它/旧']);
		expect(list[1]).toBe('#期间/旧');
	});
});
