// CalDAV 客户端（RFC 4791 / RFC 6764）：发现日历、按时间窗口取事件、写入和删除单个 .ics。
// 网络只经可注入的 Transport；插件里用 transport.ts 包的 Obsidian requestUrl，桌面和手机都能跑。
import { NS, child, children, hrefIn, parseMultistatus, propOf, type DavResponse } from './xml';

export interface HttpRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: string;
}
export interface HttpResponse {
	status: number;
	headers: Record<string, string>;
	text: string;
}
/** 发一次请求，不自动跟随重定向也行；网络不通时抛错。 */
export type Transport = (req: HttpRequest) => Promise<HttpResponse>;

/** 错误分级：界面按 code 给用户能懂的话，不把服务器原文甩出去。 */
export type CalDavErrorCode = 'auth' | 'unreachable' | 'not-caldav' | 'not-found' | 'conflict' | 'server' | 'insecure-url';

export class CalDavError extends Error {
	constructor(readonly code: CalDavErrorCode, readonly status?: number) {
		super(`CalDAV ${code}${status ? ` (${status})` : ''}`);
		this.name = 'CalDavError';
	}
}

/** 内置服务商允许跟随重定向去的官方域名（含子域）；别的域名一律不跟，密码不外带 */
export const PRESET_DOMAINS = {
	icloud: ['icloud.com'],
	wecom: ['wecom.work'],
	feishu: ['feishu.cn'],
	dingtalk: ['dingtalk.com'],
} as const satisfies Record<Exclude<CalDavPreset, 'custom'>, readonly string[]>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** 只许 https；本机地址（localhost、127.0.0.1、[::1]）才许 http。其余一律 insecure-url，请求不发出去。 */
export function assertSecureUrl(url: string): URL {
	let u: URL;
	try { u = new URL(url); } catch { throw new CalDavError('not-caldav'); }
	if (u.protocol === 'https:') return u;
	if (u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname.toLowerCase())) return u;
	throw new CalDavError('insecure-url');
}

/** host 是 domain 本身或它的子域（严格按点分隔比较，cal.company.com.cn 不会被当成 evil.com.cn 的同站） */
export function hostInDomain(host: string, domain: string): boolean {
	const h = host.toLowerCase().replace(/\.$/, '');
	return h === domain || h.endsWith(`.${domain}`);
}

/**
 * 带密码的请求能不能跟着重定向走：任何时候都不许从 https 降到 http；
 * 内置服务商只跟到自己的官方域名；自填服务器只跟同一个主机名。
 */
export function redirectAllowed(preset: CalDavPreset, from: string, to: string): boolean {
	const a = new URL(from), b = new URL(to);
	if (a.protocol === 'https:' && b.protocol !== 'https:') return false;
	if (preset === 'custom') return a.hostname.toLowerCase() === b.hostname.toLowerCase();
	return PRESET_DOMAINS[preset].some((d) => hostInDomain(b.hostname, d));
}

/** 服务商：四个内置的固定地址，custom 由用户填服务器地址 */
export type CalDavPreset = 'icloud' | 'wecom' | 'feishu' | 'dingtalk' | 'custom';
export const PRESET_SERVERS = {
	icloud: 'https://caldav.icloud.com/',
	wecom: 'https://caldav.wecom.work/',
	feishu: 'https://caldav.feishu.cn/',
	dingtalk: 'https://calendar.dingtalk.com/',
} as const satisfies Record<Exclude<CalDavPreset, 'custom'>, string>;
export const CALDAV_PRESETS: readonly CalDavPreset[] = ['icloud', 'wecom', 'feishu', 'dingtalk', 'custom'];

export function isCalDavPreset(v: unknown): v is CalDavPreset {
	return CALDAV_PRESETS.includes(v as CalDavPreset);
}
export interface CalDavAccount {
	preset: CalDavPreset;
	/** custom 时用；内置服务商固定走 PRESET_SERVERS 里的地址 */
	serverUrl: string;
	username: string;
}

