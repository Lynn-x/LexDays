import { describe, expect, it, vi } from 'vitest';
import { CalDavClient, CalDavError, icloudUsernames, type CalDavAccount, type HttpResponse } from '../src/data/caldav/client';
import { parseXml } from '../src/data/caldav/xml';
import { mockTransport, ms } from './support/caldav-mock';

// 客户端用 window 的计时器（插件里弹出窗口也能用）；测试在 Node 里跑，借全局的
vi.stubGlobal('window', globalThis);

const icloud: CalDavAccount = { preset: 'icloud', serverUrl: '', username: 'me@icloud.com' };
const custom: CalDavAccount = { preset: 'custom', serverUrl: 'dav.example.com', username: '张三' };
const codeOf = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return e instanceof CalDavError ? e.code : String(e); } };

describe('XML 命名空间', () => {
	it('不同前缀写法、默认命名空间、实体和 CDATA 都按命名空间认', () => {
		const a = parseXml('<D:multistatus xmlns:D="DAV:"><D:response><D:href>/a&amp;b</D:href></D:response></D:multistatus>');
		const b = parseXml('<multistatus xmlns="DAV:"><response><href><![CDATA[/a&b]]></href></response></multistatus>');
		for (const root of [a, b]) {
			expect(root).toMatchObject({ ns: 'DAV:', name: 'multistatus' });
			expect(root!.children[0]!.children[0]!.text).toBe('/a&b');
		}
	});
});

