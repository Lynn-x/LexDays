import { describe, expect, it, vi } from 'vitest';
import { CalDavClient, type HttpRequest, type HttpResponse, type Transport } from '../src/data/caldav/client';
import { caldavAccountId, CredentialStore, memoryBackend } from '../src/data/caldav/credentials';
import { CalDavSync, MAX_ERRORS_PER_RUN, memoryStateStore, type CalDavSyncDeps } from '../src/data/caldav/sync';
import { lexDaysUid, type LexDaysIcsEvent } from '../src/domain/ics';
import { cleanCalDav, DEFAULT_SETTINGS, migrateSettings, type CalDavAccountConfig, type CalDavSettings } from '../src/settings/defaults';
import type { ColorKey } from '../src/domain/colors';

// 客户端用 window 的计时器（插件里弹出窗口也能用）；测试在 Node 里跑，借全局的
vi.stubGlobal('window', globalThis);

const ORIGIN = 'https://dav.example.com';
const WORK = `${ORIGIN}/cal/work/`;
const HOME = `${ORIGIN}/cal/home/`;
const PUSH = `${ORIGIN}/cal/lexdays/`;
const TZ = 'Asia/Shanghai';
const NOW = new Date('2026-12-01T04:00:00Z'); // 上海 12:00；窗口 2026-11-01 ~ 2027-03-01

const vcal = (uid: string, start: string, title: string) =>
	`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nSUMMARY:${title}\r\nDTSTART;TZID=Asia/Shanghai:${start}\r\nDTEND;TZID=Asia/Shanghai:${start.slice(0, 9)}235900\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 内存里的 CalDAV 服务器：日历 → 文件名 → { ics, etag }，按 RFC 处理 If-Match / If-None-Match。 */
function fakeServer(seed: Record<string, Record<string, string>>) {
	let version = 0;
	const cals = new Map(Object.entries(seed).map(([url, files]) => [url, new Map(Object.entries(files).map(([name, ics]) => [name, { ics, etag: `"${++version}"` }]))]));
	const calls: HttpRequest[] = [];
	let fail: ((req: HttpRequest) => HttpResponse | null) | null = null;
	const split = (url: string) => { const i = url.lastIndexOf('/') + 1; return [url.slice(0, i), url.slice(i)] as const; };
	const transport: Transport = async (req) => {
		calls.push(req);
		const injected = fail?.(req);
		if (injected) return injected;
		if (req.method === 'REPORT' || req.method === 'PROPFIND') {
			const cal = cals.get(req.url);
			if (!cal) return { status: 404, headers: {}, text: '' };
			const path = new URL(req.url).pathname;
			const rows = [...cal].map(([name, r]) => `<d:response><d:href>${path}${name}</d:href><d:propstat><d:prop><d:getetag>${r.etag}</d:getetag>${req.method === 'REPORT' ? `<c:calendar-data>${xml(r.ics)}</c:calendar-data>` : ''}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
			return { status: 207, headers: {}, text: `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${rows.join('')}</d:multistatus>` };
		}
		const [calUrl, name] = split(req.url);
		const cal = cals.get(calUrl);
		if (!cal) return { status: 404, headers: {}, text: '' };
		const cur = cal.get(name);
		const ifMatch = req.headers['If-Match'];
		if (ifMatch && cur?.etag !== ifMatch) return { status: 412, headers: {}, text: '' };
		if (req.method === 'PUT') {
			if (req.headers['If-None-Match'] === '*' && cur) return { status: 412, headers: {}, text: '' };
			const etag = `"${++version}"`;
			cal.set(name, { ics: req.body ?? '', etag });
			return { status: cur ? 204 : 201, headers: { ETag: etag }, text: '' };
		}
		if (req.method === 'DELETE') {
			if (!cur) return { status: 404, headers: {}, text: '' };
			cal.delete(name);
			return { status: 204, headers: {}, text: '' };
		}
		return { status: 405, headers: {}, text: '' };
	};
	return { transport, calls, cals, setFail: (f: typeof fail) => { fail = f; } };
}

const USER_PUSH_CAL = {
	'meeting-user.ics': vcal('8F2A-USER', '20261203T100000', '用户自己的会'),
	'lexdays-notmine.ics': vcal('lexdays-notmine', '20261204T100000', '名字像但不是'),
	'user-copy.ics': vcal('lexdays-0123456789abcdef@lexdays.local', '20261205T100000', 'UID 像但文件名不是'),
};

const ACC = 'acc-0000000a';
type SetupOver = Partial<CalDavSettings> & { calendars?: { url: string; name: string; color?: ColorKey }[] };

