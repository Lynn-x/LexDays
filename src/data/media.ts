// 书影音的数据：用元数据缓存找作品笔记（不读正文），按内存索引里的日记记录聚合提及；
// 外链封面带来源页拉一次存进插件目录；写回只走 Writer。
import { type App, TFile, normalizePath, requestUrl } from 'obsidian';
import { getLang, t } from '../i18n';
import {
	cleanMediaFolder, coverCacheName, coverReferer, hasMediaFields, isRemoteCover, mediaKey, mediaLookup, mediaMentions, mediaNoteText,
	parseMedia, sortMedia, statusValue, type MediaEntry, type MediaItem, type MediaKind, type MediaStatus,
} from '../domain/media';
import { clipperFiles } from '../domain/media-clipper';
import type { CaptureKind, MediaCandidate, MediaLink } from '../domain/media-capture';
import { addMedia, completeMedia, coverThumb, resolveLink, searchMedia, type CaptureResult, type CaptureSearch, type CoverImage } from './media-capture';
import { dailyDateOf } from './dailyNotes';
import { todayYmd } from '../domain/dates';
import { showToast } from './toast';
import { sortTasks, type Task } from './index';
import { ensureDir, pluginDir } from './pluginDir';
import type LexDaysPlugin from '../main';

/** 作品列表：只在作品笔记、书影音文件夹或示例变了时重扫（全库元数据） */
interface Catalog { key: string; items: MediaItem[] }
/** 日记提及：只在内存索引变了时重算（不读盘、不扫全库文件） */
interface Mentions { catalog: Catalog; version: number; entries: Map<string, MediaEntry[]>; last: Map<string, string>; sorted: MediaItem[] }

export class MediaLibrary {
	private catalog: Catalog | null = null;
	private mentions: Mentions | null = null;
	private covers = new Map<string, string | null>();
	private loading = new Map<string, Promise<void>>();
	private demo: MediaItem[] | null = null;

	constructor(private app: App, private plugin: LexDaysPlugin) {}

	private get folder(): string {
		return cleanMediaFolder(this.plugin.settings.mediaFolder);
	}

	/** 作品列表和提及都作废（作品笔记改了、删了、改名了） */
	invalidate(): void { this.catalog = null; this.mentions = null; }

	/** 某篇笔记的属性像不像书影音（改了它要刷新书架） */
	concerns(file: TFile): boolean {
		return this.touches(file.path) || hasMediaFields(this.app.metadataCache.getFileCache(file)?.frontmatter);
	}

	/** 这个路径在书影音文件夹里，或是已认出的作品（删除、改名时元数据已不在，用它判断） */
	touches(path: string): boolean {
		const folder = this.folder;
		if (folder && (path === folder || path.startsWith(folder + '/'))) return true;
		return !!this.catalog?.items.some((i) => i.path === path);
	}

	private catalogKey(): string {
		return [this.folder, this.plugin.index.sandboxed ? 'demo' : 'vault', JSON.stringify(this.plugin.index.dailySettings())].join('\0');
	}

