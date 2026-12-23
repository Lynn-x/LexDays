// 采集书影音的联网和落盘（Item 189）：只在用户搜索、粘贴链接或添加时联网，不带 Cookie；
// 封面下载进书影音文件夹的 covers/，和作品笔记算同一次改动，一次撤销都收回。写笔记只走 Writer（硬规则 4）。
import { type App, TFile, normalizePath, requestUrl } from 'obsidian';
import { getLang, storageDefaults, t } from '../i18n';
import { todayYmd } from '../domain/dates';
import { cleanMediaFolder, coverReferer, type MediaKind, type MediaStatus } from '../domain/media';
import {
	captureNote, coverCandidates, doubanUrl, fill, findExisting, mediaFileName, mediaSubfolder, mergeCandidates, parseApple, parseDoubanDetail,
	parseDoubanMobile, parseDoubanPage, parseDoubanSearch, parseDoubanSuggest, parseXiaoyuzhou, relevant,
	type CaptureKind, type MediaCandidate, type MediaLink,
} from '../domain/media-capture';
import { ensureFolder } from './dailyNotes';
import { showToast } from './toast';
import type LexDaysPlugin from '../main';

const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const TIMEOUT = 12_000;
const KINDS: readonly MediaKind[] = ['book', 'screen', 'music'];
const SITE: Record<MediaKind, string> = { book: 'https://book.douban.com/', screen: 'https://movie.douban.com/', music: 'https://music.douban.com/' };
const CATEGORY: Record<MediaKind, number> = { book: 1001, screen: 1002, music: 1003 };

export interface CaptureSearch {
	items: MediaCandidate[];
	/** 所有来源都没连上（和「没有结果」分开提示） */
	failed: boolean;
}
export interface CaptureResult { path: string; existed: boolean }

/** 取不到、超时、被拒都返回 null，由调用方换下一个来源 */
async function get(url: string, referer = '', agent = DESKTOP) {
	let timer = 0;
	try {
		const res = await Promise.race([
			requestUrl({ url, headers: { 'User-Agent': agent, ...(referer ? { Referer: referer } : {}) }, throw: false }),
			new Promise<null>((resolve) => { timer = window.setTimeout(() => resolve(null), TIMEOUT); }),
		]);
		return res && res.status >= 200 && res.status < 300 ? res : null;
	} catch {
		return null;
	} finally {
		window.clearTimeout(timer);
	}
}
const getText = async (url: string, referer?: string, agent?: string) => (await get(url, referer, agent))?.text ?? null;

async function doubanSuggest(kind: MediaKind, q: string): Promise<MediaCandidate[] | null> {
	const raw = await getText(`${SITE[kind]}j/subject_suggest?q=${q}`, SITE[kind]);
	return raw === null ? null : parseDoubanSuggest(raw, kind);
}

async function doubanSearch(kind: MediaKind, q: string): Promise<MediaCandidate[] | null> {
	const html = await getText(`https://www.douban.com/search?cat=${CATEGORY[kind]}&q=${q}`, 'https://www.douban.com/');
	return html === null ? null : parseDoubanSearch(html).filter((c) => c.kind === kind);
}

async function doubanMobile(q: string): Promise<MediaCandidate[] | null> {
	const html = await getText(`https://m.douban.com/search/?query=${q}`, 'https://m.douban.com/', MOBILE);
	return html === null ? null : parseDoubanMobile(html);
}

/** 中国区只有播客；专辑、电子书、电影要查香港、美国区 */
async function apple(what: 'podcast' | MediaKind, q: string): Promise<MediaCandidate[] | null> {
	const [country, media] = { podcast: ['CN', 'podcast'], music: ['HK', 'music&entity=album'], book: ['US', 'ebook'], screen: ['US', 'movie'] }[what] as [string, string];
	const raw = await getText(`https://itunes.apple.com/search?country=${country}&media=${media}&limit=8&term=${q}`);
	return raw === null ? null : parseApple(raw);
}

