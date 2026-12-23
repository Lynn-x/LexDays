// 书影音：只读识别书、影视、音乐笔记，并把每日日记里提到它们的记录聚合起来（Item 189）。
// 纯函数，不依赖 Obsidian：识别规则同时认 LexDays 自己的属性、官方 Web Clipper 模板、微信读书（Weread）
// 和 Douban 插件常见的属性名；写回只改属性区里的那几个键（见 src/data/media.ts）。

export type MediaKind = 'book' | 'screen' | 'music';
export type MediaStatus = 'want' | 'doing' | 'done';
export const MEDIA_KINDS: readonly MediaKind[] = ['book', 'screen', 'music'];
export const MEDIA_STATUSES: readonly MediaStatus[] = ['doing', 'done', 'want'];
export const DEFAULT_MEDIA_FOLDER = '书影音';

/** 属性区里实际用到的键名：写回时沿用原来的键，不另起一个 */
export interface MediaKeys {
	status?: string;
	rating?: string;
	start?: string;
	finish?: string;
	review?: string;
}

export interface MediaItem {
	path: string;
	/** 文件名（不含 .md），双链默认指向它 */
	basename: string;
	title: string;
	aliases: string[];
	kind: MediaKind;
	status: MediaStatus;
	creator: string;
	/** 出版、上映或发行年份（四位数字）；没有就不写 */
	year?: string;
	/** 外链地址、库内图片路径或空 */
	cover: string;
	/** 0–5 */
	rating: number;
	start?: string;
	finish?: string;
	review: string;
	excerpt: string[];
	intro: string;
	url: string;
	keys: MediaKeys;
}

/** 一条提到作品的日记记录 */
export interface MediaEntry {
	date: string;
	kind: 'memo' | 'task' | 'schedule';
	time: string;
	text: string;
	done?: boolean;
	path: string;
	line: number;
}

const owns = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** 键名不分大小写、不分 _ - 空格 */
function norm(key: string): string {
	return key.toLowerCase().replace(/[\s_-]/g, '');
}

function pick(fm: Record<string, unknown>, names: readonly string[]): { key: string; value: unknown } | null {
	const wanted = names.map(norm);
	for (const name of wanted) {
		for (const key of Object.keys(fm)) {
			if (norm(key) !== name) continue;
			const value = fm[key];
			if (value === null || value === undefined || value === '') continue;
			return { key, value };
		}
	}
	return null;
}

function text(v: unknown): string {
	if (v === null || v === undefined) return '';
	if (Array.isArray(v)) return v.map(text).filter(Boolean).join(' / ');
	if (typeof v === 'string') return v.trim();
	if (typeof v === 'number' || typeof v === 'boolean') return String(v);
	return '';
}

function list(v: unknown): string[] {
	if (Array.isArray(v)) return v.map(text).filter(Boolean);
	const s = text(v);
	return s ? [s] : [];
}

/** `[[a.jpg]]`、`![[a.jpg|200]]`、`![](url)` 和裸地址都取出路径或地址 */
export function cleanCover(v: unknown): string {
	let s = text(Array.isArray(v) ? v[0] : v);
	const embed = /^!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/.exec(s);
	if (embed) s = embed[1]!;
	const md = /^!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(s);
	if (md) s = md[1]!;
	return s.trim();
}

const TYPE_WORDS: Record<string, MediaKind> = {
	book: 'book', books: 'book', ebook: 'book', '书': 'book', '书籍': 'book', '图书': 'book', '读书': 'book',
	movie: 'screen', film: 'screen', tv: 'screen', teleplay: 'screen', series: 'screen', show: 'screen', anime: 'screen', documentary: 'screen',
	'影视': 'screen', '电影': 'screen', '剧集': 'screen', '电视剧': 'screen', '纪录片': 'screen', '动画': 'screen', '番剧': 'screen',
	music: 'music', album: 'music', song: 'music', podcast: 'music', episode: 'music',
	'音乐': 'music', '专辑': 'music', '单曲': 'music', '播客': 'music',
};