	private scanCatalog(): Catalog {
		const key = this.catalogKey();
		if (this.catalog?.key === key) return this.catalog;
		if (this.plugin.index.sandboxed) return this.catalog = { key, items: this.demo ?? [] };
		const folder = this.folder;
		const items: MediaItem[] = [];
		const daily = this.plugin.index.dailySettings();
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (dailyDateOf(file.path, daily)) continue;
			const item = parseMedia(file.path, this.app.metadataCache.getFileCache(file)?.frontmatter, folder);
			if (item) items.push(item);
		}
		return this.catalog = { key, items };
	}

	private build(): Mentions {
		// 模块关掉就不扫库；缓存留着，重新打开时按原来的规则判断要不要重算
		if (this.plugin.settings.mediaEnabled === false) return { catalog: { key: '', items: [] }, version: -1, entries: new Map(), last: new Map(), sorted: [] };
		const catalog = this.scanCatalog(), index = this.plugin.index, version = index.version;
		if (this.mentions?.catalog === catalog && this.mentions.version === version) return this.mentions;
		const items = catalog.items;
		if (index.sandboxed || !items.length) return this.mentions = { catalog, version, entries: new Map(), last: new Map(), sorted: items };
		const lookup = mediaLookup(items);
		const entries = new Map<string, MediaEntry[]>();
		const push = (text: string, entry: Omit<MediaEntry, 'text'>) => {
			for (const item of mediaMentions(text, lookup)) {
				const arr = entries.get(item.path) ?? [];
				arr.push({ ...entry, text });
				entries.set(item.path, arr);
			}
		};
		// 待办只遍历一遍，按日期分好，免得每篇日记都把全部待办筛一次
		const tasksByDate = new Map<string, Task[]>();
		index.eachTask((task) => {
			if (!task.date || index.dailyPath(task.date) !== task.path) return;
			const list = tasksByDate.get(task.date) ?? [];
			list.push(task);
			tasksByDate.set(task.date, list);
		});
		for (const date of index.dailyDates().sort()) {
			const path = index.dailyPath(date);
			if (!path) continue;
			for (const memo of index.memosOn(date)) push(memo.text, { date, kind: 'memo', time: memo.timed ? memo.time : '', path, line: memo.line });
			for (const task of sortTasks(tasksByDate.get(date) ?? [])) {
				push(task.description || task.body, { date, kind: 'task', time: task.time ?? '', done: task.status === 'x' || task.status === 'X', path, line: task.line });
			}
			for (const s of index.schedulesOn(date)) {
				if ((s.path ?? path) !== path) continue;
				push(s.title, { date, kind: 'schedule', time: s.start, path, line: -1 });
			}
		}
		const last = new Map<string, string>();
		for (const [p, arr] of entries) last.set(p, arr.reduce((m, e) => (e.date > m ? e.date : m), ''));
		return this.mentions = { catalog, version, entries, last, sorted: sortMedia(items, (i) => last.get(i.path) ?? '') };
	}

	private get data(): Mentions {
		return this.build();
	}

	list(kind?: MediaKind): MediaItem[] {
		return kind ? this.data.sorted.filter((i) => i.kind === kind) : this.data.sorted;
	}

	byPath(path: string): MediaItem | undefined {
		return this.data.sorted.find((i) => i.path === path);
	}

	entries(item: MediaItem): MediaEntry[] {
		return this.data.entries.get(item.path) ?? [];
	}

	lastMention(item: MediaItem): string {
		return this.data.last.get(item.path) ?? '';
	}

	/** 某天读完、看完、听完的作品（周、月、年视图的封面章） */
	finishedOn(date: string): MediaItem[] {
		return this.data.sorted.filter((i) => i.status === 'done' && i.finish === date);
	}

	finishedIn(prefix: string): MediaItem[] {
		return this.data.sorted.filter((i) => i.status === 'done' && !!i.finish?.startsWith(prefix))
			.sort((a, b) => (a.finish! < b.finish! ? -1 : 1));
	}

	/** 新手引导等示例场景用内存作品，不碰库 */
	setDemo(items: MediaItem[] | null): void { this.demo = items; this.invalidate(); }

	// ---------- 封面 ----------

	private get cacheDir(): string {
		return `${pluginDir(this.app, this.plugin.manifest?.dir)}/cache/media-covers`;
	}

	/** 能直接放进 <img> 的地址；外链还没缓存好时返回 null（先显示排版封面），缓存好了会触发刷新 */
	coverSrc(item: MediaItem): string | null {
		const cover = item.cover;
		if (!cover) return null;
		if (/^(data:|app:|capacitor:)/.test(cover)) return cover;
		if (!isRemoteCover(cover)) {
			const file = this.app.metadataCache.getFirstLinkpathDest(cover, item.path) ?? this.app.vault.getAbstractFileByPath(normalizePath(cover));
			return file instanceof TFile ? this.app.vault.getResourcePath(file) : null;
		}
		if (this.covers.has(cover)) return this.covers.get(cover) ?? null;
		void this.fetchCover(cover, item.kind);
		return null;
	}

	private fetchCover(url: string, kind: MediaKind): Promise<void> {
		const running = this.loading.get(url);
		if (running) return running;
		const work = (async () => {
			const adapter = this.app.vault.adapter;
			const dir = this.cacheDir;
			const guess = `${dir}/${coverCacheName(url)}`;
			try {
				if (await adapter.exists(guess)) {
					this.covers.set(url, adapter.getResourcePath(guess));
					return;
				}
				const referer = coverReferer(url, kind);
				const res = await requestUrl({ url, headers: referer ? { Referer: referer } : {}, throw: false });
				const type = res.headers['content-type'] ?? res.headers['Content-Type'] ?? '';
				if (res.status >= 400 || !res.arrayBuffer.byteLength || (type && !/^image\//.test(type))) { this.covers.set(url, null); return; }
				const path = `${dir}/${coverCacheName(url, type)}`;
				await ensureDir(this.app, dir);
				await adapter.writeBinary(path, res.arrayBuffer);
				this.covers.set(url, adapter.getResourcePath(path));
			} catch {
				// 离线或被拒：用排版封面，下次打开 Obsidian 再试
				this.covers.set(url, null);
				return;
			} finally {
				this.loading.delete(url);
			}
			this.plugin.refresh();
		})();
		this.loading.set(url, work);
		return work;
	}

	// ---------- 写回 ----------

	/** 记一句：写进今天日记的快速笔记，末尾带作品双链；和侧栏输入框同一条路（可撤销） */
	addNote(item: MediaItem, input: string, opts: { newProjects?: string[] } = {}): Promise<boolean> {
		const file = this.app.vault.getAbstractFileByPath(item.path);
		const today = this.plugin.index.dailyWritePath(todayYmd());
		const linktext = file instanceof TFile ? this.app.metadataCache.fileToLinktext(file, today, true) : undefined;
		const text = mediaNoteText(input, item, linktext);
		if (!text) return Promise.resolve(true);
		return this.plugin.actions.addMemo(text, false, undefined, opts.newProjects?.length ? { newProjects: opts.newProjects } : undefined);
	}

	/** 只改这部作品笔记属性区里的一个键 */
	private setProperty(item: MediaItem, apply: (fm: Record<string, unknown>) => void): Promise<boolean> {
		const file = this.app.vault.getAbstractFileByPath(item.path);
		if (!(file instanceof TFile)) return Promise.resolve(false);
		return this.plugin.actions.writer.run(t('已改好'), (tx) => tx.frontmatter(file, apply)).finally(() => this.invalidate());
	}

	setStatus(item: MediaItem, status: MediaStatus, today: string): Promise<boolean> {
		const lang = getLang();
		return this.setProperty(item, (fm) => {
			const key = mediaKey(item, 'status', lang);
			fm[key] = statusValue(item.kind, status, fm[key]);
			if (status === 'doing' && !item.start) fm[mediaKey(item, 'start', lang)] = today;
			if (status === 'done' && !item.finish) fm[mediaKey(item, 'finish', lang)] = today;
		});
	}

	setRating(item: MediaItem, rating: number): Promise<boolean> {
		return this.setProperty(item, (fm) => { fm[mediaKey(item, 'rating', getLang())] = rating || null; });
	}

	setStart(item: MediaItem, date: string): Promise<boolean> {
		return this.setProperty(item, (fm) => { fm[mediaKey(item, 'start', getLang())] = date || null; });
	}

	setFinish(item: MediaItem, date: string): Promise<boolean> {
		return this.setProperty(item, (fm) => { fm[mediaKey(item, 'finish', getLang())] = date || null; });
	}

	setReview(item: MediaItem, review: string): Promise<boolean> {
		return this.setProperty(item, (fm) => { fm[mediaKey(item, 'review', getLang())] = review.trim() || null; });
	}

	// ---------- 采集 ----------

	search(query: string, kind: CaptureKind): Promise<CaptureSearch> { return searchMedia(query, kind); }
	resolve(link: MediaLink): Promise<MediaCandidate | null> { return resolveLink(link); }
	complete(item: MediaCandidate): Promise<MediaCandidate> { return completeMedia(item); }
	thumb(item: MediaCandidate): Promise<CoverImage | null> { return coverThumb(item); }
	/** 建作品笔记；已有同一部时返回原来那篇 */
	add(item: MediaCandidate, opts: { status: MediaStatus; rating: number }): Promise<CaptureResult | null> { return addMedia(this.plugin, item, opts); }

	// ---------- 剪藏模板 ----------

	/** 导出四个 Web Clipper 模板到附件文件夹（只新建文件，不覆盖） */
	async exportClipper(): Promise<void> {
		const files = clipperFiles(this.folder);
		let first = '';
		try {
			for (const f of files) {
				const path = await this.app.fileManager.getAvailablePathForAttachment(f.name);
				await this.app.vault.create(path, f.json);
				first ||= path;
			}
		} catch (e) {
			showToast(t('无法导出：{e}', { e: e instanceof Error ? e.message : String(e) }));
			return;
		}
		const folder = first.includes('/') ? first.slice(0, first.lastIndexOf('/')) : '/';
		showToast(t('已导出 {n} 个模板到 {path}。打开 Web Clipper 设置，进入任一模板，点右上角「导入」选择这些文件', { n: files.length, path: folder }), undefined, 12000);
	}
}
