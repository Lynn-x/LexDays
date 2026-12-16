// Item 167 第一阶段：多账号共存、日历订阅（滴答清单）、旧设置迁移，以及四项安全加固（只许 https、重定向白名单、凭据不落盘、日志不泄密）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertSecureUrl, CalDavClient, normalizeServer, CalDavError, redirectAllowed, type CalDavAccount, type HttpRequest, type Transport } from '../src/data/caldav/client';
import { caldavAccountId, CredentialStore, type SecretBackend } from '../src/data/caldav/credentials';
import { toExternalEvents } from '../src/data/caldav/external';
import { addAccount, addSubscription, removeAccount, removeSubscription } from '../src/data/caldav/sources';
import { IcsSubscriptionClient, normalizeSubscriptionUrl } from '../src/data/caldav/subscription';
import { CalDavSync, memoryStateStore, type CalDavSyncDeps } from '../src/data/caldav/sync';
import { cleanCalDav, DEFAULT_SETTINGS, migrateSettings, type CalDavAccountConfig, type CalDavSettings } from '../src/settings/defaults';
import { mockTransport, ms } from './support/caldav-mock';

vi.stubGlobal('window', globalThis);
afterEach(() => { vi.restoreAllMocks(); });

const NOW = new Date('2026-12-01T04:00:00Z');
const DIDA_URL = 'https://dida365.com/pub/calendar/feeds/s3cr3t-t0ken-9f8e/basic.ics';
const codeOf = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return e instanceof CalDavError ? e.code : String(e); } };
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const vcal = (uid: string, start: string, title: string) =>
	`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nSUMMARY:${title}\r\nDTSTART;TZID=Asia/Shanghai:${start}\r\nDTEND;TZID=Asia/Shanghai:${start.slice(0, 9)}235900\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const report = (calendarUrl: string, files: Record<string, string>) => ms(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${Object.entries(files)
	.map(([name, ics]) => `<d:response><d:href>${new URL(calendarUrl).pathname}${name}</d:href><d:propstat><d:prop><d:getetag>"1"</d:getetag><c:calendar-data>${xml(ics)}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join('')}</d:multistatus>`);

/** 滴答清单导出的订阅：Windows 时区名、每周重复、全天任务 */
const DIDA_ICS = [
	'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//dida365.com//NONSGML//EN', 'X-WR-CALNAME:滴答清单',
	'BEGIN:VEVENT', 'UID:dida-task-1', 'DTSTART;TZID=China Standard Time:20261202T090000', 'DTEND;TZID=China Standard Time:20261202T100000',
	'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:写周报', 'END:VEVENT',
	'BEGIN:VEVENT', 'UID:dida-task-2', 'DTSTART;VALUE=DATE:20261203', 'SUMMARY:交房租', 'END:VEVENT',
	'END:VCALENDAR',
].join('\r\n');

/** 看得见里面的内存钥匙串 */
function inspectableBackend(): SecretBackend & { map: Map<string, string> } {
	const map = new Map<string, string>();
	return { map, get: (k) => map.get(k) ?? null, set: (k, v) => { map.set(k, v); }, remove: (k) => { map.delete(k); } };
}

const WECOM_CAL = 'https://caldav.wecom.work/dav/calendars/zhangsan/work/';
const FEISHU_CAL = 'https://caldav-1.feishu.cn/u/123/calendars/primary/';
const ICLOUD_CAL = 'https://p63-caldav.icloud.com/1234567/calendars/home/';
const account = (id: string, preset: CalDavAccountConfig['preset'], url: string, over: Partial<CalDavAccountConfig> = {}): CalDavAccountConfig => ({
	id, name: '', preset, serverUrl: '', username: `${preset}-user@corp.example`, enabled: true,
	calendars: [{ url, name: `${preset} 日历`, enabled: true, color: 'blue' }], ...over,
});

function multiSetup() {
	const accounts = [
		account('acc-0000000a', 'wecom', WECOM_CAL, { sourceLabel: '公司' }),
		account('acc-0000000b', 'feishu', FEISHU_CAL),
		account('acc-0000000c', 'icloud', ICLOUD_CAL),
	];
	const settings: CalDavSettings = {
		...cleanCalDav(undefined), enabled: true, accounts,
		subscriptions: [{ id: 'sub-0000000d', preset: 'dida365', name: '滴答清单', color: 'green', enabled: true }],
	};
	// 两个账号里有同一个 UID、同一天同一时刻：key 也要分得开
	const routes: Record<string, ReturnType<typeof ms> | ((req: HttpRequest) => { status: number; headers: Record<string, string>; text: string })> = {
		[`REPORT ${WECOM_CAL}`]: report(WECOM_CAL, { 'a.ics': vcal('shared-uid', '20261202T090000', '企微例会') }),
		[`REPORT ${FEISHU_CAL}`]: { status: 503, headers: {}, text: '<html>internal error for feishu-user@corp.example</html>' },
		[`REPORT ${ICLOUD_CAL}`]: report(ICLOUD_CAL, { 'b.ics': vcal('shared-uid', '20261202T090000', '家里例会') }),
		[`GET ${DIDA_URL}`]: { status: 200, headers: { 'Content-Type': 'text/calendar' }, text: DIDA_ICS },
	};
	const transport = mockTransport(routes);
	const backend = inspectableBackend();
	const creds = new CredentialStore(backend, '库');
	for (const a of accounts) creds.setAccountPassword(a, `pw-${a.preset}-Zq9`);
	creds.setSubscriptionUrl('sub-0000000d', DIDA_URL);
	const store = memoryStateStore();
	const deps: CalDavSyncDeps = {
		client: new CalDavClient(transport), ics: new IcsSubscriptionClient(transport), settings: () => settings,
		password: (a) => creds.accountPassword(a), subscriptionUrl: (x) => creds.subscriptionUrl(x.id),
		snapshot: () => [], store, now: () => NOW, timeZone: 'UTC',
	};
	return { settings, transport, backend, creds, store, deps, sync: new CalDavSync(deps) };
}

describe('多账号 + 订阅同时同步', () => {
	it('企微、飞书、iCloud 三个账号加滴答清单订阅一起拉取：key 零冲突；飞书失败只记在飞书名下，其余照常显示', async () => {
		const t = multiSetup();
		const r = await t.sync.syncNow();
		expect(r.ok).toBe(false);
		expect(r.errors).toEqual([{ code: 'server', source: 'acc-0000000b', calendar: FEISHU_CAL }]);
		expect(t.sync.sourceStatus('acc-0000000a')).toMatchObject({ ok: true, pulled: 1 });
		expect(t.sync.sourceStatus('acc-0000000b')).toMatchObject({ ok: false, lastError: 'server', pulled: 0 });
		expect(t.sync.sourceStatus('acc-0000000c')).toMatchObject({ ok: true, pulled: 1 });
		expect(t.sync.sourceStatus('sub-0000000d')).toMatchObject({ ok: true });

		const events = toExternalEvents(t.sync.eventsBetween('2026-12-01', '2026-12-31'));
		const keys = events.map((e) => e.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(events.filter((e) => e.title.endsWith('例会')).map((e) => [e.title, e.source, e.sourceLabel ?? '', e.key.split('|')[0]])).toEqual([
			['企微例会', 'wecom', '公司', 'acc-0000000a'],
			['家里例会', 'icloud', '', 'acc-0000000c'],
		]);
		// 滴答清单：China Standard Time 按东八区换算（UTC 视角是 01:00），每周重复展开三次，全天任务照常
		const dida = events.filter((e) => e.sourceId === 'sub-0000000d');
		expect(dida.map((e) => [e.title, e.date, e.start ?? '', e.source, e.color])).toEqual([
			['写周报', '2026-12-02', '01:00', 'dida365', 'green'],
			['交房租', '2026-12-03', '', 'dida365', 'green'],
			['写周报', '2026-12-09', '01:00', 'dida365', 'green'],
			['写周报', '2026-12-16', '01:00', 'dida365', 'green'],
		]);
		// 订阅的 GET 不带任何认证头
		const get = t.transport.calls.find((c) => c.method === 'GET')!;
		expect(Object.keys(get.headers).map((k) => k.toLowerCase())).not.toContain('authorization');
	});

	it('一个账号密码错（401）只停它自己，不影响其他账号和订阅；没存密码的账号记 no-password', async () => {
		const t = multiSetup();
		t.settings.accounts.push(account('acc-0000000e', 'custom', 'https://dav.example.com/cal/x/', { serverUrl: 'https://dav.example.com' }));
		const routes = t.transport;
		const inner: Transport = routes;
		const authFail: Transport = async (req) => (req.url.startsWith('https://caldav.wecom.work/') ? { status: 401, headers: {}, text: '' } : inner(req));
		const sync = new CalDavSync({ ...t.deps, client: new CalDavClient(authFail) });
		const r = await sync.syncNow();
		expect(r.errors.map((e) => [e.code, e.source])).toEqual([
			['auth', 'acc-0000000a'], ['server', 'acc-0000000b'], ['no-password', 'acc-0000000e'],
		]);
		expect(toExternalEvents(sync.eventsBetween('2026-12-01', '2026-12-31')).map((e) => e.sourceId))
			.toEqual(expect.arrayContaining(['acc-0000000c', 'sub-0000000d']));
	});

	it('推送只有一个目标：多账号时只往 pushAccountId 那个账号的日历写', async () => {
		const t = multiSetup();
		Object.assign(t.settings, { pushEnabled: true, pushAccountId: 'acc-0000000c', pushCalendarUrl: ICLOUD_CAL });
		const sync = new CalDavSync({ ...t.deps, snapshot: () => [{ identity: 'x', title: 'x', date: '2026-12-02', start: '09:00', end: '10:00' }] });
		await sync.syncNow();
		const writes = t.transport.calls.filter((c) => c.method === 'PUT' || c.method === 'PROPFIND');
		expect(writes.length).toBeGreaterThan(0);
		for (const c of writes) expect(c.url.startsWith(ICLOUD_CAL)).toBe(true);
	});
});

describe('旧版单账号设置无损迁移', () => {
	const OLD = {
		enabled: true, preset: 'custom', serverUrl: 'https://dav.example.com', username: 'Zhang@Example.com', intervalMinutes: 30,
		calendars: [{ url: 'https://dav.example.com/cal/work/', name: '工作', color: 'green' }],
		discovered: [
			{ url: 'https://dav.example.com/cal/work/', name: '工作', color: 'red' },
			{ url: 'https://dav.example.com/cal/home/', name: '家庭', color: 'blue' },
			{ url: 'https://dav.example.com/cal/hol/', name: '节假日', readOnly: true },
		],
		pushEnabled: true, pushCalendarUrl: 'https://dav.example.com/cal/home/',
	};

	it('旧 caldav 迁成 accounts[0]：勾选、颜色、只读、推送目标和同步间隔都保留；多台设备迁出同一个 id', () => {
		const next = cleanCalDav(OLD);
		expect(next.accounts).toHaveLength(1);
		const acc = next.accounts[0]!;
		expect(acc).toMatchObject({ preset: 'custom', serverUrl: 'https://dav.example.com', username: 'Zhang@Example.com', enabled: true, name: '' });
		expect(acc.id).toMatch(/^acc-[0-9a-f]{8}$/);
		expect(acc.calendars).toEqual([
			{ url: 'https://dav.example.com/cal/work/', name: '工作', enabled: true, color: 'green' },
			{ url: 'https://dav.example.com/cal/home/', name: '家庭', enabled: false, color: 'blue' },
			{ url: 'https://dav.example.com/cal/hol/', name: '节假日', enabled: false, color: 'blue', readOnly: true },
		]);
		expect(next).toMatchObject({ enabled: true, pushEnabled: true, pushAccountId: acc.id, pushCalendarUrl: 'https://dav.example.com/cal/home/', syncIntervalMin: 30, subscriptions: [] });
		expect(cleanCalDav(OLD).accounts[0]!.id).toBe(acc.id);
		// 迁移过的再清洗一遍不变（幂等）
		expect(cleanCalDav(JSON.parse(JSON.stringify(next)))).toEqual(next);
		expect(migrateSettings({ version: 12, caldav: OLD }).caldav).toEqual(next);
	});

	it('旧密码无缝读出：新 id 下没有时回退旧键，读到就搬到新键、清掉旧键；老用户不用重填', () => {
		const backend = inspectableBackend();
		const creds = new CredentialStore(backend, '库');
		creds.setSecret(caldavAccountId({ preset: 'custom', serverUrl: 'https://dav.example.com', username: 'Zhang@Example.com' }), 'old-pw-123');
		const acc = cleanCalDav(OLD).accounts[0]!;
		expect(creds.accountPassword(acc)).toBe('old-pw-123');
		expect(creds.getSecret(`${acc.id}-${caldavAccountId(acc)}`)).toBe('old-pw-123');
		expect(creds.getSecret(caldavAccountId(acc))).toBeNull();
		expect(backend.map.size).toBe(1);
		expect(creds.accountPassword(acc)).toBe('old-pw-123');
	});

	it('没有旧账号的空设置不凭空造账号；新版 accounts 不再被当成旧版', () => {
		expect(cleanCalDav({ enabled: true }).accounts).toEqual([]);
		expect(cleanCalDav({ accounts: [], username: 'u' }).accounts).toEqual([]);
	});
});

describe('密码和账号身份绑定（B1）', () => {
	const ACCOUNT = { id: 'acc-0000000a', preset: 'custom' as const, serverUrl: 'https://dav.example.com', username: 'zhang' };
	it.each([
		['改服务器地址', { serverUrl: 'https://evil.example.net' }],
		['改服务商', { preset: 'wecom' as const, serverUrl: 'https://caldav.wecom.work' }],
		['改用户名', { username: 'li' }],
	])('%s以后读不到旧密码；改回来又能读到', (_label, change) => {
		const creds = new CredentialStore(inspectableBackend(), '库');
		creds.setAccountPassword(ACCOUNT, 'pw-zhang');
		expect(creds.accountPassword(ACCOUNT)).toBe('pw-zhang');
		expect(creds.accountPassword({ ...ACCOUNT, ...change })).toBeNull();
		expect(creds.accountPassword(ACCOUNT)).toBe('pw-zhang');
	});

	it('1.3 开发版只按 id 存的密码不再读（没有身份，不知道是哪个服务器的），删账号时一起清掉', () => {
		const backend = inspectableBackend();
		const creds = new CredentialStore(backend, '库');
		creds.setSecret(ACCOUNT.id, 'pw-unbound');
		expect(creds.accountPassword(ACCOUNT)).toBeNull();
		creds.deleteAccount(ACCOUNT);
		expect(backend.map.size).toBe(0);
	});

	it.each([
		['改服务器地址', { serverUrl: 'https://evil.example.net' }],
		['改服务商', { preset: 'feishu' as const, serverUrl: '' }],
		['改用户名', { username: 'li' }],
	])('%s以后自动同步一个请求都不发，只记「还没有保存密码」', async (_label, change) => {
		const creds = new CredentialStore(inspectableBackend(), '库');
		const s = cleanCalDav({ enabled: true });
		const acc = addAccount(s, ACCOUNT);
		acc.calendars = [{ url: 'https://dav.example.com/cal/work/', name: '工作', enabled: true, color: 'blue' }];
		creds.setAccountPassword(acc, 'pw-zhang');
		Object.assign(acc, change);
		const t = mockTransport({});
		const sync = new CalDavSync({ client: new CalDavClient(t), settings: () => s, password: (a) => creds.accountPassword(a), snapshot: () => [], store: memoryStateStore() });
		const summary = await sync.syncNow();
		expect(t.calls).toEqual([]);
		expect(summary.skipped).toBe('no-password');
	});
});

describe('服务器地址里不许带账号密码（N1）', () => {
	it('https://user:pass@host 拒绝，不发请求', async () => {
		expect(normalizeServer('https://u:secret@dav.example.com/dav/')).toBeNull();
		expect(normalizeServer('u@dav.example.com')).toBeNull();
		expect(normalizeServer('https://dav.example.com/dav/')).toBe('https://dav.example.com/dav/');
		const t = mockTransport({});
		expect(await codeOf(new CalDavClient(t).discoverCalendars({ preset: 'custom', serverUrl: 'https://u:secret@dav.example.com', username: 'u' }, 'pw'))).toBe('insecure-url');
		expect(t.calls).toEqual([]);
		// 存过的旧设置里带了也清掉，不留在 data.json
		expect(cleanCalDav({ accounts: [{ preset: 'custom', serverUrl: 'https://u:secret@dav.example.com', username: 'u' }] }).accounts[0]!.serverUrl).toBe('');
		expect(cleanCalDav({ preset: 'custom', serverUrl: 'https://u:secret@dav.example.com', username: 'u' }).accounts[0]!.serverUrl).toBe('');
	});
});

describe('只许 https（本机除外）', () => {
	it('非本机的 http:// 直接拒绝（insecure-url），一个请求都不发', async () => {
		const t = mockTransport({});
		const client = new CalDavClient(t);
		const plain: CalDavAccount = { preset: 'custom', serverUrl: 'http://dav.example.com', username: 'u' };
		expect(await codeOf(client.discoverCalendars(plain, 'pw'))).toBe('insecure-url');
		expect(await codeOf(client.fetchEvents(plain, 'pw', 'http://dav.example.com/cal/', { from: '2026-12-01', to: '2026-12-31' }))).toBe('insecure-url');
		expect(await codeOf(client.putEvent(plain, 'pw', 'http://192.168.1.5/cal/lexdays-0123456789abcdef.ics', 'x'))).toBe('insecure-url');
		expect(await codeOf(new IcsSubscriptionClient(t).fetchIcs('http://dida365.com/pub/calendar/feeds/x/basic.ics'))).toBe('insecure-url');
		expect(await codeOf(client.discoverCalendars({ ...plain, serverUrl: 'ftp://dav.example.com' }, 'pw'))).not.toBe('ok');
		expect(t.calls).toEqual([]);
	});

	it('localhost、127.0.0.1、[::1] 可以用 http（本机自建服务器）', () => {
		for (const url of ['http://localhost:5232/', 'http://127.0.0.1/dav/', 'http://[::1]:8080/']) expect(() => assertSecureUrl(url)).not.toThrow();
		for (const url of ['http://localhost.evil.com/', 'http://127.0.0.1.nip.io/', 'http://10.0.0.1/']) expect(() => assertSecureUrl(url)).toThrow(CalDavError);
	});

	it('https 重定向到 http：拒绝（insecure-url），密码不跟着去明文地址', async () => {
		const t = mockTransport({ 'PROPFIND https://dav.example.com/': { status: 301, headers: { Location: 'http://dav.example.com/dav/' }, text: '' } });
		const acc: CalDavAccount = { preset: 'custom', serverUrl: 'https://dav.example.com/', username: 'u' };
		expect(await codeOf(new CalDavClient(t).discoverCalendars(acc, 'pw'))).toBe('insecure-url');
		expect(t.calls.every((c) => c.url.startsWith('https://'))).toBe(true);
		const sub = mockTransport({ [`GET ${DIDA_URL}`]: { status: 302, headers: { Location: 'http://cdn.example.com/basic.ics' }, text: '' } });
		expect(await codeOf(new IcsSubscriptionClient(sub).fetchIcs(DIDA_URL))).toBe('insecure-url');
		expect(sub.calls).toHaveLength(1);
	});
});

describe('重定向域名白名单', () => {
	it('自填服务器只跟同一个主机名：cal.company.com.cn → evil.com.cn 被拦，Authorization 不外带', async () => {
		const t = mockTransport({
			'PROPFIND https://cal.company.com.cn/dav/': { status: 302, headers: { Location: 'https://evil.com.cn/steal' }, text: '' },
			'PROPFIND https://cal.company.com.cn/.well-known/caldav': { status: 302, headers: { Location: 'https://other.company.com.cn/dav/' }, text: '' },
		});
		const acc: CalDavAccount = { preset: 'custom', serverUrl: 'https://cal.company.com.cn/dav/', username: 'u' };
		expect(await codeOf(new CalDavClient(t).discoverCalendars(acc, 'pw'))).toBe('not-caldav');
		// 第一跳就被拦下，整个发现过程停止；没有任何请求发到别的主机
		expect(t.calls.map((c) => new URL(c.url).hostname)).toEqual(['cal.company.com.cn']);
		expect(t.calls.every((c) => !c.url.includes('evil'))).toBe(true);
	});

	it('规则表：任何时候不许降级；内置服务商只认自己的官方域名（含子域，按点严格比）；自填服务器只认同主机名', () => {
		const cases: [CalDavAccount['preset'], string, string, boolean][] = [
			['icloud', 'https://caldav.icloud.com/', 'https://p63-caldav.icloud.com/', true],
			['icloud', 'https://caldav.icloud.com/', 'https://icloud.com/', true],
			['icloud', 'https://caldav.icloud.com/', 'https://evilicloud.com/', false],
			['icloud', 'https://caldav.icloud.com/', 'https://icloud.com.evil.cn/', false],
			['icloud', 'https://caldav.icloud.com/', 'http://p63-caldav.icloud.com/', false],
			['wecom', 'https://caldav.wecom.work/', 'https://a.wecom.work/', true],
			['wecom', 'https://caldav.wecom.work/', 'https://wecom.work.evil.com/', false],
			['feishu', 'https://caldav.feishu.cn/', 'https://caldav-1.feishu.cn/', true],
			['feishu', 'https://caldav.feishu.cn/', 'https://feishu.cn.evil.com/', false],
			['dingtalk', 'https://calendar.dingtalk.com/', 'https://calendar.dingtalk.com/dav/', true],
			['dingtalk', 'https://calendar.dingtalk.com/', 'https://login.example.net/', false],
			['custom', 'https://cal.company.com.cn/', 'https://cal.company.com.cn/dav/', true],
			['custom', 'https://cal.company.com.cn/', 'https://evil.com.cn/', false],
			['custom', 'https://cal.company.com.cn/', 'https://www.company.com.cn/', false],
			['custom', 'https://cal.company.com.cn/', 'http://cal.company.com.cn/', false],
		];
		for (const [preset, from, to, ok] of cases) expect([preset, to, redirectAllowed(preset, from, to)]).toEqual([preset, to, ok]);
	});

	it('订阅的重定向可以换主机（CDN），但每一跳都不带认证头', async () => {
		const t = mockTransport({
			[`GET ${DIDA_URL}`]: { status: 302, headers: { Location: 'https://cdn.dida365.com/feeds/basic.ics' }, text: '' },
			'GET https://cdn.dida365.com/feeds/basic.ics': { status: 200, headers: {}, text: DIDA_ICS },
		});
		expect(await new IcsSubscriptionClient(t).fetchIcs(DIDA_URL)).toBe(DIDA_ICS);
		expect(t.calls).toHaveLength(2);
		for (const c of t.calls) expect(Object.keys(c.headers).map((k) => k.toLowerCase())).not.toContain('authorization');
	});
});

describe('凭据不落盘、删除即清理', () => {
	it('data.json 里没有密码和订阅链接；混进来的 url / password 字段被清洗掉', () => {
		const backend = inspectableBackend();
		const creds = new CredentialStore(backend, '库');
		const s = cleanCalDav({ enabled: true });
		const acc = addAccount(s, { preset: 'wecom', username: 'zhangsan' });
		creds.setAccountPassword(acc, 'wecom-pw-77');
		const sub = addSubscription(s, creds, { preset: 'dida365', name: '滴答清单', url: 'webcal://dida365.com/pub/calendar/feeds/s3cr3t-t0ken-9f8e/basic.ics' })!;
		expect(sub).toMatchObject({ preset: 'dida365', name: '滴答清单', color: 'blue', enabled: true });
		expect(sub.id).toMatch(/^sub-[0-9a-f]{8}$/);
		expect(acc.id).toMatch(/^acc-[0-9a-f]{8}$/);
		expect(creds.subscriptionUrl(sub.id)).toBe(DIDA_URL);
		const json = JSON.stringify({ ...DEFAULT_SETTINGS, caldav: cleanCalDav(s) });
		for (const secret of ['wecom-pw-77', 's3cr3t-t0ken', 'dida365.com/pub', 'webcal']) expect(json).not.toContain(secret);
		// 有人手改 data.json 把链接和密码塞进去，下次保存就被清掉
		const dirty = JSON.parse(JSON.stringify(s)) as Record<string, unknown> & { subscriptions: Record<string, unknown>[]; accounts: Record<string, unknown>[] };
		dirty.subscriptions[0]!.url = DIDA_URL;
		dirty.accounts[0]!.password = 'wecom-pw-77';
		dirty.password = 'x';
		const cleaned = JSON.stringify(cleanCalDav(dirty));
		expect(cleaned).not.toContain('s3cr3t-t0ken');
		expect(cleaned).not.toContain('wecom-pw-77');
		// 不安全或不合法的链接：什么都不存
		expect(addSubscription(s, creds, { preset: 'custom', url: 'http://example.com/a.ics' })).toBeNull();
		expect(addSubscription(s, creds, { preset: 'custom', url: 'not a url' })).toBeNull();
		expect(s.subscriptions).toHaveLength(1);
	});

	it('删账号当场清掉它的密码（含旧版键），推送目标指着它就关推送；删订阅当场清掉链接；钥匙串最后是空的', () => {
		const backend = inspectableBackend();
		const creds = new CredentialStore(backend, '库');
		const s = cleanCalDav({ enabled: true });
		const acc = addAccount(s, { preset: 'custom', serverUrl: 'https://dav.example.com', username: 'u' });
		creds.setAccountPassword(acc, 'pw-new');
		creds.setSecret(caldavAccountId(acc), 'pw-legacy');
		Object.assign(s, { pushEnabled: true, pushAccountId: acc.id, pushCalendarUrl: 'https://dav.example.com/cal/x/' });
		const sub = addSubscription(s, creds, { preset: 'custom', url: 'https://example.com/team.ics' })!;
		expect(backend.map.size).toBe(3);
		expect(removeAccount(s, creds, acc.id)).toBe(true);
		expect(s).toMatchObject({ accounts: [], pushEnabled: false, pushAccountId: '', pushCalendarUrl: '' });
		expect(backend.map.size).toBe(1);
		expect(removeSubscription(s, creds, sub.id)).toBe(true);
		expect(s.subscriptions).toEqual([]);
		expect(backend.map.size).toBe(0);
		expect(removeSubscription(s, creds, sub.id)).toBe(false);
	});
});

describe('日志和报错不泄密', () => {
	it('同步全过程（含失败）：console、错误消息、同步摘要和本机同步记录里都没有用户名、密码、Authorization、订阅链接和服务器原文', async () => {
		const logs: string[] = [];
		for (const level of ['log', 'debug', 'info', 'warn', 'error'] as const) {
			vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
		}
		const t = multiSetup();
		t.settings.subscriptions.push({ id: 'sub-0000000f', preset: 'custom', name: '坏订阅', color: 'red', enabled: true });
		t.creds.setSubscriptionUrl('sub-0000000f', 'https://example.com/private/t0ken-abc/missing.ics');
		const r = await t.sync.syncNow();
		expect(r.errors.map((e) => [e.code, e.source])).toEqual([['server', 'acc-0000000b'], ['not-found', 'sub-0000000f']]);
		// 错误对象的消息只有错误码和状态码
		const err = await new IcsSubscriptionClient(mockTransport({})).fetchIcs('https://example.com/private/t0ken-abc/missing.ics').catch((e: unknown) => e);
		expect(String((err as Error).message)).toBe('CalDAV not-found (404)');
		const dump = [...logs, JSON.stringify(r), JSON.stringify(t.store.state), String((err as Error).message)].join('\n');
		for (const secret of ['user@corp.example', 'pw-', 'Basic ', 'Authorization', 's3cr3t-t0ken', 't0ken-abc', 'dida365.com/pub', 'internal error']) {
			expect(dump).not.toContain(secret);
		}
	});
});

describe('webcal 规范化', () => {
	it('webcal:// 和 webcals:// 都换成 https://；不安全、不合法的返回 null', () => {
		expect(normalizeSubscriptionUrl(' webcal://dida365.com/pub/calendar/feeds/s3cr3t-t0ken-9f8e/basic.ics ')).toBe(DIDA_URL);
		expect(normalizeSubscriptionUrl('WEBCALS://dida365.com/pub/calendar/feeds/s3cr3t-t0ken-9f8e/basic.ics')).toBe(DIDA_URL);
		expect(normalizeSubscriptionUrl(DIDA_URL)).toBe(DIDA_URL);
		expect(normalizeSubscriptionUrl('http://localhost:8080/a.ics')).toBe('http://localhost:8080/a.ics');
		for (const bad of ['', 'http://dida365.com/a.ics', 'ftp://x.com/a.ics', 'javascript:alert(1)', 'dida365.com/a.ics']) expect(normalizeSubscriptionUrl(bad)).toBeNull();
	});
});
