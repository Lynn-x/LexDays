import { type App, TFile } from 'obsidian';
import { writable, type Readable } from 'svelte/store';
import { t } from '../../i18n';
import { appendPhoto, cleanLabel, cleanStickers, diaryItems, editPhoto, imagePath, parseDiaryImages, recordId, scanImageEmbeds, validPhotoDate,
	type StickerEdgeStyle, type StickerItem, type StickerScale, type StickerSettings } from '../../domain/stickers';
import { contourText } from '../../domain/contourText';
import { paintMask, type AlphaImage, type RgbaImage, type StickerSize } from '../../domain/stickerMask';
import type { TaskIndex } from '../index';
import { LineChangedError, type Tx, type Writer } from '../writer';
import { binaryChange, sha256 } from './binary';
import { decodeRgba, encodePng, maskRgba } from './canvas';
import { OptionalDownloads } from './downloads';
import { StickerFont } from './font';
import { ingestBatch, photoInputs, transferredPhotos, type ImportResult, type PhotoInput, type PreparedPhoto } from './ingest';
import { StickerCache, cacheEntry, encodeLayers, images, type CacheEntry, type StickerImages } from './cache';
import { StickerRenderer } from './renderer';

export interface AddedPhoto { date: string; photoPath: string }
interface ImportOptions {
	date?: string; label?: string; edgeStyle?: StickerEdgeStyle;
	signal?: AbortSignal; progress?: (done: number, total: number) => void;
}
interface EditOptions { edgeStyle?: StickerEdgeStyle; manualMask?: AlphaImage; forceCutout?: boolean }
export interface StickerDraft {
	size?: StickerScale;
	source: RgbaImage; mask: AlphaImage; manualMask?: AlphaImage; label: string; nameOffset: number;
	edgeStyle: StickerEdgeStyle; preview: StickerImages; fingerprint: CacheEntry; forceCutout: boolean;
}
const modelId = 'cutout-u2netp-fp16';
export class Stickers {
	readonly downloads: OptionalDownloads;
	readonly font: StickerFont;
	readonly paintMask = paintMask;
	readonly transferredPhotos = transferredPhotos;
	private store = writable(new Map<string, StickerItem[]>());
	readonly byDate: Readable<Map<string, StickerItem[]>> = { subscribe: this.store.subscribe };
	private cache: StickerCache;
	private renderer: StickerRenderer;
	private stop: () => void;
	private disposed = false;
	private pending = new Map<string, Promise<StickerImages>>();
	private queue = Promise.resolve();
	private scheduled = new Set<string>();
	private backlog = new Map<string, StickerItem>();
	private processing = false;
	/** 旅行笔记里的图：不在日记里，但同样抠成贴纸 */
	private external = new Map<string, StickerItem>();
	private externalIds = new Set<string>();

