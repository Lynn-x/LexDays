import { ExportError } from '../../domain/exportPages';
import { snapshot } from './snapshot';

export const PNG_SCALE = 2;
const MAX_SIDE = 16_000;
const MAX_PIXELS = 16_777_216;
export type RasterSlice = { top: number; height: number; fitHeight?: number };

export function rasterSize(width: number, height: number, scale = PNG_SCALE): { width: number; height: number } {
	const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
	if (![w, h, scale].every(Number.isFinite) || w <= 0 || h <= 0 || scale <= 0) throw new ExportError('RASTER_FAILED');
	if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) throw new ExportError('TOO_TALL_FOR_PNG');
	return { width: w, height: h };
}

/** Read-only, fully expanded stage required. PDF may request bounded strips of a long stage. */
export async function toCanvas(element: HTMLElement, scale = PNG_SCALE, slice?: RasterSlice): Promise<HTMLCanvasElement> {
	let width = element.scrollWidth || element.getBoundingClientRect().width;
	let height = element.scrollHeight || element.getBoundingClientRect().height;
	if (slice && (!Number.isFinite(slice.top) || slice.top < 0 || slice.height <= 0 || slice.top >= height)) throw new ExportError('RASTER_FAILED');
	if (slice?.fitHeight !== undefined && (!Number.isFinite(slice.fitHeight) || slice.fitHeight <= 0 || slice.top !== 0)) throw new ExportError('RASTER_FAILED');
	rasterSize(width, slice?.fitHeight ?? (slice ? Math.min(slice.height, height - slice.top) : height), scale);
	const doc = element.ownerDocument;
	const win = doc.defaultView;
	if (!win) throw new ExportError('RASTER_FAILED');
	const root = await snapshot(element);
	width = element.scrollWidth || element.getBoundingClientRect().width;
	height = element.scrollHeight || element.getBoundingClientRect().height;
	const size = rasterSize(width, slice?.fitHeight ?? (slice ? Math.min(slice.height, height - slice.top) : height), scale);
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(size.height / scale));
	const foreign = doc.createElementNS(svg.namespaceURI, 'foreignObject');
	foreign.setAttribute('width', String(width)); foreign.setAttribute('height', String(height));
	foreign.setAttribute('y', String(-(slice?.top ?? 0)));
	if (slice?.fitHeight !== undefined) {
		const fit = Math.min(1, slice.fitHeight / height);
		foreign.setAttribute('transform', `translate(${width * (1 - fit) / 2} 0) scale(${fit})`);
		const paper = doc.createElementNS(svg.namespaceURI, 'rect');
		paper.setAttribute('width', String(width)); paper.setAttribute('height', String(slice.fitHeight));
		paper.setAttribute('fill', root.style.backgroundColor);
		svg.appendChild(paper);
	}
	foreign.appendChild(root); svg.appendChild(foreign);
	const image = doc.createElement('img');
	// A data URL keeps embedded fonts/images origin-clean in WebKit; SVG blob URLs can taint it.
	image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new win.XMLSerializer().serializeToString(svg));
	try {
		await image.decode();
		const canvas = doc.createElement('canvas');
		canvas.width = size.width; canvas.height = size.height;
		const context = canvas.getContext('2d');
		if (!context) throw new ExportError('RASTER_FAILED');
		context.drawImage(image, 0, 0, size.width, size.height);
		return canvas;
	} catch { throw new ExportError('RASTER_FAILED'); }
}

export async function toPng(element: HTMLElement, scale = PNG_SCALE): Promise<Uint8Array> {
	const canvas = await toCanvas(element, scale);
	try {
		const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new ExportError('RASTER_FAILED')), 'image/png'));
		return new Uint8Array(await blob.arrayBuffer());
	} finally { canvas.width = 0; canvas.height = 0; }
}
