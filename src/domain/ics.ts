// RFC 5545 日历数据（Item 157）：把外部日历的 VEVENT 解析成按本地日期摆放的只读事件，
// 把 LexDays 日程写成标准 VEVENT（推送用）。纯函数，不碰 Obsidian，也不联网。
import { parseRepeat } from './repeat';
import type { Schedule } from './schedule';

// ---------- 通用：折行、属性行、转义 ----------

export interface IcsProperty { name: string; params: Record<string, string>; value: string }
export interface IcsComponent { name: string; props: IcsProperty[]; children: IcsComponent[] }

/** 展开折行：换行后紧跟空格或 Tab 的是上一行的续行（RFC 5545 3.1）。 */
export function unfoldIcs(text: string): string[] {
	return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n').filter((l) => l.length > 0);
}

/** 一行属性：NAME;PARAM=VAL;PARAM="quoted:value":value。格式不对返回 null。 */
export function parseContentLine(line: string): IcsProperty | null {
	const n = line.length;
	let i = 0;
	while (i < n && line[i] !== ';' && line[i] !== ':') i++;
	const name = line.slice(0, i).trim().toUpperCase();
	const params: Record<string, string> = {};
	while (i < n && line[i] === ';') {
		i++;
		let k = i;
		while (i < n && line[i] !== '=' && line[i] !== ';' && line[i] !== ':') i++;
		const key = line.slice(k, i).trim().toUpperCase();
		const values: string[] = [];
		if (line[i] === '=') {
			i++;
			for (;;) {
				if (line[i] === '"') {
					const close = line.indexOf('"', i + 1);
					if (close < 0) return null;
					values.push(line.slice(i + 1, close));
					i = close + 1;
				} else {
					k = i;
					while (i < n && line[i] !== ',' && line[i] !== ';' && line[i] !== ':') i++;
					values.push(line.slice(k, i));
				}
				if (line[i] !== ',') break;
				i++;
			}
		}
		if (key) params[key] = values.join(',');
	}
	if (line[i] !== ':' || !name) return null;
	return { name, params, value: line.slice(i + 1) };
}

/** 整份 .ics 拆成组件树（VCALENDAR → VEVENT / VTIMEZONE …）。 */
export function parseIcs(text: string): IcsComponent[] {
	const roots: IcsComponent[] = [];
	const stack: IcsComponent[] = [];
	for (const line of unfoldIcs(text)) {
		const p = parseContentLine(line);
		if (!p) continue;
		const top = stack[stack.length - 1];
		if (p.name === 'BEGIN') {
			const c: IcsComponent = { name: p.value.trim().toUpperCase(), props: [], children: [] };
			(top ? top.children : roots).push(c);
			stack.push(c);
		} else if (p.name === 'END') {
			const name = p.value.trim().toUpperCase();
			for (let k = stack.length - 1; k >= 0; k--) if (stack[k]!.name === name) { stack.length = k; break; }
		} else top?.props.push(p);
	}
	return roots;
}

