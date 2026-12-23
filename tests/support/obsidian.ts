// 仅模拟 Obsidian 文件与元数据边界；路径、解析、写回、回滚仍执行生产代码。
import momentLib from 'moment';
import type { App, CachedMetadata } from 'obsidian';
import { vi } from 'vitest';
import { createRequire } from 'node:module';

// 与宿主相同的 YAML 边界，复用 ESLint 已安装的 js-yaml；不加入运行时依赖。
export const parseYaml = (text: string): unknown => {
	const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string, options: { schema: unknown }) => unknown; JSON_SCHEMA: unknown };
	return yaml.load(text, { schema: yaml.JSON_SCHEMA });
};

export const moment = momentLib;
export const normalizePath = (path: string) => path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
export const debounce = (fn: () => void) => {
	let timer: ReturnType<typeof setTimeout>;
	return () => { clearTimeout(timer); timer = setTimeout(fn, 120); };
};
export const getLanguage = vi.fn(() => 'zh');
export const setTooltip = vi.fn();
export const Platform = { isMobile: false };
export const Keymap = {
	isModEvent: (e?: { metaKey?: boolean; ctrlKey?: boolean } | null): boolean => Boolean(e?.metaKey || e?.ctrlKey),
};

export class TFile {
	stat = { mtime: Date.now(), ctime: Date.now(), size: 0 };
	basename: string;
	extension: string;
	constructor(public path: string) {
		this.basename = path.split('/').pop()!.replace(/\.md$/, '');
		this.extension = path.split('.').pop()!;
	}
}
export class TFolder {
	children: (TFile | TFolder)[] = [];
	constructor(public path: string) {}
}
export class Events {
	private listeners = new Map<string, (() => void)[]>();
	on(name: string, fn: () => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); return { name, fn }; }
	trigger(name: string, ...args: unknown[]) { for (const fn of this.listeners.get(name) ?? []) Reflect.apply(fn, undefined, args); }
	offref(ref: { name: string; fn: () => void }) { this.listeners.set(ref.name, (this.listeners.get(ref.name) ?? []).filter((f) => f !== ref.fn)); }
}
export class Plugin {
	addChild = vi.fn((child: Plugin) => child);
	removeChild = vi.fn();
	registerEvent = vi.fn();
	registerDomEvent = vi.fn();
	registerView = vi.fn();
	registerHoverLinkSource = vi.fn();
	registerEditorSuggest = vi.fn();
	addSettingTab = vi.fn();
	addRibbonIcon = vi.fn();
	addCommand = vi.fn((command) => command);
	registerInterval = vi.fn();
	data: Record<string, unknown> | null = null;
	saveData = vi.fn(async (value: Record<string, unknown>) => { this.data = structuredClone(value); });
	loadData = vi.fn(async () => this.data);
	constructor(public app: App) {}
}
export class PluginSettingTab {
	updates = 0;
	constructor(public app: App) {}
	update() { this.updates++; }
}
export class AbstractInputSuggest {}
export class EditorSuggest<_T> {
	limit = 100;
	context: unknown = null;
	constructor(public app: App) {}
	close(): void {}
}
export class ItemView {
	contentEl = new MockElement('div');
	constructor(public leaf?: unknown) {}
	async setState(_state: unknown, _result: unknown): Promise<void> {}
	onPaneMenu(_menu: unknown, _source: string) {}
}

export class MockElement {
	className = '';
	textContent = '';
	innerHTML = '';
	title = '';
	placeholder = '';
	value = '';
	type = '';
	checked = false;
	disabled = false;
	hidden = false;
	click?: () => void | Promise<void>;
	change?: (value: string) => void;
	flip?: (value: boolean) => void;
	attrs: Record<string, string> = {};
	children: MockElement[] = [];
	private events = new Map<string, ((...args: unknown[]) => void)[]>();
	ownerDocument: { body: MockElement; createElement: (tag: string) => MockElement; addEventListener: () => void; removeEventListener: () => void };

	constructor(public tag = 'div', doc?: MockElement['ownerDocument']) {
		this.ownerDocument = doc ?? {
			body: this,
			createElement: (t: string) => new MockElement(t, this.ownerDocument),
			addEventListener: () => {},
			removeEventListener: () => {},
		};
	}

