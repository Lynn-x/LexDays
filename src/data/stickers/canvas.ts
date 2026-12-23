import { imageSize } from './ingest';
import type { AlphaImage, RgbaImage } from '../../domain/stickerMask';
export async function decodeRgba(blob: Blob, doc: Document = activeDocument): Promise<RgbaImage> {
	const image = new doc.defaultView!.Image(), url = URL.createObjectURL(blob);
	try {
		image.src = url; await image.decode();
		const canvas = doc.createElement('canvas'); const size = imageSize(image.naturalWidth, image.naturalHeight); canvas.width = size.width; canvas.height = size.height;
		const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Canvas unavailable');
		ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
		return { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
	} finally { URL.revokeObjectURL(url); }
}
export async function encodePng(image: RgbaImage, doc: Document = activeDocument): Promise<ArrayBuffer> {
	const canvas = doc.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
	const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Canvas unavailable');
	const pixels = ctx.createImageData(image.width, image.height); pixels.data.set(image.data); ctx.putImageData(pixels, 0, 0);
	return new Promise<ArrayBuffer>((resolve, reject) => canvas.toBlob((blob) => { if (blob) void blob.arrayBuffer().then(resolve, reject); else reject(new Error('Image encoding failed')); }, 'image/png'));
}
export function maskRgba(mask: AlphaImage): RgbaImage {
	const data = new Uint8ClampedArray(mask.alpha.length * 4);
	for (let i = 0; i < mask.alpha.length; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = Math.round(mask.alpha[i]! * 255); data[i * 4 + 3] = 255; }
	return { width: mask.width, height: mask.height, data };
}
export function rgbaMask(image: RgbaImage): AlphaImage {
	return { width: image.width, height: image.height, alpha: Float32Array.from({ length: image.width * image.height }, (_, i) => image.data[i * 4]! / 255) };
}
export function dataUrl(bytes: ArrayBuffer, mime: string): string {
	const values = new Uint8Array(bytes); let binary = '';
	for (let start = 0; start < values.length; start += 8192) binary += String.fromCharCode(...values.subarray(start, start + 8192));
	return `data:${mime};base64,${btoa(binary)}`;
}
