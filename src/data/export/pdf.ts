import { Platform } from 'obsidian';
import { ExportError, EXPORT_VALIDATION, MAX_EXPORT_PAGES, pdfPageLayout, pdfRasterSlices, type ExportPage } from '../../domain/exportPages';
import { canvasBytes, PNG_SCALE, toCanvas } from './raster';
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

/** Prefer a bridge already exposed by the desktop host; fall back to Electron only when absent. */
function desktopPrinter(doc: Document): PdfPrinter | null {
	const host = doc.defaultView as (Window & {
		electron?: { remote?: { getCurrentWebContents?: () => PdfPrinter } };
		require?: (name: string) => unknown;
	}) | null;
	const bridge = host?.electron?.remote?.getCurrentWebContents?.();
	if (bridge) return bridge;
	if (!host?.require) return null;
	try {
		const electron = host.require('electron') as { remote?: { getCurrentWebContents?: () => PdfPrinter } } | undefined;
		const printer = electron?.remote?.getCurrentWebContents?.();
		if (printer) return printer;
	} catch { /* fall through to @electron/remote */ }
	try {
		const remote = host.require('@electron/remote') as { getCurrentWebContents?: () => PdfPrinter } | undefined;
		return remote?.getCurrentWebContents?.() ?? null;
	} catch {
		return null;
	}
}

const queues = new WeakMap<Document, Promise<unknown>>();
type PageLayout = ReturnType<typeof pdfPageLayout> & { width: number; height: number };

/** Chromium emits plain page/font dictionaries even though its content streams are compressed. */
function validVectorPdf(bytes: Uint8Array, count: number, hasText: boolean): boolean {
	const pdf = new TextDecoder().decode(bytes);
	const actual = [...pdf.matchAll(/\/Type\s*\/Page\b/g)].length;
	return pdf.startsWith('%PDF-') && /%%EOF\s*$/.test(pdf)
		&& actual === count
		&& /stream\r?\n[\s\S]+?\r?\nendstream/.test(pdf)
		&& (!hasText || /\/Font\s*(?:<<|\d+\s+\d+\s+R)/.test(pdf));
}

function textNodes(root: HTMLElement) {
	const nodes: Text[] = [];
	const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.textContent?.trim() && node.parentElement?.localName !== 'style') nodes.push(node as Text);
	}
	return nodes;
}

/** 在未缩放的打印快照上量行。保留字形上下余量，普通明细整行换页。 */
function vectorSlices(copy: HTMLElement, height: number, limit: number) {
	const origin = copy.getBoundingClientRect().top;
	const rows: { top: number; bottom: number }[] = [];
	const range = copy.ownerDocument.createRange();
	const bounds = textNodes(copy).map((node) => {
		range.selectNodeContents(node);
		let top = Infinity, bottom = -Infinity;
		for (const rect of range.getClientRects()) {
			if (!rect.width || rect.bottom <= rect.top) continue;
			const y = rect.top - origin, end = rect.bottom - origin;
			top = Math.min(top, y);
			bottom = Math.max(bottom, end);
			rows.push({ top: y, bottom: end });
		}
		return { top, bottom };
	});
	for (const row of copy.querySelectorAll('.lp-focus-detail')) {
		const rect = row.getBoundingClientRect();
		if (rect.height <= limit) rows.push({ top: rect.top - origin, bottom: rect.bottom - origin });
	}
	// 各列交叠的文字必须一起放下。只有确实没有间隙且整段超过一页时才等比缩小。
	const bands: typeof rows = [];
	for (const row of rows.sort((a, b) => a.top - b.top)) {
		const last = bands.at(-1);
		if (last && row.top < last.bottom) last.bottom = Math.max(last.bottom, row.bottom);
		else bands.push(row);
	}
	let capacity = limit;
	for (const [i, band] of bands.entries()) {
		// 页边给字形最多留两像素，相邻明细等紧密排版保留原有间隙的中点。
		if (i === 0) band.top -= 2;
		const next = bands[i + 1];
		const gap = (next?.top ?? height) - band.bottom;
		const pad = Math.max(0, Math.min(2, gap / 2));
		band.bottom += pad;
		if (next) next.top -= pad;
		capacity = Math.max(capacity, band.bottom - band.top);
	}
	return { slices: pdfRasterSlices(height, capacity, bands), bounds, fit: limit / capacity };
}