	appendChild<T extends MockElement>(child: T): T {
		this.children.push(child);
		return child;
	}
	createEl(tag: string, opts?: { cls?: string; text?: string; type?: string; placeholder?: string }): MockElement {
		const el = new MockElement(tag, this.ownerDocument);
		if (opts?.cls) el.className = opts.cls;
		if (opts?.text !== undefined) el.textContent = opts.text;
		if (opts?.type) el.type = opts.type;
		if (opts?.placeholder) el.placeholder = opts.placeholder;
		return this.appendChild(el);
	}
	createDiv(opts?: { cls?: string; text?: string }): MockElement { return this.createEl('div', opts); }
	createSpan(opts?: { cls?: string; text?: string }): MockElement { return this.createEl('span', opts); }
	setText(text: string): this { this.textContent = text; return this; }
	setAttr(key: string, val: string): this { return this.setAttribute(key, val); }
	setAttribute(key: string, val: string): this {
		this.attrs[key] = val;
		if (key === 'title') this.title = val;
		if (key === 'placeholder') this.placeholder = val;
		if (key === 'value') this.value = val;
		if (key === 'type') this.type = val;
		return this;
	}
	getAttribute(key: string): string | null { return this.attrs[key] ?? null; }
	addClass(...cls: string[]): this {
		this.className = [this.className, ...cls].filter(Boolean).join(' ');
		return this;
	}
	hide(): void { this.hidden = true; }
	show(): void { this.hidden = false; }
	toggle(show: boolean): void { this.hidden = !show; }
	empty(): void { this.children = []; this.textContent = ''; this.innerHTML = ''; }
	remove(): void {}
	focus(): void {}
	addEventListener(type?: string, fn?: (...args: unknown[]) => void): void {
		if (!type || !fn) return;
		this.events.set(type, [...(this.events.get(type) ?? []), fn]);
	}
	removeEventListener(type?: string, fn?: (...args: unknown[]) => void): void {
		if (!type || !fn) return;
		this.events.set(type, (this.events.get(type) ?? []).filter((f) => f !== fn));
	}
	dispatch(type: string, ...args: unknown[]): void {
		for (const fn of this.events.get(type) ?? []) fn(...args);
	}
	querySelector(selector: string): MockElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	querySelectorAll(selector: string): MockElement[] {
		const out: MockElement[] = [];
		const matches = (el: MockElement) => selector.startsWith('.')
			? el.className.split(/\s+/).includes(selector.slice(1))
			: el.tag === selector;
		for (const child of this.children) {
			if (matches(child)) out.push(child);
			out.push(...child.querySelectorAll(selector));
		}
		return out;
	}
}

/** 原生提示：记下每条消息，测试按 Notice.messages 断言。 */
export class Notice {
	static messages: string[] = [];
	constructor(public message: string) { Notice.messages.push(message); }
}

