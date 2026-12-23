import { ExportError } from '../../domain/exportPages';

/** 页内跳转热区：坐标是图片像素（左上角原点），target 是目标页序号（从 0 起）。 */
export type PdfLink = { x: number; y: number; width: number; height: number; target: number };
export type PdfImage = { jpeg: Uint8Array; width: number; height: number; page?: { width: number; height: number }; links?: readonly PdfLink[] };
export const PDF_WIDTH = 841.889764;
export const PDF_HEIGHT = 595.275591;
const encode = (value: string) => new TextEncoder().encode(value);

/** PDF 1.4 with JPEG/DCT streams. All offsets and lengths are bytes, never string lengths. */
export function imagePdf(images: readonly PdfImage[]): Uint8Array {
	if (!images.length) throw new ExportError('EMPTY_EXPORT');
	const chunks: Uint8Array[] = [];
	const offsets = [0];
	let length = 0;
	function append(value: Uint8Array | string): void {
		const bytes = typeof value === 'string' ? encode(value) : value;
		chunks.push(bytes); length += bytes.length;
	}
	function object(id: number, content: string | Uint8Array[]): void {
		offsets[id] = length;
		append(`${id} 0 obj\n`);
		if (typeof content === 'string') append(content);
		else for (const chunk of content) append(chunk);
		append('\nendobj\n');
	}
	append('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
	object(1, '<< /Type /Catalog /Pages 2 0 R >>');
	object(2, `<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
	images.forEach((image, i) => {
		const { jpeg, width, height } = image;
		const page = image.page ?? { width: PDF_WIDTH, height: PDF_HEIGHT };
		if (![page.width, page.height].every((n) => Number.isFinite(n) && n > 0)) throw new ExportError('INVALID_PDF_IMAGE');
		if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg[jpeg.length - 2] !== 255 || jpeg[jpeg.length - 1] !== 217) throw new ExportError('INVALID_PDF_IMAGE');
		const id = 3 + i * 3;
		const factor = Math.min(page.width / width, page.height / height);
		const w = width * factor, h = height * factor;
		const command = encode(`q\n${w.toFixed(5)} 0 0 ${h.toFixed(5)} 0 ${Math.max(0, page.height - h).toFixed(5)} cm\n/Im${i} Do\nQ`);
		const annots = (image.links ?? [])
			.filter((link) => Number.isInteger(link.target) && link.target >= 0 && link.target < images.length && link.width > 0 && link.height > 0)
			.map((link) => {
				const x1 = link.x * factor, x2 = (link.x + link.width) * factor;
				const y2 = page.height - link.y * factor, y1 = page.height - (link.y + link.height) * factor;
				return `<< /Type /Annot /Subtype /Link /Rect [${x1.toFixed(2)} ${y1.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)}] /Border [0 0 0] /Dest [${3 + link.target * 3} 0 R /Fit] >>`;
			});
		object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /XObject << /Im${i} ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R${annots.length ? ` /Annots [${annots.join(' ')}]` : ''} >>`);
		object(id + 1, [encode(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`), jpeg, encode('\nendstream')]);
		object(id + 2, [encode(`<< /Length ${command.length} >>\nstream\n`), command, encode('\nendstream')]);
	});
	const xref = length;
	append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
	for (const offset of offsets.slice(1)) append(`${String(offset).padStart(10, '0')} 00000 n \n`);
	append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
	const result = new Uint8Array(length);
	let position = 0;
	for (const chunk of chunks) { result.set(chunk, position); position += chunk.length; }
	return result;
}