	/** dir：插件目录（plugin.manifest.dir），缓存和下载放在它下面 */
	constructor(private app: App, private index: TaskIndex, private writer: Writer, private save: () => Promise<void>, dir?: string) {
		this.downloads = new OptionalDownloads(app, undefined, undefined, undefined, undefined, dir);
		this.downloads.writer = writer;
		this.font = new StickerFont(this.downloads);
		this.cache = new StickerCache(app, dir);
		this.renderer = new StickerRenderer(this.downloads);
		let model = false;
		this.stop = this.downloads.states.subscribe(states => {
			if (states['font-lexdays-kai'] !== 'downloaded') this.font.clear();
			const ready = states[modelId] === 'downloaded';
			if (ready !== model) { model = ready; this.scheduled.clear(); this.refresh(); }
		});
	}
	private get settings() { return this.index.settingsSnapshot().stickers; }
	private file(path: string) {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) throw new LineChangedError();
		return file;
	}
	private resolve = (ref: { path: string; link: string }) => this.app.metadataCache.getFirstLinkpathDest(ref.link, ref.path)?.path;
	diaryImagesOn(date: string) { return diaryItems(this.index.diaryImages(date), this.settings, this.resolve); }
	stickersOn(date: string) { return this.diaryImagesOn(date).filter(i => i.selected); }
	private all() { return diaryItems(this.index.diaryImages(), this.settings, this.resolve).filter(i => i.selected); }
	months(search = '') {
		const groups = new Map<string, StickerItem[]>(), q = search.trim().toLowerCase();
		for (const item of this.all().sort((a, b) => b.date.localeCompare(a.date))) {
			if (q && ![item.label, item.photoPath, item.date].some(v => v.toLowerCase().includes(q))) continue;
			const month = item.date.slice(0, 7);
			if (!groups.has(month)) groups.set(month, []);
			groups.get(month)!.push(item);
		}
		return [...groups].map(([month, items]) => ({ month, items }));
	}
	refresh() {
		if (this.disposed) return;
		const byDate = new Map<string, StickerItem[]>(), next = new Set<string>();
		for (const item of this.all()) {
			if (!byDate.has(item.date)) byDate.set(item.date, []);
			byDate.get(item.date)!.push(item);
			const file = this.app.vault.getAbstractFileByPath(item.photoPath);
			if (!(file instanceof TFile)) continue;
			const key = [item.id, item.edgeStyle, file.stat.mtime, file.stat.size, item.screenshot].join('\0');
			next.add(key);
			if (!this.scheduled.has(key)) this.backlog.set(key, item);
		}
		this.scheduled = next;
		this.store.set(byDate);
		if (!this.processing) void this.prefetch();
	}
	// Queue one background photo at a time, so an open editor never waits for an entire archive.
	private async prefetch() {
		this.processing = true;
		try {
			for (const [key, item] of this.backlog) {
				this.backlog.delete(key);
				if (this.disposed) break;
				if (!this.scheduled.has(key)) continue;
				try {
					const row = await this.cache.get(item.id), file = this.file(item.photoPath);
					if (row && row.mtime === file.stat.mtime && row.size === file.stat.size && await this.cache.hasMedium(row, item.edgeStyle)) continue;
					await this.resolveAssets(item, 256);
				} catch { this.scheduled.delete(key); }
			}
		} finally { this.processing = false; }
	}
	allowExternal(items: readonly StickerItem[]) {
		for (const item of items) { this.external.set(item.id + '\0' + item.edgeStyle, item); this.externalIds.add(item.id); }
	}
	/** 来自旅行这类非日记笔记的图：只能改贴纸样式，不能从日记移出或改到别的日子 */
	isExternal(item: Pick<StickerItem, 'id' | 'path' | 'date'>): boolean {
		return this.externalIds.has(item.id) && this.index.dailyPath(item.date) !== item.path;
	}
	nameLayout(item: StickerItem, mask: AlphaImage, fontSize: number, measureText: (s: string, em: number) => number) {
		return contourText(mask, item.label, { fontSize, measureText, offset: item.nameOffset });
	}
	async resolveAssets(item: StickerItem, size: StickerSize = 512) {
		const stat = this.file(item.photoPath).stat;
		const key = [item.id, item.edgeStyle, size, stat.mtime, stat.size, item.screenshot].join('\0');
		let job = this.pending.get(key);
		if (!job) {
			job = this.queue.then(() => this.generate(item, size)).finally(() => this.pending.delete(key));
			this.pending.set(key, job);
			this.queue = job.then(() => {}, () => {});
		}
		const asset = await job;
		return { ...asset, nameLayout: (em: number, measure: (text: string, em: number) => number) =>
			this.nameLayout(item, asset.contourMask, em, measure) };
	}

	private active(item: StickerItem) {
		return !this.disposed && !this.index.sandboxed && (this.external.has(item.id + '\0' + item.edgeStyle)
			|| this.stickersOn(item.date).some(i => i.id === item.id && i.edgeStyle === item.edgeStyle));
	}
	private async source(item: StickerItem) {
		const file = this.file(item.photoPath), stat = { ...file.stat };
		const bytes = await this.app.vault.readBinary(file);
		const fingerprint = await cacheEntry(item, bytes, stat), old = await this.cache.get(item.id);
		const row = old?.key === fingerprint.key ? { ...old, ...fingerprint } : fingerprint;
		const photo = await decodeRgba(new Blob([bytes]));
		return { photo, row };
	}
	private async generate(item: StickerItem, size: StickerSize): Promise<StickerImages> {
		if (!this.active(item)) throw new LineChangedError();
		const old = await this.cache.get(item.id), stat = this.file(item.photoPath).stat;
		if (old && old.mtime === stat.mtime && old.size === stat.size) {
			const hit = await this.cache.read(old, item.edgeStyle, size).catch(() => undefined);
			if (hit) return hit;
			if (!old.manual && (item.screenshot || !await this.downloads.verify(modelId))) {
				const fallback = await this.cache.read(old, 'original', size).catch(() => undefined);
				if (fallback) return fallback;
			}
		}
		const { photo, row } = await this.source(item);
		const mask = item.edgeStyle === 'original' ? undefined : await this.cache.mask(row);
		const output = await this.renderer.run({ photo, size, style: item.edgeStyle, manualMask: mask, seed: parseInt(row.key.slice(0, 8), 16) }, !item.screenshot);
		const files = await encodeLayers(output, size);
		if (!mask && output.edgeStyle !== 'original') files.set('auto.png', await encodePng(maskRgba(output.mask)));
		const ok = await this.writer.run(null, async tx => {
			const file = this.app.vault.getAbstractFileByPath(item.photoPath);
			if (!this.active(item) || !(file instanceof TFile) || file.stat.mtime !== row.mtime || file.stat.size !== row.size
				|| await this.cache.get(item.id) !== old) return;
			await this.cache.change(tx, item.id, row, files);
		}, true);
		if (!ok) throw new LineChangedError();
		return images(files, output.contourMask, output.edgeStyle, size);
	}

	private async records(tx: Tx, change: (records: StickerSettings['records']) => void) {
		const before = this.settings.records, after = { ...before };
		change(after);
		// saveSettings normalizes optional keys and their order before the undo check.
		const expected = JSON.stringify(cleanStickers({ records: after }).records);
		const apply = async (records: StickerSettings['records']) => { this.settings.records = records; await this.save(); this.refresh(); };
		await tx.effect({ apply: () => apply(after), unchanged: () => JSON.stringify(cleanStickers(this.settings).records) === expected, revert: () => apply(before) });
	}
	private async check(item: StickerItem) {
		const file = this.file(item.path);
		const content = await this.app.vault.cachedRead(file);
		// 旅行笔记里的图：核对那一行仍嵌着同一张图；不要求它是当天日记
		if (this.isExternal(item)) {
			if (!scanImageEmbeds(content).embeds.some(e => e.line === item.line && this.resolve({ path: file.path, link: e.link }) === item.photoPath)) throw new LineChangedError();
			return file;
		}
		if (this.index.dailyPath(item.date) !== item.path || !parseDiaryImages(content, file.path, item.date)
			.some(r => r.line === item.line && r.raw === item.raw && this.resolve(r) === item.photoPath && r.dedicated === item.dedicated)) throw new LineChangedError();
		return file;
	}
	async toggleDiaryImage(date: string, photoPath: string, selected: boolean, label?: string) {
		const ok = await this.writer.run(selected ? t('已添加贴纸') : t('已移出贴纸'), async tx => {
			const item = this.diaryImagesOn(date).find(i => i.photoPath === photoPath);
			if (!item) throw new LineChangedError();
			const file = await this.check(item);
			if (selected && item.dedicated && label !== undefined) await tx.modify(file, s => editPhoto(s, item, label));
			if (!selected) await this.cache.change(tx, item.id);
			else if (!await this.cache.get(item.id)) {
				const photo = this.file(photoPath);
				await this.cache.change(tx, item.id, await cacheEntry(item, await this.app.vault.readBinary(photo), photo.stat));
			}
			await this.records(tx, records => {
				records[item.id] = { ...(records[item.id] ?? records[photoPath]), selected, ignored: !selected,
					...(!item.dedicated && label !== undefined ? { label: cleanLabel(label) } : {}) };
			});
		});
		this.refresh(); return ok;
	}

	async prepareEdit(item: StickerItem, options: EditOptions = {}): Promise<StickerDraft> {
		const { row, photo } = await this.source(item), style = options.edgeStyle ?? item.edgeStyle;
		const cached = options.forceCutout ? undefined : await this.cache.mask(row);
		const manualMask = options.manualMask ?? (row.manual ? cached : undefined);
		const output = await this.renderer.run({ photo, style, size: 512, manualMask: manualMask ?? cached,
			seed: parseInt(row.key.slice(0, 8), 16) }, !item.screenshot || !!options.forceCutout);
		return { source: photo, mask: output.mask, manualMask, size: item.size, label: item.label, nameOffset: item.nameOffset,
			edgeStyle: style, fingerprint: row, forceCutout: !!options.forceCutout,
			preview: images(await encodeLayers(output, 512), output.contourMask, output.edgeStyle, 512) };
	}
	async saveEdit(item: StickerItem, draft: StickerDraft) {
		const ok = await this.writer.run(item.selected ? t('已保存贴纸') : t('已添加贴纸'), async tx => {
			const file = await this.check(item), original = this.file(item.photoPath), row = { ...draft.fingerprint };
			if (row.id !== item.id || row.hash !== await sha256(await this.app.vault.readBinary(original))
				|| (await this.cache.get(item.id))?.manual !== row.manual) throw new LineChangedError();
			if (item.dedicated && draft.label !== item.label) await tx.modify(file, s => editPhoto(s, item, draft.label));
			const writes = new Map<string, ArrayBuffer>();
			if (draft.manualMask) {
				const bytes = await encodePng(maskRgba(draft.manualMask));
				row.manual = await sha256(bytes); writes.set('mask.png', bytes);
			} else if (draft.forceCutout) {
				delete row.manual;
				if (draft.preview.edgeStyle !== 'original') writes.set('auto.png', await encodePng(maskRgba(draft.mask)));
			}
			await this.cache.change(tx, item.id, row, writes, !!draft.manualMask || draft.forceCutout);
			await this.records(tx, records => {
				records[item.id] = { ...(records[item.id] ?? records[item.photoPath]), edgeStyle: draft.edgeStyle, size: draft.size,
					...(!item.selected ? { selected: true, ignored: false } : {}),
					nameOffset: Math.max(-.5, Math.min(.5, draft.nameOffset)), ...(!item.dedicated ? { label: cleanLabel(draft.label) } : {}),
					...(draft.forceCutout ? { screenshot: false } : {}) };
			});
		});
		this.scheduled.clear(); this.refresh(); return ok;
	}

	private async add(tx: Tx, photo: PreparedPhoto, date: string, options: ImportOptions, records: StickerSettings['records']) {
		if (!validPhotoDate(date)) throw new Error(t('请选择有效日期'));
		const daily = await tx.daily(date);
		const name = date + (photo.capture ? '_' + photo.capture.time : '') + '.webp';
		const photoPath = await this.app.fileManager.getAvailablePathForAttachment(name, daily.path);
		await binaryChange(tx, this.app, photoPath, photo.bytes, daily.path);
		const file = this.file(photoPath);
		await tx.modify(daily, content => appendPhoto(content, t('照片'), photoPath, options.label));
		const id = recordId(date, photoPath), row = await cacheEntry({ id, photoPath }, photo.bytes, file.stat);
		await this.cache.change(tx, id, { ...row, sourceHash: photo.sourceSha256 });
		records[id] = { screenshot: photo.screenshot, ...(options.edgeStyle ? { edgeStyle: options.edgeStyle } : {}) };
		return { date, photoPath };
	}
	async importPhotosBatch(inputs: readonly (PhotoInput | Blob)[], options: ImportOptions = {}) {
		let result: ImportResult<AddedPhoto> = { added: [], undated: [], unreadable: [], duplicates: [], failed: [], nonPhotos: [], cancelled: false };
		const ok = await this.writer.run(() => result.added.length ? t('已添加 {n} 张照片', { n: result.added.length }) : null, async tx => {
			const changes: StickerSettings['records'] = {}, rows = await this.cache.entries();
			result = await ingestBatch(photoInputs(inputs), { ...options, stopOnWriteError: true,
				duplicate: async photo => [...rows.values()].some(row => row.sourceHash === photo.sourceSha256
					&& row.id === recordId(photo.date ?? '', row.photoPath) && !!this.app.vault.getAbstractFileByPath(row.photoPath)),
				add: photo => this.add(tx, photo, photo.date!, options, changes) });
			if (result.added.length) await this.records(tx, records => Object.assign(records, changes));
		});
		this.refresh(); return { ...result, ok, added: ok ? result.added : [] };
	}
	async confirmUndated(photos: readonly PreparedPhoto[], date: string, options: ImportOptions = {}) {
		const ok = await this.writer.run(t('已添加 {n} 张照片', { n: photos.length }), async tx => {
			const changes: StickerSettings['records'] = {};
			for (const photo of photos) await this.add(tx, photo, date, options, changes);
			if (photos.length) await this.records(tx, records => Object.assign(records, changes));
		});
		this.refresh(); return ok;
	}

	async removeSticker(items: readonly StickerItem[]) {
		const unique = [...new Map(items.filter(i => !this.isExternal(i)).map(i => [i.id, i])).values()].sort((a, b) => b.line - a.line);
		if (items.length && !unique.length) return false;
		const ok = await this.writer.run(t('已移出贴纸'), async tx => {
			const removed = new Map<string, Map<string, number>>();
			const files = new Map<StickerItem, TFile>();
			for (const item of unique) {
				files.set(item, await this.check(item));
				if (item.dedicated) {
					const counts = removed.get(item.photoPath) ?? new Map<string, number>();
					counts.set(item.path, (counts.get(item.path) ?? 0) + 1);
					removed.set(item.photoPath, counts);
				}
			}
			// 改正文前核对引用数。缓存尚未就绪或可能有别的引用时保留原照片。
			const links = this.app.metadataCache.resolvedLinks, version = this.index.version;
			for (const [path, counts] of removed) {
				if (!links || [...counts].some(([src, n]) => (links[src]?.[path] ?? 0) < n)
					|| Object.entries(links).some(([src, list]) => (list[path] ?? 0) > (counts.get(src) ?? 0))) removed.delete(path);
			}
			// 引用核对后若有其他笔记落笔，不能按先前的引用数删照片。
			const vault = this.app.vault;
			let stale = false;
			const changed = (f: { path: string }) => { if (!unique.some(i => i.path === f.path)) stale = true; };
			const refs = removed.size ? [vault.on('modify', changed), vault.on('create', changed), vault.on('rename', changed)] : [];
			try {
				for (const [item, file] of files) {
					if (item.dedicated) await tx.modify(file, s => editPhoto(s, item, null));
					await this.cache.change(tx, item.id);
				}
				for (const [path, counts] of removed) {
					let used = false;
					const name = path.split('/').pop()!.toLowerCase();
					for (const src of counts.keys()) {
						const remaining = await vault.cachedRead(this.file(src));
						if (parseDiaryImages(remaining, src, '').some(ref => ref.link.toLowerCase().endsWith(name))
							|| remaining.toLowerCase().includes(name)) used = true;
					}
					if (!used) await binaryChange(tx, this.app, path, null, undefined, () => !stale && this.index.ready && version === this.index.version);
				}
			} finally { for (const ref of refs) if (ref) vault.offref(ref); }
			if (unique.length) await this.records(tx, records => {
				for (const item of unique) {
					if (item.dedicated && !this.app.vault.getAbstractFileByPath(item.photoPath)) delete records[item.id];
					else records[item.id] = { selected: false, ignored: true };
				}
			});
		});
		this.refresh(); return ok;
	}
	async moveSticker(item: StickerItem, targetDate: string) {
		if (!validPhotoDate(targetDate) || targetDate === item.date || this.isExternal(item)) return false;
		const ok = await this.writer.run(t('已改到 {d}', { d: targetDate }), async tx => {
			const src = await this.check(item), photo = this.file(item.photoPath);
			await this.index.refreshStorageSettings();
			const path = this.index.dailyWritePath(targetDate);
			const link = this.app.metadataCache.fileToLinktext(photo, path, false);
			const dst = await tx.daily(targetDate, path);
			if (item.dedicated) await tx.modify(src, s => editPhoto(s, item, null));
			await tx.modify(dst, s => appendPhoto(s, t('照片'), link, item.label));
			const nextId = recordId(targetDate, item.photoPath);
			await this.cache.change(tx, item.id);
			await this.records(tx, records => {
				const prev = records[item.id] ?? records[item.photoPath];
				records[nextId] = {
					...(records[nextId] ?? {}),
					selected: true,
					ignored: false,
					size: prev?.size,
					...(prev?.edgeStyle ? { edgeStyle: prev.edgeStyle } : {}),
					...(prev?.nameOffset !== undefined ? { nameOffset: prev.nameOffset } : {}),
					...(prev?.screenshot ? { screenshot: true } : {}),
				};
				if (item.dedicated) delete records[item.id];
				else records[item.id] = { ...(prev ?? {}), selected: false, ignored: true };
			});
		});
		this.scheduled.clear(); this.refresh(); return ok;
	}
	async cleanOrphanCache() {
		if (!this.index.ready || this.index.error || this.index.sandboxed) return false;
		return this.writer.run(t('已清理贴纸缓存'), async tx => {
			const version = this.index.version;
			const live = new Set([...this.all().map(i => i.id), ...[...this.external.values()].map(i => i.id)]);
			for (const [id, row] of await this.cache.entries()) {
				if (!this.index.ready || this.index.sandboxed || this.index.version !== version) throw new LineChangedError();
				if (!imagePath(row.photoPath) || !live.has(id)) await this.cache.change(tx, id);
			}
		});
	}
	dispose() {
		this.disposed = true; this.backlog.clear(); this.stop(); this.renderer.dispose(); this.downloads.dispose(); this.font.clear();
	}
}
