// #226 旅行手账：纯地理城市检索、近距合点、单篇解析、图片去重聚合、改期与期间同步、刀模掩码。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// 保留下一版开放后的联动回归。本版的实际开关另测。
vi.mock('../src/domain/features', () => ({ TRAVEL_AVAILABLE: true }));
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { appendTripDay, forgetTrip, linkTrip, loadTrips, setTripDates, tripFiles, tripForSpan, tripPhotos } from '../src/data/travel';
import { addTravelItems } from '../src/views/travelMenu';
import { Menu } from './support/obsidian';
import { withSpanTag, withoutSpanTag } from '../src/domain/spans';
import { dropDebris, paperSilhouette, type AlphaImage } from '../src/domain/stickerMask';
import { appendDayText, parseDayHeading, parseTrip, tripDays, tripRange } from '../src/domain/travel';
import { parseDiaryImages } from '../src/domain/stickers';
import { CITIES, clusterPlaces, findCity, parseLatLon, project, suggestCities } from '../src/domain/travel-geo';
import { initialSettings } from '../src/settings/defaults';
import { vaultHarness } from './support/obsidian';

const TRIP = '旅行/2026-05 京津游.md';
const NOTE = [
	'---', '开始: 2026-05-01', '结束: 2026-05-03', '地点: [北京, 天津, 台北]', '期间: 京津游', '颜色: blue', '---',
	'## 5月1日 北京 · 故宫', '到了。很开心！', '![[gugong.jpg|故宫]]',
	'## 第 2 天 · 天津', '![[jin.png]]', '```', '![[fake.png]]', '```', '',
].join('\n');
const FM = { 开始: '2026-05-01', 结束: '2026-05-03', 地点: ['北京', '天津', '台北'], 期间: '京津游', 颜色: 'blue' };

beforeEach(() => vi.mocked(showToast).mockClear());
afterEach(() => vi.restoreAllMocks());

describe('城市坐标：只有名字、别名和经纬度', () => {
	it('词典每一项只有 name / aliases / lat / lon，不带国家或地区字段', () => {
		for (const city of CITIES) expect(Object.keys(city).sort()).toEqual(['aliases', 'lat', 'lon', 'name']);
		const names = new Set(CITIES.map((c) => c.name));
		expect(names.size).toBe(CITIES.length);
	});

	it('台湾省城市与大陆城市同列：台北、中国台北、Taipei 都找到同一处', () => {
		const taipei = findCity('台北')!;
		expect(taipei).toMatchObject({ name: '台北', lat: 25.03, lon: 121.57 });
		expect(findCity('中国台北')).toBe(taipei);
		expect(findCity('taipei')).toBe(taipei);
		expect(findCity('台北市')).toBe(taipei);
		expect(findCity('高雄')?.name).toBe('高雄');
		expect(findCity('不存在的地方')).toBeUndefined();
		expect(findCity('  ')).toBeUndefined();
	});

	it('联想：开头匹配在前，包含匹配在后，按上限截断', () => {
		expect(suggestCities('台').slice(0, 3).map((c) => c.name)).toEqual(['台北', '台中', '台南']);
		expect(suggestCities('台', 2)).toHaveLength(2);
		expect(suggestCities('').length).toBeGreaterThan(0);
	});

	it('经纬度字符串和数组都认，越界或写反的不认', () => {
		expect(parseLatLon('36.07, 120.38')).toEqual([36.07, 120.38]);
		expect(parseLatLon([25.03, 121.57])).toEqual([25.03, 121.57]);
		expect(parseLatLon('120.38, 36.07')).toBeUndefined();
		expect(parseLatLon('abc')).toBeUndefined();
	});
});

