// 采集书影音（Item 189）：认链接、解析公开的搜索结果和详情、生成作品笔记。全是纯函数，联网在 src/data/media-capture.ts。
// 豆瓣电影的网页详情常被验证页挡住，所以详情先认手机网页用的公开 JSON，再认网页里的 JSON-LD / OpenGraph。
import { mediaNoteNames } from '../i18n';
import { mediaStatusLabel, type MediaItem, type MediaKind, type MediaStatus } from './media';

export type CaptureKind = MediaKind | 'all';
export type CaptureType = 'book' | 'movie' | 'music' | 'podcast';

export interface MediaCandidate {
	/** 去重和选中用：来源 + 编号 */
	key: string;
	source: 'douban' | 'xiaoyuzhou' | 'apple' | 'manual';
	id: string;
	kind: MediaKind;
	type: CaptureType;
	title: string;
	/** 作者、导演、音乐人或主播 */
	creators: string[];
	/** 主演、嘉宾（影视） */
	cast: string[];
	year: string;
	/** 来源网站的评分；和自己打的星分开存 */
	score: string;
	cover: string;
	intro: string;
	url: string;
	/** 已经是完整资料，不用再取详情 */
	complete: boolean;
}

export interface MediaLink { source: 'douban' | 'xiaoyuzhou'; kind: MediaKind; id: string; url: string; page: 'subject' | 'episode' | 'podcast' }

const HOSTS: Record<MediaKind, string> = { book: 'book', screen: 'movie', music: 'music' };
const TYPES: Record<MediaKind, CaptureType> = { book: 'book', screen: 'movie', music: 'music' };
const PATH_KINDS: Record<string, MediaKind> = { book: 'book', movie: 'screen', tv: 'screen', music: 'music' };

export function doubanUrl(kind: MediaKind, id: string): string {
	return `https://${HOSTS[kind]}.douban.com/subject/${id}/`;
}

// ---------- 基础解析 ----------

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Json => (isObject(v) ? v : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

export function parseJson(raw: string): unknown {
	try { return JSON.parse(raw) as unknown; } catch { return null; }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', mdash: '—', ndash: '–', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’' };

function decode(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
		if (body[0] !== '#') return ENTITIES[body.toLowerCase()] ?? whole;
		const code = /^#x/i.test(body) ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
	});
}

/** HTML 或纯文字 → 干净的段落：去标签、还原实体、去掉段首空格和空行 */
export function cleanText(html: string): string {
	const plain = html
		.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, '')
		.replace(/<br\s*\/?>|<\/(?:p|div|li|h\d)>/gi, '\n')
		.replace(/<\/?[a-z][^>]*>/gi, '');
	return decode(plain).replace(/\r/g, '').split('\n').map((line) => line.replace(/[\s\u3000\u200b]+/g, ' ').trim()).filter(Boolean).join('\n');
}

const inline = (html: string) => cleanText(html).replace(/\n/g, ' ');
const yearOf = (v: unknown) => /(?:1[5-9]|20)\d{2}/.exec(arr(v).length ? arr(v).map(str).join(' ') : str(v))?.[0] ?? '';

/** 名单：字符串或 { name } 都认，去重 */
function names(v: unknown): string[] {
	const all = (Array.isArray(v) ? v : [v]).map((x) => inline(isObject(x) ? str(x.name) : str(x))).filter(Boolean);
	return [...new Set(all)];
}

