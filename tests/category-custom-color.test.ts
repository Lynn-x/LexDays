import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { categoryIdError, categoryTone, cleanCategories } from '../src/domain/category';
import { cleanHex, customToneCss } from '../src/domain/colors';
import { applyCustomTones, clearAppearance } from '../src/appearance';
import { addCategoryError } from '../src/settings/colors';
import { categoryShare } from '../src/domain/share';
import { setLang } from '../src/i18n';

describe('分类自定义颜色（customColor）', () => {
	it('色号规范成 #rrggbb 小写：6 位、3 位、带不带 # 都认，别的不认', () => {
		expect(['#E07A5F', 'e07a5f', ' #e7a ', 'E7A'].map(cleanHex)).toEqual(['#e07a5f', '#e07a5f', '#ee77aa', '#ee77aa']);
		expect(['', 'red', '#12345', '#1234567', 'zzzzzz', '#e07a5f80', 12, null].map(cleanHex)).toEqual(Array(8).fill(undefined));
	});

	it('cleanCategories 保留合法 customColor、丢掉不合法的；没有自定义色的旧配置原样不多出字段', () => {
		const out = cleanCategories([
			{ id: '工作', name: '工作', color: 'blue', customColor: '#E07A5F' },
			{ id: '生活', name: '生活', color: 'green', customColor: 'not-a-color' },
			{ id: '个人', name: '个人', color: 'orange' },
			{ id: '学习', color: 'red', customColor: 'abc' },
		]);
		expect(out).toEqual([
			{ id: '工作', name: '工作', color: 'blue', customColor: '#e07a5f' },
			{ id: '生活', name: '生活', color: 'green' },
			{ id: '个人', name: '个人', color: 'orange' },
			{ id: '学习', name: '学习', color: 'red', customColor: '#aabbcc' },
		]);
		expect(Object.keys(out[1]!)).toEqual(['id', 'name', 'color']);
		// 自定义色不合法时，色槽还在，照样能用
		expect(cleanCategories([{ id: 'x1', color: 'nope', customColor: '#e07a5f' }])).toEqual([]);
	});

	it('界面颜色：有自定义色用自定义色，否则色槽，无分类铅笔灰；占比条等派生数据也带上', () => {
		expect(categoryTone({ color: 'blue', customColor: '#e07a5f' })).toBe('#e07a5f');
		expect(categoryTone({ color: 'blue' })).toBe('blue');
		expect(categoryTone({ color: 'blue', customColor: 'nope' })).toBe('blue');
		expect(categoryTone(null)).toBe('gray');
		const categories = cleanCategories([{ id: '工作', color: 'blue', customColor: '#e07a5f' }, { id: '生活', color: 'green' }]);
		expect(categoryShare(new Map([['工作', 60], ['生活', 60]]), categories).map((s) => s.color)).toEqual(['#e07a5f', 'green']);
	});

	it('样式：每个自定义色一条规则只定 --lp-pc，去重；样式表里自定义色和色槽共用浅深两套派生色', () => {
		expect(customToneCss(['#E07A5F', 'e07a5f', 'nope', '#336699'])).toBe([
			'[class~="lp-pc-#e07a5f"][class~="lp-pc-#e07a5f"] { --lp-pc: #e07a5f; }',
			'[class~="lp-pc-#336699"][class~="lp-pc-#336699"] { --lp-pc: #336699; }',
		].join('\n'));
		const css = readFileSync('src/styles.src.css', 'utf8');
		const light = /\.lp-pc-gray, \[class\*="lp-pc-#"\] \{\s*--lp-pc-bg: color-mix\(in oklab, var\(--lp-pc\) 13%/.test(css);
		const dark = /theme-dark \[class\*="lp-pc-#"\]:not\(:where\(\.lp-export\.theme-light, \.lp-export\.theme-light \*\)\) \{\s*--lp-pc-bg: color-mix\(in oklab, var\(--lp-pc\) 21%/.test(css);
		expect([light, dark]).toEqual([true, true]);
	});

	it('每个窗口一份 <style>：有自定义色就写、改了就换、没有就去掉；卸载清理（导出从同一份样式表取色）', () => {
		const head: { id: string; textContent: string; remove: () => void }[] = [];
		const doc = {
			head: { appendChild: (el: (typeof head)[number]) => head.push(el) },
			createElement: () => {
				const el = { id: '', textContent: '', remove: vi.fn(() => { head.splice(head.indexOf(el), 1); }) };
				return el;
			},
			getElementById: (id: string) => head.find((el) => el.id === id) ?? null,
			body: { removeAttribute: vi.fn(), removeClasses: vi.fn(), setCssProps: vi.fn() },
		} as unknown as Document;
		applyCustomTones(doc, [{ customColor: '#e07a5f' }, {}]);
		expect(head.map((el) => [el.id, el.textContent])).toEqual([['lp-custom-tones', '[class~="lp-pc-#e07a5f"][class~="lp-pc-#e07a5f"] { --lp-pc: #e07a5f; }']]);
		applyCustomTones(doc, [{ customColor: '#336699' }]);
		expect(head).toHaveLength(1);
		expect(head[0]!.textContent).toContain('#336699');
		applyCustomTones(doc, []);
		expect(head).toHaveLength(0);
		applyCustomTones(doc, [{ customColor: '#336699' }]);
		clearAppearance(doc);
		expect(head).toHaveLength(0);
	});
});

describe('添加分类的校验', () => {
	it('纯数字、重名（不分大小写）、空格和符号各有原因；合法的放行', () => {
		const existing = [{ id: 'Work' }, { id: '生活' }];
		expect(['111', '#2026', 'work', '#生活', '学 习', 'a.b', 'a/b', '工作', 'Q4-plan', 'reading_list', '2026计划']
			.map((raw) => categoryIdError(raw, existing)))
			.toEqual(['digits', 'digits', 'duplicate', 'duplicate', 'invalid', 'invalid', 'invalid', undefined, undefined, undefined, undefined]);
		setLang('zh');
		expect(addCategoryError('111', existing)).toBe('分类名不能全是数字（Obsidian 标签不支持纯数字）');
		setLang('en');
		expect([addCategoryError('111', existing), addCategoryError('work', existing), addCategoryError('a b', existing)]).toEqual([
			'Category names can’t be only numbers (Obsidian tags don’t allow it)',
			'A category with this name already exists',
			'Category names can only contain letters, numbers, underscores or hyphens',
		]);
		setLang('zh');
		// 放行的 id 和存盘清洗规则一致，不会被静默丢掉
		for (const id of ['工作', 'Q4-plan', 'reading_list', '2026计划']) expect(cleanCategories([{ id, color: 'red' }])).toHaveLength(1);
	});
});

describe('月视图里程碑行', () => {
	it('撑满剩下宽度的是文字，不是排在最前面的小旗（旧规则 span:first-of-type 把小旗撑开，后面一大段空白）', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).not.toMatch(/\.lp-mt > span:first-of-type/);
		expect(css).toMatch(/\.lp-mt > span\.lp-ink \{ flex: 1; min-width: 0;/);
		expect(css).toMatch(/\.lp-pj-flag \{\s*flex: none;/);
	});
});
