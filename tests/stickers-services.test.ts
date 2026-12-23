import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { get } from 'svelte/store';
import { vaultHarness, TFile } from './support/obsidian';
import { showToast } from '../src/data/toast';
import { TaskIndex } from '../src/data/index';
import { Writer } from '../src/data/writer';
import { Stickers } from '../src/data/stickers/service';
import { OptionalDownloads } from '../src/data/stickers/downloads';
import { sha256 } from '../src/data/stickers/binary';
import { compressPhoto, readPhotoExif, captureTime, type PreparedPhoto } from '../src/data/stickers/ingest';
import { cleanStickers, recordId, type StickerItem } from '../src/domain/stickers';
import { initialSettings } from '../src/settings/defaults';
import { configureExportAssets, localExportAsset } from '../src/data/export/assets';
import { downloadedFontCss } from '../src/data/stickers/font';
import { setLang } from '../src/i18n';
import type { RgbaImage } from '../src/domain/stickerMask';

vi.mock('obsidian', async () => ({ ...await import('./support/obsidian'), requestUrl: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
// Lossless pixel codec in memory. The same service, render pipeline, index and Writer run as in the host.
vi.mock('../src/data/stickers/canvas', async original => ({
	...await original<typeof import('../src/data/stickers/canvas')>(),
	encodePng: async (im: RgbaImage) => {
		const out = new Uint8Array(8 + im.data.length);
		new Uint32Array(out.buffer, 0, 2).set([im.width, im.height]); out.set(im.data, 8);
		return out.buffer;
	},
	decodeRgba: async (blob: Blob) => {
		const buffer = await blob.arrayBuffer();
		if (buffer.byteLength > 8) {
			const [width, height] = new Uint32Array(buffer, 0, 2);
			return { width, height, data: new Uint8ClampedArray(buffer, 8) };
		}
		const data = new Uint8ClampedArray(64 * 64 * 4);
		for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) data[(y * 64 + x) * 4 + 3] = 255;
		return { width: 64, height: 64, data };
	},
}));

const bytes = (s: string) => new TextEncoder().encode(s).buffer;
const day = '2026-12-18', note = 'Daily/' + day + '.md', path = 'Media/cup.png';
const root = '.obsidian/plugins/lexdays/stickers/';
const modelIdForTest = 'cutout-u2netp-fp16';
const services: Stickers[] = [];
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('window', globalThis); setLang('en'); });
afterEach(() => { for (const s of services.splice(0)) s.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setLang('zh'); });
async function undo() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function'); await callback!();
}
async function fixture(content = '![[cup.png]]') {
	const h = vaultHarness(), binaries = new Map<string, ArrayBuffer>(), dirs = new Set<string>();
	const photos = new Map<string, TFile>(), links: Record<string, Record<string, number>> = {};
	h.add(note, content);
	const original = h.rawApp.vault.getAbstractFileByPath, trash = h.rawApp.fileManager.trashFile;
	function createBinary(p: string, b: ArrayBuffer) {
		if (photos.has(p)) throw new Error('exists');
		const f = new TFile(p); photos.set(p, f); binaries.set(p, b); return f;
	}
	createBinary(path, bytes('cup'));
	const adapter = {
		exists: async (p: string) => binaries.has(p) || dirs.has(p),
		mkdir: async (p: string) => { dirs.add(p); },
		writeBinary: vi.fn(async (p: string, b: ArrayBuffer) => { binaries.set(p, b); }),
		readBinary: async (p: string) => { if (!binaries.has(p)) throw new Error('missing'); return binaries.get(p)!; },
		list: async (p: string) => ({ files: [...binaries.keys()].filter(k => k.startsWith(p + '/')) }),
		remove: async (p: string) => { binaries.delete(p); },
		rename: async (a: string, b: string) => { binaries.set(b, binaries.get(a)!); binaries.delete(a); },
		getResourcePath: (p: string) => 'app://local/vault/' + p,
	};
	Object.assign(h.rawApp.vault, { adapter, configDir: '.obsidian', getFileByPath: (p: string) => photos.get(p),
		getAbstractFileByPath: (p: string) => photos.get(p) ?? original(p), readBinary: (file: TFile) => adapter.readBinary(file.path), createBinary });
	Object.assign(h.rawApp.fileManager, { getAvailablePathForAttachment: vi.fn(async (name: string) => 'Media/' + name),
		trashFile: async (f: TFile) => { if (photos.delete(f.path)) binaries.delete(f.path); else await trash(f); } });
	Object.assign(h.rawApp.metadataCache, { resolvedLinks: links,
		getFirstLinkpathDest: (name: string) => photos.get(name) ?? photos.get('Media/' + name) ?? null });
	const settings = { ...initialSettings('en', false), dailyFolder: 'Daily', folderLayout: 'flat' as const, dailyFormat: 'YYYY-MM-DD' };
	const index = new TaskIndex(h.app, () => settings); await index.build();
	const writer = new Writer(h.app, index), save = vi.fn(async () => {});
	const service = new Stickers(h.app, index, writer, save); services.push(service);
	const generated = () => [...binaries.keys()].filter(k => k.startsWith(root) && k.endsWith('.png'));
	return { ...h, binaries, photos, links, adapter, settings, service, index, writer, save, generated };
}
const prepared = (): PreparedPhoto => ({ input: { blob: new Blob(['raw']) }, bytes: bytes('webp'), width: 10, height: 10, extension: 'webp', sourceSha256: 'abc', screenshot: false });