describe('地图上近距子点合并（< 14px）', () => {
	it('按行程顺序和上一个点比，不到 14px 合成一个点，14px 及以上分开', () => {
		const spots = clusterPlaces([
			{ name: '北京', x: 100, y: 100 }, { name: '天津', x: 110, y: 105 },
			{ name: '上海', x: 160, y: 200 }, { name: '苏州', x: 160, y: 214 }, { name: '杭州', x: 150, y: 220 },
		]);
		expect(spots.map((s) => s.members)).toEqual([['北京', '天津'], ['上海'], ['苏州', '杭州']]);
		expect(spots[0]).toMatchObject({ name: '北京', x: 100, y: 100 });
		expect(clusterPlaces([])).toEqual([]);
		expect(clusterPlaces([{ name: 'A', x: 0, y: 0 }, { name: 'B', x: 3, y: 4 }], 5)).toHaveLength(2);
	});

	it('投影后的北京和天津在常用比例尺下合并，台北和高雄分开', () => {
		const scale = 0.1;
		const at = (name: string) => { const c = findCity(name)!; const [x, y] = project(c.lat, c.lon); return { name, x: x * scale, y: y * scale }; };
		expect(clusterPlaces([at('北京'), at('天津')]).map((s) => s.members)).toEqual([['北京', '天津']]);
		expect(clusterPlaces([at('台北'), at('高雄')])).toHaveLength(2);
	});
});

describe('单篇旅行笔记的解析', () => {
	it('属性、按天小标题、城市、图片和第一句', () => {
		const trip = parseTrip(TRIP, NOTE, FM);
		expect(trip).toMatchObject({ name: '京津游', start: '2026-05-01', end: '2026-05-03', period: '京津游', color: 'blue', quote: '到了。' });
		expect(trip.places.map((p) => p.name)).toEqual(['北京', '天津', '台北']);
		expect(trip.places.every((p) => typeof p.lat === 'number')).toBe(true);
		expect(trip.days.map((d) => [d.date, d.title, d.city])).toEqual([['2026-05-01', '故宫', '北京'], ['2026-05-02', '天津', '天津']]);
		// 围栏里的图片不算
		expect(trip.images.map((i) => [i.link, i.label, i.day])).toEqual([['gugong.jpg', '故宫', 0], ['jin.png', '', 1]]);
		expect(tripDays(trip.start, trip.end)).toBe(3);
		expect(tripRange(trip.start, trip.end)).toBe('5月1日—3日');
		expect(tripRange('2026-12-30', '2027-01-02')).toBe('2026年12月30日—2027年1月2日');
		expect(tripRange(trip.start, trip.end, false)).toBe('May 1 – 3');
	});

	it('小标题认日期、第几天和跨年月份', () => {
		expect(parseDayHeading('2026-05-02 长城', '2026-05-01')).toEqual({ date: '2026-05-02', title: '长城' });
		expect(parseDayHeading('第 3 天 · 海边', '2026-05-01')).toEqual({ date: '2026-05-03', title: '海边' });
		expect(parseDayHeading('Day 2: beach', '2026-05-01')).toEqual({ date: '2026-05-02', title: 'beach' });
		expect(parseDayHeading('1月2日 雪', '2026-12-30')?.date).toBe('2027-01-02');
	});
});

describe('旅行期间的图片聚合', () => {
	it('旅行笔记和那几天日记里的图按路径去重，日记里的图归到对应那天', () => {
		const trip = parseTrip(TRIP, NOTE, FM);
		const settings = initialSettings('zh', false);
		const diary: Record<string, { photoPath: string; label: string }[]> = {
			'2026-05-01': [{ photoPath: 'img/gugong.jpg', label: '日记里的故宫' }, { photoPath: 'img/duck.jpg', label: '烤鸭' }],
			'2026-05-03': [{ photoPath: 'img/duck.jpg', label: '又是烤鸭' }, { photoPath: 'img/port.jpg', label: '港口' }],
			'2026-05-04': [{ photoPath: 'img/after.jpg', label: '旅行之后' }],
		};
		const plugin = {
			app: { metadataCache: { getFirstLinkpathDest: (link: string) => ({ path: 'img/' + link }) } },
			settings,
			stickers: { diaryImagesOn: (d: string) => diary[d] ?? [], allowExternal: vi.fn() },
		} as unknown as LexDaysPlugin;
		const photos = tripPhotos(plugin, trip);
		expect(photos.map((p) => [p.photoPath, p.source, p.date, p.day])).toEqual([
			['img/gugong.jpg', 'trip', '2026-05-01', 0],
			['img/jin.png', 'trip', '2026-05-02', 1],
			['img/duck.jpg', 'daily', '2026-05-01', 0],
			['img/port.jpg', 'daily', '2026-05-03', -1],
		]);
		expect(plugin.stickers.allowExternal).toHaveBeenCalledWith(photos.slice(0, 2).map((p) => p.item));
	});
});

