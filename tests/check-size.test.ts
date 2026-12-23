import { readFileSync } from 'node:fs';
import postcss, { type ChildNode } from 'postcss';
import { expect, it } from 'vitest';

it('生产包的字节上限，等于上限可构建，多一字节要失败', async () => {
	const script = '../scripts/check-size.mjs';
	const { checkSize } = await import(script);
	expect(() => checkSize(1_300_000, 1_450_000)).not.toThrow();
	expect(() => checkSize(1_300_001, 0)).toThrow('main.js');
	expect(() => checkSize(0, 1_450_001)).toThrow('styles.css');
});

// 只忽略注释和排版位置。保留嵌套层级、出现次序、重复声明和 !important。
function rules(nodes: ChildNode[]): unknown[] {
	return nodes.filter(n => n.type !== 'comment').map(n => {
		if (n.type === 'decl') return [n.type, n.prop, n.value, !!n.important];
		if (n.type === 'rule') return [n.type, n.selector, rules(n.nodes)];
		return [n.type, n.name, n.params, n.nodes && rules(n.nodes)];
	});
}

it('去掉开发注释后样式规则相同，Style Settings 和四份字体许可原样保留', async () => {
	const script = '../scripts/build-styles.mjs';
	const { stripDevComments, renderStyles, BUNDLED_FONTS } = await import(script);
	const src = readFileSync('src/styles.src.css', 'utf8');
	const clean = stripDevComments(src);
	const out = renderStyles();
	expect(out.endsWith(clean)).toBe(true);
	expect(Buffer.byteLength(clean)).toBeLessThan(Buffer.byteLength(src));
	expect(rules(postcss.parse(clean).nodes)).toEqual(rules(postcss.parse(src).nodes));
	const settings = src.match(/\/\*\s*@settings\b[\s\S]*?\*\//g);
	expect(settings).toHaveLength(1);
	expect(out.match(/\/\*\s*@settings\b[\s\S]*?\*\//g)).toEqual(settings);
	expect(BUNDLED_FONTS).toHaveLength(4);
	for (const [, file] of BUNDLED_FONTS) {
		const notice = readFileSync('licenses/' + file.replace('-Regular.ttf', '-OFL.txt'), 'utf8');
		expect(out.includes(notice.replaceAll('*/', '* /'))).toBe(true);
	}
	expect(stripDevComments('a { content: "/*文字*/"; /*开发*/ }')).toBe('a { content: "/*文字*/";  }');
});