/** @page 横向 A4 零边距。Chromium 的 594.96 pt 约为 793.28 CSS px，
 * 按毫米换算向下取整并再留一像素。只缩放画面，不让打印 zoom 重排文字。 */
function paginateSheet(sheet: HTMLElement, copy: HTMLElement, layout: PageLayout, remaining: number) {
	const height = Math.max(layout.height, copy.scrollHeight, copy.getBoundingClientRect().height);
	const scale = Number(sheet.ownerDocument.defaultView?.getComputedStyle(sheet).getPropertyValue('--lp-export-print-scale'));
	const limit = Math.floor((Math.floor(210 * 96 / 25.4) - 1) / scale);
	if (!Number.isFinite(limit) || limit <= 0) throw new ExportError('RASTER_FAILED');
	const { slices, bounds, fit } = layout.fit < 1
		? { slices: [{ top: 0, height }], bounds: [], fit: Math.min(1, limit / height) }
		: vectorSlices(copy, height, limit);
	if (slices.length > remaining) throw new ExportError(EXPORT_VALIDATION.tooLong);
	for (const slice of slices) {
		const part = sheet.cloneNode(false) as HTMLElement;
		part.classList.add('lp-export-sheet-slice');
		part.style.setProperty('--lp-export-sheet-height', String(slice.height * fit) + 'px');
		part.style.setProperty('--lp-export-offset', String(-slice.top) + 'px');
		part.style.setProperty('--lp-export-fit', String(fit));
		const viewport = sheet.ownerDocument.createElement('div');
		viewport.className = 'lp-export-slice';
		const clone = slice === slices.at(-1) ? copy : copy.cloneNode(true) as HTMLElement;
		// 单靠 overflow 裁剪，页外文字仍可能进入 PDF 内容流。隐藏时保留原占位和换行。
		if (bounds.length) {
			const nodes = textNodes(clone);
			for (const [index, box] of bounds.entries()) {
				if (box.top < slice.top + slice.height && box.bottom > slice.top) continue;
				const hidden = sheet.ownerDocument.createElement('span');
				hidden.className = 'lp-export-hidden';
				nodes[index]!.replaceWith(hidden);
				hidden.appendChild(nodes[index]!);
			}
		}
		viewport.appendChild(clone);
		part.appendChild(viewport);
		sheet.before(part);
	}
	sheet.remove();
	return slices.length;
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
			const pending: { sheet: HTMLElement; copy: HTMLElement; layout: PageLayout }[] = [];
			for (const [index, page] of pages.entries()) {
				const layout = layouts[index]!;
				const sheet = doc.createElement('section');
				sheet.className = layout.orientation === 'portrait' ? 'lp-export-sheet is-portrait' : 'lp-export-sheet';
				sheet.style.setProperty('--lp-export-sheet-width', `${layout.width}px`);
				sheet.style.setProperty('--lp-export-sheet-height', `${layout.pageHeight}px`);
				const copy = await snapshot(page);
				if (layout.orientation === 'landscape' && (layout.count > 1 || layout.fit < 1)) {
					sheet.appendChild(copy);
					pending.push({ sheet, copy, layout });
				} else if (layout.fit < 1) {
					sheet.className += ' lp-export-sheet-fit';
					sheet.style.setProperty('--lp-export-fit', String(layout.fit));
					const fitted = doc.createElement('div');
					fitted.className = 'lp-export-fit';
					fitted.appendChild(copy); sheet.appendChild(fitted);
				} else sheet.appendChild(copy);
				stage.appendChild(sheet);
			}
			const computed = doc.defaultView?.getComputedStyle(pages[0]!);
			// 纸色先取页面自己的底色（跟随主题，或 Style Settings 里选的纸张），透明时退回主题底色，避免导出成黑底
			const own = computed?.backgroundColor ?? '';
			const opaque = own && !/^transparent$|rgba\([^)]*,\s*0\)$/.test(own) ? own : '';
			const paper = opaque || computed?.getPropertyValue('--color-base-00').trim();
			if (paper) html.style.setProperty('--lp-export-paper', paper);
			html.classList.add('lp-export-printing');
			doc.body.appendChild(stage);
			await doc.fonts.ready;
			let count = pages.length - pending.length;
			for (const { sheet, copy, layout } of pending) {
				count += paginateSheet(sheet, copy, layout, MAX_EXPORT_PAGES - count);
			}
			const bytes = await printer.printToPDF({ landscape: layouts.every((l) => l.orientation === 'landscape'), printBackground: true, preferCSSPageSize: true });
			if (!validVectorPdf(bytes, count, pages.some((page) => Boolean(page.innerText?.trim())))) throw new ExportError('RASTER_FAILED');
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

