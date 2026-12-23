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
import { DEFAULT_SETTINGS, SETTINGS_VERSION } from '../src/settings/defaults';
import type { LexDaysSettingTab } from '../src/settings/tab';
import { getLanguage, Notice, Plugin, type TFile, vaultHarness } from './support/obsidian';
import { setLang } from '../src/i18n';
import { projectMenu as openProjectMenu } from '../src/views/shared';
import { Menu as ProjectMenu } from './support/obsidian';
import { showToast } from '../src/data/toast';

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

describe('可选手账关闭', () => {
	it('不注册补全，也不因普通旅行或作品笔记变动刷新，有待办仍进索引', async () => {
		const f = setup();
		Object.assign((f.plugin as unknown as Plugin).data!, {
			travelEnabled: false, mediaEnabled: false, travelFolder: '旅行', mediaFolder: '书影音',
		});
		await start(f);
		expect.soft(f.plugin.registerEditorSuggest).not.toHaveBeenCalled();
		expect(f.plugin.addChild).not.toHaveBeenCalled();
		const refresh = vi.spyOn(f.plugin, 'refresh');
		const concerns = vi.spyOn(f.plugin.media, 'concerns');
		for (const path of ['旅行/A.md', '书影音/B.md']) {
			const file = f.add(path, '正文');
			f.rawApp.vault.on.mock.calls.find(([name]) => name === 'create')![1](file);
			f.computed(path);
		}
		await new Promise(r => setTimeout(r, 180));
		expect.soft(concerns).not.toHaveBeenCalled();
		expect.soft(refresh).not.toHaveBeenCalled();
		f.contents.set('旅行/A.md', '- [ ] 核对车票');
		f.computed('旅行/A.md');
		await new Promise(r => setTimeout(r, 180));
		expect(f.plugin.index.hasIndexedTasks('旅行/A.md')).toBe(true);
		expect(refresh).toHaveBeenCalledTimes(1);
		f.plugin.settings.mediaEnabled = true;
		await f.plugin.refreshSettings();
		await f.plugin.refreshSettings();
		const child = vi.mocked(f.plugin.addChild).mock.calls[0]![0] as unknown as Plugin;
		expect(child.registerEditorSuggest).toHaveBeenCalledTimes(1);
		expect(f.plugin.addChild).toHaveBeenCalledTimes(1);
		f.plugin.settings.mediaEnabled = false;
		await f.plugin.refreshSettings();
		expect(f.plugin.removeChild).toHaveBeenCalledWith(child);
	});
});

describe('读取损坏的设置', () => {
	it.each([true, false])('无法解析时保留原文件并启动，备份成功 %s', async (ok) => {
		const f = setup(), plugin = f.plugin;
		const bytes = new Uint8Array([123, 34, 228, 184]).buffer;
		const writeBinary = vi.fn(async () => { if (!ok) throw new Error('disk full'); });
		Object.assign(f.rawApp.vault, { adapter: { readBinary: async () => bytes, writeBinary, exists: async (path: string) => path.endsWith('/data.json') } });
		vi.mocked(plugin.loadData).mockRejectedValueOnce(new SyntaxError('JSON'));
		await start(f);
		expect(plugin.index.ready).toBe(true);
		expect(writeBinary).toHaveBeenCalledWith(expect.stringMatching(/\/data\.invalid-.+\.json$/), bytes);
		expect(plugin.saveData).not.toHaveBeenCalled();
		await expect(plugin.saveSettings()).rejects.toThrow();
		expect(plugin.saveData).not.toHaveBeenCalled();
		expect(plugin.settings.skipHeadings).toEqual(DEFAULT_SETTINGS.skipHeadings);
		(plugin as unknown as Plugin).data = { ...DEFAULT_SETTINGS };
		await plugin.loadSettings();
		await plugin.saveSettings({ refresh: false });
		expect(plugin.saveData).toHaveBeenCalled();
	});

	it('只还原类型错误的选项，保留合法的同级开关和目录', async () => {
		const f = setup();
		(f.plugin as unknown as Plugin).data = {
			version: SETTINGS_VERSION, dailyMode: 'independent', dailyFolder: '自定义',
			skipHeadings: 3, inboxHidden: [7], mediaEnabled: 'false', weekStart: 9,
			blocks: { todo: 0, inbox: false }, mainZoom: 125, showLunar: false,
		};
		await start(f);
		expect(f.plugin.settings).toMatchObject({
			dailyFolder: '自定义', mainZoom: 125, showLunar: false,
			skipHeadings: DEFAULT_SETTINGS.skipHeadings, inboxHidden: [], mediaEnabled: DEFAULT_SETTINGS.mediaEnabled,
			blocks: { todo: DEFAULT_SETTINGS.blocks.todo, inbox: false }, weekStart: DEFAULT_SETTINGS.weekStart,
		});
		expect(f.plugin.saveData).not.toHaveBeenCalled();
	});
});

describe('同步期间保护设置和写回', () => {
	const date = '2026-12-23', path = '我的日记/' + date + '.md';
	const good = { ...DEFAULT_SETTINGS, dailyMode: 'independent', dailyFolder: '我的日记', overdueSince: date, linkOverdueSince: date };
	function storage() {
		const files = new Map<string, ArrayBuffer>();
		const bytes = new Uint8Array([123, 34, 228, 184]).buffer;
		const adapter = {
			exists: async (key: string) => key.endsWith('/data.json') || files.has(key),
			readBinary: vi.fn(async (key: string) => key.endsWith('/data.json') ? bytes : files.get(key)!),
			writeBinary: vi.fn(async (key: string, data: ArrayBuffer) => { files.set(key, data); }),
		};
		function session(data: Record<string, unknown> | null) {
			const h = setup();
			h.add(path, '原文');
			const host = h.plugin as unknown as Plugin;
			host.data = data;
			Object.assign(h.rawApp.vault, { adapter });
			return { ...h, host };
		}
		return { files, bytes, adapter, session };
	}
	it.each([null, { dailyFolder: 3 }, { summaryHeading: [] }, { dailyFormat: '' }])('S1 启动写入位置不可信，不写现有笔记也不新建 %j', async (bad) => {
		const h = storage().session(bad && { ...good, ...bad });
		await start(h);
		const before = new Map(h.contents);
		expect(await h.plugin.actions.addTask(date, '新待办')).toBe(false);
		expect(h.contents).toEqual(before);
		expect(h.plugin.saveData).not.toHaveBeenCalled();
	});
	it('S2 运行中遇到截断文件继续使用原目录，定时重读恢复', async () => {
		const h = storage().session(good);
		await start(h);
		vi.useFakeTimers();
		try {
			h.host.data = null;
			await h.plugin.onExternalSettingsChange();
			expect(await h.plugin.actions.addTask(date, '新待办')).toBe(true);
			expect(h.contents.get(path)).toContain('新待办');
			expect(h.contents.has('日记/' + date + '.md')).toBe(false);
			h.host.data = { ...good, dailyFolder: '新位置' };
			await vi.advanceTimersByTimeAsync(10000);
			expect(h.plugin.settings.dailyFolder).toBe('新位置');
		} finally { vi.useRealTimers(); }
	});
	it('S3 相同损坏重启五次只备份和提示一次，不自动保存', async () => {
		const s = storage();
		Notice.messages.length = 0;
		for (let i = 0; i < 5; ++i) {
			const h = s.session({ ...good, mainZoom: 'oops' });
			await h.plugin.loadSettings();
			expect(h.plugin.saveData).not.toHaveBeenCalled();
		}
		expect(s.adapter.writeBinary).toHaveBeenCalledTimes(1);
		expect([...s.files.values()]).toEqual([s.bytes]);
		expect(Notice.messages).toHaveLength(1);
	});
	it('个别设置损坏后反复读到同样内容，不刷新页面也不保存', async () => {
		const h = storage().session({ ...good, mainZoom: '坏值' });
		await start(h);
		const refresh = vi.spyOn(h.plugin, 'refreshSettings');
		await h.plugin.onExternalSettingsChange();
		expect(refresh).not.toHaveBeenCalled();
		expect(h.plugin.saveData).not.toHaveBeenCalled();
	});
	it('S4 较早的坏读取在正常读取后完成也不能退回旧目录', async () => {
		const s = storage(), h = s.session(null);
		let done!: () => void;
		s.adapter.writeBinary.mockImplementationOnce(() => new Promise<void>(r => { done = r; }));
		const late = h.plugin.loadSettings();
		await vi.waitFor(() => expect(done).toBeDefined());
		h.host.data = good;
		await h.plugin.loadSettings();
		done(); await late;
		expect(h.plugin.settings.dailyFolder).toBe('我的日记');
		await expect(h.plugin.saveSettings()).resolves.toBeUndefined();
	});
	it('S5 旧版空值按缺项处理，外观回默认，不误报设置损坏', async () => {
		const s = storage(), h = s.session({ ...good, version: 11, cnFont: null, mainZoom: null, blocks: { todo: null } });
		await h.plugin.loadSettings();
		expect(h.plugin.settings.mainZoom).toBe(DEFAULT_SETTINGS.mainZoom);
		expect(s.files.size).toBe(0);
	});
	it('S6 整份损坏，设置页可重读或恢复，备份失败时不许覆盖', async () => {
		const s = storage(), h = s.session(null);
		s.adapter.writeBinary.mockRejectedValue(new Error('disk full'));
		await start(h);
		const buttons = new Map<string, () => Promise<void>>();
		const render = () => {
			buttons.clear();
			const tab = h.plugin['settingsTab']!;
			const row = tab.getSettingDefinitions()[0] as unknown as { render: (setting: unknown) => void };
			const setting = { settingEl: { addClass: vi.fn() }, addButton(cb: (b: unknown) => void) {
				let label = '';
				const btn = { setButtonText(v: string) { label = v; return btn; }, onClick(fn: () => Promise<void>) { buttons.set(label, fn); return btn; } };
				cb(btn); return setting;
			} };
			row.render(setting);
		};
		render();
		expect([...buttons.keys()]).toEqual(['重新读取', '恢复默认设置']);
		await buttons.get('恢复默认设置')!();
		expect(h.host.saveData).not.toHaveBeenCalled();
		s.adapter.writeBinary.mockImplementation(async (k, v) => { s.files.set(k, v); });
		await buttons.get('重新读取')!(); render();
		expect(h.host.saveData).not.toHaveBeenCalled();
		await buttons.get('恢复默认设置')!();
		expect(h.host.saveData).toHaveBeenCalledTimes(1);
		expect([...s.files.values()]).toEqual([s.bytes]);
		expect(await h.plugin.actions.addTask(date, '恢复后')).toBe(true);
	});
	it('S7 个别外观选项坏，备份后手工改手账大小允许保存，正常目录仍可用', async () => {
		const h = storage().session({ ...good, cnFont: 42, overdueSince: '' });
		await start(h);
		expect(h.host.saveData).not.toHaveBeenCalled();
		await h.plugin['settingsTab']!.setControlValue('mainZoom', 120);
		expect(h.host.data).toMatchObject({ dailyFolder: '我的日记', cnFont: DEFAULT_SETTINGS.cnFont, mainZoom: 120 });
		expect(await h.plugin.actions.addTask(date, '正常')).toBe(true);
		expect(h.contents.get(path)).toContain('正常');
	});
	it('整份损坏再恢复到只有外观选项损坏，须先装入恢复后的目录才能解锁', async () => {
		const h = storage().session(null);
		await start(h);
		h.host.data = { ...good, mainZoom: '坏值' };
		await h.plugin.onExternalSettingsChange();
		expect(h.host.saveData).not.toHaveBeenCalled();
		expect(await h.plugin.actions.addTask(date, '解锁')).toBe(true);
		expect(h.contents.get(path)).toContain('解锁');
	});
	it('只改外观不会顺便确认默认目录，手动修正目录才解锁', async () => {
		const h = storage().session({ ...good, dailyFolder: 42 });
		await start(h);
		const tab = h.plugin['settingsTab']!;
		await tab.setControlValue('mainZoom', 120);
		expect(h.host.data).toMatchObject({ dailyFolder: 42, mainZoom: 120 });
		expect(await h.plugin.actions.addTask(date, '不能写')).toBe(false);
		await tab.setControlValue('dailyFolder', '我的日记');
		expect(await h.plugin.actions.addTask(date, '可写')).toBe(true);
		expect(h.contents.get(path)).toContain('可写');
	});
	it('恢复默认前已同步到好的文件，读新文件，不写回和不覆盖原件', async () => {
		const h = storage().session(null);
		await start(h);
		h.host.data = { ...good, linkOverdueSince: '' };
		await h.plugin.recoverSettings(true);
		expect(h.plugin.settings.dailyFolder).toBe('我的日记');
		expect(h.host.saveData).not.toHaveBeenCalled();
	});
	it('备份内容无法核实，恢复默认设置也不能覆盖原件', async () => {
		const s = storage(), h = s.session(null);
		s.adapter.writeBinary.mockImplementation(async key => { s.files.set(key, new ArrayBuffer(0)); });
		await start(h);
		expect(h.plugin.settingsProblem).toContain('备份失败');
		await h.plugin.recoverSettings(true);
		expect(h.host.saveData).not.toHaveBeenCalled();
		expect(h.plugin.settingsProtected).toBe(true);
	});
	it('同步期间收到空对象仍沿用可信目录，不作为首次安装自动写设置', async () => {
		const h = storage().session(good);
		await start(h);
		h.host.data = {};
		await h.plugin.onExternalSettingsChange();
		expect(h.plugin.settings.dailyFolder).toBe('我的日记');
		expect(h.host.saveData).not.toHaveBeenCalled();
	});
	it.each([
		[{}, 'independent', '日记'],
		[{ version: 13, dailyMode: 'independent' }, 'independent', '日记'],
		[{ version: 13, dailyFolder: '之前的位置' }, 'core', '历史'],
		[{ version: 13 }, 'core', '历史'],
		[{ version: 13, dailyMode: 'independent', dailyFolder: '' }, 'independent', ''],
		[{ version: 13, dailyMode: 'independent', dailyFolder: null }, 'independent', '日记'],
		[{ version: 13, dailyMode: null, dailyFolder: '之前的位置' }, 'core', '历史'],
		[{ version: 13, mainZoom: '坏值' }, 'core', '历史'],
	] as const)('按 1.4.1 处理首装和缺项，%j', async (data, mode, folder) => {
		const s = storage(), h = s.session(data);
		h.core.instance = { options: { folder: '历史' } };
		await start(h);
		expect(h.plugin.notesReadOnly).toBe(false);
		expect(h.plugin.settings).toMatchObject({ dailyMode: mode, dailyFolder: folder });
		expect(await h.plugin.actions.addTask(date, '写在这里')).toBe(true);
		const written = [...h.contents].filter(([, body]) => body.includes('写在这里'));
		expect(written).toHaveLength(1);
		expect(written[0]![0].split('/')[0]).toBe(folder || date + '.md');
	});
	it.each(Object.keys(DEFAULT_SETTINGS))('各项空值与缺项的设置及写入位置相同，%s', async key => {
		for (const version of [1, 13, SETTINGS_VERSION + 1]) {
			const s = storage();
			const raw: Record<string, unknown> = { ...good, version };
			delete raw[key];
			const absent = s.session(raw), empty = s.session({ ...raw, [key]: null });
			await absent.plugin.loadSettings();
			await empty.plugin.loadSettings();
			expect(absent.plugin.notesReadOnly || empty.plugin.notesReadOnly).toBe(false);
			expect(s.files.size).toBe(0);
			expect(empty.plugin.settings).toEqual(absent.plugin.settings);
		}
	});
	it.each([1, 11, 12, 13, 14])('第 %i 版嵌套开关的空值不误报损坏', async version => {
		const s = storage(), h = s.session({ ...good, version, blocks: { todo: null, inbox: false },
			projectWidgets: Object.fromEntries(Object.keys(good.projectWidgets).map(key => [key, null])) });
		await h.plugin.loadSettings();
		expect(s.files.size).toBe(0);
		expect(h.plugin.settings.blocks).toMatchObject({ todo: DEFAULT_SETTINGS.blocks.todo, inbox: false });
	});
	it('持续读不到同一篇，不重画也不排日历推送', async () => {
		const h = setup();
		h.cachedRead.mockImplementation(async file => {
			if (file.path === DAILY) throw new Error('offline');
			return h.contents.get(file.path)!;
		});
		await start(h);
		const refresh = vi.spyOn(h.plugin, 'refresh');
		const push = vi.spyOn(h.plugin as unknown as { schedulePush: () => void }, 'schedulePush');
		await h.plugin.index.retryFailed();
		await h.plugin.index.retryFailed();
		expect(refresh).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalled();
		h.plugin.index.dispose();
	});
});