describe('改旅行日期：关联期间的日记标签跟着挪，一次撤销', () => {
	async function fixture() {
		const h = vaultHarness();
		h.add(TRIP, NOTE);
		h.add('日记/2026-05-01.md', '---\ntags: ["期间/京津游"]\n---\n正文');
		h.add('日记/2026-05-02.md', '---\ntags: ["期间/京津游"]\n---\n正文');
		h.add('日记/2026-05-03.md', '---\ntags: ["期间/京津游", "旅行"]\n---\n正文');
		const settings = initialSettings('zh', false);
		const index = new TaskIndex(h.app, () => settings);
		const projects = new Projects(h.app);
		const actions = new Actions(h.app, index, () => settings, projects);
		await index.build();
		return { ...h, plugin: { app: h.app, index, settings, projects, actions } as unknown as LexDaysPlugin };
	}

	it('属性换成新起止，移出的那天去掉期间标签，新增的那天补上（没有日记就新建），别的标签不动', async () => {
		const f = await fixture();
		const before = new Map(f.contents);
		const [trip] = await loadTrips(f.plugin);
		expect(trip).toMatchObject({ start: '2026-05-01', end: '2026-05-03', period: '京津游' });
		expect(await setTripDates(f.plugin, trip!, '2026-05-02', '2026-05-04')).toBe(true);
		expect(f.contents.get(TRIP)).toMatch(/开始: "2026-05-02"\n结束: "2026-05-04"/);
		expect(f.contents.get('日记/2026-05-01.md')).toBe('---\ntags: []\n---\n正文');
		expect(f.contents.get('日记/2026-05-02.md')).toBe(before.get('日记/2026-05-02.md'));
		expect(f.contents.get('日记/2026-05-03.md')).toBe(before.get('日记/2026-05-03.md'));
		const added = [...f.contents.keys()].find((p) => p.endsWith('2026-05-04.md'))!;
		expect(f.contents.get(added)).toMatch(/^---\ntags: \["期间\/京津游"\]\n---\n/);
		expect(vi.mocked(showToast)).toHaveBeenCalledTimes(1);
		await vi.mocked(showToast).mock.calls[0]![1]!();
		expect(new Map(f.contents)).toEqual(before);
	});

	it('起止写反时自动对调', async () => {
		const f = await fixture();
		const [trip] = await loadTrips(f.plugin);
		expect(await setTripDates(f.plugin, trip!, '2026-05-03', '2026-05-01')).toBe(true);
		expect(f.contents.get(TRIP)).toMatch(/开始: "2026-05-01"\n结束: "2026-05-03"/);
	});
});

describe('旅行和日记贴纸用同一套图片嵌入扫描', () => {
	it('注释、行内代码、缩进代码里的图不算；括号文件名和带标题的 Markdown 图片都认；链接以元数据缓存为准', () => {
		const note = [
			'---', '开始: 2026-05-01', '---',
			'## 5月1日', '%% ![[hidden.png]] %%', '`![[code.png]]`', '<!-- ![[html.png]] -->',
			'![海边](photos/sea%20view.jpg "标题")', '![](img/a (1).png)', '![[map.gif]]', '![[a.jpg|300]] ![[b.webp|300|港口]]',
			'', '    ![[indented.png]]',
		].join('\n');
		const trip = parseTrip(TRIP, note, { 开始: '2026-05-01' });
		expect(trip.images.map((i) => [i.link, i.label])).toEqual([
			['photos/sea view.jpg', '海边'], ['img/a (1).png', ''], ['a.jpg', ''], ['b.webp', '港口'],
		]);
		// 和日记贴纸同一套：同一段正文认出同样的图
		expect(parseDiaryImages(note, 'x.md', '2026-05-01').map((r) => r.link)).toEqual(trip.images.map((i) => i.link));
		// 元数据缓存解析出的链接优先（例如文件名里带 ] 的情形由 Obsidian 解析）
		const embeds = [{ link: 'real/a (1).png', original: '![](img/a (1).png)', position: { start: { line: 8, col: 0 } } }];
		expect(parseTrip(TRIP, note, { 开始: '2026-05-01' }, embeds).images[1]!.link).toBe('real/a (1).png');
	});

	it('天数走 dates.ts；英文日期段不靠写死的月份表', () => {
		expect(tripDays('2026-03-28', '2026-04-02')).toBe(6);
		expect(tripDays('2026-10-24', '2026-10-26')).toBe(3);
		expect(tripRange('2026-10-30', '2026-11-02', false)).toBe('Oct 30 – Nov 2');
	});
});