/** 按关键词搜。先查豆瓣建议；哪一类没有，再查豆瓣搜索页，最后查 Apple */
export async function searchMedia(query: string, kind: CaptureKind): Promise<CaptureSearch> {
	const q = encodeURIComponent(query), kinds = kind === 'all' ? KINDS : [kind];
	const groups: MediaCandidate[][] = [];
	let reached = false;
	const collect = (rows: (MediaCandidate[] | null)[]) => { for (const r of rows) if (r) { reached = true; groups.push(r); } };
	const missing = () => kinds.filter((k) => !groups.some((g) => g.some((c) => c.kind === k && c.type !== 'podcast')));

	const [podcastRows, ...first] = await Promise.all([kinds.includes('music') ? apple('podcast', q) : null, ...kinds.map((k) => doubanSuggest(k, q))]);
	collect(first);
	const podcasts = podcastRows?.filter((c) => relevant(c, query)) ?? null;
	// 查全部时，手机搜索页一次带回三类；只查一类时，网页搜索的资料更全
	if (missing().length && kind === 'all') collect([(await doubanMobile(q))?.filter((c) => missing().includes(c.kind)) ?? null]);
	// 查全部时只对上了播客，就是在找播客，不再往下查
	const none = () => missing().length === kinds.length && !(kind === 'all' && podcasts?.length);
	if (none()) collect(await Promise.all(kinds.map((k) => doubanSearch(k, q))));
	if (missing().length && kind !== 'all') collect([(await doubanMobile(q))?.filter((c) => c.kind === kind) ?? null]);
	if (none()) collect((await Promise.all(kinds.map((k) => apple(k, q)))).map((r) => r?.filter((c) => relevant(c, query)) ?? null));
	collect([podcasts]);
	return { items: mergeCandidates(groups, query), failed: !reached };
}

async function doubanDetail(kind: MediaKind, id: string): Promise<MediaCandidate | null> {
	const site = kind === 'screen' ? 'movie' : kind;
	const raw = await getText(`https://m.douban.com/rexxar/api/v2/${site}/${id}`, `https://m.douban.com/${site}/subject/${id}/`, MOBILE);
	const detail = raw === null ? null : parseDoubanDetail(raw, kind, id);
	if (detail) return detail;
	const html = await getText(doubanUrl(kind, id), SITE[kind]);
	return html === null ? null : parseDoubanPage(html, kind, id);
}

/** 粘贴的链接 → 一条完整资料；读不到返回 null */
export async function resolveLink(link: MediaLink): Promise<MediaCandidate | null> {
	if (link.source === 'douban') return doubanDetail(link.kind, link.id);
	const html = await getText(link.url, 'https://www.xiaoyuzhoufm.com/');
	return html === null ? null : parseXiaoyuzhou(html, link);
}

/** 补全资料；详情取不到就用搜索结果里已有的 */
export async function completeMedia(item: MediaCandidate): Promise<MediaCandidate> {
	if (item.complete || item.source !== 'douban') return item;
	const detail = await doubanDetail(item.kind, item.id);
	return detail ? fill(detail, item) : item;
}

export interface CoverImage { data: ArrayBuffer; type: string }

async function image(url: string, kind: MediaKind): Promise<CoverImage | null> {
	const res = await get(url, coverReferer(url, kind));
	if (!res?.arrayBuffer.byteLength) return null;
	const type = res.headers['content-type'] ?? res.headers['Content-Type'] ?? '';
	return !type || /^image\//.test(type) ? { data: res.arrayBuffer, type } : null;
}

/** 列表里的小图：图床要看来源页，不能直接放进 <img> */
export function coverThumb(item: MediaCandidate): Promise<CoverImage | null> {
	return item.cover ? image(item.cover, item.kind) : Promise.resolve(null);
}

