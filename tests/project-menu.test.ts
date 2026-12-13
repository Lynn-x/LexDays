import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { categoryMenu, taskMenu, scheduleMenu } from '../src/views/shared';
import type LexDaysPlugin from '../src/main';
import type { Task } from '../src/data/index';
import type { Schedule } from '../src/domain/schedule';
import { Menu } from './support/obsidian';
import { setLang } from '../src/i18n';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';

beforeEach(() => setLang('zh'));

it.each([0, 1])('项目数为 %i 时待办、日程菜单都有「归到项目…」（空库也能新建并挂上）', (count) => {
	const plugin = {
		settings: structuredClone(DEFAULT_SETTINGS),
		projects: { list: () => Array.from({ length: count }, () => ({ name: 'A' })), categoryFor: () => null, ofTask: () => undefined, ofText: () => undefined },
		index: { dailyPath: () => '日记/2026-11-30.md' },
	} as unknown as LexDaysPlugin;
	const event = { preventDefault: vi.fn(), view: { document: {} } } as unknown as MouseEvent;
	taskMenu(plugin, { description: '', body: '', path: '', status: ' ', date: '2026-11-30' } as Task, event);
	expect(Menu.latest.items.some((i) => i.title === '归到项目…')).toBe(true);
	expect(Menu.latest.items.some((i) => i.title === '查看项目')).toBe(false);
	scheduleMenu(plugin, { date: '2026-11-30', title: '评审' } as Schedule, event);
	expect(Menu.latest.items.some((i) => i.title === '归到项目…')).toBe(true);
});

it('分类菜单显示用户名称与当前项，选择按不可变 id 调统一动作', () => {
	const settings = structuredClone(DEFAULT_SETTINGS); settings.categories[0]!.name = '办公';
	const setCategory = vi.fn();
	const plugin = { settings, actions: { setCategory } } as unknown as LexDaysPlugin;
	const target = { kind: 'project' as const, path: '项目/P.md' };
	categoryMenu(plugin, target, settings.categories[0]!, { x: 1, y: 2 });
	expect(Menu.latest.items.map((i) => [i.title, i.checked])).toEqual([['办公', true], ['生活', false], ['个人', false], ['无分类', false]]);
	Menu.latest.items[0]!.click!(); expect(setCategory).toHaveBeenCalledWith(target, '工作');
	Menu.latest.items[3]!.click!(); expect(setCategory).toHaveBeenLastCalledWith(target, null);
});

it('零分类设置仍有清除入口，无需任何颜色配置', () => {
	const settings = structuredClone(DEFAULT_SETTINGS); settings.categories = [];
	const plugin = { settings, actions: {} } as unknown as LexDaysPlugin;
	categoryMenu(plugin, { kind: 'habit', path: '习惯/阅读.md' }, null, { x: 0, y: 0 });
	expect(Menu.latest.items.map((i) => [i.title, i.checked])).toEqual([['无分类', true]]);
});

it('分类菜单用原生 DocumentFragment 在每项前绘制对应色槽圆点', () => {
	type NodeStub = { tag: string; className: string; textContent: string; attrs: Record<string, string>; children: NodeStub[]; setAttribute: (k: string, v: string) => void; appendChild: (c: NodeStub) => NodeStub };
	const makeNode = (tag: string): NodeStub => {
		const node: NodeStub = {
			tag, className: '', textContent: '', attrs: {}, children: [],
			setAttribute: (k, v) => { node.attrs[k] = v; },
			appendChild: (c) => { node.children.push(c); return c; },
		};
		return withDomHelpers(node, makeNode);
	};
	const doc = {
		body: makeNode('body'),
		createDocumentFragment: () => {
			const frag = makeNode('#fragment');
			Object.defineProperty(frag, 'textContent', {
				get: () => frag.children.map((c) => c.children.map((x) => x.textContent).join('')).join(''),
			});
			return frag;
		},
		createElement: makeNode,
	};
	const settings = structuredClone(DEFAULT_SETTINGS);
	const plugin = { settings, actions: { setCategory: vi.fn() } } as unknown as LexDaysPlugin;
	const event = { preventDefault: vi.fn(), view: { document: doc }, clientX: 10, clientY: 20 } as unknown as MouseEvent;
	categoryMenu(plugin, { kind: 'habit', path: '习惯/阅读.md' }, settings.categories[1]!, event);
	expect(Menu.latest.items.map((i) => [i.title, i.checked])).toEqual([['工作', false], ['生活', true], ['个人', false], ['无分类', false]]);
	const dots = Menu.latest.items.slice(0, 3).map((i) => {
		const frag = i.titleFragment as unknown as NodeStub;
		const row = frag.children[0]!;
		expect(row.className).toBe('lp-cat-menu-item');
		expect(row.children[1]!.className).toBe('lp-cat-menu-label');
		return row.children[0]!.className;
	});
	expect(dots).toEqual(['lp-cat-menu-dot lp-pc-blue', 'lp-cat-menu-dot lp-pc-green', 'lp-cat-menu-dot lp-pc-orange']);
	expect(Menu.latest.items[3]!.titleFragment).toBeUndefined();
});
import { withDomHelpers } from './dom-helpers';