function setup(over: SetupOver = {}, seed: Record<string, Record<string, string>> = {}) {
	const server = fakeServer({
		[WORK]: { 'w1.ics': vcal('w1', '20261202T090000', '工作会') },
		[HOME]: { 'h1.ics': vcal('h1', '20261206T090000', '家庭聚餐'), 'old.ics': vcal('old', '20250101T090000', '窗口外') },
		[PUSH]: { ...USER_PUSH_CAL },
		...seed,
	});
	const { calendars = [{ url: WORK, name: '工作', color: 'green' }, { url: HOME, name: '家庭' }, { url: PUSH, name: 'LexDays' }], ...rest } = over;
	const account: CalDavAccountConfig = {
		id: ACC, name: '', preset: 'custom', serverUrl: ORIGIN, username: 'u', enabled: true,
		calendars: calendars.map((c) => ({ enabled: true, color: 'blue', ...c })),
	};
	const settings: CalDavSettings = {
		...cleanCalDav(undefined), enabled: true, accounts: [account],
		pushEnabled: true, pushAccountId: ACC, pushCalendarUrl: PUSH, ...rest,
	};
	const store = memoryStateStore();
	let snapshot: LexDaysIcsEvent[] | null = [];
	let now = NOW;
	const deps: CalDavSyncDeps = {
		client: new CalDavClient(server.transport), settings: () => settings, password: () => 'pw',
		snapshot: () => snapshot, store, now: () => now, timeZone: TZ,
	};
	return {
		server, settings, store, deps, sync: new CalDavSync(deps),
		setSnapshot: (s: LexDaysIcsEvent[] | null) => { snapshot = s; },
		setNow: (d: Date) => { now = d; },
	};
}

const ev = (identity: string, date: string, start = '09:00', end = '10:00'): LexDaysIcsEvent => ({ identity, title: identity, date, start, end });
const writes = (calls: HttpRequest[]) => calls.filter((c) => c.method === 'PUT' || c.method === 'DELETE');
const lexFiles = (server: ReturnType<typeof fakeServer>) => [...server.cals.get(PUSH)!.keys()].filter((n) => /^lexdays-[0-9a-f]{16}\.ics$/.test(n)).sort();
const fileOf = (identity: string) => `${lexDaysUid(identity).replace(/@.*$/, '')}.ics`;

describe('拉取', () => {
	it('多个日历分别缓存窗口内的事件，过滤掉本插件推出去的 lexdays-* 事件', async () => {
		const t = setup({ pushEnabled: false }, { [PUSH]: { ...USER_PUSH_CAL, [fileOf('a')]: vcal(lexDaysUid('a'), '20261203T090000', '推出去的') } });
		const r = await t.sync.syncNow();
		expect(r).toMatchObject({ ok: true, pulled: 3, created: 0, deleted: 0 });
		expect(t.sync.calendars().map((c) => [c.name, c.color, c.events.map((e) => e.title)])).toEqual([
			['工作', 'green', ['工作会']],
			['家庭', 'blue', ['家庭聚餐']],
			['LexDays', 'blue', ['用户自己的会']],
		]);
		expect(t.sync.eventsBetween('2026-12-06', '2026-12-06').map((x) => x.event.uid)).toEqual(['h1']);
		expect(writes(t.server.calls)).toEqual([]);
	});

	it('某个日历拉取失败时保留上次结果，其他日历照常', async () => {
		const t = setup({ pushEnabled: false });
		await t.sync.syncNow();
		t.server.setFail((req) => (req.url === HOME ? { status: 503, headers: {}, text: '' } : null));
		const r = await t.sync.syncNow();
		expect(r.ok).toBe(false);
		expect(r.errors).toEqual([{ code: 'server', source: ACC, calendar: HOME }]);
		const home = t.sync.calendars().find((c) => c.url === HOME)!;
		expect(home).toMatchObject({ error: 'server' });
		expect(home.events.map((e) => e.uid)).toEqual(['h1']);
	});

	it('认证失败就停，不再挨个日历重试', async () => {
		const t = setup();
		t.server.setFail(() => ({ status: 401, headers: {}, text: '' }));
		const r = await t.sync.syncNow();
		expect(r.errors).toEqual([{ code: 'auth', source: ACC, calendar: WORK }]);
		expect(t.server.calls).toHaveLength(1);
	});
});

