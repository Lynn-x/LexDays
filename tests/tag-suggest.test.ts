// 快速笔记 `#` 标签联想：触发判断、分类置顶去重、全库标签排序过滤、选中替换，以及弹层打开时 Enter / Esc 不误保存。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { setLang } from '../src/i18n';
import type { Category } from '../src/domain/category';
import {
	applyTagSuggestion,
	findTagTrigger,
	openTagSuggest,
	tagSuggest,
	tagSuggestions,
	vaultTagCounts,
	type TagSuggestion,
} from '../src/views/today/tagSuggest';
import type LexDaysPlugin from '../src/main';
import type { App } from 'obsidian';
import { placeSuggestPopup } from '../src/views/suggestPopup';

const CATS: Category[] = [
	{ id: '工作', name: '工作', color: 'blue' },
	{ id: '生活', name: '生活', color: 'green' },
	{ id: 'client', name: '客户', color: 'orange' },
];
const TAGS = { 读书: 3, 工作日志: 9, Work: 4, 工作: 20, clear: 2, 'project/client-a': 5, 周记: 8 };

const names = (list: TagSuggestion[]) => list.map((x) => (x.kind === 'category' ? `c:${x.category.id}` : `t:${x.tag}`));

beforeEach(() => setLang('zh'));

describe('findTagTrigger', () => {
	it('开头或空白后的 # 触发，取到光标为止的查询字', () => {
		expect(findTagTrigger('#', 1)).toEqual({ start: 0, end: 1, query: '' });
		expect(findTagTrigger('开会 #工', 5)).toEqual({ start: 3, end: 5, query: '工' });
		expect(findTagTrigger('开会\n#cl', 6)).toEqual({ start: 3, end: 6, query: 'cl' });
		expect(findTagTrigger('开会 ＃生', 5)).toEqual({ start: 3, end: 5, query: '生' });
	});
	it('foo#bar、网址锚点、标签已结束、[[ 里都不触发', () => {
		expect(findTagTrigger('foo#bar', 7)).toBeNull();
		expect(findTagTrigger('见 https://a.com/#top', 20)).toBeNull();
		expect(findTagTrigger('#工作 继续写', 7)).toBeNull();
		expect(findTagTrigger('[[项目 #a', 7)).toBeNull();
		expect(findTagTrigger('', 0)).toBeNull();
	});
});

describe('tagSuggestions', () => {
	it('空查询：分类按配置顺序置顶，全库标签去掉与分类同名（不分大小写）后按次数、名称排', () => {
		expect(names(tagSuggestions(CATS, TAGS, ''))).toEqual([
			'c:工作', 'c:生活', 'c:client',
			't:工作日志', 't:周记', 't:project/client-a', 't:Work', 't:读书', 't:clear',
		]);
	});
	it('前缀命中排在包含命中前面，分类可按显示名搜到', () => {
		expect(names(tagSuggestions(CATS, TAGS, '工'))).toEqual(['c:工作', 't:工作日志']);
		expect(names(tagSuggestions(CATS, TAGS, 'cl'))).toEqual(['c:client', 't:clear', 't:project/client-a']);
		expect(names(tagSuggestions(CATS, TAGS, '客'))).toEqual(['c:client']);
	});
	it('大小写不同的同一标签合并计数，显示用得多的写法', () => {
		const list = tagSuggestions([], { todo: 1, TODO: 5, ToDo: 2 }, '');
		expect(list).toEqual([{ kind: 'tag', tag: 'TODO', count: 8 }]);
	});
	it('没有匹配时返回空，照常自建新标签', () => {
		expect(tagSuggestions(CATS, TAGS, '不存在')).toEqual([]);
	});
});

describe('vaultTagCounts', () => {
	it('读 metadataCache.getTags 并去掉 #；没有这个方法时为空', () => {
		const app = { metadataCache: { getTags: () => ({ '#读书': 2, '#a/b': 1 }) } } as unknown as App;
		expect(vaultTagCounts(app)).toEqual({ 读书: 2, 'a/b': 1 });
		expect(vaultTagCounts({ metadataCache: {} } as unknown as App)).toEqual({});
	});
});