const FOLDER_WORDS: Record<string, MediaKind> = {
	'书': 'book', '书籍': 'book', '图书': 'book', '读书': 'book', book: 'book', books: 'book', reading: 'book',
	'影视': 'screen', '电影': 'screen', '剧集': 'screen', '电视剧': 'screen', movie: 'screen', movies: 'screen', film: 'screen', films: 'screen', tv: 'screen', shows: 'screen',
	'音乐': 'music', '专辑': 'music', '播客': 'music', music: 'music', album: 'music', albums: 'music', podcast: 'music', podcasts: 'music',
};

export function kindWord(v: unknown): MediaKind | null {
	for (const w of list(v)) {
		const k = TYPE_WORDS[w.toLowerCase().replace(/^#/, '').trim()];
		if (k) return k;
	}
	return null;
}

const WANT = ['want', 'wish', 'wishlist', 'todo', 'toread', 'towatch', 'tolisten', 'planned', 'plantoread', 'plantowatch', '想读', '想看', '想听', '待读', '待看', '待听', '未读', '未看', '未听'];
const DOING = ['doing', 'do', 'reading', 'watching', 'listening', 'inprogress', 'current', 'started', '在读', '在看', '在听', '正在读', '正在看', '正在听', '阅读中', '读到'];
const DONE = ['done', 'collect', 'read', 'watched', 'listened', 'finished', 'completed', 'complete', '读过', '看过', '听过', '读完', '看完', '听完', '已读', '已看', '已听', '完成', '已完成'];

export function statusWord(v: unknown): MediaStatus | null {
	const s = text(v).toLowerCase().replace(/[\s_-]/g, '');
	if (!s) return null;
	if (WANT.includes(s)) return 'want';
	if (DOING.includes(s)) return 'doing';
	if (DONE.includes(s)) return 'done';
	return null;
}

/** 各种日期写法统一成 YYYY-MM-DD；时间戳（秒或毫秒）按本地时区 */
export function mediaDate(v: unknown): string | undefined {
	if (typeof v === 'number' && Number.isFinite(v) && v > 1e8) {
		const d = new Date(v > 1e11 ? v : v * 1000);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	}
	const s = text(Array.isArray(v) ? v[v.length - 1] : v);
	const m = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(s);
	if (!m) return undefined;
	const mm = Number(m[2]), dd = Number(m[3]);
	if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return undefined;
	return `${m[1]}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

/** 评分统一成 0–5：「★★★★」数星，5 分制原样，10 分制减半，取整 */
export function mediaRating(v: unknown): number {
	const s = text(v);
	if (!s) return 0;
	const stars = (s.match(/★/g) ?? []).length;
	if (stars) return Math.min(5, stars);
	const n = Number.parseFloat(s);
	if (!Number.isFinite(n) || n <= 0) return 0;
	return Math.max(0, Math.min(5, Math.round(n > 5 ? n / 2 : n)));
}

const TITLE = ['title', '标题', '书名', '片名', '名称', 'name'];
const CREATOR = ['author', 'authors', '作者', 'director', 'directors', '导演', 'artist', 'artists', 'singer', 'singers', '音乐人', '歌手', '艺术家', 'host', '主播', 'creator', '创作者', 'podcast', '节目'];
const COVER = ['cover', '封面', 'image', 'poster', '海报', 'coverurl', 'cover_url', 'thumbnail', 'banner', 'img'];
const STATUS = ['status', '状态', 'mystate', 'readingstatus', '阅读状态', 'state'];
const RATING = ['rating', '评分', 'myrating', '我的评分', 'stars', '星级', 'rate'];
const START = ['start', '开始', '开始日期', 'startdate', 'started', 'startedat', 'readingdate', '开始阅读', '开始时间'];
const FINISH = ['finish', '完成', '完成日期', '读完', '看完', '听完', 'finished', 'finishdate', 'finisheddate', 'finishedat', 'enddate', 'end', 'completed', 'donedate', 'myratingdate', '标记日期'];
const REVIEW = ['review', '短评', '书评', '影评', '乐评', 'comment', 'mycomment', '感想', 'note', 'myreview'];
const EXCERPT = ['excerpt', 'excerpts', '划线', '摘录', '书摘', 'quote', 'quotes', 'highlights', 'highlight'];
const INTRO = ['description', '简介', 'summary', 'intro', 'desc', '内容简介', 'abstract'];
const YEAR = ['year', '年份', 'pubdate', 'published', 'datepublished', 'releasedate', 'release', '出版年', '上映日期', '发行时间'];
const URL_KEYS = ['url', 'source', 'link', 'doubanurl', 'douban_url', 'douban', 'weread', 'wereadurl', '链接', '来源'];
const ID_KEYS = ['bookid', 'isbn', 'doubanid', 'douban_id', 'doubanurl', 'douban_url'];

/** 文件夹规范化：去掉首尾斜杠；空串表示不按文件夹识别 */
export function cleanMediaFolder(v: unknown): string {
	return typeof v === 'string' ? v.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
}

function inFolder(path: string, folder: string): boolean {
	return !!folder && (path === folder || path.startsWith(folder + '/'));
}

function folderKind(path: string, folder: string): MediaKind | null {
	const rest = folder && inFolder(path, folder) ? path.slice(folder.length + 1) : path;
	const parts = rest.split('/').slice(0, -1);
	for (const part of parts) {
		const k = FOLDER_WORDS[part.toLowerCase()];
		if (k) return k;
	}
	return null;
}

/**
 * 一篇笔记是不是书影音：在书影音文件夹里，或属性 type 是作品类别，或带微信读书 / 豆瓣的编号。
 * 不是就返回 null。tags 里的类别词只在前两条成立时用来分书、影视、音乐。
 */
export function parseMedia(path: string, fm: Record<string, unknown> | undefined, folder: string): MediaItem | null {
	const meta = fm ?? {};
	const inside = inFolder(path, folder);
	const typed = kindWord(pick(meta, ['type', '类型', 'category', '类别', 'mediatype'])?.value);
	const ids = pick(meta, ID_KEYS);
	if (!inside && !typed && !ids) return null;
	const isBookId = !!pick(meta, ['bookid', 'isbn']);
	const doubanUrl = text(pick(meta, ['doubanurl', 'douban_url', 'url'])?.value);
	const urlKind: MediaKind | null = /book\.douban|weread\.qq/.test(doubanUrl) ? 'book'
		: /movie\.douban/.test(doubanUrl) ? 'screen'
			: /music\.douban|xiaoyuzhoufm/.test(doubanUrl) ? 'music' : null;
	const kind = typed ?? (isBookId ? 'book' : null) ?? urlKind ?? folderKind(path, folder) ?? kindWord(meta.tags) ?? 'book';
	const basename = path.split('/').pop()!.replace(/\.md$/i, '');
	const statusHit = pick(meta, STATUS);
	const ratingHit = pick(meta, RATING);
	const startHit = pick(meta, START);
	const finishHit = pick(meta, FINISH);
	const reviewHit = pick(meta, REVIEW);
	const year = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(text(pick(meta, YEAR)?.value))?.[1];
	const start = mediaDate(startHit?.value);
	const finish = mediaDate(finishHit?.value);
	const status = statusWord(statusHit?.value) ?? (finish ? 'done' : start ? 'doing' : 'want');
	const keyOf = (hit: { key: string } | null) => hit?.key;
	const keys: MediaKeys = {};
	if (keyOf(statusHit)) keys.status = keyOf(statusHit);
	if (keyOf(ratingHit)) keys.rating = keyOf(ratingHit);
	if (keyOf(startHit)) keys.start = keyOf(startHit);
	if (keyOf(finishHit)) keys.finish = keyOf(finishHit);
	if (keyOf(reviewHit)) keys.review = keyOf(reviewHit);
	return {
		path, basename, kind, status,
		title: text(pick(meta, TITLE)?.value) || basename,
		aliases: list(pick(meta, ['aliases', 'alias', '别名'])?.value),
		creator: text(pick(meta, CREATOR)?.value),
		...(year ? { year } : {}),
		cover: cleanCover(pick(meta, COVER)?.value),
		rating: mediaRating(ratingHit?.value),
		...(start ? { start } : {}),
		...(finish ? { finish } : {}),
		review: text(reviewHit?.value),
		excerpt: list(pick(meta, EXCERPT)?.value),
		intro: text(pick(meta, INTRO)?.value),
		url: text(pick(meta, URL_KEYS)?.value),
		keys,
	};
}

/** 新写一个属性时用的键：已有就沿用；否则中文库写中文键，英文库写英文键 */
export function mediaKey(item: MediaItem, field: keyof MediaKeys, lang: 'zh' | 'en'): string {
	const own = item.keys[field];
	if (own) return own;
	const zh = { status: '状态', rating: '评分', start: '开始日期', finish: '完成日期', review: '短评' } as const;
	const en = { status: 'status', rating: 'rating', start: 'start', finish: 'finish', review: 'review' } as const;
	return (lang === 'zh' ? zh : en)[field];
}

/** 写回状态时用的词：沿用原来那套（英文、豆瓣 wish/do/collect 或中文） */
export function statusValue(kind: MediaKind, status: MediaStatus, previous: unknown): string {
	const prev = text(previous).toLowerCase();
	if (['wish', 'do', 'collect'].includes(prev)) return { want: 'wish', doing: 'do', done: 'collect' }[status];
	if (/^[a-z]/.test(prev)) return status;
	return mediaStatusLabel(kind, status);
}

/** 「在读 / 读过 / 想读」这套词，按作品类别换动词 */
export function mediaStatusLabel(kind: MediaKind, status: MediaStatus): string {
	const verb = kind === 'book' ? '读' : kind === 'screen' ? '看' : '听';
	return status === 'want' ? `想${verb}` : status === 'doing' ? `在${verb}` : `${verb}过`;
}

/** 'YYYY-MM-DD' → 'MM.DD' */
export function mmdd(ymd: string | undefined): string {
	return ymd && /^\d{4}-\d{2}-\d{2}$/.test(ymd) ? `${ymd.slice(5, 7)}.${ymd.slice(8, 10)}` : '';
}

/** 旁注顶行显示的日期：读过显示完成日，在读显示开始日，想读不显示 */
export function mediaStamp(item: MediaItem): string | undefined {
	return item.status === 'done' ? item.finish : item.status === 'doing' ? item.start : undefined;
}

// ---------- 日记里的提及 ----------

const WIKI_RE = /\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const QUOTE_RE = /《([^《》\n]{1,80})》/g;

/** 把名字（文件名、标题、别名）映射到作品；同名 key 落到多部作品时，书名号不认（有歧义），双链仍认路径 */
export interface MediaLookup {
	links: Map<string, MediaItem>;
	quotes: Map<string, MediaItem>;
}

const key = (s: string) => s.trim().toLowerCase();

export function mediaLookup(items: readonly MediaItem[]): MediaLookup {
	const links = new Map<string, MediaItem>();
	const quoteHits = new Map<string, MediaItem[]>();
	for (const item of items) {
		links.set(key(item.path.replace(/\.md$/i, '')), item);
		for (const name of [item.basename, item.title, ...item.aliases]) {
			const k = key(name);
			if (!k) continue;
			if (!links.has(k)) links.set(k, item);
			const arr = quoteHits.get(k) ?? [];
			if (!arr.includes(item)) arr.push(item);
			quoteHits.set(k, arr);
		}
	}
	const quotes = new Map<string, MediaItem>();
	for (const [k, arr] of quoteHits) if (arr.length === 1) quotes.set(k, arr[0]!);
	return { links, quotes };
}

/** 一段文字提到了哪些作品（按出现顺序去重） */
export function mediaMentions(textValue: string, lookup: MediaLookup): MediaItem[] {
	const out: MediaItem[] = [];
	const add = (item: MediaItem | undefined) => { if (item && !out.includes(item)) out.push(item); };
	for (const m of textValue.matchAll(WIKI_RE)) {
		const target = key(m[1]!.replace(/\.md$/i, ''));
		add(lookup.links.get(target) ?? lookup.links.get(target.split('/').pop()!));
	}
	for (const m of textValue.matchAll(QUOTE_RE)) add(lookup.quotes.get(key(m[1]!)));
	return out;
}

/** 写进日记的那句：没提到这部作品就在末尾补一个双链 */
export function mediaNoteText(input: string, item: MediaItem, linktext?: string): string {
	const body = input.replace(/\s*\n+\s*/g, ' ').trim();
	if (!body) return '';
	// 只认已经写了的双链；书名号不算（快速笔记一律带上作品双链）
	const lookup = { ...mediaLookup([item]), quotes: new Map<string, MediaItem>() };
	if (mediaMentions(body, lookup).includes(item)) return body;
	const target = linktext ?? item.basename;
	const link = target === item.title || target === item.basename ? `[[${target}]]` : `[[${target}|${item.title}]]`;
	return `${body} ${link}`;
}

/** 双链、书名号在记录流里显示成书名本身 */
export function plainMention(textValue: string): string {
	return textValue
		.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
		.replace(/\[\[([^\]]+)\]\]/g, (_, target: string) => `《${target.split('/').pop()!.replace(/#.*$/, '')}》`)
		.trim();
}

/** 按日期倒序分组；同一天里日程、待办、快速笔记按钟点排 */
export function groupEntries(entries: readonly MediaEntry[]): { date: string; entries: MediaEntry[] }[] {
	const byDate = new Map<string, MediaEntry[]>();
	for (const e of entries) {
		const arr = byDate.get(e.date) ?? [];
		arr.push(e);
		byDate.set(e.date, arr);
	}
	return [...byDate.entries()]
		.sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
		.map(([date, list]) => ({ date, entries: list.sort((a, b) => (a.time || '99') < (b.time || '99') ? -1 : (a.time || '99') > (b.time || '99') ? 1 : a.line - b.line) }));
}

// ---------- 列表、排序、统计 ----------

/** 书架上的顺序：在读 → 读过（新完成的在前）→ 想读；同组按最近提到、再按标题 */
export function sortMedia(items: readonly MediaItem[], lastMention: (item: MediaItem) => string = () => ''): MediaItem[] {
	const rank: Record<MediaStatus, number> = { doing: 0, done: 1, want: 2 };
	const recent = (i: MediaItem) => [lastMention(i), i.finish ?? '', i.start ?? ''].sort().pop() ?? '';
	return [...items].sort((a, b) => rank[a.status] - rank[b.status]
		|| (recent(a) < recent(b) ? 1 : recent(a) > recent(b) ? -1 : 0)
		|| a.title.localeCompare(b.title));
}

/** 联想排序：在读在前，最近在日记里提过的在前 */
export function suggestOrder(items: readonly MediaItem[], query: string, lastMention: (item: MediaItem) => string): MediaItem[] {
	const q = key(query);
	const hits = items.filter((i) => !q || [i.title, i.basename, ...i.aliases].some((n) => key(n).includes(q)));
	return [...hits].sort((a, b) => Number(b.status === 'doing') - Number(a.status === 'doing')
		|| (lastMention(a) < lastMention(b) ? 1 : lastMention(a) > lastMention(b) ? -1 : 0)
		|| Number(key(b.title).startsWith(q)) - Number(key(a.title).startsWith(q))
		|| a.title.localeCompare(b.title));
}

export interface HeatCell { date: string; x: number; y: number; level: 0 | 1 | 2 | 3 | 4; count: number; finish: boolean; future: boolean }

/** 一年的热力格：按周排列（周一在上），记录条数按非零日的四分位分 4 档，完成日单独标出 */
export function yearHeat(year: number, counts: ReadonlyMap<string, number>, finishes: ReadonlySet<string>, today: string, firstDay: 0 | 1 = 1): HeatCell[] {
	const values = [...counts.entries()].filter(([d, n]) => d.startsWith(`${year}-`) && n > 0).map(([, n]) => n).sort((a, b) => a - b);
	const q = (p: number) => values.length ? values[Math.min(values.length - 1, Math.floor(p * values.length))]! : 0;
	const cuts = [q(.25), q(.5), q(.75)];
	const level = (n: number): HeatCell['level'] => (n <= 0 ? 0 : n <= cuts[0]! ? 1 : n <= cuts[1]! ? 2 : n <= cuts[2]! ? 3 : 4);
	const first = new Date(year, 0, 1);
	const offset = (first.getDay() - firstDay + 7) % 7;
	const cells: HeatCell[] = [];
	for (let d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
		const ymd = `${year}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
		const index = Math.round((d.getTime() - first.getTime()) / 86_400_000) + offset;
		const count = counts.get(ymd) ?? 0;
		cells.push({ date: ymd, x: Math.floor(index / 7), y: index % 7, level: level(count), count, finish: finishes.has(ymd), future: ymd > today });
	}
	return cells;
}

/** 阅读跨度：从开始到完成（还在读就到今天），每天的记录条数；没有开始日期时用第一次记录 */
export function mediaSpan(item: MediaItem, entries: readonly MediaEntry[], today: string): { from: string; to: string; days: { date: string; count: number }[] } | null {
	const dates = entries.map((e) => e.date).sort();
	const from = item.start ?? dates[0];
	const to = item.finish ?? (item.status === 'doing' ? today : dates[dates.length - 1]);
	if (!from || !to || to < from) return null;
	const counts = new Map<string, number>();
	for (const d of dates) counts.set(d, (counts.get(d) ?? 0) + 1);
	const days: { date: string; count: number }[] = [];
	const [y, m, d] = from.split('-').map(Number) as [number, number, number];
	for (let cur = new Date(y, m - 1, d), i = 0; i < 400; cur.setDate(cur.getDate() + 1), i++) {
		const ymd = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
		if (ymd > to) break;
		days.push({ date: ymd, count: counts.get(ymd) ?? 0 });
	}
	return { from, to, days };
}

/** 外链封面的缓存文件名：地址的 FNV-1a 64 位摘要 + 扩展名（同一地址永远同名） */
export function coverCacheName(url: string, contentType = ''): string {
	let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
	for (let i = 0; i < url.length; i++) {
		const c = url.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
		h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
	}
	const hash = h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
	const fromType = /png/.test(contentType) ? 'png' : /webp/.test(contentType) ? 'webp' : /gif/.test(contentType) ? 'gif' : /jpe?g/.test(contentType) ? 'jpg' : '';
	const fromUrl = /\.(png|jpe?g|webp|gif)(?:$|[?#])/i.exec(url)?.[1]?.toLowerCase().replace('jpeg', 'jpg') ?? '';
	return `${hash}.${fromType || fromUrl || 'jpg'}`;
}

/** 防盗链图床要带来源页：豆瓣按书、影、音分站，其余用图片自己的站点 */
export function coverReferer(url: string, kind: MediaKind): string | undefined {
	let host = '';
	try { host = new URL(url).hostname; } catch { return undefined; }
	if (/(^|\.)doubanio\.com$|(^|\.)douban\.com$/.test(host)) {
		return kind === 'book' ? 'https://book.douban.com/' : kind === 'screen' ? 'https://movie.douban.com/' : 'https://music.douban.com/';
	}
	if (/(^|\.)weread\.qq\.com$|(^|\.)qpic\.cn$/.test(host)) return 'https://weread.qq.com/';
	if (/xiaoyuzhoufm\.com$|xyzcdn\.net$/.test(host)) return 'https://www.xiaoyuzhoufm.com/';
	return undefined;
}

export function isRemoteCover(cover: string): boolean {
	return /^https?:\/\//i.test(cover);
}

export function hasMediaFields(fm: Record<string, unknown> | undefined): boolean {
	if (!fm) return false;
	return !!kindWord(pick(fm, ['type', '类型', 'category', '类别', 'mediatype'])?.value) || !!pick(fm, ID_KEYS) || owns(fm, 'bookId');
}