describe('local photo transactions', () => {
	it('keeps the attachment if another note changes after reference checks', async () => {
		const h = await fixture('## Photos\n- ![[cup.png]] Coffee\nOther');
		const item = h.service.stickersOn(day)[0]!;
		h.links[note] = { [path]: 1 };
		const other = h.add('Other.md', '');
		const callbacks = new Set<(file: TFile) => void>();
		Object.assign(h.rawApp.vault, {
			on: (event: string, cb: (file: TFile) => void) => { if (event === 'modify') callbacks.add(cb); return cb; },
			offref: (cb: (file: TFile) => void) => callbacks.delete(cb),
		});
		const process = h.rawApp.vault.process;
		h.rawApp.vault.process = async (file, fn) => {
			await process(file, fn);
			h.contents.set(other.path, '![[cup.png]]');
			for (const cb of callbacks) cb(other);
		};
		expect(await h.service.removeSticker([item])).toBe(true);
		expect(h.photos.has(path)).toBe(true);
		expect(callbacks.size).toBe(0);
	});

	it('does not trash imported files when the undo preflight has no link map', async () => {
		const h = await fixture('Other');
		expect(await h.service.confirmUndated([prepared()], day)).toBe(true);
		const photos = [...h.photos.keys()];
		expect(photos).toHaveLength(2);
		Object.assign(h.rawApp.metadataCache, { resolvedLinks: undefined });
		await undo();
		expect([...h.photos.keys()]).toEqual(photos);
	});
	it.each([true, false])('checks references before changing Markdown and retains originals without proof (%s)', async known => {
		const h = await fixture('## Photos\n- ![[cup.png]] Coffee\nOther');
		const item = h.service.stickersOn(day)[0]!;
		if (known) h.links[note] = { [path]: 1 };
		let afterWrite = false, lateReads = 0;
		const process = h.rawApp.vault.process;
		h.rawApp.vault.process = async (file, fn) => { await process(file, fn); afterWrite = true; };
		Object.defineProperty(h.rawApp.metadataCache, 'resolvedLinks', {
			get() { if (afterWrite) lateReads++; return afterWrite ? {} : h.links; },
		});
		expect(await h.service.removeSticker([item])).toBe(true);
		expect(lateReads).toBe(0);
		expect(h.photos.has(path)).toBe(!known);
		await undo();
		expect(h.photos.has(path)).toBe(true);
	});
	it('selects an existing embed without inserting Markdown, creates only private cache files, undoes both', async () => {
		const h = await fixture(), s = h.service;
		expect(s.stickersOn(day)).toEqual([]); expect(s.diaryImagesOn(day)[0]?.selected).toBe(false);
		expect(await s.toggleDiaryImage(day, path, true, 'Coffee')).toBe(true);
		expect(h.contents.get(note)).toBe('![[cup.png]]');
		const item = get(s.byDate).get(day)![0]!;
		expect(item.label).toBe('Coffee'); expect(s.months('coffee')[0]?.items).toEqual([item]);
		const asset = await s.resolveAssets(item, 256);
		expect(asset.cutout.startsWith('data:image/png;base64,')).toBe(true); expect(asset.edgeStyle).toBe('diecut');
		expect(h.generated().some(p => p.endsWith('.diecut-md.png'))).toBe(true);
		expect([...h.binaries.keys()].filter(k => !k.startsWith(root))).toEqual([path]);
		await undo(); expect(s.stickersOn(day)).toEqual([]); expect(h.generated()).toEqual([]); expect(h.binaries.has(path)).toBe(true);
	});
	it('auto ignores unselected embeds, removes no prose or photos, and restores cache bytes on undo', async () => {
		const h = await fixture('Cup ![[cup.png|200]] and ![[missing.jpg]]'), s = h.service;
		h.settings.stickers.diaryMode = 'auto'; s.refresh();
		const item = s.stickersOn(day)[0]!; expect(item.photoPath).toBe(path);
		await s.resolveAssets(item, 256); const initial = h.generated();
		expect(await s.removeSticker([item])).toBe(true); expect(s.stickersOn(day)).toEqual([]);
		expect(h.contents.get(note)).toContain('Cup ![[cup.png|200]]'); expect(h.photos.has(path)).toBe(true); expect(h.generated()).toEqual([]);
		await undo(); expect(s.stickersOn(day)).toHaveLength(1); expect(h.generated()).toEqual(initial);
	});
	it.each([true, false])('removes dedicated rows and keeps shared originals (%s)', async shared => {
		const h = await fixture('## Photos\r\n- ![[cup.png]] Coffee\r\nOther'), s = h.service;
		h.links[note] = { [path]: 1 }; if (shared) h.links['Other.md'] = { [path]: 1 };
		const item = s.stickersOn(day)[0]!; await s.resolveAssets(item, 160);
		expect(await s.removeSticker([item])).toBe(true); expect(h.contents.get(note)).toBe('## Photos\r\nOther');
		expect(h.photos.has(path)).toBe(shared); expect(h.generated()).toHaveLength(0);
		await undo(); expect(h.contents.get(note)).toContain('Coffee\r\nOther'); expect(h.photos.has(path)).toBe(true);
		expect(h.generated().length).toBeGreaterThan(0);
	});
	it('previews without writes and saves the mask, style, row and offset as one undo', async () => {
		const h = await fixture('## 照片\n- ![[cup.png]] 杯子'), s = h.service, item = s.stickersOn(day)[0]!;
		const draft = await s.prepareEdit(item, { edgeStyle: 'pencil' });
		expect(draft.preview.pencilStroke).toMatch(/^data:/); expect(h.generated()).toEqual([]);
		expect(h.adapter.writeBinary).not.toHaveBeenCalled(); expect(h.save).not.toHaveBeenCalled();
		draft.manualMask = s.paintMask(draft.mask, [{ x: 10, y: 10 }], 2, 'erase'); draft.nameOffset = .35; draft.label = 'Tea';
		expect(await s.saveEdit(item, draft)).toBe(true); expect(h.contents.get(note)).toBe('## 照片\n- ![[cup.png]] Tea');
		expect(h.generated().some(p => p.endsWith('.mask.png'))).toBe(true);
		const next = s.stickersOn(day)[0]!; expect(next).toMatchObject({ nameOffset: .35, edgeStyle: 'pencil', label: 'Tea' });
		await s.resolveAssets(next, 256); await undo();
		expect(h.contents.get(note)).toContain('杯子'); expect(h.settings.stickers.records).toEqual({});
		expect(h.generated().some(p => p.endsWith('.mask.png'))).toBe(false);
	});
	it('adds from the editor only on save and can undo a size override or restore the default', async () => {
		const h = await fixture(), s = h.service;
		h.save.mockImplementation(async () => { h.settings.stickers = cleanStickers(h.settings.stickers); });
		const [embed] = s.diaryImagesOn(day);
		const draft = await s.prepareEdit(embed!);
		expect(s.stickersOn(day)).toHaveLength(0);
		expect(await s.saveEdit(embed!, { ...draft, size: 'lg', label: 'Tea' })).toBe(true);
		const [added] = s.stickersOn(day);
		expect(added).toMatchObject({ size: 'lg', label: 'Tea', selected: true });
		expect(h.contents.get(note)).toBe('![[cup.png]]');
		expect((await s.prepareEdit(added!)).size).toBe('lg');
		expect(await s.saveEdit(added!, { ...await s.prepareEdit(added!), size: undefined })).toBe(true);
		expect(s.stickersOn(day)[0]?.size).toBeUndefined();
		await undo();
		expect(s.stickersOn(day)[0]?.size).toBe('lg');
	});

	it('keeps an inherited size when the global default changes and undoes just one photo', async () => {
		const h = await fixture('## Photos\n- ![[cup.png]] Tea'), s = h.service;
		const [item] = s.stickersOn(day);
		expect(await s.saveEdit(item!, { ...await s.prepareEdit(item!), size: 'sm' })).toBe(true);
		expect(s.stickersOn(day)[0]?.size).toBe('sm');
		h.settings.stickers.defaultSize = 'lg';
		await undo();
		expect(s.stickersOn(day)[0]?.size).toBeUndefined();
		expect(h.settings.stickers.defaultSize).toBe('lg');
		expect(h.contents.get(note)).toBe('## Photos\n- ![[cup.png]] Tea');
	});

	it('imports a batch with duplicate and non-photo classification, prompts for undated files and undoes one batch', async () => {
		const h = await fixture('Other'), s = h.service, progress = vi.fn();
		const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: vi.fn() }),
			toBlob: (done: (b: Blob) => void, type: string) => done(new Blob(['webp'], { type })) };
		vi.stubGlobal('activeDocument', { defaultView: { Image: class { naturalWidth = 100; naturalHeight = 60; async decode() {} } }, createElement: () => canvas });
		const blob = new Blob(['raw'], { type: 'image/jpeg' });
		const undated = await s.importPhotosBatch([blob]);
		expect(undated.undated).toHaveLength(1); expect(h.contents.get(note)).toBe('Other');
		const result = await s.importPhotosBatch([blob, blob, new Blob(['text'])], { date: day, progress, label: 'Tea', edgeStyle: 'pencil' });
		expect(result.ok).toBe(true); expect(result.added).toHaveLength(1); expect(result.duplicates).toHaveLength(1);
		expect(result.nonPhotos).toHaveLength(1); expect(progress).toHaveBeenLastCalledWith(3, 3);
		const item = s.stickersOn(day)[0]!;
		expect(item).toMatchObject({ label: 'Tea', edgeStyle: 'pencil' });
		await s.resolveAssets(item, 256);
		await undo(); expect(h.contents.get(note)).toBe('Other'); expect(h.generated()).toEqual([]);
		expect([...h.photos.keys()]).toEqual([path]);
	});
	it('runs the automatic queue without resolving assets from a view', async () => {
		const h = await fixture();
		h.settings.stickers.diaryMode = 'auto'; h.service.refresh();
		await vi.waitFor(() => expect(h.generated().some(p => p.endsWith('.diecut-md.png'))).toBe(true));
		const count = h.adapter.writeBinary.mock.calls.length;
		h.service.refresh(); await h.service.resolveAssets(h.service.stickersOn(day)[0]!, 256);
		expect(h.adapter.writeBinary).toHaveBeenCalledTimes(count);
	});
	it('rolls back every attachment, setting and row on an interrupted save', async () => {
		const h = await fixture('Other'); vi.spyOn(console, 'error').mockImplementation(() => {});
		h.save.mockRejectedValueOnce(new Error('disk full'));
		expect(await h.service.confirmUndated([prepared()], day)).toBe(false);
		expect(h.contents.get(note)).toBe('Other'); expect(h.settings.stickers.records).toEqual({}); expect([...h.photos.keys()]).toEqual([path]);
	});
	it('adds one native WebP link, refuses to undo over external binary edits', async () => {
		const h = await fixture('Other');
		expect(await h.service.confirmUndated([prepared()], day, { label: 'Coffee' })).toBe(true);
		const file = 'Media/' + day + '.webp';
		expect(h.contents.get(note)).toBe('Other\n\n## Photos\n- ![[' + file + ']] Coffee\n');
		h.binaries.set(file, bytes('changed')); await undo(); expect(h.contents.get(note)).toContain(file);
	});
	it('rejects stale source, prevents writes during the tour, and reclaims deleted-image cache', async () => {
		const h = await fixture('## Photos\n- ![[cup.png]] Tea'), s = h.service, item = s.stickersOn(day)[0]!;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await s.resolveAssets(item, 256); h.contents.set(note, 'changed');
		expect(await s.removeSticker([item])).toBe(false); expect(h.contents.get(note)).toBe('changed');
		h.index.enterSandbox([]); expect(await s.cleanOrphanCache()).toBe(false); expect(h.generated().length).toBeGreaterThan(0);
		h.index.leaveSandbox(); h.photos.delete(path); h.binaries.delete(path);
		expect(await s.cleanOrphanCache()).toBe(true); expect(h.generated()).toEqual([]);
	});
	it('trip-note photos save sticker style without being the daily note; diary-only moves are refused', async () => {
		const h = await fixture('Other'), s = h.service, trip = 'Travel/trip.md';
		h.add(trip, '## 5月1日\n![[cup.png|Cup]]\n');
		const item: StickerItem = { date: day, path: trip, line: 1, raw: '', link: path, inPhotos: false, dedicated: false, prefix: '', label: 'Cup',
			id: recordId(day, path), photoPath: path, selected: true, nameOffset: 0, screenshot: false, edgeStyle: 'diecut' };
		s.allowExternal([item]);
		expect(s.isExternal(item)).toBe(true);
		expect(await s.saveEdit(item, { ...await s.prepareEdit(item), size: 'lg', nameOffset: .2 })).toBe(true);
		expect(h.settings.stickers.records[item.id]).toMatchObject({ size: 'lg', nameOffset: .2 });
		expect(h.contents.get(trip)).toBe('## 5月1日\n![[cup.png|Cup]]\n');
		expect(h.contents.get(note)).toBe('Other');
		expect(await s.moveSticker(item, '2026-12-19')).toBe(false);
		expect(await s.removeSticker([item])).toBe(false);
		await undo();
		expect(h.settings.stickers.records[item.id]).toBeUndefined();
		// 旅行笔记那一行换了图：拒写
		h.contents.set(trip, '## 5月1日\nno photo\n');
		expect(await s.saveEdit(item, { ...await s.prepareEdit(item), size: 'sm' })).toBe(false);
	});
	it('keeps caches and downloads under the plugin folder the host reports', async () => {
		const h = await fixture();
		const custom = new Stickers(h.app, h.index, h.writer, h.save, '.obsidian/plugins/lexdays-dev'); services.push(custom);
		expect(custom.downloads.path(modelIdForTest)).toBe('.obsidian/plugins/lexdays-dev/downloads/' + modelIdForTest);
		h.settings.stickers.diaryMode = 'auto'; custom.refresh();
		await custom.resolveAssets(custom.stickersOn(day)[0]!, 256);
		expect([...h.binaries.keys()].some(k => k.startsWith('.obsidian/plugins/lexdays-dev/stickers/'))).toBe(true);
	});
});

