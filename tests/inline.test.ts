import { describe, expect, it } from 'vitest';
import { splitInline, wikilinkLabel } from '../src/domain/inline';

const T = (text: string) => ({ kind: 'text', text });
const W = (text: string, target: string) => ({ kind: 'wikilink', text, target });

describe('splitInline：一行文字拆成文字、标签、链接', () => {
	it('空文本和纯文字', () => {
		expect(splitInline('')).toEqual([]);
		expect(splitInline('一条线走到底')).toEqual([T('一条线走到底')]);
	});

	it('[[目标|显示名]] 显示显示名（实机那一条：中文、空格、冒号）', () => {
		expect(splitInline('[[2026-12-04 直播脚本与演示动线复盘会|动线复盘]]: 一条线走到底，观众才跟得上。')).toEqual([
			W('动线复盘', '2026-12-04 直播脚本与演示动线复盘会'),
			T(': 一条线走到底，观众才跟得上。'),
		]);
	});

	it('[[目标]] 显示目标；带路径的照写的显示', () => {
		expect(splitInline('见 [[青禾展览]]')).toEqual([T('见 '), W('青禾展览', '青禾展览')]);
		expect(splitInline('[[项目/00. 青禾主页]]')).toEqual([W('项目/00. 青禾主页', '项目/00. 青禾主页')]);
	});

	it('小标题和段落链接：目标原样留着给 Obsidian 打开，显示名好读', () => {
		expect(splitInline('[[周会#结论]]')).toEqual([W('周会 > 结论', '周会#结论')]);
		expect(splitInline('[[周会#结论#下一步]]')).toEqual([W('周会 > 结论 > 下一步', '周会#结论#下一步')]);
		expect(splitInline('[[#结论]]')).toEqual([W('结论', '#结论')]);
		expect(splitInline('[[周会#^a1b2]]')).toEqual([W('周会', '周会#^a1b2')]);
		expect(splitInline('[[#^a1b2]]')).toEqual([W('^a1b2', '#^a1b2')]);
		expect(splitInline('[[周会#结论|结论那段]]')).toEqual([W('结论那段', '周会#结论')]);
	});

	it('多个链接、标签、外链混排，顺序不变', () => {
		expect(splitInline('和 [[人/超哥|超哥]] 聊 [[数据底座]] #工作，参考[文档](https://example.com/a?b=1)。')).toEqual([
			T('和 '), W('超哥', '人/超哥'), T(' 聊 '), W('数据底座', '数据底座'), T(' '),
			{ kind: 'tag', text: '#工作', tag: '工作' }, T('，参考'),
			{ kind: 'mdlink', text: '文档', href: 'https://example.com/a?b=1' }, T('。'),
		]);
		expect(splitInline('[[A]][[B]]')).toEqual([W('A', 'A'), W('B', 'B')]);
	});

	it('显示名为空用目标；显示名里还有 | 的整段当显示名；两头空格去掉', () => {
		expect(splitInline('[[A|]]')).toEqual([W('A', 'A')]);
		expect(splitInline('[[A|b|c]]')).toEqual([W('b|c', 'A')]);
		expect(splitInline('[[ A | 别名 ]]')).toEqual([W('别名', 'A')]);
	});

	it('没写完、空的、跨行的 [[ 原样保留', () => {
		for (const raw of ['[[没写完', '没写完]]', '[[只有一个]', '[[]]', '[[ ]]', '[[|别名]]', '[[第一行\n第二行]]']) {
			expect(splitInline(raw)).toEqual([T(raw)]);
		}
		expect(splitInline('[[没写完 [[B]]')).toEqual([T('[[没写完 '), W('B', 'B')]);
	});

	it('行内代码、注释、转义里的不算链接', () => {
		for (const raw of ['`[[A]]`', '``[[A]] ` ``', '<!-- [[A]] -->', '\\[[A]]']) {
			expect(splitInline(raw)).toEqual([T(raw)]);
		}
		expect(splitInline('`[[A]]` [[B]]')).toEqual([T('`[[A]]` '), W('B', 'B')]);
	});

	it('链接里的 # 不当标签', () => {
		expect(splitInline('[[笔记#工作]] #生活')).toEqual([
			W('笔记 > 工作', '笔记#工作'), T(' '), { kind: 'tag', text: '#生活', tag: '生活' },
		]);
	});

	it('![[嵌入]] 当一个链接；图片和非 http(s) 的外链原样保留', () => {
		expect(splitInline('![[图.png]]')).toEqual([W('图.png', '图.png')]);
		for (const raw of ['![图](https://example.com/a.png)', '[点我](javascript:alert(1))', '[本地](file:///example/a.txt)', '[空]()']) {
			expect(splitInline(raw).every((tok) => tok.kind === 'text')).toBe(true);
			expect(splitInline(raw).map((tok) => tok.text).join('')).toBe(raw);
		}
		expect(splitInline('[](https://example.com)')).toEqual([{ kind: 'mdlink', text: 'https://example.com', href: 'https://example.com' }]);
	});

	it('带尖括号的文字只是文字（界面按文本画，不当 HTML）', () => {
		expect(splitInline('<img src=x onerror=alert(1)> [[<b>A</b>]]')).toEqual([
			T('<img src=x onerror=alert(1)> '), W('<b>A</b>', '<b>A</b>'),
		]);
	});
});

describe('wikilinkLabel', () => {
	it.each([
		['笔记', '笔记'], ['笔记#小标题', '笔记 > 小标题'], ['#小标题', '小标题'],
		['笔记#^id', '笔记'], ['#^id', '^id'], ['笔记#', '笔记'],
	])('%s → %s', (target, label) => {
		expect(wikilinkLabel(target)).toBe(label);
	});
});
