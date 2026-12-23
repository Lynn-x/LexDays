// 旅行：一趟旅行 = 「旅行」文件夹里的一篇普通笔记。属性写起止日期、地点、封面、关联的期间；
// 正文按天写 `## 5月1日 小标题`（也认 `## 2026-05-01 …`、`## 第 1 天 · 5月1日 …`），图片用标准嵌入。
// 拼贴的位置和大小存在插件设置里，正文里不写任何排版数据。这里全是纯函数。
import { TRAVEL_AVAILABLE } from './features';
import { words } from '../i18n';
import { addDays, diffDays } from './dates';
import { noteLines } from './note';
import { scanImageEmbeds, type Embed } from './stickers';
import { locateLine } from './task';
import { findCity, parseLatLon } from './travel-geo';

export function travelEnabled(settings: { travelEnabled?: boolean }): boolean {
	return TRAVEL_AVAILABLE && settings.travelEnabled !== false;
}

export interface TripImage { link: string; label: string; line: number; day: number }
export interface TripDay {
	index: number; date: string; title: string; text: string[]; line: number; end: number; images: TripImage[]; city: string;
	/** 小标题那一行的原文（写回前核对用） */
	raw: string;
}
export interface TripPlace { name: string; lat?: number; lon?: number }
export interface Trip {
	path: string; name: string; start: string; end: string; period: string; color: string; cover: string;
	places: TripPlace[]; days: TripDay[]; images: TripImage[]; quote: string;
}
/** 拼贴里一张贴纸的位置：中心点占右栏宽高的比例，宽占右栏宽的比例 */
export interface TripSlot { x: number; y: number; w: number }
export type TravelLayouts = Record<string, Record<string, TripSlot>>;

const KEYS = {
	start: ['开始', 'start'], end: ['结束', 'end'], places: ['地点', 'places', 'cities', '城市'], coords: ['坐标', 'coords', 'coordinates'],
	cover: ['封面', 'cover'], period: ['期间', 'period'], color: ['颜色', 'color'],
} as const;
export const TRIP_COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'gray'] as const;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** 属性里第一个存在的键名（写回时沿用用户已有的键） */
export function tripKey(fm: Record<string, unknown> | undefined, field: keyof typeof KEYS, lang: 'zh' | 'en' = 'zh'): string {
	const hit = KEYS[field].find((k) => fm && k in fm);
	return hit ?? (lang === 'zh' ? KEYS[field][0] : KEYS[field].find((k) => /^[a-z]/.test(k))!);
}
/** 属性值里的文字：只取字符串、数字和布尔，列表或对象当空。 */
export function scalarText(v: unknown): string {
	return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}
function read(fm: Record<string, unknown> | undefined, field: keyof typeof KEYS): unknown {
	return fm ? fm[tripKey(fm, field)] : undefined;
}
function ymd(v: unknown): string {
	const s = v instanceof Date ? v.toISOString().slice(0, 10) : scalarText(v).trim().slice(0, 10);
	return YMD.test(s) ? s : '';
}
function list(v: unknown): string[] {
	if (Array.isArray(v)) return v.map((x) => scalarText(x).trim()).filter(Boolean);
	return typeof v === 'string' && v.trim() ? v.split(/[,，、]/).map((s) => s.trim()).filter(Boolean) : [];
}
const unlink = (s: string) => s.replace(/^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]$/, '$1').trim();

/** 日期段的显示：5月1日—3日、10月30日—11月2日；跨年带年份。英文月份取 i18n 的月份简称 */
export function tripRange(start: string, end: string, zh = true): string {
	if (!start) return '';
	const md = (d: string, withMonth = true) => {
		const m = Number(d.slice(5, 7)), day = Number(d.slice(8, 10));
		return zh ? (withMonth ? `${m}月${day}日` : `${day}日`) : (withMonth ? `${words.monthEnShort(m)} ${day}` : String(day));
	};
	const y = (d: string) => zh ? `${d.slice(0, 4)}年` : `${d.slice(0, 4)} `;
	if (!end || end === start) return md(start);
	if (start.slice(0, 4) !== end.slice(0, 4)) return zh ? `${y(start)}${md(start)}—${y(end)}${md(end)}` : `${md(start)}, ${start.slice(0, 4)} – ${md(end)}, ${end.slice(0, 4)}`;
	return `${md(start)}${zh ? '—' : ' – '}${md(end, start.slice(5, 7) !== end.slice(5, 7))}`;
}
export function tripDays(start: string, end: string): number {
	if (!start) return 0;
	if (!end || end < start) return 1;
	return diffDays(start, end) + 1;
}