export class Modal {
	// Obsidian 1.15 exposes the owning document through a read-only getter.
	get doc(): Document { return activeDocument; }
	titleEl = new MockElement('div');
	contentEl = new MockElement('div');
	modalEl = new MockElement('div');
	constructor(public app: App) {
		this.modalEl.appendChild(this.titleEl);
		this.modalEl.appendChild(this.contentEl);
	}
	setTitle(title: string): this { this.titleEl.setText(title); return this; }
	open(): void { this.onOpen(); }
	close(): void { this.onClose(); }
	onOpen(): void {}
	onClose(): void {}
}
export class FuzzySuggestModal<_T> { constructor(public app: App) {} }
export class SuggestModal<_T> {
	placeholder = '';
	emptyStateText = '';
	constructor(public app: App) {}
	setPlaceholder(text: string): void { this.placeholder = text; }
	open(): void {}
}
export class Setting {
	settingEl: MockElement;
	infoEl: MockElement;
	nameEl: MockElement;
	descEl: MockElement;
	controlEl: MockElement;
	constructor(containerEl?: MockElement) {
		const root = containerEl instanceof MockElement ? containerEl : new MockElement('div');
		this.settingEl = root.createDiv({ cls: 'setting-item' });
		this.infoEl = this.settingEl.createDiv({ cls: 'setting-item-info' });
		this.nameEl = this.infoEl.createDiv({ cls: 'setting-item-name' });
		this.descEl = this.infoEl.createDiv({ cls: 'setting-item-description' });
		this.controlEl = this.settingEl.createDiv({ cls: 'setting-item-control' });
	}
	setName(name: string): this { this.nameEl.setText(name); return this; }
	setDesc(desc: string): this { this.descEl.setText(desc); return this; }
	setTooltip(tip: string): this { this.settingEl.setAttribute('title', tip); return this; }
	addText(cb: (tx: {
		inputEl: MockElement;
		setPlaceholder: (p: string) => unknown;
		setValue: (v: string) => unknown;
		setDisabled: (d: boolean) => unknown;
		onChange: (fn: (v: string) => void) => unknown;
	}) => void): this {
		const inputEl = this.controlEl.createEl('input', { type: 'text' });
		const api = {
			inputEl,
			setPlaceholder: (p: string) => { inputEl.placeholder = p; inputEl.attrs.placeholder = p; return api; },
			setValue: (v: string) => { inputEl.value = v; return api; },
			setDisabled: (d: boolean) => { inputEl.disabled = d; return api; },
			onChange: (fn: (v: string) => void) => {
				inputEl.change = (v: string) => { inputEl.value = v; fn(v); };
				return api;
			},
		};
		cb(api);
		return this;
	}
	addDropdown(cb: (dd: {
		selectEl: MockElement;
		addOption: (value: string, display: string) => unknown;
		setValue: (v: string) => unknown;
		onChange: (fn: (v: string) => void) => unknown;
	}) => void): this {
		const selectEl = this.controlEl.createEl('select', { cls: 'dropdown' });
		const api = {
			selectEl,
			addOption: (value: string, display: string) => {
				const opt = selectEl.createEl('option', { text: display });
				opt.value = value;
				opt.attrs.value = value;
				return api;
			},
			setValue: (v: string) => { selectEl.value = v; return api; },
			onChange: (fn: (v: string) => void) => {
				selectEl.change = (v: string) => { selectEl.value = v; fn(v); };
				return api;
			},
		};
		cb(api);
		return this;
	}
	addToggle(cb: (tg: {
		toggleEl: MockElement;
		setValue: (v: boolean) => unknown;
		setTooltip: (t: string) => unknown;
		onChange: (fn: (v: boolean) => void) => unknown;
	}) => void): this {
		const toggleEl = this.controlEl.createDiv({ cls: 'checkbox-container' });
		const api = {
			toggleEl,
			setValue: (v: boolean) => { toggleEl.checked = v; return api; },
			setTooltip: (t: string) => { toggleEl.setAttribute('title', t); return api; },
			onChange: (fn: (v: boolean) => void) => {
				toggleEl.flip = (v: boolean) => { toggleEl.checked = v; fn(v); };
				return api;
			},
		};
		cb(api);
		return this;
	}
	addButton(cb: (btn: {
		buttonEl: MockElement;
		setDisabled: (disabled: boolean) => unknown;
		setButtonText: (t: string) => unknown;
		setTooltip: (t: string) => unknown;
		setCta: () => unknown;
		setWarning: () => unknown;
		setDestructive: () => unknown;
		onClick: (fn: () => void) => unknown;
	}) => void): this {
		const buttonEl = this.controlEl.createEl('button');
		const api = {
			buttonEl,
			setDisabled: (disabled: boolean) => { buttonEl.disabled = disabled; return api; },
			setButtonText: (t: string) => { buttonEl.setText(t); return api; },
			setTooltip: (t: string) => { buttonEl.setAttribute('title', t); return api; },
			setCta: () => { buttonEl.addClass('mod-cta'); return api; },
			setWarning: () => { buttonEl.addClass('mod-warning'); return api; },
			setDestructive: () => { buttonEl.addClass('mod-destructive'); return api; },
			onClick: (fn: () => void) => { buttonEl.click = fn; return api; },
		};
		cb(api);
		return this;
	}
}
export const setIcon = () => {};

class MenuItem {
	title = '';
	titleFragment?: DocumentFragment;
	click?: () => void;
	setTitle(title: string | DocumentFragment) {
		if (typeof title === 'string') {
			this.title = title;
			this.titleFragment = undefined;
		} else {
			this.titleFragment = title;
			this.title = title.textContent ?? '';
		}
		return this;
	}
	disabled = false;
	setDisabled(value: boolean) { this.disabled = value; return this; }
	checked = false;
	setChecked(value: boolean) { this.checked = value; return this; }
	setSection(_section: string) { return this; }
	icon?: string;
	setIcon(icon: string) { this.icon = icon; return this; }
	setWarning() { return this; }
	onClick(fn: () => void) { this.click = fn; return this; }
}
export class Menu {
	static latest: Menu;
	onHide(fn: () => void) { this.hide = fn; }
	hide = () => {};
	items: MenuItem[] = [];
	constructor() { Menu.latest = this; }
	addItem(fn: (item: MenuItem) => void) { const item = new MenuItem(); fn(item); this.items.push(item); return this; }
	addSeparator() { return this; }
	showAtMouseEvent() {}
	showAtPosition() {}
}

export function getFrontMatterInfo(content: string) {
	const match = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(content);
	if (!match || match.index !== 0) return { exists: false, from: 0, to: 0, frontmatter: '', contentStart: 0 };
	const from = match[1]!.length, frontmatter = match[2]!;
	return { exists: true, from, to: from + frontmatter.length, frontmatter, contentStart: match[0].length };
}

function frontmatter(content: string): Record<string, unknown> {
	return (parseYaml(getFrontMatterInfo(content).frontmatter) ?? {}) as Record<string, unknown>;
}

