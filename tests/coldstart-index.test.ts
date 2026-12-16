// 冷启动：Obsidian 关着时外部新增、改过的笔记，启动后元数据缓存补算完，项目页和各视图要自己跟上。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CachedMetadata, PluginManifest } from 'obsidian';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/views/TodayView', () => ({ TODAY_VIEW: 'today', TodayView: class {} }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: {} }));
vi.mock('../src/data/toast', () => ({ hideToast: vi.fn(), showToast: vi.fn() }));

import LexDaysPlugin from '../src/main';
import { TaskIndex } from '../src/data/index';
import { projectsOverview } from '../src/stores/projects';
import { SETTINGS_VERSION } from '../src/settings/defaults';
import { getLanguage, Plugin, type TFile, vaultHarness } from './support/obsidian';
import { setLang } from '../src/i18n';

const OLD = '项目/老项目.md';
const NEW = '项目/周末徒步小程序.md';
const NEW_WITH_TASKS = '项目/带待办的新项目.md';
const DAILY = '2026-12-14.md';
const INBOX = 'LexDays Inbox.md';

type Handler = (...args: unknown[]) => void;

/** 元数据缓存：pending 里的笔记还没算好（getFileCache 为 null），stale 里的还是关闭前的旧缓存。 */
function setup() {
	const h = vaultHarness();
	h.add(OLD, '---\ntype: 项目\n---\n');
	h.add(DAILY, '');
	h.add(INBOX, '');
	const pending = new Set<string>();
	const stale = new Map<string, CachedMetadata>();
	const handlers = new Map<string, Handler[]>();
	const meta = h.rawApp.metadataCache as unknown as Record<string, unknown>;
	meta.getFileCache = (file: TFile) => (pending.has(file.path) ? null : stale.get(file.path) ?? h.cache(file));
	meta.on = vi.fn((name: string, fn: Handler) => { handlers.set(name, [...(handlers.get(name) ?? []), fn]); return { name, fn }; });
	meta.offref = vi.fn((ref: { name: string; fn: Handler }) => { handlers.set(ref.name, (handlers.get(ref.name) ?? []).filter((f) => f !== ref.fn)); });
	const fire = (name: string, ...args: unknown[]) => { for (const fn of handlers.get(name) ?? []) fn(...args); };
	/** 元数据缓存算好了这一篇：和 Obsidian 一样先更新缓存，再发 changed。 */
	const computed = (path: string) => {
		pending.delete(path); stale.delete(path);
		const file = h.rawApp.vault.getAbstractFileByPath(path) as TFile;
		fire('changed', file, h.contents.get(path)!, h.cache(file));
	};
	vi.stubGlobal('window', { setInterval: vi.fn(() => 1) });
	const plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
	(plugin as unknown as Plugin).data = { version: SETTINGS_VERSION, dailyMode: 'independent', dailyFolder: '', dailyFormat: 'YYYY-MM-DD', tourSeen: true };
	vi.spyOn(plugin, 'openToday').mockResolvedValue();
	vi.spyOn(plugin, 'openPlanner').mockResolvedValue();
	return { ...h, plugin, pending, stale, fire, computed, handlers };
}

async function start(f: ReturnType<typeof setup>) {
	await f.plugin.onload();
	for (const cb of f.layoutCallbacks) await cb();
	await new Promise((r) => setTimeout(r, 0));
}

const names = (f: ReturnType<typeof setup>) => f.plugin.projects.list().map((p) => p.path).sort();

beforeEach(() => { vi.restoreAllMocks(); getLanguage.mockReturnValue('zh'); setLang('zh'); vi.stubGlobal('activeDocument', {}); });

