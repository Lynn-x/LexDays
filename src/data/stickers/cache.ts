import type { App } from 'obsidian';
import type { StickerEdgeStyle, StickerItem } from '../../domain/stickers';
import type { AlphaImage, StickerSize } from '../../domain/stickerMask';
import type { Tx } from '../writer';
import { readOptional, sha256 } from './binary';
import { dataUrl, decodeRgba, encodePng, maskRgba, rgbaMask } from './canvas';
import type { RenderResult } from './cutout';
import { ensureDir, pluginDir } from '../pluginDir';

export interface CacheEntry {
	id: string; key: string; hash: string; photoPath: string; mtime: number; size: number;
	sourceHash?: string; manual?: string;
}
export interface StickerImages {
	cutout: string; pencilStroke?: string; contourMask: AlphaImage;
	width: number; height: number; edgeStyle: StickerEdgeStyle;
}
type Files = Map<string, ArrayBuffer>;
const tier = (size: StickerSize) => size === 512 ? 'lg' : size === 256 ? 'md' : 'sm';
const allowed = /^[0-9a-f]{64}\.(?:mask|auto|(?:cut|pencil|diecut|original)(?:-contour)?-(?:lg|md|sm))\.png$/;
function names(style: StickerEdgeStyle, size: StickerSize) {
	const suffix = '-' + tier(size) + '.png';
	return { cutout: (style === 'pencil' ? 'cut' : style) + suffix, pencil: 'pencil' + suffix, contour: style + '-contour' + suffix };
}
export async function encodeLayers(output: RenderResult, size: StickerSize) {
	const n = names(output.edgeStyle, size);
	const files: Files = new Map();
	files.set(n.cutout, await encodePng(output.cutout));
	files.set(n.contour, await encodePng(maskRgba(output.contourMask)));
	if (output.pencilStroke) files.set(n.pencil, await encodePng(output.pencilStroke));
	return files;
}
export function images(files: Files, contourMask: AlphaImage, edgeStyle: StickerEdgeStyle, size: StickerSize): StickerImages {
	const n = names(edgeStyle, size);
	return { cutout: dataUrl(files.get(n.cutout)!, 'image/png'),
		pencilStroke: edgeStyle === 'pencil' ? dataUrl(files.get(n.pencil)!, 'image/png') : undefined,
		contourMask, width: contourMask.width, height: contourMask.height, edgeStyle };
}
export async function cacheEntry(item: Pick<StickerItem, 'id' | 'photoPath'>, bytes: ArrayBuffer, stat: { mtime: number; size: number }): Promise<CacheEntry> {
	const hash = await sha256(bytes);
	const key = await sha256(new TextEncoder().encode(item.id + '\0' + hash).buffer);
	return { id: item.id, photoPath: item.photoPath, key, hash, mtime: stat.mtime, size: stat.size };
}

/** Writer serializes mutations. Undo owns just one index row, never the entire shared JSON file. */
export class StickerCache {
	readonly root: string;
	private loaded?: Promise<Map<string, CacheEntry>>;
	constructor(private app: App, dir?: string) { this.root = pluginDir(app, dir) + '/stickers/'; }
	private get indexPath() { return this.root + 'stickers-index.json'; }
	private async load() {
		const bytes = await readOptional(this.app, this.indexPath);
		const rows = new Map<string, CacheEntry>();
		if (!bytes) return rows;
		const list = JSON.parse(new TextDecoder().decode(bytes)) as CacheEntry[];
		for (const entry of list) {
			if (typeof entry?.id === 'string' && typeof entry.photoPath === 'string' && /^[a-f0-9]{64}$/.test(entry.key)) rows.set(entry.id, entry);
		}
		return rows;
	}
	async entries() { return this.loaded ??= this.load(); }
	async get(id: string) { return (await this.entries()).get(id); }
	async mask(row: CacheEntry) {
		const bytes = await readOptional(this.app, this.root + row.key + (row.manual ? '.mask.png' : '.auto.png'));
		return bytes ? rgbaMask(await decodeRgba(new Blob([bytes]))) : undefined;
	}
	async hasMedium(row: CacheEntry, style: StickerEdgeStyle) {
		const n = names(style, 256), base = this.root + row.key + '.', a = this.app.vault.adapter;
		return await a.exists(base + n.cutout) && await a.exists(base + n.contour) && (style !== 'pencil' || await a.exists(base + n.pencil));
	}
	async read(row: CacheEntry, style: StickerEdgeStyle, size: StickerSize): Promise<StickerImages | undefined> {
		const n = names(style, size), files: Files = new Map();
		for (const suffix of [n.cutout, n.contour, ...(style === 'pencil' ? [n.pencil] : [])]) {
			const bytes = await readOptional(this.app, this.root + row.key + '.' + suffix);
			if (!bytes) return;
			files.set(suffix, bytes);
		}
		return images(files, rgbaMask(await decodeRgba(new Blob([files.get(n.contour)!]))), style, size);
	}
	private async list(key: string) {
		const a = this.app.vault.adapter;
		if (!await a.exists(this.root.slice(0, -1))) return [];
		const { files } = await a.list(this.root.slice(0, -1));
		return files.filter(p => p.startsWith(this.root + key + '.') && allowed.test(p.slice(this.root.length)));
	}
	private async replace(id: string, row: CacheEntry | undefined, writes: Files, reset: boolean) {
		const rows = await this.entries(), prev = rows.get(id), a = this.app.vault.adapter;
		await ensureDir(this.app, this.root.slice(0, -1));
		if (prev && (reset || prev.key !== row?.key)) for (const p of await this.list(prev.key)) await a.remove(p);
		if (row) rows.set(id, row); else rows.delete(id);
		for (const [suffix, bytes] of writes) {
			const name = row!.key + '.' + suffix;
			if (!allowed.test(name)) throw new Error('Invalid cache file');
			await a.writeBinary(this.root + name, bytes);
		}
		if (row !== prev) await a.writeBinary(this.indexPath, new TextEncoder().encode(JSON.stringify([...rows.values()])).buffer);
	}
	async change(tx: Tx, id: string, next?: CacheEntry, writes: Files = new Map(), reset = false) {
		const before = await this.get(id), backup: Files = new Map();
		if (!next && !before) return;
		const replaceAll = reset || before?.key !== next?.key;
		if (before) {
			const paths = replaceAll ? await this.list(before.key) : [...writes.keys()].map(k => this.root + before.key + '.' + k);
			for (const path of paths) {
				const bytes = await readOptional(this.app, path);
				if (bytes) backup.set(path.slice(this.root.length + before.key.length + 1), bytes);
			}
		}
		await tx.effect({
			apply: () => this.replace(id, next, writes, replaceAll),
			unchanged: async () => {
				const row = await this.get(id);
				if (row?.key !== next?.key || row?.manual !== next?.manual) return false;
				if (row?.manual) {
					const data = await readOptional(this.app, this.root + row.key + '.mask.png');
					return !!data && await sha256(data) === row.manual;
				}
				return true;
			},
			revert: async () => {
				if (!replaceAll && before) for (const k of writes.keys()) {
					const path = this.root + before.key + '.' + k;
					if (!backup.has(k) && await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.remove(path);
				}
				await this.replace(id, before, backup, replaceAll);
			},
		});
	}
}