export function vaultHarness() {
	const entries = new Map<string, TFile | TFolder>([['', new TFolder('')]]);
	const contents = new Map<string, string>();
	function folder(path: string): TFolder {
		const existing = entries.get(path);
		if (existing instanceof TFolder) return existing;
		const dir = new TFolder(path);
		entries.set(path, dir);
		folder(path.split('/').slice(0, -1).join('/')).children.push(dir);
		return dir;
	}
	function add(path: string, content: string): TFile {
		if (entries.has(path)) throw new Error(`File exists: ${path}`);
		const file = new TFile(path);
		entries.set(path, file);
		contents.set(path, content);
		folder(path.split('/').slice(0, -1).join('/')).children.push(file);
		return file;
	}
	const core: { enabled: boolean; instance?: { options: { folder?: string; format?: string; template?: string } } } = { enabled: false };
	const layoutCallbacks: (() => void | Promise<void>)[] = [];
	const cachedRead = vi.fn(async (file: TFile) => contents.get(file.path)!);
	const cache = (file: TFile): CachedMetadata => ({
		frontmatter: frontmatter(contents.get(file.path) ?? ''),
		listItems: (contents.get(file.path) ?? '').split('\n').flatMap((line, i) => {
			const task = /^\s*[-*+] \[(.)\]/.exec(line)?.[1];
			return task === undefined ? [] : [{ task, parent: -1, position: { start: { line: i, col: 0, offset: 0 }, end: { line: i, col: line.length, offset: 0 } } }];
		}),
	});
	const fileToLinktext = vi.fn((file: TFile, _source: string, _omit: boolean) => file.path.replace(/\.md$/, ''));
	const openFile = vi.fn(async (_file: unknown) => {});
	const getLeaf = vi.fn((_newLeaf?: boolean) => ({ openFile }));
	const plugins = vi.fn((_id: string): { settings: Record<string, unknown> } | null => null);
	const renameFile = vi.fn(async (entry: TFile | TFolder, to: string) => {
		const from = entry.path;
		const parent = (path: string) => entries.get(path.split('/').slice(0, -1).join('/'));
		const before = parent(from), after = parent(to);
		if (entries.get(from) !== entry || entries.has(to) || !(before instanceof TFolder) || !(after instanceof TFolder)) {
			throw new Error(`Invalid move: ${from} → ${to}`);
		}
		before.children = before.children.filter((child) => child !== entry);
		after.children.push(entry);
		for (const [old, item] of [...entries]) {
			if (old !== from && !old.startsWith(from + '/')) continue;
			entries.delete(old);
			item.path = to + old.slice(from.length);
			entries.set(item.path, item);
			if (item instanceof TFile) {
				item.basename = item.path.split('/').pop()!.replace(/\.[^.]+$/, '');
				contents.set(item.path, contents.get(old)!);
				contents.delete(old);
			}
		}
	});
	const rawApp = {
		internalPlugins: { getPluginById: () => core }, plugins: { getPlugin: plugins },
		metadataCache: { getFileCache: cache, fileToLinktext, on: vi.fn() },
		workspace: { on: vi.fn(), onLayoutReady: (cb: () => void | Promise<void>) => layoutCallbacks.push(cb), iterateAllLeaves: () => {}, getLeaf },
		vault: {
			on: vi.fn(),
			getRoot: () => entries.get(''), getAbstractFileByPath: (path: string) => entries.get(path) ?? null,
			getMarkdownFiles: () => [...entries.values()].filter((f) => f instanceof TFile),
			cachedRead, read: async (file: TFile) => contents.get(file.path)!,
			createFolder: async (path: string) => folder(path), create: async (path: string, content: string) => add(path, content),
			process: async (file: TFile, fn: (content: string) => string) => { contents.set(file.path, fn(contents.get(file.path)!)); },
		},
		fileManager: {
			renameFile,
			processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
				const content = contents.get(file.path)!;
				const fm = frontmatter(content);
				fn(fm);
				const body = content.startsWith('---\n') ? content.slice(content.indexOf('\n---', 4) + 5) : content;
				contents.set(file.path, ['---', ...Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`), '---', body].join('\n'));
			},
			trashFile: async (file: TFile) => {
				const dir = entries.get(file.path.split('/').slice(0, -1).join('/'));
				if (dir instanceof TFolder) dir.children = dir.children.filter((entry) => entry !== file);
				entries.delete(file.path);
				contents.delete(file.path);
			},
		},
	};
	return { app: rawApp as unknown as App, rawApp, add, contents, core, cachedRead, cache, fileToLinktext, openFile, getLeaf, plugins, layoutCallbacks };
}