export interface CalendarInfo {
	url: string;
	name: string;
	color?: string;
	ctag?: string;
	readOnly?: boolean;
}

/** 只有完整读到日历列表后，才把实际通过认证的用户名交给设置页保存。 */
export interface CalendarDiscovery {
	username: string;
	calendars: CalendarInfo[];
}

/** 邮箱只去首尾空白。手机号的不同写法只用于 iCloud 首次认证，不改已保存的同步凭据。 */
export function icloudUsernames(value: string): string[] {
	const user = value.trim();
	if (user.includes('@')) {
		return /^[^\s@:.]+(?:\.[^\s@:.]+)*@[^\s@:.]+(?:\.[^\s@:.]+)+$/.test(user) ? [user] : [];
	}
	const phone = user.replace(/[\s()（）-]/g, '');
	if (!/^\+?\d{7,15}$/.test(phone)) return [];
	const mainland = /^(?:\+?86)?(1[3-9]\d{9})$/.exec(phone)?.[1];
	if (mainland) return ['+86' + mainland, mainland, '86' + mainland];
	return phone.startsWith('+') ? [phone, phone.slice(1)] : [phone];
}

export interface RemoteEvent {
	href: string;
	etag?: string;
	ics: string;
}

export interface EventRef {
	href: string;
	etag?: string;
	uid: string;
}

/** 本插件写入的资源名：lexdays-<16 位十六进制>.ics */
const LEXDAYS_FILE = /^lexdays-([0-9a-f]{16})\.ics$/;

/** 地址最后一段是不是本插件的 .ics */
export function isLexDaysHref(href: string): boolean {
	return LEXDAYS_FILE.test(lastSegment(href));
}

export function lexDaysHref(calendarUrl: string, uid: string): string {
	const local = uid.replace(/@.*$/, '');
	return new URL(`${encodeURIComponent(local)}.ics`, withSlash(calendarUrl)).href;
}

function lastSegment(href: string): string {
	let path = href;
	try { path = new URL(href, 'https://x.invalid/').pathname; } catch { /* 原样用 */ }
	const seg = path.replace(/\/+$/, '').split('/').pop() ?? '';
	try { return decodeURIComponent(seg); } catch { return seg; }
}

const withSlash = (url: string) => (url.endsWith('/') ? url : `${url}/`);

function header(headers: Record<string, string>, name: string): string | undefined {
	const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
	return key ? headers[key] : undefined;
}

function basicAuth(user: string, password: string): string {
	const bytes = new TextEncoder().encode(`${user}:${password}`);
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return `Basic ${btoa(bin)}`;
}

const PROPFIND_PRINCIPAL = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:current-user-principal/><c:calendar-home-set/><d:resourcetype/></d:prop>
</d:propfind>`;

const PROPFIND_HOME = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-home-set/></d:prop>
</d:propfind>`;

const PROPFIND_CALENDARS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:a="http://apple.com/ns/ical/">
  <d:prop>
    <d:resourcetype/><d:displayname/><a:calendar-color/><cs:getctag/><d:sync-token/>
    <c:supported-calendar-component-set/><d:current-user-privilege-set/>
  </d:prop>
</d:propfind>`;

const PROPFIND_ETAGS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:resourcetype/></d:prop></d:propfind>`;

/** 查询窗口的 UTC 写法；前后各多留一天，时区换算后的边界事件不漏，解析时再按本地日期筛。 */
function utcRange(range: { from: string; to: string }): { start: string; end: string } {
	const shift = (ymd: string, days: number) => {
		const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
		const x = new Date(Date.UTC(y, m - 1, d + days));
		return `${x.getUTCFullYear()}${String(x.getUTCMonth() + 1).padStart(2, '0')}${String(x.getUTCDate()).padStart(2, '0')}T000000Z`;
	};
	return { start: shift(range.from, -1), end: shift(range.to, 2) };
}

