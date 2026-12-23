import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { writable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest } from 'obsidian';

const { unmountSpy, mountedPickers } = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T) => value);
	return {
		unmountSpy: vi.fn(),
		mountedPickers: [] as { props: Record<string, unknown> }[],
	};
});

vi.mock('svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('svelte')>();
	return {
		...actual,
		mount: (component: unknown, options: { target: { innerHTML?: string; createDiv?: (o?: { cls?: string }) => { innerHTML?: string } }; props?: Record<string, unknown> }) => {
			const props = options.props ?? {};
			const html = (render as (c: unknown, o: { props: Record<string, unknown> }) => { body: string })(component, { props }).body.replace(/<!--[\s\S]*?-->/g, '');
			if (typeof options.target.createDiv === 'function') {
				options.target.createDiv({ cls: 'svelte-ssr-mount' }).innerHTML = html;
			} else {
				options.target.innerHTML = (options.target.innerHTML ?? '') + html;
			}
			if ('onPick' in props) mountedPickers.push({ props });
			return { __ssr: html, setValue: vi.fn(), focus: vi.fn() };
		},
		unmount: (...args: unknown[]) => {
			unmountSpy(...args);
			return Promise.resolve();
		},
	};
});
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'lexdays-planner', PlannerView: class {} }));

import type LexDaysPlugin from '../src/main';
import { showToast } from '../src/data/toast';
import { Actions } from '../src/data/actions';
import { ExportService } from '../src/data/export/service';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { DOWNLOADS } from '../src/data/stickers/manifest';
import type { DownloadState } from '../src/data/stickers/downloads';
import { Stickers } from '../src/data/stickers/service';
import type { StickerItem } from '../src/domain/stickers';
import { setLang, showLunarDates } from '../src/i18n';
import { initialSettings, migrateSettings } from '../src/settings/defaults';
import { LexDaysSettingTab } from '../src/settings/tab';
import { weekModel } from '../src/stores/week';
import { createStageRenderer } from '../src/views/ExportModal';
import { dayMenu } from '../src/views/shared';
import DayCell from '../src/views/planner/DayCell.svelte';
import Month from '../src/views/planner/Month.svelte';
import Planner from '../src/views/planner/Planner.svelte';
import StickersPage from '../src/views/planner/Stickers.svelte';
import Year from '../src/views/planner/Year.svelte';
import Today from '../src/views/today/Today.svelte';
import DayStickerPicker from '../src/views/stickers/DayStickerPicker.svelte';
import DayStickersList from '../src/views/stickers/DayStickersList.svelte';
import StickerEditView from '../src/views/stickers/StickerEditView.svelte';
import StickerStampStack from '../src/views/stickers/StickerStampStack.svelte';
import { StickerEditModal } from '../src/views/stickers/StickerEditModal';
import { StickerDateModal, UndatedPhotoModal } from '../src/views/stickers/UndatedPhotoModal';
import { bindExportStickerContainer, createExportStickerTracker, waitForExportStickers } from '../src/views/stickers/exportWait';
import { openDayStickerPicker, closeActiveStickerPopover, stickerMenu } from '../src/views/stickers/popovers';
import { copyZoomFromHost, galleryIndex, galleryStep, pickMonthStickers, stickerRowSpace, stickerTilt, swipeStep, weekStickerSpace } from '../src/views/stickers/shared';
import { Menu, MockElement, Plugin, Setting, vaultHarness } from './support/obsidian';

const TODAY = '2026-12-18';
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;

function makeItem(overrides: Partial<StickerItem> = {}): StickerItem {
	const date = overrides.date ?? TODAY;
	const photoPath = overrides.photoPath ?? 'assets/latte.png';
	return {
		id: `${date}/${photoPath}`,
		date,
		path: `日记/${date}.md`,
		line: 3,
		raw: `- ![[${photoPath}]] 早安拿铁`,
		link: photoPath,
		inPhotos: true,
		dedicated: true,
		prefix: `- ![[${photoPath}]]`,
		label: '早安拿铁',
		photoPath,
		selected: true,
		nameOffset: 0,
		screenshot: false,
		edgeStyle: 'diecut',
		...overrides,
	};
}

