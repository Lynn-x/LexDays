import { describe, expect, it } from 'vitest';
import { inlinePlain, splitInline, wikilinkLabel } from '../src/domain/inline';
import { stripInlineMarkdown } from '../src/domain/markdown';

const T = (text: string) => ({ kind: 'text', text });
const W = (text: string, target: string) => ({ kind: 'wikilink', text, target });
const C = (text: string) => ({ kind: 'code', text });
const G = (tag: string) => ({ kind: 'tag', text: `#${tag}`, tag });
const S = (...children: unknown[]) => ({ kind: 'strong', children });
const E = (...children: unknown[]) => ({ kind: 'em', children });

describe('splitInline：一行文字拆成文字、标签、链接', () => {
	it('空文本和纯文字', () => {
		expect(splitInline('')).toEqual([]);
		expect(splitInline('沿着小路往前走')).toEqual([T('沿着小路往前走')]);
	});

	it('[[目标|显示名]] 显示显示名（实机那一条：中文、空格、冒号）', () => {
		expect(splitInline('[[2026-12-04 河口观鸟路线图|观鸟路线]]: 沿着小路往前走，就能看见芦苇荡。')).toEqual([
			W('观鸟路线', '2026-12-04 河口观鸟路线图'),
			T(': 沿着小路往前走，就能看见芦苇荡。'),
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

	it('行内代码、注释、转义里的不算链接：代码成代码，注释不显示，转义还原字面', () => {
		expect(splitInline('`[[A]]`')).toEqual([C('[[A]]')]);
		expect(splitInline('``[[A]] ` ``')).toEqual([C('[[A]] ` ')]);
		expect(splitInline('<!-- [[A]] -->')).toEqual([]);
		expect(splitInline('前%% 藏起来 %%后')).toEqual([T('前后')]);
		expect(splitInline('\\[[A]]')).toEqual([T('[[A]]')]);
		expect(splitInline('`[[A]]` [[B]]')).toEqual([C('[[A]]'), T(' '), W('B', 'B')]);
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
			expect(inlinePlain(splitInline(raw))).toBe(raw);
		}
		expect(splitInline('[](https://example.com)')).toEqual([{ kind: 'mdlink', text: 'https://example.com', href: 'https://example.com' }]);
	});

	it('带尖括号的文字只是文字（界面按文本画，不当 HTML）', () => {
		expect(splitInline('<img src=x onerror=alert(1)> [[<b>A</b>]]')).toEqual([
			T('<img src=x onerror=alert(1)> '), W('<b>A</b>', '<b>A</b>'),
		]);
	});
});

describe('splitInline：行内 Markdown 格式', () => {
	it('中文句号后多一个空格再收尾，仍是粗体，不露 **', () => {
		const raw = '**周末去河边散步，买了一束花。 **';
		expect(splitInline(raw)).toEqual([S(T('周末去河边散步，买了一束花。'))]);
		expect(splitInline('**走了 1.5 公里，在桥边看见两只白鹭。 **')).toEqual([S(T('走了 1.5 公里，在桥边看见两只白鹭。'))]);
		expect(stripInlineMarkdown(raw)).not.toContain('*');
	});
	it('粗体、斜体、粗斜体、删除线、高亮、代码', () => {
		expect(splitInline('**粗** __也粗__ *斜* _也斜_')).toEqual([S(T('粗')), T(' '), S(T('也粗')), T(' '), E(T('斜')), T(' '), E(T('也斜'))]);
		expect(splitInline('***粗斜***')).toEqual([S(E(T('粗斜')))]);
		expect(splitInline('~~划掉~~ ==重点==')).toEqual([{ kind: 'del', children: [T('划掉')] }, T(' '), { kind: 'mark', children: [T('重点')] }]);
		expect(splitInline('跑 `npm test` 了')).toEqual([T('跑 '), C('npm test'), T(' 了')]);
		expect(splitInline('`**不解析**`')).toEqual([C('**不解析**')]);
	});
	it('嵌套：粗体里套内链、标签、代码、斜体', () => {
		expect(splitInline('**见 [[周会|结论]] #工作 和 `x`**')).toEqual([S(T('见 '), W('结论', '周会'), T(' '), G('工作'), T(' 和 '), C('x'))]);
		expect(splitInline('**#工作**')).toEqual([S(G('工作'))]);
		expect(splitInline('**粗体里的 *斜体***')).toEqual([S(T('粗体里的 '), E(T('斜体')))]);
		expect(splitInline('==**很重要**==')).toEqual([{ kind: 'mark', children: [S(T('很重要'))] }]);
	});
	it('不误伤：算式、下划线变量名、转义、没收尾的符号', () => {
		for (const raw of ['a * b * c', '2 ** 3 ** 4', 'foo_bar_baz', 'snake_case_name', '**没收尾', '~单个~', '= = 等号', 'a == b', '** **']) {
			expect(splitInline(raw)).toEqual([T(raw)]);
		}
		expect(splitInline('\\*不是斜体\\*')).toEqual([T('*不是斜体*')]);
		expect(splitInline('\\#不是标签')).toEqual([T('#不是标签')]);
	});
	it('收尾符号后面紧贴的 #字 不是标签；前面有空白才是', () => {
		expect(splitInline('**粗**#tag')).toEqual([S(T('粗')), T('#tag')]);
		expect(splitInline('**粗** #tag')).toEqual([S(T('粗')), T(' '), G('tag')]);
	});
	it('大量未闭合的符号保持线性耗时（6000 字和 24000 字）', () => {
		for (const unit of ['*a ', '_a ', '**a ', '~~a ', '==a ']) {
			const t0 = performance.now();
			const small = splitInline(unit.repeat(2000));
			const t1 = performance.now();
			const big = splitInline(unit.repeat(8000));
			const t2 = performance.now();
			// 单符号（* _）收不了尾，原样留着；双符号会两两配对，这里只看耗时
			if (unit.length === 3) { expect(inlinePlain(small)).toBe(unit.repeat(2000)); expect(inlinePlain(big)).toBe(unit.repeat(8000)); }
			expect(t2 - t1).toBeLessThan(250);
			expect(t1 - t0).toBeLessThan(100);
		}
	});
	it('带尖括号的格式内容只是文字', () => {
		expect(splitInline('**<script>x</script>**')).toEqual([S(T('<script>x</script>'))]);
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