describe('applyTagSuggestion', () => {
	it('替换 #查询字 为 #标签 加空格，光标在空格后', () => {
		const value = '开会 #工 后面';
		const trigger = findTagTrigger(value, 5)!;
		expect(applyTagSuggestion(value, trigger, { kind: 'category', category: CATS[0]! })).toEqual({ value: '开会 #工作 后面', caret: 7 });
		expect(applyTagSuggestion('#', findTagTrigger('#', 1)!, { kind: 'tag', tag: '读书', count: 1 })).toEqual({ value: '#读书 ', caret: 4 });
	});
	it('回归：光标后的正文原样保留，#|开会讨论预算 选「工作」得到 #工作 开会讨论预算', () => {
		const value = '#开会讨论预算';
		expect(applyTagSuggestion(value, findTagTrigger(value, 1)!, { kind: 'category', category: CATS[0]! })).toEqual({ value: '#工作 开会讨论预算', caret: 4 });
		const mid = '今天 #工开会';
		expect(applyTagSuggestion(mid, findTagTrigger(mid, 5)!, { kind: 'category', category: CATS[0]! })).toEqual({ value: '今天 #工作 开会', caret: 7 });
	});
});

// ---------- 挂在输入框上的行为（Node 的 EventTarget 模拟最小 DOM） ----------
class FakeEl extends EventTarget {
	className = '';
	textContent = '';
	children: FakeEl[] = [];
	parent: FakeEl | null = null;
	attrs: Record<string, string> = {};
	offsetHeight = 100;
	classList = { toggle: (c: string, on: boolean) => {
		const set = new Set(this.className.split(' ').filter(Boolean));
		if (on) set.add(c); else set.delete(c);
		this.className = [...set].join(' ');
	} };
	setAttribute(k: string, v: string) { this.attrs[k] = v; }
	styles: Record<string, string> = {};
	setCssStyles(st: Record<string, string>) { Object.assign(this.styles, st); }
	setCssProps(st: Record<string, string>) { Object.assign(this.styles, st); }
	empty() { this.children = []; }
	remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
	createDiv(o?: { cls?: string; text?: string }) { return this.add(o); }
	createSpan(o?: { cls?: string; text?: string }) { return this.add(o); }
	add(o?: { cls?: string; text?: string }) {
		const el = new FakeEl();
		el.className = o?.cls ?? '';
		el.textContent = o?.text ?? '';
		el.parent = this;
		this.children.push(el);
		return el;
	}
	all(): FakeEl[] { return this.children.flatMap((c) => [c, ...c.all()]); }
	querySelectorAll(sel: string) { return this.all().filter((c) => c.className.split(' ').includes(sel.slice(1))); }
}

function setup() {
	const body = new FakeEl();
	const node = Object.assign(new EventTarget(), {
		value: '',
		selectionStart: 0 as number | null,
		ownerDocument: { body, defaultView: null },
		getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 20, width: 240 }),
		focus: vi.fn(),
		setSelectionRange: vi.fn(),
	});
	const onApply = vi.fn();
	const plugin = { settings: { categories: CATS }, app: { metadataCache: { getTags: () => ({ '#读书': 2 }) } } } as unknown as LexDaysPlugin;
	const action = tagSuggest(node as unknown as HTMLTextAreaElement, { plugin, onApply });
	// 外层 Composer 的回车保存 / Esc 处理（比联想晚收到按键）
	const outer = vi.fn();
	node.addEventListener('keydown', outer);
	const type = (value: string) => { node.value = value; node.selectionStart = value.length; node.dispatchEvent(new Event('input')); };
	const key = (k: string, extra: Record<string, unknown> = {}) => {
		const e = Object.assign(new Event('keydown', { cancelable: true }), { key: k, isComposing: false, ...extra });
		node.dispatchEvent(e);
		return e;
	};
	const popup = () => body.children.find((c) => c.className.includes('lp-tag-suggest'));
	const rows = () => popup()?.querySelectorAll('.suggestion-item').map((r) => r.all().find((s) => s.className === 'lp-pj-pick-name')!.textContent) ?? [];
	return { node, action, onApply, outer, type, key, popup, rows };
}

