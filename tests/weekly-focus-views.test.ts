import { readFileSync } from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import { compile as compileSvelte } from 'svelte/compiler';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest } from 'obsidian';

const { toastSpy } = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T) => value);
	return { toastSpy: vi.fn() };
});
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: toastSpy, hideToast: vi.fn() }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));

import LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import type { WeeklyNoteState } from '../src/data/periodicNotes';
import { Projects } from '../src/data/projects';
import { pagesFor } from '../src/domain/exportPages';
import { initialSettings } from '../src/settings/defaults';
import { loadWeeklyNote } from '../src/stores/week';
import { LexDaysSettingTab } from '../src/settings/tab';
import { setLang, t } from '../src/i18n';
import { demoFocusEntries, demoNotes } from '../src/tour/demo';
import { periodicEntryMenu } from '../src/views/shared';
import ExportStage from '../src/views/export/ExportStage.svelte';
import Planner from '../src/views/planner/Planner.svelte';
import WeekFocus from '../src/views/planner/WeekFocus.svelte';
import * as obsidianMock from './support/obsidian';
import { Menu, Plugin, vaultHarness } from './support/obsidian';

const TODAY = '2026-12-09';
const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');

async function fixture() {
	const h = vaultHarness();
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = {
		app: h.app,
		settings,
		index,
		projects,
		actions,
		showLunar: () => false,
		onRefresh: () => () => {},
		openProject: vi.fn(),
		openSettings: vi.fn(),
		saveSettings: vi.fn(async () => {}),
	} as unknown as LexDaysPlugin;
	return { ...h, settings, index, projects, actions, plugin };
}

beforeEach(() => {
	vi.clearAllMocks();
	setLang('zh');
	vi.stubGlobal('activeDocument', {});
	vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), setInterval: vi.fn(() => 1), setTimeout: vi.fn(() => 1) });
});
afterEach(() => {
	vi.restoreAllMocks();
	setLang('zh');
});