/** 每天的小标题：认出日期、第几天，剩下的是自己起的标题 */
export function parseDayHeading(text: string, start: string): { date: string; title: string } | null {
	let rest = text.trim(), date = '', nth = 0;
	const day = /^(?:第\s*(\d+)\s*天|day\s*(\d+))\s*[·・.,，:：\-—]?\s*/i.exec(rest);
	if (day) { nth = Number(day[1] ?? day[2]); rest = rest.slice(day[0].length); }
	const full = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(rest), cn = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/.exec(rest);
	if (full) {
		date = `${full[1]}-${full[2]!.padStart(2, '0')}-${full[3]!.padStart(2, '0')}`; rest = rest.slice(full[0].length);
	} else if (cn) {
		const base = Number((start || '2000').slice(0, 4)), month = Number(cn[2]);
		const year = cn[1] ? Number(cn[1]) : start && month < Number(start.slice(5, 7)) ? base + 1 : base;
		date = `${year}-${String(month).padStart(2, '0')}-${cn[3]!.padStart(2, '0')}`; rest = rest.slice(cn[0].length);
	} else if (nth && start) date = addDays(start, nth - 1);
	if (!date && !nth) return null;
	return { date, title: rest.replace(/^\s*[·・.,，:：\-—]\s*/, '').trim() };
}

/** 读一篇旅行笔记；fm、embeds 来自元数据缓存，content 来自 cachedRead。图片嵌入和日记贴纸用同一套扫描 */
export function parseTrip(path: string, content: string, fm: Record<string, unknown> | undefined, embeds: readonly Embed[] = []): Trip {
	const name = path.split('/').pop()!.replace(/\.md$/i, '').replace(/^\d{4}-\d{2}\s+/, '');
	const start = ymd(read(fm, 'start')), endRaw = ymd(read(fm, 'end'));
	const end = endRaw && endRaw >= start ? endRaw : start;
	const coords = read(fm, 'coords');
	const coordList: unknown[] = Array.isArray(coords) && coords.length && Array.isArray(coords[0]) ? coords : coords !== undefined ? [coords] : [];
	const places = list(read(fm, 'places')).map(unlink).map((place, i): TripPlace => {
		const own = parseLatLon(coordList[i]), city = findCity(place);
		const at = own ?? (city ? [city.lat, city.lon] as [number, number] : undefined);
		return at ? { name: place, lat: at[0], lon: at[1] } : { name: place };
	});
	const color = scalarText(read(fm, 'color')).trim().toLowerCase();
	const lines = content.split(/\r?\n/), days: TripDay[] = [], images: TripImage[] = [];
	let body = 0;
	if (lines[0]?.trim() === '---') { const close = lines.findIndex((l, i) => i > 0 && l.trim() === '---'); body = close > 0 ? close + 1 : 0; }
	const found = new Map<number, ReturnType<typeof scanImageEmbeds>['embeds']>();
	for (const e of scanImageEmbeds(content, embeds).embeds) found.set(e.line, [...found.get(e.line) ?? [], e]);
	let fence = '', current: TripDay | null = null;
	for (let i = body; i < lines.length; i++) {
		const raw = lines[i]!, marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
		if (fence) { if (marker?.startsWith(fence)) fence = ''; continue; }
		if (marker) { fence = marker; continue; }
		const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw);
		if (h && h[1]!.length <= 2) {
			if (current) current.end = i;
			const parsed = h[1]!.length === 2 ? parseDayHeading(h[2]!, start) : null;
			current = parsed ? { index: days.length, date: parsed.date, title: parsed.title, text: [], line: i, end: lines.length, images: [], city: '', raw } : null;
			if (current) days.push(current);
			continue;
		}
		let rest = raw;
		for (const e of found.get(i) ?? []) {
			const img = { link: e.link, label: e.alt, line: i, day: current ? current.index : -1 };
			images.push(img);
			current?.images.push(img);
			rest = rest.replace(e.text, '');
		}
		const text = rest.replace(/^\s*[-*+]\s+/, '').trim();
		if (current && text) current.text.push(text);
	}
	// 多地的旅行：当天换城市时记下城市名；小标题开头写了城市名的，从标题里去掉免得重复
	let last = '';
	for (const d of days) {
		const lead = places.find((p) => d.title.startsWith(p.name) && /^[\s·・,，:：\-—]/.test(d.title.slice(p.name.length)));
		if (lead) d.title = d.title.slice(lead.name.length).replace(/^[\s·・,，:：\-—]+/, '');
		const hit = lead ?? places.find((p) => d.title.includes(p.name) || d.text[0]?.includes(p.name)) ?? (d.index === 0 ? places[0] : undefined);
		if (hit && hit.name !== last && places.length > 1) d.city = hit.name;
		if (hit) last = hit.name;
	}
	const firstText = days.flatMap((d) => d.text)[0] ?? '';
	const quote = /^(.+?[。！？!?])/.exec(firstText)?.[1] ?? firstText;
	return { path, name, start, end, period: unlink(scalarText(read(fm, 'period'))), color: (TRIP_COLORS as readonly string[]).includes(color) ? color : '',
		cover: unlink(scalarText(read(fm, 'cover'))), places, days, images, quote: plainText(quote) };
}

/** 正文里给人看的文字：去掉链接括号和加粗记号 */
export function plainText(s: string): string {
	return s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/(\*\*|__|==|~~)(.+?)\1/g, '$2').replace(/(^|[^*])\*([^*]+)\*/g, '$1$2').trim();
}

