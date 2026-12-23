import { readFileSync } from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mountedPickers } = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T) => value);
	return {
		mountedPickers: [] as { props: Record<string, unknown> }[],
	};
});

vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { ExportService } from '../src/data/export/service';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { setLang, showLunarDates } from '../src/i18n';
import { initialSettings } from '../src/settings/defaults';
import { loadYearNotes, type YearMonthNote } from '../src/stores/year';
import { PlannerView } from '../src/views/PlannerView';
import YearFigures from '../src/views/planner/YearFigures.svelte';
import Year from '../src/views/planner/Year.svelte';
import * as obsidianMock from './support/obsidian';
import { getLanguage, Menu, vaultHarness } from './support/obsidian';

const TODAY = '2026-12-09';
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;
const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');

async function setupVault(files: Record<string, string> = {}, lang: 'zh' | 'en' = 'zh') {
	const h = vaultHarness();
	const settings = initialSettings(lang, false);
	settings.folderLayout = 'flat';
	settings.weeklyFolder = lang === 'zh' ? '周记' : 'Weekly';
	settings.monthlyFolder = lang === 'zh' ? '月记' : 'Monthly';
	for (const [p, content] of Object.entries(files)) h.add(p, content);
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	const exporter = new ExportService(h.app, () => settings.weekStart);
	await index.build();
	const plugin = {
		app: h.app,
		settings,
		index,
		projects,
		actions,
		exporter,
		showLunar: () => showLunarDates(settings.showLunar),
		onRefresh: () => () => {},
		openProject: vi.fn(),
		openSettings: vi.fn(),
		startTour: vi.fn(),
		saveSettings: vi.fn(async () => {}),
	} as unknown as LexDaysPlugin;
	return { ...h, settings, index, projects, actions, exporter, plugin };
}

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

		appendChild<T extends MiniNode>(child: T): T { return this.insertBefore(child, null); }
		insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
			if (child.nodeType === 11) {
				for (const c of [...child.childNodes]) this.insertBefore(c, ref);
				return child;
			}
			if (child.parentNode) child.parentNode.detachChild(child, false);
			child.parentNode = this;
			const doc = this.nodeType === 9 ? (this as unknown as MiniDocument) : this.ownerDocument;
			setOwnerDoc(child, doc);
			if (!ref) this.childNodes.push(child);
			else {
				const idx = this.childNodes.indexOf(ref);
				if (idx < 0) this.childNodes.push(child);
				else this.childNodes.splice(idx, 0, child);
			}
			return child;
		}
		detachChild(child: MiniNode, _blur = true): MiniNode {
			const idx = this.childNodes.indexOf(child);
			if (idx >= 0) this.childNodes.splice(idx, 1);
			child.parentNode = null;
			return child;
		}
		removeChild<T extends MiniNode>(child: T): T {
			this.detachChild(child, true);
			return child;
		}
		remove() { this.parentNode?.removeChild(this); }
		before(...nodes: MiniNode[]) {
			if (!this.parentNode) return;
			for (const n of nodes) this.parentNode.insertBefore(n, this);
		}
		after(...nodes: MiniNode[]) {
			if (!this.parentNode) return;
			const ref = this.nextSibling;
			for (const n of nodes) this.parentNode.insertBefore(n, ref);
		}
		replaceWith(...nodes: MiniNode[]) {
			const parent = this.parentNode;
			if (!parent) return;
			const ref = this.nextSibling;
			parent.removeChild(this);
			for (const n of nodes) parent.insertBefore(n, ref);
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
			const pathNodes: EventTarget[] = [];
			let cur: MiniNode | null = this;
			while (cur) {
				pathNodes.push(cur);
				cur = cur.parentNode;
			}
			if (this.ownerDocument && !pathNodes.includes(this.ownerDocument)) pathNodes.push(this.ownerDocument);
			const origStop = e.stopPropagation.bind(e);
			Object.defineProperty(e, 'target', { value: this, configurable: true });
			Object.defineProperty(e, 'cancelBubble', { get: () => stopped, configurable: true });
			e.stopPropagation = () => { stopped = true; origStop(); };
			(e as Event & { composedPath: () => EventTarget[] }).composedPath = () => pathNodes;
			for (const [k, v] of Object.entries(init)) {
				if (k !== 'bubbles' && k !== 'cancelable') Object.defineProperty(e, k, { value: v, configurable: true });
			}
			for (let i = 0; i < (bubbles ? pathNodes.length : 1); i++) {
				if (stopped) break;
				Object.defineProperty(e, 'currentTarget', { value: pathNodes[i], configurable: true });
				pathNodes[i]!.dispatchEvent(e);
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
		constructor(text = '') { super(text, 8); }
		override cloneNode(): MiniComment {
			const c = new MiniComment(this.data);
			c.ownerDocument = this.ownerDocument;
			return c;
		}
	}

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
		checked = false;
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
		empty() { this.childNodes = []; }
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
		focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
		select() { /* Selection ranges are outside this DOM harness. */ }
		blur() { if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
		click(extra: Record<string, unknown> = {}) { return this.dispatchDomEvent('click', { bubbles: true, button: 0, ...extra }); }

		closest(sel: string): MiniElement | null {
			for (let cur: MiniNode | null = this; cur; cur = cur.parentNode) if (cur.nodeType === 1 && matchesSelector(cur as MiniElement, sel)) return cur as MiniElement;
			return null;
		}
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
		createTextNode(text: string) { const n = new MiniText(text, 3); n.ownerDocument = this; return n; }
		createComment(text: string) { const n = new MiniComment(text); n.ownerDocument = this; return n; }
		createDocumentFragment() { const f = new MiniFragment(); f.ownerDocument = this; return f; }
		querySelector(sel: string) { return this.body.querySelector(sel); }
		querySelectorAll(sel: string) { return this.body.querySelectorAll(sel); }
	}

	function setOwnerDoc(node: MiniNode, doc: MiniDocument | null) {
		node.ownerDocument = doc;
		for (const c of node.childNodes) setOwnerDoc(c, doc);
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
			for (const attrMatch of [...s.matchAll(/\[([a-zA-Z0-9:_-]+)="([^"]*)"\]/g)]) {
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

	const getComputedStyleStub = () => ({ transform: 'none', opacity: '1' });
	const win = Object.assign(new EventTarget(), {
		matchMedia: () => ({ matches: true }),
		getComputedStyle: getComputedStyleStub,
		setTimeout: (fn: () => void) => { fn(); return 1; },
		clearTimeout: () => {},
		setInterval: () => 1,
		clearInterval: () => {},
		requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
	}) as unknown as Record<string, unknown>;
	const doc = new MiniDocument(win);
	win.document = doc;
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
			vi.stubGlobal('HTMLMediaElement', class extends MiniNode {});
			vi.stubGlobal('Text', MiniText);
			vi.stubGlobal('Comment', MiniComment);
			vi.stubGlobal('Document', MiniDocument);
			vi.stubGlobal('DocumentFragment', MiniFragment);
			vi.stubGlobal('navigator', { userAgent: 'Chrome' });
			vi.stubGlobal('customElements', { get: () => undefined });
			vi.stubGlobal('getComputedStyle', getComputedStyleStub);
			vi.stubGlobal('document', doc);
			vi.stubGlobal('activeDocument', doc);
			vi.stubGlobal('window', win);
		},
	};
}

let sharedDom: ReturnType<typeof createMiniDom> | null = null;
function installMiniDom() {
	if (!sharedDom) sharedDom = createMiniDom();
	sharedDom.installGlobals();
	sharedDom.doc.body.childNodes = [];
	sharedDom.doc.activeElement = sharedDom.doc.body;
	return sharedDom;
}

type ClientBundle = {
	mountYear: (target: unknown, props: Record<string, unknown>) => { destroy: () => Promise<void> };
	mountPlanner: (target: unknown, props: Record<string, unknown>) => {
		instance: Record<string, unknown>;
		destroy: () => Promise<void>;
	};
	flushSync: (fn?: () => void) => void;
	setLang: (lang: 'zh' | 'en') => void;
};

let clientBundlePromise: Promise<ClientBundle> | null = null;

async function loadClientBundle(): Promise<ClientBundle> {
	if (clientBundlePromise) return clientBundlePromise;
	(globalThis as Record<string, unknown>).__lexdaysYearTestObsidian = obsidianMock;
	const built = await esbuild.build({
		stdin: {
			contents: `
				import { mount, unmount, flushSync } from 'svelte';
				import { setLang } from './src/i18n';
				import YearFigures from '../src/views/planner/YearFigures.svelte';
import Year from './src/views/planner/Year.svelte';
				import Planner from './src/views/planner/Planner.svelte';
				export { flushSync, setLang };
				export function mountYear(target, props) {
					const inst = mount(Year, { target, props });
					return { destroy: () => unmount(inst) };
				}
				export function mountPlanner(target, props) {
					const inst = mount(Planner, { target, props });
					return { instance: inst, destroy: () => unmount(inst) };
				}
			`,
			resolveDir: path.resolve('.'),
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
					const keys = Object.keys(obsidianMock).filter(
						(k) => k !== 'default' && k !== 'setIcon' && /^[A-Za-z_$][\w$]*$/.test(k),
					);
					b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'shared-obs' }));
					b.onLoad({ filter: /.*/, namespace: 'shared-obs' }, () => ({
						contents: `
							const m = globalThis.__lexdaysYearTestObsidian;
							export const { ${keys.join(', ')} } = m;
							export const setIcon = (el, name) => { el?.setAttribute?.('data-icon', name); m.setIcon(el, name); };
						`,
						loader: 'js',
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

beforeEach(() => {
	vi.clearAllMocks();
	mountedPickers.length = 0;
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(2026, 11, 9, 12));
	setLang('zh');
	getLanguage.mockReturnValue('zh');
	vi.stubGlobal('activeDocument', {});
	vi.stubGlobal('window', {
		matchMedia: () => ({ matches: true }),
		setInterval: vi.fn(() => 1),
		setTimeout: vi.fn(() => 1),
		clearTimeout: vi.fn(),
		requestAnimationFrame: vi.fn(),
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	setLang('zh');
	getLanguage.mockReturnValue('zh');
});

describe('Year.svelte 十二个月的年度手账：空态、丰富数据态与只读导出差异', () => {
	it.each([false, true])('期间分类色与干净显示名（readonly=%s）', async (readonly) => {
		const f = await setupVault({
			'日记/2026-01-01.md': '---\ntags: ["#期间/工作/东京调研", "期间/生活/假期"]\n---\n',
			'日记/2026-02-01.md': '---\ntags: ["期间/个人/阅读", "期间/无分类"]\n---\n',
		});
		const html = clean(render(Year, {
			props: { plugin: f.plugin, anchor: TODAY, tick: 0, readonly, initialNotes: [] },
		}).body);
		const colors = [...html.matchAll(/class="lp-yr-marker ([^\s"]+)/g)].map((match) => match[1]).sort();
		expect(colors).toEqual(['lp-pc-blue', 'lp-pc-gray', 'lp-pc-green', 'lp-pc-orange']);
		for (const label of ['东京调研', '假期', '阅读', '无分类']) expect(html).toContain(`<span class="lp-ink">${label}</span>`);
		for (const prefix of ['工作/', '生活/', '个人/']) expect(html.includes(prefix)).toBe(false);
	});
	it('空库稀疏态：四项 0 数字不拼点号，无占比条与期间块；平年 365 / 闰年 366 天心情带；习惯与月结屏幕态 vs readonly 严格区分', async () => {
		const f = await setupVault();
		const emptyNotes = await loadYearNotes(f.plugin, 2026);

		const screenHtml = clean(render(Year, {
			props: { plugin: f.plugin, anchor: TODAY, tick: 0, initialNotes: emptyNotes },
		}).body);

		const stats = clean(render(YearFigures, { props: { plugin: f.plugin, anchor: TODAY, tick: 0 } }).body);
		expect([...stats.matchAll(/class="lp-yr-num">0</g)]).toHaveLength(4);
		expect(screenHtml).not.toContain('lp-wshare');
		expect([...screenHtml.matchAll(/class="lp-yr-day"/g)]).toHaveLength(365);
		expect(screenHtml).toContain('data-date="2026-02-28"');
		expect(screenHtml).not.toContain('data-date="2026-02-29"');
		expect(screenHtml).not.toContain('data-date="2026-04-31"');
		expect(screenHtml).toContain('<span class="lp-yr-day" data-date="2026-12-10"');

		const leapHtml = clean(render(Year, {
			props: { plugin: f.plugin, anchor: '2028-06-01', tick: 0, initialNotes: emptyNotes },
		}).body);
		expect([...leapHtml.matchAll(/class="lp-yr-day"/g)]).toHaveLength(366);
		expect(leapHtml).toContain('data-date="2028-02-29"');
		expect(leapHtml).not.toContain('data-date="2028-02-30"');

		// ③ 屏幕态空习惯只留一行「习惯 + 还没有习惯」可点动作；④ 无期间整块不画，月结显示 12 个静态月份且不造「暂无」
		expect(screenHtml).toContain('lp-yr-habits');
		expect(screenHtml).toContain('还没有习惯');
		expect(screenHtml).not.toContain('lp-yr-spans');
		expect([...screenHtml.matchAll(/class="lp-yr-month is-quiet"/g)]).toHaveLength(12);
		expect(screenHtml).not.toContain('暂无');
		expect(screenHtml).not.toContain('lp-yr-mname is-link');

		// readonly 导出态：空习惯整块（含标题）完全不渲染，12 个月全空的月度总结整块不渲染
		const exportHtml = clean(render(Year, {
			props: { plugin: f.plugin, anchor: TODAY, tick: 0, readonly: true, initialNotes: emptyNotes },
		}).body);
		expect(exportHtml).not.toContain('lp-yr-habits');
		expect(exportHtml).not.toContain('还没有习惯');
		expect([...exportHtml.matchAll(/class="lp-yr-month is-quiet"/g)]).toHaveLength(12);
		expect(exportHtml).not.toContain('月度总结');
		expect(exportHtml).not.toContain('<button');
	});

	it('丰富数据态：心情词、分类占比、12 月习惯完成率、跨年期间与每月两条重点', async () => {
		const files: Record<string, string> = {
			'日记/2026-01-01.md': '---\ntags: ["期间/2025-2026跨年休假"]\n心情: 5\n习惯: ["早起", "阅读"]\n---\n## 今日总结\n新年第一天看海。第二句不进悬停。\n',
			'日记/2025-12-30.md': '---\ntags: ["期间/2025-2026跨年休假"]\n---\n## 快速笔记\n- 10:00 出发\n',
			'日记/2025-12-31.md': '---\ntags: ["期间/2025-2026跨年休假"]\n---\n## 快速笔记\n- 10:00 守岁\n',
			'日记/2026-03-14.md': '---\ntags: ["期间/工作/东京调研"]\n心情: "有点累"\n---\n## 日程\n- 09:00 - 11:30 客户访谈 #工作\n\n## 今日总结\n走了两万步完成访谈。\n',
			'日记/2026-03-15.md': '---\ntags: ["期间/工作/东京调研"]\n心情: "微醺"\n---\n## 快速笔记\n- 21:00 小酌\n',
			'日记/2026-05-02.md': '## 待办\n- [x] 完成架构评审 ✅ 2026-05-02 📅 2026-05-02\n\n## 其他章节\n这段正文不是今日总结，严禁当成总结首句。\n',
			'日记/2026-05-03.md': '---\n---\n', // 模板建出的空日记：不算有记录天数，点阵画 is-none
			'月记/2026-03.md': '## 月度总结\n三月顺利跑通东京调研并定稿方案。其余复盘略。\n',
			'月记/2026-04.md': '## 本月目标\n- 没有月度总结标题时绝不退回取目标段落\n',
		};
		for (let i = 1; i <= 12; i++) {
			files[`习惯/习惯${String(i).padStart(2, '0')}.md`] = '---\n频率: 每天\n开始: 2026-01-01\n显示在侧栏: true\n---\n';
		}
		files['习惯/早起.md'] = '---\n频率: 每天\n开始: 2026-01-01\ntags: ["工作"]\n显示在侧栏: true\n---\n';
		files['习惯/阅读.md'] = '---\n频率: 每天\n开始: 2026-01-01\n显示在侧栏: true\n---\n';
		for (let i = 1; i <= 28; i++) {
			const mm = String(((i - 1) % 9) + 2).padStart(2, '0');
			const dd = String(((i - 1) % 25) + 1).padStart(2, '0');
			const d = `2026-${mm}-${dd}`;
			if (!files[`日记/${d}.md`]) {
				files[`日记/${d}.md`] = `---\ntags: ["期间/阶段${i}"]\n---\n## 快速笔记\n- 08:00 打卡\n`;
			}
		}

		const f = await setupVault(files);
		const notes: YearMonthNote[] = await loadYearNotes(f.plugin, 2026);
		expect(notes[2]?.sentence).toBe('三月顺利跑通东京调研并定稿方案。');
		expect(notes[3]?.sentence).toBe('');

		const screenHtml = clean(render(Year, {
			props: { plugin: f.plugin, anchor: TODAY, tick: 0, initialNotes: notes },
		}).body);

		// ① 分类占比与图例（小于 10 小时保留 1 位小数：2.5 小时）
		expect(screenHtml).toContain('aria-label="分类占比"');
		expect(screenHtml).toContain('工作 2.5 小时（100%）');

		// ② 心情档位与悬停三段内容（手写归档词保留原词，非总结章节绝不混入，空模板日记为 is-none）
		expect(screenHtml).toContain('aria-label="1 月 1 日 周四\n很好\n新年第一天看海。"');
		expect(screenHtml).toMatch(/class="lp-yr-day"[^>]*data-date="2026-03-14"[^>]*aria-label="3 月 14 日 周六\n有点累\n走了两万步完成访谈。"/);
		expect(screenHtml).toMatch(/class="lp-yr-day"[^>]*data-date="2026-03-15"[^>]*aria-label="3 月 15 日 周日\n微醺"/);
		expect(screenHtml).not.toContain('is-word');
		expect(screenHtml).toMatch(/class="lp-yr-day"[^>]*data-date="2026-05-02"[^>]*aria-label="5 月 2 日 周六"/);
		expect(screenHtml).not.toContain('这段正文不是今日总结');
		expect(screenHtml).toMatch(/class="lp-yr-day"[^>]*data-date="2026-05-03"/);

		expect([...screenHtml.matchAll(/class="lp-yr-hab"/g)]).toHaveLength(14);
		expect([...screenHtml.matchAll(/class="lp-yr-mcell"/g)]).toHaveLength(14 * 12);
		expect(screenHtml).not.toContain('还有 4 个');
		expect(screenHtml).not.toMatch(/class="lp-yr-tick[ "]/);
		expect(screenHtml).toContain('东京调研');
		expect(screenHtml).toContain('12/30–1/1');
		expect(screenHtml).not.toContain('工作/东京调研');
		expect(screenHtml).toContain('三月顺利跑通东京调研并定稿方案。');
		expect(screenHtml).not.toContain('没有月度总结标题时绝不退回取目标段落');

		const readonlyHtml = clean(render(Year, {
			props: { plugin: f.plugin, anchor: TODAY, tick: 0, readonly: true, initialNotes: notes },
		}).body);
		expect([...readonlyHtml.matchAll(/class="lp-yr-hab"/g)]).toHaveLength(10);
		expect(readonlyHtml).toContain('还有 4 个');
		const monthBlocks = [...readonlyHtml.matchAll(/<section class="lp-yr-month[^"]*">([\s\S]*?)<\/section>/g)];
		expect(monthBlocks).toHaveLength(12);
		const highlights = monthBlocks.map((m) => [...m[1]!.matchAll(/class="lp-yr-span"/g)].length);
		expect(Math.max(...highlights)).toBe(2);
		expect([...readonlyHtml.matchAll(/class="lp-yr-mcell"/g)]).toHaveLength(120);
		expect(readonlyHtml).not.toContain('<button');
		expect(readonlyHtml).not.toContain('data-tooltip-position');
		for (const html of [screenHtml, readonlyHtml]) {
			const spanTones = [...html.matchAll(/class="lp-yr-marker ([^"]*)"/g)].map((match) => match[1]);
			expect(spanTones).toContainEqual(expect.stringMatching(/^lp-pc-blue\b/));
			expect(html).toContain('<span class="lp-ink">东京调研</span>');
			expect(html).not.toContain('工作/东京调研');
		}

		// 只有项目钟点时不显示分类条
		const projVault = await setupVault({
			'项目/星辰.md': '---\ntype: 项目\n状态: 进行中\n---\n',
			'日记/2026-06-01.md': '## 日程\n- 09:00 - 21:00 封闭开发 [[星辰]]\n',
		});
		projVault.settings.categories = [];
		const projShareHtml = clean(render(Year, {
			props: { plugin: projVault.plugin, anchor: TODAY, tick: 0, initialNotes: await loadYearNotes(projVault.plugin, 2026) },
		}).body);
		expect(projShareHtml).not.toContain('lp-yr-share');
		expect(projShareHtml).not.toContain('星辰 12 小时（100%）');
	});
});

describe('Year.svelte & Planner.svelte 真实客户端交互与零误建文件安全门禁', () => {
	it('点击有日记圆点调 openPath（支持 Mod 新标签页），点击无日记圆点跳周视图 onWeek，绝不调 openDaily/openMonthly 或新建任何文件', async () => {
		const f = await setupVault({
			'日记/2026-03-14.md': '---\n心情: 4\n---\n## 今日总结\n春风拂面。\n',
			'月记/2026-03.md': '## 月度总结\n三月小结。\n',
			'习惯/冥想.md': '---\n频率: 每天\n开始: 2026-01-01\n显示在侧栏: true\n---\n',
			'日记/2026-07-10.md': '---\ntags: ["期间/暑期驻留"]\n---\n## 快速笔记\n- 10:00 记录\n',
		});
		const openDailySpy = vi.spyOn(f.actions, 'openDaily');
		const openMonthlySpy = vi.spyOn(f.actions, 'openMonthly');
		const createSpy = vi.spyOn(f.rawApp.vault, 'create');
		const fileCountBefore = f.rawApp.vault.getMarkdownFiles().length;
		const onWeek = vi.fn();
		const onMonth = vi.fn();

		const dom = installMiniDom();
		const bundle = await loadClientBundle();
		bundle.setLang('zh');
		const host = dom.doc.createElement('div');
		dom.doc.body.appendChild(host);
		const initialNotes = await loadYearNotes(f.plugin, 2026);
		const mounted = bundle.mountYear(host, {
			plugin: f.plugin,
			anchor: TODAY,
			tick: 0,
			initialNotes,
			onWeek,
			onMonth,
		});
		bundle.flushSync();
		await flushAsync();
		bundle.flushSync();

		// 1. 点击已有日记圆点（普通点击 → getLeaf(false)，Mod+点击 → getLeaf(true)）
		const existingDot = host.querySelector('[data-date="2026-03-14"]')!;
		expect(existingDot).not.toBeNull();
		existingDot.click();
		await flushAsync();
		expect(f.getLeaf).toHaveBeenLastCalledWith(false);
		expect(f.openFile).toHaveBeenCalledTimes(1);
		expect(onWeek).not.toHaveBeenCalled();

		existingDot.click({ ctrlKey: true });
		await flushAsync();
		expect(f.getLeaf).toHaveBeenLastCalledWith(true);
		expect(f.openFile).toHaveBeenCalledTimes(2);

		// 2. 点击无日记圆点 → 跳对应周视图 onWeek，绝不建文件
		const missingDot = host.querySelector('[data-date="2026-05-20"]')!;
		expect(missingDot).not.toBeNull();
		missingDot.click();
		await flushAsync();
		expect(onWeek).toHaveBeenCalledWith('2026-05-20');
		expect(f.openFile).toHaveBeenCalledTimes(2);

		// 3. 点击未来圆点 → 无任何动作
		const futureDot = host.querySelector('[data-date="2026-12-25"]')!;
		futureDot.click();
		await flushAsync();
		expect(onWeek).toHaveBeenCalledTimes(1);
		expect(f.openFile).toHaveBeenCalledTimes(2);

		// 4. 点击行头「3 月」→ 跳月视图 onMonth('2026-03-01')
		const marRowBtn = host.querySelectorAll('button.lp-yr-mlabel')[2]!;
		expect(marRowBtn.getAttribute('aria-label')).toBe('3 月');
		marRowBtn.click();
		expect(onMonth).toHaveBeenCalledWith('2026-03-01');

		// 5. 点击习惯名 → 打开习惯原笔记
		const habBtn = host.querySelector('button.lp-yr-hab-name')!;
		expect(habBtn.textContent).toBe('冥想');
		habBtn.dispatchDomEvent('contextmenu', { button: 2, clientX: 18, clientY: 20 });
		expect(Menu.latest.items.map((item) => item.title)).toEqual(expect.arrayContaining(['编辑', '打开原笔记', '归档']));
		habBtn.click({ metaKey: true });
		await flushAsync();
		expect(f.getLeaf).toHaveBeenLastCalledWith(true);
		expect(f.openFile).toHaveBeenCalledTimes(3);

		// 6. 点击期间行 → 跳该期间起始周 onWeek('2026-07-10')
		const spanBtn = host.querySelector('button.lp-yr-span')!;
		spanBtn.click();
		expect(onWeek).toHaveBeenLastCalledWith('2026-07-10');

		// 7. 点击月度总结：已存在月记（3 月）为 button 可点打开；不存在月记（1 月）为静态 span 不可点
		const monthLinkBtns = host.querySelectorAll('button.lp-yr-sent');
		expect(monthLinkBtns).toHaveLength(1);
		expect(monthLinkBtns[0]!.textContent).toBe('三月小结。');
		monthLinkBtns[0]!.click();
		await flushAsync();
		expect(f.openFile).toHaveBeenCalledTimes(4);

		// 零误建文件红线断言
		expect(openDailySpy).not.toHaveBeenCalled();
		expect(openMonthlySpy).not.toHaveBeenCalled();
		expect(createSpy).not.toHaveBeenCalled();
		expect(f.rawApp.vault.getMarkdownFiles()).toHaveLength(fileCountBefore);
		await mounted.destroy();
	}, 30_000); // 本文件第一次打包 Year / Planner 客户端代码，耗时算在这条里

	it('空习惯屏幕态点击「还没有习惯」打开新建习惯弹窗 HabitModal', async () => {
		const f = await setupVault();
		let openedTitle = '';
		const modalOpenSpy = vi.spyOn(obsidianMock.Modal.prototype, 'open').mockImplementation(function (this: obsidianMock.Modal) {
			this.onOpen();
			openedTitle = this.titleEl.textContent;
			this.onClose();
		});
		const dom = installMiniDom();
		const bundle = await loadClientBundle();
		bundle.setLang('zh');
		const host = dom.doc.createElement('div');
		dom.doc.body.appendChild(host);
		const mounted = bundle.mountYear(host, {
			plugin: f.plugin,
			anchor: TODAY,
			tick: 0,
			initialNotes: await loadYearNotes(f.plugin, 2026),
		});
		bundle.flushSync();

		const emptyAct = host.querySelector('button.lp-yr-empty-act')!;
		expect(emptyAct.textContent).toBe('还没有习惯');
		emptyAct.click();
		expect(modalOpenSpy).toHaveBeenCalledOnce();
		expect(openedTitle).toBe('新建习惯');
		await mounted.destroy();
	});

	it.each([
		['week', 'Tomorrow', '2026-12-10'], ['month', 'This month', '2026-12-31'],
	] as const)('submits the %s composer into the chosen diary and the second composer into the inbox', async (mode, shortcut, date) => {
		const f = await setupVault({}, 'en');
		const dom = installMiniDom();
		const bundle = await loadClientBundle();
		bundle.setLang('en');
		const host = dom.doc.createElement('div');
		dom.doc.body.appendChild(host);
		const mounted = bundle.mountPlanner(host, {
			plugin: f.plugin, view: { contentEl: host }, initial: TODAY, initialMode: mode, initialTodo: true, onDate: vi.fn(),
		});
		try {
			const [diary, inbox] = host.querySelectorAll('form.lp-tdo-composer');
			const choose = diary!.querySelectorAll('button').find((el) => el.textContent === shortcut)!;
			choose.click();
			for (const [form, value] of [[diary!, 'Write review'], [inbox!, 'Call later']] as const) {
				const input = form.querySelector('input')!;
				input.value = value;
				input.dispatchDomEvent('input');
				form.dispatchDomEvent('submit');
				await flushAsync();
				bundle.flushSync();
				expect(input.value).toBe('');
			}
			expect(f.index.tasksOn(date).map((r) => r.display)).toEqual(['Write review']);
			expect(f.index.inbox({ since: '', exclude: [], hidden: [] }).items.map((r) => r.display)).toEqual(['Call later']);
		} finally { await mounted.destroy(); }
	});

	it.each(['week', 'month'] as const)('checks and reopens a task in the same %s group and row', async (mode) => {
		const path = 'Notes.md';
		const original = ['Before', 'Fix export margins', 'After'].map((name) => '- [ ] ' + name + ' 📅 ' + TODAY).join('\n');
		const f = await setupVault({ [path]: original }, 'en');
		f.plugin.onRefresh = (fn) => {
			const ref = f.index.on('updated', fn);
			return () => f.index.offref(ref);
		};
		const dom = installMiniDom();
		const bundle = await loadClientBundle();
		bundle.setLang('en');
		const host = dom.doc.createElement('div');
		dom.doc.body.appendChild(host);
		const mounted = bundle.mountPlanner(host, {
			plugin: f.plugin, view: { contentEl: host }, initial: TODAY, initialMode: mode, initialTodo: true, onDate: vi.fn(),
		});
		try {
			bundle.flushSync();
			const group = host.querySelector('.lp-tdo-group')!;
			const rows = () => group.querySelectorAll('.lp-task');
			const row = rows()[1]!;
			const box = row.querySelector('input')!;
			const toggle = async () => {
				box.click();
				await flushAsync();
				f.index.trigger('updated');
				bundle.flushSync();
			};
			await toggle();
			expect(host.querySelector('.lp-tdo-group') === group && rows()[1] === row).toBe(true);
			expect(group.querySelectorAll('.lp-tx').map((el) => el.textContent.trim())).toEqual(['Before', 'Fix export margins', 'After']);
			expect(box.checked).toBe(true);
			expect(row.className).toContain('is-done');
			expect(host.querySelector('.lp-tdo-head')!.textContent).toContain('1 / 3');
			expect(host.querySelector('.lp-tdo-fold')).toBeNull();
			expect(f.contents.get(path)).toContain('- [x] Fix export margins');
			await toggle();
			expect(rows()[1] === row).toBe(true);
			expect(box.checked).toBe(false);
			expect(row.className).toContain('is-open');
			expect(f.contents.get(path)).toBe(original);
			if (mode === 'month') {
				const [all, open] = host.querySelector('.lp-tdo-filter')!.querySelectorAll('button');
				open!.click();
				bundle.flushSync();
				await toggle();
				expect(rows().map((el) => el.querySelector('.lp-tx')!.textContent.trim())).toEqual(['Before', 'After']);
				all!.click();
				bundle.flushSync();
				expect(rows()[1]!.className).toContain('is-done');
			} else {
				await toggle();
			}
			// 顶栏只有 周 月 年 五年 项目：Todo 打开时点周 / 月换成那个范围的 Todo，不离开 Todo
			const tabs = host.querySelector('.lp-seg')!.querySelectorAll('span');
			expect(tabs).toHaveLength(5);
			tabs[mode === 'week' ? 1 : 0]!.click();
			bundle.flushSync();
			expect(host.querySelector('.lp-tdo')).toBeTruthy();
			tabs[mode === 'week' ? 0 : 1]!.click();
			bundle.flushSync();
			expect(host.querySelector('.lp-tdo-group')!.textContent).not.toContain('Fix export margins');
			host.querySelector('.lp-tdo-fold')!.click();
			bundle.flushSync();
			expect(host.querySelector('.lp-task.is-done')!.textContent).toContain('Fix export margins');
		} finally { await mounted.destroy(); }
	});

	it('filters the month by clicking a project progress row, including unassigned, and restores all groups on a second click', async () => {
		const f = await setupVault({
			'Alpha.md': '---\ntype: project\n---',
			'清单.md': '- [ ] Review [[Alpha]] 📅 2026-12-16\n- [x] Draft [[Alpha]] 📅 2026-12-09\n- [ ] Walk 📅 2026-12-24',
		});
		const dom = installMiniDom();
		const bundle = await loadClientBundle();
		bundle.setLang('en');
		const host = dom.doc.createElement('div');
		dom.doc.body.appendChild(host);
		const mounted = bundle.mountPlanner(host, {
			plugin: f.plugin, view: { contentEl: host }, initial: TODAY, initialMode: 'month', initialTodo: true, onDate: vi.fn(),
		});
		try {
			const main = host.querySelector('.lp-tdo-main')!;
			const [alpha, unassigned] = host.querySelectorAll('button.lp-tdo-project');
			expect(alpha!.textContent).toContain('1/2');
			expect(unassigned!.textContent).toContain('No project');
			expect(main.querySelectorAll('.lp-tdo-group')).toHaveLength(2);
			expect(main.querySelectorAll('.lp-task')).toHaveLength(2);
			alpha!.click();
			bundle.flushSync();
			expect(main.querySelectorAll('.lp-tdo-group')).toHaveLength(1);
			expect(main.querySelectorAll('.lp-tx').map((el) => el.textContent.trim())).toEqual(['Review']);
			main.querySelector('.lp-tdo-fold')!.click();
			bundle.flushSync();
			expect(main.textContent).toContain('Draft');
			unassigned!.click();
			bundle.flushSync();
			expect(main.querySelectorAll('.lp-tx').map((el) => el.textContent.trim())).toEqual(['Walk']);
			unassigned!.click();
			bundle.flushSync();
			expect(main.querySelectorAll('.lp-tdo-group')).toHaveLength(2);
			expect(host.querySelector('.lp-tdo-board')!.textContent).not.toMatch(CJK);
		} finally { await mounted.destroy(); }
	});

	it('saves wish drafts on blur and row changes, including a click while the blur write is pending', async () => {
		const path = '月记/2026-My100.md';
		const f = await setupVault({ [path]: '- [ ] Original\n' });
		const dom = installMiniDom();
		const bundle = await loadClientBundle();
		bundle.setLang('zh');
		const host = dom.doc.createElement('div');
		dom.doc.body.appendChild(host);
		const mounted = bundle.mountPlanner(host, {
			plugin: f.plugin, view: { contentEl: host }, initial: TODAY, initialMode: 'year', initialTodo: true, onDate: vi.fn(),
		});
		const row = (n: number) => host.querySelector(`[aria-label="愿望 ${n}"]`)!;
		const enterText = (n: number, text: string) => {
			expect(row(n).tagName).toBe('INPUT');
			row(n).value = text;
			row(n).dispatchDomEvent('input');
		};
		try {
			await flushAsync();
			expect(host.querySelector('.lp-tdo-head')!.textContent).not.toContain('2026');
			row(1).click();
			bundle.flushSync();
			enterText(1, 'First edit');
			row(1).dispatchDomEvent('blur');
			await flushAsync();
			expect(f.contents.get(path)).toBe('- [ ] First edit\n');
			expect(host.querySelector('.lp-w100-input')).toBeNull();

			row(26).click();
			bundle.flushSync();
			enterText(26, 'Second edit');
			let release!: () => void;
			const wait = new Promise<void>((resolve) => { release = resolve; });
			const process = f.rawApp.vault.process;
			const writes = vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, change) => {
				await wait;
				return process(file, change);
			});
			row(26).dispatchDomEvent('blur');
			row(67).click();
			release();
			await flushAsync();
			expect(writes).toHaveBeenCalledTimes(1);
			expect(f.contents.get(path)).toContain('- [ ] 26. Second edit');
			enterText(67, 'Third edit');
			row(26).click();
			await flushAsync();
			expect(f.contents.get(path)).toContain('- [ ] 67. Third edit');
			expect(row(26).value).toBe('Second edit');
			enterText(26, 'Cancelled');
			row(26).dispatchDomEvent('keydown', { key: 'Escape' });
			bundle.flushSync();
			expect(host.querySelector('.lp-w100-input')).toBeNull();
			expect(writes).toHaveBeenCalledTimes(2);

			row(1).click();
			bundle.flushSync();
			enterText(1, 'Unsaved after conflict');
			f.contents.set(path, f.contents.get(path)!.replace('First edit', 'External edit'));
			vi.spyOn(console, 'error').mockImplementation(() => {});
			row(67).click();
			await flushAsync();
			expect(row(1).value).toBe('Unsaved after conflict');
			expect(row(67).tagName).toBe('BUTTON');
			expect(f.contents.get(path)).toContain('- [ ] External edit');
		} finally { await mounted.destroy(); }
	});

	it('Planner 顶栏年模式、窄屏 .lp-seg-menu 五项勾选菜单、跨闰年翻页、更多菜单去周记、浮动月份签零高亮及英文零中文泄漏', async () => {
		const f = await setupVault({
			'日记/2026-06-15.md': '---\n心情: 5\ntags: ["期间/工作/夏季冲刺"]\n---\n## 日程\n- 10:00 - 12:00 评审 #工作\n',
		});
		const dom = installMiniDom();
		const bundle = await loadClientBundle();
		bundle.setLang('zh');
		const host = dom.doc.createElement('div');
		dom.doc.body.appendChild(host);
		const onDate = vi.fn();
		const viewStub = { contentEl: { ownerDocument: dom.doc } } as unknown as PlannerView;

		const mounted = bundle.mountPlanner(host, {
			plugin: f.plugin,
			view: viewStub,
			initial: '2028-02-29',
			initialMode: 'week',
			onDate,
		});
		bundle.flushSync();

		// 1. 顶栏 5 个分段顺序：周 · 月 · 年 · 五年 · 项目（Todo 在「更多」菜单里）
		const segLabels = host.querySelector('.lp-seg')!.querySelectorAll('span').map((el) => el.textContent);
		expect(segLabels).toEqual(['周', '月', '年', '五年', '项目']);

		// 2. 窄屏 .lp-seg-menu 按钮点击弹出 Obsidian Menu（5 项带勾），点「年」切换到年视图
		const segMenuBtn = host.querySelector('button.lp-seg-menu')!;
		expect(segMenuBtn.textContent.trim()).toBe('周');
		segMenuBtn.click();
		expect(Menu.latest.items.map((i) => [i.title, i.checked])).toEqual([
			['周', true],
			['月', false],
			['年', false],
			['五年', false],
			['项目', false],
		]);
		Menu.latest.items[2]!.click!();
		bundle.flushSync();
		expect(segMenuBtn.textContent.trim()).toBe('年');
		expect(host.querySelector('.lp-yr-year')?.textContent).toBe('2028');
		expect(onDate).toHaveBeenLastCalledWith('2028-02-29', 'year', null, false, null, { kind: null, path: null });

		// 3. 年视图翻页一次翻 12 个月（闰日 2028-02-29 → 2027-02-28），点「今天」回到今年 2026
		host.querySelector('[aria-label="上一页"]')!.click();
		bundle.flushSync();
		expect(host.querySelector('.lp-yr-year')?.textContent).toBe('2027');
		expect(onDate).toHaveBeenLastCalledWith('2027-02-28', 'year', null, false, null, { kind: null, path: null });

		const todayBtn = host.querySelector('.lp-actions')!.querySelectorAll('button').find((b) => b.textContent === '今天')!;
		todayBtn.click();
		bundle.flushSync();
		expect(host.querySelector('.lp-yr-year')?.textContent).toBe('2026');

		// 4. 年视图「更多」菜单：Todo（带勾）在第一项，其余是低频全局操作（导出、新手引导、手账设置），每项都有图标
		host.querySelector('[aria-label="更多"]')!.click();
		expect(Menu.latest.items.map((i) => [i.title, i.icon, i.checked])).toEqual([
			['Todo', 'list-todo', false], ['贴纸', 'sticker', false], ['书影音', 'library', false], ['导出…', 'download', false], ['新手引导', 'compass', false], ['手账设置', 'settings-2', false],
		]);
		Menu.latest.items[0]!.click!();
		bundle.flushSync();
		expect(host.querySelectorAll('.lp-w100-row')).toHaveLength(100);
		expect(onDate).toHaveBeenLastCalledWith(TODAY, 'year', null, true, null, { kind: null, path: null });
		const seg = () => host.querySelector('.lp-seg')!.querySelectorAll('span');
		expect(seg().filter((el) => el.className.includes('is-active')).map((el) => el.textContent)).toEqual(['年']);
		host.querySelector('[aria-label="更多"]')!.click();
		expect(Menu.latest.items[0]!.checked).toBe(true);
		// Todo 打开时点「项目」：换成项目的 Todo，不离开 Todo
		seg()[4]!.click();
		bundle.flushSync();
		expect(onDate).toHaveBeenLastCalledWith(TODAY, 'projects', null, true, null, { kind: null, path: null });
		expect(host.querySelector('.lp-tdo-main')).toBeTruthy();
		host.querySelector('.lp-seg')!.querySelectorAll('span')[3]!.click();
		bundle.flushSync();
		expect(onDate).toHaveBeenLastCalledWith(TODAY, 'five', null, false, null, { kind: null, path: null });
		expect(host.querySelector('.lp-tdo')).toBeNull();

		// 5. PlannerView 右侧浮动月份签在年视图下不高亮任何单月，点击跳对应月视图
		const realView = new PlannerView({ getRoot: () => null } as never, f.plugin);
		(realView as unknown as { app: unknown }).app = f.app;
		Object.assign(f.rawApp.workspace, {
			containerEl: new obsidianMock.MockElement('div'),
			rootSplit: {},
			requestSaveLayout: vi.fn(),
		});
		realView.date = '2026-08-19';
		realView.mode = 'year';
		const setDateSpy = vi.fn();
		Object.assign(realView, { component: { setDate: setDateSpy, show: vi.fn() } });
		(realView as unknown as { buildTabs: () => void }).buildTabs();
		const tabsEl = (realView as unknown as { tabs: obsidianMock.MockElement }).tabs;
		const tabSpans = tabsEl.querySelectorAll('span');
		// 书口签：Todo → 1–12 月 → 书影音（#189）
		expect(tabSpans.map((s) => s.textContent)).toEqual(['Todo', ...Array.from({ length: 12 }, (_, i) => String(i + 1)), '书影音']);
		expect(tabSpans.filter((s) => s.className.includes('is-active'))).toHaveLength(0);
		tabSpans[5]!.dispatch('click');
		expect(setDateSpy).toHaveBeenCalledWith('2026-05-01', 'month');
		tabSpans[0]!.dispatch('click');
		expect(realView.getState()).toMatchObject({ mode: 'year', todo: true });
		expect(realView.getExportContext().scope).toEqual({ kind: 'my100', date: '2026-08-19' });
		const selected = tabsEl.querySelectorAll('span').filter((el) => el.className.includes('is-active'));
		expect(selected.map((el) => el.textContent)).toEqual(['Todo']);
		selected[0]!.dispatch('click');
		expect(realView.getState().todo).toBeUndefined();
		await realView.setState({ mode: 'projects', todo: true }, {} as never);
		expect(realView.getState()).toMatchObject({ mode: 'projects', todo: true });
		await realView.setState({ mode: 'five' }, {} as never);
		expect(realView.getState().todo).toBeUndefined();

		// 6. 英文模式：窄屏菜单、更多菜单及整页渲染 0 中文字符泄漏
		setLang('en');
		bundle.setLang('en');
		const enHost = dom.doc.createElement('div');
		dom.doc.body.appendChild(enHost);
		const enMounted = bundle.mountPlanner(enHost, {
			plugin: f.plugin,
			view: viewStub,
			initial: TODAY,
			initialMode: 'year',
			onDate: vi.fn(),
		});
		bundle.flushSync();
		await flushAsync();
		bundle.flushSync();
		// 移除用户笔记数据名「夏季冲刺」后校验所有界面文字、tooltip、aria 零中文
		const enRendered = enHost.innerHTML.replaceAll('夏季冲刺', 'Summer Sprint');
		expect(enRendered).not.toMatch(CJK);
		enHost.querySelector('button.lp-seg-menu')!.click();
		expect(Menu.latest.items.map((i) => i.title)).toEqual(['Week', 'Month', 'Year', '5 Years', 'Projects']);
		expect(enHost.querySelector('.lp-seg')!.querySelectorAll('span').map((el) => el.textContent)).toEqual(['Week', 'Month', 'Year', '5 Years', 'Projects']);
		enHost.querySelector('[aria-label="More"]')!.click();
		expect(Menu.latest.items.map((i) => i.title)).toEqual(['Todo', 'Stickers', 'Media', 'Export…', 'Tour', 'Planner settings']);

		await enMounted.destroy();
		await mounted.destroy();
	});

	it('从项目详情切到已关闭的旅行时回到周，再切书影音，不带项目面包屑', async () => {
		const f = await setupVault({ 'Alpha.md': '---\ntype: project\n---' });
		// 空书架：书影音只看顶栏
		(f.plugin as unknown as Record<string, unknown>).media = { list: () => [], entries: () => [], byPath: () => undefined, coverSrc: () => '', finishedOn: () => [] };
		const dom = installMiniDom();
		// 项目详情、旅行的图表按容器宽度排版；这里只看顶栏，给一个什么也不做的 ResizeObserver
		const NoResize = class { observe() {} unobserve() {} disconnect() {} };
		vi.stubGlobal('ResizeObserver', NoResize);
		vi.stubGlobal('Path2D', class { addPath() {} moveTo() {} lineTo() {} closePath() {} });
		(globalThis.window as unknown as Record<string, unknown>).ResizeObserver = NoResize;
		const docStub = dom.doc as unknown as Record<string, unknown>;
		docStub.fonts ??= { addEventListener() {}, removeEventListener() {} };
		docStub.createRange ??= () => ({ selectNodeContents() {}, getBoundingClientRect: () => ({ width: 0 }) });
		// 旅行地图拿不到画布时按「全是海」处理，顶栏照常画
		const createElement = dom.doc.createElement.bind(dom.doc);
		docStub.createElement = (tag: string) => Object.assign(createElement(tag), tag === 'canvas' ? { getContext: () => null } : {});
		const bundle = await loadClientBundle();
		bundle.setLang('zh');
		const host = dom.doc.createElement('div');
		dom.doc.body.appendChild(host);
		const viewStub = { contentEl: { ownerDocument: dom.doc } } as unknown as PlannerView;
		const mounted = bundle.mountPlanner(host, {
			plugin: f.plugin, view: viewStub, initial: TODAY, initialMode: 'projects', initialProject: 'Alpha.md', onDate: vi.fn(),
		});
		const title = () => host.querySelector('.lp-top')!.querySelector('.lp-top-title')!;
		try {
			bundle.flushSync();
			expect(title().className).toContain('lp-crumb');
			expect(title().textContent).toContain('所有项目');
			const show = mounted.instance.show as (o: Record<string, unknown>) => void;
			for (const mode of ['travel', 'media'] as const) {
				show({ mode });
				bundle.flushSync();
				expect(title().className, mode).not.toContain('lp-crumb');
				if (mode === 'media') expect(title().textContent.trim()).toBe('书影音');
				else expect(host.textContent).not.toContain('旅行');
				expect(host.querySelector('.lp-top')!.textContent, mode).not.toContain('所有项目');
				expect(host.querySelector('.lp-top')!.textContent, mode).not.toContain('Alpha');
			}
		} finally { await mounted.destroy(); docStub.createElement = createElement; }
	});

	it('年页使用容器宽度排月，导出固定三列，顶栏继续使用原窄屏菜单', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).toMatch(/@container\s*\(max-width:\s*61em\)[^{]*\{[^}]*\.lp-seg\s*\{\s*display:\s*none;/);
		expect(css).toMatch(/@container lp-year [^{]+\{\s*\.lp-yr-months \{ grid-template-columns: repeat\(2,/);
		expect(css).toMatch(/@container lp-year [^{]+\{\s*\.lp-yr-months \{ grid-template-columns: minmax\(0, 1fr\)/);
		expect(css).toContain('.lp-export-stage .lp-yr-months { grid-template-columns: repeat(3, minmax(0, 1fr));');
	});
});
