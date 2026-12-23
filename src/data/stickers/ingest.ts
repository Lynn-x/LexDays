import { validPhotoDate } from '../../domain/stickers';
import { sha256 } from './binary';

export interface PhotoInput { blob: Blob; name?: string; source?: 'file' | 'clipboard' }
export function photoInputs(inputs: readonly (PhotoInput | Blob)[], source: 'file' | 'clipboard' = 'file'): PhotoInput[] {
	return inputs.map((input) => 'blob' in input ? input : { blob: input, name: 'name' in input && typeof input.name === 'string' ? input.name : undefined, source });
}
/** Ignore URL/text payloads. Call only inside the planner/sidebar, outside inputs. */
export function transferredPhotos(transfer: DataTransfer, source: 'file' | 'clipboard' = 'file'): PhotoInput[] {
	return photoInputs([...transfer.files], source);
}
export interface PhotoCapture { date: string; time: string; key: string }
export interface PhotoIdentity {
	input: PhotoInput; sourceSha256: string; capture?: PhotoCapture; date?: string;
	screenshot: boolean;
}
export interface PreparedPhoto extends PhotoIdentity {
	bytes: ArrayBuffer; extension: 'webp'; width: number; height: number;
}
export type ExifReader = (blob: Blob) => Promise<Record<string, unknown> | undefined>;
export const readPhotoExif: ExifReader = async (blob) => {
	try {
		// JPEG APP1, WebP EXIF and PNG eXIf contain a TIFF header. Follow only IFD0 → ExifIFD.
		const v = new DataView(await blob.arrayBuffer());
		const find = (at: number) => v.getUint32(at) === 0x45786966 && v.getUint16(at + 4) === 0;
		let base = -1;
		if (v.getUint16(0) === 0xffd8) {
			for (let p = 2; p + 10 < v.byteLength && v.getUint8(p) === 255; ) {
				const marker = v.getUint8(p + 1);
				if (marker === 0xda || marker === 0xd9) break;
				if (marker === 0xe1 && find(p + 4)) { base = p + 10; break; }
				p += 2 + v.getUint16(p + 2);
			}
		} else if (v.getUint32(0) === 0x52494646) {
			for (let p = 12; p + 8 < v.byteLength; ) {
				if (v.getUint32(p) === 0x45584946) { base = p + 8 + (find(p + 8) ? 6 : 0); break; }
				const n = v.getUint32(p + 4, true); p += 8 + n + n % 2;
			}
		} else if (v.getUint32(0) === 0x89504e47) {
			for (let p = 8; p + 12 < v.byteLength; p += 12 + v.getUint32(p)) {
				if (v.getUint32(p + 4) === 0x65584966) { base = p + 8; break; }
			}
		}
		if (base < 0) return;
		const le = v.getUint16(base) === 0x4949;
		const u16 = (pos: number) => v.getUint16(base + pos, le), u32 = (pos: number) => v.getUint32(base + pos, le);
		if (u16(2) !== 42) return;
		const tags: Record<string, string> = {};
		function directory(at: number, root: boolean) {
			const count = u16(at);
			for (let i = 0; i < count; i++) {
				const pos = at + 2 + i * 12, tag = u16(pos);
				if (root && tag === 0x8769) directory(u32(pos + 8), false);
				if ((tag !== 0x9003 && tag !== 0x9011) || u16(pos + 2) !== 2) continue;
				const length = u32(pos + 4);
				if (length < 6 || length > 32) continue;
				const text = new Uint8Array(v.buffer, base + u32(pos + 8), length);
				tags[tag === 0x9003 ? 'DateTimeOriginal' : 'OffsetTimeOriginal'] = new TextDecoder().decode(text).split('\0')[0]!;
			}
		}
		directory(u32(4), true);
		return tags;
	} catch { return undefined; }
};

export function captureTime(tags?: Record<string, unknown>): PhotoCapture | undefined {
	const raw = tags?.DateTimeOriginal;
	if (typeof raw !== 'string') return undefined;
	const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw);
	if (!m) return undefined;
	const date = `${m[1]}-${m[2]}-${m[3]}`, time = `${m[4]}${m[5]}`;
	if (!validPhotoDate(date) || Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59) return undefined;
	const offset = typeof tags?.OffsetTimeOriginal === 'string' && /^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(tags.OffsetTimeOriginal) ? tags.OffsetTimeOriginal : '';
	// EXIF wall-clock date is the date at the shooting location. Never UTC-shift it.
	const local = `${date}T${m[4]}:${m[5]}:${m[6]}`;
	const instant = new Date(local + offset);
	return Number.isFinite(instant.getTime()) ? { date, time, key: offset ? instant.toISOString() : local } : undefined;
}
export function isPhoto(input: PhotoInput): boolean {
	return /^image\/(?:jpe?g|png|webp|heic|heif|avif|gif|bmp)$/i.test(input.blob.type) || (!input.blob.type && /\.(?:jpe?g|png|webp|heic|heif|avif|gif|bmp)$/i.test(input.name ?? ''));
}
export function imageSize(width: number, height: number): { width: number; height: number } {
	const factor = Math.min(1, 1600 / Math.max(width, height));
	return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}