describe('iCloud 账号', () => {
	const cn = ['+8613812345678', '13812345678', '8613812345678'];
	const entry = 'PROPFIND https://caldav.icloud.com/.well-known/caldav';
	const password = 'fake-test-pass-word';
	const denied = { status: 401, headers: {}, text: password };
	const auth = (user: string) => 'Basic ' + btoa(user + ':' + password);

	it.each([
		['  A-B+tag@icloud.com  ', ['A-B+tag@icloud.com']],
		['13812345678', cn], [' +86 138-1234-5678 ', cn], ['(86) 138 1234 5678', cn],
		['+852（6123）-4567', ['+85261234567', '85261234567']],
		['1234567', ['1234567']], ['+123456789012345', ['+123456789012345', '123456789012345']],
	] as const)('%s 只保留对应账号的等价写法，入口 401 后按顺序尝试且不重复', async (username, expected) => {
		expect(icloudUsernames(username)).toEqual(expected);
		const t = mockTransport({ [entry]: denied });
		const account = { ...icloud, username };
		const failure = new CalDavClient(t).discoverCalendars(account, password);
		await expect(failure).rejects.toMatchObject({ code: 'auth', status: 401, message: 'CalDAV auth (401)' });
		expect(t.calls.map((r) => r.headers.Authorization)).toEqual(expected.map(auth));
		expect(account.username).toBe(username);
	});

	it.each(['', 'name@', 'a@@icloud.com', 'a@.com', 'a@b', 'a b@icloud.com', 'a:b@icloud.com',
		'++8613812345678', '123456', '1234567890123456', '138a12345678', '138+12345678'])('无效账号 %s 不发请求', async (username) => {
		expect(icloudUsernames(username)).toEqual([]);
		const t = mockTransport({});
		await expect(new CalDavClient(t).discoverCalendars({ ...icloud, username }, password)).rejects.toMatchObject({ code: 'auth' });
		expect(t.calls).toHaveLength(0);
	});

	it.each([200, 207, 302, 400, 403, 404, 405, 429, 500, 501, 503, 599])('入口返回 %i，前面有 0–2 次 401 都立即停，不换入口', async (status) => {
		const code = status === 403 ? 'auth' : status === 429 || status >= 500 ? 'server' : 'not-caldav';
		for (let prior = 0; prior < cn.length; prior++) {
			let n = 0;
			const t = mockTransport({
				[entry]: () => n++ === prior ? { status, headers: {}, text: '<html></html>' } : denied,
				'PROPFIND https://caldav.icloud.com/': denied,
			});
			await expect(new CalDavClient(t).discoverCalendars({ ...icloud, username: cn[1]! }, password))
				.rejects.toMatchObject({ code, status });
			expect(t.calls.map((r) => [r.method + ' ' + r.url, r.headers.Authorization]))
				.toEqual(cn.slice(0, prior + 1).map((u) => [entry, auth(u)]));
		}
	});

	it('入口重定向后即使收到 401 也不再换用户名，连续跳转不能突破手机号的请求上限', async () => {
		const redirect = { status: 301, headers: { Location: '/' }, text: '' };
		const root = 'PROPFIND https://caldav.icloud.com/';
		const through = mockTransport({ [entry]: redirect, [root]: denied });
		await expect(new CalDavClient(through).discoverCalendars({ ...icloud, username: cn[1]! }, password))
			.rejects.toMatchObject({ code: 'auth', status: 401 });
		expect(through.calls.map((r) => r.headers.Authorization)).toEqual([auth(cn[0]!), auth(cn[0]!)]);
		for (const username of [cn[1]!, '+85261234567', '1234567']) {
			const loop = mockTransport({ [entry]: redirect, [root]: redirect });
			await expect(new CalDavClient(loop).discoverCalendars({ ...icloud, username }, password))
				.rejects.toMatchObject({ code: 'not-caldav' });
			expect(loop.calls).toHaveLength(icloudUsernames(username).length);
		}
	});

	it('网络中断不重试，异常和控制台都不包含密码或认证头', async () => {
		const logs = (['log', 'info', 'warn', 'error'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
		const debug = vi.mocked(console.debug).mockClear();
		try {
			const t = mockTransport({ [entry]: () => { throw new Error(password + auth(cn[0]!)); } });
			await expect(new CalDavClient(t).discoverCalendars({ ...icloud, username: cn[1]! }, password))
				.rejects.toMatchObject({ code: 'unreachable', message: 'CalDAV unreachable' });
			expect(t.calls).toHaveLength(1);
			for (const log of [...logs, debug]) expect(log).not.toHaveBeenCalled();
		} finally {
			for (const log of logs) log.mockRestore();
		}
	});

	it('其他服务商的数字账号按原样认证一次', async () => {
		const t = mockTransport({ 'PROPFIND https://dav.example.com/.well-known/caldav': denied });
		await expect(new CalDavClient(t).discoverCalendars({ ...custom, username: cn[1]! }, password)).rejects.toMatchObject({ status: 401 });
		expect(t.calls.map((r) => r.headers.Authorization)).toEqual([auth(cn[1]!)]);
	});
});

describe('发现日历', () => {
	it('iCloud：跟随主域重定向，两步 PROPFIND 找到日历主目录，只留能放事件的日历', async () => {
		const t = mockTransport({
			'PROPFIND https://caldav.icloud.com/.well-known/caldav': { status: 301, headers: { Location: 'https://p63-caldav.icloud.com/' }, text: '' },
			'PROPFIND https://p63-caldav.icloud.com/': ms(`<?xml version="1.0"?>
<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop>
  <current-user-principal><href>/1234567/principal/</href></current-user-principal>
</prop><status>HTTP/1.1 200 OK</status></propstat>
<propstat><prop><calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"/></prop><status>HTTP/1.1 404 Not Found</status></propstat></response></multistatus>`),
			'PROPFIND https://p63-caldav.icloud.com/1234567/principal/': ms(`<multistatus xmlns="DAV:"><response><href>/1234567/principal/</href>
<propstat><prop><calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">https://p63-caldav.icloud.com:443/1234567/calendars/</href></calendar-home-set></prop>
<status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`),
			'PROPFIND https://p63-caldav.icloud.com/1234567/calendars/': ms(`<multistatus xmlns="DAV:">
<response><href>/1234567/calendars/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/1234567/calendars/home/</href><propstat><prop>
  <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>
  <displayname>家庭</displayname>
  <calendar-color xmlns="http://apple.com/ns/ical/">#FF2968FF</calendar-color>
  <getctag xmlns="http://calendarserver.org/ns/">HwoQEgw</getctag>
  <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VEVENT"/></supported-calendar-component-set>
</prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/1234567/calendars/tasks/</href><propstat><prop>
  <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><displayname>提醒事项</displayname>
  <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VTODO"/></supported-calendar-component-set>
</prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/1234567/calendars/inbox/</href><propstat><prop><resourcetype><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
</multistatus>`),
		});
		const { calendars: list } = await new CalDavClient(t).discoverCalendars(icloud, 'app-pass');
		expect(list).toEqual([{ url: 'https://p63-caldav.icloud.com/1234567/calendars/home/', name: '家庭', color: '#ff2968', ctag: 'HwoQEgw' }]);
		expect(t.calls[0]!.headers.Authorization).toBe(`Basic ${Buffer.from('me@icloud.com:app-pass').toString('base64')}`);
		expect(t.calls[1]!.headers.Authorization).toBe(t.calls[0]!.headers.Authorization);
		expect(t.calls.map((c) => c.headers.Depth)).toEqual(['0', '0', '0', '1']);
	});

	it('通用 CalDAV：地址不对时退到 /.well-known/caldav；D:、cal:、CS:、ICAL: 前缀都认；只读日历标出来', async () => {
		const t = mockTransport({
			'PROPFIND https://dav.example.com/': { status: 405, headers: {}, text: '' },
			'PROPFIND https://dav.example.com/.well-known/caldav': { status: 301, headers: { location: '/remote.php/dav/' }, text: '' },
			'PROPFIND https://dav.example.com/remote.php/dav/': ms(`<D:multistatus xmlns:D="DAV:"><D:response><D:href>/remote.php/dav/</D:href>
<D:propstat><D:prop><D:current-user-principal><D:href>/remote.php/dav/principals/users/zs/</D:href></D:current-user-principal></D:prop>
<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`),
			'PROPFIND https://dav.example.com/remote.php/dav/principals/users/zs/': ms(`<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
<d:response><d:href>/remote.php/dav/principals/users/zs/</d:href><d:propstat><d:prop>
<cal:calendar-home-set><d:href>/remote.php/dav/calendars/zs/</d:href></cal:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`),
			'PROPFIND https://dav.example.com/remote.php/dav/calendars/zs/': ms(`<d:multistatus xmlns:d="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:ICAL="http://apple.com/ns/ical/">
<d:response><d:href>/remote.php/dav/calendars/zs/personal/</d:href><d:propstat><d:prop>
  <d:resourcetype><d:collection/><C:calendar/></d:resourcetype><d:displayname>个人</d:displayname><ICAL:calendar-color>#0082C9</ICAL:calendar-color>
  <CS:getctag>ctag-1</CS:getctag>
  <d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>
</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
<d:response><d:href>/remote.php/dav/calendars/zs/holidays%20cn/</d:href><d:propstat><d:prop>
  <d:resourcetype><d:collection/><C:calendar/></d:resourcetype>
  <d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>
</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`),
		});
		expect((await new CalDavClient(t).discoverCalendars(custom, 'pw')).calendars).toEqual([
			{ url: 'https://dav.example.com/remote.php/dav/calendars/zs/personal/', name: '个人', color: '#0082c9', ctag: 'ctag-1' },
			{ url: 'https://dav.example.com/remote.php/dav/calendars/zs/holidays%20cn/', name: 'holidays cn', readOnly: true },
		]);
	});

	it('不跟随去别的站点的重定向，密码不外带', async () => {
		const t = mockTransport({ 'PROPFIND https://caldav.icloud.com/.well-known/caldav': { status: 302, headers: { Location: 'https://evil.example.net/' }, text: '' } });
		expect(await codeOf(new CalDavClient(t).discoverCalendars(icloud, 'pw'))).toBe('not-caldav');
		expect(t.calls.map((c) => c.url)).toEqual(['https://caldav.icloud.com/.well-known/caldav']);
	});

	it('错误分级：401 认证失败、网络不通、超时、5xx、不是 CalDAV 的普通网页', async () => {
		const status = (s: number) => mockTransport({ 'PROPFIND https://caldav.icloud.com/.well-known/caldav': { status: s, headers: {}, text: '<html></html>' } });
		expect(await codeOf(new CalDavClient(status(401)).discoverCalendars(icloud, 'x'))).toBe('auth');
		expect(await codeOf(new CalDavClient(status(403)).discoverCalendars(icloud, 'x'))).toBe('auth');
		expect(await codeOf(new CalDavClient(status(503)).discoverCalendars(icloud, 'x'))).toBe('server');
		expect(await codeOf(new CalDavClient(status(200)).discoverCalendars(icloud, 'x'))).toBe('not-caldav');
		const down = (async () => { throw new Error('ECONNREFUSED'); });
		expect(await codeOf(new CalDavClient(down).discoverCalendars(icloud, 'x'))).toBe('unreachable');
		const hang = () => new Promise<never>(() => {});
		expect(await codeOf(new CalDavClient(hang, 10).discoverCalendars(icloud, 'x'))).toBe('unreachable');
		expect(await codeOf(new CalDavClient(status(200)).discoverCalendars({ ...custom, serverUrl: '' }, 'x'))).toBe('not-caldav');
	});
});

describe('事件读写', () => {
	const calUrl = 'https://dav.example.com/cal/work/';

	it('REPORT calendar-query 带 UTC 时间窗口，取回 calendar-data 和 ETag', async () => {
		const t = mockTransport({
			[`REPORT ${calUrl}`]: ms(`<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
<d:response><d:href>/cal/work/a.ics</d:href><d:propstat><d:prop><d:getetag>&quot;e1&quot;</d:getetag>
<cal:calendar-data>BEGIN:VCALENDAR&#13;
BEGIN:VEVENT&#13;
UID:a&#13;
END:VEVENT&#13;
END:VCALENDAR&#13;
</cal:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
<d:response><d:href>/cal/work/b.ics</d:href><d:propstat><d:prop><d:getetag>"e2"</d:getetag><cal:calendar-data><![CDATA[BEGIN:VCALENDAR
END:VCALENDAR]]></cal:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`),
		});
		const got = await new CalDavClient(t).fetchEvents(custom, 'pw', calUrl, { from: '2026-12-01', to: '2026-12-31' });
		expect(got.map((e) => [e.href, e.etag])).toEqual([[`${calUrl}a.ics`, '"e1"'], [`${calUrl}b.ics`, '"e2"']]);
		expect(got[0]!.ics).toContain('UID:a\r\n');
		expect(t.calls[0]!.body).toContain('<c:time-range start="20261130T000000Z" end="20270102T000000Z"/>');
		expect(t.calls[0]!.headers.Depth).toBe('1');
	});

	it('PUT：新建带 If-None-Match，更新带 If-Match，412 是冲突', async () => {
		const href = `${calUrl}lexdays-0123456789abcdef.ics`;
		let n = 0;
		const t = mockTransport({ [`PUT ${href}`]: (): HttpResponse => (++n < 3 ? { status: n === 1 ? 201 : 204, headers: { ETag: `"v${n}"` }, text: '' } : { status: 412, headers: {}, text: '' }) });
		const client = new CalDavClient(t);
		expect(await client.putEvent(custom, 'pw', href, 'ICS')).toEqual({ etag: '"v1"' });
		expect(t.calls[0]!.headers).toMatchObject({ 'If-None-Match': '*', 'Content-Type': 'text/calendar; charset=utf-8' });
		expect(await client.putEvent(custom, 'pw', href, 'ICS', '"v1"')).toEqual({ etag: '"v2"' });
		expect(t.calls[1]!.headers['If-Match']).toBe('"v1"');
		expect(await codeOf(client.putEvent(custom, 'pw', href, 'ICS', '"old"'))).toBe('conflict');
	});

	it('DELETE：成功、已经不在都算成功，412 是冲突', async () => {
		const t = mockTransport({
			[`DELETE ${calUrl}a.ics`]: { status: 204, headers: {}, text: '' },
			[`DELETE ${calUrl}c.ics`]: { status: 412, headers: {}, text: '' },
		});
		const client = new CalDavClient(t);
		expect(await codeOf(client.deleteEvent(custom, 'pw', `${calUrl}a.ics`, '"e"'))).toBe('ok');
		expect(t.calls[0]!.headers['If-Match']).toBe('"e"');
		expect(await codeOf(client.deleteEvent(custom, 'pw', `${calUrl}gone.ics`))).toBe('ok');
		expect(await codeOf(client.deleteEvent(custom, 'pw', `${calUrl}c.ics`, '"e"'))).toBe('conflict');
	});

	it('只列出本插件写的 lexdays-<hash>.ics', async () => {
		const t = mockTransport({
			[`PROPFIND ${calUrl}`]: ms(`<d:multistatus xmlns:d="DAV:">
<d:response><d:href>/cal/work/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
<d:response><d:href>/cal/work/lexdays-0123456789abcdef.ics</d:href><d:propstat><d:prop><d:getetag>"x"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
<d:response><d:href>/cal/work/lexdays-notmine.ics</d:href><d:propstat><d:prop><d:getetag>"y"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
<d:response><d:href>/cal/work/8F2A-user-event.ics</d:href><d:propstat><d:prop><d:getetag>"z"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
</d:multistatus>`),
		});
		expect(await new CalDavClient(t).listLexDaysEventRefs(custom, 'pw', calUrl)).toEqual([
			{ href: `${calUrl}lexdays-0123456789abcdef.ics`, etag: '"x"', uid: 'lexdays-0123456789abcdef@lexdays.local' },
		]);
	});
});

describe('内置服务商：企业微信、飞书、钉钉', () => {
	const cal = (href: string, name: string) => `<response><href>${href}</href><propstat><prop>
  <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><displayname>${name}</displayname>
</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
	const home = (href: string, inner: string) => ms(`<multistatus xmlns="DAV:"><response><href>${href}</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>${inner}</multistatus>`);

	it('每个服务商固定走自己的地址，不看填的服务器地址', async () => {
		const seen: string[] = [];
		for (const preset of ['icloud', 'wecom', 'feishu', 'dingtalk'] as const) {
			const t = mockTransport({});
			await codeOf(new CalDavClient(t).discoverCalendars({ preset, serverUrl: 'https://ignored.example.com', username: 'u@example.com' }, 'pw'));
			seen.push(t.calls[0]!.url);
		}
		expect(seen).toEqual(['https://caldav.icloud.com/.well-known/caldav', 'https://caldav.wecom.work/.well-known/caldav', 'https://caldav.feishu.cn/.well-known/caldav', 'https://calendar.dingtalk.com/.well-known/caldav']);
	});

	it('企业微信：根地址同主域重定向到子路径，principal 和主目录都是相对地址', async () => {
		const t = mockTransport({
			'PROPFIND https://caldav.wecom.work/': { status: 302, headers: { Location: '/dav/' }, text: '' },
			'PROPFIND https://caldav.wecom.work/dav/': ms(`<multistatus xmlns="DAV:"><response><href>/dav/</href><propstat><prop>
  <current-user-principal><href>principals/zhangsan/</href></current-user-principal></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`),
			'PROPFIND https://caldav.wecom.work/dav/principals/zhangsan/': ms(`<multistatus xmlns="DAV:"><response><href>/dav/principals/zhangsan/</href><propstat><prop>
  <calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">../../calendars/zhangsan/</href></calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`),
			'PROPFIND https://caldav.wecom.work/dav/calendars/zhangsan/': home('/dav/calendars/zhangsan/', cal('/dav/calendars/zhangsan/work/', '工作日程')),
		});
		const { calendars: list } = await new CalDavClient(t).discoverCalendars({ preset: 'wecom', serverUrl: '', username: 'zhangsan' }, 'pw');
		expect(list).toEqual([{ url: 'https://caldav.wecom.work/dav/calendars/zhangsan/work/', name: '工作日程' }]);
	});

	it('/.well-known/caldav 跟随到同主域的子域', async () => {
		const t = mockTransport({
			'PROPFIND https://caldav.feishu.cn/.well-known/caldav': { status: 301, headers: { Location: 'https://caldav-1.feishu.cn/u/123/' }, text: '' },
			'PROPFIND https://caldav-1.feishu.cn/u/123/': ms(`<multistatus xmlns="DAV:"><response><href>/u/123/</href><propstat><prop>
  <calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">/u/123/calendars/</href></calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`),
			'PROPFIND https://caldav-1.feishu.cn/u/123/calendars/': home('/u/123/calendars/', cal('primary/', '我的日历')),
		});
		const { calendars: list } = await new CalDavClient(t).discoverCalendars({ preset: 'feishu', serverUrl: '', username: 'u_abc' }, 'pw');
		expect(list).toEqual([{ url: 'https://caldav-1.feishu.cn/u/123/calendars/primary/', name: '我的日历' }]);
		expect(t.calls.map((c) => c.url)).toEqual([
			'https://caldav.feishu.cn/.well-known/caldav', 'https://caldav-1.feishu.cn/u/123/', 'https://caldav-1.feishu.cn/u/123/calendars/',
		]);
	});

	it('钉钉：主目录给的是完整地址（带端口）；重定向到别的站点时不带密码过去', async () => {
		const t = mockTransport({
			'PROPFIND https://calendar.dingtalk.com/': ms(`<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop>
  <calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">https://calendar.dingtalk.com:443/dav/u_1/</href></calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`),
			'PROPFIND https://calendar.dingtalk.com/dav/u_1/': home('/dav/u_1/', cal('/dav/u_1/primary/', '钉钉日历')),
		});
		expect((await new CalDavClient(t).discoverCalendars({ preset: 'dingtalk', serverUrl: '', username: 'u_1' }, 'pw')).calendars)
			.toEqual([{ url: 'https://calendar.dingtalk.com/dav/u_1/primary/', name: '钉钉日历' }]);
		const evil = mockTransport({ 'PROPFIND https://calendar.dingtalk.com/': { status: 302, headers: { Location: 'https://login.example.net/' }, text: '' } });
		expect(await codeOf(new CalDavClient(evil).discoverCalendars({ preset: 'dingtalk', serverUrl: '', username: 'u' }, 'pw'))).toBe('not-caldav');
		expect(evil.calls.map((c) => c.url)).toEqual(['https://calendar.dingtalk.com/.well-known/caldav', 'https://calendar.dingtalk.com/']);
	});
});