/** 来源自己的占位图不算封面 */
function realCover(url: string): string {
	const clean = decode(url.trim()).replace(/^\/\//, 'https://').replace(/^http:/, 'https:');
	return !/^https:\/\//.test(clean) || /default|\/pics\/|\/cuphead\//.test(clean) ? '' : clean;
}

/** 从清楚到普通的封面地址，下载时依次试 */
export function coverCandidates(url: string): string[] {
	if (!url) return [];
	const large = url
		.replace(/\/view\/photo\/s(?:_ratio_poster)?\/public\//, '/view/photo/m_ratio_poster/public/')
		.replace(/\/view\/subject\/[sm]\/public\//, '/view/subject/l/public/')
		.replace(/\/\d+x\d+(bb|cc)(?:-\d+)?\.(jpg|png|webp)$/, '/600x600$1.$2');
	return [...new Set([large, url])];
}

function candidate(base: Pick<MediaCandidate, 'source' | 'id' | 'kind' | 'title'> & Partial<MediaCandidate>): MediaCandidate {
	return {
		key: `${base.source}:${base.kind}:${base.id}`, type: TYPES[base.kind],
		creators: [], cast: [], year: '', score: '', cover: '', intro: '', url: '', complete: false, ...base,
	};
}

// ---------- 链接 ----------

/** 文字里的第一个网址（手机「分享」复制出来的常带一句话） */
export function firstUrl(input: string): string {
	return /https?:\/\/[^\s<>"'，。）】》]+/i.exec(input)?.[0] ?? (/^(?:[a-z]+\.)?(?:douban|xiaoyuzhoufm)\.com\/\S+/i.test(input.trim()) ? `https://${input.trim()}` : '');
}

export function parseMediaLink(input: string, depth = 0): MediaLink | null {
	const raw = firstUrl(input);
	if (!raw) return null;
	let url: URL;
	try { url = new URL(raw); } catch { return null; }
	const host = url.hostname.toLowerCase();
	if (/(^|\.)xiaoyuzhoufm\.com$/.test(host)) {
		const m = /^\/(episode|podcast)\/([0-9a-z]+)/i.exec(url.pathname);
		if (!m) return null;
		const page = m[1]!.toLowerCase() as 'episode' | 'podcast';
		return { source: 'xiaoyuzhou', kind: 'music', id: m[2]!, page, url: `https://www.xiaoyuzhoufm.com/${page}/${m[2]}` };
	}
	if (!/(^|\.)douban\.com$/.test(host)) return null;
	const link = (kind: MediaKind, id: string): MediaLink => ({ source: 'douban', kind, id, page: 'subject', url: doubanUrl(kind, id) });
	const site = /^(book|movie|music)\.douban\.com$/.exec(host);
	const onSite = /^\/subject\/(\d+)/.exec(url.pathname);
	if (site && onSite) return link(PATH_KINDS[site[1]!]!, onSite[1]!);
	const mobile = /\/(book|movie|tv|music)\/(?:subject\/)?(\d+)/.exec(url.pathname) ?? /\/(book|movie|tv|music)\/(?:subject\/)?(\d+)/.exec(url.searchParams.get('uri') ?? '');
	if (mobile) return link(PATH_KINDS[mobile[1]!]!, mobile[2]!);
	const inner = url.searchParams.get('url');
	return inner && depth < 2 ? parseMediaLink(inner, depth + 1) : null;
}

// ---------- 搜索结果 ----------

/** 豆瓣三站的搜索建议（JSON 数组）；不是数组（被限制）返回 null */
export function parseDoubanSuggest(raw: string, kind: MediaKind): MediaCandidate[] | null {
	const data = parseJson(raw);
	if (!Array.isArray(data)) return null;
	return data.flatMap((row) => {
		const r = obj(row), id = str(r.id) || /subject\/(\d+)/.exec(str(r.url))?.[1] || '', title = inline(str(r.title));
		// 读书建议里还会混进作者页
		if (!/^\d+$/.test(id) || !title || !/\/subject\//.test(str(r.url))) return [];
		return [candidate({ source: 'douban', id, kind, title, creators: names(r.author_name ?? r.artist ?? r.performer), year: yearOf(r.year),
			cover: realCover(str(r.img) || str(r.pic)), url: doubanUrl(kind, id) })];
	});
}

/** 豆瓣网页搜索（www.douban.com/search?cat=…） */
export function parseDoubanSearch(html: string): MediaCandidate[] {
	return html.split(/<div class="result">/).slice(1).flatMap((block) => {
		const anchor = /<h3>[\s\S]*?<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
		const link = anchor && parseMediaLink(decode(anchor[1]!));
		const title = anchor ? inline(anchor[2]!) : '';
		if (!link || link.source !== 'douban' || !title) return [];
		// 去掉开头「原名:某某」这种带标签的一段
		const parts = inline(/class="subject-cast">([\s\S]*?)<\/span>/.exec(block)?.[1] ?? '').split(' / ').map((s) => s.trim())
			.filter((s) => s && !/^[^\s:：]{2}[:：]/.test(s));
		const year = /^\d{4}$/.test(parts[parts.length - 1] ?? '') ? parts.pop()! : '';
		// 书：作者 / 出版社；音乐：音乐人 / 流派；影视：导演 / 主演
		return [candidate({ source: 'douban', id: link.id, kind: link.kind, title, year, creators: parts.slice(0, 1), cast: link.kind === 'screen' ? parts.slice(1) : [],
			score: str(/class="rating_nums">([\d.]+)</.exec(block)?.[1]), cover: realCover(/<img[^>]*src="([^"]+)"/.exec(block)?.[1] ?? ''),
			intro: inline(/<p>([\s\S]*?)<\/p>/.exec(block)?.[1] ?? ''), url: link.url })];
	});
}

/** 豆瓣手机搜索页：一次带回书、影视、音乐 */
export function parseDoubanMobile(html: string): MediaCandidate[] {
	return [...html.matchAll(/<a href="\/(book|movie|music)\/subject\/(\d+)\/?[^"]*">([\s\S]*?)<\/a>/g)].flatMap((m) => {
		const kind = PATH_KINDS[m[1]!]!, title = inline(/class="subject-title">([\s\S]*?)<\/span>/.exec(m[3]!)?.[1] ?? '');
		if (!title) return [];
		return [candidate({ source: 'douban', id: m[2]!, kind, title, url: doubanUrl(kind, m[2]!), cover: realCover(/<img[^>]*src="([^"]+)"/.exec(m[3]!)?.[1] ?? ''),
			score: /<span>\s*(\d(?:\.\d)?|10(?:\.0)?)\s*<\/span>/.exec(m[3]!)?.[1] ?? '' })];
	});
}

/** Apple 公开搜索：播客、专辑、电子书、电影 */
export function parseApple(raw: string): MediaCandidate[] | null {
	const data = parseJson(raw);
	if (!isObject(data) || !Array.isArray(data.results)) return null;
	return data.results.flatMap((row) => {
		const r = obj(row), what = str(r.kind) || str(r.collectionType).toLowerCase();
		const kind: MediaKind | null = what === 'ebook' ? 'book' : what === 'feature-movie' ? 'screen' : what === 'podcast' || what === 'album' ? 'music' : null;
		const id = str(r.collectionId) || str(r.trackId), title = inline(str(r.trackName) || str(r.collectionName));
		if (!kind || !id || !title) return [];
		return [candidate({ source: 'apple', id, kind, type: what === 'podcast' ? 'podcast' : TYPES[kind], title, creators: names(r.artistName),
			// 播客的日期是最近一集的，不是播客的年份
			year: what === 'podcast' ? '' : yearOf(r.releaseDate), cover: realCover(str(r.artworkUrl600) || str(r.artworkUrl100)),
			intro: cleanText(str(r.description) || str(r.longDescription)), url: (str(r.trackViewUrl) || str(r.collectionViewUrl)).replace(/[?&]uo=\d+$/, ''), complete: true })];
	});
}

const fold = (s: string) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/** 播客搜索只按音近、词近排，和关键词对不上的不要 */
export function relevant(item: MediaCandidate, query: string): boolean {
	const q = fold(query);
	return !!q && [item.title, ...item.creators].some((s) => { const n = fold(s); return n.includes(q) || (n.length > 1 && q.includes(n)); });
}

/** 合并各来源：同一条目只留一条（空字段互补），书名对得上的在前 */
export function mergeCandidates(groups: readonly (readonly MediaCandidate[])[], query: string, limit = 20): MediaCandidate[] {
	const seen = new Map<string, MediaCandidate>();
	for (const item of groups.flat()) {
		const old = seen.get(item.key);
		seen.set(item.key, old ? fill(old, item) : item);
	}
	const q = fold(query);
	const rank = (c: MediaCandidate) => { const n = fold(c.title); return n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 3; };
	return [...seen.values()].map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).slice(0, limit).map(({ c }) => c);
}

/** 用 extra 补上 base 的空字段 */
export function fill(base: MediaCandidate, extra: MediaCandidate): MediaCandidate {
	return {
		...base,
		creators: base.creators.length ? base.creators : extra.creators, cast: base.cast.length ? base.cast : extra.cast,
		year: base.year || extra.year, score: base.score || extra.score, cover: base.cover || extra.cover, intro: base.intro || extra.intro,
		url: base.url || extra.url, complete: base.complete || extra.complete,
	};
}

// ---------- 详情 ----------

/** 豆瓣手机网页用的公开 JSON（书、影视、音乐同一套字段） */
export function parseDoubanDetail(raw: string, kind: MediaKind, id: string): MediaCandidate | null {
	const d = obj(parseJson(raw)), title = inline(str(d.title));
	if (!title || str(d.id) !== id) return null;
	const pic = obj(d.pic), score = Number(obj(d.rating).value);
	return candidate({ source: 'douban', id, kind, title, url: doubanUrl(kind, id), complete: true,
		creators: names(kind === 'book' ? d.author : kind === 'screen' ? d.directors : d.singer), cast: kind === 'screen' ? names(d.actors) : [],
		year: yearOf(d.year) || yearOf(d.pubdate), score: score > 0 ? String(score) : '',
		cover: realCover(str(d.cover_url)) || realCover(str(pic.large) || str(pic.normal)), intro: cleanText(str(d.intro)) });
}

function metaTag(html: string, name: string): string {
	for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
		if (!new RegExp(`(?:property|name)=["']${name}["']`, 'i').test(tag)) continue;
		const value = /\bcontent="([^"]*)"/i.exec(tag)?.[1] ?? /\bcontent='([^']*)'/i.exec(tag)?.[1];
		if (value) return decode(value).trim();
	}
	return '';
}