/** 时间窗口查询为空时，最多列出多少条再取内容；批量取内容每批几条；逐个 GET 同时几个 */
const FALLBACK_MAX = 300;
const MULTIGET_BATCH = 50;
const GET_CONCURRENCY = 5;

const xmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 同一个资源的比较键：只看路径（去掉末尾斜杠），不看主机写法 */
function samePath(url: string): string {
	try { return new URL(url).pathname.replace(/\/+$/, ''); } catch { return url.replace(/\/+$/, ''); }
}

/** multistatus 里的条目 → 带内容的事件、只有地址的条目（跳过日历自己和子目录） */
function collectEvents(items: readonly DavResponse[], base: string, self: string): { got: RemoteEvent[]; missing: string[] } {
	const got: RemoteEvent[] = [];
	const missing: string[] = [];
	for (const r of items) {
		const href = new URL(r.href, base).href;
		if (samePath(href) === self || isCollection(r)) continue;
		const ics = propOf(r, NS.caldav, 'calendar-data')?.text;
		const etag = propOf(r, NS.dav, 'getetag')?.text.trim() || undefined;
		if (ics?.trim()) got.push({ href, ...(etag ? { etag } : {}), ics });
		else missing.push(href);
	}
	return { got, missing };
}

function isCollection(r: DavResponse): boolean {
	return !!child(propOf(r, NS.dav, 'resourcetype'), NS.dav, 'collection');
}

function calendarMultiget(hrefs: readonly string[]): string {
	return `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
${hrefs.map((h) => `  <d:href>${xmlText(new URL(h).pathname)}</d:href>`).join('\n')}
</c:calendar-multiget>`;
}

/** 带时间窗口的 calendar-query；range 为 null 时不带窗口，取日历里全部事件 */
function calendarQuery(range: { from: string; to: string } | null): string {
	const filter = range
		? (() => { const { start, end } = utcRange(range); return `<c:comp-filter name="VEVENT">
    <c:time-range start="${start}" end="${end}"/>
  </c:comp-filter>`; })()
		: '<c:comp-filter name="VEVENT"/>';
	return `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR">${filter}</c:comp-filter></c:filter>
</c:calendar-query>`;
}

/**
 * 兜底请求出错时：第一步查询已经 207 通过了认证，之后的 403 只说明服务器不让用这种方法，不是密码错；
 * 只有 401 才当认证失败报出去，其余一律安静放弃这条兜底。
 */
function rethrowIfSignedOut(e: unknown): void {
	if (e instanceof CalDavError && e.code === 'auth' && e.status === 401) throw e;
}

/** iCloud 手机号只在入口核验。重定向保留当前用户名，也占用一次入口请求。 */
interface PhoneEntry {
	requestsLeft: number;
	redirected: boolean;
}

export class CalDavClient {
	constructor(private transport: Transport, private timeoutMs = 30_000) {}

	/** 发请求：跟随重定向（最多 5 次）、超时、把认证失败和网络不通归类。返回最终地址。 */
	private async send(account: CalDavAccount, password: string, req: HttpRequest, entry?: PhoneEntry): Promise<HttpResponse & { url: string }> {
		let url = req.url;
		for (let hop = 0; hop < 6; hop++) {
			if (entry && entry.requestsLeft-- <= 0) throw new CalDavError('not-caldav');
			assertSecureUrl(url);
			const headers = { ...req.headers, Authorization: basicAuth(account.username, password) };
			let res: HttpResponse;
			try {
				res = await this.withTimeout(this.transport({ ...req, url, headers }));
			} catch (e) {
				if (e instanceof CalDavError) throw e;
				throw new CalDavError('unreachable');
			}
			const location = header(res.headers, 'location');
			if ([301, 302, 303, 307, 308].includes(res.status) && location) {
				let next: string;
				try { next = new URL(location, url).href; } catch { throw new CalDavError('not-caldav', res.status); }
				// 先查协议：降到 http 的明确报 insecure-url；去别的站点的报 not-caldav，都不带着密码跟过去
				const target = new URL(next);
				if (new URL(url).protocol === 'https:' && target.protocol !== 'https:') throw new CalDavError('insecure-url', res.status);
				assertSecureUrl(next);
				if (!redirectAllowed(account.preset, url, next)) throw new CalDavError('not-caldav', res.status);
				if (entry) entry.redirected = true;
				url = next;
				continue;
			}
			if (res.status === 401 || res.status === 403) throw new CalDavError('auth', res.status);
			return { ...res, url };
		}
		throw new CalDavError('not-caldav');
	}