describe('本周重点界面：空态直达、宽容段落与引导沙盒', () => {
	it('正常空态（无条目且无错位文件）：八格与时间轴都给出清晰可点入口，零程序内部词且不渲染错位提示', async () => {
		const f = await fixture();
		for (const timeline of [false, true]) {
			const html = clean(render(WeekFocus, {
				props: {
					plugin: f.plugin,
					weeklyDate: TODAY,
					onReload: vi.fn(),
					timeline,
					weekly: { expectedWeeklyPath: '周记/2026-W50.md', weeklyNoteExists: false, focusEntries: [] },
				},
			}).body);
			expect(html).toContain('添加本周重点，写进周记');
			expect(html).not.toContain('lp-focus-mismatch');
			for (const jargon of ['未解析', '宿主', '节点', '路径为空', 'CAS']) expect(html).not.toContain(jargon);
		}
	});

	it('其他目录有同周文件时仍只显示添加入口，不显示路径或设置提示', async () => {
		const f = await fixture();
		f.add('自建/复盘/2026年第50周.md', '## 本周重点\n归档重点\n');
		const weekly = await loadWeeklyNote(f.plugin, TODAY);
		for (const timeline of [false, true]) {
			const html = clean(render(WeekFocus, {
				props: {
					plugin: f.plugin,
					weeklyDate: TODAY,
					onReload: vi.fn(),
					timeline,
					weekly,
				},
			}).body);
			for (const retired of ['本周重点可能在', '自建/复盘', '>打开<', '存储设置', '归档重点']) expect(html).not.toContain(retired);
			expect(html).toContain('添加本周重点，写进周记');
		}
	});

	it('周记已存在但无重点：只渲染一条空态添加入口，不重复出现第二个「打开周记」', async () => {
		const f = await fixture();
		const html = clean(render(WeekFocus, {
			props: {
				plugin: f.plugin,
				weeklyDate: TODAY,
				onReload: vi.fn(),
				weekly: { expectedWeeklyPath: '周记/2026-W50.md', weeklyNoteExists: true, focusEntries: [] },
			},
		}).body);
		expect(html).toContain('添加本周重点，写进周记');
		expect(html).not.toContain('lp-focus-mismatch');
		expect(html).not.toContain('打开周记');
	});

	it('已有条目：普通段落行、无序列表与复选框条目同台清晰展示，不显示错位提示', async () => {
		const f = await fixture();
		const html = clean(render(WeekFocus, {
			props: {
				plugin: f.plugin,
				weeklyDate: TODAY,
				onReload: vi.fn(),
				weekly: {
					expectedWeeklyPath: '周记/2026-W50.md',
					weeklyNoteExists: true,
					focusEntries: [
						{ line: 1, raw: '手写普通段落重点', text: '手写普通段落重点', checked: false, checkbox: false },
						{ line: 2, raw: '- 列表重点', text: '列表重点', checked: false, checkbox: false },
						{ line: 3, raw: '- [x] 已完成重点', text: '已完成重点', checked: true, checkbox: true },
					],
				},
			},
		}).body);
		expect(html).toContain('①');
		expect(html).toContain('手写普通段落重点');
		expect(html).toContain('②');
		expect(html).toContain('列表重点');
		expect(html).toContain('task-list-item-checkbox');
		expect(html).toContain('已完成重点');
		expect(html).toContain('is-done');
		expect(html).toContain('添加本周重点');
		expect(html).not.toContain('lp-focus-mismatch');
	});

	it('周八格第 1 格挂有 data-lp-tour="week-focus"，引导沙盒展示内存示例且退出后零残留', async () => {
		const f = await fixture();
		f.index.enterSandbox(demoNotes(TODAY, f.settings, t));
		expect(demoFocusEntries(t)).toHaveLength(2);

		for (const style of ['grid', 'timeline'] as const) {
			f.settings.weekStyle = style;
			const html = clean(render(Planner, {
				props: { plugin: f.plugin, view: {} as never, initial: TODAY, initialMode: 'week', onDate: vi.fn() },
			}).body);
			if (style === 'grid') expect(html).toContain('data-lp-tour="week-focus"');
			expect(html).toContain('敲定方案初稿');
			expect(html).toContain('休年假前交接手头工作');
			expect(html).not.toContain('lp-focus-mismatch');
		}
		expect(f.contents.size).toBe(0);

		f.index.leaveSandbox();
		f.settings.weekStyle = 'grid';
		const restored = clean(render(Planner, {
			props: { plugin: f.plugin, view: {} as never, initial: TODAY, initialMode: 'week', onDate: vi.fn() },
		}).body);
		expect(restored).not.toContain('敲定方案初稿');
		expect(restored).toContain('添加本周重点，写进周记');
		expect(f.contents.size).toBe(0);
	});

	it('右键菜单 periodicEntryMenu 支持勾选/取消勾选、原地编辑、打开原笔记精准行号与删除', async () => {
		const f = await fixture();
		const file = f.add('周记/2026-W50.md', '前言\n## 本周重点\n手写重点\n');
		const onToggle = vi.fn(), onEdit = vi.fn(), onDelete = vi.fn();
		periodicEntryMenu(
			f.plugin,
			'周记/2026-W50.md',
			{ line: 2, raw: '手写重点', text: '手写重点', checked: false, checkbox: false },
			{ x: 0, y: 0 },
			{ onToggle, onEdit, onDelete },
		);
		expect(Menu.latest.items.map((item) => item.title)).toEqual(['做完', '编辑', '打开原笔记', '删除']);
		await Menu.latest.items.find((item) => item.title === '做完')?.click?.();
		expect(onToggle).toHaveBeenCalledOnce();
		await Menu.latest.items.find((item) => item.title === '编辑')?.click?.();
		expect(onEdit).toHaveBeenCalledOnce();
		await Menu.latest.items.find((item) => item.title === '打开原笔记')?.click?.();
		expect(f.openFile).toHaveBeenCalledWith(file, { eState: { line: 2 } });
		await Menu.latest.items.find((item) => item.title === '删除')?.click?.();
		expect(onDelete).toHaveBeenCalledOnce();

		// 沙盒态拦截：菜单「打开原笔记」不触发真实文件打开
		f.openFile.mockClear();
		f.index.enterSandbox(demoNotes(TODAY, f.settings, t));
		periodicEntryMenu(
			f.plugin,
			'周记/2026-W50.md',
			{ line: 2, raw: '手写重点', text: '手写重点', checked: false, checkbox: false },
			{ x: 0, y: 0 },
		);
		await Menu.latest.items.find((item) => item.title === '打开原笔记')?.click?.();
		expect(f.openFile).not.toHaveBeenCalled();
		f.index.leaveSandbox();
	});

	it('plugin.openSettings("storage") 直接切到「存储」页签打开设置', async () => {
		const h = vaultHarness();
		const open = vi.fn(), openTabById = vi.fn();
		Object.assign(h.app, { setting: { open, openTabById } });
		const plugin = new LexDaysPlugin(h.app, { id: 'lexdays' } as PluginManifest);
		Object.assign(plugin, { manifest: { id: 'lexdays' } });
		(plugin as unknown as Plugin).data = initialSettings('zh', false) as unknown as Record<string, unknown>;
		vi.mocked(plugin.addRibbonIcon).mockReturnValue({} as HTMLElement);
		await plugin.onload();
		plugin.openSettings('storage');
		expect(open).toHaveBeenCalledOnce();
		expect(openTabById).toHaveBeenCalledWith('lexdays');
		const tab = (plugin as unknown as { settingsTab: LexDaysSettingTab }).settingsTab;
		const visibleGroups = tab.getSettingDefinitions().filter((d) => typeof d.visible === 'function' ? d.visible() : d.visible !== false);
		expect(JSON.stringify(visibleGroups)).toContain('周记放在');
	});

	it('视觉与文案护栏：周八格锁定 50/50 行高、栏头操作与月视图统一、无废弃提示样式或按键说明占位符', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		const svelte = readFileSync('src/views/planner/WeekFocus.svelte', 'utf8');
		expect(css).toContain('.lp-grid2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) minmax(0, 1fr); height: 100%; min-height: 0; }');
		expect(css).toContain('.lp-sec .lp-act, .lp-tl2-head .lp-act');
		expect(css).not.toContain('.lp-focus-head');
		for (const selector of ['.lp-cell > .lp-sec', '.lp-tl2-week .lp-tl2-head']) {
			const rule = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]+)\\}'))?.[1];
			expect(rule).toContain('flex-wrap: nowrap');
			expect(rule).toContain('white-space: nowrap');
		}
		expect(css).toContain('.lp-cell > .lp-sec > .lp-act, .lp-tl2-week .lp-tl2-head > .lp-act { flex: none; white-space: nowrap; }');
		expect(css).not.toContain('.lp-cell .lp-mhead + .lp-label + .lp-focus + .lp-add');
		expect(css).not.toMatch(/lp-focus-mismatch|lp-focus-link/);
		expect(css).toContain('.lp-focus-item button.lp-focus-del');
		expect(css).toMatch(/@media \(hover: none\) \{[\s\S]*?\.lp-focus-item button\.lp-focus-del \{ display: none; \}/);
		expect(svelte).toContain("placeholder={t('本周重点')}");
		expect(svelte).toContain("aria-label={t('删除')}");
		expect(svelte).not.toContain('回车');
		expect(svelte).not.toContain('本周重点可能在');
	});
});

