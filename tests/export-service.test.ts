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
function page(width = 1600, height = 1131, kind?: 'week' | 'month' | 'project'): HTMLElement {
	const classes = new Set<string>();
	const doc = {
		fonts: { ready: Promise.resolve() },
		body: { appendChild: vi.fn() },
		documentElement: { classList: { contains: (key: string) => classes.has(key), add: (key: string) => classes.add(key), remove: (key: string) => classes.delete(key) }, style: cssStyle() },
		defaultView: { getComputedStyle: () => ({ getPropertyValue: () => 'rgb(255, 255, 255)' }) },
		createElement: vi.fn(() => ({ appendChild: vi.fn(), remove: vi.fn(), className: '', style: cssStyle() })),
	};
	return { scrollWidth: width, scrollHeight: height, ownerDocument: doc, innerText: 'Target text', dataset: { lpExportKind: kind }, getBoundingClientRect: () => ({ width, height }) } as unknown as HTMLElement;
}
function canvasRaster() {
	return vi.fn<typeof toCanvas>(async () => ({
		width: 3200, height: 2262,
		toBlob: (callback: BlobCallback) => callback(new Blob([new Uint8Array([255, 216, 128, 255, 217])], { type: 'image/jpeg' })),
	} as unknown as HTMLCanvasElement));
}
beforeEach(() => { vi.clearAllMocks(); Platform.isDesktopApp = false; setLang('zh'); });
afterEach(() => setLang('zh'));

describe('PDF export selection and recovery', () => {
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
	it('rejects empty exports, invalid dimensions and more than 66 physical pages', async () => {
		await expect(toPdf([])).rejects.toMatchObject({ code: 'EMPTY_EXPORT' });
		await expect(toPdf([page(0)])).rejects.toMatchObject({ code: 'RASTER_FAILED' });
		await expect(toPdf([page(1600, 80_000)])).rejects.toMatchObject({ code: '最多导出 12 个月' });
	});
});

describe('PNG canvas guards', () => {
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
	it('does not show a success toast if createBinary fails', async () => {
		const { app } = appMock();
		app.vault.createBinary.mockRejectedValueOnce(new Error('exists'));
		await expect(saveExport(app as unknown as App, 'A.png', new Uint8Array())).rejects.toThrow('exists');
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
		app.vault.createBinary.mockRejectedValueOnce(new Error('disk full'));
		await expect(service.run({ kind: 'month', date: '2026-12-01' }, 'png', render)).rejects.toThrow('disk full');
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
	it('localizes errors without exposing internal exception messages', () => {
		expect(exportErrorMessage(new ExportError('TOO_TALL_FOR_PNG'))).toBe('内容太长，请选 PDF');
		setLang('en');
		expect(exportErrorMessage(new ExportError('请至少选择一种页面'))).toBe('Select at least one page type');
		expect(exportErrorMessage(new Error('internal details'))).toBe('Could not export this page');
	});
});
