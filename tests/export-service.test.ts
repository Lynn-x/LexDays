import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, TFile } from 'obsidian';
vi.mock('obsidian', () => ({ Platform: { isDesktopApp: false } }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
vi.mock('../src/data/export/snapshot', () => ({ snapshot: vi.fn(async (page: HTMLElement) => page), waitForExportAssets: vi.fn(async () => {}) }));
vi.mock('../src/data/export/raster', async (original) => ({
	...await original<typeof import('../src/data/export/raster')>(),
	toPng: vi.fn(async () => new Uint8Array([137, 80, 78, 71])),
}));
import { Platform } from 'obsidian';
import { toPdf } from '../src/data/export/pdf';
import * as pdf from '../src/data/export/pdf';
import { rasterSize, toCanvas, toPng } from '../src/data/export/raster';
import { saveExport } from '../src/data/export/save';
import { ExportService, exportErrorMessage } from '../src/data/export/service';
import { ExportError } from '../src/domain/exportPages';
import { showToast } from '../src/data/toast';
import { setLang } from '../src/i18n';

function cssStyle() {
	const props = new Map<string, string>();
	return { getPropertyValue: (key: string) => props.get(key) ?? '', getPropertyPriority: () => '', setProperty: (key: string, value: string) => props.set(key, value), removeProperty: (key: string) => props.delete(key) };
}
function page(width = 1600, height = 1131, kind?: 'week' | 'month' | 'project' | 'year'): HTMLElement {
	const classes = new Set<string>();
	const doc = {
		fonts: { ready: Promise.resolve() },
		body: { appendChild: vi.fn() },
		documentElement: { classList: { contains: (key: string) => classes.has(key), add: (key: string) => classes.add(key), remove: (key: string) => classes.delete(key) }, style: cssStyle() },
		defaultView: { getComputedStyle: () => ({ getPropertyValue: () => 'rgb(255, 255, 255)' }) },
		createElement: vi.fn(() => ({ appendChild: vi.fn(), remove: vi.fn(), className: '', style: cssStyle() })),
	};
	return { scrollWidth: width, scrollHeight: height, ownerDocument: doc, innerText: 'Target text', dataset: { lpExportKind: kind },
		querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, width, height }) } as unknown as HTMLElement;
}
function canvasRaster() {
	return vi.fn<typeof toCanvas>(async () => ({
		width: 3200, height: 2262,
		toBlob: (callback: BlobCallback) => callback(new Blob([new Uint8Array([255, 216, 128, 255, 217])], { type: 'image/jpeg' })),
	} as unknown as HTMLCanvasElement));
}
beforeEach(() => { vi.stubGlobal('window', globalThis); vi.clearAllMocks(); Platform.isDesktopApp = false; setLang('zh'); });
afterEach(() => { vi.unstubAllGlobals(); setLang('zh'); });