/** 轻量 DOM 运行时：无外部浏览器依赖，直接在 Vitest 中挂载客户端编译后的 WeekFocus.svelte 并派发真实 DOM 事件 */
function createMiniDom() {
	class MiniNode extends EventTarget {
		nodeType = 1;
		nodeName = '';
		parentNode: MiniNode | null = null;
		childNodes: MiniNode[] = [];
		ownerDocument: MiniDocument | null = null;

		get firstChild(): MiniNode | null { return this.childNodes[0] ?? null; }
		get lastChild(): MiniNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }
		get nextSibling(): MiniNode | null {
			if (!this.parentNode) return null;
			const idx = this.parentNode.childNodes.indexOf(this);
			return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
		}
		get previousSibling(): MiniNode | null {
			if (!this.parentNode) return null;
			const idx = this.parentNode.childNodes.indexOf(this);
			return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
		}
		get isConnected(): boolean {
			let cur: MiniNode | null = this;
			while (cur) {
				if (cur.nodeType === 9) return true;
				cur = cur.parentNode;
			}
			return false;
		}

		appendChild<T extends MiniNode>(child: T): T {
			return this.insertBefore(child, null);
		}

		append(...nodes: MiniNode[]) {
			for (const n of nodes) this.appendChild(n);
		}

		before(...nodes: MiniNode[]) {
			const parent = this.parentNode;
			if (!parent) return;
			for (const n of nodes) parent.insertBefore(n, this);
		}

		after(...nodes: MiniNode[]) {
			const parent = this.parentNode;
			if (!parent) return;
			const next = this.nextSibling;
			for (const n of nodes) parent.insertBefore(n, next);
		}

		insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
			if (child.nodeType === 11) {
				for (const c of [...child.childNodes]) this.insertBefore(c, ref);
				return child;
			}
			if (child.parentNode) child.parentNode.detachChild(child, false);
			child.parentNode = this;
			const doc = this.nodeType === 9 ? (this as unknown as MiniDocument) : this.ownerDocument;
			setOwnerDoc(child, doc);
			if (!ref) {
				this.childNodes.push(child);
			} else {
				const idx = this.childNodes.indexOf(ref);
				if (idx < 0) this.childNodes.push(child);
				else this.childNodes.splice(idx, 0, child);
			}
			return child;
		}

		detachChild(child: MiniNode, blurActive = true): MiniNode {
			const idx = this.childNodes.indexOf(child);
			if (idx >= 0) this.childNodes.splice(idx, 1);
			child.parentNode = null;
			const doc = this.ownerDocument ?? (this.nodeType === 9 ? (this as unknown as MiniDocument) : null);
			if (blurActive && doc?.activeElement && containsNode(child, doc.activeElement)) {
				const active = doc.activeElement;
				doc.activeElement = doc.body;
				active.dispatchDomEvent('blur', { bubbles: false });
			}
			return child;
		}

		removeChild<T extends MiniNode>(child: T): T {
			this.detachChild(child, true);
			return child;
		}

		remove() {
			this.parentNode?.removeChild(this);
		}

		replaceWith(...nodes: MiniNode[]) {
			const parent = this.parentNode;
			if (!parent) return;
			const next = this.nextSibling;
			parent.removeChild(this);
			for (const n of nodes) parent.insertBefore(n, next);
		}

		cloneNode(deep = false): MiniNode {
			const copy = new MiniNode();
			copy.nodeType = this.nodeType;
			copy.nodeName = this.nodeName;
			copy.ownerDocument = this.ownerDocument;
			if (deep) for (const c of this.childNodes) copy.appendChild(c.cloneNode(true));
			return copy;
		}

		dispatchDomEvent(type: string, init: { bubbles?: boolean; cancelable?: boolean } & Record<string, unknown> = {}) {
			const bubbles = init.bubbles ?? !['blur', 'focus', 'mouseenter', 'mouseleave'].includes(type);
			const e = new Event(type, { bubbles, cancelable: init.cancelable ?? true });
			let stopped = false;
			const path: EventTarget[] = [];
			let cur: MiniNode | null = this;
			while (cur) {
				path.push(cur);
				cur = cur.parentNode;
			}
			if (this.ownerDocument && !path.includes(this.ownerDocument)) path.push(this.ownerDocument);
			const origStop = e.stopPropagation.bind(e);
			Object.defineProperty(e, 'target', { value: this, configurable: true });
			Object.defineProperty(e, 'cancelBubble', { get: () => stopped, configurable: true });
			e.stopPropagation = () => { stopped = true; origStop(); };
			(e as Event & { composedPath: () => EventTarget[] }).composedPath = () => path;
			for (const [k, v] of Object.entries(init)) {
				if (k !== 'bubbles' && k !== 'cancelable') Object.defineProperty(e, k, { value: v, configurable: true });
			}
			for (let i = 0; i < (bubbles ? path.length : 1); i++) {
				if (stopped) break;
				Object.defineProperty(e, 'currentTarget', { value: path[i], configurable: true });
				path[i]!.dispatchEvent(e);
			}
			return e;
		}
	}

	class MiniText extends MiniNode {
		data: string;
		constructor(text = '', nodeType: 3 | 8 = 3) {
			super();
			this.nodeType = nodeType;
			this.nodeName = nodeType === 3 ? '#text' : '#comment';
			this.data = text;
		}
		get nodeValue() { return this.data; }
		set nodeValue(v: string) { this.data = String(v ?? ''); }
		get textContent() { return this.data; }
		set textContent(v: string) { this.data = String(v ?? ''); }
		override cloneNode(): MiniText {
			const c = new MiniText(this.data, this.nodeType as 3 | 8);
			c.ownerDocument = this.ownerDocument;
			return c;
		}
	}

	class MiniComment extends MiniText {
		constructor(text = '') {
			super(text, 8);
		}
		override cloneNode(): MiniComment {
			const c = new MiniComment(this.data);
			c.ownerDocument = this.ownerDocument;
			return c;
		}
	}

	class MiniMediaElement extends MiniNode {}

	class MiniFragment extends MiniNode {
		constructor() {
			super();
			this.nodeType = 11;
			this.nodeName = '#document-fragment';
		}
		override cloneNode(deep = false): MiniFragment {
			const f = new MiniFragment();
			f.ownerDocument = this.ownerDocument;
			if (deep) for (const c of this.childNodes) f.appendChild(c.cloneNode(true));
			return f;
		}
	}

	class MiniElement extends MiniNode {
		tagName: string;
		attributes = new Map<string, string>();
		style = {
			cssText: '',
			setProperty(k: string, v: string) { (this as Record<string, unknown>)[k] = v; },
			removeProperty(k: string) { delete (this as Record<string, unknown>)[k]; },
		};
		value = '';
		defaultValue = '';
		checked = false;
		defaultChecked = false;
		disabled = false;
		content: MiniFragment;
		classList = {
			add: (...names: string[]) => {
				const set = new Set(this.className.split(/\s+/).filter(Boolean));
				for (const n of names) set.add(n);
				this.className = [...set].join(' ');
			},
			remove: (...names: string[]) => {
				const set = new Set(this.className.split(/\s+/).filter(Boolean));
				for (const n of names) set.delete(n);
				this.className = [...set].join(' ');
			},
			toggle: (name: string, force?: boolean) => {
				const set = new Set(this.className.split(/\s+/).filter(Boolean));
				const on = force ?? !set.has(name);
				if (on) set.add(name); else set.delete(name);
				this.className = [...set].join(' ');
				return on;
			},
			contains: (name: string) => this.className.split(/\s+/).includes(name),
		};

		constructor(tag: string) {
			super();
			this.nodeType = 1;
			this.tagName = tag.toUpperCase();
			this.nodeName = this.tagName;
			this.content = new MiniFragment();
		}

		get className() { return this.attributes.get('class') ?? ''; }
		set className(v: string) {
			if (v) this.attributes.set('class', v);
			else this.attributes.delete('class');
		}

		setAttribute(name: string, val: string) {
			const s = String(val);
			this.attributes.set(name, s);
			if (name === 'value') this.value = s;
			if (name === 'disabled') this.disabled = true;
			if (name === 'checked') this.checked = true;
		}
		getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
		hasAttribute(name: string): boolean { return this.attributes.has(name); }
		removeAttribute(name: string) {
			this.attributes.delete(name);
			if (name === 'disabled') this.disabled = false;
			if (name === 'checked') this.checked = false;
		}

		get textContent(): string {
			return this.childNodes.map((c) => c.nodeType === 3 ? (c as MiniText).data : c.nodeType === 1 ? (c as MiniElement).textContent : '').join('');
		}
		set textContent(v: string) {
			this.childNodes = [];
			if (v !== '') this.appendChild(new MiniText(String(v), 3));
		}

		get innerHTML(): string {
			const root = this.tagName === 'TEMPLATE' ? this.content : this;
			return root.childNodes.map(serializeNode).join('');
		}
		set innerHTML(html: string) {
			const root = this.tagName === 'TEMPLATE' ? this.content : this;
			root.childNodes = [];
			parseHtmlInto(html, root, this.ownerDocument);
		}
		get outerHTML(): string { return serializeNode(this); }

		focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
		blur() {
			if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
			this.dispatchDomEvent('blur', { bubbles: false });
		}
		setSelectionRange() {}
		click() { return this.dispatchDomEvent('click', { bubbles: true, button: 0 }); }

		querySelector(sel: string): MiniElement | null { return this.querySelectorAll(sel)[0] ?? null; }
		querySelectorAll(sel: string): MiniElement[] {
			const out: MiniElement[] = [];
			const visit = (n: MiniNode) => {
				for (const c of n.childNodes) {
					if (c.nodeType === 1) {
						const el = c as MiniElement;
						if (matchesSelector(el, sel)) out.push(el);
						visit(el);
					}
				}
			};
			visit(this);
			return out;
		}

		override cloneNode(deep = false): MiniElement {
			const el = new MiniElement(this.tagName);
			el.ownerDocument = this.ownerDocument;
			for (const [k, v] of this.attributes) el.setAttribute(k, v);
			el.value = this.value;
			el.checked = this.checked;
			el.disabled = this.disabled;
			if (deep) {
				for (const c of this.childNodes) el.appendChild(c.cloneNode(true));
				for (const c of this.content.childNodes) el.content.appendChild(c.cloneNode(true));
			}
			return el;
		}
	}

	class MiniDocument extends MiniNode {
		body: MiniElement;
		documentElement: MiniElement;
		activeElement: MiniNode | null = null;
		defaultView: Record<string, unknown>;

		constructor(win: Record<string, unknown>) {
			super();
			this.nodeType = 9;
			this.nodeName = '#document';
			this.defaultView = win;
			this.documentElement = this.createElement('html');
			this.body = this.createElement('body');
			this.appendChild(this.documentElement);
			this.documentElement.appendChild(this.body);
			this.activeElement = this.body;
		}
		createElement(tag: string) {
			const el = new MiniElement(tag);
			el.ownerDocument = this;
			el.content.ownerDocument = this;
			return el;
		}
		createElementNS(_ns: string, tag: string) { return this.createElement(tag); }
		createTextNode(text: string) { const tNode = new MiniText(text, 3); tNode.ownerDocument = this; return tNode; }
		createComment(text: string) { const cNode = new MiniComment(text); cNode.ownerDocument = this; return cNode; }
		createDocumentFragment() { const f = new MiniFragment(); f.ownerDocument = this; return f; }
		importNode<T extends MiniNode>(node: T, deep = false): T {
			const cloned = node.cloneNode(deep) as T;
			setOwnerDoc(cloned, this);
			return cloned;
		}
	}

	function setOwnerDoc(node: MiniNode, doc: MiniDocument | null) {
		node.ownerDocument = doc;
		for (const c of node.childNodes) setOwnerDoc(c, doc);
	}

	function containsNode(root: MiniNode, target: MiniNode): boolean {
		if (root === target) return true;
		return root.childNodes.some((c) => containsNode(c, target));
	}

	function serializeNode(n: MiniNode): string {
		if (n.nodeType === 3) return (n as MiniText).data;
		if (n.nodeType === 8) return '';
		if (n.nodeType === 1) {
			const el = n as MiniElement;
			const tag = el.tagName.toLowerCase();
			const attrs = [...el.attributes.entries()].map(([k, v]) => ` ${k}="${v}"`).join('');
			if (['input', 'br', 'hr', 'img'].includes(tag)) return `<${tag}${attrs} />`;
			return `<${tag}${attrs}>${el.childNodes.map(serializeNode).join('')}</${tag}>`;
		}
		return '';
	}

	function parseHtmlInto(html: string, parent: MiniNode, doc: MiniDocument | null) {
		const stack: MiniNode[] = [parent];
		const tokenRe = /<!--([\s\S]*?)-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)([^>]*?)(\/?)>|([^<]+)/g;
		const attrRe = /([a-zA-Z0-9:_-]+)(?:="([^"]*)")?/g;
		let m: RegExpExecArray | null;
		while ((m = tokenRe.exec(html)) !== null) {
			const top = stack[stack.length - 1]!;
			if (m[1] !== undefined) {
				const c = new MiniComment(m[1]);
				c.ownerDocument = doc;
				top.appendChild(c);
			} else if (m[2] !== undefined) {
				if (stack.length > 1) stack.pop();
			} else if (m[3] !== undefined) {
				const tag = m[3];
				const el = new MiniElement(tag);
				el.ownerDocument = doc;
				el.content.ownerDocument = doc;
				let am: RegExpExecArray | null;
				attrRe.lastIndex = 0;
				while ((am = attrRe.exec(m[4] ?? '')) !== null) {
					el.setAttribute(am[1]!, am[2] ?? '');
				}
				top.appendChild(el);
				const selfClosing = Boolean(m[5]) || ['input', 'br', 'hr', 'img'].includes(tag.toLowerCase());
				if (!selfClosing) stack.push(el);
			} else if (m[6] !== undefined) {
				const tx = new MiniText(m[6], 3);
				tx.ownerDocument = doc;
				top.appendChild(tx);
			}
		}
	}

	function matchesSelector(el: MiniElement, selector: string): boolean {
		return selector.split(',').some((raw) => {
			let s = raw.trim();
			const attrMatch = s.match(/\[([a-zA-Z0-9:_-]+)="([^"]*)"\]/);
			if (attrMatch) {
				if (el.getAttribute(attrMatch[1]!) !== attrMatch[2]) return false;
				s = s.replace(attrMatch[0], '');
			}
			const parts = s.split('.').filter(Boolean);
			if (s.startsWith('.')) {
				const cls = el.className.split(/\s+/).filter(Boolean);
				return parts.every((p) => cls.includes(p));
			}
			const [tag, ...classes] = parts;
			if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
			const cls = el.className.split(/\s+/).filter(Boolean);
			return classes.every((c) => cls.includes(c));
		});
	}

	const win: Record<string, unknown> = {
		matchMedia: () => ({ matches: true }),
		setTimeout: (fn: () => void) => { fn(); return 1; },
		clearTimeout: () => {},
		setInterval: () => 1,
		clearInterval: () => {},
		requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
	};
	const doc = new MiniDocument(win);
	win.document = doc;
	win.Node = MiniNode;
	win.Element = MiniElement;
	win.HTMLElement = MiniElement;
	win.SVGElement = MiniElement;
	win.HTMLInputElement = MiniElement;
	win.HTMLButtonElement = MiniElement;
	win.HTMLMediaElement = MiniMediaElement;
	win.Text = MiniText;
	win.Comment = MiniComment;
	win.Document = MiniDocument;
	win.DocumentFragment = MiniFragment;
	return {
		doc,
		MiniElement,
		installGlobals() {
			vi.stubGlobal('Node', MiniNode);
			vi.stubGlobal('Element', MiniElement);
			vi.stubGlobal('HTMLElement', MiniElement);
			vi.stubGlobal('SVGElement', MiniElement);
			vi.stubGlobal('HTMLInputElement', MiniElement);
			vi.stubGlobal('HTMLButtonElement', MiniElement);
			vi.stubGlobal('HTMLMediaElement', MiniMediaElement);
			vi.stubGlobal('Text', MiniText);
			vi.stubGlobal('Comment', MiniComment);
			vi.stubGlobal('Document', MiniDocument);
			vi.stubGlobal('DocumentFragment', MiniFragment);
			vi.stubGlobal('navigator', { userAgent: 'Chrome' });
			vi.stubGlobal('document', doc);
			vi.stubGlobal('activeDocument', doc);
			vi.stubGlobal('window', win);
		},
	};
}