async function fullCover(item: MediaCandidate): Promise<CoverImage | null> {
	const urls = coverCandidates(item.cover);
	// 图床偶尔断一次；书的详情常只给一个地址，没有别的可换，最后再试一次头一个
	for (const url of [...urls, ...urls.slice(0, 1)]) {
		const got = await image(url, item.kind);
		if (got) return got;
	}
	return null;
}

function extension(type: string, url: string): string {
	const from = /^image\/(png|webp|gif|jpe?g)/.exec(type)?.[1] ?? /\.(png|webp|gif|jpe?g)(?:$|[?#])/i.exec(url)?.[1]?.toLowerCase() ?? 'jpg';
	return from === 'jpeg' ? 'jpg' : from;
}

/** 新笔记的属性进了元数据缓存，书架才认得出分类和封面；最多等 2 秒 */
function indexed(app: App, file: TFile): Promise<void> {
	if (app.metadataCache.getFileCache(file)?.frontmatter) return Promise.resolve();
	return new Promise((resolve) => {
		const cache = app.metadataCache;
		const done = () => { cache.offref(ref); window.clearTimeout(timer); resolve(); };
		const ref = cache.on('changed', (changed) => { if (changed.path === file.path) done(); });
		const timer = window.setTimeout(done, 2000);
	});
}

/** 这部作品在库里的笔记路径 */
export function existingMedia(plugin: LexDaysPlugin, item: MediaCandidate): string | null {
	return findExisting(plugin.media.list(), item)?.path ?? null;
}

/** 建作品笔记。已有同一部作品时不写任何东西，返回原来那篇；没写成返回 null（Writer 已提示原因） */
export async function addMedia(plugin: LexDaysPlugin, picked: MediaCandidate, opts: { status: MediaStatus; rating: number }): Promise<CaptureResult | null> {
	const { app } = plugin, { vault } = app, lang = getLang();
	const existed = (path: string, title: string): CaptureResult => {
		showToast(t('书影音里已有《{title}》', { title }));
		return { path, existed: true };
	};
	if (plugin.index.sandboxed) return null;
	const before = existingMedia(plugin, picked);
	if (before) return existed(before, picked.title);
	const item = await completeMedia(picked);
	const again = existingMedia(plugin, item);
	if (again) return existed(again, item.title);

	const root = normalizePath(cleanMediaFolder(plugin.settings.mediaFolder) || storageDefaults(lang).mediaFolder);
	const taken = (path: string) => vault.getAbstractFileByPath(path) !== null;
	const folder = mediaSubfolder(root, item.kind, lang, taken);
	const base = mediaFileName(item.title) || t('书影音');
	const free = (dir: string, ext: string) => {
		let path = `${dir}/${base}.${ext}`;
		for (let i = 2; taken(path); i++) path = `${dir}/${base} ${i}.${ext}`;
		return path;
	};
	const cover = await fullCover(item);
	const made: TFile[] = [];
	const ok = await plugin.actions.writer.run(t('已采集《{title}》到 {path}', { title: item.title, path: folder }), async (tx) => {
		const path = free(folder, 'md');
		let image = item.cover;
		if (cover) {
			const target = free(`${root}/covers`, extension(cover.type, item.cover));
			let saved: TFile | null = null;
			await tx.effect({
				apply: async () => { await ensureFolder(app, target); saved = await vault.createBinary(target, cover.data); },
				unchanged: () => true,
				revert: async () => { if (saved && vault.getAbstractFileByPath(saved.path) === saved) await app.fileManager.trashFile(saved); },
			});
			image = target;
		}
		made.push(await tx.note(path, captureNote(item, { ...opts, cover: image, today: todayYmd(), lang }), { createOnly: true }));
	});
	const created = made[0];
	if (!ok || !created) return null;
	await indexed(app, created);
	plugin.media.invalidate();
	plugin.refresh();
	return { path: created.path, existed: false };
}