describe('推送', () => {
	it('三向差分：新增 PUT、内容变了 PUT、本地删掉的 DELETE；用户自己的事件一个不碰', async () => {
		const t = setup();
		t.setSnapshot([ev('a', '2026-12-02'), ev('b', '2026-12-03'), { ...ev('r', '2026-12-01'), rrule: 'FREQ=WEEKLY', exdates: ['2026-12-08'] }]);
		const first = await t.sync.syncNow();
		expect(first).toMatchObject({ ok: true, created: 3, updated: 0, deleted: 0 });
		expect(lexFiles(t.server)).toEqual([fileOf('a'), fileOf('b'), fileOf('r')].sort());

		t.server.calls.length = 0;
		t.setSnapshot([ev('b', '2026-12-03', '09:00', '11:30'), { ...ev('r', '2026-12-01'), rrule: 'FREQ=WEEKLY', exdates: ['2026-12-08'] }, ev('c', '2026-12-04')]);
		const second = await t.sync.syncNow();
		expect(second).toMatchObject({ ok: true, created: 1, updated: 1, deleted: 1 });
		expect(lexFiles(t.server)).toEqual([fileOf('b'), fileOf('c'), fileOf('r')].sort());
		expect(t.server.cals.get(PUSH)!.get(fileOf('b'))!.ics).toContain('DTEND;TZID=Asia/Shanghai:20261203T113000');
		const put = writes(t.server.calls).find((c) => c.url.endsWith(fileOf('b')))!;
		expect(put.headers['If-Match']).toMatch(/^"\d+"$/);

		// 铁律：所有写请求都只落在 lexdays-<hash>.ics；用户的三条原样还在
		for (const c of writes(t.server.calls)) expect(c.url).toMatch(/\/lexdays-[0-9a-f]{16}\.ics$/);
		for (const [name, ics] of Object.entries(USER_PUSH_CAL)) expect(t.server.cals.get(PUSH)!.get(name)?.ics).toBe(ics);
		// 其他日历完全没被写过
		expect(writes(t.server.calls).every((c) => c.url.startsWith(PUSH))).toBe(true);
	});

	it('没变化时不发任何写请求', async () => {
		const t = setup();
		t.setSnapshot([ev('a', '2026-12-02')]);
		await t.sync.syncNow();
		t.server.calls.length = 0;
		t.setNow(new Date(NOW.getTime() + 3_600_000));
		const r = await t.sync.syncNow();
		expect(r).toMatchObject({ ok: true, created: 0, updated: 0, deleted: 0 });
		expect(writes(t.server.calls)).toEqual([]);
	});

	it('窗口外的旧事件、别的设备没记录过的 lexdays 事件，不因本地没有而删除', async () => {
		const t = setup();
		t.setSnapshot([ev('past', '2026-11-05'), ev('keep', '2026-12-05')]);
		await t.sync.syncNow();
		// 两个月后：past 已滑出窗口，本地也不再提供它
		t.setNow(new Date('2027-01-20T04:00:00Z'));
		t.setSnapshot([ev('keep', '2026-12-05')]);
		t.server.cals.get(PUSH)!.set(fileOf('other-device'), { ics: vcal(lexDaysUid('other-device'), '20261210T090000', 'x'), etag: '"od"' });
		const r = await t.sync.syncNow();
		expect(r.deleted).toBe(0);
		expect(lexFiles(t.server)).toContain(fileOf('past'));
		expect(lexFiles(t.server)).toContain(fileOf('other-device'));
	});

	it('索引没建好（null）不推送；本地一条都没有却要删远端时先拦下', async () => {
		const t = setup();
		t.setSnapshot([ev('a', '2026-12-02')]);
		await t.sync.syncNow();
		t.server.calls.length = 0;
		t.setSnapshot(null);
		expect(await t.sync.syncNow()).toMatchObject({ ok: true, deleted: 0 });
		expect(writes(t.server.calls)).toEqual([]);
		t.setSnapshot([]);
		const r = await t.sync.syncNow();
		expect(r.errors).toEqual([{ code: 'guard', source: ACC, calendar: PUSH }]);
		expect(writes(t.server.calls)).toEqual([]);
		expect(lexFiles(t.server)).toEqual([fileOf('a')]);
	});

	it('单次错误到上限就停手，不在网络抖动时狂发请求；之后自动同步退避', async () => {
		const t = setup({ calendars: [] });
		t.setSnapshot(Array.from({ length: 12 }, (_, i) => ev(`e${i}`, '2026-12-02')));
		t.server.setFail((req) => (req.method === 'PUT' ? { status: 503, headers: {}, text: '' } : null));
		const r = await t.sync.syncNow();
		expect(r.errors).toHaveLength(MAX_ERRORS_PER_RUN);
		expect(writes(t.server.calls)).toHaveLength(MAX_ERRORS_PER_RUN);
		// 间隔 15 分钟，失败一次后要等 30 分钟
		t.setNow(new Date(NOW.getTime() + 20 * 60_000));
		expect(t.sync.tick()).toBeNull();
		t.setNow(new Date(NOW.getTime() + 31 * 60_000));
		expect(t.sync.tick()).not.toBeNull();
	});

	it('PUT 遇到 412（别处刚改过）记为冲突，不覆盖', async () => {
		const t = setup({ calendars: [] });
		t.setSnapshot([ev('a', '2026-12-02')]);
		t.server.cals.get(PUSH)!.set(fileOf('a'), { ics: 'x', etag: '"1"' });
		t.server.setFail((req) => (req.method === 'PUT' ? { status: 412, headers: {}, text: '' } : null));
		const r = await t.sync.syncNow();
		expect(r.errors).toEqual([{ code: 'conflict', source: ACC, calendar: PUSH }]);
		expect(t.server.cals.get(PUSH)!.get(fileOf('a'))!.ics).toBe('x');
	});

	it('没开推送或没选目标日历时只拉不推', async () => {
		for (const over of [{ pushEnabled: false }, { pushCalendarUrl: '' }]) {
			const t = setup(over);
			t.setSnapshot([ev('a', '2026-12-02')]);
			await t.sync.syncNow();
			expect(writes(t.server.calls)).toEqual([]);
		}
	});
});