describe('tagSuggest 输入框行为', () => {
	beforeEach(() => {
		vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 800, innerHeight: 600, requestAnimationFrame: (f: () => void) => { f(); return 0; } }));
	});
	afterEach(() => vi.unstubAllGlobals());

	it('敲 # 弹出：分类带色点在前，全库标签在后', () => {
		const s = setup();
		s.type('开会 #');
		expect(s.rows()).toEqual(['工作', '生活', '客户', '#读书']);
		expect(s.popup()!.all().some((c) => c.className === 'lp-pj-dot lp-pc-blue')).toBe(true);
	});

	it('弹层打开时 Enter 选中候选、不触发外层保存；关掉后 Enter 照常保存', () => {
		const s = setup();
		s.type('#生');
		s.key('Enter');
		expect(s.onApply).toHaveBeenCalledWith('#生活 ');
		expect(s.outer).not.toHaveBeenCalled();
		expect(s.popup()).toBeUndefined();
		s.key('Enter');
		expect(s.outer).toHaveBeenCalledTimes(1);
	});

	it('方向键移动高亮，Tab 选中', () => {
		const s = setup();
		s.type('#');
		s.key('ArrowDown');
		s.key('ArrowDown');
		s.key('Tab');
		expect(s.onApply).toHaveBeenCalledWith('#client ');
		expect(s.outer).not.toHaveBeenCalled();
	});

	it('Esc 只收起列表，不清空输入、不传给外层', () => {
		const s = setup();
		s.type('#工');
		s.key('Escape');
		expect(s.popup()).toBeUndefined();
		expect(s.node.value).toBe('#工');
		expect(s.outer).not.toHaveBeenCalled();
		expect(s.onApply).not.toHaveBeenCalled();
	});

	it('输入法组合中的回车不拦截', () => {
		const s = setup();
		s.type('#工');
		s.key('Enter', { isComposing: true });
		expect(s.onApply).not.toHaveBeenCalled();
		expect(s.popup()).toBeDefined();
	});

	it('foo#bar 不弹出；无匹配时安静收起', () => {
		const s = setup();
		s.type('foo#');
		expect(s.popup()).toBeUndefined();
		s.type('#不存在的');
		expect(s.popup()).toBeUndefined();
	});

	it('今日总结模式不弹出', () => {
		const s = setup();
		s.action.update({ plugin: { settings: { categories: CATS }, app: { metadataCache: {} } } as unknown as LexDaysPlugin, enabled: false, onApply: s.onApply });
		s.type('#');
		expect(s.popup()).toBeUndefined();
	});

	it('点工具栏「#」插入 # 后调用 openTagSuggest 立刻弹出', () => {
		const s = setup();
		s.node.value = '开会 #';
		s.node.selectionStart = 4;
		expect(s.popup()).toBeUndefined();
		openTagSuggest(s.node as unknown as HTMLElement);
		expect(s.rows()[0]).toBe('工作');
	});
});

describe('placeSuggestPopup', () => {
	beforeEach(() => {
		vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 400, innerHeight: 800 }));
	});
	afterEach(() => vi.unstubAllGlobals());

	const win = { innerWidth: 400, innerHeight: 800, getComputedStyle: () => ({ getPropertyValue: (k: string) => (k === '--lp-k' ? ' 1.2' : '') }) };
	const box = { getBoundingClientRect: () => ({ left: 16, top: 600, bottom: 680, width: 268 }) };
	const node = {
		ownerDocument: { defaultView: win },
		closest: (sel: string) => (sel === '.lp-compose-box' ? box : null),
		getBoundingClientRect: () => ({ left: 24, top: 620, bottom: 660, width: 250 }),
	};

	it('带 anchor：贴在快速笔记框顶边上方 6px，宽度与框一致，并抄来侧栏缩放', () => {
		const pop = new FakeEl();
		placeSuggestPopup(pop as unknown as HTMLElement, node as unknown as HTMLElement, '.lp-compose-box');
		expect(pop.styles).toMatchObject({ width: '268px', left: '16px', top: `${600 - 6 - 100}px`, '--lp-k': '1.2' });
		expect(pop.className).toContain('is-above');
	});

	it('不带 anchor：照旧贴在输入框下沿', () => {
		const pop = new FakeEl();
		placeSuggestPopup(pop as unknown as HTMLElement, node as unknown as HTMLElement);
		expect(pop.styles).toMatchObject({ width: '250px', left: '24px', top: `${660 + 6}px` });
		expect(pop.className).not.toContain('is-above');
	});
});