describe('入口顺序（RFC 6764）：按 2026-12 实测的四家服务器状态码', () => {
	const auth = (pw: string) => `Basic ${Buffer.from(`u@example.com:${pw}`).toString('base64')}`;
	const principal = (href: string, home: string) => ms(`<multistatus xmlns="DAV:"><response><href>${href}</href><propstat><prop>
  <current-user-principal><href>${href}</href></current-user-principal>
  <calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">${home}</href></calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`);
	const listing = (home: string) => ms(`<multistatus xmlns="DAV:"><response><href>${home}</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>${home}work/</href><propstat><prop><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><displayname>日程</displayname></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`);
	/** 密码对就回 ok，不对回 401（和真服务器一样先要认证） */
	const guarded = (ok: HttpResponse) => (req: { headers: Record<string, string> }) => (req.headers.Authorization === auth('right') ? ok : { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' }, text: '' });
	const account = (preset: CalDavAccount['preset']): CalDavAccount => ({ preset, serverUrl: '', username: 'u@example.com' });

	it.each([
		['13812345678', '+8613812345678', 207, 1],
		['+86 138-1234-5678', '13812345678', 200, 2],
		['8613812345678', '8613812345678', 207, 3],
		['+852 6123 4567', '85261234567', 200, 2],
		[' User-tag+me@icloud.com ', 'User-tag+me@icloud.com', 207, 1],
	] as const)('iCloud %s 入口认证后停止回退，列日历和返回给设置页的用户名都是 %s', async (username, user, status, attempts) => {
		const expected = 'Basic ' + btoa(user + ':pw');
		const t = mockTransport({
			'PROPFIND https://caldav.icloud.com/.well-known/caldav': (req) => req.headers.Authorization === expected
				? { ...principal('/p/', '/cal/'), status } : { status: 401, headers: {}, text: '' },
			'PROPFIND https://caldav.icloud.com/cal/': { ...listing('/cal/'), status },
		});
		const input = { ...icloud, username };
		expect(await new CalDavClient(t).discoverCalendars(input, 'pw')).toEqual({
			username: user, calendars: [{ url: 'https://caldav.icloud.com/cal/work/', name: '日程' }],
		});
		expect(t.calls).toHaveLength(attempts + 1);
		expect(t.calls.at(-1)!.headers.Authorization).toBe(expected);
		expect(input.username).toBe(username);
	});

	it.each(['home', 'listing'] as const)('首次已认证，%s 再收到 401 不回退', async (step) => {
		const t = mockTransport({
			'PROPFIND https://caldav.icloud.com/.well-known/caldav': step === 'listing' ? principal('/p/', '/cal/')
				: ms('<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop><current-user-principal><href>/p/</href></current-user-principal></prop></propstat></response></multistatus>'),
			'PROPFIND https://caldav.icloud.com/p/': { status: 401, headers: {}, text: '' },
			'PROPFIND https://caldav.icloud.com/cal/': { status: 401, headers: {}, text: '' },
		});
		await expect(new CalDavClient(t).discoverCalendars({ ...icloud, username: '13812345678' }, 'pw')).rejects.toMatchObject({ status: 401 });
		expect(t.calls).toHaveLength(2);
		expect(t.calls[1]!.headers.Authorization).toBe(t.calls[0]!.headers.Authorization);
	});

	it('企业微信：根路径 403、/.well-known/caldav 才是入口；密码对能找到日历，不对才报认证失败', async () => {
		const routes = {
			'PROPFIND https://caldav.wecom.work/': { status: 403, headers: {}, text: 'Forbidden' },
			'PROPFIND https://caldav.wecom.work/.well-known/caldav': guarded(principal('/principals/u/', '/calendars/u/')),
			'PROPFIND https://caldav.wecom.work/calendars/u/': guarded(listing('/calendars/u/')),
		};
		const ok = mockTransport(routes);
		expect((await new CalDavClient(ok).discoverCalendars(account('wecom'), 'right')).calendars).toEqual([{ url: 'https://caldav.wecom.work/calendars/u/work/', name: '日程' }]);
		expect(ok.calls[0]!.url).toBe('https://caldav.wecom.work/.well-known/caldav');
		expect(ok.calls.map((c) => c.url)).not.toContain('https://caldav.wecom.work/');
		expect(await codeOf(new CalDavClient(mockTransport(routes)).discoverCalendars(account('wecom'), 'wrong'))).toBe('auth');
	});

	it('钉钉：根路径 405，/.well-known/caldav 302 到 /dav/principals/，跟过去时带着同一份认证', async () => {
		const t = mockTransport({
			'PROPFIND https://calendar.dingtalk.com/': { status: 405, headers: {}, text: '' },
			'PROPFIND https://calendar.dingtalk.com/.well-known/caldav': { status: 302, headers: { Location: 'https://calendar.dingtalk.com/dav/principals/' }, text: '' },
			'PROPFIND https://calendar.dingtalk.com/dav/principals/': guarded(principal('/dav/principals/u/', '/dav/u/')),
			'PROPFIND https://calendar.dingtalk.com/dav/u/': guarded(listing('/dav/u/')),
		});
		expect((await new CalDavClient(t).discoverCalendars(account('dingtalk'), 'right')).calendars).toEqual([{ url: 'https://calendar.dingtalk.com/dav/u/work/', name: '日程' }]);
		expect(t.calls.map((c) => c.url)).toEqual(['https://calendar.dingtalk.com/.well-known/caldav', 'https://calendar.dingtalk.com/dav/principals/', 'https://calendar.dingtalk.com/dav/u/']);
		expect(t.calls.every((c) => c.headers.Authorization === auth('right'))).toBe(true);
	});

	it('飞书：/.well-known/caldav 404，退回根路径；密码不对报认证失败', async () => {
		const routes = {
			'PROPFIND https://caldav.feishu.cn/': guarded(principal('/principals/u/', '/calendars/u/')),
			'PROPFIND https://caldav.feishu.cn/calendars/u/': guarded(listing('/calendars/u/')),
		};
		const ok = mockTransport(routes);
		expect((await new CalDavClient(ok).discoverCalendars(account('feishu'), 'right')).calendars).toEqual([{ url: 'https://caldav.feishu.cn/calendars/u/work/', name: '日程' }]);
		expect(ok.calls.map((c) => c.url).slice(0, 2)).toEqual(['https://caldav.feishu.cn/.well-known/caldav', 'https://caldav.feishu.cn/']);
		expect(await codeOf(new CalDavClient(mockTransport(routes)).discoverCalendars(account('feishu'), 'wrong'))).toBe('auth');
	});

	it('iCloud：两个入口都要认证，密码不对第一个入口就报认证失败，不再多试', async () => {
		const routes = {
			'PROPFIND https://caldav.icloud.com/.well-known/caldav': guarded({ status: 301, headers: { Location: 'https://caldav.icloud.com/' }, text: '' }),
			'PROPFIND https://caldav.icloud.com/': guarded(principal('/123/principal/', '/123/calendars/')),
			'PROPFIND https://caldav.icloud.com/123/calendars/': guarded(listing('/123/calendars/')),
		};
		expect((await new CalDavClient(mockTransport(routes)).discoverCalendars(account('icloud'), 'right')).calendars).toEqual([{ url: 'https://caldav.icloud.com/123/calendars/work/', name: '日程' }]);
		const bad = mockTransport(routes);
		expect(await codeOf(new CalDavClient(bad).discoverCalendars(account('icloud'), 'wrong'))).toBe('auth');
		expect(bad.calls).toHaveLength(1);
	});

	it('一个入口 403、另一个 404：不是认证失败；两个都 403 才是；501 当作此路不通', async () => {
		const mix = mockTransport({ 'PROPFIND https://caldav.wecom.work/': { status: 403, headers: {}, text: '' } });
		expect(await codeOf(new CalDavClient(mix).discoverCalendars(account('wecom'), 'x'))).toBe('not-caldav');
		const both = mockTransport({
			'PROPFIND https://caldav.wecom.work/': { status: 403, headers: {}, text: '' },
			'PROPFIND https://caldav.wecom.work/.well-known/caldav': { status: 403, headers: {}, text: '' },
		});
		expect(await codeOf(new CalDavClient(both).discoverCalendars(account('wecom'), 'x'))).toBe('auth');
		const nope = mockTransport({
			'PROPFIND https://dav.example.com/.well-known/caldav': { status: 501, headers: {}, text: '' },
			'PROPFIND https://dav.example.com/': principal('/p/', '/cal/'),
			'PROPFIND https://dav.example.com/cal/': listing('/cal/'),
		});
		expect((await new CalDavClient(nope).discoverCalendars({ preset: 'custom', serverUrl: 'dav.example.com', username: 'u' }, 'x')).calendars).toHaveLength(1);
	});

	it('自填了具体路径：先试这个路径，再试 /.well-known/caldav', async () => {
		const t = mockTransport({});
		await codeOf(new CalDavClient(t).discoverCalendars({ preset: 'custom', serverUrl: 'https://dav.example.com/remote.php/dav', username: 'u' }, 'x'));
		expect(t.calls.map((c) => c.url)).toEqual(['https://dav.example.com/remote.php/dav', 'https://dav.example.com/.well-known/caldav']);
	});
});

describe('取事件：只回地址、时间窗口查询为空的服务器（企业微信、QQ 邮箱一类）', () => {
	const CAL = 'https://caldav.wecom.work/calendars/u/work/';
	const acct: CalDavAccount = { preset: 'wecom', serverUrl: '', username: 'u' };
	const range = { from: '2026-12-01', to: '2026-12-31' };
	const ics = (uid: string, title: string) => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;TZID="China Standard Time":20261215T090000\r\nSUMMARY:${title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
	const row = (href: string, inner = '') => `<response><href>${href}</href><propstat><prop>${inner}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
	const etag = (e: string) => `<getetag>"${e}"</getetag>`;
	const data = (text: string) => `<calendar-data xmlns="urn:ietf:params:xml:ns:caldav">${text}</calendar-data>`;
	const reports = (t: { calls: { method: string; body?: string }[] }) => t.calls.filter((c) => c.method === 'REPORT').map((c) => (c.body?.includes('calendar-multiget') ? 'multiget' : 'query'));
	vi.spyOn(console, 'debug').mockImplementation(() => {});

	it('calendar-query 只回地址和 ETag：自动用 calendar-multiget 取回内容', async () => {
		const t = mockTransport({
			[`REPORT ${CAL}`]: (req) => (req.body!.includes('calendar-multiget')
				? ms(`<multistatus xmlns="DAV:">${row('/calendars/u/work/a.ics', etag('1') + data(ics('a', '周会')))}${row('/calendars/u/work/b', etag('2') + data(ics('b', '客户拜访')))}</multistatus>`)
				: ms(`<multistatus xmlns="DAV:">${row('/calendars/u/work/', '<resourcetype><collection/></resourcetype>')}${row('/calendars/u/work/a.ics', etag('1'))}${row('/calendars/u/work/b', etag('2'))}</multistatus>`)),
		});
		const events = await new CalDavClient(t).fetchEvents(acct, 'pw', CAL, range);
		expect(events.map((e) => [e.href, e.etag])).toEqual([[`${CAL}a.ics`, '"1"'], [`${CAL}b`, '"2"']]);
		expect(events[1]!.ics).toContain('客户拜访');
		expect(reports(t)).toEqual(['query', 'multiget']);
		const body = t.calls.find((c) => c.body?.includes('calendar-multiget'))!.body!;
		expect(body).toContain('<d:href>/calendars/u/work/a.ics</d:href>');
		expect(body).not.toContain('<d:href>/calendars/u/work/</d:href>');
	});

	it('calendar-multiget 不支持：退到逐个 GET', async () => {
		const t = mockTransport({
			[`REPORT ${CAL}`]: (req) => (req.body!.includes('calendar-multiget') ? { status: 400, headers: {}, text: '' }
				: ms(`<multistatus xmlns="DAV:">${row('/calendars/u/work/a.ics', etag('1'))}</multistatus>`)),
			[`GET ${CAL}a.ics`]: { status: 200, headers: { ETag: '"1"' }, text: ics('a', '周会') },
		});
		const events = await new CalDavClient(t).fetchEvents(acct, 'pw', CAL, range);
		expect(events).toEqual([{ href: `${CAL}a.ics`, etag: '"1"', ics: ics('a', '周会') }]);
	});

	it('calendar-query 回空：列出日历里的条目（不限 .ics 后缀，跳过子目录），再 multiget / GET 取内容', async () => {
		const t = mockTransport({
			[`REPORT ${CAL}`]: (req) => (req.body!.includes('calendar-multiget')
				? ms(`<multistatus xmlns="DAV:">${row('/calendars/u/work/evt-1', etag('1') + data(ics('e1', '站会')))}</multistatus>`)
				: ms('<multistatus xmlns="DAV:"></multistatus>')),
			[`PROPFIND ${CAL}`]: ms(`<multistatus xmlns="DAV:">${row('/calendars/u/work/', '<resourcetype><collection/></resourcetype>')}${row('/calendars/u/work/inbox/', '<resourcetype><collection/></resourcetype>')}${row('/calendars/u/work/evt-1', etag('1'))}${row('/calendars/u/work/evt-2.ics', etag('2'))}</multistatus>`),
			[`GET ${CAL}evt-2.ics`]: { status: 200, headers: {}, text: ics('e2', '复盘') },
		});
		const events = await new CalDavClient(t).fetchEvents(acct, 'pw', CAL, range);
		expect(events.map((e) => e.href)).toEqual([`${CAL}evt-1`, `${CAL}evt-2.ics`]);
		expect(t.calls.map((c) => `${c.method} ${c.url.replace(CAL, '')}`)).toEqual(['REPORT ', 'REPORT ', 'PROPFIND ', 'REPORT ', 'GET evt-2.ics']);
		expect(t.calls.find((c) => c.method === 'PROPFIND')!.headers.Depth).toBe('1');
		expect(console.debug).toHaveBeenCalledWith('[LexDays CalDAV] rangeQuery=0 fullQuery=0 propfind=2 multiget=1 get=1');
	});

	it('列出的条目最多取 300 条；GET 同时最多 5 个；诊断输出不含地址和标题', async () => {
		let inFlight = 0, peak = 0;
		const rows = Array.from({ length: 320 }, (_, i) => row(`/calendars/u/work/e${i}`, etag(String(i)))).join('');
		const t = mockTransport({
			[`REPORT ${CAL}`]: (req) => (req.body!.includes('calendar-multiget') ? { status: 501, headers: {}, text: '' } : ms('<multistatus xmlns="DAV:"></multistatus>')),
			[`PROPFIND ${CAL}`]: ms(`<multistatus xmlns="DAV:">${rows}</multistatus>`),
		});
		const base = t;
		const slow = Object.assign(async (req: Parameters<typeof t>[0]) => {
			if (req.method !== 'GET') return base(req);
			inFlight++; peak = Math.max(peak, inFlight);
			await new Promise((r) => setTimeout(r, 1));
			inFlight--;
			base.calls.push(req);
			return { status: 200, headers: {}, text: ics(req.url, '保密标题') };
		}, { calls: base.calls });
		vi.mocked(console.debug).mockClear();
		const events = await new CalDavClient(slow).fetchEvents(acct, 'secret-pw', CAL, range);
		expect(events).toHaveLength(300);
		expect(peak).toBeLessThanOrEqual(5);
		expect(t.calls.filter((c) => c.body?.includes('calendar-multiget'))).toHaveLength(1);
		const logged = vi.mocked(console.debug).mock.calls.flat().join(' ');
		expect(logged).toBe('[LexDays CalDAV] rangeQuery=0 fullQuery=0 propfind=300 multiget=0 get=300');
		expect(logged).not.toMatch(/secret|保密|calendars/);
	});

	it('兜底途中认证失败照常报出来；日历真的是空的就返回空', async () => {
		const empty = mockTransport({ [`REPORT ${CAL}`]: ms('<multistatus xmlns="DAV:"></multistatus>'), [`PROPFIND ${CAL}`]: ms(`<multistatus xmlns="DAV:">${row('/calendars/u/work/')}</multistatus>`) });
		expect(await new CalDavClient(empty).fetchEvents(acct, 'pw', CAL, range)).toEqual([]);
		const denied = mockTransport({ [`REPORT ${CAL}`]: ms('<multistatus xmlns="DAV:"></multistatus>'), [`PROPFIND ${CAL}`]: { status: 401, headers: {}, text: '' } });
		expect(await codeOf(new CalDavClient(denied).fetchEvents(acct, 'pw', CAL, range))).toBe('auth');
	});
});

describe('兜底遇到 403 不误报密码错（企业微信：日历目录 PROPFIND 403）', () => {
	const CAL = 'https://caldav.wecom.work/calendars/u/work/';
	const acct: CalDavAccount = { preset: 'wecom', serverUrl: '', username: 'u' };
	const range = { from: '2026-12-01', to: '2026-12-31' };
	const ics = (uid: string, title: string) => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;TZID="China Standard Time":20261215T090000\r\nSUMMARY:${title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
	const empty = ms('<multistatus xmlns="DAV:"></multistatus>');
	const forbidden = { status: 403, headers: {}, text: 'Forbidden' };
	const kind = (body = '') => (body.includes('calendar-multiget') ? 'multiget' : body.includes('time-range') ? 'range' : 'full');
	vi.spyOn(console, 'debug').mockImplementation(() => {});

	it('窗口查询 207 空、PROPFIND 403：先试不带窗口的查询，拉回日程，不报认证失败', async () => {
		const t = mockTransport({
			[`REPORT ${CAL}`]: (req) => (kind(req.body) === 'range' ? empty
				// 默认命名空间 + 大写元素名，也要认出 calendar-data
				: ms(`<D:multistatus xmlns:D="DAV:"><D:response><D:href>/calendars/u/work/e1</D:href><D:propstat><D:prop>
<D:getetag>"1"</D:getetag><CALENDAR-DATA xmlns="urn:ietf:params:xml:ns:caldav">${ics('e1', '周会')}</CALENDAR-DATA>
</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`)),
			[`PROPFIND ${CAL}`]: forbidden,
		});
		const events = await new CalDavClient(t).fetchEvents(acct, 'pw', CAL, range);
		expect(events).toEqual([{ href: `${CAL}e1`, etag: '"1"', ics: ics('e1', '周会') }]);
		expect(t.calls.map((c) => `${c.method}:${kind(c.body)}`)).toEqual(['REPORT:range', 'REPORT:full']);
		const full = t.calls[1]!.body!;
		expect(full).toContain('<c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter>');
		expect(full).not.toContain('time-range');
		expect(console.debug).toHaveBeenCalledWith('[LexDays CalDAV] rangeQuery=0 fullQuery=1 propfind=0 multiget=0 get=0');
	});

	it('首步 207 空，之后每种兜底都 403：正常返回 0 条，不报认证失败', async () => {
		const t = mockTransport({
			[`REPORT ${CAL}`]: (req) => (kind(req.body) === 'range' ? empty : forbidden),
			[`PROPFIND ${CAL}`]: forbidden,
		});
		expect(await new CalDavClient(t).fetchEvents(acct, 'pw', CAL, range)).toEqual([]);
		expect(t.calls.map((c) => c.method)).toEqual(['REPORT', 'REPORT', 'PROPFIND']);
	});

	it('取内容的兜底（multiget、GET）也是 403 时安静跳过；中途 401 才报认证失败', async () => {
		const linksOnly = ms('<multistatus xmlns="DAV:"><response><href>/calendars/u/work/e1</href><propstat><prop><getetag>"1"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>');
		const quiet = mockTransport({
			[`REPORT ${CAL}`]: (req) => (kind(req.body) === 'multiget' ? forbidden : linksOnly),
			[`GET ${CAL}e1`]: forbidden,
		});
		expect(await new CalDavClient(quiet).fetchEvents(acct, 'pw', CAL, range)).toEqual([]);
		const signedOut = mockTransport({
			[`REPORT ${CAL}`]: (req) => (kind(req.body) === 'range' ? empty : { status: 401, headers: {}, text: '' }),
		});
		expect(await codeOf(new CalDavClient(signedOut).fetchEvents(acct, 'pw', CAL, range))).toBe('auth');
	});

	it('发现日历：企业微信给的相对地址拼出来不多斜杠；大写元素名和默认命名空间都认', async () => {
		const t = mockTransport({
			'PROPFIND https://caldav.wecom.work/.well-known/caldav': ms(`<multistatus xmlns="DAV:"><response><href>/principals/u/</href><propstat><prop>
<CALENDAR-HOME-SET xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">/calendars/u/</href></CALENDAR-HOME-SET></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`),
			'PROPFIND https://caldav.wecom.work/calendars/u/': ms(`<multistatus xmlns="DAV:"><response><href>/calendars/u/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/calendars/u/work/</href><propstat><prop><ResourceType><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></ResourceType><displayname>日程</displayname></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`),
		});
		expect((await new CalDavClient(t).discoverCalendars(acct, 'pw')).calendars).toEqual([{ url: 'https://caldav.wecom.work/calendars/u/work/', name: '日程' }]);
	});
});
