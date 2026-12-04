// 仅模拟 Obsidian 文件与元数据边界；路径、解析、写回、回滚仍执行生产代码。
import momentLib from 'moment';
import type { App, CachedMetadata } from 'obsidian';
import { vi } from 'vitest';

export const moment = momentLib;
export const normalizePath = (path: string) => path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
export const debounce = (fn: () => void) => {
	let timer: ReturnType<typeof setTimeout>;
	return () => { clearTimeout(timer); timer = setTimeout(fn, 120); };
};
export const getLanguage = vi.fn(() => 'zh');
export const Platform = { isMobile: false };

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
	trigger(name: string) { for (const fn of this.listeners.get(name) ?? []) fn(); }
	offref(ref: { name: string; fn: () => void }) { this.listeners.set(ref.name, (this.listeners.get(ref.name) ?? []).filter((f) => f !== ref.fn)); }
}
export class Plugin {
	registerEvent = vi.fn();
	registerView = vi.fn();
	registerHoverLinkSource = vi.fn();
	addSettingTab = vi.fn();
	addRibbonIcon = vi.fn();
	addCommand = vi.fn();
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
export class Modal {}
export class FuzzySuggestModal<_T> { constructor(public app: App) {} }
export class SuggestModal<_T> { emptyStateText = ''; constructor(public app: App) {} setPlaceholder(_text: string) {} open() {} }
export class Setting {}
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
	checked = false;
	setChecked(value: boolean) { this.checked = value; return this; }
	setIcon() { return this; }
	setWarning() { return this; }
	onClick(fn: () => void) { this.click = fn; return this; }
}
export class Menu {
	static latest: Menu;
	items: MenuItem[] = [];
	constructor() { Menu.latest = this; }
	addItem(fn: (item: MenuItem) => void) { const item = new MenuItem(); fn(item); this.items.push(item); return this; }
	addSeparator() { return this; }
	showAtMouseEvent() {}
	showAtPosition() {}
}

function frontmatter(content: string): Record<string, unknown> {
	if (!content.startsWith('---\n')) return {};
	const end = content.indexOf('\n---', 4);
	const fm: Record<string, unknown> = {};
	for (const line of content.slice(4, end).split('\n')) {
		const match = /^([^:]+):\s*(.*)$/.exec(line);
		if (!match) continue;
		const [, key, raw = ''] = match;
		try { fm[key!] = JSON.parse(raw); } catch { fm[key!] = raw; }
	}
	return fm;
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
	const plugins = vi.fn((_id: string): { settings: Record<string, unknown> } | null => null);
	const rawApp = {
		internalPlugins: { getPluginById: () => core }, plugins: { getPlugin: plugins },
		metadataCache: { getFileCache: cache, fileToLinktext, on: vi.fn() },
		workspace: { on: vi.fn(), onLayoutReady: (cb: () => void | Promise<void>) => layoutCallbacks.push(cb), iterateAllLeaves: () => {}, getLeaf: () => ({ openFile }) },
		vault: {
			on: vi.fn(),
			getRoot: () => entries.get(''), getAbstractFileByPath: (path: string) => entries.get(path) ?? null,
			getMarkdownFiles: () => [...entries.values()].filter((f) => f instanceof TFile),
			cachedRead, read: async (file: TFile) => contents.get(file.path)!,
			createFolder: async (path: string) => folder(path), create: async (path: string, content: string) => add(path, content),
			process: async (file: TFile, fn: (content: string) => string) => { contents.set(file.path, fn(contents.get(file.path)!)); },
		},
		fileManager: {
			processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
				const content = contents.get(file.path)!;
				const fm = frontmatter(content);
				fn(fm);
				const body = content.startsWith('---\n') ? content.slice(content.indexOf('\n---', 4) + 5) : content;
				contents.set(file.path, ['---', ...Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`), '---', body].join('\n'));
			},
			trashFile: async (file: TFile) => { entries.delete(file.path); contents.delete(file.path); },
		},
	};
	return { app: rawApp as unknown as App, rawApp, add, contents, core, cachedRead, cache, fileToLinktext, openFile, plugins, layoutCallbacks };
}