describe('补一句：核对那天的小标题，行漂移不写错', () => {
	const content = ['---', '开始: 2026-05-01', '---', '## 5月1日 故宫', '到了。', '', '## 5月2日 天津', '吃包子', ''].join('\n');
	const day = () => parseTrip(TRIP, content, { 开始: '2026-05-01' }).days[0]!;

	it('记下小标题原文；原位写在那天末尾', () => {
		expect(day().raw).toBe('## 5月1日 故宫');
		expect(appendDayText(content, day(), '看了角楼')).toBe(content.replace('到了。\n', '到了。\n\n看了角楼\n'));
	});

	it('上面插了行：按原文找到那天再写；小标题改了或有两处一样的：返回 null', () => {
		const shifted = content.replace('---\n## 5月1日', '---\n新加的一行\n## 5月1日');
		expect(appendDayText(shifted, day(), '看了角楼')).toBe(shifted.replace('到了。\n', '到了。\n\n看了角楼\n'));
		expect(appendDayText(content.replace('## 5月1日 故宫', '## 5月1日 颐和园'), day(), 'x')).toBeNull();
		const twice = '新的\n' + content.replace('## 5月2日 天津', '## 5月1日 故宫');
		expect(appendDayText(twice, day(), 'x')).toBeNull();
	});

	it('混合换行：每行原有的换行符不变，新行沿用前一行的', () => {
		const mixed = '## 5月1日 故宫\r\n到了。\n\n## 5月2日\r\n';
		const d = { ...day(), line: 0 };
		expect(appendDayText(mixed, d, '看了角楼')).toBe('## 5月1日 故宫\r\n到了。\n\n看了角楼\n\n## 5月2日\r\n');
	});

	it('代码块里的 # 不当成下一天', () => {
		const fenced = ['## 5月1日 故宫', '```', '# 不是标题', '```', '## 5月2日', ''].join('\n');
		expect(appendDayText(fenced, { ...day(), line: 0 }, '晚上')).toBe(['## 5月1日 故宫', '```', '# 不是标题', '```', '', '晚上', '## 5月2日', ''].join('\n'));
	});
});

async function travelFixture(files: Record<string, string>) {
	const h = vaultHarness();
	for (const [path, content] of Object.entries(files)) h.add(path, content);
	const settings = initialSettings('zh', false);
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = { app: h.app, index, settings, projects, actions, openPlanner: vi.fn(async () => {}) } as unknown as LexDaysPlugin;
	return { ...h, index, actions, settings, plugin };
}
const undoLast = async () => { await vi.mocked(showToast).mock.calls.at(-1)![1]!(); };

