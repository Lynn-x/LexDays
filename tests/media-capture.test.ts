// 采集书影音：链接识别、按公开接口结构编写的虚构响应解析、笔记生成、建笔记和封面落盘。
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const { requestUrl } = vi.hoisted(() => ({ requestUrl: vi.fn() }));
vi.mock('obsidian', async () => ({ ...await import('./support/obsidian'), requestUrl }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { MediaLibrary } from '../src/data/media';
import { addMedia, resolveLink, searchMedia } from '../src/data/media-capture';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { parseMedia } from '../src/domain/media';
import {
	captureNote, cleanText, coverCandidates, findExisting, manualCandidate, mediaFileName, mediaSubfolder, parseApple, parseDoubanDetail,
	parseDoubanMobile, parseDoubanPage, parseDoubanSearch, parseDoubanSuggest, parseMediaLink, parseXiaoyuzhou, relevant,
} from '../src/domain/media-capture';
import { initialSettings } from '../src/settings/defaults';
import { parseYaml, vaultHarness } from './support/obsidian';

const TODAY = '2026-12-21';
const SUGGEST_SHOW = String.raw`[{"title":"纸桥听雨","img":"https://img3.doubanio.com\/view\/photo\/s_ratio_poster\/public\/p9909000001.jpg","sub_title":"纸桥听雨","year":"2026","episode":"12","url":"https:\/\/movie.douban.com\/subject\/90900001\/?suggest=%E7%BA%B8","id":"90900001","type":"movie"}]`;
const SUGGEST_BOOK = String.raw`[{"url":"https:\/\/book.douban.com\/subject\/90900003\/","pic":"https://img2.doubanio.com\/view\/subject\/s\/public\/s9909000002.jpg","title":"松果港图鉴","year":"2013","author_name":"岑芽青","id":"90900003","type":"b"},{"url":"https:\/\/book.douban.com\/subject\/90900004\/","pic":"https://img3.doubanio.com\/view\/subject\/s\/public\/s9909000003.jpg","title":"松果港图鉴 第三卷","year":"2013","author_name":"岑芽青","id":"90900004","type":"b"}]`;
const DETAIL_SHOW = JSON.stringify({ id: '90900001', title: '纸桥听雨', type: 'tv', actors: [{ name: '喻竹遥' }, { name: '章溪鹭' }], directors: [{ name: '云墨帆' }],
	cover_url: 'https://img3.doubanio.com/view/photo/m_ratio_poster/public/p9909000001.jpg', year: '2026', pubdate: ['2026-04-14(中国大陆)'], rating: { count: 2468, max: 10, value: 8.4 },
	intro: '《纸桥听雨》讲述两位修伞匠沿河寻找一座会唱歌的桥的故事。' });
const DETAIL_BOOK = JSON.stringify({ id: '90900003', title: '松果港图鉴', type: 'book', author: ['岑芽青'], press: ['雨铃绘本社'], pubdate: ['2013-6'], rating: { value: 9.6 },
	cover_url: 'https://img2.doubanio.com/view/subject/l/public/s9909000002.jpg', intro: '《松果港图鉴》第一卷包括了松果港的十二座灯塔。' });
const SEARCH_SHOW = `<div class="result-list">
  <div class="result">
    <div class="pic"><a class="nbg" href="https://www.douban.com/link2/?type=search&amp;pos=0&amp;cat_id=1002&amp;url=https%3A%2F%2Fmovie.douban.com%2Fsubject%2F90900001%2F" title="纸桥听雨" ><img src="https://img3.doubanio.com/view/photo/s_ratio_poster/public/p9909000001.jpg"></a></div>
    <div class="content"><div class="title"><h3><span>[电视剧]</span>
      &nbsp;<a href="https://www.douban.com/link2/?type=search&amp;pos=0&amp;cat_id=1002&amp;url=https%3A%2F%2Fmovie.douban.com%2Fsubject%2F90900001%2F" target="_blank">纸桥听雨 </a><span class="ic-mark ic-movie-mark">可播放</span></h3>
      <div class="rating-info"><span class="allstar40"></span><span class="rating_nums">8.4</span><span>(2468人评价)</span><span class="subject-cast">原名:纸桥听雨 / 云墨帆 / 喻竹遥 / 2026</span></div></div>
      <p>《纸桥听雨》讲述两位修伞匠沿河寻桥...</p></div>
  </div>
  <div class="result">
    <div class="pic"><a class="nbg" href="https://www.douban.com/link2/?url=https%3A%2F%2Fmovie.douban.com%2Fsubject%2F90900002%2F"><img src="https://asset.doubanio.com/cuphead/movie-static/pics/tv_default_small.png"></a></div>
    <div class="content"><div class="title"><h3><span>[电视剧]</span>&nbsp;<a href="https://www.douban.com/link2/?url=https%3A%2F%2Fmovie.douban.com%2Fsubject%2F90900002%2F">纸桥听雨 </a></h3></div></div>
  </div></div>`;
const MOBILE = `<ul><li><a href="/group/909007/"><span class="subject-title">纸桥听雨</span></a></li>
  <li><a href="/music/subject/90900005/"><img src="https://img9.doubanio.com/view/subject/m/public/s9909000004.jpg"/><div class="subject-info"><span class="subject-title">综艺《纸桥听雨》主题曲</span><p class="rating"><span>暂无评分</span></p></div></a></li>
  <li><a href="/movie/subject/90900001/"><img src="https://img3.doubanio.com/view/photo/s_ratio_poster/public/p9909000001.jpg"/><span class="subject-title">纸桥听雨</span><p class="rating"><span>8.4</span></p></a></li></ul>`;
const BOOK_PAGE = `<script type="application/ld+json">
{ "@type":"Book", "name" : "松果港图鉴", "author": [ { "@type": "Person", "name": "岑芽青" } ], "url" : "https://book.douban.com/subject/90900003/" }
</script>
<meta property="og:title" content="松果港图鉴" /><meta property="og:description" content="《松果港图鉴》第一卷包括了..." />
<meta property="og:image" content="https://img2.doubanio.com/view/subject/l/public/s9909000002.jpg" />
<div id="info"><span><span class="pl"> 作者</span>:
  <a href="/search/x">岑芽青</a></span><br/>
<span class="pl">出版社:</span> <a href="https://book.douban.com/press/9098">雨铃绘本社</a><br><span class="pl">出版时间:</span> 2013-6<br/></div>
<strong class="ll rating_num " property="v:average"> 9.6 </strong>
<div class="indent" id="link-report"><span class="short"><style>.intro p{text-indent:2em}</style><div class="intro"><p>第一卷&hellip;</p></div></span>
<span class="all hidden"><div><style>.intro p{text-indent:2em}</style><div class="intro"><p>　　第一卷画了三座灯塔。</p>  <p>第二段 &amp; 结尾。</p></div></div></span></div>`;
const MUSIC_PAGE = `<meta property="og:title" content="银叶风铃" /><meta property="og:image" content="https://img9.doubanio.com/view/subject/m/public/s9909000005.jpg" />
<a href="https://music.douban.com/subject/90900006/"></a>
<div id="info" class="ckd-collect"><span class="pl">又名:</span>&nbsp;Silver Leaf Chimes<br />
<span><span class="pl">表演者: <a href="/search?q=x&amp;sid=90900006">梁雾弦</a></span></span><br/>
<span class="pl">发行时间:</span>&nbsp;2014<br /></div><strong property="v:average">9.2</strong>
<div class="indent" id="link-report"><span property="v:summary">　　這張專輯收錄了海邊的風鈴聲<br/>　　第二段</span></div>`;
const EPISODE_PAGE = `<meta property="og:title" content="017 树屋来信：和林桑羽聊秋叶的颜色"/><meta name="description" property="og:description" content="听《树屋小电台》上小宇宙。"/>
<meta property="og:image" content="https://image.xyzcdn.net/FictionalCover_AmberLeaves17"/>
<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { episode: { title: '017 树屋来信：和林桑羽聊秋叶的颜色', description: '- 导语 -\n林桑羽在树屋里收集了「十二种秋色」。', pubDate: '2026-05-04T08:00:00.000Z',
	podcast: { title: '树屋小电台', author: 'Treehouse Lantern Audio', image: { picUrl: 'https://image.xyzcdn.net/FictionalCover_AmberLeaves17' } } } } } })}</script>`;
const APPLE = JSON.stringify({ resultCount: 2, results: [
	{ wrapperType: 'track', kind: 'podcast', collectionId: 9090000008, artistName: 'Treehouse Lantern Audio', trackName: '树屋小电台', trackViewUrl: 'https://podcasts.apple.com/cn/podcast/x/id9090000008?uo=4', artworkUrl600: 'https://is1-ssl.mzstatic.com/image/thumb/leaf-podcast.png/600x600bb.jpg', releaseDate: '2026-05-07T08:00:00Z' },
	{ wrapperType: 'collection', collectionType: 'Album', collectionId: 9090000009, artistName: '梁霧弦', collectionName: '银叶风铃', collectionViewUrl: 'https://music.apple.com/hk/album/9090000009?uo=4', artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/chimes-album.jpg/100x100bb.jpg', releaseDate: '2014-08-03T07:00:00Z' },
] });

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer;
type Reply = { status?: number; text?: string; arrayBuffer?: ArrayBuffer; headers?: Record<string, string> };
function network(routes: [RegExp, Reply][]) {
	requestUrl.mockImplementation(async ({ url }: { url: string }) => {
		const hit = routes.find(([re]) => re.test(url))?.[1];
		if (!hit) throw new Error('net::ERR_FAILED');
		return { status: 200, text: '', arrayBuffer: new ArrayBuffer(0), headers: {}, ...hit };
	});
}
const asked = () => requestUrl.mock.calls.map(([req]) => (req as { url: string }).url);

beforeEach(() => {
	vi.stubGlobal('window', globalThis);
	vi.mocked(showToast).mockClear();
	requestUrl.mockReset();
	vi.useFakeTimers({ toFake: ['Date'], now: new Date(TODAY + 'T09:30:00') });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('链接', () => {
	it('豆瓣三站、手机版、App 分享、站内跳转都认；带说明文字也认', () => {
		expect(parseMediaLink('https://book.douban.com/subject/90900003/')).toMatchObject({ kind: 'book', id: '90900003' });
		expect(parseMediaLink('看看这个 https://movie.douban.com/subject/90900001/?from=x 纸桥听雨')).toMatchObject({ kind: 'screen', url: 'https://movie.douban.com/subject/90900001/' });
		expect(parseMediaLink('music.douban.com/subject/90900006')).toMatchObject({ kind: 'music', id: '90900006' });
		expect(parseMediaLink('https://m.douban.com/movie/subject/90900001/')).toMatchObject({ kind: 'screen', id: '90900001' });
		expect(parseMediaLink('https://www.douban.com/doubanapp/dispatch?uri=/tv/90900001')).toMatchObject({ kind: 'screen', id: '90900001' });
		expect(parseMediaLink('https://www.xiaoyuzhoufm.com/episode/000000000000000000000017?s=1')).toMatchObject({ source: 'xiaoyuzhou', page: 'episode', kind: 'music' });
		expect(parseMediaLink('https://www.xiaoyuzhoufm.com/podcast/000000000000000000000018')).toMatchObject({ page: 'podcast' });
	});
	it('别的网站、冒充的域名、普通文字都不认', () => {
		for (const s of ['https://example.com/subject/1/', 'https://book.douban.com.evil.com/subject/1/', 'https://book.douban.com/review/1/', '纸桥听雨', '']) expect(parseMediaLink(s)).toBeNull();
	});
});

describe('线上返回的解析', () => {
	it('搜索建议：《纸桥听雨》《松果港图鉴》字段齐全；空数组和被限制分得开', () => {
		expect(parseDoubanSuggest(SUGGEST_SHOW, 'screen')).toEqual([expect.objectContaining({ id: '90900001', title: '纸桥听雨', year: '2026', kind: 'screen',
			cover: 'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p9909000001.jpg', url: 'https://movie.douban.com/subject/90900001/' })]);
		expect(parseDoubanSuggest(SUGGEST_BOOK, 'book')![0]).toMatchObject({ title: '松果港图鉴', creators: ['岑芽青'], year: '2013' });
		expect(parseDoubanSuggest('[]', 'music')).toEqual([]);
		expect(parseDoubanSuggest('<html>', 'music')).toBeNull();
	});
	it('网页搜索和手机搜索：标题、导演、年份、评分；占位图不当封面，小组不当作品', () => {
		const [show, other] = parseDoubanSearch(SEARCH_SHOW);
		expect(show).toMatchObject({ id: '90900001', title: '纸桥听雨', creators: ['云墨帆'], cast: ['喻竹遥'], year: '2026', score: '8.4', intro: '《纸桥听雨》讲述两位修伞匠沿河寻桥...' });
		expect(other).toMatchObject({ id: '90900002', cover: '' });
		expect(parseDoubanMobile(MOBILE).map((c) => [c.kind, c.title, c.score])).toEqual([['music', '综艺《纸桥听雨》主题曲', ''], ['screen', '纸桥听雨', '8.4']]);
	});
	it('详情：公开 JSON 和网页两条路都取得齐', () => {
		expect(parseDoubanDetail(DETAIL_SHOW, 'screen', '90900001')).toMatchObject({ title: '纸桥听雨', creators: ['云墨帆'], cast: ['喻竹遥', '章溪鹭'], year: '2026', score: '8.4', complete: true });
		expect(parseDoubanDetail(DETAIL_BOOK, 'book', '90900003')).toMatchObject({ creators: ['岑芽青'], year: '2013', score: '9.6' });
		expect(parseDoubanDetail('{"msg":"traversal_error","code":404}', 'screen', '1')).toBeNull();
		expect(parseDoubanPage(BOOK_PAGE, 'book', '90900003')).toMatchObject({ title: '松果港图鉴', creators: ['岑芽青'], year: '2013', score: '9.6', intro: '第一卷画了三座灯塔。\n第二段 & 结尾。' });
		expect(parseDoubanPage(MUSIC_PAGE, 'music', '90900006')).toMatchObject({ title: '银叶风铃', creators: ['梁雾弦'], year: '2014', intro: '這張專輯收錄了海邊的風鈴聲\n第二段' });
		// 验证页不当成作品
		expect(parseDoubanPage('<html><title>豆瓣</title><form id="sec"></form></html>', 'screen', '90900001')).toBeNull();
	});
	it('小宇宙单集、Apple 播客和专辑', () => {
		expect(parseXiaoyuzhou(EPISODE_PAGE, parseMediaLink('https://www.xiaoyuzhoufm.com/episode/000000000000000000000017')!)).toMatchObject({
			type: 'podcast', title: '017 树屋来信：和林桑羽聊秋叶的颜色', creators: ['树屋小电台'], year: '2026', cover: 'https://image.xyzcdn.net/FictionalCover_AmberLeaves17' });
		const [podcast, album] = parseApple(APPLE)!;
		expect(podcast).toMatchObject({ type: 'podcast', kind: 'music', year: '', url: 'https://podcasts.apple.com/cn/podcast/x/id9090000008' });
		expect(album).toMatchObject({ type: 'music', title: '银叶风铃', year: '2014' });
		expect(coverCandidates(album!.cover)[0]).toMatch(/600x600bb\.jpg$/);
		expect([relevant(podcast!, '树屋小电台'), relevant(podcast!, '纸桥听雨')]).toEqual([true, false]);
	});
	it('清理文字：标签、实体、全角空格、空行', () => {
		expect(cleanText('<style>a{}</style><p>　　A&nbsp;&amp;&#39;B</p>\n\n<p> 1 < 2 </p>')).toBe("A &'B\n1 < 2");
	});
});

describe('笔记', () => {
	it('属性能被书影音认回来，引号和冒号不弄坏属性区；来源评分不占用自己的星级', () => {
		const item = { ...parseDoubanDetail(DETAIL_SHOW, 'screen', '90900001')!, title: '纸桥: "听雨" #1', intro: '第一段: "引号"\n--- 第二段' };
		const note = captureNote(item, { status: 'doing', rating: 4, cover: '书影音/covers/纸桥听雨.jpg', today: TODAY, lang: 'zh' });
		const fm = parseYaml(note.split('\n---\n')[0]!.slice(4)) as Record<string, unknown>;
		expect(fm).toMatchObject({ type: 'movie', 导演: '云墨帆', 主演: '喻竹遥 / 章溪鹭', 年份: 2026, 豆瓣评分: 8.4, 封面: '[[书影音/covers/纸桥听雨.jpg]]' });
		expect(parseMedia('书影音/影视/x.md', fm, '书影音')).toMatchObject({ kind: 'screen', title: item.title, creator: '云墨帆', status: 'doing', start: TODAY, rating: 4, cover: '书影音/covers/纸桥听雨.jpg', intro: '第一段: "引号" --- 第二段' });
		expect(note).toContain('![[书影音/covers/纸桥听雨.jpg]]\n\n> 第一段: "引号"\n> --- 第二段\n\n## 划线');
		const en = parseYaml(captureNote(item, { status: 'want', rating: 0, cover: '', today: TODAY, lang: 'en' }).split('\n---\n')[0]!.slice(4)) as Record<string, unknown>;
		expect(parseMedia('x.md', en, '')).toMatchObject({ kind: 'screen', status: 'want', rating: 0, creator: '云墨帆', cover: '' });
	});
	it('文件名和子文件夹', () => {
		expect(mediaFileName('  a/b:c*?"<>|#^[d]  e. ')).toBe('a b c d e');
		expect(mediaFileName('???')).toBe('');
		expect(mediaFileName('CON')).toBe('CON_');
		expect([...mediaFileName('长'.repeat(200))]).toHaveLength(80);
		expect(mediaSubfolder('书影音', 'screen', 'zh', () => false)).toBe('书影音/影视');
		expect(mediaSubfolder('书影音', 'book', 'en', (p) => p === '书影音/书')).toBe('书影音/书');
	});
	it('同一部作品：先比网址，再比同分类同名', () => {
		const old = parseMedia('书影音/书/松港.md', { type: 'book', title: '松港', url: 'https://book.douban.com/subject/90900003/?from=x' }, '书影音')!;
		expect(findExisting([old], parseDoubanSuggest(SUGGEST_BOOK, 'book')![0]!)).toBe(old);
		expect(findExisting([old], manualCandidate('松港', 'book'))).toBe(old);
		expect(findExisting([old], manualCandidate('松港', 'screen'))).toBeUndefined();
	});
});

describe('联网搜索', () => {
	it('建议里有就用建议，缺的类别由手机搜索页补上，对不上的播客不要', async () => {
		network([[/movie\.douban\.com\/j/, { text: SUGGEST_SHOW }], [/\/j\/subject_suggest/, { text: '[]' }], [/m\.douban\.com\/search/, { text: MOBILE }], [/itunes/, { text: APPLE }]]);
		const found = await searchMedia('纸桥听雨', 'all');
		expect(found.failed).toBe(false);
		expect(found.items.map((c) => [c.kind, c.title])).toEqual([['screen', '纸桥听雨'], ['music', '综艺《纸桥听雨》主题曲']]);
		expect(requestUrl.mock.calls[1]![0]).toMatchObject({ headers: { Referer: expect.stringContaining('douban.com') as string, 'User-Agent': expect.stringContaining('Chrome') as string } });
	});
	it('建议被限制时退到网页搜索；都没有时退到 Apple；全都连不上报失败', async () => {
		network([[/subject_suggest/, { status: 403 }], [/www\.douban\.com\/search/, { text: SEARCH_SHOW }]]);
		expect((await searchMedia('纸桥听雨', 'screen')).items[0]).toMatchObject({ title: '纸桥听雨', creators: ['云墨帆'] });
		network([[/douban/, { status: 403 }], [/media=music/, { text: APPLE }], [/itunes/, { text: '{"results":[]}' }]]);
		expect((await searchMedia('银叶风铃', 'music')).items.map((c) => c.title)).toEqual(['银叶风铃']);
		network([]);
		expect(await searchMedia('纸桥听雨', 'all')).toEqual({ items: [], failed: true });
	});
	it('链接详情：公开 JSON 取不到时读网页', async () => {
		network([[/rexxar/, { status: 404 }], [/book\.douban\.com\/subject/, { text: BOOK_PAGE }]]);
		expect(await resolveLink(parseMediaLink('https://book.douban.com/subject/90900003/')!)).toMatchObject({ title: '松果港图鉴' });
		network([]);
		expect(await resolveLink(parseMediaLink('https://book.douban.com/subject/90900003/')!)).toBeNull();
	});
});

describe('建笔记', () => {
	async function library(files: Record<string, string> = {}) {
		const h = vaultHarness();
		for (const [path, body] of Object.entries(files)) h.add(path, body);
		Object.assign(h.rawApp.vault, { createBinary: async (path: string) => h.add(path, 'binary') });
		const settings = initialSettings('zh', false);
		const index = new TaskIndex(h.app, () => settings), projects = new Projects(h.app);
		const actions = new Actions(h.app, index, () => settings, projects);
		await index.build();
		const plugin = { app: h.app, index, settings, projects, actions, refresh: vi.fn() } as unknown as LexDaysPlugin;
		plugin.media = new MediaLibrary(h.app, plugin);
		return { ...h, plugin };
	}
	const show = () => parseDoubanSuggest(SUGGEST_SHOW, 'screen')![0]!;
	const online: [RegExp, Reply][] = [[/rexxar/, { text: DETAIL_SHOW }], [/doubanio/, { arrayBuffer: JPEG, headers: { 'content-type': 'image/jpeg' } }]];

	it('采集《纸桥听雨》：补全详情、封面带来源页存进库里、书架认得出，一次撤销全收回', async () => {
		const f = await library();
		network(online);
		expect(await addMedia(f.plugin, show(), { status: 'doing', rating: 5 })).toEqual({ path: '书影音/影视/纸桥听雨.md', existed: false });
		expect(f.contents.has('书影音/covers/纸桥听雨.jpg')).toBe(true);
		expect(requestUrl.mock.calls.find(([r]) => /doubanio/.test((r as { url: string }).url))![0]).toMatchObject({ headers: { Referer: 'https://movie.douban.com/' } });
		expect(f.plugin.media.list('screen')[0]).toMatchObject({ title: '纸桥听雨', creator: '云墨帆', rating: 5, cover: '书影音/covers/纸桥听雨.jpg' });
		const [message, undo] = vi.mocked(showToast).mock.calls[0]!;
		expect(message).toBe('已采集《纸桥听雨》到 书影音/影视');
		await undo!();
		expect([...f.contents.keys()]).toEqual([]);
	});
	it('已有同名作品：不写、不联网、提示并返回原笔记', async () => {
		const body = '---\ntype: movie\ntitle: 纸桥听雨\n---\n我的笔记\n';
		const f = await library({ '书影音/影视/纸桥听雨.md': body });
		expect(await addMedia(f.plugin, show(), { status: 'want', rating: 0 })).toEqual({ path: '书影音/影视/纸桥听雨.md', existed: true });
		expect(f.contents.get('书影音/影视/纸桥听雨.md')).toBe(body);
		expect(asked()).toEqual([]);
		expect(vi.mocked(showToast).mock.calls[0]![0]).toBe('书影音里已有《纸桥听雨》');
	});
	it('文件名撞了别的作品：另起一个名字，不覆盖', async () => {
		const f = await library({ '书影音/书/a b.md': '---\ntype: book\ntitle: 另一本\naliases: []\n---\n原文\n' });
		// 「a b」已被另一本占着，标题「a:b」只是清理后同名
		expect(await addMedia(f.plugin, manualCandidate('a:b', 'book'), { status: 'want', rating: 0 })).toEqual({ path: '书影音/书/a b 2.md', existed: false });
		expect(f.contents.get('书影音/书/a b.md')).toContain('原文');
	});
	it('封面第一次断连：再试一次，照样存进库里', async () => {
		const f = await library();
		network(online);
		const reply = requestUrl.getMockImplementation()!;
		let covers = 0;
		requestUrl.mockImplementation(async (req: { url: string }) => {
			if (/doubanio/.test(req.url) && ++covers === 1) throw new Error('net::ERR_CONNECTION_RESET');
			return reply(req) as unknown;
		});
		const item = parseDoubanDetail(DETAIL_BOOK, 'book', '90900003')!;
		await addMedia(f.plugin, item, { status: 'want', rating: 0 });
		expect(covers).toBe(2);
		expect(f.plugin.media.list('book')[0]).toMatchObject({ title: '松果港图鉴', cover: '书影音/covers/松果港图鉴.jpg' });
	});
	it('详情和封面都取不到：用搜索结果建笔记，封面留外链', async () => {
		const f = await library();
		network([]);
		await addMedia(f.plugin, show(), { status: 'want', rating: 0 });
		expect(f.plugin.media.list('screen')[0]).toMatchObject({ title: '纸桥听雨', status: 'want', cover: show().cover });
	});
	it('建笔记失败时，已下载的封面一起收回', async () => {
		const f = await library();
		network(online);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const create = vi.spyOn(f.app.vault, 'create').mockRejectedValue(new Error('disk full'));
		expect(await addMedia(f.plugin, show(), { status: 'want', rating: 0 })).toBeNull();
		create.mockRestore();
		expect([...f.contents.keys()]).toEqual([]);
	});
});