describe('PDF export selection and recovery', () => {
	it('uses the existing window print bridge without loading modules', async () => {
		Platform.isDesktopApp = true;
		const first = page(), raster = canvasRaster(), load = vi.fn();
		const bytes = new TextEncoder().encode('%PDF-1.4\n/Type /Page\n/Font << >>\nstream\ncontent\nendstream\n%%EOF\n');
		const printToPDF = vi.fn(async () => bytes);
		Object.assign(first.ownerDocument.defaultView!, {
			require: load, electron: { remote: { getCurrentWebContents: () => ({ printToPDF }) } },
		});
		expect(await toPdf([first], { raster })).toEqual(bytes);
		expect(load).not.toHaveBeenCalled(); expect(raster).not.toHaveBeenCalled();
	});
	it('falls back to electron require when window.electron.remote is absent on desktop', async () => {
		Platform.isDesktopApp = true;
		const first = page(), raster = canvasRaster();
		const bytes = new TextEncoder().encode('%PDF-1.4\n/Type /Page\n/Font << >>\nstream\ncontent\nendstream\n%%EOF\n');
		const printToPDF = vi.fn(async () => bytes);
		const load = vi.fn((name: string) => name === 'electron' ? {} : { getCurrentWebContents: () => ({ printToPDF }) });
		Object.assign(first.ownerDocument.defaultView!, { require: load });
		expect(await toPdf([first], { raster })).toEqual(bytes);
		expect(load).toHaveBeenCalledWith('electron');
		expect(load).toHaveBeenCalledWith('@electron/remote');
		expect(raster).not.toHaveBeenCalled();
	});
	it('prints a single year in portrait with a named portrait sheet and no raster fallback', async () => {
		Platform.isDesktopApp = true;
		const first = page(1131, 1600, 'year'), raster = canvasRaster();
		const bytes = new TextEncoder().encode('%PDF-1.4\n/Type /Page\n/Font << /F1 2 0 R >>\nstream\nBT (Year) Tj ET\nendstream\n%%EOF\n');
		const printToPDF = vi.fn(async () => {
			const sheet = vi.mocked(first.ownerDocument.createElement).mock.results[1]!.value;
			expect(sheet.className).toBe('lp-export-sheet is-portrait');
			expect(sheet.style.getPropertyValue('--lp-export-sheet-height')).toBe('1600px');
			return bytes;
		});
		expect(await toPdf([first], { getPrinter: () => ({ printToPDF }), raster })).toEqual(bytes);
		expect(printToPDF).toHaveBeenCalledWith({ landscape: false, printBackground: true, preferCSSPageSize: true });
		expect(raster).not.toHaveBeenCalled();
	});
	it.each([1500, 1600, 1700, 4000])('rasterizes a %ipx-high year as one portrait page', async (height) => {
		const raster = vi.fn<typeof toCanvas>(async () => ({ width: 2262, height: 3200,
			toBlob: (cb: BlobCallback) => cb(new Blob([new Uint8Array([255, 216, 128, 255, 217])], { type: 'image/jpeg' })) } as unknown as HTMLCanvasElement));
		const first = page(1131, height, 'year'), bytes = await toPdf([first], { raster });
		expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 1');
		expect(new TextDecoder().decode(bytes)).toContain('/MediaBox [0 0 595.275591 841.889764]');
		expect(raster).toHaveBeenCalledExactlyOnceWith(first, 2, { top: 0, height, fitHeight: 1600 });
	});
	it('recovers to a single raster page when the desktop printer adds an unwanted second year page', async () => {
		Platform.isDesktopApp = true;
		const extraPage = new TextEncoder().encode('%PDF-1.4\n/Type /Page\n/Type /Page\n/Font << /F1 2 0 R >>\nstream\nBT (Year) Tj ET\nendstream\n%%EOF\n');
		const raster = canvasRaster();
		const bytes = await toPdf([page(1131, 1600, 'year')], { raster, getPrinter: () => ({ printToPDF: async () => extraPage }) });
		expect(raster).toHaveBeenCalledOnce(); expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 1');
	});
	it('keeps a moderately tall planning page together in the raster PDF', async () => {
		const raster = canvasRaster();
		const bytes = await toPdf([page(1600, 1377, 'week')], { raster });
		expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 1');
		expect(raster).toHaveBeenCalledTimes(1);
	});
	it('prints vector PDF with backgrounds and CSS page sizes on desktop', async () => {
		Platform.isDesktopApp = true;
		const bytes = new TextEncoder().encode('%PDF-1.4\n/Type /Page\n/Font << /F1 2 0 R >>\nstream\nBT (Target text) Tj ET\nendstream\n%%EOF\n');
		const raster = canvasRaster();
		const first = page();
		const printToPDF = vi.fn(async () => {
			expect(first.ownerDocument.documentElement.classList.contains('lp-export-printing')).toBe(true);
			expect(vi.mocked(first.ownerDocument.createElement).mock.results[0]!.value.className).toBe('lp-export-print print');
			return bytes;
		});
		expect(await toPdf([first], { getPrinter: () => ({ printToPDF }), raster })).toEqual(bytes);
		expect(printToPDF).toHaveBeenCalledWith({ landscape: true, printBackground: true, preferCSSPageSize: true });
		expect(first.ownerDocument.body.appendChild).toHaveBeenCalledOnce();
		expect(vi.mocked(first.ownerDocument.createElement).mock.results[0]!.value.remove).toHaveBeenCalledOnce();
		expect(raster).not.toHaveBeenCalled();
		expect(first.ownerDocument.documentElement.classList.contains('lp-export-printing')).toBe(false);
		expect(first.ownerDocument.documentElement.style.getPropertyValue('--lp-export-paper')).toBe('');
	});
	it.each([
		['普通标题', 1123.578125], ['实测标题', 1119.578125], ['21 点刻度', 1126.546875], ['全天第 42 项', 1127.375],
	] as const)('R10-4 矢量打印在%s前换页，页外文字隐藏且保持源布局', async (label, top) => {
		Platform.isDesktopApp = true;
		vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
		const stage = page(1600, 2178, 'week'), doc = stage.ownerDocument;
		const sheets: HTMLElement[] = [];
		const texts = () => [100, top, 2050].map((y) => ({ textContent: label, y, replaceWith: vi.fn() }));
		const copies = [texts(), texts()];
		const first = { ownerDocument: doc, nodes: copies[0] };
		Object.assign(stage, { nodes: copies[1], cloneNode: () => first });
		let selected = copies[0]![0]!;
		Object.assign(doc, {
			defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '.7015748031' }) },
			createTreeWalker: (root: typeof first) => {
				const iterator = root.nodes!.values();
				return { nextNode: () => iterator.next().value };
			},
			createRange: () => ({
				selectNodeContents: (node: typeof selected) => { selected = node; },
				getClientRects: () => [{ top: selected.y, bottom: selected.y + 15, width: 90 }],
			}),
			createElement: () => ({
				ownerDocument: doc, style: cssStyle(), appendChild: vi.fn(), remove: vi.fn(),
				cloneNode: () => ({ classList: { add: vi.fn() }, style: cssStyle(), appendChild: vi.fn() }),
				before: (sheet: HTMLElement) => sheets.push(sheet),
			}),
		});
		const raster = canvasRaster();
		const bytes = new TextEncoder().encode('%PDF-1.4\n/Type /Page\n/Type /Page\n/Font << /F1 2 0 R >>\nstream\nBT (Title) Tj ET\nendstream\n%%EOF\n');
		const printed = await toPdf([stage], { getPrinter: () => ({ printToPDF: async () => bytes }), raster,
			onVectorFailure: (error) => { throw error; } });
		expect(printed).toEqual(bytes);
		expect(raster).not.toHaveBeenCalled();
		expect(sheets).toHaveLength(2);
		const heights = sheets.map((s) => parseFloat(s.style.getPropertyValue('--lp-export-sheet-height')));
		expect(heights[0]).toBe(top - 2);
		expect(heights[0]! + heights[1]!).toBe(2178);
		expect(sheets[1]!.style.getPropertyValue('--lp-export-offset')).toBe(String(-heights[0]!) + 'px');
		expect(copies.map((nodes) => nodes.map((node) => node.replaceWith.mock.calls.length))).toEqual([[0, 1, 1], [1, 0, 0]]);
		expect(doc.documentElement.classList.contains('lp-export-printing')).toBe(false);
	});
	it('rejects a syntactically plausible blank vector PDF when the source has text', async () => {
		Platform.isDesktopApp = true;
		const blank = new TextEncoder().encode('%PDF-1.4\n/Type /Page\nstream\n0 g 0 0 841 595 re f\nendstream\n%%EOF\n');
		const raster = canvasRaster();
		const first = page();
		const bytes = await toPdf([first], { getPrinter: () => ({ printToPDF: async () => blank }), raster });
		expect(raster).toHaveBeenCalledOnce();
		expect(bytes).not.toEqual(blank);
		expect(first.ownerDocument.documentElement.classList.contains('lp-export-printing')).toBe(false);
	});
	it('restores a pre-existing print marker and paper variable after a failed print', async () => {
		Platform.isDesktopApp = true;
		const first = page();
		first.ownerDocument.documentElement.classList.add('lp-export-printing');
		first.ownerDocument.documentElement.style.setProperty('--lp-export-paper', 'initial');
		await toPdf([first], { getPrinter: () => ({ printToPDF: async () => { throw new Error('print failed'); } }), raster: canvasRaster() });
		expect(first.ownerDocument.documentElement.classList.contains('lp-export-printing')).toBe(true);
		expect(first.ownerDocument.documentElement.style.getPropertyValue('--lp-export-paper')).toBe('initial');
	});
	it('counts fitted planner pages before applying the 66-page guard', async () => {
		const raster = canvasRaster();
		const bytes = await toPdf(Array.from({ length: 66 }, () => page(1600, 1377, 'month')), { raster });
		expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 66');
		expect(raster).toHaveBeenCalledTimes(66);
	});
	it.each(['missing', 'throws', 'print-fails', 'invalid-result'])('automatically falls back when desktop printing is %s', async (failure) => {
		Platform.isDesktopApp = true;
		const raster = canvasRaster();
		const getPrinter = vi.fn(() => {
			if (failure === 'throws') throw new Error('bridge denied');
			if (failure === 'missing') return null;
			return { printToPDF: async () => { if (failure === 'print-fails') throw new Error('printing failed'); return new Uint8Array(); } };
		});
		const bytes = await toPdf([page()], { getPrinter, raster });
		expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 1');
		expect(raster).toHaveBeenCalledOnce();
	});
	it('never resolves Electron on mobile, writes multiple pages and releases each canvas', async () => {
		const getPrinter = vi.fn(() => { throw new Error('mobile must not read the bridge'); });
		const raster = canvasRaster();
		const bytes = await toPdf([page(), page()], { getPrinter, raster });
		expect(getPrinter).not.toHaveBeenCalled();
		expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 2');
		for (const result of raster.mock.results) expect((await result.value).width).toBe(0);
	});
	it('slices arbitrarily long project pages into bounded A4 strips', async () => {
		const raster = canvasRaster();
		const bytes = await toPdf([page(1600, 9000)], { raster });
		expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 8');
		expect(raster).toHaveBeenCalledTimes(8);
		expect(raster.mock.calls.every((call) => call[2]!.height <= 1600 * 210 / 297)).toBe(true);
	});
	it.each([1034.875, 1034.625])('35 条周时间轴明细从 %s 起跨两页，第四条完整落在第二页，切片连续且不超 A4', async (start) => {
		const raster = canvasRaster(), stage = page(1600, 2010, 'week');
		const origin = 23;
		const rows = Array.from({ length: 35 }, (_, i) => {
			const top = origin + start + 26.5 * i;
			return { getBoundingClientRect: () => ({ top, bottom: top + 26.5, height: 26.5 }) };
		});
		Object.assign(stage, { getBoundingClientRect: () => ({ top: origin }), querySelectorAll: (s: string) => s === '.lp-focus-detail' ? rows : [] });
		const bytes = await toPdf([stage], { raster });
		expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 2');
		const slices = raster.mock.calls.map((call) => call[2]!);
		expect(slices).toHaveLength(2);
		expect(slices[0]!.top).toBe(0);
		expect(slices[0]!.height).toBeGreaterThan(1108);
		expect(slices[0]!.height).toBeLessThan(1120.375);
		expect(slices[1]!.top).toBe(slices[0]!.height);
		expect(slices[1]!.top + slices[1]!.height).toBe(2010);
		expect(slices.every((s) => s.height <= 1600 * 210 / 297)).toBe(true);
	});
	it.each([
		['周五 8 条全天待办，22:10 日程标题', 1123.58],
		['周五 8 条全天待办，22:10 带实测日程标题', 1119.58],
		['全天待办换行', 1126.25],
	] as const)('光栅分页避开网格内的%s和其他列交叠的文字，35 条明细连续', async (label, top) => {
		const raster = canvasRaster(), stage = page(1600, 2178, 'week'), origin = -37.125;
		const rows = Array.from({ length: 35 }, (_, i) => {
			const y = origin + 1201.375 + 26.5 * i;
			return { getBoundingClientRect: () => ({ top: y, bottom: y + 26.5, height: 26.5 }) };
		});
		const grid = {}, texts = [
			{ textContent: label, lines: [top] }, { textContent: '22', lines: [top - 12] },
			{ textContent: '写周记', lines: [160, 185] },
		];
		vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
		Object.assign(stage, { getBoundingClientRect: () => ({ top: origin }),
			querySelectorAll: (s: string) => s === '.lp-focus-detail' ? rows : s === '.lp-tl2' ? [grid] : [] });
		let selected: typeof texts[number];
		Object.assign(stage.ownerDocument, {
			createTreeWalker: (root: unknown, mask: number) => {
				expect(root).toBe(grid); expect(mask).toBe(4);
				const nodes = texts.values();
				return { nextNode: () => nodes.next().value };
			},
			createRange: () => ({
				selectNodeContents: (text: typeof selected) => { selected = text; },
				getClientRects: () => selected.lines.map((y) => ({ top: origin + y, bottom: origin + y + 15, width: 90, height: 15 })),
			}),
		});
		const bytes = await toPdf([stage], { raster });
		expect(new TextDecoder().decode(bytes)).toContain('/Type /Pages /Count 2');
		const [a, b] = raster.mock.calls.map((call) => call[2]!);
		expect(a!.top).toBe(0);
		expect(a!.height).toBeLessThanOrEqual(top - 12);
		expect(Number.isInteger(a!.height * 2)).toBe(true);
		expect(b!.top).toBe(a!.height);
		expect(b!.height).toBeLessThanOrEqual(1600 * 210 / 297);
		expect(b!.top + b!.height).toBe(2178);
	});
	it('超高单条明细按多列文字的共同间隙分页', async () => {
		const raster = canvasRaster(), stage = page(1600, 2100, 'week');
		const cells = [[{ top: 1120, bottom: 1136 }], [{ top: 1110, bottom: 1125 }]];
		let lines: typeof cells[number] = [];
		Object.assign(stage.ownerDocument, { createRange: () => ({
			selectNodeContents: (cell: typeof lines) => { lines = cell; }, getClientRects: () => lines,
		}) });
		Object.assign(stage, { querySelectorAll: (s: string) => s === '.lp-focus-detail' ? [{ getBoundingClientRect: () => ({ top: 900, bottom: 2070, height: 1170 }), children: cells }] : [] });
		await toPdf([stage], { raster });
		expect(raster.mock.calls[0]![2]!.height).toBeLessThan(1110);
		expect(raster.mock.calls[1]![2]!.top).toBeGreaterThan(1090);
	});
	it('安全断点增加页数时仍在光栅化前检查 66 页上限', async () => {
		const raster = canvasRaster(), stage = page(1600, 2260, 'week');
		Object.assign(stage, { querySelectorAll: (s: string) => s === '.lp-focus-detail' ? [{ getBoundingClientRect: () => ({ top: 1114, bottom: 1140, height: 26 }) }] : [] });
		await expect(toPdf([stage, ...Array.from({ length: 64 }, () => page())], { raster })).rejects.toMatchObject({ code: '最多导出 12 个月' });
		expect(raster).not.toHaveBeenCalled();
	});
	it('rejects empty exports, invalid dimensions and more than 66 physical pages', async () => {
		await expect(toPdf([])).rejects.toMatchObject({ code: 'EMPTY_EXPORT' });
		await expect(toPdf([page(0)])).rejects.toMatchObject({ code: 'RASTER_FAILED' });
		await expect(toPdf([page(1600, 80_000)])).rejects.toMatchObject({ code: '最多导出 12 个月' });
	});
});

