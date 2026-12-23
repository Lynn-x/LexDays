// 全年计划本 PDF：逐页挂载 → 量跳转热区 → 光栅化 → 立刻压成 JPEG 并释放画布 → 合订成带页内链接的 PDF。
// 同一时刻只驻留一张画布；每页之间让出主线程；可随时取消。
import type { App, TFile } from 'obsidian';
import { ExportError } from '../../domain/exportPages';
import { canvasBytes, toCanvas } from './raster';
import { imagePdf, PDF_HEIGHT, PDF_WIDTH, type PdfImage, type PdfLink } from './pdfWriter';
import { waitForExportAssets } from './snapshot';
import { waitForExportFrame } from './runtime';
import { saveExport } from './save';

/** 清晰度与体积的折中：1.5 倍像素、JPEG 0.85，68 页约十几到二十几 MB。 */
export const YEARBOOK_SCALE = 1.5;
export const YEARBOOK_QUALITY = .85;

export class ExportCancelled extends Error {
	constructor() { super('cancelled'); this.name = 'ExportCancelled'; }
}

export interface YearbookSheet {
	/** 已挂好内容的离屏页面根节点。 */
	element: HTMLElement;
	orientation: 'portrait' | 'landscape';
	release: () => void | Promise<void>;
}

export interface YearbookJob {
	count: number;
	fileName: string;
	/** 挂载第 index 页（从 0 起）。热区用 data-lp-yb-to="目标页序号" 标在元素上。 */
	mount: (index: number) => Promise<YearbookSheet>;
	onProgress?: (index: number, count: number) => void;
	signal?: AbortSignal;
}

function checkCancel(signal?: AbortSignal): void {
	if (signal?.aborted) throw new ExportCancelled();
}

/** DOM 热区 → 画布像素。toCanvas 按 fitHeight 等比缩小并水平居中，这里做同样的换算。 */
export function collectLinks(root: HTMLElement, fit: number, width: number, scale: number): PdfLink[] {
	const origin = root.getBoundingClientRect();
	const links: PdfLink[] = [];
	for (const el of root.querySelectorAll<HTMLElement>('[data-lp-yb-to]')) {
		const target = Number(el.dataset.lpYbTo);
		const rect = el.getBoundingClientRect();
		if (!Number.isInteger(target) || rect.width <= 0 || rect.height <= 0) continue;
		const offset = width * (1 - fit) / 2;
		links.push({
			x: ((rect.left - origin.left) * fit + offset) * scale,
			y: (rect.top - origin.top) * fit * scale,
			width: rect.width * fit * scale,
			height: rect.height * fit * scale,
			target,
		});
	}
	return links;
}

export async function renderYearbook(job: YearbookJob): Promise<Uint8Array> {
	if (job.count <= 0) throw new ExportError('EMPTY_EXPORT');
	const images: PdfImage[] = [];
	for (let index = 0; index < job.count; index++) {
		checkCancel(job.signal);
		job.onProgress?.(index, job.count);
		const sheet = await job.mount(index);
		const win = sheet.element.ownerDocument.defaultView ?? activeWindow;
		try {
			checkCancel(job.signal);
			const { element, orientation } = sheet;
			await waitForExportAssets(element);
			const width = element.scrollWidth || element.getBoundingClientRect().width;
			const height = element.scrollHeight || element.getBoundingClientRect().height;
			const pageHeight = orientation === 'portrait' ? width * 297 / 210 : width * 210 / 297;
			const fit = Math.min(1, pageHeight / height);
			const links = collectLinks(element, fit, width, YEARBOOK_SCALE);
			const canvas = await toCanvas(element, YEARBOOK_SCALE, { top: 0, height, fitHeight: pageHeight });
			try {
				images.push({
					jpeg: await canvasBytes(canvas, 'image/jpeg', YEARBOOK_QUALITY),
					width: canvas.width, height: canvas.height, links,
					page: orientation === 'portrait' ? { width: PDF_HEIGHT, height: PDF_WIDTH } : undefined,
				});
			} finally { canvas.width = 0; canvas.height = 0; }
		} finally { await sheet.release(); }
		// 让出主线程，界面能刷新进度、响应「取消」。
		await waitForExportFrame(win);
		await new Promise<void>((resolve) => win.setTimeout(resolve, 0));
	}
	checkCancel(job.signal);
	return imagePdf(images);
}

export async function exportYearbook(app: App, job: YearbookJob): Promise<TFile> {
	const bytes = await renderYearbook(job);
	checkCancel(job.signal);
	return saveExport(app, job.fileName, bytes);
}