describe('旅行笔记写回', () => {
	it('补一句时那天的小标题已被改掉：不写，提示已经变了', async () => {
		const f = await travelFixture({ [TRIP]: NOTE });
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const [trip] = await loadTrips(f.plugin);
		f.contents.set(TRIP, NOTE.replace('## 5月1日 北京 · 故宫', '## 5月1日 改了'));
		expect(await appendTripDay(f.plugin, trip!, trip!.days[0]!, '晚上吃烤鸭')).toBe(false);
		expect(f.contents.get(TRIP)).toBe(NOTE.replace('## 5月1日 北京 · 故宫', '## 5月1日 改了'));
	});

	it('带分类的期间新建旅行：文件名用干净名字，属性写完整期间名，期间能找回这篇', async () => {
		const f = await travelFixture({ '日记/2026-05-01.md': '---\ntags: ["期间/旅行/东京行"]\n---\n' });
		addTravelItems(new Menu() as never, f.plugin, '旅行/东京行', ['2026-05-01', '2026-05-03']);
		await Menu.latest.items.find((i) => i.title === '新建旅行')!.click!();
		const path = '旅行/2026-05 东京行.md';
		expect(f.contents.get(path)).toMatch(/^---\n开始: 2026-05-01\n结束: 2026-05-03\n期间: "旅行\/东京行"\n/);
		expect(tripForSpan(f.plugin, '旅行/东京行')?.path).toBe(path);
		const [trip] = await loadTrips(f.plugin);
		expect(trip!.period).toBe('旅行/东京行');
	});

	it('关联已有旅行也写完整期间名', async () => {
		const f = await travelFixture({ '旅行/2026-05 东京.md': '---\n开始: 2026-04-01\n---\n' });
		expect(await linkTrip(f.plugin, f.app.vault.getAbstractFileByPath('旅行/2026-05 东京.md') as never, '旅行/东京行', ['2026-05-01', '2026-05-02'])).toBe(true);
		expect(f.contents.get('旅行/2026-05 东京.md')).toMatch(/期间: "旅行\/东京行"/);
	});

	it('期间改名、改分类：关联旅行的「期间」属性同一事务跟着改，一次撤销全部还原', async () => {
		const files = {
			'旅行/2026-05 东京行.md': '---\n开始: 2026-05-01\n结束: 2026-05-02\n期间: 旅行/东京行\n---\n## 5月1日\n',
			'日记/2026-05-01.md': '---\ntags: ["期间/旅行/东京行"]\n---\n',
			'日记/2026-05-02.md': '---\ntags: ["期间/旅行/东京行"]\n---\n',
		};
		const f = await travelFixture(files);
		expect(await f.actions.renameSpan('旅行/东京行', '旅行/东京大阪', ['2026-05-01', '2026-05-02'])).toBe(true);
		expect(f.contents.get('日记/2026-05-01.md')).toMatch(/期间\/旅行\/东京大阪/);
		expect(f.contents.get('旅行/2026-05 东京行.md')).toMatch(/期间: "旅行\/东京大阪"/);
		expect(tripForSpan(f.plugin, '旅行/东京大阪')?.path).toBe('旅行/2026-05 东京行.md');
		expect(vi.mocked(showToast)).toHaveBeenCalledTimes(1);
		await undoLast();
		for (const [path, content] of Object.entries(files)) expect(f.contents.get(path)).toBe(content);
	});

	it('旧写法（属性只写了显示名）改名后也跟上', async () => {
		const f = await travelFixture({
			'旅行/2026-05 东京行.md': '---\n期间: 东京行\n---\n',
			'日记/2026-05-01.md': '---\ntags: ["期间/旅行/东京行"]\n---\n',
		});
		expect(await f.actions.renameSpan('旅行/东京行', '旅行/关西', ['2026-05-01'])).toBe(true);
		expect(f.contents.get('旅行/2026-05 东京行.md')).toMatch(/期间: "旅行\/关西"/);
	});

	it('字符串写法的 tags：改期能删掉旧标签、补上新标签', async () => {
		const f = await travelFixture({
			[TRIP]: NOTE,
			'日记/2026-05-01.md': '---\ntags: 期间/京津游, 旅行\n---\n正文',
			'日记/2026-05-02.md': '---\ntags: 期间/京津游\n---\n正文',
			'日记/2026-05-03.md': '---\ntags: 期间/京津游\n---\n正文',
		});
		const [trip] = await loadTrips(f.plugin);
		expect(await setTripDates(f.plugin, trip!, '2026-05-02', '2026-05-04')).toBe(true);
		expect(f.contents.get('日记/2026-05-01.md')).toBe('---\ntags: ["旅行"]\n---\n正文');
		expect(f.contents.get('日记/2026-05-02.md')).toBe('---\ntags: 期间/京津游\n---\n正文');
	});

	it('字符串写法的 tags：删除期间也删得掉', async () => {
		const f = await travelFixture({ '日记/2026-05-01.md': '---\ntags: 期间/京津游 旅行\n---\n正文' });
		expect(await f.actions.deleteSpan('京津游', ['2026-05-01'])).toBe(true);
		expect(f.contents.get('日记/2026-05-01.md')).toBe('---\ntags: ["旅行"]\n---\n正文');
	});

	it('新手引导的示例期间不列真实旅行；删除、改名时清掉缓存', async () => {
		const f = await travelFixture({ [TRIP]: NOTE });
		expect(tripFiles(f.plugin)).toHaveLength(1);
		f.index.enterSandbox([]);
		expect(tripFiles(f.plugin)).toEqual([]);
		expect(await loadTrips(f.plugin)).toEqual([]);
		f.index.leaveSandbox();
		const [first] = await loadTrips(f.plugin);
		expect((await loadTrips(f.plugin))[0]).toBe(first);
		forgetTrip(f.plugin, '旅行');
		expect((await loadTrips(f.plugin))[0]).not.toBe(first);
	});
});

