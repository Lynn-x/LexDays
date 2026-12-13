import { Platform } from 'obsidian';
import { ExportError, EXPORT_VALIDATION, MAX_EXPORT_PAGES, pdfPageLayout, type ExportPage } from '../../domain/exportPages';
import { canvasBytes, toCanvas } from './raster';
import { imagePdf, PDF_HEIGHT, PDF_WIDTH, type PdfImage } from './pdfWriter';
import { snapshot, waitForExportAssets } from './snapshot';

export type PrintOptions = { landscape: boolean; printBackground: boolean; preferCSSPageSize: boolean };
export interface PdfPrinter { printToPDF: (options: PrintOptions) => Promise<Uint8Array> }
export interface PdfOptions {
	/** Injection for host adaptation/testing; never loaded on mobile. */
	getPrinter?: (doc: Document) => PdfPrinter | null;
	raster?: typeof toCanvas;
	pageKinds?: readonly ExportPage['kind'][];
	/** Optional diagnostics for tests/host adapters; no UI or logging is emitted by default. */
	onVectorFailure?: (error: unknown) => void;
}

/** Electron is optional and is resolved only inside the guarded desktop call. */
function desktopPrinter(doc: Document): PdfPrinter | null {
	const host = doc.defaultView as (Window & { require?: (name: string) => unknown }) | null;
	if (!host?.require) return null;
	const electron = host.require('electron') as { remote?: { getCurrentWebContents?: () => PdfPrinter } };
	if (electron.remote?.getCurrentWebContents) return electron.remote.getCurrentWebContents();
	const remote = host.require('@electron/remote') as { getCurrentWebContents?: () => PdfPrinter };
	return remote.getCurrentWebContents?.() ?? null;
}

const queues = new WeakMap<Document, Promise<unknown>>();
type PageLayout = ReturnType<typeof pdfPageLayout> & { width: number; height: number };

/** Chromium emits plain page/font dictionaries even though its content streams are compressed. */
function validVectorPdf(bytes: Uint8Array, count: number, hasText: boolean, exactCount: boolean): boolean {
	const pdf = new TextDecoder().decode(bytes);
	const actual = [...pdf.matchAll(/\/Type\s*\/Page\b/g)].length;
	return pdf.startsWith('%PDF-') && /%%EOF\s*$/.test(pdf)
		&& (exactCount ? actual === count : actual >= count)
		&& /stream\r?\n[\s\S]+?\r?\nendstream/.test(pdf)
		&& (!hasText || /\/Font\s*(?:<<|\d+\s+\d+\s+R)/.test(pdf));
}

async function vectorPdf(pages: readonly HTMLElement[], layouts: readonly PageLayout[], printer: PdfPrinter): Promise<Uint8Array> {
	const doc = pages[0]!.ownerDocument;
	const previous = queues.get(doc) ?? Promise.resolve();
	const job = previous.catch(() => {}).then(async () => {
		const stage = doc.createElement('div');
		stage.className = 'lp-export-print print';
		const html = doc.documentElement;
		const marked = html.classList.contains('lp-export-printing');
		const oldPaper = html.style.getPropertyValue('--lp-export-paper');
		const oldPriority = html.style.getPropertyPriority('--lp-export-paper');
		try {
			for (const [index, page] of pages.entries()) {
				const layout = layouts[index]!;
				const sheet = doc.createElement('section');
				sheet.className = layout.orientation === 'portrait' ? 'lp-export-sheet is-portrait' : 'lp-export-sheet';
				sheet.style.setProperty('--lp-export-sheet-width', `${layout.width}px`);
				sheet.style.setProperty('--lp-export-sheet-height', `${layout.pageHeight}px`);
				const copy = await snapshot(page);
				if (layout.fit < 1) {
					sheet.className += ' lp-export-sheet-fit';
					sheet.style.setProperty('--lp-export-fit', String(layout.fit));
					const fitted = doc.createElement('div');
					fitted.className = 'lp-export-fit';
					fitted.appendChild(copy); sheet.appendChild(fitted);
				} else sheet.appendChild(copy);
				stage.appendChild(sheet);
			}
			const computed = doc.defaultView?.getComputedStyle(pages[0]!);
			const paper = computed?.getPropertyValue('--color-base-00').trim() || computed?.backgroundColor;
			if (paper) html.style.setProperty('--lp-export-paper', paper);
			html.classList.add('lp-export-printing');
			doc.body.appendChild(stage);
			await doc.fonts.ready;
			const bytes = await printer.printToPDF({ landscape: layouts.every((l) => l.orientation === 'landscape'), printBackground: true, preferCSSPageSize: true });
			if (!validVectorPdf(bytes, layouts.reduce((sum, layout) => sum + layout.count, 0), pages.some((page) => Boolean(page.innerText?.trim())), layouts.every((l) => l.orientation === 'portrait'))) throw new ExportError('RASTER_FAILED');
			return new Uint8Array(bytes);
		} finally {
			stage.remove();
			if (!marked) html.classList.remove('lp-export-printing');
			if (oldPaper) html.style.setProperty('--lp-export-paper', oldPaper, oldPriority);
			else html.style.removeProperty('--lp-export-paper');
		}
	});
	queues.set(doc, job);
	try { return await job; } finally { if (queues.get(doc) === job) queues.delete(doc); }
}

export async function toPdf(pages: readonly HTMLElement[], options: PdfOptions = {}): Promise<Uint8Array> {
	if (!pages.length) throw new ExportError('EMPTY_EXPORT');
	await Promise.all(pages.map(waitForExportAssets));
	const layouts = pages.map((page, index) => {
		const width = page.scrollWidth || page.getBoundingClientRect().width;
		const height = page.scrollHeight || page.getBoundingClientRect().height;
		const kind = options.pageKinds?.[index] ?? page.dataset?.lpExportKind;
		return { width, height, ...pdfPageLayout(width, height, kind === 'week' || kind === 'month' || kind === 'project' || kind === 'year' || kind === 'my100' ? kind : undefined) };
	});
	const physicalPages = layouts.reduce((sum, layout) => sum + layout.count, 0);
	if (physicalPages > MAX_EXPORT_PAGES) throw new ExportError(EXPORT_VALIDATION.tooLong);
	if (Platform.isDesktopApp) {
		try {
			const printer = (options.getPrinter ?? desktopPrinter)(pages[0]!.ownerDocument);
			if (printer?.printToPDF) return await vectorPdf(pages, layouts, printer);
		} catch (error) { options.onVectorFailure?.(error); }
	}
	const images: PdfImage[] = [];
	for (const [index, page] of pages.entries()) {
		const { height, pageHeight, fit, orientation } = layouts[index]!;
		for (let top = 0; top < height; top += fit < 1 || orientation === 'portrait' ? height : pageHeight) {
			const slice = fit < 1 || orientation === 'portrait' ? { top: 0, height, fitHeight: pageHeight } : { top, height: Math.min(pageHeight, height - top) };
			const canvas = await (options.raster ?? toCanvas)(page, 2, slice);
			try {
				images.push({ jpeg: await canvasBytes(canvas, 'image/jpeg'), width: canvas.width, height: canvas.height,
					page: orientation === 'portrait' ? { width: PDF_HEIGHT, height: PDF_WIDTH } : undefined });
			} finally { canvas.width = 0; canvas.height = 0; }
		}
	}
	return imagePdf(images);
}