export function unescapeText(value: string): string {
	return value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

export function escapeText(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** 按 UTF-8 字节折到每行不超过 75 字节，续行以一个空格开头；不拆开一个字符。 */
export function foldLine(line: string): string {
	const out: string[] = [];
	let cur = '';
	let bytes = 0;
	for (const ch of line) {
		const size = utf8Length(ch);
		const limit = out.length ? 74 : 75;
		if (bytes + size > limit) { out.push(cur); cur = ''; bytes = 0; }
		cur += ch;
		bytes += size;
	}
	out.push(cur);
	return out.join('\r\n ');
}

function utf8Length(ch: string): number {
	const c = ch.codePointAt(0)!;
	return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
}

// ---------- 稳定哈希和 LexDays 自己的 UID ----------

/** 两路 FNV-1a，16 位十六进制；同样的输入在任何设备上得到同样的结果。 */
export function stableHash(text: string): string {
	let a = 0x811c9dc5;
	let b = 0x9747b28c;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193);
		b = Math.imul(b ^ c, 0x5bd1e995);
		b ^= b >>> 13;
	}
	return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export const LEXDAYS_UID_DOMAIN = 'lexdays.local';
const LEXDAYS_UID = /^lexdays-[0-9a-f]{16}@lexdays\.local$/;

/** 只认本插件生成的 UID：lexdays-<16 位十六进制>@lexdays.local。 */
export function isLexDaysUid(uid: string): boolean {
	return LEXDAYS_UID.test(uid);
}

/** 拉取时过滤：凡是 lexdays- 开头的都当作本插件推出去的，不再显示第二遍。 */
export function looksLikeLexDaysUid(uid: string): boolean {
	return /^lexdays-/i.test(uid.trim());
}

// ---------- 日期与时区 ----------

interface Wall { y: number; m: number; d: number; h: number; mi: number; s: number }
interface IcsTime { wall: Wall; allDay: boolean; /** 'UTC'、IANA 时区名，或 null＝浮动时间 */ zone: string | null }

const DAY_MS = 86_400_000;
const dayNum = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
function fromDayNum(n: number): { y: number; m: number; d: number } {
	const x = new Date(n * DAY_MS);
	return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
}
/** 0＝周日 … 6＝周六 */
const weekdayOf = (n: number) => (((n + 4) % 7) + 7) % 7;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const p2 = (n: number) => String(n).padStart(2, '0');
const ymdOf = (w: { y: number; m: number; d: number }) => `${w.y}-${p2(w.m)}-${p2(w.d)}`;
const hmOf = (w: Wall) => `${p2(w.h)}:${p2(w.mi)}`;
function ymdToDayNum(s: string): number {
	const [y = 1970, m = 1, d = 1] = s.split('-').map(Number);
	return dayNum(y, m, d);
}

/** Windows / Outlook 常见的时区名 → IANA。 */
const WINDOWS_ZONES: Record<string, string> = {
	'China Standard Time': 'Asia/Shanghai', 'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul',
	'Taipei Standard Time': 'Asia/Taipei', 'Singapore Standard Time': 'Asia/Singapore',
	'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago',
	'Mountain Standard Time': 'America/Denver', 'Pacific Standard Time': 'America/Los_Angeles',
	'GMT Standard Time': 'Europe/London', 'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris',
	'UTC': 'UTC', 'Coordinated Universal Time': 'UTC',
	// 企业微信、国内日历常见的写法（CST 在国内日历里指北京时间）
	'CST': 'Asia/Shanghai', 'China Time': 'Asia/Shanghai', 'Beijing': 'Asia/Shanghai', 'PRC': 'Asia/Shanghai',
	'Asia/Beijing': 'Asia/Shanghai', 'Asia/Chongqing': 'Asia/Shanghai', 'Asia/Harbin': 'Asia/Shanghai',
};
const ZONE_ALIASES = new Map(Object.entries(WINDOWS_ZONES).map(([k, v]) => [k.toLowerCase(), v]));

/** 「GMT+8」「UTC+08:00」「(UTC+08:00) Beijing, …」这类固定偏移写法 → Etc/GMT-8（Etc 的正负号和习惯相反） */
function offsetZone(name: string): string | null {
	const m = /(?:GMT|UTC)\s*([+-])\s*(\d{1,2})(?::?00)?\b/i.exec(name);
	if (!m) return null;
	const h = Number(m[2]);
	if (h === 0) return 'UTC';
	if (h > 14) return null;
	return `Etc/GMT${m[1] === '+' ? '-' : '+'}${h}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat | null {
	if (formatters.has(zone)) return formatters.get(zone)!;
	try {
		const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
		formatters.set(zone, f);
		return f;
	} catch {
		return null;
	}
}

/** TZID 参数 → 可用的 IANA 时区；认不出来就按浮动时间处理（返回 null）。 */
export function resolveZone(tzid: string | undefined): string | null {
	if (!tzid) return null;
	const raw = tzid.trim().replace(/^"|"$/g, '').trim();
	const mapped = ZONE_ALIASES.get(raw.toLowerCase()) ?? raw;
	if (mapped.toUpperCase() === 'UTC' || mapped.toUpperCase() === 'GMT' || mapped === 'Etc/UTC') return 'UTC';
	if (formatter(mapped)) return mapped;
	// 「/mozilla.org/20050126_1/Asia/Shanghai」这类带前缀的写法：从后往前取能认出来的一段
	const parts = mapped.split('/').filter(Boolean);
	for (let k = 1; k < parts.length; k++) {
		const tail = parts.slice(k).join('/');
		if (tail.includes('/') && formatter(tail)) return tail;
	}
	return offsetZone(mapped);
}

function wallInZone(ms: number, zone: string): Wall {
	const parts: Record<string, number> = {};
	for (const p of formatter(zone)!.formatToParts(new Date(ms))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
	return { y: parts.year!, m: parts.month!, d: parts.day!, h: parts.hour! % 24, mi: parts.minute!, s: parts.second! };
}

function zoneOffset(ms: number, zone: string): number {
	const w = wallInZone(ms, zone);
	return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
}

/** 某个时区的钟面时间 → 绝对时刻。zone 为 null（浮动）时按目标时区 target（默认本机）的钟面算。 */
function wallToMs(w: Wall, zone: string | null, target?: string): number {
	const utc = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
	if (zone === 'UTC') return utc;
	const z = zone ?? target;
	if (!z) return new Date(w.y, w.m - 1, w.d, w.h, w.mi, w.s).getTime();
	let ms = utc - zoneOffset(utc, z);
	ms = utc - zoneOffset(ms, z);
	return ms;
}

function msToWall(ms: number, target?: string): Wall {
	if (target) return wallInZone(ms, target);
	const x = new Date(ms);
	return { y: x.getFullYear(), m: x.getMonth() + 1, d: x.getDate(), h: x.getHours(), mi: x.getMinutes(), s: x.getSeconds() };
}

function parseIcsTime(value: string, params: Record<string, string>): IcsTime | null {
	const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(value.trim());
	if (!m) return null;
	const allDay = !m[4];
	const wall: Wall = { y: +m[1]!, m: +m[2]!, d: +m[3]!, h: allDay ? 0 : +m[4]!, mi: allDay ? 0 : +m[5]!, s: m[6] ? +m[6] : 0 };
	if (wall.m < 1 || wall.m > 12 || wall.d < 1 || wall.d > daysInMonth(wall.y, wall.m)) return null;
	return { wall, allDay, zone: allDay ? null : m[7] ? 'UTC' : resolveZone(params.TZID) };
}

/** P1W、P1D、PT1H30M、-PT15M → 毫秒（天按 24 小时算） */
function parseDuration(value: string): number | null {
	const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(value.trim());
	if (!m) return null;
	const ms = ((+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * 86400 + +(m[4] ?? 0) * 3600 + +(m[5] ?? 0) * 60 + +(m[6] ?? 0)) * 1000;
	return m[1] === '-' ? -ms : ms;
}

// ---------- 重复规则 ----------

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

interface Rrule {
	freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
	interval: number;
	count?: number;
	until?: IcsTime;
	byday?: { n: number; wd: number }[];
	bymonthday?: number[];
	bymonth?: number[];
	bysetpos?: number[];
	wkst: number;
}

function parseRrule(value: string): Rrule | null {
	const parts: Record<string, string> = {};
	for (const kv of value.split(';')) {
		const [k, v] = kv.split('=');
		if (k && v !== undefined) parts[k.trim().toUpperCase()] = v.trim();
	}
	const freq = parts.FREQ?.toUpperCase();
	if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
	const ints = (s?: string) => s?.split(',').map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x) && x !== 0);
	const byday = parts.BYDAY?.split(',').map((x) => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(x.trim()))
		.filter((x): x is RegExpExecArray => !!x).map((x) => ({ n: x[1] ? parseInt(x[1], 10) : 0, wd: WEEKDAYS.indexOf(x[2]!.toUpperCase()) }));
	const interval = parseInt(parts.INTERVAL ?? '1', 10);
	const count = parts.COUNT ? parseInt(parts.COUNT, 10) : undefined;
	return {
		freq, interval: Number.isFinite(interval) && interval > 0 ? interval : 1,
		count: count && count > 0 ? count : undefined,
		until: parts.UNTIL ? parseIcsTime(parts.UNTIL, {}) ?? undefined : undefined,
		byday: byday?.length ? byday : undefined,
		bymonthday: ints(parts.BYMONTHDAY)?.length ? ints(parts.BYMONTHDAY) : undefined,
		bymonth: ints(parts.BYMONTH)?.filter((x) => x >= 1 && x <= 12).length ? ints(parts.BYMONTH)!.filter((x) => x >= 1 && x <= 12) : undefined,
		bysetpos: ints(parts.BYSETPOS)?.length ? ints(parts.BYSETPOS) : undefined,
		wkst: Math.max(0, WEEKDAYS.indexOf((parts.WKST ?? 'MO').toUpperCase())),
	};
}

function setpos(days: number[], pos?: number[]): number[] {
	if (!pos) return days;
	const out = pos.map((p) => (p > 0 ? days[p - 1] : days[days.length + p])).filter((x): x is number => x !== undefined);
	return [...new Set(out)].sort((a, b) => a - b);
}

/** 一个月里命中的日子（dayNum，升序） */
function monthDays(y: number, m: number, r: Rrule, defaultDay: number): number[] {
	const len = daysInMonth(y, m);
	const first = dayNum(y, m, 1);
	let days: number[] | null = null;
	if (r.bymonthday) days = r.bymonthday.map((d) => (d > 0 ? d : len + 1 + d)).filter((d) => d >= 1 && d <= len);
	if (r.byday) {
		const hits = new Set<number>();
		for (const { n, wd } of r.byday) {
			const all: number[] = [];
			for (let d = 1; d <= len; d++) if (weekdayOf(first + d - 1) === wd) all.push(d);
			if (!n) all.forEach((d) => hits.add(d));
			else { const pick = n > 0 ? all[n - 1] : all[all.length + n]; if (pick) hits.add(pick); }
		}
		days = days ? days.filter((d) => hits.has(d)) : [...hits];
	}
	if (!days) days = defaultDay <= len ? [defaultDay] : [];
	return [...new Set(days)].sort((a, b) => a - b).map((d) => first + d - 1);
}

/** 一年里按星期序号取（YEARLY 只写了 BYDAY 时，序号按全年算） */
function yearDays(y: number, r: Rrule): number[] {
	const first = dayNum(y, 1, 1);
	const len = dayNum(y + 1, 1, 1) - first;
	const hits = new Set<number>();
	for (const { n, wd } of r.byday ?? []) {
		const all: number[] = [];
		for (let k = 0; k < len; k++) if (weekdayOf(first + k) === wd) all.push(first + k);
		if (!n) all.forEach((d) => hits.add(d));
		else { const pick = n > 0 ? all[n - 1] : all[all.length + n]; if (pick !== undefined) hits.add(pick); }
	}
	return [...hits].sort((a, b) => a - b);
}

/** 从 DTSTART 起按规则逐个给出发生的那天（dayNum）；超过 limitDay 停。COUNT、UNTIL 在这里算。 */
function* expandDays(start: IcsTime, r: Rrule, limitDay: number, untilOk: (day: number) => boolean): Generator<number, void> {
	const s = start.wall;
	const startDay = dayNum(s.y, s.m, s.d);
	const ws0 = startDay - ((weekdayOf(startDay) - r.wkst + 7) % 7);
	let emitted = 0;
	for (let k = 0; k < 100_000; k++) {
		let periodStart: number;
		let days: number[];
		if (r.freq === 'DAILY') {
			periodStart = startDay + k * r.interval;
			days = [periodStart];
		} else if (r.freq === 'WEEKLY') {
			periodStart = ws0 + k * 7 * r.interval;
			const wds = r.byday ? r.byday.map((b) => b.wd) : [weekdayOf(startDay)];
			days = [...new Set(wds.map((wd) => periodStart + ((wd - r.wkst + 7) % 7)))].sort((a, b) => a - b);
		} else if (r.freq === 'MONTHLY') {
			const idx = s.y * 12 + (s.m - 1) + k * r.interval;
			const y = Math.floor(idx / 12), m = (idx % 12) + 1;
			periodStart = dayNum(y, m, 1);
			days = monthDays(y, m, r, s.d);
		} else {
			const y = s.y + k * r.interval;
			periodStart = dayNum(y, 1, 1);
			if (r.byday && !r.bymonth && !r.bymonthday) days = yearDays(y, r);
			else days = (r.bymonth ?? [s.m]).sort((a, b) => a - b).flatMap((m) => monthDays(y, m, r, s.d));
		}
		if (periodStart > limitDay) return;
		// YEARLY 的 BYMONTH 已在生成时用掉；其余频率把 BY* 当筛选条件
		if (r.freq !== 'YEARLY') days = days.filter((d) => {
			const c = fromDayNum(d);
			if (r.bymonth && !r.bymonth.includes(c.m)) return false;
			if (r.freq !== 'DAILY') return true;
			if (r.byday && !r.byday.some((b) => b.wd === weekdayOf(d))) return false;
			const len = daysInMonth(c.y, c.m);
			return !r.bymonthday || r.bymonthday.some((x) => (x > 0 ? x : len + 1 + x) === c.d);
		});
		if (r.freq !== 'DAILY') days = setpos(days, r.bysetpos);
		for (const day of days) {
			if (day < startDay) continue;
			if (day > limitDay || !untilOk(day)) return;
			yield day;
			emitted++;
			if (r.count && emitted >= r.count) return;
		}
	}
}

// ---------- 解析：外部事件 ----------

/** 外部日历的一次事件，已经换算到本地日期和钟点。全天事件的 endDate 是闭区间的最后一天。 */
export interface IcsEvent {
	uid: string;
	title: string;
	date: string;
	endDate?: string;
	start?: string;
	end?: string;
	allDay: boolean;
	location?: string;
	description?: string;
	/** 重复事件里的这一次：发生日期（本地） */
	occurrence?: string;
	/** 改过的那一次（RECURRENCE-ID）：原定的时刻，同一 UID 里唯一 */
	recurrenceId?: string;
}

export interface IcsParseOptions {
	/** 换算到哪个时区的钟面；不给就按本机时区 */
	timeZone?: string;
}

const prop = (c: IcsComponent, name: string) => c.props.find((p) => p.name === name);

function collectEvents(list: IcsComponent[], out: IcsComponent[] = []): IcsComponent[] {
	for (const c of list) {
		if (c.name === 'VEVENT') out.push(c);
		else collectEvents(c.children, out);
	}
	return out;
}

/** 解析一份或多份 VCALENDAR，给出落在 [from, to]（本地日期，含两端）里的事件；重复事件按窗口展开。 */
export function parseIcsEvents(text: string, range: { from: string; to: string }, options: IcsParseOptions = {}): IcsEvent[] {
	const tz = options.timeZone;
	const events = collectEvents(parseIcs(text));
	const overrides = new Map<string, Set<string>>();
	for (const ev of events) {
		const rid = prop(ev, 'RECURRENCE-ID');
		const uid = prop(ev, 'UID')?.value.trim() ?? '';
		const t = rid && parseIcsTime(rid.value, rid.params);
		if (!t) continue;
		const keys = overrides.get(uid) ?? new Set<string>();
		keys.add(instantKey(t, tz));
		overrides.set(uid, keys);
	}
	const fromDay = ymdToDayNum(range.from), toDay = ymdToDayNum(range.to);
	const out: IcsEvent[] = [];
	const cancelledMasters = new Set<string>();
	for (const ev of events) {
		const uid = prop(ev, 'UID')?.value.trim() ?? '';
		if (prop(ev, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED' && !prop(ev, 'RECURRENCE-ID')) cancelledMasters.add(uid);
	}
	for (const ev of events) {
		const uid = prop(ev, 'UID')?.value.trim() ?? '';
		if (cancelledMasters.has(uid)) continue;
		if (prop(ev, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED') continue;
		const dtstart = prop(ev, 'DTSTART');
		const start = dtstart && parseIcsTime(dtstart.value, dtstart.params);
		if (!start) continue;
		if (dtstart.params.VALUE?.toUpperCase() === 'DATE') start.allDay = true;
		const base = {
			uid, title: unescapeText(prop(ev, 'SUMMARY')?.value ?? '').trim(),
			location: optionalText(prop(ev, 'LOCATION')), description: optionalText(prop(ev, 'DESCRIPTION')),
		};
		const length = eventLength(ev, start, tz);
		const rruleProp = prop(ev, 'RRULE');
		const rule = !prop(ev, 'RECURRENCE-ID') && rruleProp ? parseRrule(rruleProp.value) : null;
		if (!rule) {
			const one = toEvent(base, start.wall, start, length, tz);
			const rid = prop(ev, 'RECURRENCE-ID');
			const ridTime = rid && parseIcsTime(rid.value, rid.params);
			if (ridTime) one.recurrenceId = instantKey(ridTime, tz);
			if (overlaps(one, fromDay, toDay)) out.push(one);
			continue;
		}
		const skipMs = new Set<string>(overrides.get(uid) ?? []);
		const skipDays = new Set<number>();
		for (const ex of ev.props.filter((p) => p.name === 'EXDATE')) {
			for (const v of ex.value.split(',')) {
				const t = parseIcsTime(v, ex.params);
				if (!t) continue;
				if (t.allDay) skipDays.add(dayNum(t.wall.y, t.wall.m, t.wall.d));
				else skipMs.add(instantKey(t, tz));
			}
		}
		const until = rule.until;
		const untilOk = (day: number) => {
			if (!until) return true;
			if (until.allDay || start.allDay) return day <= dayNum(until.wall.y, until.wall.m, until.wall.d);
			const c = fromDayNum(day);
			return wallToMs({ ...start.wall, ...c }, start.zone, tz) <= wallToMs(until.wall, until.zone, tz);
		};
		// 源时区和本地时区差不到两天；多算两天，最后按本地日期再筛一次
		for (const day of expandDays(start, rule, toDay + 2, untilOk)) {
			const wall: Wall = { ...start.wall, ...fromDayNum(day) };
			if (skipDays.has(day) || skipMs.has(instantKey({ ...start, wall }, tz))) continue;
			const one = toEvent(base, wall, start, length, tz);
			one.occurrence = one.date;
			if (overlaps(one, fromDay, toDay)) out.push(one);
		}
	}
	return out.sort((a, b) => (a.date + (a.allDay ? '' : a.start ?? '')).localeCompare(b.date + (b.allDay ? '' : b.start ?? '')));
}

function optionalText(p: IcsProperty | undefined): string | undefined {
	const text = p ? unescapeText(p.value).trim() : '';
	return text || undefined;
}

function instantKey(t: IcsTime, tz?: string): string {
	return t.allDay ? `d${dayNum(t.wall.y, t.wall.m, t.wall.d)}` : String(wallToMs(t.wall, t.zone, tz));
}

/** 全天事件：天数；带时刻的：毫秒 */
function eventLength(ev: IcsComponent, start: IcsTime, tz?: string): number {
	const dtend = prop(ev, 'DTEND');
	const end = dtend && parseIcsTime(dtend.value, dtend.params);
	if (end) {
		if (start.allDay) return dayNum(end.wall.y, end.wall.m, end.wall.d) - dayNum(start.wall.y, start.wall.m, start.wall.d);
		return wallToMs(end.wall, end.zone, tz) - wallToMs(start.wall, start.zone, tz);
	}
	const duration = prop(ev, 'DURATION');
	const ms = duration ? parseDuration(duration.value) : null;
	if (ms !== null) return start.allDay ? Math.round(ms / DAY_MS) : ms;
	return start.allDay ? 1 : 0;
}

function toEvent(base: Pick<IcsEvent, 'uid' | 'title' | 'location' | 'description'>, wall: Wall, start: IcsTime, length: number, tz?: string): IcsEvent {
	const extra = { ...(base.location ? { location: base.location } : {}), ...(base.description ? { description: base.description } : {}) };
	if (start.allDay) {
		// RFC 5545：全天事件的 DTEND 是「不含」的那天；LexDays 用闭区间，所以减一天
		const first = dayNum(wall.y, wall.m, wall.d);
		const last = first + Math.max(1, length) - 1;
		const date = ymdOf(wall);
		return { uid: base.uid, title: base.title, date, ...(last > first ? { endDate: ymdOf(fromDayNum(last)) } : {}), allDay: true, ...extra };
	}
	const startMs = wallToMs(wall, start.zone, tz);
	const s = msToWall(startMs, tz);
	const date = ymdOf(s);
	const ev: IcsEvent = { uid: base.uid, title: base.title, date, start: hmOf(s), allDay: false, ...extra };
	if (length > 0) {
		const e = msToWall(startMs + length, tz);
		const endDay = ymdOf(e);
		if (endDay === date) ev.end = hmOf(e);
		else if (e.h === 0 && e.mi === 0 && dayNum(e.y, e.m, e.d) - dayNum(s.y, s.m, s.d) === 1) ev.end = '23:59';
		else { ev.end = hmOf(e); ev.endDate = endDay; }
	}
	return ev;
}

function overlaps(ev: IcsEvent, fromDay: number, toDay: number): boolean {
	return ymdToDayNum(ev.date) <= toDay && ymdToDayNum(ev.endDate ?? ev.date) >= fromDay;
}

// ---------- 序列化：LexDays 日程 → VEVENT ----------

/** 推送用的一条 LexDays 日程；identity 决定 UID，改了 identity 就是另一条事件。 */
export interface LexDaysIcsEvent {
	identity: string;
	title: string;
	/** 第一天（重复日程为起始那次） */
	date: string;
	start: string;
	end?: string;
	endDate?: string;
	/** RFC 5545 RRULE 值，不含「RRULE:」 */
	rrule?: string;
	/** 跳过的那几次（本地日期） */
	exdates?: string[];
}

export interface IcsSerializeOptions {
	/** 写 DTSTAMP 用 */
	now?: Date;
	/** 日程钟点所在的时区；不给就用本机时区 */
	timeZone?: string;
}

export function lexDaysUid(identity: string): string {
	return `lexdays-${stableHash(identity)}@${LEXDAYS_UID_DOMAIN}`;
}

const compact = (ymd: string) => ymd.replace(/-/g, '');
const localStamp = (ymd: string, hm: string) => `${compact(ymd)}T${hm.replace(':', '')}00`;
function utcStamp(ms: number): string {
	const x = new Date(ms);
	return `${x.getUTCFullYear()}${p2(x.getUTCMonth() + 1)}${p2(x.getUTCDate())}T${p2(x.getUTCHours())}${p2(x.getUTCMinutes())}${p2(x.getUTCSeconds())}Z`;
}
function hostZone(): string {
	return new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone || 'UTC';
}

/** 某一时刻在给定时区（不给就是本机）是哪一天 */
export function zonedYmd(at: Date, timeZone?: string): string {
	return ymdOf(msToWall(at.getTime(), timeZone && formatter(timeZone) ? timeZone : undefined));
}
function wallOf(ymd: string, hm: string): Wall {
	const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
	const [h = 0, mi = 0] = hm.split(':').map(Number);
	return { y, m, d, h, mi, s: 0 };
}
function offsetText(ms: number): string {
	const sign = ms < 0 ? '-' : '+';
	const min = Math.round(Math.abs(ms) / 60000);
	return `${sign}${p2(Math.floor(min / 60))}${p2(min % 60)}`;
}

/** LexDays 的重复写法（every 2 weeks until …）→ RRULE；不认识的返回 null。 */
export function repeatToRrule(rule: string, anchor: string, timeZone?: string): string | null {
	const r = parseRepeat(rule);
	if (!r || r.whenDone) return null;
	const parts: string[] = [];
	const day = Number(anchor.slice(8, 10));
	if (r.unit === 'day') parts.push('FREQ=DAILY');
	else if (r.unit === 'weekday') parts.push('FREQ=WEEKLY', 'BYDAY=MO,TU,WE,TH,FR');
	else if (r.unit === 'week') parts.push('FREQ=WEEKLY');
	else if (r.unit === 'month') {
		parts.push('FREQ=MONTHLY');
		// LexDays 遇到短月取月末；RFC 默认跳过那个月，用 BYSETPOS=-1 取「不超过该日的最后一天」
		if (day >= 29) parts.push(`BYMONTHDAY=${Array.from({ length: day - 27 }, (_, k) => 28 + k).join(',')}`, 'BYSETPOS=-1');
	} else {
		parts.push('FREQ=YEARLY');
		if (anchor.slice(5) === '02-29') parts.push('BYMONTH=2', 'BYMONTHDAY=28,29', 'BYSETPOS=-1');
	}
	if (r.every > 1 && r.unit !== 'weekday') parts.push(`INTERVAL=${r.every}`);
	if (r.until) parts.push(`UNTIL=${utcStamp(wallToMs(wallOf(r.until, '23:59'), timeZone ?? hostZone()) + 59_000)}`);
	return parts.join(';');
}

/** 名字里的 [[链接|别名]] 只留显示的字。 */
function plainTitle(title: string): string {
	return title.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, (_, t: string) => t.split('/').pop()!).trim();
}

function veventLines(ev: LexDaysIcsEvent, zone: string, now: Date): string[] {
	const startWall = wallOf(ev.date, ev.start);
	const endDate = ev.endDate && ev.endDate > ev.date ? ev.endDate : ev.date;
	let endStamp: string;
	if (ev.end && (endDate > ev.date || ev.end > ev.start)) endStamp = localStamp(endDate, ev.end);
	else {
		// 没写结束（或结束不晚于开始）：和时间轴一样按 1 小时算
		const e = msToWall(wallToMs(startWall, zone) + 3_600_000, zone);
		endStamp = localStamp(ymdOf(e), hmOf(e));
	}
	const lines = [
		'BEGIN:VEVENT',
		`UID:${lexDaysUid(ev.identity)}`,
		`DTSTAMP:${utcStamp(now.getTime())}`,
		`DTSTART;TZID=${zone}:${localStamp(ev.date, ev.start)}`,
		`DTEND;TZID=${zone}:${endStamp}`,
		`SUMMARY:${escapeText(plainTitle(ev.title))}`,
	];
	if (ev.rrule) lines.push(`RRULE:${ev.rrule}`);
	if (ev.rrule && ev.exdates?.length) lines.push(`EXDATE;TZID=${zone}:${[...ev.exdates].sort().map((d) => localStamp(d, ev.start)).join(',')}`);
	lines.push('END:VEVENT');
	return lines;
}

function vtimezoneLines(zone: string, at: number): string[] {
	if (zone === 'UTC') return [];
	const offset = offsetText(zoneOffset(at, zone));
	return ['BEGIN:VTIMEZONE', `TZID:${zone}`, 'BEGIN:STANDARD', 'DTSTART:19700101T000000',
		`TZOFFSETFROM:${offset}`, `TZOFFSETTO:${offset}`, 'END:STANDARD', 'END:VTIMEZONE'];
}

/**
 * 日程 → 一份 VCALENDAR（CRLF 换行、75 字节折行）。钟点按 TZID 写，附一段最简 VTIMEZONE；
 * 服务器按 IANA 时区名换算夏令时，本插件解析时也只认 TZID。
 */
export function serializeScheduleToIcs(events: LexDaysIcsEvent[], options: IcsSerializeOptions = {}): string {
	const zone = options.timeZone ?? hostZone();
	const now = options.now ?? new Date();
	const first = events[0];
	const at = first ? wallToMs(wallOf(first.date, first.start), zone) : now.getTime();
	const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//LexDays//LexDays//EN', 'CALSCALE:GREGORIAN',
		...vtimezoneLines(zone, at), ...events.flatMap((ev) => veventLines(ev, zone, now)), 'END:VCALENDAR'];
	return lines.map(foldLine).join('\r\n') + '\r\n';
}

/** 内容指纹：去掉每次都会变的 DTSTAMP，内容没变指纹就不变。 */
export function icsContentHash(ics: string): string {
	return stableHash(unfoldIcs(ics).filter((l) => !/^DTSTAMP[:;]/i.test(l)).join('\n'));
}

// ---------- LexDays 日程 → 推送清单 ----------

export interface ScheduleSeries { schedule: Schedule; rule: string; skips: Iterable<string> }

/**
 * 单次日程按「来源笔记 + 日期 + 名字」、重复日程按「规则所在笔记 + 起始日 + 名字」定身份；
 * 同一身份出现两次时依次加序号，保证 UID 不撞。namespace 用来区分不同的库。
 */
export function lexDaysEvents(once: Schedule[], series: ScheduleSeries[], namespace = '', timeZone?: string): LexDaysIcsEvent[] {
	const seen = new Map<string, number>();
	const unique = (key: string) => {
		const n = seen.get(key) ?? 0;
		seen.set(key, n + 1);
		return n ? `${key}#${n}` : key;
	};
	const out: LexDaysIcsEvent[] = [];
	for (const s of once) {
		if (s.series) continue;
		out.push({ identity: unique(`${namespace}|once|${s.path ?? ''}|${s.date}|${s.title}`), title: s.title, date: s.date,
			start: s.start, ...(s.end ? { end: s.end } : {}), ...(s.endDate ? { endDate: s.endDate } : {}) });
	}
	for (const row of series) {
		const s = row.schedule;
		const rrule = repeatToRrule(row.rule, s.date, timeZone);
		if (!rrule) continue;
		const exdates = [...row.skips].sort();
		out.push({ identity: unique(`${namespace}|series|${s.path ?? ''}|${s.date}|${s.title}`), title: s.title, date: s.date,
			start: s.start, ...(s.end ? { end: s.end } : {}), ...(s.endDate ? { endDate: s.endDate } : {}), rrule,
			...(exdates.length ? { exdates } : {}) });
	}
	return out;
}