export async function compressPhoto(blob: Blob, doc: Document = activeDocument): Promise<Pick<PreparedPhoto, 'bytes' | 'extension' | 'width' | 'height'>> {
	const win = doc.defaultView!;
	const url = URL.createObjectURL(blob), img = new win.Image();
	try {
		img.src = url; await img.decode();
		const size = imageSize(img.naturalWidth, img.naturalHeight);
		const canvas = doc.createElement('canvas'); canvas.width = size.width; canvas.height = size.height;
		const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Canvas unavailable');
		ctx.drawImage(img, 0, 0, size.width, size.height);
		const encode = (mime: string, quality: number) => new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error('Image encoding failed')), mime, quality));
		let result = await encode('image/webp', .8);
		if (result.type !== 'image/webp') throw new Error('WebP unavailable');
		for (const quality of [.7, .6]) { if (result.size <= 140 * 1024) break; result = await encode('image/webp', quality); }
		// All output comes from Canvas. Source EXIF/GPS chunks never enter the output.
		return { bytes: await result.arrayBuffer(), extension: 'webp', ...size };
	} finally { URL.revokeObjectURL(url); img.src = ''; }
}
async function inspectPhoto(input: PhotoInput, date?: string, exif: ExifReader = readPhotoExif): Promise<PhotoIdentity> {
	if (date && !validPhotoDate(date)) throw new Error('Invalid date');
	const sourceSha256 = await sha256(await input.blob.arrayBuffer());
	let tags: Record<string, unknown> | undefined;
	try { tags = await exif(input.blob); } catch { /* Screenshots and unsupported EXIF have no date. Decoding still decides readability. */ }
	const capture = captureTime(tags);
	return { input, sourceSha256, capture, date: date ?? capture?.date, screenshot: input.source === 'clipboard' && input.blob.type === 'image/png' && !capture };
}
export async function preparePhoto(input: PhotoInput, date?: string, dependencies: { exif?: ExifReader; compress?: typeof compressPhoto } = {}): Promise<PreparedPhoto> {
	const identity = await inspectPhoto(input, date, dependencies.exif);
	return { ...identity, ...await (dependencies.compress ?? compressPhoto)(input.blob) };
}
export interface ImportResult<T = PreparedPhoto> {
	added: T[]; undated: PreparedPhoto[]; duplicates: PhotoInput[];
	unreadable: PhotoInput[]; nonPhotos: PhotoInput[]; failed: PhotoInput[]; cancelled: boolean;
}
export async function ingestBatch<T>(inputs: PhotoInput[], options: {
	date?: string; signal?: AbortSignal; progress?: (done: number, total: number) => void;
	prepare?: typeof preparePhoto; duplicate: (photo: PhotoIdentity) => Promise<boolean>;
	add: (photo: PreparedPhoto) => Promise<T>;
	stopOnWriteError?: boolean;
}): Promise<ImportResult<T>> {
	const result: ImportResult<T> = { added: [], undated: [], duplicates: [], unreadable: [], nonPhotos: [], failed: [], cancelled: false };
	const seen = new Set<string>();
	for (const [i, input] of inputs.entries()) {
		if (options.signal?.aborted) { result.cancelled = true; break; }
		try {
			if (!isPhoto(input)) { result.nonPhotos.push(input); continue; }
			let candidate: PreparedPhoto | PhotoIdentity;
			try { candidate = await (options.prepare ? options.prepare(input, options.date) : inspectPhoto(input, options.date)); } catch { result.unreadable.push(input); continue; }
			if (options.signal?.aborted) { result.cancelled = true; break; }
			const key = `${candidate.capture?.key ?? ''}\0${candidate.sourceSha256}`;
			if (seen.has(key) || await options.duplicate(candidate)) { result.duplicates.push(input); continue; }
			let photo: PreparedPhoto;
			try { photo = 'bytes' in candidate ? candidate as PreparedPhoto : { ...candidate, ...await compressPhoto(input.blob) }; } catch { result.unreadable.push(input); continue; }
			if (options.signal?.aborted) { result.cancelled = true; break; }
			seen.add(key);
			if (!photo.date) result.undated.push(photo); else result.added.push(await options.add(photo));
		} catch (error) { if (options.stopOnWriteError) throw error; result.failed.push(input); }
		finally { options.progress?.(i + 1, inputs.length); }
	}
	return result;
}
