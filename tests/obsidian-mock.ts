// 数据层测试的内存库。只实现本次使用的宿主接口，不接触磁盘或用户库。
import { vi } from 'vitest';
import type { App } from 'obsidian';
import moment from 'moment';
export { moment };
export { getFrontMatterInfo, parseYaml } from './support/obsidian';

export class TFile {
	stat = { mtime: Date.now(), ctime: Date.now(), size: 0 };
	basename: string;
	extension: string;
	constructor(public path: string) {
		const name = path.split('/').pop()!;
		this.basename = name.replace(/\.[^.]+$/, '');
		this.extension = name.split('.').pop()!;
	}
}
export class TFolder {
	children: (TFile | TFolder)[] = [];
	constructor(public path: string) {}
}
export class Events {
	private listeners = new Map<string, (() => void)[]>();
	on(name: string, fn: () => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); return { name, fn }; }
	trigger = vi.fn((name: string) => { for (const fn of this.listeners.get(name) ?? []) fn(); });
}
export class FuzzySuggestModal {}
export class AbstractInputSuggest {}
export class SuggestModal {}
export class Modal {}
export class Menu {}
export class Setting {}
export const setIcon = vi.fn();
export const normalizePath = (path: string) => path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
export const debounce = (fn: () => void) => {
	let timer: ReturnType<typeof setTimeout>;
	return () => { clearTimeout(timer); timer = setTimeout(fn, 120); };
};

function frontmatter(content: string): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(content);
	for (const line of match?.[1]?.split('\n') ?? []) {
		const m = /^([^:]+):\s*(.*)$/.exec(line);
		if (!m) continue;
		try { out[m[1]!] = JSON.parse(m[2]!) as unknown; }
		catch { out[m[1]!] = m[2]; }
	}
	return out;
}

export function memoryApp(initial: Record<string, string>) {
	const contents = new Map(Object.entries(initial));
	const files = new Map<string, TFile | TFolder>();
	const addFile = (path: string) => {
		const f = new TFile(path);
		files.set(path, f);
		const segments = path.split('/');
		segments.pop();
		let parent = '';
		for (const part of segments) {
			parent = parent ? `${parent}/${part}` : part;
			if (!files.has(parent)) files.set(parent, new TFolder(parent));
		}
		const folder = files.get(segments.join('/'));
		if (folder instanceof TFolder) folder.children.push(f);
		return f;
	};
	for (const path of contents.keys()) addFile(path);
	const getFileCache = vi.fn((file: TFile) => ({
		frontmatter: frontmatter(contents.get(file.path) ?? ''),
		listItems: [...(contents.get(file.path) ?? '').matchAll(/^\s*- \[(.)\]/gm)].map((m) => ({ task: m[1] })),
	}));
	const read = vi.fn((file: TFile) => Promise.resolve(contents.get(file.path)!));
	const cachedRead = vi.fn((file: TFile) => Promise.resolve(contents.get(file.path)!));
	const process = vi.fn((file: TFile, fn: (content: string) => string) => {
		contents.set(file.path, fn(contents.get(file.path)!));
		return Promise.resolve();
	});
	const processFrontMatter = vi.fn((file: TFile, fn: (fm: Record<string, unknown>) => void) => {
		const content = contents.get(file.path)!;
		const fm = frontmatter(content);
		fn(fm);
		const body = content.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '');
		contents.set(file.path, `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n${body}`);
		return Promise.resolve();
	});
	const host = {
		internalPlugins: { getPluginById: () => ({ enabled: true, instance: { options: { folder: '', format: 'YYYY-MM-DD', template: '' } } }) },
		vault: {
			getMarkdownFiles: () => [...files.values()].filter((f) => f instanceof TFile && f.extension === 'md'),
			getAbstractFileByPath: (path: string) => files.get(path) ?? null,
			read, cachedRead, process,
			create: vi.fn((path: string, content: string) => { contents.set(path, content); return Promise.resolve(addFile(path)); }),
			createFolder: vi.fn(() => Promise.resolve()),
		},
		metadataCache: { getFileCache },
		fileManager: {
			processFrontMatter,
			trashFile: vi.fn((file: TFile) => { contents.delete(file.path); files.delete(file.path); return Promise.resolve(); }),
		},
	};
	return { app: host as unknown as App, host, contents, files };
}