function jsonLd(html: string): Json {
	for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
		// 豆瓣的简介里会带没转义的换行
		const data = parseJson(m[1]!.trim()) ?? parseJson(m[1]!.replace(/[\r\n\t]+/g, ' ').trim());
		if (isObject(data)) return data;
	}
	return {};
}

/** 豆瓣网页详情：JSON-LD → OpenGraph → 页面信息栏 */
export function parseDoubanPage(html: string, kind: MediaKind, id: string): MediaCandidate | null {
	const ld = jsonLd(html);
	const title = metaTag(html, 'og:title') || inline(str(ld.name)) || inline(/property="v:itemreviewed">([\s\S]*?)</.exec(html)?.[1] ?? '');
	if (!title || !/\bsubject\/\d+/.test(html)) return null;
	const info = /<div id="info"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
	const links = (part: string) => names([...part.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1]!));
	// 信息栏第一个链接是作者 / 表演者；日期是标签后面单独的「1991-6」
	const directors = names([...html.matchAll(/rel="v:directedBy"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1]!));
	const released = /property="v:initialReleaseDate"[^>]*content="([^"]+)"/.exec(html)?.[1] ?? /<\/span>(?:\s|&nbsp;)*(\d{4})(?:-\d{1,2}){0,2}\s*<br/.exec(info)?.[1] ?? '';
	const report = html.slice(Math.max(0, html.indexOf('id="link-report"')));
	const full = /class="all hidden"[^>]*>([\s\S]*?)<\/span>/.exec(report)?.[1] ?? /class="intro">([\s\S]*?)<\/div>/.exec(report)?.[1] ?? /property="v:summary"[^>]*>([\s\S]*?)<\/span>/.exec(report)?.[1] ?? '';
	const ldCreators = names(kind === 'screen' ? ld.director : ld.author ?? ld.byArtist);
	return candidate({ source: 'douban', id, kind, title, url: doubanUrl(kind, id), complete: true,
		creators: ldCreators.length ? ldCreators : kind === 'screen' ? directors : links(info).slice(0, 1),
		cast: kind === 'screen' ? names(ld.actor) : [],
		year: yearOf(ld.datePublished) || yearOf(released),
		score: /property="v:average"[^>]*>\s*([\d.]+)/.exec(html)?.[1] ?? '',
		cover: realCover(metaTag(html, 'og:image')) || realCover(str(ld.image)),
		intro: cleanText(full) || cleanText(metaTag(html, 'og:description')) });
}