describe('冷启动：关闭期间外部新增的笔记', () => {
	it.each([true, false])('恢复页面与布局共用一次扫描，期间变化补上（变化 %s）', async (change) => {
		const f = setup();
		await f.plugin.onload();
		const build = vi.spyOn(f.plugin.index, 'build');
		await f.plugin.index.refreshStorageSettings();
		if (change) {
			f.contents.set(DAILY, '- [ ] 变化后的待办\n');
			f.computed(DAILY);
			const file = f.add('2026-12-15.md', '- [ ] 刚新增的待办\n');
			f.rawApp.vault.on.mock.calls.find(([event]) => event === 'create')![1](file);
		}
		for (const cb of f.layoutCallbacks) await cb();
		await new Promise(r => setTimeout(r, 0));
		expect(build).toHaveBeenCalledTimes(1);
		if (change) {
			expect(f.plugin.index.hasIndexedTasks(DAILY)).toBe(true);
			expect(f.plugin.index.hasIndexedTasks('2026-12-15.md')).toBe(true);
		}
	});
	it.each([true, false])('同步期间重建名录，创建和元数据通知都更新上级项目的移动范围（替身是项目 %s）', async (project) => {
		const f = setup(), home = '项目/A/A.md';
		f.add(home, '---\ntype: project\n---\n');
		await start(f);
		const { actions, settings, index, projects } = f.plugin;
		const change = async (root: string) => {
			settings.projectFolder = root;
			await index.refreshStorageSettings();
			projects.list(true);
		};
		expect(projects.byPath(home)?.location?.layout).toBe('folder');
		await change('项目/A');
		const path = (await actions.createProject('C'))!;
		const data = f.contents.get(path)!;
		await change('项目');
		const emit = (name: string, file: TFile) => f.rawApp.vault.on.mock.calls.find(([event]) => event === name)![1](file);
		const before = f.rawApp.vault.getMarkdownFiles().find((note) => note.path === path)!;
		await f.rawApp.fileManager.trashFile(before);
		emit('delete', before);
		expect(projects.byPath(home)?.location?.layout).toBe('folder');
		f.pending.add(path);
		const next = f.add(path, project ? data : '普通会议记录');
		emit('create', next);
		expect(projects.byPath(home)?.location?.layout).toBe('external');
		expect(projects.selectForMove(home)).toBeUndefined();
		f.computed(path);
		expect(projects.byPath(home)?.location?.layout).toBe(project ? 'external' : 'folder');
		expect(!!projects.selectForMove(home)).toBe(!project);
	});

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
		// 目录内的笔记先按路径出现，分类仍须等元数据补算完。
		await f.plugin.onload();
		expect(names(f)).toEqual([NEW_WITH_TASKS, NEW, OLD].sort());
		expect(f.plugin.projects.byPath(NEW)?.categoryId).toBeUndefined();
		// 建索引读正文的同时，元数据缓存把这几篇补算完
		let once = true;
		f.cachedRead.mockImplementation(async (file: TFile) => {
			if (once) { once = false; for (const p of [NEW, NEW_WITH_TASKS, DAILY, INBOX]) f.computed(p); }
			return f.contents.get(file.path)!;
		});
		for (const cb of f.layoutCallbacks) await cb();
		await new Promise((r) => setTimeout(r, 0));

		expect(names(f)).toEqual([NEW_WITH_TASKS, NEW, OLD].sort());
		expect(f.plugin.projects.byPath(NEW)?.categoryId).toBe('个人');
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

const parentHome = '项目/A/A.md';
const layouts = [false, true];

async function parentProject() {
	const f = setup();
	f.add(parentHome, '---\ntype: project\n---\n');
	await start(f);
	const { actions, projects, index, settings } = f.plugin;
	const emit = (event: string, ...args: unknown[]) => f.rawApp.vault.on.mock.calls.find(([name]) => name === event)![1](...args);
	const change = async (dir: string) => {
		settings.projectFolder = dir;
		await index.refreshStorageSettings();
		projects.list(true);
	};
	expect(projects.byPath(parentHome)?.location?.layout).toBe('folder');
	return { ...f, actions, projects, index, change, emit };
}

async function nestedProject(folder: boolean, archived: boolean) {
	const f = await parentProject();
	const { actions, change, emit } = f;
	await change('项目/A');
	f.plugin.settings.createProjectFolder = folder;
	const active = (await actions.createProject('C'))!;
	const path = archived ? (await actions.archiveProject(active))! : active;
	const data = f.contents.get(path)!;
	const drop = async () => {
		const file = f.rawApp.vault.getAbstractFileByPath(path) as TFile;
		await f.rawApp.fileManager.trashFile(file);
		emit('delete', file);
	};
	f.rawApp.fileManager.renameFile.mockClear();
	return { ...f, path, data, drop };
}

function gate() {
	let release!: () => void;
	const wait = new Promise<void>((resolve) => { release = resolve; });
	return { wait, release };
}

async function delayedCreate(f: Awaited<ReturnType<typeof parentProject>> & { path: string; data: string }, data = f.data) {
	const entered = gate(), read = gate();
	const next = f.add(f.path, data);
	f.cachedRead.mockImplementationOnce(async (file) => {
		expect(file).toBe(next);
		entered.release();
		await read.wait;
		return data;
	});
	const create = vi.spyOn(f.index, 'onCreated');
	f.emit('create', next);
	const pending = create.mock.results.at(-1)!.value;
	await entered.wait;
	return { next, finish: async () => { read.release(); await pending; } };
}

describe('项目主页同步期间的文件事件', () => {
	beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
	it.each(['"type"', "'type'"])('同路径重建的 %s 项目在读取和缓存更新后仍受保护', async (key) => {
		const f = await nestedProject(true, true);
		const data = f.data.replace(/^type:/m, key + ':');
		f.contents.set(f.path, data);
		f.computed(f.path);
		await f.change('项目');
		await f.drop();
		const { next, finish } = await delayedCreate(f, data);
		await finish();
		f.computed(f.path);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(next.path).toBe(f.path);
		expect(f.contents.get(f.path)).toBe(data);
	});

	it('重建后尚未收到 create，切目录时的空缓存不能把新主页记成子文档', async () => {
		const f = await nestedProject(true, true);
		await f.change('项目');
		await f.drop();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		const next = f.add(f.path, f.data.replace(/^type:/m, '"type":') + '新版正文\n');
		f.stale.set(f.path, {});
		await f.change('项目/A');
		await f.index.onCreated(next as never);
		f.computed(f.path);
		await f.change('项目');
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(next.path).toBe(f.path);
	});

	it.each(['普通记录', '---\ntype: 会议\n---\n会议记录'])('缓存仍是项目，正文确认%s后立即放行', async (data) => {
		const f = await nestedProject(true, true);
		await f.change('项目');
		await f.drop();
		f.stale.set(f.path, { frontmatter: { type: 'project' } } as CachedMetadata);
		const { finish } = await delayedCreate(f, data);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		await finish();
		expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		expect(f.projects.byPath(f.path)).toBeUndefined();
		expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
	});

	it.each([false, true])('读取中删除再替换，较晚返回的旧正文不能覆盖新结论（新对象是项目 %s）', async (project) => {
		const f = await nestedProject(true, false);
		await f.change('项目');
		await f.drop();
		const first = await delayedCreate(f, project ? '会议记录' : f.data);
		await f.drop();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		f.stale.set(f.path, {});
		const second = await delayedCreate(f, project ? '---\ntype: project\n---\n' : '会议记录');
		await second.finish();
		await first.finish();
		expect(f.projects.affectsFolderLayout(f.path)).toBe(project);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe(project ? 'external' : 'folder');
	});

	it('同一文件先收到 changed 正文，迟到的 create 读取不能重新占位', async () => {
		const f = await nestedProject(false, true);
		await f.change('项目');
		await f.drop();
		const { finish } = await delayedCreate(f);
		f.contents.set(f.path, '普通会议记录\n');
		const refresh = vi.spyOn(f.plugin, 'refresh');
		f.computed(f.path);
		expect(refresh).toHaveBeenCalled();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		await finish();
		expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
		expect(f.projects.byPath(f.path)).toBeUndefined();
	});

	it.each(['普通会议记录\n', '---\ntype: 会议\n---\n会议记录\n'])('已确认的同一替身改为%s立即放行，迟到的重读不恢复登记', async (data) => {
		const f = await nestedProject(true, true);
		await f.change('项目');
		await f.drop();
		const { next, finish } = await delayedCreate(f);
		await finish();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		const entered = gate(), read = gate();
		f.cachedRead.mockImplementationOnce(async () => {
			entered.release();
			await read.wait;
			return f.data;
		});
		const pending = f.index.onCreated(next as never);
		await entered.wait;
		f.contents.set(f.path, data);
		f.computed(f.path);
		const released = !f.projects.affectsFolderLayout(f.path);
		read.release();
		await pending;
		expect(released).toBe(true);
		expect(f.projects.byPath(f.path)).toBeUndefined();
		expect(f.index.projectGoal(f.path)).toBeUndefined();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
		expect(f.contents.get(next.path)).toBe(data);
	});

	it('改为会议的文件立即退出名录，切回上级后不再占用独立主页', async () => {
		const f = await nestedProject(false, false);
		await f.drop();
		const { finish } = await delayedCreate(f);
		await finish();
		f.contents.set(f.path, '---\ntype: 会议\n---\n');
		f.computed(f.path);
		expect(f.projects.byPath(f.path)).toBeUndefined();
		expect(f.projects.selectForMove(f.path)).toBeUndefined();
		await f.change('项目');
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
	});

	it('旧对象的删除通知晚到，新主页的里程碑和目录保护仍在', async () => {
		const f = await nestedProject(false, true);
		await f.change('项目');
		const old = f.rawApp.vault.getAbstractFileByPath(f.path);
		await f.drop();
		const { finish } = await delayedCreate(f, f.data + '- [ ] 验收 📅 2026-12-20\n');
		await finish();
		f.emit('delete', old);
		expect(f.index.tasksOn('2026-12-20').some((task) => task.path === f.path && task.milestone)).toBe(true);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
	});

	it('旧主页改名通知迟到，保留已占用旧位置的新对象', async () => {
		const f = await nestedProject(false, false);
		await f.change('项目');
		await f.drop();
		const first = await delayedCreate(f);
		await f.rawApp.vault.createFolder('资料');
		await f.rawApp.fileManager.renameFile(first.next, '资料/C.md');
		const second = await delayedCreate(f);
		await second.finish();
		const moved = vi.spyOn(f.index, 'onRenamed');
		f.emit('rename', first.next, f.path);
		await moved.mock.results[0]!.value;
		await first.finish();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(second.next.path).toBe(f.path);
	});

	async function moveOut(f: Awaited<ReturnType<typeof nestedProject>>) {
		const original = f.rawApp.vault.getAbstractFileByPath(f.path) as TFile;
		await f.rawApp.vault.createFolder('资料');
		await f.rawApp.fileManager.renameFile(original, '资料/C.md');
		return original;
	}

	async function replaceFrom(source: string, independent: boolean, archived = false) {
		const f = await nestedProject(false, archived);
		await f.change('项目');
		const original = await moveOut(f);
		await f.index.onRenamed(original as never, f.path);
		if (independent) await f.change('项目/A');
		const other = f.add(source, f.data);
		if (independent) {
			f.computed(source);
			expect(f.projects.selectForMove(source)?.file).toBe(other);
		}
		await f.rawApp.fileManager.renameFile(other, f.path);
		await f.change('项目/A');
		f.computed(f.path);
		const renamed = (from: string) => f.index.onRenamed(other as never, from);
		return { ...f, original, other, renamed };
	}

	const minutes = '项目/A/文档/纪要.md';

	async function trackedProject() {
		const f = await parentProject(), dir = '项目/A', from = dir + '/X.md';
		const data = '---\ntype: project\n---\n原文\n';
		await f.change(dir);
		const file = f.add(from, data);
		await f.index.onCreated(file as never);
		const changed = vi.spyOn(f.index, 'onChanged');
		const edit = (body: string) => {
			f.contents.set(file.path, body);
			f.computed(file.path);
			return changed.mock.results.at(-1)!.value;
		};
		const move = (to: string) => f.rawApp.fileManager.renameFile(file, to);
		const renamed = (old: string) => f.index.onRenamed(file as never, old);
		await edit(data);
		expect(f.projects.selectForMove(from)?.file).toBe(file);
		return { ...f, dir, from, file, data, edit, move, renamed };
	}

	const milestone = '## 里程碑\n- [ ] 一期 📅 2026-12-20\n  - [ ] A\n';
	for (const action of ['toggle', 'deleteTask'] as const) {
		it.each(['失去原行', '失去整块', '移入里程碑再恢复', '删除再恢复', '短暂新增同文块'])(
			action + ' 排队的项目普通待办%s，不能改写里程碑或恢复后的原文', async (mode) => {
				const f = await trackedProject();
				const row = '- [ ] 一期 📅 2026-12-20\n';
				const block = mode === '失去原行' ? row : row + '  - [ ] B\n';
				const first = f.data + (mode === '失去原行' ? '## 里程碑\n' + row : milestone);
				const original = first + '## 待办\n' + block;
				await f.edit(original);
				const task = f.index.tasksOn('2026-12-20').find((t) => !t.milestone)!;
				const hold = gate();
				const pending = f.actions.writer.run(null, () => hold.wait);
				const result = f.actions[action](task);
				const middle = mode === '短暂新增同文块' ? original + block : mode === '移入里程碑再恢复'
					? original.replace('## 待办', '## 里程碑') : first + '## 待办\n\n';
				const final = mode.startsWith('失去') ? middle : original;
				vi.mocked(showToast).mockClear();
				try { await Promise.all([f.edit(middle), f.edit(final)]); } finally { hold.release(); }
				await pending;
				expect(await result).toBe(false);
				expect(f.contents.get(f.from)).toBe(final);
				expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
				expect(f.index['milestoneEdits'].size).toBe(0);
			});

		it.each(['跨节', '同节', '删除后恢复', '非项目后恢复', '副本短暂出现', '同节副本顶替后恢复'])(
			action + ' 排队途中收到%s，重叠刷新也不能接管另一块或重建的原文', async (mode) => {
				const f = await trackedProject();
				const head = f.data + '## 里程碑\n';
				const row = '- [ ] 一期 📅 2026-12-20\n';
				const other = (mode === '跨节' ? '## 待办\n' : '') + row;
				const original = head + row + other;
				await f.edit(original);
				const task = f.index.tasksOn('2026-12-20')[0]!;
				const hold = gate();
				const pending = f.actions.writer.run(null, () => hold.wait);
				const result = f.actions[action](task);
				vi.mocked(showToast).mockClear();
				const middle = mode === '非项目后恢复' ? original.replace('type: project', 'type: minutes')
					: mode === '副本短暂出现' ? original + row : mode === '同节副本顶替后恢复' ? head + other : head + '\n' + other;
				const final = mode === '跨节' || mode === '同节' ? middle : original;
				try {
					await Promise.all([f.edit(middle), f.edit(final)]);
				} finally { hold.release(); }
				await pending;
				expect(await result).toBe(false);
				expect(f.contents.get(f.from)).toBe(final);
				expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
				expect(f.index['milestoneEdits'].size).toBe(0);
			});
	}

	for (const timing of ['同轮', '重建等待']) {
		it.each(['空正文', '会议记录', '只剩标题'])('里程碑%s后立即恢复，' + timing + '也须同步关闭并拒写排队的旧稿', async (mode) => {
			const f = await trackedProject();
			const original = f.data + milestone;
			await f.edit(original);
			const task = f.index.tasksOn('2026-12-20')[0]!;
			const close = vi.fn();
			const focus = f.index.beginMilestoneEdit(task, close);
			const hold = gate(), read = gate();
			const pending = f.actions.writer.run(null, () => hold.wait);
			const queued = f.actions.editTaskText(task, '旧草稿');
			vi.mocked(showToast).mockClear();
			try {
				let build: Promise<void> | undefined;
				if (timing === '重建等待') {
					const slow = f.add('Slow.md', '- [ ] 等待\n');
					const entered = gate();
					f.cachedRead.mockImplementation(async (file) => {
						if (file === slow) { entered.release(); await read.wait; }
						return f.contents.get(file.path)!;
					});
					build = f.index.build();
					await entered.wait;
				}
				const gone = mode === '空正文' ? '' : mode === '会议记录'
					? original.replace('type: project', 'type: minutes') : f.data + '## 里程碑\n';
				const missing = f.edit(gone);
				expect.soft(focus.isRemoved()).toBe(true);
				expect.soft(close).toHaveBeenCalledOnce();
				if (build) await Promise.resolve();
				const restored = f.edit(original);
				read.release();
				await Promise.all([missing, restored, build]);
				expect(f.index.tasksOn('2026-12-20')[0]).toMatchObject({ milestone: true, description: '一期' });
				expect(f.index.projectGoal(f.from)?.text).toBe('原文');
				expect.soft(f.index['milestoneEdits'].get(task)?.users).toBe(1);
			} finally { read.release(); hold.release(); focus.stop(); }
			await pending;
			expect(await queued).toBe(false);
			expect(f.contents.get(f.from)).toBe(original);
			expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
			expect(f.index['milestoneEdits'].size).toBe(0);
		});
	}

	it('同轮出现又消失的完整副本参与核对，不把中间版本发布到索引', async () => {
		const f = await trackedProject();
		const original = f.data + milestone;
		await f.edit(original);
		const task = f.index.tasksOn('2026-12-20')[0]!;
		const focus = f.index.beginMilestoneEdit(task);
		const duplicate = f.edit(original + milestone);
		expect(focus.history.maxCopies).toBe(2);
		expect(f.index.tasksOn('2026-12-20')).toEqual([task]);
		await Promise.all([duplicate, f.edit(original)]);
		const saved = f.actions.editTaskText(task, '旧草稿');
		focus.stop();
		expect(await saved).toBe(false);
		expect(f.contents.get(f.from)).toBe(original);
	});

	it('重建的旧空正文晚于 changed 返回，不关闭现有编辑或覆盖最新目标', async () => {
		const f = await trackedProject();
		const original = f.data + milestone;
		await f.edit(original);
		const task = f.index.tasksOn('2026-12-20')[0]!;
		const close = vi.fn(), read = gate(), entered = gate();
		const focus = f.index.beginMilestoneEdit(task, close);
		f.cachedRead.mockImplementation(async (file) => {
			if (file === f.file) { entered.release(); await read.wait; return ''; }
			return f.contents.get(file.path)!;
		});
		const build = f.index.build();
		await entered.wait;
		const latest = original.replace('原文', '最新');
		const change = f.edit(latest);
		read.release();
		await Promise.all([build, change]);
		expect(close).not.toHaveBeenCalled();
		expect(focus.isRemoved()).toBe(false);
		expect(f.index.projectGoal(f.from)?.text).toBe('最新');
		expect(f.index.tasksOn('2026-12-20')[0]?.milestone).toBe(true);
		focus.stop();
	});

	for (const timing of ['合并刷新', '排队等待']) {
		it.each(['空正文', '会议记录', '保留原块的会议记录', '设置重建时的会议记录'])('里程碑编辑' + timing + '期间解析到%s，同一文件恢复后拒写旧草稿', async (mode) => {
			const f = await trackedProject();
			const original = f.data + milestone;
			await f.edit(original);
			const task = f.index.tasksOn('2026-12-20')[0]!;
			const close = vi.fn();
			const focus = f.index.beginMilestoneEdit(task, close);
			const hold = gate();
			const pending = f.actions.writer.run(null, () => hold.wait);
			const queued = timing === '排队等待' ? f.actions.editTaskText(task, '旧草稿') : undefined;
			if (queued) focus.stop();
			vi.mocked(showToast).mockClear();
			try {
				const minutes = f.data.replace('type: project', 'type: minutes');
				if (mode === '设置重建时的会议记录') f.plugin.settings.projectFolder = '其他项目';
				await f.edit(mode === '空正文' ? '' : minutes + (mode === '保留原块的会议记录' ? milestone : ''));
				expect(f.index.tasksOn('2026-12-20').some((m) => m.milestone)).toBe(false);
				expect.soft(focus.isRemoved()).toBe(true);
				expect.soft(close).toHaveBeenCalledTimes(queued ? 0 : 1);
				expect.soft(f.index['milestoneEdits'].size).toBe(queued ? 1 : 0);
				if (mode === '设置重建时的会议记录') f.plugin.settings.projectFolder = f.dir;
				await f.edit(original);
				const restored = f.index.tasksOn('2026-12-20')[0]!;
				expect(restored).not.toBe(task);
				expect(f.index.projectSource(restored)).toBe(f.file);
			} finally { hold.release(); }
			await pending;
			expect(await (queued ?? f.actions.editTaskText(task, '旧草稿'))).toBe(false);
			expect(f.contents.get(f.from)).toBe(original);
			expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
			expect(f.index['milestoneEdits'].size).toBe(0);
		});
	}

	it.each(['仅路径', '同路径已有替身'])('删除原文件立即结束里程碑编辑，%s', async (mode) => {
		const f = await trackedProject();
		await f.edit(f.data + milestone);
		const close = vi.fn();
		const focus = f.index.beginMilestoneEdit(f.index.tasksOn('2026-12-20')[0]!, close);
		await f.rawApp.fileManager.trashFile(f.file);
		if (mode === '仅路径') f.index.onDeleted(f.from);
		else {
			const next = f.add(f.from, f.data + milestone);
			await f.index.onCreated(next as never);
			const replacement = f.index.beginMilestoneEdit(f.index.tasksOn('2026-12-20')[0]!);
			f.emit('delete', f.file);
			expect(replacement.isRemoved()).toBe(false);
			replacement.stop();
		}
		expect(close).toHaveBeenCalledOnce();
		expect(focus.isRemoved()).toBe(true);
		expect(f.index['milestoneEdits'].size).toBe(0);
	});

	it('首次重建读取期间选中同一主页，不使同位置的有效读取过期', async () => {
		const f = await parentProject(), path = '项目/Y.md';
		const file = f.add(path, '---\ntype: project\n---\n原文\n');
		const entered = gate(), read = gate();
		f.cachedRead.mockImplementation(async (note) => {
			if (note === file) { entered.release(); await read.wait; }
			return f.contents.get(note.path)!;
		});
		const build = f.index.build();
		await entered.wait;
		f.projects.invalidate();
		expect(f.projects.selectForMove(path)?.file).toBe(file);
		read.release();
		await build;
		expect(f.index.projectGoal(path)?.text).toBe('原文');
	});

	for (const how of ['名录选择', '设置重建', '打开详情', '旧根归档详情', '旧根归档菜单']) it.each([false, true])(
		`中间站 Y 仅经${how}确认，回 X 暂停后只抵扣一次旧出发（再移出 %s）`, async (away) => {
			const f = await trackedProject();
			const { from: x, file, data, edit, move, renamed, projects } = f;
			const oldArchive = how.startsWith('旧根归档');
			const y = oldArchive ? 'Old/归档/Y.md' : f.dir + '/Y.md';
			if (oldArchive) await f.rawApp.vault.createFolder('Old/归档');
			await move(y);
			if (how === '打开详情' || oldArchive) {
				projects.invalidate();
				const project = projects.byPath(y)!;
				if (oldArchive) expect(project.location?.archiveRoot).toBe('Old');
				expect(projects.selectedFile(project)).toBe(file);
				expect(projects.selectedFile(y)).toBe(file);
				if (how === '旧根归档菜单') expect(projects.selectForMove(y)?.file).toBe(file);
			} else if (how === '名录选择') {
				projects.invalidate();
				expect(projects.selectForMove(y)?.file).toBe(file);
				expect(projects.selectForMove(y)?.file).toBe(file);
			} else {
				f.cachedRead.mockClear();
				const { settingsTab } = f.plugin as unknown as { settingsTab: LexDaysSettingTab };
				await settingsTab.setControlValue('skipHeadings', '## Ignore');
				expect(f.cachedRead.mock.calls.filter(([note]) => note === file)).toHaveLength(1);
				expect(f.index.projectGoal(y)?.text).toBe('原文');
			}
			await move(x);
			await edit(data);
			await renamed(y);
			await f.change('项目');
			expect(projects.byPath(parentHome)?.location?.layout).toBe('external');
			await edit('纪要\n');
			expect(projects.byPath(parentHome)?.location?.layout).toBe('folder');
			await renamed(x);
			if (away) {
				await f.rawApp.vault.createFolder('资料');
				await move('资料/Z.md');
				await move(x);
				await renamed(x);
			}
			await edit(data);
			expect(projects.affectsFolderLayout(x)).toBe(!away);
			expect(projects.byPath(parentHome)?.location?.layout).toBe(away ? 'folder' : 'external');
			expect(await f.actions.archiveProject(parentHome)).toBe(away ? '项目/归档/A/A.md' : null);
			if (away) {
				expect(file.path).toBe('项目/归档/A/X.md');
				await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			}
			expect(f.rawApp.vault.getAbstractFileByPath(x)).toBe(file);
			expect(f.contents.get(x)).toBe(data);
		});

	it.each(['仅列名录', '过期读取', '普通正文', '会议正文'])('重建预筛选到 Y，%s不留下虚假出发', async (mode) => {
		const f = await trackedProject();
		const { from: x, file, data, edit, move, renamed, projects } = f;
		const y = f.dir + '/Y.md', entered = gate(), read = gate();
		await move(y);
		f.cachedRead.mockImplementation(async (note) => {
			if (note !== file || note.path !== y) return f.contents.get(note.path)!;
			entered.release();
			await read.wait;
			return mode === '过期读取' ? data : mode === '普通正文' ? '纪要\n' : '---\ntype: 会议\n---\n纪要\n';
		});
		const build = f.index.build();
		await entered.wait;
		if (mode === '仅列名录') {
			projects.invalidate();
			expect(projects.list()).toContain(projects.byPath(y));
		}
		if (mode === '过期读取' || mode === '仅列名录') await move(x);
		read.release();
		await build;
		expect(f.index.projectGoal(y)).toBeUndefined();
		if (file.path !== x) await move(x);
		await edit(data);
		await f.change('项目');
		expect(projects.byPath(parentHome)?.location?.layout).toBe('external');
		await edit('纪要\n');
		await f.rawApp.vault.createFolder('资料');
		await move('资料/Z.md');
		await move(x);
		await renamed(x);
		await edit(data);
		expect(projects.affectsFolderLayout(x)).toBe(false);
		expect(projects.byPath(parentHome)?.location?.layout).toBe('folder');
	});

	it.each(['fifo', 'reverse', 'mixed', 'twice', 'away'])('暂停前 X → Y → X，同名旧出发逐条核销（%s）', async (mode) => {
		const f = await trackedProject();
		const { from: x, dir, file, data, edit, move, renamed, projects } = f;
		const y = dir + '/Y.md';
		for (const path of mode === 'twice' ? [y, x, y, x] : [y, x]) {
			await move(path);
			await edit(data);
			expect(projects.selectForMove(path)?.file).toBe(file);
		}
		if (mode === 'mixed') await renamed(y);
		await f.change('项目');
		expect(projects.byPath(parentHome)?.location?.layout).toBe('external');
		await edit('纪要\n');
		expect(projects.byPath(parentHome)?.location?.layout).toBe('folder');
		if (mode === 'reverse') await renamed(y);
		await renamed(x);
		if (mode !== 'mixed' && mode !== 'reverse') await renamed(y);
		if (mode === 'twice') { await renamed(x); await renamed(y); }
		if (mode === 'away') {
			await f.rawApp.vault.createFolder('资料');
			await move('资料/Z.md');
			await move(x);
			// 旧出发都已送达，只补新的一条 X 出发就足以证明离开过。
			await renamed(x);
		}
		await edit(data);
		const away = mode === 'away';
		expect(projects.affectsFolderLayout(x)).toBe(!away);
		expect(projects.byPath(parentHome)?.location?.layout).toBe(away ? 'folder' : 'external');
		expect(await f.actions.archiveProject(parentHome)).toBe(away ? '项目/归档/A/A.md' : null);
		expect(file.path).toBe(away ? '项目/归档/A/X.md' : x);
		expect(f.contents.get(file.path)).toBe(data);
	});

	it.each(['原位', '切根', '两次旧改名', '暂停后往返'])('暂停前已读到新路径，迟到的改名只核销原出发（%s）', async (mode) => {
		const f = await trackedProject();
		const { dir, from, file, data, edit, move, renamed } = f, path = dir + '/Y.md';
		const middle = dir + '/M.md';
		if (mode === '两次旧改名') { await move(middle); await edit(data); }
		await move(path);
		await edit(data);
		expect(f.projects.selectForMove(path)?.file).toBe(file);
		await f.change('项目');
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		await edit('纪要\n');
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		if (mode === '切根') await f.change(dir);
		await renamed(from);
		if (mode === '切根') await f.change('项目');
		if (mode === '两次旧改名') await renamed(middle);
		if (mode === '暂停后往返') {
			await f.rawApp.vault.createFolder('资料');
			await move('资料/Y.md');
			await move(path);
			// 先补到出发通知，即使文件已回原位，这条通知也证明它确实离开过。
			await renamed(path);
		}
		await edit(data);
		const moved = mode === '暂停后往返';
		expect(f.projects.affectsFolderLayout(path)).toBe(!moved);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe(moved ? 'folder' : 'external');
		if (!moved) expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(file.path).toBe(path);
		expect(f.contents.get(path)).toBe(data);
	});

	it.each(['连续通知', '重建在途', '重建后续批次'])('同一主页暂停后立即恢复，名录、目标和待办取最后一次正文（%s）', async (mode) => {
		const f = setup(), path = '项目/X.md';
		const initial = '---\ntype: project\n---\n旧目标\n- [ ] 旧待办 📅 2026-12-20\n';
		if (mode === '重建后续批次') for (let i = 0; i < 40; i++) f.add('项目/P' + i + '.md', '---\ntype: project\n---\n');
		const file = f.add(path, initial);
		await start(f);
		const { index, projects } = f.plugin;
		expect(projects.selectForMove(path)?.file).toBe(file);
		const entered = gate(), read = gate();
		let build: Promise<void> | undefined;
		if (mode !== '连续通知') {
			const heldPath = mode === '重建在途' ? path : OLD;
			f.cachedRead.mockImplementation(async (note) => {
				const body = note === file ? initial : f.contents.get(note.path)!;
				if (note.path === heldPath) { entered.release(); await read.wait; }
				return body;
			});
			build = index.build();
			await entered.wait;
		}
		const changed = vi.spyOn(index, 'onChanged');
		f.contents.set(path, '纪要\n');
		f.computed(path);
		expect(projects.byPath(path)).toBeUndefined();
		if (build) await Promise.resolve();
		f.contents.set(path, '---\ntype: project\n---\n新目标\n## 里程碑\n- [ ] 验收 📅 2026-12-20\n');
		f.computed(path);
		read.release();
		await Promise.all([build, ...changed.mock.results.map((call) => call.value)]);
		projects.invalidate();
		expect(projects.selectForMove(path)?.file).toBe(file);
		expect(index.projectGoal(path)?.text).toBe('新目标');
		expect(index.tasksOn('2026-12-20')).toMatchObject([{ description: '验收', milestone: true }]);
	});

	it('更新触发设置重建时仍取事件正文，另一篇笔记的更新不影响它', async () => {
		const f = setup(), path = '项目/X.md', initial = '---\ntype: project\n---\n旧目标\n';
		const file = f.add(path, initial);
		await start(f);
		const { index, projects, settings } = f.plugin;
		f.cachedRead.mockImplementation(async (note) => note === file ? initial : f.contents.get(note.path)!);
		const changed = vi.spyOn(index, 'onChanged');
		settings.skipHeadings = [...settings.skipHeadings, '## 忽略'];
		f.contents.set(path, '---\ntype: project\n---\n新目标\n');
		f.computed(path);
		f.contents.set(OLD, '---\ntype: project\n---\n另一个目标\n');
		f.computed(OLD);
		await Promise.all(changed.mock.results.map((call) => call.value));
		expect(projects.selectForMove(path)?.file).toBe(file);
		expect(index.projectGoal(path)?.text).toBe('新目标');
		expect(index.projectGoal(OLD)?.text).toBe('另一个目标');
	});

	it.each([
		['普通笔记', '纪要\n', false],
		['会议', '---\ntype: 会议\n---\n纪要\n', false],
		['项目', '---\ntype: project\n---\n新目标\n', true],
	] as const)(
		'先前的项目正文最后才结束等待，不能覆盖最新正文（%s）', async (_kind, body, project) => {
			const f = setup(), path = '项目/X.md';
			f.add(path, '---\ntype: project\n---\n原文\n');
			await start(f);
			const { index, projects } = f.plugin;
			const delay = gate();
			vi.spyOn(index, 'refreshStorageSettings').mockImplementationOnce(() => delay.wait);
			const changed = vi.spyOn(index, 'onChanged');
			f.contents.set(path, '---\ntype: project\n---\n旧目标\n- [ ] 旧待办\n');
			f.computed(path);
			f.contents.set(path, body);
			f.computed(path);
			expect(!!projects.byPath(path)).toBe(project);
			await changed.mock.results[1]!.value;
			delay.release();
			await changed.mock.results[0]!.value;
			expect(!!projects.selectForMove(path)).toBe(project);
			expect(index.projectGoal(path)?.text).toBe(project ? '新目标' : undefined);
			expect(index.hasIndexedTasks(path)).toBe(false);
		});

	for (const dir of ['项目/A', '项目/A/分部']) it.each(['插件新建', '外部新建', '仅名录识别'])(
		dir + ' 原位改回项目后重新保护同一文件（%s）', async (source) => {
			const f = await parentProject(), path = dir + '/X.md';
			if (dir !== '项目/A') await f.rawApp.vault.createFolder(dir);
			await f.change(dir);
			if (source === '插件新建') expect(await f.actions.createProject('X')).toBe(path);
			else f.add(path, '---\ntype: 项目\n---\n原文\n');
			const file = f.rawApp.vault.getAbstractFileByPath(path) as TFile;
			if (source === '外部新建') await f.index.onCreated(file as never);
			f.projects.invalidate();
			const selected = f.projects.byPath(path)!;
			expect(f.projects.selectedFile(selected)).toBe(file);
			await f.change('项目');
			f.contents.set(path, '---\ntype: 会议\n---\n纪要\n');
			f.computed(path);
			expect(f.projects.selectedFile(selected)).toBeUndefined();
			expect(f.projects.affectsFolderLayout(path)).toBe(false);
			expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
			if (source === '插件新建') await f.change(dir);
			f.contents.set(path, '---\ntype: project\n---\n新正文\n');
			f.computed(path);
			if (source === '插件新建') await f.change('项目');
			expect(f.projects.affectsFolderLayout(path)).toBe(true);
			expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
			expect(await f.actions.archiveProject(parentHome)).toBeNull();
			expect(file.path).toBe(path);
		});

	it.each(['移动', '换对象'])('原位恢复项目类型的保护不能跨越%s', async (mode) => {
		const f = await nestedProject(false, false);
		await f.change('项目');
		const file = f.rawApp.vault.getAbstractFileByPath(f.path) as TFile;
		f.contents.set(f.path, '纪要\n');
		f.computed(f.path);
		if (mode === '移动') {
			await f.rawApp.fileManager.renameFile(file, '项目/A/Y.md');
			await f.index.onRenamed(file as never, f.path);
			await f.rawApp.fileManager.renameFile(file, f.path);
			await f.index.onRenamed(file as never, '项目/A/Y.md');
		} else {
			await f.drop();
			f.add(f.path, '纪要\n');
		}
		f.contents.set(f.path, f.data);
		f.computed(f.path);
		expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
	});

	it.each(layouts)('原位恢复后移出主页，旧位按最新确认的正文保护同文副本（中途有未完成读取 %s）', async (pending) => {
		const f = await nestedProject(false, false);
		f.computed(f.path);
		await f.change('项目');
		const file = f.rawApp.vault.getAbstractFileByPath(f.path) as TFile;
		const entered = gate(), read = gate();
		if (pending) f.cachedRead.mockImplementationOnce(async () => {
			entered.release();
			await read.wait;
			return f.data;
		});
		const old = pending ? f.index.onCreated(file as never, 'refresh') : undefined;
		if (pending) await entered.wait;
		f.contents.set(f.path, '会议记录\n');
		f.computed(f.path);
		read.release();
		await old;
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		const restored = f.data + '第二版\n';
		f.contents.set(f.path, restored);
		f.computed(f.path);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		await moveOut(f);
		await f.index.onRenamed(file as never, f.path);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		const copy = f.add(f.path, restored);
		f.computed(f.path);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(copy.path).toBe(f.path);
	});

	it('切根重建迟到的项目正文不能覆盖更新的会议类型', async () => {
		const f = await parentProject(), dir = '项目/A/分部', path = dir + '/X.md';
		const data = '---\ntype: project\n---\n';
		f.add(path, data);
		const entered = gate(), read = gate();
		f.cachedRead.mockImplementation(async (file) => {
			if (file.path !== path) return f.contents.get(file.path)!;
			entered.release();
			await read.wait;
			return data;
		});
		const rebuild = f.change(dir);
		await entered.wait;
		f.contents.set(path, '纪要\n');
		f.computed(path);
		read.release();
		await rebuild;
		expect(f.projects.byPath(path)).toBeUndefined();
		expect(f.projects.affectsFolderLayout(path)).toBe(false);
		await f.change('项目');
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
	});

	for (const stale of layouts) it.each(['纪要\n', '---\ntype: 会议\n---\n纪要\n'])(
		'切入分部重建时核对已有纪要，不登记也不重复读取（缓存仍是项目 ' + stale + '，%s）', async (body) => {
			const f = setup(), dir = '项目/A/分部', path = dir + '/纪要.md';
			f.add(parentHome, '---\ntype: project\n---\n');
			const note = f.add(path, body);
			await start(f);
			const { projects, actions } = f.plugin;
			const { settingsTab } = f.plugin as unknown as { settingsTab: LexDaysSettingTab };
			expect(projects.byPath(parentHome)?.location?.layout).toBe('folder');
			if (stale) f.stale.set(path, { frontmatter: { type: 'project' } } as CachedMetadata);
			f.cachedRead.mockClear();
			await settingsTab.setControlValue('projectFolder', dir);
			expect(projects.byPath(path)).toBeUndefined();
			expect(projects.affectsFolderLayout(path)).toBe(false);
			expect(f.cachedRead.mock.calls.filter(([file]) => file === note)).toHaveLength(1);
			await settingsTab.setControlValue('projectFolder', '项目');
			expect(projects.byPath(parentHome)?.location?.layout).toBe('folder');
			expect(await actions.renameProject(parentHome, 'B')).toBe('项目/B/B.md');
			expect(note.path).toBe('项目/B/分部/纪要.md');
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect(f.contents.get(path)).toBe(body);
		});

	it.each(['跨根未读站先到', '分部立即通知', '分部切回后通知', '分部先读旧位'])(
		'独立主页移入同文旧位仍阻止整夹移动（%s）', async (order) => {
			const f = await nestedProject(false, false);
			const { vault, fileManager } = f.rawApp;
			await f.change('项目');
			const original = await moveOut(f);
			await f.index.onRenamed(original as never, f.path);
			await f.change('项目/A');
			const first = '项目/A/X.md', middle = '项目/A/Y/Y.md';
			const cross = order === '跨根未读站先到', dir = cross ? '资料' : '项目/A/分部', last = dir + '/Z.md';
			if (!cross) { await vault.createFolder(dir); await f.change(dir); }
			const file = f.add(cross ? first : last, f.data);
			const renamed = (from: string) => f.index.onRenamed(file as never, from);
			if (cross) {
				await vault.createFolder('项目/A/Y');
				await f.index.onCreated(file as never);
				f.computed(first);
				await fileManager.renameFile(file, middle);
				f.projects.invalidate();
				expect(f.projects.selectForMove(middle)?.file).toBe(file);
				await f.change(dir);
				await fileManager.renameFile(file, last);
			}
			f.computed(last);
			expect(f.projects.selectForMove(last)?.file).toBe(file);
			await fileManager.renameFile(file, f.path);
			if (order === '分部立即通知') await renamed(last);
			await f.change('项目');
			if (order === '分部先读旧位') f.computed(f.path);
			if (cross) { await renamed(middle); await renamed(first); }
			if (order !== '分部立即通知') await renamed(last);
			expect(f.projects.affectsFolderLayout(f.path)).toBe(true);
			expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
			f.computed(f.path);
			expect(await f.actions.renameProject(parentHome, 'B')).toBeNull();
			expect(await f.actions.archiveProject(parentHome)).toBeNull();
			expect(vault.getAbstractFileByPath(f.path)).toBe(file);
			expect(vault.getAbstractFileByPath('资料/C.md')).toBe(original);
		});

	it.each(['项目/A/Y/Y.md', '项目/A/Y.md'])('未读中间站 %s 的改名通知先到，仍按原根保护独立主页', async (middle) => {
		const f = await nestedProject(false, false);
		const { vault, fileManager } = f.rawApp;
		await f.change('项目');
		const original = await moveOut(f);
		await f.index.onRenamed(original as never, f.path);
		await f.change('项目/A');
		await vault.createFolder('项目/A/Y');
		const first = '项目/A/X.md', last = '项目/A/Z.md', file = f.add(first, f.data);
		await f.index.onCreated(file as never);
		f.computed(first);
		await fileManager.renameFile(file, middle);
		await fileManager.renameFile(file, last);
		f.computed(last);
		expect(f.projects.selectForMove(last)?.file).toBe(file);
		await fileManager.renameFile(file, f.path);
		await f.change('项目');
		for (const from of [middle, first, last]) {
			await f.index.onRenamed(file as never, from);
			expect(f.projects.affectsFolderLayout(f.path)).toBe(true);
		}
		f.computed(f.path);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(vault.getAbstractFileByPath(f.path)).toBe(file);
		expect(vault.getAbstractFileByPath('资料/C.md')).toBe(original);
		expect([f.contents.get(f.path), f.contents.get(original.path)]).toEqual([f.data, f.data]);
	});

	for (const source of ['插件新建', '外部新建', '仅名录识别']) it.each(layouts)('分部独立主页阻止上级菜单和整夹移动（' + source + '，同名夹 %s）', async (folder) => {
		const f = await parentProject(), root = '项目/A/分部';
		const path = root + (folder ? '/X/X.md' : '/X.md');
		if (source === '仅名录识别') await f.change('项目/A');
		await f.rawApp.vault.createFolder(root);
		await f.change(root);
		f.plugin.settings.createProjectFolder = folder;
		if (source === '插件新建') expect(await f.actions.createProject('X')).toBe(path);
		else f.add(path, '---\ntype: project\n---\n原文\n');
		const file = f.rawApp.vault.getAbstractFileByPath(path);
		if (source === '仅名录识别') f.projects.invalidate();
		else f.computed(path);
		expect(f.projects.selectForMove(path)?.file).toBe(file);
		await f.change('项目');
		f.computed(path);
		const parent = f.projects.byPath(parentHome)!;
		expect(parent.location?.layout).toBe('external');
		openProjectMenu(f.plugin, parent, { x: 0, y: 0 });
		const offered = ProjectMenu.latest.items.map((item) => item.title);
		expect(offered).not.toContain('改名');
		expect(offered).not.toContain('归档');
		expect(await f.actions.renameProject(parentHome, 'B')).toBeNull();
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(f.rawApp.fileManager.renameFile).not.toHaveBeenCalled();
		expect(f.rawApp.vault.getAbstractFileByPath(path)).toBe(file);
	});

	it('深层独立主页重建时先拦住整夹移动，正文确认为普通笔记后再放行', async () => {
		const f = await parentProject(), root = '项目/A/分部/小组';
		await f.rawApp.vault.createFolder(root);
		await f.change(root);
		const path = (await f.actions.createProject('X'))!;
		const old = f.rawApp.vault.getAbstractFileByPath(path) as TFile;
		await f.change('项目');
		await f.rawApp.fileManager.trashFile(old);
		f.emit('delete', old);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		const { next, finish } = await delayedCreate({ ...f, path, data: '纪要\n' });
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		await finish();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		expect(await f.actions.renameProject(parentHome, 'B')).toBe('项目/B/B.md');
		expect(next.path).toBe('项目/B/分部/小组/X.md');
	});

	for (const root of ['项目/A', '项目/A/分部']) for (const when of ['切回前', '切回后']) it.each(['会议', '普通笔记'])(
		root + ' 的外部主页在' + when + '改为%s后恢复上级归档，撤销时保留最新正文', async (kind) => {
			const f = await parentProject(), path = root + '/X.md';
			if (root !== '项目/A') await f.rawApp.vault.createFolder(root);
			await f.change(root);
			const file = f.add(path, '---\ntype: project\n---\n原文\n');
			await f.index.onCreated(file as never);
			f.computed(path);
			const old = f.projects.byPath(path)!;
			expect(f.projects.selectForMove(old)?.file).toBe(file);
			if (when === '切回后') {
				await f.change('项目');
				expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
			}
			const body = kind === '会议' ? '---\ntype: 会议\n---\n纪要\n' : '纪要\n';
			f.contents.set(path, body);
			const refresh = vi.spyOn(f.plugin, 'refresh');
			f.computed(path);
			expect(refresh).toHaveBeenCalled();
			if (when === '切回前') {
				expect(f.projects.byPath(path)).toBeUndefined();
				await f.change('项目');
			}
			expect(f.projects.selectedFile(old)).toBeUndefined();
			expect(f.projects.byPath(path)).toBeUndefined();
			const parent = f.projects.byPath(parentHome)!;
			expect(parent.location?.layout).toBe('folder');
			openProjectMenu(f.plugin, parent, { x: 0, y: 0 });
			const archive = vi.spyOn(f.actions, 'archiveProject');
			ProjectMenu.latest.items.find((item) => item.title === '归档')!.click!();
			expect(await archive.mock.results.at(-1)!.value).toBe('项目/归档/A/A.md');
			expect(file.path).toBe(path.replace('项目/A/', '项目/归档/A/'));
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect(f.rawApp.vault.getAbstractFileByPath(path)).toBe(file);
			expect(f.contents.get(path)).toBe(body);
		});

	it('外部主页的旧读取晚于原地更新，过时的普通正文不能解除保护', async () => {
		const f = await parentProject(), path = '项目/A/X.md';
		await f.change('项目/A');
		const file = f.add(path, '纪要\n');
		const entered = gate(), read = gate();
		f.cachedRead.mockImplementationOnce(async () => {
			entered.release();
			await read.wait;
			return '纪要\n';
		});
		const pending = f.index.onCreated(file as never);
		await entered.wait;
		f.contents.set(path, '---\ntype: project\n---\n原文\n');
		f.computed(path);
		expect(f.projects.selectForMove(path)?.file).toBe(file);
		await f.change('项目');
		read.release();
		await pending;
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.renameProject(parentHome, 'B')).toBeNull();
		expect(file.path).toBe(path);
	});

	for (const upper of ['项目/A', '项目']) it.each(['flat', 'folder'])(
		'切到 ' + upper + ' 原地刷新分部主页，切回后立即可选并按最新正文归档（%s）', async (layout) => {
			const withSibling = upper === '项目';
			const f = withSibling ? await nestedProject(false, false) : await parentProject();
			const root = '项目/A/分部', relative = layout === 'flat' ? 'X.md' : 'X/X.md';
			const path = root + '/' + relative, archived = root + '/归档/' + relative;
			await f.rawApp.vault.createFolder(root);
			await f.change(root);
			const text = '---\ntype: project\n---\n原文\n', file = f.add(path, text);
			if (!withSibling) await f.index.onCreated(file as never);
			f.computed(path);
			expect(f.projects.selectForMove(path)?.file).toBe(file);

			await f.change(upper);
			const updated = text + '补充记录\n';
			f.contents.set(path, updated);
			f.computed(path);
			await f.change(root);
			expect(f.projects.byPath(path)?.location?.layout).toBe(layout);
			expect(f.projects.selectForMove(path)?.file).toBe(file);
			f.computed(path);
			expect(f.projects.selectForMove(path)?.file).toBe(file);
			expect(await f.actions.archiveProject(path)).toBe(archived);
			expect(f.rawApp.vault.getAbstractFileByPath(archived)).toBe(file);
			expect(f.contents.get(archived)).toBe(updated);
		});

	it.each(['项目/A/Z.md', '项目/A/Y/Y.md'])('连续经过两个主页，未读旧位时先收到较早的改名通知（第二站 %s）', async (second) => {
		const f = await nestedProject(false, false);
		const { vault, fileManager } = f.rawApp;
		await f.change('项目');
		const original = await moveOut(f);
		await f.index.onRenamed(original as never, f.path);
		await f.change('项目/A');
		const first = '项目/A/X.md', file = f.add(first, f.data);
		if (second === '项目/A/Y/Y.md') {
			await vault.createFolder('项目/A/Y');
			await f.index.onCreated(file as never);
		}
		f.computed(first);
		expect(f.projects.selectForMove(first)?.file).toBe(file);
		await fileManager.renameFile(file, second);
		f.computed(second);
		expect(f.projects.selectForMove(second)?.file).toBe(file);

		await fileManager.renameFile(file, f.path);
		await f.change('项目');
		for (const from of [first, second]) {
			await f.index.onRenamed(file as never, from);
			expect(f.projects.affectsFolderLayout(f.path)).toBe(true);
		}
		f.computed(f.path);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(vault.getAbstractFileByPath(f.path)).toBe(file);
		expect(vault.getAbstractFileByPath('资料/C.md')).toBe(original);
		expect([f.contents.get(f.path), f.contents.get(original.path)]).toEqual([f.data, f.data]);
	});

	async function expectChildAtOldHome(f: Awaited<ReturnType<typeof nestedProject>>, file: TFile) {
		await f.change('项目');
		f.computed(f.path);
		expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
		expect(f.projects.byPath(f.path)).toBeUndefined();
		expect(f.projects.selectForMove(f.path)).toBeUndefined();
		expect(await f.actions.archiveProject(f.path, false)).toBeNull();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
		expect(f.rawApp.vault.getAbstractFileByPath(f.path.replace('项目/A/', '项目/归档/A/'))).toBe(file);
		expect(f.contents.get(file.path)).toBe(f.data);
	}

	it.each(['先读旧位', '收到创建', '原主页通知最后到'])('独立主页经纪要移入归档旧位，按最后的子文档来源处理（%s）', async (order) => {
		const f = await nestedProject(false, true);
		await f.change('项目');
		const original = await moveOut(f);
		await f.index.onRenamed(original as never, f.path);
		await f.change('项目/A');
		const source = '项目/A/X.md', file = f.add(source, f.data);
		if (order === '收到创建') await f.index.onCreated(file as never);
		f.computed(source);
		expect(f.projects.selectForMove(source)?.file).toBe(file);
		await f.rawApp.vault.createFolder('项目/A/文档');
		await f.rawApp.fileManager.renameFile(file, minutes);
		const late = order === '原主页通知最后到';
		if (!late) await f.index.onRenamed(file as never, source);
		f.computed(minutes);
		expect(f.projects.byPath(minutes)).toBeUndefined();
		await f.rawApp.fileManager.renameFile(file, f.path);
		if (!late) f.computed(f.path);
		await f.index.onRenamed(file as never, minutes);
		if (late) await f.index.onRenamed(file as never, source);
		await expectChildAtOldHome(f, file);
		expect(f.contents.get(original.path)).toBe(f.data);
	});

	for (const original of layouts) it.each(['顺序', '回程先读', '去程迟到'])(
		'已确认的主页移到纪要并读到正文后再移回（%s，原生新建 ' + original + '）', async (order) => {
			const f = await nestedProject(true, true);
			const { vault, fileManager } = f.rawApp;
			if (!original) {
				await f.drop();
				await f.index.onCreated(f.add(f.path, f.data) as never);
			}
			const file = vault.getAbstractFileByPath(f.path) as TFile;
			if (original) await f.index.onRenamed(file as never, f.path.replace('/归档/', '/'));
			f.computed(f.path);
			expect(f.projects.selectForMove(f.path)?.file).toBe(file);
			await f.change('项目');
			await vault.createFolder('项目/A/文档');
			await fileManager.renameFile(file, minutes);
			if (order !== '去程迟到') await f.index.onRenamed(file as never, f.path);
			f.computed(minutes);
			expect(f.projects.selectForMove(minutes)).toBeUndefined();
			await fileManager.renameFile(file, f.path);
			if (order === '回程先读') f.computed(f.path);
			await f.index.onRenamed(file as never, minutes);
			if (order === '去程迟到') await f.index.onRenamed(file as never, f.path);
			await expectChildAtOldHome(f, file);
		});

	it.each(['直接移入', '回程同名', '回程不同名'])('切回上级后才收到已读主页来源，原对象仍独立（%s）', async (kind) => {
		const direct = kind === '直接移入';
		const source = direct ? '项目/A/X/X.md' : '项目/A/归档/X.md';
		const f = await replaceFrom(source, true, !direct);
		const steps: string[] = [];
		if (!direct) {
			for (const name of [kind === '回程同名' ? 'X' : 'Z', null, 'Y']) {
				const target = await (name ? f.actions.renameProject(f.path, name) : f.actions.archiveProject(f.path, false));
				expect(target).toBeTruthy();
				steps.push(f.path, target!);
				await vi.mocked(showToast).mock.calls.at(-1)![1]!();
				expect(f.other.path).toBe(f.path);
			}
		}
		await f.change('项目');
		steps.reverse().splice(steps.length / 2, 0, source);
		for (const from of steps) {
			await f.renamed(from);
			f.computed(f.path);
			expect(f.projects.affectsFolderLayout(f.path)).toBe(true);
		}
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(f.rawApp.vault.getAbstractFileByPath(f.path)).toBe(f.other);
		expect([f.contents.get(f.path), f.contents.get('资料/C.md')]).toEqual([f.data, f.data]);
	});

	for (const late of layouts) it.each(['项目/A/X.md', '项目/X/X.md'])(
		'子文档后来在新主页 %s 读到正文，切根后仍认此次来源（去程迟到 ' + late + '）', async (next) => {
			const f = await replaceFrom(minutes, false);
			await f.renamed(minutes);
			f.computed(f.path);
			expect(f.projects.selectForMove(f.path)).toBeUndefined();
			const outside = next === '项目/X/X.md';
			if (outside) {
				await f.change('项目');
				await f.rawApp.vault.createFolder('项目/X');
			}
			await f.rawApp.fileManager.renameFile(f.other, next);
			if (!late) await f.renamed(f.path);
			f.computed(next);
			expect(f.projects.selectForMove(next)?.file).toBe(f.other);
			await f.rawApp.fileManager.renameFile(f.other, f.path);
			await f.change(outside ? '项目/A' : '项目');
			await f.renamed(next);
			if (late) await f.renamed(f.path);
			await f.change('项目');
			expect(f.projects.affectsFolderLayout(f.path)).toBe(true);
			expect(await f.actions.archiveProject(parentHome)).toBeNull();
			expect(f.other.path).toBe(f.path);
		});

	it('两次从同一主页移到纪要，补齐两条迟到通知后仍可确认下一次真实移入', async () => {
		const source = '项目/A/X.md';
		const f = await replaceFrom(source, true);
		const move = (path: string) => f.rawApp.fileManager.renameFile(f.other, path);
		await f.rawApp.vault.createFolder('项目/A/文档');
		await move(minutes);
		await f.renamed(f.path);
		f.computed(minutes);
		await move(source);
		f.computed(source);
		expect(f.projects.selectForMove(source)?.file).toBe(f.other);
		await f.renamed(minutes);
		await move(minutes);
		f.computed(minutes);
		await move(f.path);
		await f.renamed(minutes);
		for (let i = 0; i < 2; i++) {
			await f.renamed(source);
			expect(f.projects.byPath(f.path)).toBeUndefined();
			expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
		}
		await move(source);
		await move(f.path);
		await f.renamed(source);
		await f.renamed(f.path);
		expect(f.projects.selectForMove(f.path)?.file).toBe(f.other);
		await f.change('项目');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
	});

	it.each(['项目/A/X.md', '项目/A/X/X.md'])('去程刚落位时收到独立主页 %s 的移入通知，撤销后仍保护原对象', async (source) => {
		const f = await replaceFrom(source, true);
		const { renameFile } = f.rawApp.fileManager;
		const move = renameFile.getMockImplementation()!;
		renameFile.mockImplementationOnce(async (file, to) => {
			await move(file, to);
			await f.renamed(source);
			f.computed(to);
		});
		const target = '项目/A/会议.md';
		expect(await f.actions.renameProject(f.path, '会议')).toBe(target);
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		await f.change('项目');
		await f.renamed(f.path);
		await f.renamed(target);
		f.computed(f.path);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(f.rawApp.vault.getAbstractFileByPath(f.path)).toBe(f.other);
		expect(f.original.path).toBe('资料/C.md');
		expect([f.contents.get(f.path), f.contents.get(f.original.path)]).toEqual([f.data, f.data]);
	});

	for (const archived of layouts) it.each(['撤销前', '撤销后'])(
		'原主页与回程同名，%s先收到一条同名通知，切回上级后仍认原主页（归档 ' + archived + '）', async (when) => {
			const source = archived ? '项目/A/归档/X.md' : '项目/A/X.md';
			const f = await replaceFrom(source, true, archived);
			expect(await f.actions.renameProject(f.path, 'X')).toBe(source);
			if (when === '撤销前') await f.renamed(source);
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect(f.other.path).toBe(f.path);
			if (when === '撤销后') await f.renamed(source);
			f.computed(f.path);
			await f.change('项目');
			await f.renamed(source);
			await f.renamed(f.path);
			f.computed(f.path);
			expect(f.projects.affectsFolderLayout(f.path)).toBe(true);
			expect(await f.actions.renameProject(parentHome, 'B')).toBeNull();
			expect(f.rawApp.vault.getAbstractFileByPath(f.path)).toBe(f.other);
			expect([f.contents.get(f.path), f.contents.get('资料/C.md')]).toEqual([f.data, f.data]);
		});

	it('没有在原位置读到独立主页时，即时回程通知不能替迟到的会议来源作证', async () => {
		const source = '项目/A/会议.md';
		const f = await replaceFrom(source, false);
		const { renameFile } = f.rawApp.fileManager;
		const move = renameFile.getMockImplementation()!;
		renameFile.mockImplementation(async (file, to) => {
			const from = file.path;
			await move(file, to);
			await f.renamed(from);
		});
		expect(await f.actions.renameProject(f.path, '会议')).toBe(source);
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		renameFile.mockImplementation(move);
		await f.change('项目');
		await f.renamed(source);
		expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
		expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
		expect(f.other.path).toBe('项目/归档/A/C.md');
	});

	it.each(layouts)('两轮改名撤销后逆序补发，只有超出主动步骤的同名通知才能确认来源（有额外通知 %s）', async (extra) => {
		const source = '项目/A/X.md';
		const f = await replaceFrom(source, true);
		for (const name of ['X', 'Y']) {
			expect(await f.actions.renameProject(f.path, name)).toBe('项目/A/' + name + '.md');
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		}
		await f.renamed(source);
		await f.change('项目');
		await f.renamed('项目/A/Y.md');
		await f.renamed(f.path);
		if (extra) await f.renamed(source);
		await f.renamed(f.path);
		await f.renamed('项目/A/文档/纪要.md');
		f.computed(f.path);
		expect(f.projects.affectsFolderLayout(f.path)).toBe(extra);
		expect(await f.actions.archiveProject(parentHome)).toBe(extra ? null : '项目/归档/A/A.md');
		expect(f.other.path).toBe(extra ? f.path : '项目/归档/A/C.md');
	});

	it.each(['去程落位', '撤销前', '回程落位'])('%s收到子文档来源，撤销仍能归位且刷新后不再单列', async (when) => {
		const source = '项目/A/文档/纪要.md', target = '项目/A/归档/会议.md';
		const f = await replaceFrom(source, false, true);
		const { renameFile } = f.rawApp.fileManager;
		const move = renameFile.getMockImplementation()!;
		renameFile.mockImplementation(async (file, to) => {
			const from = file.path;
			await move(file, to);
			await f.renamed(from);
			if (when === (to === target ? '去程落位' : '回程落位')) await f.renamed(source);
		});
		expect(await f.actions.renameProject(f.path, '会议')).toBe(target);
		if (when === '撤销前') await f.renamed(source);
		if (when !== '回程落位') {
			f.computed(target);
			expect(f.projects.affectsFolderLayout(target)).toBe(false);
			expect(f.projects.selectForMove(target)).toBeUndefined();
		}
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		renameFile.mockImplementation(move);
		expect(f.other.path).toBe(f.path);
		expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
		await f.change('项目');
		f.computed(f.path);
		expect(f.projects.byPath(f.path)).toBeUndefined();
		expect(f.projects.selectForMove(f.path)).toBeUndefined();
		expect(await f.actions.archiveProject(f.path, false)).toBeNull();
		expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
		expect(f.rawApp.vault.getAbstractFileByPath('项目/归档/A/归档/C.md')).toBe(f.other);
		expect([f.contents.get(f.other.path), f.contents.get('资料/C.md')]).toEqual([f.data, f.data]);
	});

	it.each(['创建', '切回上级后创建', '独立主页移入'])('同一对象后来收到%s通知，解除先前的子文档归属', async (event) => {
		const source = '项目/A/文档/纪要.md';
		const f = await replaceFrom(source, false);
		await f.renamed(source);
		f.computed(f.path);
		expect(f.projects.selectForMove(f.path)).toBeUndefined();
		if (event === '切回上级后创建') await f.change('项目');
		if (event !== '独立主页移入') await f.index.onCreated(f.other as never);
		else {
			const next = '项目/A/X.md';
			await f.rawApp.fileManager.renameFile(f.other, next);
			await f.rawApp.fileManager.renameFile(f.other, f.path);
			await f.renamed(next);
		}
		f.computed(f.path);
		if (event !== '切回上级后创建') expect(f.projects.selectForMove(f.path)?.file).toBe(f.other);
		await f.change('项目');
		expect(await f.actions.archiveProject(parentHome)).toBeNull();
		expect(f.other.path).toBe(f.path);
	});

	for (const late of layouts) it.each(['会议.md', '会议/会议.md', '归档/会议.md', '归档/会议/会议.md'])(
		'漏收创建通知的 %s 移入同文归档旧位后不能单独取消归档（移出通知后到 ' + late + '）', async (relative) => {
			const f = await nestedProject(false, true);
			await f.change('项目');
			const source = '项目/A/' + relative;
			const meeting = f.add(source, f.data);
			if (relative.startsWith('归档/')) {
				// 旧归档可能被临时列出，列出本身不能证明主动登记过。
				f.projects.invalidate();
				f.projects.list(true);
			}
			const original = await moveOut(f);
			if (!late) await f.index.onRenamed(original as never, f.path);
			await f.rawApp.fileManager.renameFile(meeting, f.path);
			await f.index.onRenamed(meeting as never, source);
			if (late) await f.index.onRenamed(original as never, f.path);
			expect(f.projects.byPath(f.path)).toBeUndefined();
			expect(f.projects.selectForMove(f.path)).toBeUndefined();
			expect(await f.actions.archiveProject(f.path, false)).toBeNull();
			expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
			expect(meeting.path).toBe('项目/归档/A/归档/C.md');
			expect(original.path).toBe('资料/C.md');
			expect(f.contents.get(meeting.path)).toBe(f.data);
		});

	it('撤销改名后迟到的会议来源仍然有效，同文确认不能变成主动登记', async () => {
		const f = await nestedProject(true, true);
		await f.change('项目');
		const original = await moveOut(f);
		await f.index.onRenamed(original as never, f.path);
		const source = '项目/A/会议.md';
		const meeting = f.add(source, f.data);
		await f.rawApp.fileManager.renameFile(meeting, f.path);
		f.computed(f.path);
		await f.change('项目/A');
		expect(await f.actions.renameProject(f.path, 'D')).toBe('项目/A/归档/D/D.md');
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(meeting.path).toBe(f.path);
		await f.change('项目');
		await f.index.onRenamed(meeting as never, source);
		expect(f.projects.byPath(f.path)).toBeUndefined();
		expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
		expect(meeting.path).toBe('项目/归档/A/归档/C/C.md');
	});

	for (const folder of layouts) for (const immediate of layouts) it.each(folder ? ['目录拒绝', '索引失败', '撤销'] : ['索引失败', '撤销'])(
		(folder ? '同名目录' : '平铺') + '改名%s后，原会议来源与回程路径重合（即时通知 ' + immediate + '）', async (mode) => {
			const f = await nestedProject(folder, true);
			await f.change('项目');
			const original = await moveOut(f);
			await f.index.onRenamed(original as never, f.path);
			const source = f.path.replace(/C\.md$/, '会议.md');
			const meeting = f.add(source, f.data);
			const { renameFile } = f.rawApp.fileManager;
			await renameFile(meeting, f.path);
			f.computed(f.path);
			await f.change('项目/A');
			const move = renameFile.getMockImplementation()!;
			renameFile.mockImplementation(async (entry, to) => {
				const before = meeting.path;
				if (entry !== meeting && mode === '目录拒绝') throw new Error('refused');
				await move(entry, to);
				if (immediate) await f.index.onRenamed(meeting as never, before);
			});
			if (mode === '索引失败') vi.spyOn(f.index, 'refreshProjectPaths').mockRejectedValueOnce(new Error('index'));
			const target = await f.actions.renameProject(f.path, '会议');
			if (mode === '撤销') {
				expect(target).toBeTruthy();
				await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			} else expect(target).toBeNull();
			expect(renameFile).toHaveBeenCalledWith(meeting, source);
			renameFile.mockImplementation(move);
			expect(meeting.path).toBe(f.path);
			await f.change('项目');
			// 没有来源通知前，恢复副本仍应拦住父目录。
			expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
			await f.index.onRenamed(meeting as never, source);
			f.computed(f.path);
			expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
			expect(f.projects.byPath(f.path)).toBeUndefined();
			expect(f.projects.selectForMove(f.path)).toBeUndefined();
			expect(await f.actions.archiveProject(f.path, false)).toBeNull();
			expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
			expect(meeting.path).toBe(f.path.replace('项目/A/', '项目/归档/A/'));
			expect(original.path).toBe('资料/C.md');
			expect([f.contents.get(meeting.path), f.contents.get(original.path)]).toEqual([f.data, f.data]);
		});

	it.each(['创建', '实际根移入', '写回并撤销'])('先收到同文 changed，再收到%s，按真实来源判断归属', async (mode) => {
		const f = await nestedProject(false, true);
		await f.change('项目');
		const original = await moveOut(f);
		await f.index.onRenamed(original as never, f.path);
		const source = '项目/A/归档/会议.md';
		const copy = f.add(mode === '创建' ? f.path : source, f.data);
		if (copy.path !== f.path) await f.rawApp.fileManager.renameFile(copy, f.path);
		f.computed(f.path);
		if (mode === '创建') {
			const create = vi.spyOn(f.index, 'onCreated');
			f.emit('create', copy);
			await create.mock.results.at(-1)!.value;
		}
		await f.change('项目/A');
		if (mode === '实际根移入') await f.index.onRenamed(copy as never, source);
		if (mode === '写回并撤销') {
			expect(await f.actions.setProjectStatus(f.path, 'paused')).toBe(true);
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		}
		expect(await f.actions.renameProject(f.path, '会议')).toBe(source);
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		await f.change('项目');
		await f.index.onRenamed(copy as never, source);
		expect(f.projects.affectsFolderLayout(f.path)).toBe(mode !== '写回并撤销');
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe(mode === '写回并撤销' ? 'folder' : 'external');
		expect(f.contents.get(f.path)).toBe(f.data);
	});

	for (const reverse of layouts) it.each(['撤销前', '撤销归位时', '回滚归位时'])(
		'副本在%s收到创建，补发往返通知不能让父项目带走副本（倒序 ' + reverse + '）', async (timing) => {
			const f = await nestedProject(false, false);
			await f.change('项目');
			const original = await moveOut(f);
			await f.index.onRenamed(original as never, f.path);
			const target = '项目/A/会议.md';
			// 目标曾属于会议，必须核销真实回程，不能仅凭创建忽略已知子文档来源。
			const previous = f.add(target, '会议记录');
			await f.index.onCreated(previous as never);
			const { renameFile, trashFile } = f.rawApp.fileManager;
			await trashFile(previous);
			f.emit('delete', previous);
			const copy = f.add(f.path, f.data);
			f.computed(f.path);
			await f.change('项目/A');
			const confirm = async () => {
				await f.index.onCreated(copy as never);
				f.computed(copy.path);
			};
			const move = renameFile.getMockImplementation()!;
			renameFile.mockImplementation(async (entry, to) => {
				await move(entry, to);
				if (to === f.path && timing !== '撤销前') await confirm();
			});
			if (timing === '回滚归位时') vi.spyOn(f.index, 'refreshProjectPaths').mockRejectedValueOnce(new Error('index'));
			const renamed = await f.actions.renameProject(f.path, '会议');
			if (timing === '回滚归位时') expect(renamed).toBeNull();
			else {
				expect(renamed).toBe(target);
				if (timing === '撤销前') await confirm();
				await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			}
			renameFile.mockImplementation(move);
			expect(copy.path).toBe(f.path);
			await f.change('项目');
			for (const from of reverse ? [target, f.path] : [f.path, target]) await f.index.onRenamed(copy as never, from);
			f.computed(f.path);
			expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
			expect(await f.actions.archiveProject(parentHome)).toBeNull();
			expect([original.path, copy.path]).toEqual(['资料/C.md', f.path]);
			expect([f.contents.get(original.path), f.contents.get(copy.path)]).toEqual([f.data, f.data]);
		});

	for (const folder of layouts) it.each(['会议', '平铺主页', '同名夹主页'])(
		'切入后首次 changed 仍按实际来源区分%s（同名夹 ' + folder + '）', async (kind) => {
			const f = await nestedProject(folder, true);
			await f.change('项目');
			const original = await moveOut(f);
			await f.index.onRenamed(original as never, f.path);
			const child = kind === '会议';
			const source = child ? f.path.replace(/C\.md$/, folder ? '会议.md' : '纪要/会议.md')
				: kind === '平铺主页' ? '项目/A/X.md' : '项目/A/X/X.md';
			const other = f.add(source, f.data);
			await f.rawApp.fileManager.renameFile(other, f.path);
			await f.change('项目/A');
			f.computed(f.path);
			if (!child) await f.index.onRenamed(other as never, source);
			const target = await f.actions.renameProject(f.path, 'D');
			expect(target).toBeTruthy();
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect(other.path).toBe(f.path);
			// 切回上级前先补发主动步骤，不能用通知到达时的根目录推断原始来源。
			await f.index.onRenamed(other as never, target!);
			await f.change('项目');
			await f.index.onRenamed(other as never, child ? source : '项目/A/纪要/会议.md');
			f.computed(f.path);
			expect(f.projects.affectsFolderLayout(f.path)).toBe(!child);
			if (child) {
				expect(f.projects.byPath(f.path)).toBeUndefined();
				expect(f.projects.selectForMove(f.path)).toBeUndefined();
				expect(await f.actions.archiveProject(f.path, false)).toBeNull();
				expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
				expect(other.path).toBe(f.path.replace('项目/A/', '项目/归档/A/'));
			} else {
				expect(await f.actions.archiveProject(parentHome)).toBeNull();
				expect(other.path).toBe(f.path);
			}
			expect(original.path).toBe('资料/C.md');
			expect([f.contents.get(original.path), f.contents.get(other.path)]).toEqual([f.data, f.data]);
		});

	for (const gap of layouts) it.each(layouts)('旧位核实前禁止移动父目录或单独取消归档（已通知移出 ' + gap + '，原文副本 %s）', async (copy) => {
		const f = await nestedProject(false, true);
		await f.change('项目');
		const original = await moveOut(f);
		if (gap) {
			await f.index.onRenamed(original as never, f.path);
			expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
			expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		}
		const { finish } = await delayedCreate(f, copy ? f.data : '---\ntype: project\n---\n会议记录\n');
		const parent = f.projects.selectForMove(parentHome);
		const pending = f.projects.selectForMove(f.path);
		await finish();
		expect(parent).toBeUndefined();
		expect(pending).toBeUndefined();
		expect(!!f.projects.selectForMove(f.path)).toBe(copy);
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe(copy ? 'external' : 'folder');
	});

	for (const order of ['移出后放回', '移出通知中放回', '先通知移出', '后通知移出']) it.each(
		['普通记录', '带项目类型的会议', '原会议', '过期副本', '最新副本'])(
		'移出后由%s占用归档旧位（' + order + '）', async (kind) => {
			const f = await nestedProject(true, true);
			await f.change('项目');
			await f.drop();
			const latest = f.data + '修改后的目标\n';
			const child = '项目/A/会议.md';
			// 已知子文档即使正文与主页相同，也不继承独立归档身份。
			const meeting = kind === '原会议' ? f.add(child, latest) : undefined;
			if (meeting) {
				await f.index.onCreated(meeting as never);
				await f.change('项目/A');
				await f.change('项目');
				expect(f.projects.byPath(child)).toBeUndefined();
			}
			const c = await delayedCreate(f);
			await c.finish();
			f.contents.set(f.path, latest);
			f.computed(f.path);
			await moveOut(f);
			const moved = () => f.index.onRenamed(c.next as never, f.path);
			if (order === '移出后放回') await moved();
			const pending = order === '移出通知中放回' ? moved() : undefined;
			const content = kind === '普通记录' ? '会议记录\n'
				: kind === '带项目类型的会议' ? '---\ntype: project\n---\n会议记录\n'
				: kind === '过期副本' ? f.data : latest;
			if (meeting) await f.rawApp.fileManager.renameFile(meeting, f.path);
			const occupant = meeting ?? f.add(f.path, content);
			if (order === '先通知移出') await moved();
			if (meeting) await f.index.onRenamed(meeting as never, child);
			else await f.index.onCreated(occupant as never);
			f.computed(f.path);
			if (order === '后通知移出') await moved();
			await pending;
			expect(c.next.path).toBe('资料/C.md');
			expect(f.contents.get(c.next.path)).toBe(latest);
			if (kind === '最新副本') {
				expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
				expect(await f.actions.archiveProject(parentHome)).toBeNull();
				expect(occupant.path).toBe(f.path);
			} else {
				expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
				expect(f.projects.byPath(f.path)).toBeUndefined();
				expect(f.projects.selectForMove(f.path)).toBeUndefined();
				expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
				expect(occupant.path).toBe('项目/归档/A/归档/C/C.md');
			}
			expect(f.contents.get(occupant.path)).toBe(content);
		});

	it('从外部移动父目录也清理已删除的主页空位', async () => {
		const f = await nestedProject(false, false);
		await f.change('项目');
		await f.drop();
		const dir = f.rawApp.vault.getAbstractFileByPath('项目/A')!;
		await f.rawApp.fileManager.renameFile(dir, '项目/D');
		f.emit('rename', dir, '项目/A');
		expect(f.projects.affectsFolderLayout('项目/D/C.md')).toBe(false);
	});

	for (const rename of layouts) it.each(layouts)(
		'父目录' + (rename ? '改名' : '归档') + '后才收到原主页移出通知，同文新文件随父目录再次移动（先收到创建通知 %s）', async (early) => {
			const f = await nestedProject(false, false);
			await f.change('项目');
			const original = await moveOut(f);
			f.computed(parentHome);
			expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
			const dest = rename ? '项目/D' : '项目/归档/A';
			const parent = rename ? '项目/D/D.md' : '项目/归档/A/A.md';
			const { fileManager } = f.rawApp;
			const move = fileManager.renameFile.getMockImplementation()!;
			let next!: TFile;
			fileManager.renameFile.mockImplementation(async (entry, to) => {
				await move(entry, to);
				if (to !== dest) return;
				next = f.add(dest + '/C.md', f.data);
				if (early) await f.index.onCreated(next as never);
				f.emit('rename', entry, '项目/A');
			});
			expect(await (rename ? f.actions.renameProject(parentHome, 'D') : f.actions.archiveProject(parentHome))).toBe(parent);
			await f.index.onRenamed(original as never, f.path);
			if (!early) await f.index.onCreated(next as never);
			f.computed(next.path);
			expect(f.projects.affectsFolderLayout(next.path)).toBe(false);
			expect(f.projects.byPath(next.path)).toBeUndefined();
			expect(await f.actions.archiveProject(parent, rename)).toBe(rename ? '项目/归档/D/D.md' : parentHome);
			expect(next.path).toBe(rename ? '项目/归档/D/C.md' : f.path);
			expect(original.path).toBe('资料/C.md');
			expect(f.contents.get(original.path)).toBe(f.data);
			expect(f.contents.get(next.path)).toBe(f.data);
		});

	it.each([false, true])('整夹移动刚落盘，原空位的快照不能跟随目录（立即收到新文件通知 %s）', async (immediate) => {
		const f = await nestedProject(true, true);
		await f.change('项目');
		const { fileManager } = f.rawApp;
		const original = await moveOut(f);
		await f.index.onRenamed(original as never, f.path);
		const path = '项目/归档/A/归档/C/C.md';
		const move = fileManager.renameFile.getMockImplementation()!;
		fileManager.renameFile.mockImplementationOnce(async (entry, to) => {
			await move(entry, to);
			const meeting = f.add(path, f.data);
			if (immediate) await f.index.onCreated(meeting as never);
		});
		expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
		f.computed(path);
		expect(f.projects.affectsFolderLayout(path)).toBe(false);
		expect(f.projects.byPath(path)).toBeUndefined();
		expect(f.projects.byPath('项目/归档/A/A.md')?.location?.layout).toBe('folder');
	});

	it.each([false, true])('改名时旧位置已被占用，立即保护新位置（原读取已结束 %s）', async (completed) => {
		const f = await nestedProject(false, false);
		await f.change('项目');
		const b = '项目/B/B.md';
		f.add(b, '---\ntype: project\n---\n');
		f.projects.invalidate();
		expect(f.projects.byPath(b)?.location?.layout).toBe('folder');
		await f.change('项目/B');
		const target = (await f.actions.createProject('D'))!;
		expect(target).toBe('项目/B/D.md');
		await f.change('项目');
		const old = f.rawApp.vault.getAbstractFileByPath(target) as TFile;
		await f.rawApp.fileManager.trashFile(old);
		f.emit('delete', old);
		await f.drop();
		const { next, finish } = await delayedCreate(f);
		if (completed) await finish();
		await f.rawApp.fileManager.renameFile(next, target);
		f.add(f.path, '会议记录');
		f.stale.set(target, {});
		const moved = vi.spyOn(f.index, 'onRenamed');
		f.emit('rename', next, f.path);
		expect(f.projects.selectForMove(b)).toBeUndefined();
		await moved.mock.results[0]!.value;
		await finish();
		expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
		expect(f.projects.byPath(b)?.location?.layout).toBe('external');
		expect(next.path).toBe(target);
	});

	for (const vacated of ['移出', '删除']) it.each([false, true])(vacated + '后父目录成功移动，空位随即失效（改名 %s）', async (rename) => {
		const f = await nestedProject(false, true);
		await f.change('项目');
		if (vacated === '移出') {
			const original = await moveOut(f);
			await f.index.onRenamed(original as never, f.path);
		} else await f.drop();
		const result = await (rename ? f.actions.renameProject(parentHome, 'D') : f.actions.archiveProject(parentHome));
		expect(result).toBe(rename ? '项目/D/D.md' : '项目/归档/A/A.md');
		const path = f.path.replace('项目/A/', rename ? '项目/D/' : '项目/归档/A/');
		expect(f.projects.affectsFolderLayout(path)).toBe(false);
		const meeting = f.add(path, vacated === '移出' ? f.data : '---\ntype: 项目\n---\n会议\n');
		await f.index.onCreated(meeting as never);
		f.computed(path);
		expect(f.projects.byPath(path)).toBeUndefined();
		expect(f.projects.byPath(result!)?.location?.layout).toBe('folder');
	});

	for (const folder of layouts) for (const archived of layouts) {
		const layout = (folder ? '同名目录' : '平铺') + (archived ? '归档' : '活动');
		for (const queued of layouts) it.each(['原文件', '另一个项目', '普通记录', '切回后普通记录'])(
			layout + (queued ? '状态操作排队时' : '打开菜单后') + '重建名录，核对%s', async (kind) => {
				const f = await nestedProject(folder, archived);
				const original = f.projects.byPath(f.path)!;
				const status = vi.spyOn(f.actions, 'setProjectStatus');
				openProjectMenu(f.plugin, original, { x: 0, y: 0 });
				const submit = ProjectMenu.latest.items.find((item) => item.title === '暂停')!.click!;
				const lock = gate();
				const busy = f.actions.writer.run(null, () => lock.wait);
				try {
					if (queued) submit();
					if (kind !== '原文件') {
						if (kind === '切回后普通记录') await f.change('项目');
						await f.drop();
						const next = f.add(f.path, kind === '另一个项目' ? f.data + '另一份项目\n' : '普通会议记录\n');
						const create = vi.spyOn(f.index, 'onCreated');
						f.emit('create', next);
						await create.mock.results[0]!.value;
						f.computed(f.path);
						expect(f.projects.selectedFile(original)).toBeUndefined();
					}
					f.projects.invalidate();
					expect(f.projects.byPath(f.path)).not.toBe(original);
					if (!queued) submit();
				} finally { lock.release(); }
				const before = f.contents.get(f.path)!;
				await busy;
				expect(await status.mock.results[0]!.value).toBe(kind === '原文件');
				if (kind === '原文件') {
					expect(f.contents.get(f.path)).toBe(before.replace('状态: 进行中', '状态: 暂停'));
					await vi.mocked(showToast).mock.calls.at(-1)![1]!();
				}
				expect(f.contents.get(f.path)).toBe(before);
			});

		for (const rename of layouts) it.each(['无缓存', '空对象', '会议', '项目', '已读正文'])(
			layout + (rename ? '两步改名之间' : '创建归档目录后') + '同步回来，缓存为%s时禁止带走主页', async (cache) => {
				const f = await nestedProject(folder, archived);
				await f.change('项目');
				const original = Object.fromEntries(f.contents);
				await f.drop();
				expect(f.projects.byPath(parentHome)?.location?.layout).toBe('folder');
				const move = f.rawApp.fileManager.renameFile, vault = f.rawApp.vault;
				let created!: Awaited<ReturnType<typeof delayedCreate>>;
				const inject = async () => {
					if (cache === '无缓存') f.pending.add(f.path);
					if (cache === '空对象' || cache === '已读正文') f.stale.set(f.path, {});
					if (cache === '会议') f.stale.set(f.path, { frontmatter: { type: '会议' } } as CachedMetadata);
					created = await delayedCreate(f);
					if (cache === '已读正文') await created.finish();
				};
				if (rename) {
					const renameFile = move.getMockImplementation()!;
					move.mockImplementationOnce(async (file, to) => { await renameFile(file, to); await inject(); });
				} else {
					const mkdir = vault.createFolder;
					vi.spyOn(vault, 'createFolder').mockImplementationOnce(async (dir) => {
						const result = await mkdir(dir);
						await inject();
						return result;
					});
				}
				const result = await (rename ? f.actions.renameProject(parentHome, 'D') : f.actions.archiveProject(parentHome));
				await created.finish();
				expect(result).toBeNull();
				expect(move.mock.calls.map(([, to]) => to)).toEqual(rename ? ['项目/A/D.md', parentHome] : []);
				expect(created.next.path).toBe(f.path);
				expect(Object.fromEntries(f.contents)).toEqual(original);
			});

		for (const early of layouts) it.each(['', '---\ntype: project\n---\n'])(
			layout + (early ? '读取中' : '读取后') + '移出，原位置复用为会议 %s', async (header) => {
				const f = await nestedProject(folder, archived);
				await f.change('项目');
				await f.drop();
				await f.rawApp.vault.createFolder('资料');
				const { next, finish } = await delayedCreate(f);
				if (!early) await finish();
				expect(f.projects.byPath(parentHome)?.location?.layout).toBe('external');
				const moved = vi.spyOn(f.index, 'onRenamed');
				await f.rawApp.fileManager.renameFile(next, '资料/C.md');
				f.emit('rename', next, f.path);
				await moved.mock.results[0]!.value;
				await finish();
				expect(f.projects.affectsFolderLayout(f.path)).toBe(false);
				const meeting = f.add(f.path, header + '会议记录\n');
				const create = vi.spyOn(f.index, 'onCreated');
				f.emit('create', meeting);
				await create.mock.results.at(-1)!.value;
				f.computed(f.path);
				expect(f.projects.byPath(f.path)).toBeUndefined();
				expect(await f.actions.archiveProject(parentHome)).toBe('项目/归档/A/A.md');
				expect(meeting.path).toBe(f.path.replace('项目/A/', '项目/归档/A/'));
				expect(next.path).toBe('资料/C.md');
			});
	}
});