	private withTimeout<T>(p: Promise<T>): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new CalDavError('unreachable')), this.timeoutMs);
			p.then((v) => { window.clearTimeout(timer); resolve(v); }, (e: unknown) => { window.clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); });
		});
	}

	private async propfind(account: CalDavAccount, password: string, url: string, depth: '0' | '1', body: string, entry?: PhoneEntry): Promise<{ url: string; items: DavResponse[] } | null> {
		const res = await this.send(account, password, {
			url, method: 'PROPFIND', headers: { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' }, body,
		}, entry);
		if (res.status !== 207 && !(account.preset === 'icloud' && res.status === 200)) {
			if (res.status >= 500 || res.status === 429) throw new CalDavError('server', res.status);
			if (account.preset === 'icloud') throw new CalDavError('not-caldav', res.status);
			return null;
		}
		const items = parseMultistatus(res.text);
		// 200 也可能是普通网页，不能当作认证失败再换账号，或当作空日历列表。
		if (!items && account.preset === 'icloud') throw new CalDavError('not-caldav', res.status);
		return items ? { url: res.url, items } : null;
	}

	/** 账号下所有能放事件（VEVENT）的日历。 */
	async discoverCalendars(input: CalDavAccount, password: string): Promise<CalendarDiscovery> {
		const { home, account } = await this.findHome(input, password);
		const listing = await this.propfind(account, password, home, '1', PROPFIND_CALENDARS);
		if (!listing) throw new CalDavError('not-caldav');
		const homePath = new URL(listing.url).pathname.replace(/\/+$/, '');
		const out: CalendarInfo[] = [];
		for (const r of listing.items) {
			const url = new URL(r.href, listing.url).href;
			if (new URL(url).pathname.replace(/\/+$/, '') === homePath) continue;
			if (!child(propOf(r, NS.dav, 'resourcetype'), NS.caldav, 'calendar')) continue;
			// 没写支持哪些组件的，当作支持 VEVENT
			const comps = children(propOf(r, NS.caldav, 'supported-calendar-component-set'), NS.caldav, 'comp');
			if (comps.length && !comps.some((c) => c.attrs.name?.toUpperCase() === 'VEVENT')) continue;
			const name = propOf(r, NS.dav, 'displayname')?.text.trim() || lastSegment(url);
			const color = normalizeColor(propOf(r, NS.apple, 'calendar-color')?.text);
			const ctag = (propOf(r, NS.cs, 'getctag') ?? propOf(r, NS.dav, 'sync-token'))?.text.trim() || undefined;
			const privileges = propOf(r, NS.dav, 'current-user-privilege-set');
			const canWrite = !privileges || children(privileges, NS.dav, 'privilege')
				.some((p) => p.children.some((c) => c.ns === NS.dav && ['write', 'write-content', 'all', 'bind'].includes(c.name)));
			out.push({ url, name, ...(color ? { color } : {}), ...(ctag ? { ctag } : {}), ...(canWrite ? {} : { readOnly: true }) });
		}
		return { username: account.username, calendars: out };
	}

	/**
	 * 找日历主目录：current-user-principal → calendar-home-set。入口按 RFC 6764：
	 * 只给了域名（或根路径、或内置服务商）时先试 /.well-known/caldav，不行再试根路径；给了具体路径时先试它，再试 /.well-known/caldav。
	 * iCloud 只走 well-known，只有该入口直接回 401 才能试下一种手机号写法。
	 * 其他服务商的入口回 403 / 404 / 405 / 501 时换下一个，两个入口都 403 也算认证失败。
	 * 实测（2026-12）：企业微信 / 403、well-known 401；钉钉 / 405、well-known 302 → /dav/principals/；飞书 well-known 404、/ 401；iCloud 两处都 401。
	 */
	private async findHome(input: CalDavAccount, password: string): Promise<{ home: string; account: CalDavAccount }> {
		const icloud = input.preset === 'icloud';
		const usernames = icloud ? icloudUsernames(input.username) : [input.username];
		const entry = icloud && !input.username.includes('@') ? { requestsLeft: usernames.length, redirected: false } : undefined;
		const username = usernames.shift();
		if (!username) throw new CalDavError('auth');
		const account = { ...input, username };
		const base = account.preset === 'custom' ? normalizeServer(account.serverUrl) : PRESET_SERVERS[account.preset];
		if (!base) throw new CalDavError(hasUserInfo(account.serverUrl) ? 'insecure-url' : 'not-caldav');
		const root = new URL('/', base).href;
		const wellKnown = new URL('/.well-known/caldav', base).href;
		const atRoot = new URL(base).pathname.replace(/\/+$/, '') === '';
		const tries = icloud ? [wellKnown] : atRoot ? [wellKnown, root] : [base, wellKnown];
		const findPrincipal = async (start: string) => {
			for (;;) {
				try {
					return await this.propfind(account, password, start, '0', PROPFIND_PRINCIPAL, entry);
				} catch (e) {
					if (!entry || entry.redirected || !(e instanceof CalDavError) || e.code !== 'auth' || e.status !== 401 || !usernames.length) throw e;
					account.username = usernames.shift()!;
				}
			}
		};
		let forbidden = 0;
		for (const start of tries) {
			let first: Awaited<ReturnType<CalDavClient['propfind']>>;
			try {
				first = await findPrincipal(start);
			} catch (e) {
				if (!icloud && e instanceof CalDavError && (e.status === 403 || e.status === 501)) {
					if (e.status === 403) forbidden++;
					continue;
				}
				throw e;
			}
			if (!first) continue;
			const own = first.items[0];
			const directHome = own && hrefIn(propOf(own, NS.caldav, 'calendar-home-set'));
			if (directHome) return { home: new URL(directHome, first.url).href, account };
			const principalHref = own && hrefIn(propOf(own, NS.dav, 'current-user-principal'));
			if (principalHref) {
				const principal = new URL(principalHref, first.url).href;
				const second = await this.propfind(account, password, principal, '0', PROPFIND_HOME);
				const home = second?.items[0] && hrefIn(propOf(second.items[0], NS.caldav, 'calendar-home-set'));
				if (home && second) return { home: new URL(home, second.url).href, account };
				if (second) return { home: principal, account };
			}
			// 给的地址本身就是日历主目录（Radicale 等）
			if (start !== wellKnown) return { home: first.url, account };
		}
		if (forbidden === tries.length) throw new CalDavError('auth', 403);
		throw new CalDavError('not-caldav');
	}

	/**
	 * 取日历里与窗口相交的事件（含原始 .ics 和 ETag）。
	 * 先发带时间窗口的 calendar-query。有的服务器（企业微信、QQ 邮箱一类）只回地址不回内容，或者对时间窗口查询回空：
	 * 只回地址的用 calendar-multiget 批量补内容，还缺就逐个 GET；整个查询为空时，列出日历里的全部条目（最多 FALLBACK_MAX 条）再取内容，
	 * 时间窗口交给本地解析时筛。
	 */
	async fetchEvents(account: CalDavAccount, password: string, calendarUrl: string, range: { from: string; to: string }): Promise<RemoteEvent[]> {
		const res = await this.send(account, password, {
			url: calendarUrl, method: 'REPORT', headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, body: calendarQuery(range),
		});
		if (res.status === 404) throw new CalDavError('not-found', 404);
		if (res.status !== 207) throw new CalDavError(res.status >= 500 ? 'server' : 'not-caldav', res.status);
		const items = parseMultistatus(res.text);
		if (!items) throw new CalDavError('not-caldav', res.status);
		const self = samePath(res.url);
		let { got, missing } = collectEvents(items, res.url, self);
		const stats = { rangeQuery: got.length + missing.length, fullQuery: 0, propfind: 0, multiget: 0, get: 0 };
		if (!got.length && !missing.length) {
			// 窗口查询为空：先试不带窗口的查询（不少禁用 PROPFIND 的服务器支持），还空再列目录
			({ got, missing } = await this.fullQuery(account, password, res.url, self));
			stats.fullQuery = got.length + missing.length;
			if (!got.length && !missing.length) {
				missing = await this.listResources(account, password, res.url, self);
				stats.propfind = missing.length;
			}
		}
		if (missing.length) got.push(...await this.fetchByHref(account, password, res.url, missing, stats));
		if (stats.fullQuery || stats.propfind || stats.multiget || stats.get || !got.length) {
			// 真机排查用：只有条数，不含地址、账号和日程内容
			console.debug(`[LexDays CalDAV] rangeQuery=${stats.rangeQuery} fullQuery=${stats.fullQuery} propfind=${stats.propfind} multiget=${stats.multiget} get=${stats.get}`);
		}
		return got;
	}

	/** 不带时间窗口的 calendar-query；不支持就当没有（401 除外） */
	private async fullQuery(account: CalDavAccount, password: string, calendarUrl: string, self: string): Promise<{ got: RemoteEvent[]; missing: string[] }> {
		try {
			const res = await this.send(account, password, {
				url: calendarUrl, method: 'REPORT', headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, body: calendarQuery(null),
			});
			const items = res.status === 207 ? parseMultistatus(res.text) : null;
			if (items) return collectEvents(items, res.url, self);
		} catch (e) {
			rethrowIfSignedOut(e);
		}
		return { got: [], missing: [] };
	}

	/** 日历里的全部条目地址（不含日历自己和子目录），最多 FALLBACK_MAX 条；列不出来就当没有 */
	private async listResources(account: CalDavAccount, password: string, calendarUrl: string, self: string): Promise<string[]> {
		let listing;
		try {
			listing = await this.propfind(account, password, calendarUrl, '1', PROPFIND_ETAGS);
		} catch (e) {
			rethrowIfSignedOut(e);
			return [];
		}
		if (!listing) return [];
		const out: string[] = [];
		for (const r of listing.items) {
			const href = new URL(r.href, listing.url).href;
			if (samePath(href) === self || isCollection(r) || out.includes(href)) continue;
			out.push(href);
			if (out.length >= FALLBACK_MAX) break;
		}
		return out;
	}

	/** 按地址取内容：先 calendar-multiget（每批 MULTIGET_BATCH 条），取不到的再逐个 GET（同时最多 GET_CONCURRENCY 个） */
	private async fetchByHref(account: CalDavAccount, password: string, calendarUrl: string, hrefs: readonly string[],
		stats: { multiget: number; get: number }): Promise<RemoteEvent[]> {
		const out = new Map<string, RemoteEvent>();
		for (let i = 0; i < hrefs.length; i += MULTIGET_BATCH) {
			const batch = hrefs.slice(i, i + MULTIGET_BATCH);
			let res;
			try {
				res = await this.send(account, password, {
					url: calendarUrl, method: 'REPORT', headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, body: calendarMultiget(batch),
				});
			} catch (e) {
				rethrowIfSignedOut(e);
				break;
			}
			if (res.status !== 207) break;
			for (const r of parseMultistatus(res.text) ?? []) {
				const ics = propOf(r, NS.caldav, 'calendar-data')?.text;
				if (!ics?.trim()) continue;
				const href = new URL(r.href, res.url).href;
				const etag = propOf(r, NS.dav, 'getetag')?.text.trim() || undefined;
				out.set(samePath(href), { href, ...(etag ? { etag } : {}), ics });
				stats.multiget++;
			}
		}
		const rest = hrefs.filter((h) => !out.has(samePath(h)));
		let next = 0;
		const worker = async () => {
			while (next < rest.length) {
				const href = rest[next++]!;
				try {
					const res = await this.send(account, password, { url: href, method: 'GET', headers: { Accept: 'text/calendar' } });
					if (res.status < 200 || res.status >= 300 || !/BEGIN:VCALENDAR/i.test(res.text)) continue;
					const etag = header(res.headers, 'etag');
					out.set(samePath(href), { href, ...(etag ? { etag } : {}), ics: res.text });
					stats.get++;
				} catch (e) {
					rethrowIfSignedOut(e);
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(GET_CONCURRENCY, rest.length) }, worker));
		return hrefs.flatMap((h) => out.get(samePath(h)) ?? []);
	}

	/** 写入一个 .ics：带 etag 时 If-Match（别人改过就 412），新建时 If-None-Match: *（不覆盖同名）。 */
	async putEvent(account: CalDavAccount, password: string, eventUrl: string, icsBody: string, etag?: string): Promise<{ etag?: string }> {
		const headers: Record<string, string> = { 'Content-Type': 'text/calendar; charset=utf-8' };
		if (etag) headers['If-Match'] = etag; else headers['If-None-Match'] = '*';
		const res = await this.send(account, password, { url: eventUrl, method: 'PUT', headers, body: icsBody });
		if (res.status === 412) throw new CalDavError('conflict', 412);
		if (res.status < 200 || res.status >= 300) throw new CalDavError(res.status === 404 ? 'not-found' : res.status >= 500 ? 'server' : 'not-caldav', res.status);
		const next = header(res.headers, 'etag');
		return next ? { etag: next } : {};
	}

	/** 删除一个 .ics；已经不在了也算成功。 */
	async deleteEvent(account: CalDavAccount, password: string, eventUrl: string, etag?: string): Promise<void> {
		const res = await this.send(account, password, { url: eventUrl, method: 'DELETE', headers: etag ? { 'If-Match': etag } : {} });
		if (res.status === 412) throw new CalDavError('conflict', 412);
		if (res.status === 404 || res.status === 410) return;
		if (res.status < 200 || res.status >= 300) throw new CalDavError(res.status >= 500 ? 'server' : 'not-caldav', res.status);
	}

	/** 日历里由本插件写入的事件（只认 lexdays-<hash>.ics）；用户自己的事件不出现在这里。 */
	async listLexDaysEventRefs(account: CalDavAccount, password: string, calendarUrl: string): Promise<EventRef[]> {
		const listing = await this.propfind(account, password, calendarUrl, '1', PROPFIND_ETAGS);
		if (!listing) throw new CalDavError('not-caldav');
		return listing.items.flatMap((r) => {
			const href = new URL(r.href, listing.url).href;
			const m = LEXDAYS_FILE.exec(lastSegment(href));
			if (!m) return [];
			const etag = propOf(r, NS.dav, 'getetag')?.text.trim() || undefined;
			return [{ href, ...(etag ? { etag } : {}), uid: `lexdays-${m[1]!}@lexdays.local` }];
		});
	}
}

/** 地址里带了账号或密码（https://user:pass@host）：这种地址一律不用、不存 */
export function hasUserInfo(url: string): boolean {
	const raw = url.trim();
	if (!raw) return false;
	try {
		const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
		return !!(u.username || u.password);
	} catch {
		return /@/.test(raw.split('/')[raw.includes('://') ? 2 : 0] ?? '');
	}
}

export function normalizeServer(url: string): string | null {
	const raw = url.trim();
	if (!raw || hasUserInfo(raw)) return null;
	try {
		const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
		if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
		return u.href;
	} catch {
		return null;
	}
}

function normalizeColor(value: string | undefined): string | undefined {
	const m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value?.trim() ?? '');
	return m ? `#${m[1]!.toLowerCase()}` : undefined;
}