/** 小宇宙单集、播客页：先认页面自带的数据，再认 JSON-LD / OpenGraph */
export function parseXiaoyuzhou(html: string, link: MediaLink): MediaCandidate | null {
	const next = obj(obj(obj(parseJson(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '')).props).pageProps);
	const episode = obj(next.episode), podcast = link.page === 'episode' ? obj(episode.podcast) : obj(next.podcast);
	const main = link.page === 'episode' ? episode : podcast, ld = jsonLd(html);
	const title = inline(str(main.title) || metaTag(html, 'og:title') || str(ld.name));
	if (!title) return null;
	const creator = link.page === 'episode' ? str(podcast.title) || str(obj(ld.partOfSeries).name) : str(podcast.author) || names(ld.author).join(' / ');
	return candidate({ source: 'xiaoyuzhou', id: link.id, kind: 'music', type: 'podcast', title, creators: names(creator), url: link.url, complete: true,
		year: link.page === 'episode' ? yearOf(main.pubDate ?? ld.datePublished) : '',
		cover: realCover(str(obj(main.image).picUrl) || str(obj(podcast.image).picUrl) || metaTag(html, 'og:image')),
		intro: cleanText(str(main.description) || str(ld.description) || metaTag(html, 'og:description')) });
}

// ---------- 笔记 ----------