describe('PNG canvas guards', () => {
	it('uses the portrait year dimensions at 2x', () => expect(rasterSize(1131, 1600)).toEqual({ width: 2262, height: 3200 }));
	it('uses two physical pixels per CSS pixel', () => expect(rasterSize(1600, 1131)).toEqual({ width: 3200, height: 2262 }));
	it.each([[1600, 8001], [8001, 100], [4000, 4000]])('rejects unsafe dimensions %s x %s', (width, height) => {
		expect(() => rasterSize(width, height)).toThrow('TOO_TALL_FOR_PNG');
	});
	it.each([[0, 1131], [NaN, 100], [100, Infinity], [100, -1]])('rejects zero or non-finite canvas dimensions', (width, height) => {
		expect(() => rasterSize(width, height)).toThrow('RASTER_FAILED');
	});
});

describe('attachment save and service lifecycle', () => {
	function appMock() {
		const file = { path: 'attachments/Planner 2026-12 1.png' } as TFile;
		const openFile = vi.fn(async () => {});
		const app = {
			fileManager: { getAvailablePathForAttachment: vi.fn(async () => file.path) },
			vault: { createBinary: vi.fn(async () => file) },
			workspace: { getLeaf: vi.fn(() => ({ openFile })) },
		};
		return { app, openFile, file };
	}
	it('uses the attachment API and only saves the supplied byte view, with an Open action', async () => {
		const { app, file, openFile } = appMock();
		const bytes = new Uint8Array([99, 1, 2, 3, 99]).subarray(1, 4);
		expect(await saveExport(app as unknown as App, 'Planner 2026-12.png', bytes)).toBe(file);
		expect(app.fileManager.getAvailablePathForAttachment).toHaveBeenCalledWith('Planner 2026-12.png');
		const [path, buffer] = app.vault.createBinary.mock.calls[0] as unknown as [string, ArrayBuffer];
		expect(path).toBe(file.path); expect([...new Uint8Array(buffer)]).toEqual([1, 2, 3]);
		const [message, open, , label] = vi.mocked(showToast).mock.calls[0]!;
		expect(message).toBe('已导出到 ' + file.path); expect(label).toBe('打开');
		await open!(); expect(openFile).toHaveBeenCalledWith(file);
	});
	it.each(['path', 'binary'])('wraps %s save failures with a fixed reason and keeps the original cause', async (stage) => {
		const { app } = appMock();
		const cause = new Error("ENOENT: no such file or directory, open 'Z:\\example\\planner.png'");
		if (stage === 'path') app.fileManager.getAvailablePathForAttachment.mockRejectedValueOnce(cause);
		else app.vault.createBinary.mockRejectedValueOnce(cause);
		const error: unknown = await saveExport(app as unknown as App, 'A.png', new Uint8Array()).catch((error: unknown) => error);
		expect(error).toBeInstanceOf(ExportError);
		expect(error).toMatchObject({ code: 'SAVE_FAILED', cause });
		expect(exportErrorMessage(error)).toBe('无法导出此页面：文件无法保存');
		setLang('en');
		expect(exportErrorMessage(error)).toBe('Cannot export this page: the file cannot be saved');
		expect(showToast).not.toHaveBeenCalled();
	});
	it('validates before mounting, selects the PNG theme, and always disposes after saving', async () => {
		const { app } = appMock();
		const service = new ExportService(app as unknown as App);
		const dispose = vi.fn();
		const render = vi.fn(async () => ({ pages: [page()], dispose }));
		await service.run({ kind: 'week', date: '2026-12-09', weekStyle: 'timeline' }, 'png', render);
		expect(render).toHaveBeenCalledWith([expect.objectContaining({ kind: 'week', weekStyle: 'timeline' })], 'current');
		expect(dispose).toHaveBeenCalledOnce();
		await expect(service.run({ kind: 'range', startDate: '2026-12-01', endDate: '2026-12-10' }, 'png', render)).rejects.toMatchObject({ code: 'RANGE_REQUIRES_PDF' });
		expect(render).toHaveBeenCalledOnce();
	});
	it('fits a dense year to one portrait PNG, including rows below the normal page height', async () => {
		const { app } = appMock();
		const service = new ExportService(app as unknown as App);
		const stage = page(1131, 1850, 'year');
		await service.run({ kind: 'year', date: '2026-01-01' }, 'png', async () => ({ pages: [stage], dispose: vi.fn() }));
		expect(toPng).toHaveBeenCalledWith(stage, 2, 1600);
	});
	it('reads the current week setting through the service and lets explicit firstDay override it', async () => {
		const { app } = appMock();
		let firstDay: 0 | 1 = 0;
		const service = new ExportService(app as unknown as App, () => firstDay);
		const render = vi.fn(async () => ({ pages: [page()], dispose: vi.fn() }));
		await service.run({ kind: 'week', date: '2026-12-06' }, 'png', render);
		expect(render).toHaveBeenLastCalledWith([expect.objectContaining({ startDate: '2026-12-06', endDate: '2026-12-12', weekStart: 0 })], 'current');
		expect(app.fileManager.getAvailablePathForAttachment).toHaveBeenLastCalledWith('手账 2026-W50.png');
		firstDay = 1;
		await service.run({ kind: 'week', date: '2026-12-06' }, 'png', render);
		expect(render).toHaveBeenLastCalledWith([expect.objectContaining({ startDate: '2026-11-30', weekStart: 1 })], 'current');
		await service.run({ kind: 'week', date: '2026-12-06', firstDay: 0 }, 'png', render);
		expect(render).toHaveBeenLastCalledWith([expect.objectContaining({ startDate: '2026-12-06', weekStart: 0 })], 'current');
	});
	it('disposes on raster and save failures, preserving the recognizable canvas error', async () => {
		const { app } = appMock();
		const service = new ExportService(app as unknown as App);
		const dispose = vi.fn();
		const render = vi.fn(async () => ({ pages: [page()], dispose }));
		vi.mocked(toPng).mockRejectedValueOnce(new ExportError('TOO_TALL_FOR_PNG'));
		await expect(service.run({ kind: 'project', projectOverview: true }, 'png', render)).rejects.toMatchObject({ code: 'TOO_TALL_FOR_PNG' });
		expect(dispose).toHaveBeenCalledOnce();
		const cause = new Error('disk full');
		app.vault.createBinary.mockRejectedValueOnce(cause);
		await expect(service.run({ kind: 'month', date: '2026-12-01' }, 'png', render)).rejects.toMatchObject({ code: 'SAVE_FAILED', cause });
		expect(dispose).toHaveBeenCalledTimes(2);
	});
	it('requests light pages for PDF and cleans up even when the renderer returns an incomplete set', async () => {
		const { app } = appMock();
		const service = new ExportService(app as unknown as App);
		const dispose = vi.fn();
		const render = vi.fn(async () => ({ pages: [page()], dispose }));
		const print = vi.spyOn(pdf, 'toPdf').mockResolvedValueOnce(new Uint8Array([1, 2]));
		try {
			await service.run({ kind: 'project', projectOverview: true }, 'pdf', render);
			expect(render).toHaveBeenCalledWith([expect.objectContaining({ projectOverview: true })], 'light');
			expect(dispose).toHaveBeenCalledOnce();
			await expect(service.run({ kind: 'range', startDate: '2026-12-01', endDate: '2026-12-15' }, 'pdf', render)).rejects.toMatchObject({ code: 'EMPTY_EXPORT' });
			expect(dispose).toHaveBeenCalledTimes(2);
		} finally { print.mockRestore(); }
	});
	it('localizes known errors and uses format-neutral generation failures', () => {
		expect(exportErrorMessage(new ExportError('TOO_TALL_FOR_PNG'))).toBe('内容太长，请选 PDF');
		expect(exportErrorMessage(new ExportError('RASTER_FAILED', 'IMAGE_TIMEOUT'))).toBe('无法导出此页面：页面生成超时');
		expect(exportErrorMessage(new ExportError('RASTER_FAILED', 'IMAGE_RENDER'))).toBe('无法导出此页面：页面生成失败');
		setLang('en');
		expect(exportErrorMessage(new ExportError('请至少选择一种页面'))).toBe('Select at least one page type');
		expect(exportErrorMessage(new ExportError('RASTER_FAILED', 'IMAGE_TIMEOUT'))).toBe('Cannot export this page: page generation timed out');
		expect(exportErrorMessage(new ExportError('RASTER_FAILED', 'IMAGE_RENDER'))).toBe('Cannot export this page: page generation failed');
	});
	it.each([
		new Error('Disk full'),
		new Error("ENOENT: no such file or directory, open 'Z:\\example\\planner.png'"),
		new TypeError("Cannot read properties of null (reading 'getContext')"),
		new Error('The source image could not be decoded.'),
		new Error('磁盘已满'),
		'Z:\\example\\planner.png',
		{ message: 'private details' },
		null,
	])('never displays an unknown exception or local path: %s', (error) => {
		expect(exportErrorMessage(error)).toBe('无法导出此页面：页面生成失败');
		setLang('en');
		expect(exportErrorMessage(error)).toBe('Cannot export this page: page generation failed');
	});
	it.each([
		['Failed to fetch', '无法读取图片或字体', 'an image or font cannot be loaded'],
		['Network error', '无法读取图片或字体', 'an image or font cannot be loaded'],
		['SecurityError: Tainted canvas', '图片无法保存', 'the image cannot be saved'],
	])('classifies %s without including its original message', (message, zh, en) => {
		expect(exportErrorMessage(new Error(message))).toBe(`无法导出此页面：${zh}`);
		setLang('en');
		expect(exportErrorMessage(new Error(message))).toBe(`Cannot export this page: ${en}`);
	});
});