let sharedMiniDom: ReturnType<typeof createMiniDom> | null = null;
function installMiniDom() {
	if (!sharedMiniDom) sharedMiniDom = createMiniDom();
	sharedMiniDom.installGlobals();
	sharedMiniDom.doc.body.childNodes = [];
	sharedMiniDom.doc.activeElement = sharedMiniDom.doc.body;
	return sharedMiniDom;
}

type ClientFocusProps = {
	plugin: LexDaysPlugin;
	weekly: WeeklyNoteState;
	weeklyDate: string;
	onReload: () => Promise<void> | void;
	timeline?: boolean;
	readonly?: boolean;
};

type MountedFocusHandle = {
	host: ReturnType<typeof installMiniDom>['doc']['body'];
	flushSync: (fn?: () => void) => void;
	setLangClient: (lang: 'zh' | 'en') => void;
	update: (patch: Partial<ClientFocusProps>) => void;
	unmount: () => Promise<void>;
};

let clientBundlePromise: Promise<{
	mountHost: (target: unknown, init: ClientFocusProps) => { update: (patch: Partial<ClientFocusProps>) => void; destroy: () => Promise<void> };
	flushSync: (fn?: () => void) => void;
	setLang: (lang: 'zh' | 'en') => void;
}> | null = null;

async function loadClientWeekFocus() {
	if (clientBundlePromise) return clientBundlePromise;
	(globalThis as Record<string, unknown>).__lexdaysTestObsidian = obsidianMock;
	const virtualHostPath = path.resolve('src/views/planner/__WeekFocusTestHost.svelte');
	const built = await esbuild.build({
		stdin: {
			contents: `
				import { mount, unmount, flushSync } from 'svelte';
				import { setLang } from './src/i18n';
				import Host from './src/views/planner/__WeekFocusTestHost.svelte';
				export { flushSync, setLang };
				export function mountHost(target, init) {
					const inst = mount(Host, { target, props: { init } });
					return {
						update: (patch) => { inst.update(patch); flushSync(); },
						destroy: () => unmount(inst),
					};
				}
			`,
			resolveDir: process.cwd(),
			loader: 'ts',
		},
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'node',
		conditions: ['svelte', 'browser'],
		plugins: [
			{
				name: 'shared-obsidian',
				setup(b) {
					const keys = Object.keys(obsidianMock).filter((k) => k !== 'default' && k !== 'setIcon' && /^[A-Za-z_$][\w$]*$/.test(k));
					b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'shared-obs' }));
					b.onLoad({ filter: /.*/, namespace: 'shared-obs' }, () => ({
						contents: `
							const m = globalThis.__lexdaysTestObsidian;
							export const { ${keys.join(', ')} } = m;
							export const setIcon = (el, name) => { el?.setAttribute?.('data-icon', name); m.setIcon(el, name); };
						`,
						loader: 'js',
					}));
				},
			},
			{
				name: 'virtual-host',
				setup(b) {
					b.onResolve({ filter: /__WeekFocusTestHost\.svelte$/ }, () => ({ path: virtualHostPath }));
					b.onLoad({ filter: /__WeekFocusTestHost\.svelte$/ }, () => ({
						contents: compileSvelte(`
							<script>
								import WeekFocus from './WeekFocus.svelte';
								let { init } = $props();
								let stateProps = $state({ ...init });
								export function update(patch) {
									Object.assign(stateProps, patch);
								}
							</script>
							<WeekFocus {...stateProps} />
						`, { generate: 'client', css: 'external' }).js.code,
						loader: 'js',
						resolveDir: path.dirname(virtualHostPath),
					}));
				},
			},
			esbuildSvelte({ compilerOptions: { generate: 'client', css: 'external' } }),
		],
	});
	const code = built.outputFiles[0]!.text;
	clientBundlePromise = import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
	return clientBundlePromise;
}