function makeStickerStub(initialItems: StickerItem[] = [], initialDl: Record<string, DownloadState> = {}) {
	const byDateMap = new Map<string, StickerItem[]>();
	for (const item of initialItems) {
		if (!item.selected) continue;
		const list = byDateMap.get(item.date) ?? [];
		list.push(item);
		byDateMap.set(item.date, list);
	}
	const byDate = writable(byDateMap);
	const states = writable<Record<string, DownloadState>>(initialDl);
	let currentDl = { ...initialDl };
	const stub = {
		byDate,
		diaryImagesOn: vi.fn((date: string) => initialItems.filter((i) => i.date === date)),
		stickersOn: vi.fn((date: string) => initialItems.filter((i) => i.date === date && i.selected)),
		months: vi.fn((search = '') => {
			const q = search.trim().toLowerCase();
			const groups = new Map<string, StickerItem[]>();
			for (const item of initialItems.filter((i) => i.selected).sort((a, b) => b.date.localeCompare(a.date))) {
				if (q && ![item.label, item.photoPath, item.date].some((v) => v.toLowerCase().includes(q))) continue;
				const m = item.date.slice(0, 7);
				groups.set(m, [...(groups.get(m) ?? []), item]);
			}
			return [...groups].map(([month, items]) => ({ month, items }));
		}),
		resolveAssets: vi.fn(async () => ({
			cutout: 'data:image/png;base64,iVBORw0KGgo=',
			contourMask: { width: 16, height: 16, alpha: new Float32Array(256) },
			width: 16,
			height: 16,
			edgeStyle: 'diecut' as const,
			nameLayout: () => ({ positions: [], fontScale: 1, truncated: false, fullText: '' }),
		})),
		nameLayout: vi.fn(() => ({ positions: [], fontScale: 1, truncated: false, fullText: '' })),
		toggleDiaryImage: vi.fn(async () => true),
		importPhotosBatch: vi.fn(async () => ({ ok: true, added: [], undated: [], duplicates: [], unreadable: [], failed: [], nonPhotos: [], cancelled: false })),
		confirmUndated: vi.fn(async () => true),
		prepareEdit: vi.fn(async (item: StickerItem) => ({
			source: { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4) },
			mask: { width: 16, height: 16, alpha: new Float32Array(256) },
			label: item.label,
			nameOffset: item.nameOffset,
			edgeStyle: item.edgeStyle,
			fingerprint: { id: item.id, key: 'a'.repeat(64), hash: 'b'.repeat(64), photoPath: item.photoPath, mtime: 1, size: 1 },
			forceCutout: false,
			preview: {
				cutout: 'data:image/png;base64,iVBORw0KGgo=',
				contourMask: { width: 16, height: 16, alpha: new Float32Array(256) },
				width: 16,
				height: 16,
				edgeStyle: item.edgeStyle,
			},
		})),
		saveEdit: vi.fn(async () => true),
		removeSticker: vi.fn(async () => true),
		isExternal: vi.fn(() => false),
		moveSticker: vi.fn(async () => true),
		paintMask: vi.fn((mask) => mask),
		transferredPhotos: vi.fn(() => []),
		refresh: vi.fn(),
		font: { load: vi.fn(async () => false), clear: vi.fn() },
		downloads: {
			manifest: DOWNLOADS,
			states,
			state: (id: string) => currentDl[id] ?? 'not_downloaded',
			verify: vi.fn(async (id: string) => (currentDl[id] ?? 'not_downloaded') === 'downloaded'),
			download: vi.fn(async (id: string) => {
				currentDl = { ...currentDl, [id]: 'downloaded' };
				states.set(currentDl);
			}),
			cancel: vi.fn(),
			installFromFiles: vi.fn(async () => {}),
			deleteDownload: vi.fn(async (id: string) => {
				currentDl = { ...currentDl, [id]: 'not_downloaded' };
				states.set(currentDl);
				return { id, files: new Map() };
			}),
		},
	};
	return stub;
}

async function setup(items: StickerItem[] = [], lang: 'zh' | 'en' = 'zh', dl: Record<string, DownloadState> = {}) {
	setLang(lang);
	const h = vaultHarness();
	const settings = initialSettings(lang, false);
	settings.folderLayout = 'flat';
	h.add('日记/2026-12-18.md', [
		'## 待办',
		'- [ ] 核对贴纸交互 📅 2026-12-18',
		'',
		'## 照片',
		'- ![[assets/latte.png]] 早安拿铁',
		'',
		'## 今日总结',
		'顺顺利利。',
	].join('\n'));
	h.add('assets/latte.png', 'png');
	h.add('assets/cake.png', 'png');
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const stickers = makeStickerStub(items, dl);
	const plugin = {
		app: h.app,
		manifest: { id: 'lexdays', name: 'LexDays', version: '1.4.1' } as PluginManifest,
		settings,
		index,
		projects,
		actions,
		stickers,
		exporter: new ExportService(h.app, () => settings.weekStart),
		showLunar: () => showLunarDates(settings.showLunar),
		onRefresh: () => () => {},
		openPlanner: vi.fn(async () => {}),
		openProject: vi.fn(async () => {}),
		openSettings: vi.fn(),
		saveSettings: vi.fn(async () => { stickers.refresh(); }),
		startTour: vi.fn(async () => {}),
		closeSettings: vi.fn(),
	} as unknown as LexDaysPlugin;
	Object.setPrototypeOf(plugin, Plugin.prototype);
	return { ...h, plugin, settings, stickers };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(`${TODAY}T10:00:00`));
	mountedPickers.length = 0;
	unmountSpy.mockClear();
	setLang('zh');
	const proto = MockElement.prototype as unknown as { setCssStyles?: () => void; setCssProps?: () => void; setAttr?: (k: string, v: string) => void; contains?: () => boolean };
	if (!proto.setCssStyles) proto.setCssStyles = () => {};
	if (!proto.setCssProps) proto.setCssProps = () => {};
	if (!proto.contains) proto.contains = () => false;
	const g = globalThis as unknown as { activeDocument?: unknown; window?: unknown };
	if (typeof g.window === 'undefined') {
		g.window = {
			setTimeout: globalThis.setTimeout.bind(globalThis),
			clearTimeout: globalThis.clearTimeout.bind(globalThis),
			requestAnimationFrame: (cb: () => void) => { queueMicrotask(cb); return 1; },
			cancelAnimationFrame: () => {},
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			matchMedia: () => ({ matches: false }),
		};
	}
	if (typeof g.activeDocument === 'undefined') {
		const body = new MockElement('body') as unknown as MockElement & { dataset: Record<string, string> };
		body.dataset = {};
		body.className = 'theme-light';
		g.activeDocument = {
			body,
			documentElement: { clientWidth: 1280, clientHeight: 800 },
			createElement: (tag: string) => Object.assign(new MockElement(tag), { dataset: {}, style: {} }),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			defaultView: typeof window !== 'undefined' ? window : globalThis,
		};
	}
});