describe('local resources and privacy', () => {
	it('verifies the staged bytes before promoting downloads and supports a single Writer undo', async () => {
		const h = await fixture(), file = bytes('test'), name = 'test.bin';
		const manifest = [{ id: 'model', name, description: '', license: '', url: 'https://example.org',
			files: [{ name, bytes: 4, sha256: await sha256(file) }] }];
		const transport = vi.fn(async () => ({ status: 200, arrayBuffer: file }));
		const d = new OptionalDownloads(h.app, manifest, transport); d.writer = h.writer;
		await d.download('model'); expect(transport).toHaveBeenCalledOnce(); expect(await d.verify('model')).toBe(true);
		expect([...h.binaries.keys()].some(k => k.endsWith('.part'))).toBe(false);
		await d.deleteDownload('model'); expect(d.state('model')).toBe('not_downloaded'); await undo();
		expect(await d.read('model', name)).toEqual(file);
		h.binaries.set(d.path('model', name), bytes('oops')); expect(await d.read('model', name)).toBeNull();
		await expect(d.installFromFiles('model', [{ name, arrayBuffer: async () => bytes('oops') }])).rejects.toThrow();
	});
	it('rejects corrupt staged downloads, cleans part files and keeps unrelated files', async () => {
		const h = await fixture(), file = bytes('safe');
		const spec = { name: 'a.bin', bytes: 4, sha256: await sha256(file) };
		const manifest = [{ id: 'model', name: 'model', description: '', license: '', url: 'https://example.org', files: [spec] }];
		const d = new OptionalDownloads(h.app, manifest, async () => ({ status: 200, arrayBuffer: file }));
		const path = d.path('model', spec.name);
		h.binaries.set(path, bytes('prev')); h.binaries.set(d.path('model') + '/unrelated', file);
		h.adapter.writeBinary.mockImplementationOnce(async p => { h.binaries.set(p, bytes('evil')); });
		await expect(d.download('model')).rejects.toThrow();
		expect(h.binaries.get(path)).toEqual(bytes('prev')); expect(h.binaries.has(path + '.part')).toBe(false);
		await d.deleteDownload('model'); expect(h.binaries.has(d.path('model') + '/unrelated')).toBe(true);
	});
	it('cancels a pending request without committing a late response', async () => {
		const h = await fixture(), file = bytes('safe');
		const spec = { name: 'a.bin', bytes: 4, sha256: await sha256(file) };
		const manifest = [{ id: 'model', name: 'model', description: '', license: '', url: 'https://example.org', files: [spec] }];
		let resolve!: (v: { status: number; arrayBuffer: ArrayBuffer }) => void;
		const d = new OptionalDownloads(h.app, manifest, () => new Promise(done => { resolve = done; }));
		const pending = d.download('model'); await vi.waitFor(() => expect(d.state('model')).toBe('downloading'));
		d.cancel('model'); await expect(pending).rejects.toThrow();
		resolve({ status: 200, arrayBuffer: file }); await Promise.resolve();
		expect(h.binaries.has(d.path('model', spec.name))).toBe(false);
	});
	it('inlines local images, rejects traversal, non-media files and remote URLs', async () => {
		const h = await fixture(); configureExportAssets(h.app);
		const url = h.adapter.getResourcePath(root + 'cut.png'); h.binaries.set(root + 'cut.png', bytes('png'));
		expect(await localExportAsset(url, {} as Document)).toBe('data:image/png;base64,cG5n');
		for (const bad of ['https://example.org/a.png', h.adapter.getResourcePath('%2e%2e/a.png'), h.adapter.getResourcePath('data.json')])
			await expect(localExportAsset(bad, {} as Document)).rejects.toThrow();
	});
	const samples = process.env.LEXDAYS_U2NETP ?? resolve('../v1.3-stickers/scratch/v1.3-downloads');
	it.runIf(!!process.env.LEXDAYS_U2NETP || existsSync(samples))('whitelists only EXIF capture time, never passes source bytes or GPS to the encoder', async () => {
		const blob = new Blob([Uint8Array.from(readFileSync(resolve(samples, 'source/samples/privacy-fixture.jpg')))], { type: 'image/jpeg' });
		const tags = await readPhotoExif(blob);
		expect(tags).toEqual({ DateTimeOriginal: '2026:12:11 00:30:01', OffsetTimeOriginal: '+14:00' });
		expect(captureTime(tags)?.date).toBe('2026-12-11');
		const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: vi.fn() }),
			toBlob: (done: (b: Blob) => void, type: string) => done(new Blob(['fresh pixels'], { type })) };
		const doc = { defaultView: { Image: class { naturalWidth = 3200; naturalHeight = 1600; async decode() {} } }, createElement: () => canvas };
		const out = await compressPhoto(blob, doc as unknown as Document);
		expect(out.width).toBe(1600); expect(out.height).toBe(800); expect(out.extension).toBe('webp');
		expect(new TextDecoder().decode(out.bytes)).toBe('fresh pixels');
	});
	it.runIf(!!process.env.LEXDAYS_U2NETP || existsSync(samples))('installs the pinned font offline and exposes its CSS to export', async () => {
		const h = await fixture(), s = h.service, item = s.downloads.manifest[1]!;
		await s.downloads.installFromFiles(item.id, item.files.map(({ name }) => ({ name, arrayBuffer: async () => Uint8Array.from(readFileSync(resolve(samples, name))).buffer })));
		const doc = { defaultView: { FontFace: class { async load() {} } }, fonts: new Set() } as unknown as Document;
		expect(await s.font.load(doc)).toBe(true); expect(downloadedFontCss(doc)).toContain('data:font/woff2;base64,');
		await s.downloads.deleteDownload(item.id); expect(downloadedFontCss(doc)).toBe('');
	});
});