export function manualCandidate(title: string, kind: MediaKind): MediaCandidate {
	return candidate({ source: 'manual', id: 'manual', kind, title: title.replace(/\s+/g, ' ').trim(), complete: true });
}

/** 能当文件名、也能被双链指到的名字；太长截到 80 字 */
export function mediaFileName(title: string): string {
	const clean = [...title].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join('')
		.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
	const short = [...clean].slice(0, 80).join('').replace(/[. ]+$/, '').trim();
	// Windows 的保留设备名不能当文件名
	return /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(short) ? `${short}_` : short;
}

/** 分类子文件夹：已有哪个就用哪个，都没有按当前语言建 */
export function mediaSubfolder(root: string, kind: MediaKind, lang: 'zh' | 'en', exists: (path: string) => boolean): string {
	const other = lang === 'zh' ? 'en' : 'zh';
	const path = (l: 'zh' | 'en') => `${root}/${mediaNoteNames[l].folders[kind]}`;
	return !exists(path(lang)) && exists(path(other)) ? path(other) : path(lang);
}

/** 库里已有的同一部作品：先比网址，再比同分类同名 */
export function findExisting(items: readonly MediaItem[], target: Pick<MediaCandidate, 'kind' | 'title' | 'url'>): MediaItem | undefined {
	const id = (url: string) => { const l = parseMediaLink(url); return l ? `${l.source}:${l.kind}:${l.id}` : url.trim(); };
	const same = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
	const url = target.url && id(target.url), title = same(target.title);
	return (url ? items.find((i) => i.url && id(i.url) === url) : undefined)
		?? items.find((i) => i.kind === target.kind && [i.title, i.basename, ...i.aliases].some((n) => same(n) === title));
}

/** 作品笔记：属性名和 src/domain/media.ts 的识别规则一致。JSON 字符串就是合法的 YAML 双引号字符串 */
export function captureNote(item: MediaCandidate, opts: { status: MediaStatus; rating: number; cover: string; today: string; lang: 'zh' | 'en' }): string {
	const name = mediaNoteNames[opts.lang], q = (v: string) => (v ? JSON.stringify(v) : '');
	const local = !!opts.cover && !/^https?:/.test(opts.cover);
	const intro = item.intro.length > 4000 ? `${item.intro.slice(0, 4000)}…` : item.intro;
	// 综艺常没有导演，创作者写主演的前几位
	const guests = item.type === 'movie' && !item.creators.length;
	const creatorKey = guests ? name.creator : { book: name.author, movie: name.director, music: name.artist, podcast: name.host }[item.type];
	const rows: [key: string, value: string, optional?: boolean][] = [
		['type', item.type],
		['title', q(item.title)],
		[creatorKey, q((guests ? item.cast.slice(0, 5) : item.creators).join(' / '))],
		[name.cast, guests ? '' : q(item.cast.slice(0, 10).join(' / ')), true],
		[name.year, item.year, true],
		[name.cover, q(local ? `[[${opts.cover}]]` : opts.cover)],
		[name.status, opts.lang === 'zh' ? q(mediaStatusLabel(item.kind, opts.status)) : opts.status],
		[name.rating, opts.rating ? String(opts.rating) : ''],
		[name.score, item.score, true],
		[name.start, opts.status === 'doing' ? opts.today : ''],
		[name.finish, opts.status === 'done' ? opts.today : ''],
		[name.review, ''],
		[name.intro, q(intro.replace(/\n/g, ' '))],
		['url', q(item.url)],
		['created', opts.today],
	];
	const front = rows.filter(([, value, optional]) => value || !optional).map(([key, value]) => (value ? `${key}: ${value}` : `${key}:`));
	const body = [
		...(opts.cover ? [local ? `![[${opts.cover}]]` : `![](${opts.cover})`, ''] : []),
		...(intro ? [...intro.split('\n').map((line) => `> ${line}`), ''] : []),
		`## ${name.highlights}`, '',
	];
	return ['---', ...front, '---', '', ...body].join('\n');
}