/** 封面、每天第一张，然后其余照片；去重后最多 limit 张 */
export function pickCollage<T extends { day: number }>(images: readonly T[], isCover: (img: T) => boolean, limit = 5): T[] {
	const coverImg = images.find(isCover);
	const firsts: T[] = [];
	const seenDay = new Set<number>();
	for (const img of images) if (!seenDay.has(img.day)) { seenDay.add(img.day); firsts.push(img); }
	const out: T[] = [];
	for (const img of [coverImg, ...firsts, ...images]) if (img && !out.includes(img)) out.push(img);
	return out.slice(0, limit);
}

/** 拼贴默认位置（右栏宽高比例）：主贴纸偏左上，其余往右下错开，不排成行列 */
export const COLLAGE_SLOTS: TripSlot[] = [
	{ x: .38, y: .32, w: .46 }, { x: .58, y: .70, w: .31 }, { x: .28, y: .77, w: .185 }, { x: .80, y: .52, w: .185 }, { x: .68, y: .28, w: .185 },
];
export const COMPACT_SLOTS: TripSlot[] = [{ x: .33, y: .50, w: .47 }, { x: .74, y: .60, w: .21 }, { x: .65, y: .27, w: .19 }];

export function cleanTravelLayouts(value: unknown): TravelLayouts {
	const out: TravelLayouts = {};
	if (!value || typeof value !== 'object') return out;
	for (const [trip, slots] of Object.entries(value as Record<string, unknown>)) {
		if (!slots || typeof slots !== 'object') continue;
		const next: Record<string, TripSlot> = {};
		for (const [photo, s] of Object.entries(slots as Record<string, Partial<TripSlot>>)) {
			if (!s || ![s.x, s.y, s.w].every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
			next[photo] = { x: Math.min(1, Math.max(0, s.x!)), y: Math.min(1, Math.max(0, s.y!)), w: Math.min(.9, Math.max(.08, s.w!)) };
		}
		if (Object.keys(next).length) out[trip] = next;
	}
	return out;
}

/** 新旅行笔记：属性 + 每天一个小标题（最多 31 天） */
export function newTripNote(opts: { start: string; end: string; period?: string; lang?: 'zh' | 'en' }): string {
	const zh = (opts.lang ?? 'zh') === 'zh', n = Math.min(31, tripDays(opts.start, opts.end));
	const k = (f: keyof typeof KEYS) => tripKey(undefined, f, zh ? 'zh' : 'en');
	const fm = ['---', `${k('start')}: ${opts.start}`, `${k('end')}: ${opts.end || opts.start}`];
	if (opts.period) fm.push(`${k('period')}: ${/^[\p{L}\p{N} _-]+$/u.test(opts.period) ? opts.period : JSON.stringify(opts.period)}`);
	fm.push(`${k('places')}: []`, '---', '');
	const days = Array.from({ length: n }, (_, i) => {
		const d = addDays(opts.start, i);
		return zh ? `## ${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日` : `## ${d}`;
	});
	return [...fm, ...days.flatMap((h) => [h, ''])].join('\n');
}

/** 在某一天的末尾补一段文字。先核对读到时的小标题原文（raw）：行号挪了但原文只有一处就跟过去，
 *  对不上、或有多处一样的小标题时返回 null，绝不写到别的那天。每行原有的换行符保持不变。 */
export function appendDayText(content: string, day: Pick<TripDay, 'line' | 'title'> & { raw?: string }, text: string): string | null {
	const note = noteLines(content), lines = note.lines;
	const clean = text.replace(/[\r\n]+/g, ' ').trim();
	const line = day.raw !== undefined ? locateLine(lines, day.line, day.raw) : day.line;
	const heading = lines[line] ?? '';
	if (!clean || line < 0 || !/^##\s/.test(heading) || (day.title && !heading.includes(day.title))) return null;
	let fence = '', end = line + 1;
	for (; end < lines.length; end++) {
		const marker = /^\s*(`{3,}|~{3,})/.exec(lines[end]!)?.[1];
		if (fence) { if (marker?.startsWith(fence)) fence = ''; continue; }
		if (marker) { fence = marker; continue; }
		if (/^#{1,2}\s/.test(lines[end]!)) break;
	}
	let at = end;
	while (at > line + 1 && !lines[at - 1]!.trim()) at--;
	return note.splice(at, 0, at > line + 1 ? ['', clean] : [clean]);
}

/** 期间名和旅行属于同一趟：属性里写了这个期间，或者没写期间但笔记名和期间名一样 */
export function sameTrip(trip: Pick<Trip, 'period' | 'name'>, spanName: string): boolean {
	const display = spanName.includes('/') ? spanName.slice(spanName.indexOf('/') + 1) : spanName;
	const own = trip.period.includes('/') ? trip.period.slice(trip.period.indexOf('/') + 1) : trip.period;
	return trip.period ? trip.period === spanName || own === display : trip.name === display;
}