function rasterSlices(page: HTMLElement, { height, pageHeight, fit, orientation, count }: PageLayout) {
	if (fit < 1 || orientation === 'portrait') return [{ top: 0, height, fitHeight: pageHeight }];
	if (count === 1) return [{ top: 0, height }];
	const origin = page.getBoundingClientRect().top;
	const edge = (y: number) => Math.round((y - origin) * PNG_SCALE) / PNG_SCALE;
	const rows: { top: number; bottom: number }[] = [];
	let range: Range | undefined;
	function protectLines(node: Node) {
		range ??= page.ownerDocument.createRange();
		range.selectNodeContents(node);
		for (const line of range.getClientRects()) {
			if (line.bottom <= line.top || line.width === 0) continue;
			rows.push({ top: Math.floor(line.top - origin) - 1, bottom: line.bottom - origin + 1 });
		}
	}
	// 只量文字节点。整列或长日程的盒子可能跨页，各列的标题、刻度和全天项要逐行避让。
	for (const grid of page.querySelectorAll('.lp-tl2')) {
		const walker = page.ownerDocument.createTreeWalker(grid, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node.textContent?.trim()) protectLines(node);
		}
	}
	for (const row of page.querySelectorAll('.lp-focus-detail')) {
		const rect = row.getBoundingClientRect();
		if (rect.height <= pageHeight) {
			// 普通明细以整行的上边框为界。对齐到 2 倍光栅的像素边缘。
			rows.push({ top: edge(rect.top), bottom: edge(rect.bottom) });
		} else {
			// 单条明细本身超过一页时，改为保护每一行实际排版的文字。
			for (const cell of row.children) protectLines(cell);
		}
	}
	// 没有碰到文字的切点也要落在光栅像素边缘，避免相邻切片重复半个像素。
	const limit = rows.length ? Math.floor(pageHeight * PNG_SCALE) / PNG_SCALE : pageHeight;
	return pdfRasterSlices(height, limit, rows);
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
	const slices = pages.map((page, index) => rasterSlices(page, layouts[index]!));
	if (slices.reduce((total, parts) => total + parts.length, 0) > MAX_EXPORT_PAGES) throw new ExportError(EXPORT_VALIDATION.tooLong);
	const images: PdfImage[] = [];
	for (const [index, page] of pages.entries()) {
		const { orientation } = layouts[index]!;
		for (const slice of slices[index]!) {
			const canvas = await (options.raster ?? toCanvas)(page, PNG_SCALE, slice);
			try {
				images.push({ jpeg: await canvasBytes(canvas, 'image/jpeg'), width: canvas.width, height: canvas.height,
					page: orientation === 'portrait' ? { width: PDF_HEIGHT, height: PDF_WIDTH } : undefined });
			} finally { canvas.width = 0; canvas.height = 0; }
		}
	}
	return imagePdf(images);
}