describe('并发与开关', () => {
	it('同时触发两次只跑一遍（单飞）', async () => {
		const t = setup({ pushEnabled: false, calendars: [{ url: WORK, name: '工作' }] });
		let release!: () => void;
		const gate = new Promise<void>((r) => { release = r; });
		const inner = t.deps.client;
		const slow: CalDavSyncDeps['client'] = {
			...inner,
			fetchEvents: async (...args) => { await gate; return inner.fetchEvents(...args); },
			putEvent: (...args) => inner.putEvent(...args),
			deleteEvent: (...args) => inner.deleteEvent(...args),
			listLexDaysEventRefs: (...args) => inner.listLexDaysEventRefs(...args),
		};
		const sync = new CalDavSync({ ...t.deps, client: slow });
		const a = sync.syncNow();
		const b = sync.syncNow();
		expect(a).toBe(b);
		expect(sync.syncing).toBe(true);
		release();
		await a;
		expect(sync.syncing).toBe(false);
		expect(t.server.calls.filter((c) => c.method === 'REPORT')).toHaveLength(1);
	});

	it('没开同步、没存密码时不发任何请求', async () => {
		const off = setup({ enabled: false });
		expect(off.sync.tick()).toBeNull();
		expect(await off.sync.syncNow()).toMatchObject({ skipped: 'disabled' });
		const noPass = setup();
		const sync = new CalDavSync({ ...noPass.deps, password: () => null });
		expect(await sync.syncNow()).toMatchObject({ skipped: 'no-password' });
		expect([...off.server.calls, ...noPass.server.calls]).toEqual([]);
	});
});

describe('密码不进 data.json', () => {
	it('设置清洗丢掉混进来的密码；旧 data.json 升级补上默认的 caldav', () => {
		const migrated = migrateSettings({ version: 12, caldav: { enabled: true, username: 'u', password: 'hunter2-secret', intervalMinutes: 1, calendars: [{ url: WORK, name: 'w', color: 'red', password: 'x' }] } });
		expect(JSON.stringify(migrated)).not.toContain('hunter2-secret');
		expect(migrated.caldav).toMatchObject({ enabled: true, syncIntervalMin: 5 });
		expect((migrated.caldav as CalDavSettings).accounts).toEqual([{
			id: expect.stringMatching(/^acc-[0-9a-f]{8}$/), name: '', preset: 'icloud', serverUrl: '', username: 'u', enabled: true,
			calendars: [{ url: WORK, name: 'w', enabled: true, color: 'red' }],
		}]);
		expect(migrateSettings({ version: 12 }).caldav).toEqual(cleanCalDav(undefined));
		expect(DEFAULT_SETTINGS.caldav).toEqual({
			enabled: false, accounts: [], subscriptions: [], pushEnabled: false, pushAccountId: '', pushCalendarUrl: '',
			pushHorizonDays: 90, syncIntervalMin: 15, syncWindowPastDays: 30, syncWindowFutureDays: 90,
		});
	});

	it('密码只在本机凭证存储里；设置和同步记录序列化后都不含密码', async () => {
		const backend = memoryBackend();
		const creds = new CredentialStore(backend, '我的库');
		const t = setup();
		const account = t.settings.accounts[0]!;
		creds.setAccountPassword(account, 'app-specific-pw-42');
		expect(creds.accountPassword(account)).toBe('app-specific-pw-42');
		expect(new CredentialStore(backend, '别的库').accountPassword(account)).toBeNull();
		const sync = new CalDavSync({ ...t.deps, password: (a) => creds.accountPassword(a) });
		t.setSnapshot([ev('a', '2026-12-02')]);
		expect((await sync.syncNow()).ok).toBe(true);
		const dataJson = JSON.stringify({ ...DEFAULT_SETTINGS, caldav: t.settings });
		expect(dataJson).not.toContain('app-specific-pw-42');
		expect(JSON.stringify(t.store.state)).not.toContain('app-specific-pw-42');
		creds.deleteAccount(account);
		expect(creds.accountPassword(account)).toBeNull();
		expect(caldavAccountId({ ...account, username: 'other' })).not.toBe(caldavAccountId(account));
	});
});