afterEach(() => {
	closeActiveStickerPopover();
	vi.useRealTimers();
	setLang('zh');
});

describe('Item 217 photo stickers UI', () => {
	it('computes deterministic tilt in ±2.0°..±3.5° and ranks representative month stickers', () => {
		const t1 = stickerTilt('2026-12-18/a.png');
		expect(stickerTilt('2026-12-18/a.png')).toBe(t1);
		expect(Math.abs(t1)).toBeGreaterThanOrEqual(2);
		expect(Math.abs(t1)).toBeLessThanOrEqual(3.5);

		const map = new Map<string, StickerItem[]>([
			['2026-12-01', [makeItem({ date: '2026-12-01', photoPath: 'a.png', label: '' })]],
			['2026-12-05', [
				makeItem({ date: '2026-12-05', photoPath: 'b.png', label: '海边' }),
				makeItem({ date: '2026-12-05', photoPath: 'c.png', label: '日落' }),
			]],
			['2026-12-18', [makeItem({ date: '2026-12-18', photoPath: 'd.png', label: '拿铁' })]],
		]);
		const picked = pickMonthStickers(map, '2026-12', 3);
		expect(picked.total).toBe(4);
		expect(picked.shown.map((s) => s.photoPath)).toEqual(['b.png', 'd.png', 'a.png']);
	});

	it('opens a group at the tapped sticker and maps only horizontal swipes or arrow keys to adjacent pages', async () => {
		const items = ['latte', 'cake', 'cat', 'camera'].map(name => makeItem({ photoPath: name + '.png' }));
		const { plugin } = await setup(items);
		const html = render(DayStickersList, { props: { plugin, initial: items[2]!, items, onEdit: vi.fn(), onAdd: vi.fn(), onClose: vi.fn() } }).body;
		expect(html).toContain('3 / 4');
		expect(html).toContain('上一张');
		expect(html).toContain('下一张');
		expect(html).not.toMatch(/<input|lp-stk-editor|latte[.]png/);
		expect(galleryIndex(2, galleryStep('ArrowLeft'), 4)).toBe(1);
		expect(galleryIndex(2, galleryStep('ArrowRight'), 4)).toBe(3);
		expect(galleryIndex(2, galleryStep('Escape'), 4)).toBe(2);
		expect(galleryIndex(1, swipeStep(-85, 10, 420), 4)).toBe(2);
		expect(galleryIndex(1, swipeStep(85, 10, 420), 4)).toBe(0);
		expect(swipeStep(-90, 140, 420)).toBe(0);
		expect(swipeStep(15, 1, 420)).toBe(0);
		expect(galleryIndex(0, -1, 4)).toBe(0);
		expect(galleryIndex(3, 1, 4)).toBe(3);
		expect(plugin.stickers.prepareEdit).not.toHaveBeenCalled();
	});

	it('keeps the brush collapsed, hides empty text controls and omits cutout tools for originals', async () => {
		const { plugin } = await setup();
		function editor(label: string, edgeStyle: StickerItem['edgeStyle'] = 'diecut') {
			const item = makeItem({ label, edgeStyle, selected: false });
			return render(StickerEditView, { props: { plugin, item, onClose: vi.fn() } }).body;
		}
		expect(editor('  ')).not.toMatch(/文字位置|擦除|画笔|粗细|完成修整|type="range"|移出贴纸/);
		expect(editor('')).toContain('修整抠图');
		expect(editor('')).toContain('写几个字贴在边上（选填）');
		expect(editor('夏日')).toContain('文字位置');
		expect(editor('夏日', 'original')).not.toContain('修整抠图');
		expect(editor('夏日', 'original')).toContain('默认');
	});

	it('inherits the initiating window zoom even for nested popovers', () => {
		const target = { setCssProps: vi.fn() } as unknown as HTMLElement;
		const source = { ownerDocument: { defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '1.35' }) } }, closest: vi.fn() };
		source.closest.mockReturnValue(source);
		copyZoomFromHost(target, activeDocument, source as unknown as HTMLElement);
		expect(target.setCssProps).toHaveBeenCalledWith({ '--lp-k': '1.35' });
		expect(source.closest).toHaveBeenCalledWith(expect.stringContaining('.lp-stk-pop'));
	});

	it('uses available space without overriding a crowded cell or per-photo sizes', async () => {
		const { plugin } = await setup([makeItem({ size: 'sm' })]);
		plugin.settings.stickers.defaultSize = 'lg';
		const day = weekModel(plugin, TODAY).days.find(d => d.date === TODAY)!;
		expect(render(DayCell, { props: { plugin, day } }).body).toContain('data-scale="sm"');
		expect(weekStickerSpace(340, 230, 12, 1).side).toBeGreaterThan(150);
		expect(weekStickerSpace(340, 55, 12, 1).badge).toBe(true);
		expect(weekStickerSpace(340, 90, 12, 1).label).toBe(false);
		expect(weekStickerSpace(180, 230, 16, 4).max).toBe(1);
	});

	it('fits the visible prefix and count into the space left by the date or monthly cell padding', () => {
		expect(stickerRowSpace(6.5, 5)).toHaveLength(2);
		expect(stickerRowSpace(5, 5)).toHaveLength(1);
		expect(stickerRowSpace(3, 5)).toHaveLength(0);
		expect(stickerRowSpace(3, 1)).toHaveLength(1);
		expect(stickerRowSpace(3.8, 2)).toHaveLength(2);
		expect(stickerRowSpace(6.1, 12)).toHaveLength(1);
		expect(stickerRowSpace(5.45, 2, ['sm', 'sm'])).toHaveLength(2);
		expect(stickerRowSpace(5.45, 2, ['lg', 'sm'])).toEqual([3]);
		expect(stickerRowSpace(5.45, 4, ['md', 'lg'])).toEqual([2.8]);
		expect(stickerRowSpace(3, 4, ['md', 'lg'])).toEqual([]);
	});

	it('leaves the measurement strip to the calendar and only intercepts sticker buttons', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		for (const selector of ['.lp-mcell-sticker', '.lp-dh > .lp-dh-right', '.lp-wcell-stickers']) {
			const rule = css.split(selector + ' {')[1]?.split('}')[0];
			expect(rule, selector).toContain('pointer-events: none');
		}
		expect(css).not.toMatch(/\.lp-stk-stack(?:\.[\w-]+)*\s*\{[^}]*pointer-events:\s*auto/);
		const stack = readFileSync('src/views/stickers/StickerStampStack.svelte', 'utf8');
		const selector = stack.match(/STICKER_BUTTON = '([^']+)'/)?.[1];
		expect(selector).toBe('.lp-stk-stack > button');
		expect(css.split(selector + ' {')[1]?.split('}')[0]).toContain('pointer-events: auto');
		for (const view of ['Month', 'DayCell']) {
			const source = readFileSync(`src/views/planner/${view}.svelte`, 'utf8');
			const ignore = source.match(/const BLANK_IGNORE = (.*);/)?.[1];
			expect(ignore, view).toContain('STICKER_BUTTON');
			expect(ignore, view).not.toMatch(/lp-(mcell-sticker|dh-right|wcell-stickers|stk-stack)/);
		}
	});

	it('renders the stamp and +N as buttons, with neither interactive on the export stage', async () => {
		const items = [makeItem(), makeItem({ photoPath: 'assets/cake.png' })];
		const { plugin } = await setup(items);
		for (const variant of ['month', 'badge'] as const) {
			const props = { plugin, items, variant, fit: true, shown: items.slice(0, 1) };
			const html = render(StickerStampStack, { props }).body;
			expect(html).toMatch(/<button[^>]*class="lp-stk-wrap /);
			expect(html).toMatch(/<button[^>]*class="lp-stk-count"[^>]*>\+1<\/button>/);
			const compact = render(StickerStampStack, { props: { ...props, shown: [] } }).body;
			expect(compact).not.toContain('lp-stk-wrap');
			expect(compact).toMatch(/<button[^>]*class="lp-stk-count"[^>]*>\+2<\/button>/);
			const exported = render(StickerStampStack, { props: { ...props, readonly: true } }).body;
			expect(exported).not.toContain('<button');
			expect(exported).toContain('<span class="lp-stk-count">+1</span>');
		}
	});

	it('undoes only the global sticker size, even across settings reloads and later photo edits', async () => {
		const { plugin, stickers } = await setup();
		const tab = new LexDaysSettingTab(plugin.app, plugin);
		const key = 'stickers.defaultSize';
		const id = makeItem().id;
		let saved = '';
		vi.mocked(plugin.saveSettings).mockImplementation(async () => {
			saved = JSON.stringify(plugin.settings);
			stickers.refresh();
		});
		const reload = () => { plugin.settings = { ...initialSettings('zh', false), ...migrateSettings(JSON.parse(saved)) }; };
		vi.mocked(showToast).mockClear();
		await tab.setControlValue(key, 'lg');
		const undo = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		expect(undo).toBeTypeOf('function');
		reload();
		expect(tab.getControlValue(key)).toBe('lg');
		plugin.settings.stickers.records[id] = { size: 'sm', nameOffset: .3 };
		plugin.settings.stickers.defaultEdgeStyle = 'pencil';
		plugin.settings.weekStart = 0;
		await plugin.saveSettings();
		reload();
		await undo!();
		expect(tab.getControlValue(key)).toBe('md');
		expect(stickers.refresh).toHaveBeenCalledTimes(3);
		reload();
		expect(tab.getControlValue(key)).toBe('md');
		expect(plugin.settings.stickers.records[id]).toEqual({ size: 'sm', nameOffset: .3 });
		expect(plugin.settings.stickers.defaultEdgeStyle).toBe('pencil');
		expect(plugin.settings.weekStart).toBe(0);
	});

	it('does not register an empty undo or overwrite a newer default', async () => {
		const { plugin } = await setup();
		const tab = new LexDaysSettingTab(plugin.app, plugin);
		vi.mocked(showToast).mockClear();
		await tab.setControlValue('stickers.defaultSize', 'md');
		expect(showToast).not.toHaveBeenCalled();
		await tab.setControlValue('stickers.defaultSize', 'lg');
		const undo = vi.mocked(showToast).mock.calls.at(-1)![1]!;
		plugin.settings.stickers.defaultSize = 'sm';
		await undo();
		expect(plugin.settings.stickers.defaultSize).toBe('sm');
		expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
	});

	it('wires compact sticker settings group, sidebar toggle, and about licenses in both zh and en', async () => {
		const { plugin, settings } = await setup([makeItem()], 'zh');
		const tab = new LexDaysSettingTab(plugin.app, plugin);
		const defs = tab.getSettingDefinitions();

		type GroupDef = { heading?: string; items?: { name?: string; desc?: string; render?: (s: import('obsidian').Setting) => void }[] };
		const groups = defs as unknown as GroupDef[];
		const generalSidebar = groups.find((d) => d.heading === '今日侧栏');
		expect(generalSidebar?.items?.some((i) => i.name === '贴纸')).toBe(true);

		const about = groups.find((d) => d.heading === '关于');
		expect(about?.items?.[0]?.desc).toContain('U²-Net');
		expect(about?.items?.[0]?.desc).toContain('霞鹜文楷');

		// 书影音封面收拢进「照片与贴纸」：四个设置 + 两个下载行
		const lookStickers = groups.find((d) => d.heading === '照片与贴纸');
		expect(lookStickers?.items?.map((i) => i.name).slice(0, 4)).toEqual(['日记里的图片', '贴纸大小', '日历上显示读完的书影音', '默认边缘样式']);
		expect(lookStickers?.items?.length).toBe(6);
		expect(tab.getControlValue('stickers.defaultSize')).toBe('md');
		for (const size of ['sm', 'lg', 'md']) {
			await tab.setControlValue('stickers.defaultSize', size);
			expect(tab.getControlValue('stickers.defaultSize')).toBe(size);
			expect(settings.stickers.defaultSize).toBe(size);
		}
		await tab.setControlValue('stickers.defaultSize', 'other');
		expect(tab.getControlValue('stickers.defaultSize')).toBe('md');
		expect(plugin.saveSettings).toHaveBeenCalledTimes(3);

		await tab.setControlValue('stickers.diaryMode', 'auto');
		await tab.setControlValue('stickers.defaultEdgeStyle', 'pencil');
		expect(settings.stickers.diaryMode).toBe('auto');
		expect(settings.stickers.defaultEdgeStyle).toBe('pencil');
		expect(tab.getControlValue('stickers.diaryMode')).toBe('auto');
		expect(tab.getControlValue('stickers.defaultEdgeStyle')).toBe('pencil');
		await tab.setControlValue('stickers.defaultEdgeStyle', 'original');
		expect(settings.stickers.defaultEdgeStyle).toBe('original');
		expect(tab.getControlValue('stickers.defaultEdgeStyle')).toBe('original');

		// Render download rows
		for (const row of lookStickers?.items?.slice(5) ?? []) {
			const s = new Setting(new MockElement('div'));
			row.render?.(s as unknown as import('obsidian').Setting);
		}

		// English mode: zero Chinese
		setLang('en');
		const enDefs = tab.getSettingDefinitions();
		const enStickers = enDefs.find((d) => 'heading' in d && d.heading === 'Photos & stickers');
		expect(enStickers).toBeTruthy();
		expect(JSON.stringify(enStickers)).toContain('Sticker size');
		expect(JSON.stringify(enStickers)).not.toMatch(CJK);
		const enAbout = enDefs.find((d) => 'heading' in d && d.heading === 'About');
		expect(JSON.stringify(enAbout)).not.toMatch(CJK);
		tab.hide();
	});

	it('renders picker, viewer, edit view, undated modal, and keeps top bar strictly 5 tabs', async () => {
		const item = makeItem();
		const unselected = makeItem({ photoPath: 'assets/cake.png', selected: false, label: '' });
		const { plugin } = await setup([item, unselected], 'zh');

		const pickerHtml = render(DayStickerPicker, { props: { plugin, date: TODAY, onUpload: vi.fn(), onEdit: vi.fn() } }).body;
		expect(pickerHtml).toContain('从当天日记选图');
		expect(pickerHtml).toContain('添加照片');
		expect(pickerHtml).toContain('lp-stk-picker-add');
		expect(pickerHtml).not.toContain('lp-stk-picker-upload');
		expect(pickerHtml).toContain('下载本地抠图模型（2.7 MB）');
		expect(pickerHtml).not.toContain('也可直接把图片拖进');

		const emptyPickerCtx = await setup([], 'zh');
		const emptyPickerHtml = render(DayStickerPicker, { props: { plugin: emptyPickerCtx.plugin, date: TODAY, onUpload: vi.fn(), onEdit: vi.fn() } }).body;
		expect(emptyPickerHtml).toContain('当天没有图片');
		expect(emptyPickerHtml).toContain('添加照片');
		expect(emptyPickerHtml).not.toContain('lp-stk-picker-note');
		expect(emptyPickerHtml).not.toContain('lp-stk-picker-upload');

		const listHtml = render(DayStickersList, { props: { plugin, initial: item, items: [item], onEdit: vi.fn(), onClose: vi.fn(), onAdd: vi.fn() } }).body;
		expect(listHtml).toContain('添加照片');
		expect(listHtml).toContain('12 月 18 日 周五');
		expect(listHtml).not.toMatch(/lp-stk-pages|lp-stk-next|lp-stk-prev|lp-stk-seg|lp-stk-field|<input/);
		expect(pickerHtml).toContain('lp-stk-pick-edit');

		const editHtml = render(StickerEditView, { props: { plugin, item, onClose: vi.fn() } }).body;
		expect(editHtml).toContain('刀模白边');
		expect(editHtml).toContain('细白铅笔');
		expect(editHtml).toContain('原图照片');
		expect(editHtml).toContain('边缘文字');
		expect(editHtml).toContain('文字位置');
		expect(editHtml).toContain('移出贴纸');
		expect(editHtml).not.toContain('删除贴纸');
		expect(editHtml).toContain('取消');
		expect(editHtml).toContain('完成');
		const inlineEditHtml = render(StickerEditView, { props: { plugin, item: makeItem({ dedicated: false }), onClose: vi.fn() } }).body;
		expect(inlineEditHtml).toContain('移出贴纸（保留原图）');

		// 旅行笔记里的图不是当天日记：查看时不给「添加照片」，编辑时只调样式、不给移出
		const external = vi.mocked(plugin.stickers!.isExternal);
		external.mockReturnValue(true);
		try {
			const tripList = render(DayStickersList, { props: { plugin, initial: item, items: [item], onEdit: vi.fn(), onClose: vi.fn(), onAdd: vi.fn() } }).body;
			expect(tripList).not.toContain('添加照片');
			expect(tripList).toContain('打开原笔记');
			expect(tripList).toContain('编辑');
			const tripEdit = render(StickerEditView, { props: { plugin, item, onClose: vi.fn() } }).body;
			expect(tripEdit).toContain('刀模白边');
			expect(tripEdit).not.toContain('移出贴纸');
		} finally { external.mockReturnValue(false); }

		// Closing edit modal without saving never calls saveEdit
		const modal = new StickerEditModal(plugin, item);
		modal.open();
		modal.close();
		expect(plugin.stickers.saveEdit).not.toHaveBeenCalled();

		// Undated photo modal uses DatePicker (never native <input type="date">)
		const undated = new UndatedPhotoModal(plugin, []);
		undated.open();
		expect(mountedPickers.length).toBe(1);
		undated.close();

		const dateModal = new StickerDateModal(plugin, TODAY, vi.fn());
		dateModal.open();
		expect(mountedPickers.length).toBe(2);
		dateModal.close();

		// Planner top bar strictly keeps 5 tabs
		const plannerHtml = render(Planner, {
			props: {
				plugin,
				view: { contentEl: new MockElement('div') } as unknown as import('../src/views/PlannerView').PlannerView,
				initial: TODAY,
				initialMode: 'week',
				onDate: vi.fn(),
			},
		}).body;
		const tabMatches = plannerHtml.match(/role="tab"/g) ?? [];
		expect(tabMatches.length).toBe(5);
	});

	it('renders week, month, year, today sidebar (hidden when empty), and stickers management page', async () => {
		const item = makeItem({ edgeStyle: 'pencil' });
		const { plugin, settings } = await setup([item], 'zh');

		const week = weekModel(plugin, TODAY);
		const friday = week.days.find((d) => d.date === TODAY)!;
		const dayHtml = render(DayCell, { props: { plugin, day: friday } }).body;
		expect(dayHtml).toContain('lp-wcell-stickers');
		expect(dayHtml).toContain(item.id);

		const monthHtml = render(Month, { props: { plugin, anchor: TODAY, tick: 0 } }).body;
		expect(monthHtml).toContain('lp-mcell-sticker');

		const yearHtml = render(Year, { props: { plugin, anchor: TODAY, tick: 0 } }).body;
		expect(yearHtml).toContain('lp-yr-stickers');

		const todayHtml = render(Today, { props: { plugin } }).body;
		expect(todayHtml).toContain('lp-today-stickers');
		expect(todayHtml).toContain('全部');

		settings.blocks.stickers = false;
		const todayHiddenHtml = render(Today, { props: { plugin } }).body;
		expect(todayHiddenHtml).not.toContain('lp-today-stickers');

		const emptyCtx = await setup([], 'zh');
		const todayEmptyHtml = render(Today, { props: { plugin: emptyCtx.plugin } }).body;
		expect(todayEmptyHtml).not.toContain('lp-today-stickers');

		const pageHtml = render(StickersPage, { props: { plugin, tick: 0 } }).body;
		expect(pageHtml).toContain('2026 年 12 月');
		expect(pageHtml).toContain('早安拿铁');

		const emptyPageHtml = render(StickersPage, { props: { plugin: emptyCtx.plugin, tick: 0 } }).body;
		expect(emptyPageHtml).toContain('没有贴纸');
	});

	it('adds sticker action to dayMenu and emits zero Chinese in English mode', async () => {
		const item = makeItem({ label: 'Morning latte' });
		const { plugin } = await setup([item], 'en');

		dayMenu(plugin, TODAY, { x: 10, y: 10 }, { onAddSticker: vi.fn() });
		const dayTitles = (Menu.latest as unknown as { items: { title: string }[] }).items.map((i) => i.title);
		expect(dayTitles).toContain('Add sticker');

		stickerMenu(plugin, item, { x: 10, y: 10 });
		const stkTitles = (Menu.latest as unknown as { items: { title: string }[] }).items.map((i) => i.title);
		expect(stkTitles).toContain('Edit sticker');
		expect(stkTitles).toContain('Change date');
		expect(stkTitles).not.toContain('编辑贴纸');

		const pickerHtml = render(DayStickerPicker, { props: { plugin, date: TODAY, onUpload: vi.fn(), onEdit: vi.fn() } }).body;
		const emptyEnCtx = await setup([], 'en');
		const emptyPickerHtml = render(DayStickerPicker, { props: { plugin: emptyEnCtx.plugin, date: TODAY, onUpload: vi.fn(), onEdit: vi.fn() } }).body;
		expect(emptyPickerHtml).toContain('No images in this note');
		expect(emptyPickerHtml).toContain('Add photos');
		const editHtml = render(StickerEditView, { props: { plugin, item, onClose: vi.fn() } }).body;
		const listHtml = render(DayStickersList, { props: { plugin, initial: item, items: [item], onEdit: vi.fn(), onClose: vi.fn(), onAdd: vi.fn() } }).body;
		const pageHtml = render(StickersPage, { props: { plugin, tick: 0 } }).body;
		for (const html of [pickerHtml, emptyPickerHtml, editHtml, listHtml, pageHtml]) {
			expect(html).not.toMatch(CJK);
		}
	});

	it('rejects an export timeout instead of letting a pending photo reach the exporter', async () => {
		const root = new MockElement('div') as unknown as HTMLElement;
		const tracker = createExportStickerTracker();
		bindExportStickerContainer(root, tracker);
		tracker.track(new Promise<void>(() => {}));
		Object.assign(window, { setTimeout, clearTimeout });
		const check = expect(waitForExportStickers([root], 20)).rejects.toMatchObject({ code: 'ASSET_LOAD_FAILED', reason: 'STICKER_LOAD' });
		await vi.advanceTimersByTimeAsync(20);
		await check;
	});

	it('requires ready, decoded layers, rejects placeholders and still accepts explicit originals', async () => {
		const root = new MockElement();
		const stamp = root.createSpan({ cls: 'lp-stk-wrap' });
		const dataset = { stickerReady: 'false', stickerStyle: 'diecut' };
		Object.assign(stamp, { dataset });
		const img = Object.assign(stamp.createEl('img', { cls: 'is-placeholder' }), {
			complete: true, naturalWidth: 12, naturalHeight: 10, decode: vi.fn(async () => {}),
		});
		const wait = () => waitForExportStickers([root as unknown as HTMLElement]);
		const failure = { reason: 'STICKER_LOAD' };
		await expect(wait()).rejects.toMatchObject(failure);
		dataset.stickerReady = 'true';
		await expect(wait()).rejects.toMatchObject(failure);
		img.className = 'lp-stk-img';
		dataset.stickerStyle = 'pencil';
		await expect(wait()).rejects.toMatchObject(failure);
		dataset.stickerStyle = 'original';
		img.decode.mockRejectedValueOnce(new Error('decode'));
		await expect(wait()).rejects.toMatchObject(failure);
		img.naturalWidth = 0;
		await expect(wait()).rejects.toMatchObject(failure);
		img.naturalWidth = 12;
		await expect(wait()).resolves.toBeUndefined();
	});

	it('waits for pending export sticker promises before settling and opens floating popover', async () => {
		const container = new MockElement('div') as unknown as HTMLElement;
		const tracker = createExportStickerTracker();
		bindExportStickerContainer(container, tracker);
		let done = false;
		let release!: () => void;
		tracker.track(new Promise<void>((resolve) => { release = () => { done = true; resolve(); }; }));

		const waiting = waitForExportStickers([container], 2000);
		await Promise.resolve();
		expect(done).toBe(false);
		release();
		await waiting;
		expect(done).toBe(true);

		const { plugin } = await setup([makeItem()], 'zh');
		vi.spyOn(plugin.exporter, 'createContainer').mockResolvedValue({
			element: new MockElement('div') as unknown as HTMLElement,
			dispose: vi.fn(),
		});
		const renderer = createStageRenderer(plugin, activeDocument);
		const rendered = await renderer([{ kind: 'week', date: TODAY, startDate: '2026-12-14', endDate: '2026-12-20', weekStyle: 'grid', weekStart: 1 }], 'light');
		expect(rendered.pages.length).toBe(1);
		expect(plugin.stickers.font.load).toHaveBeenCalled();
		await rendered.dispose();

		openDayStickerPicker(plugin, TODAY, { x: 20, y: 20 }, activeDocument);
		closeActiveStickerPopover();
	});

	it('moves a dedicated sticker across dates and supports undo via Stickers.moveSticker', async () => {
		const h = vaultHarness();
		const binaries = new Map<string, ArrayBuffer>();
		Object.assign(h.rawApp.vault, {
			configDir: '.obsidian',
			adapter: {
				exists: async (p: string) => binaries.has(p),
				readBinary: async (p: string) => { const b = binaries.get(p); if (!b) throw new Error('missing'); return b; },
				writeBinary: async (p: string, b: ArrayBuffer) => { binaries.set(p, b); },
				remove: async (p: string) => { binaries.delete(p); },
				mkdir: async () => {},
				list: async () => ({ files: [...binaries.keys()], folders: [] }),
			},
		});
		Object.assign(h.rawApp.metadataCache, {
			getFirstLinkpathDest: (link: string) => h.app.vault.getAbstractFileByPath(link) ?? null,
		});
		const settings = initialSettings('zh', false);
		settings.folderLayout = 'flat';
		settings.stickers.records[TODAY + '/assets/latte.png'] = { size: 'lg' };
		h.add('日记/2026-12-18.md', '## 照片\n- ![[assets/latte.png]] 拿铁\n');
		h.add('assets/latte.png', 'png');
		const index = new TaskIndex(h.app, () => settings);
		const projects = new Projects(h.app);
		const actions = new Actions(h.app, index, () => settings, projects);
		const stickers = new Stickers(h.app, index, actions.writer, async () => {});
		await index.build();
		stickers.refresh();
		const [item] = stickers.stickersOn('2026-12-18');
		expect(item).toBeTruthy();
		const ok = await stickers.moveSticker(item!, '2026-12-19');
		expect(ok).toBe(true);
		expect(h.contents.get('日记/2026-12-18.md')).not.toContain('latte.png');
		expect(h.contents.get('日记/2026-12-19.md')).toContain('latte.png');
		expect(h.contents.get('日记/2026-12-19.md')).toContain('拿铁');
		expect(settings.stickers.records['2026-12-19/assets/latte.png']?.size).toBe('lg');
		const undo = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		expect(typeof undo).toBe('function');
		await undo?.();
		expect(h.contents.get('日记/2026-12-18.md')).toContain('latte.png');
		expect(settings.stickers.records[TODAY + '/assets/latte.png']?.size).toBe('lg');
		stickers.dispose();
	});
});