async function flushAsync() {
	await new Promise((resolve) => setTimeout(resolve, 0));
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('本周重点三种直观删除交互、导出只读隔离与双语零泄漏', () => {
	async function mountInteractiveFocus(
		f: Awaited<ReturnType<typeof fixture>>,
		opts: { timeline?: boolean; readonly?: boolean; lang?: 'zh' | 'en' } = {},
	): Promise<MountedFocusHandle> {
		f.settings.weeklyFolder = '周记';
		await f.index.refreshStorageSettings();
		const dom = installMiniDom();
		const bundle = await loadClientWeekFocus();
		bundle.setLang(opts.lang ?? 'zh');
		const container = dom.doc.createElement('div');
		dom.doc.body.appendChild(container);
		const initialWeekly = await loadWeeklyNote(f.plugin, TODAY);
		let handle!: ReturnType<typeof bundle.mountHost>;
		const onReload = async () => {
			const nextWeekly = await loadWeeklyNote(f.plugin, TODAY);
			handle.update({ weekly: nextWeekly });
		};
		handle = bundle.mountHost(container, {
			plugin: f.plugin,
			weekly: initialWeekly,
			weeklyDate: TODAY,
			onReload,
			timeline: opts.timeline ?? false,
			readonly: opts.readonly ?? false,
		});
		bundle.flushSync();
		return {
			host: container,
			flushSync: bundle.flushSync,
			setLangClient: bundle.setLang,
			update: handle.update,
			unmount: handle.destroy,
		};
	}

	it('点击行尾删除按钮（八格与时间轴）：stopPropagation 不进编辑态，精准移除周记原行并保留其余内容', async () => {
		for (const timeline of [false, true]) {
			const f = await fixture();
			f.add('周记/2026-W50.md', [
				'## 本周重点',
				'手写普通段落重点',
				'- 列表重点',
				'- [x] 已完成重点',
				'',
				'## 本周复盘',
				'保留复盘正文',
				'',
			].join('\n'));
			const view = await mountInteractiveFocus(f, { timeline });
			expect(view.host.querySelector(timeline ? '.lp-tl2-focus' : '.lp-focus')).not.toBeNull();

			const delButtons = view.host.querySelectorAll('button.lp-focus-del');
			expect(delButtons).toHaveLength(3);
			for (const btn of delButtons) {
				expect(btn.getAttribute('aria-label')).toBe('删除');
				expect(btn.getAttribute('data-icon')).toBe('x');
			}

			// 点击第 1 条（普通段落行）行尾 ×：不进入编辑态，立即删掉周记第 1 条
			delButtons[0]!.click();
			view.flushSync();
			expect(view.host.querySelector('input.lp-edit')).toBeNull();
			await flushAsync();
			view.flushSync();

			expect(f.contents.get('周记/2026-W50.md')).toBe([
				'## 本周重点',
				'- 列表重点',
				'- [x] 已完成重点',
				'',
				'## 本周复盘',
				'保留复盘正文',
				'',
			].join('\n'));
			expect(view.host.querySelectorAll('.lp-focus-item')).toHaveLength(2);
			expect(toastSpy).toHaveBeenCalled();
			expect(view.host.textContent).not.toContain('手写普通段落重点');
			expect(view.host.textContent).toContain('列表重点');
			expect(view.host.textContent).toContain('已完成重点');

			// 再点已完成复选框条目的行尾 ×：同样不触发 openLine，直接移除该行
			const remainingBtns = view.host.querySelectorAll('button.lp-focus-del');
			expect(remainingBtns).toHaveLength(2);
			remainingBtns[1]!.click();
			await flushAsync();
			view.flushSync();

			expect(f.openFile).not.toHaveBeenCalled();
			expect(f.contents.get('周记/2026-W50.md')).toBe([
				'## 本周重点',
				'- 列表重点',
				'',
				'## 本周复盘',
				'保留复盘正文',
				'',
			].join('\n'));
			expect(view.host.querySelectorAll('.lp-focus-item')).toHaveLength(1);
			await view.unmount();
		}
	});

	it('原地编辑既有条目：清空后按 Esc 恢复原文不删除；清空后按 Enter 或失焦 blur 同步删除周记原行', async () => {
		const f = await fixture();
		const initialDoc = [
			'## 本周重点',
			'- 第一条重点',
			'第二条段落重点',
			'',
		].join('\n');
		f.add('周记/2026-W50.md', initialDoc);
		const view = await mountInteractiveFocus(f);

		// 1. 单击第一条进入编辑态，当前编辑行不渲染删除按钮；清空后按 Escape（即使卸载触发 blur）也不删除且恢复原文
		view.host.querySelectorAll('.lp-focus-tx')[0]!.click();
		view.flushSync();
		let editInput = view.host.querySelector('input.lp-edit')!;
		expect(editInput).not.toBeNull();
		expect(editInput.value).toBe('第一条重点');
		expect(view.host.querySelectorAll('button.lp-focus-del')).toHaveLength(1);

		editInput.value = '';
		editInput.dispatchDomEvent('input', { bubbles: true });
		editInput.dispatchDomEvent('keydown', { key: 'Escape', isComposing: false });
		await flushAsync();
		view.flushSync();

		expect(view.host.querySelector('input.lp-edit')).toBeNull();
		expect(f.contents.get('周记/2026-W50.md')).toBe(initialDoc);
		expect(view.host.querySelectorAll('.lp-focus-tx').map((el) => el.textContent)).toEqual(['第一条重点', '第二条段落重点']);

		// 2. 再次进入第一条编辑态，清空后按 Enter → 删除第一条，且不自动展开新增空输入框
		view.host.querySelectorAll('.lp-focus-tx')[0]!.click();
		view.flushSync();
		editInput = view.host.querySelector('input.lp-edit')!;
		editInput.value = '';
		editInput.dispatchDomEvent('input', { bubbles: true });
		editInput.dispatchDomEvent('keydown', { key: 'Enter', isComposing: false });
		await flushAsync();
		view.flushSync();

		expect(f.contents.get('周记/2026-W50.md')).toBe([
			'## 本周重点',
			'第二条段落重点',
			'',
		].join('\n'));
		expect(view.host.querySelector('input.lp-edit')).toBeNull();
		expect(view.host.querySelectorAll('.lp-focus-tx').map((el) => el.textContent)).toEqual(['第二条段落重点']);

		// 3. 进入剩余条目编辑态，改成纯空白后失焦 blur → 删除最后一条并回到空态入口
		view.host.querySelectorAll('.lp-focus-tx')[0]!.click();
		view.flushSync();
		editInput = view.host.querySelector('input.lp-edit')!;
		editInput.value = '   ';
		editInput.dispatchDomEvent('input', { bubbles: true });
		editInput.blur();
		await flushAsync();
		view.flushSync();

		expect(f.contents.get('周记/2026-W50.md')).toBe('## 本周重点\n');
		expect(view.host.querySelectorAll('.lp-focus-item')).toHaveLength(0);
		expect(view.host.textContent).toContain('添加本周重点，写进周记');
		await view.unmount();
	});

	it('新增条目框留空按 Enter 或失焦 blur：仅干净收起新增框，不报错、不删既有行、不写空行', async () => {
		// 1. 已有条目时点「+ 添加本周重点」留空 Enter / blur
		const f = await fixture();
		const existingDoc = '## 本周重点\n- 保留重点\n';
		f.add('周记/2026-W50.md', existingDoc);
		const changeSpy = vi.spyOn(f.actions, 'changePeriodicEntry');
		const addSpy = vi.spyOn(f.actions, 'addPeriodicEntry');

		const view = await mountInteractiveFocus(f);
		view.host.querySelector('.lp-add')!.click();
		view.flushSync();
		let draftInput = view.host.querySelector('input.lp-edit')!;
		expect(draftInput).not.toBeNull();

		draftInput.dispatchDomEvent('keydown', { key: 'Enter', isComposing: false });
		await flushAsync();
		view.flushSync();
		expect(view.host.querySelector('input.lp-edit')).toBeNull();
		expect(changeSpy).not.toHaveBeenCalled();
		expect(addSpy).not.toHaveBeenCalled();
		expect(f.contents.get('周记/2026-W50.md')).toBe(existingDoc);

		view.host.querySelector('.lp-add')!.click();
		view.flushSync();
		draftInput = view.host.querySelector('input.lp-edit')!;
		draftInput.value = '   ';
		draftInput.dispatchDomEvent('input', { bubbles: true });
		draftInput.blur();
		await flushAsync();
		view.flushSync();
		expect(view.host.querySelector('input.lp-edit')).toBeNull();
		expect(changeSpy).not.toHaveBeenCalled();
		expect(addSpy).not.toHaveBeenCalled();
		expect(f.contents.get('周记/2026-W50.md')).toBe(existingDoc);
		await view.unmount();

		// 2. 空态下点「添加本周重点，写进周记」留空 Enter / blur：不建空周记文件
		const fEmpty = await fixture();
		const emptyView = await mountInteractiveFocus(fEmpty);
		emptyView.host.querySelector('.lp-focus-empty')!.click();
		emptyView.flushSync();
		draftInput = emptyView.host.querySelector('input.lp-edit')!;
		draftInput.dispatchDomEvent('keydown', { key: 'Enter', isComposing: false });
		await flushAsync();
		emptyView.flushSync();
		expect(emptyView.host.querySelector('input.lp-edit')).toBeNull();
		expect(fEmpty.contents.size).toBe(0);

		emptyView.host.querySelector('.lp-focus-empty')!.click();
		emptyView.flushSync();
		emptyView.host.querySelector('input.lp-edit')!.blur();
		await flushAsync();
		emptyView.flushSync();
		expect(emptyView.host.querySelector('input.lp-edit')).toBeNull();
		expect(fEmpty.contents.size).toBe(0);
		await emptyView.unmount();
	});

	it('右键菜单「删除」同步移除周记原行；readonly 导出态与引导沙盒态零删除按钮 DOM；英文模式零中文泄漏', async () => {
		const f = await fixture();
		f.add('周记/2026-W50.md', '## 本周重点\n- 右键待删重点\n- 第二条保留\n');
		const view = await mountInteractiveFocus(f);
		view.host.querySelectorAll('.lp-focus-item')[0]!.dispatchDomEvent('contextmenu', { clientX: 12, clientY: 16 });
		await Menu.latest.items.find((item) => item.title === '删除')?.click?.();
		await flushAsync();
		view.flushSync();
		expect(f.contents.get('周记/2026-W50.md')).toBe('## 本周重点\n- 第二条保留\n');
		expect(view.host.querySelectorAll('.lp-focus-item')).toHaveLength(1);
		await view.unmount();

		// readonly={true}（组件直渲 + ExportStage 离屏导出周八格与周时间轴）：完全不渲染删除按钮 DOM
		const weekly = await loadWeeklyNote(f.plugin, TODAY);
		for (const timeline of [false, true]) {
			const roHtml = clean(render(WeekFocus, {
				props: { plugin: f.plugin, weeklyDate: TODAY, onReload: vi.fn(), timeline, readonly: true, weekly },
			}).body);
			expect(roHtml).toContain('第二条保留');
			expect(roHtml).not.toContain('lp-focus-del');
			expect(roHtml).not.toContain('<button');

			const roClient = await mountInteractiveFocus(f, { timeline, readonly: true });
			expect(roClient.host.querySelector('button.lp-focus-del')).toBeNull();
			expect(roClient.host.textContent).toContain('第二条保留');
			await roClient.unmount();
		}
		for (const weekStyle of ['grid', 'timeline'] as const) {
			f.settings.weekStyle = weekStyle;
			const stageHtml = clean(render(ExportStage, {
				props: {
					plugin: f.plugin,
					page: pagesFor({ kind: 'week', date: TODAY, weekStyle })[0]!,
					readonly: true,
					initialWeekly: weekly,
				},
			}).body);
			expect(stageHtml).toContain('第二条保留');
			expect(stageHtml).not.toContain('lp-focus-del');
		}

		// 引导沙盒态：不渲染删除按钮 DOM
		f.index.enterSandbox(demoNotes(TODAY, f.settings, t));
		const sandboxHtml = clean(render(WeekFocus, {
			props: {
				plugin: f.plugin,
				weeklyDate: TODAY,
				onReload: vi.fn(),
				weekly: await loadWeeklyNote(f.plugin, TODAY),
			},
		}).body);
		expect(sandboxHtml).not.toContain('lp-focus-del');
		f.index.leaveSandbox();

		// 英文模式挂载：按钮 aria-label 为 Delete，0 中文字符泄漏
		const fEn = await fixture();
		fEn.add('周记/2026-W50.md', '## Focus\n- Ship release\n');
		fEn.settings.focusHeading = '## Focus';
		const enView = await mountInteractiveFocus(fEn, { lang: 'en' });
		expect(enView.host.innerHTML).toContain('aria-label="Delete"');
		expect(enView.host.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
		await enView.unmount();
		const resetBundle = await loadClientWeekFocus();
		resetBundle.setLang('zh');
	});
});