describe('冷启动：关闭期间外部新增的笔记', () => {
	it('元数据缓存在启动建索引期间补算完：changed 不漏，项目页出现新项目，且只全库重建一次', async () => {
		const f = setup();
		f.add(NEW, '---\ntype: 项目\nlexdays-category: 个人\n---\n\n周末去爬山。\n');
		f.add(NEW_WITH_TASKS, '---\ntype: 项目\n---\n## 里程碑\n- [ ] 上线 📅 2026-12-20\n');
		for (const p of [NEW, NEW_WITH_TASKS]) f.pending.add(p);
		// 日记、收集箱是关闭前的旧缓存（那时还没有待办），外部写进了待办
		f.contents.set(DAILY, '## 待办\n- [ ] 外部写进日记的待办\n');
		f.contents.set(INBOX, '- [ ] 外部写进收集箱的待办\n');
		f.stale.set(DAILY, { frontmatter: {} } as CachedMetadata);
		f.stale.set(INBOX, { frontmatter: {} } as CachedMetadata);
		const rebuild = vi.spyOn(TaskIndex.prototype as unknown as { rebuild: () => Promise<void> }, 'rebuild');
		const refresh = vi.spyOn(f.plugin, 'refresh');
		// 布局恢复时视图先按半成品缓存建了一次项目名录
		await f.plugin.onload();
		expect(names(f)).toEqual([OLD]);
		// 建索引读正文的同时，元数据缓存把这几篇补算完
		let once = true;
		f.cachedRead.mockImplementation(async (file: TFile) => {
			if (once) { once = false; for (const p of [NEW, NEW_WITH_TASKS, DAILY, INBOX]) f.computed(p); }
			return f.contents.get(file.path)!;
		});
		for (const cb of f.layoutCallbacks) await cb();
		await new Promise((r) => setTimeout(r, 0));

		expect(names(f)).toEqual([NEW_WITH_TASKS, NEW, OLD].sort());
		const overview = projectsOverview(f.plugin, '2026-12-14');
		expect(overview.active.map((s) => s.project.path)).toContain(NEW);
		expect(f.plugin.index.projectGoal(NEW)?.text).toBe('周末去爬山。');
		expect(f.plugin.index.tasksOn('2026-12-20').map((t) => t.body)).toContain('上线 📅 2026-12-20');
		expect(f.plugin.index.tasksOn('2026-12-14').map((t) => t.body)).toContain('外部写进日记的待办');
		expect(f.plugin.index.inbox({ since: '', exclude: [], hidden: [] }).items.map((t) => t.body)).toContain('外部写进收集箱的待办');
		expect(refresh).toHaveBeenCalled();
		expect(rebuild).toHaveBeenCalledTimes(1);
	});

	it('首次 resolved 兜底作废项目名录一次，之后的 resolved 不再处理', async () => {
		const f = setup();
		await start(f);
		expect(names(f)).toEqual([OLD]);
		// 新笔记的元数据已算好，但 changed 在插件监听之外（例如布局就绪之前）就发过了
		f.add(NEW, '---\ntype: 项目\n---\n');
		expect(names(f)).toEqual([OLD]);
		const invalidate = vi.spyOn(f.plugin.projects, 'invalidate');
		f.fire('resolved');
		expect(names(f)).toEqual([NEW, OLD].sort());
		f.fire('resolved');
		f.fire('resolved');
		expect(invalidate).toHaveBeenCalledTimes(1);
		expect(f.handlers.get('resolved')).toEqual([]);
	});

	it('重复日程文件冷启动时还没缓存也照样读进来', async () => {
		const f = setup();
		f.add('重复日程.md', '- 08:00 - 09:00 晨跑 🔁 every day 📅 2026-12-01\n');
		f.pending.add('重复日程.md');
		const rebuild = vi.spyOn(TaskIndex.prototype as unknown as { rebuild: () => Promise<void> }, 'rebuild');
		await start(f);
		expect(rebuild).toHaveBeenCalledTimes(1);
		expect(f.plugin.index.schedulesOn('2026-12-14').map((s) => s.start)).toEqual(['08:00']);
	});

	it('建索引期间删掉的笔记，等建完再从索引里拿掉', async () => {
		const f = setup();
		f.add(NEW_WITH_TASKS, '---\ntype: 项目\n---\n- [ ] 会被删掉 📅 2026-12-20\n');
		// 正文已经读到手，这时文件被删、delete 事件先到
		f.cachedRead.mockImplementation(async (file: TFile) => {
			const content = f.contents.get(file.path)!;
			if (file.path === NEW_WITH_TASKS) {
				await f.rawApp.fileManager.trashFile(file);
				f.plugin.index.onDeleted(NEW_WITH_TASKS);
			}
			return content;
		});
		await start(f);
		expect(f.plugin.index.tasksOn('2026-12-20')).toEqual([]);
	});
});