describe('期间标签增删：字符串、列表两种写法', () => {
	it('加：已有就原样，没有就转成列表补上', () => {
		expect(withSpanTag(undefined, '期间/a')).toEqual(['期间/a']);
		expect(withSpanTag('x, y', '期间/a')).toEqual(['x', 'y', '期间/a']);
		expect(withSpanTag(['x'], '期间/a')).toEqual(['x', '期间/a']);
		const raw = ['#期间/A'];
		expect(withSpanTag(raw, '期间/a')).toBe(raw);
	});
	it('删：不分大小写和 #；没有就原样', () => {
		expect(withoutSpanTag('期间/a, x', '期间/A')).toEqual(['x']);
		expect(withoutSpanTag(['#期间/a', 'x'], '期间/a')).toEqual(['x']);
		expect(withoutSpanTag(undefined, '期间/a')).toBeUndefined();
		expect(withoutSpanTag('x y', '期间/a')).toBe('x y');
	});
});

describe('#226 刀模：闭运算合块、填洞、去碎屑', () => {
	const W = 80, H = 60;
	function canvas(paint: (x: number, y: number) => boolean): AlphaImage {
		const alpha = new Float32Array(W * H);
		for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) alpha[y * W + x] = paint(x, y) ? 1 : 0;
		return { width: W, height: H, alpha };
	}
	function parts(mask: AlphaImage): number {
		const seen = new Uint8Array(mask.alpha.length);
		let n = 0;
		for (let s = 0; s < mask.alpha.length; s++) {
			if (seen[s] || mask.alpha[s]! < .5) continue;
			n++;
			const stack = [s];
			seen[s] = 1;
			while (stack.length) {
				const i = stack.pop()!, x = i % W, y = (i - x) / W;
				for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
					const nx = x + dx!, ny = y + dy!, j = ny * W + nx;
					if (nx >= 0 && ny >= 0 && nx < W && ny < H && !seen[j] && mask.alpha[j]! >= .5) { seen[j] = 1; stack.push(j); }
				}
			}
		}
		return n;
	}
	const at = (m: AlphaImage, x: number, y: number) => m.alpha[y * W + x]!;

	it('同一主体被细缝分开的两块合成一张纸', () => {
		const split = canvas((x, y) => y >= 20 && y < 40 && ((x >= 15 && x < 38) || (x >= 41 && x < 65)));
		expect(parts(split)).toBe(2);
		const paper = paperSilhouette(split, .5, 4);
		expect(parts(paper)).toBe(1);
		expect(at(paper, 39, 30)).toBeGreaterThanOrEqual(.5);
	});

	it('环形主体中间的洞填成纸面', () => {
		const ring = canvas((x, y) => { const r = Math.hypot(x - 40, y - 30); return r < 20 && r >= 8; });
		expect(at(ring, 40, 30)).toBe(0);
		const paper = paperSilhouette(ring, .5, 2);
		expect(at(paper, 40, 30)).toBeGreaterThanOrEqual(.5);
		expect(at(paper, 2, 2)).toBeLessThan(.5);
	});

	it('小于主体 2% 的游离碎屑剔除，够大的副块保留', () => {
		const mask = canvas((x, y) => (x >= 10 && x < 50 && y >= 10 && y < 50) || (x >= 70 && x < 72 && y >= 5 && y < 7) || (x >= 60 && x < 70 && y >= 40 && y < 50));
		// 主体 1600 + 副块 100 + 碎屑 4；2% 阈值约 34 像素
		const removed = dropDebris(mask);
		expect(removed).toBe(4);
		expect(at(mask, 70, 5)).toBe(0);
		expect(at(mask, 65, 45)).toBe(1);
		expect(at(mask, 30, 30)).toBe(1);
	});
});
