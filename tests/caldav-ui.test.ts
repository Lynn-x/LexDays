// Item 157 / 167：「连接」页签（日历同步总控、已连接的日历、添加日历七个入口、其他连接），外部日程进周 / 月视图（只读、参与分栏），双语。
import { readFileSync } from 'node:fs';
import type { PluginManifest } from 'obsidian';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { vi.stubGlobal('$state', <T>(value: T) => value); });
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));

import LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { CalDavClient, CalDavError, type CalendarDiscovery } from '../src/data/caldav/client';
import { externalOn, toExternalEvents, type ExternalEvent } from '../src/data/caldav/external';
import { CredentialStore, memoryBackend } from '../src/data/caldav/credentials';
import { addSubscription, removeAccount, removeSubscription } from '../src/data/caldav/sources';
import { CalDavSync, memoryStateStore, type SourceStatus, type SyncSummary } from '../src/data/caldav/sync';
import { colorFromHex } from '../src/domain/colors';
import { placeLanes } from '../src/domain/timeline';
import { parseIcsEvents } from '../src/domain/ics';
import { accountStatus, mergeDiscovered, presetServer, syncErrorText, syncStatusText, type ConnectHost } from '../src/settings/caldavPage';
import { connectGroups } from '../src/settings/connect';
import { subscriptionErrorText } from '../src/settings/subscriptionPage';
import { caldavAccountId } from '../src/data/caldav/credentials';
import { cleanCalDav, DEFAULT_SETTINGS, initialSettings, type CalDavAccountConfig, type CalDavSettings } from '../src/settings/defaults';
import { LexDaysSettingTab } from '../src/settings/tab';
import { setLang, t, translations } from '../src/i18n';
import { weekModel } from '../src/stores/week';
import { monthModel, MONTH_EXTERNAL_MAX } from '../src/stores/month';
import { externalMenu, externalSource, externalWhen } from '../src/views/shared';
import Planner from '../src/views/planner/Planner.svelte';
import { Menu, MockElement, vaultHarness } from './support/obsidian';
import { mockTransport, ms } from './support/caldav-mock';
import { all, entryValue, openPage, renderDefs, type Def } from './support/settings-page';

const TODAY = '2026-12-09';
const CJK = /[㐀-鿿＀-￯]/;
const WORK = 'https://dav.example.com/cal/work/';
const HOME = 'https://dav.example.com/cal/home/';
const SUBS = 'https://dav.example.com/cal/holidays/';
const DIDA = 'webcal://api.dida365.com/calendar/feeds/secret-token/basic.ics';

const ACC = 'acc-0000000a';
const ACC2 = 'acc-0000000b';
const baseAccount = (over: Partial<CalDavAccountConfig> = {}): CalDavAccountConfig =>
	({ id: ACC, name: '', preset: 'icloud', serverUrl: '', username: 'me@icloud.com', enabled: true, calendars: [], ...over });

/** 假的设置页宿主：钥匙串用内存（和插件同一个 CredentialStore），data.json 记下每次保存的样子 */
function makeHost(over: Partial<CalDavSettings> = {}, accounts: CalDavAccountConfig[] = [baseAccount()]) {
	const settings: CalDavSettings = { ...cleanCalDav(undefined), enabled: true, accounts, ...over };
	const saved: string[] = [];
	const backend = memoryBackend();
	const secrets = new CredentialStore(backend, 'vault');
	const statuses = new Map<string, SourceStatus>();
	let last: SyncSummary | undefined;
	const host: ConnectHost & { saved: string[]; secrets: CredentialStore; backend: typeof backend; statuses: typeof statuses; updates: number; backs: number } = {
		saved, secrets, backend, statuses, updates: 0, backs: 0,
		settings: () => settings,
		save: vi.fn(async () => { saved.push(JSON.stringify({ ...DEFAULT_SETTINGS, caldav: settings })); }),
		update: () => { host.updates++; },
		back: () => { host.backs++; },
		getPassword: (account) => secrets.accountPassword(account),
		setPassword: (account, pw) => secrets.setAccountPassword(account, pw),
		forgetPassword: (account) => secrets.deleteAccount(account),
		discover: vi.fn(async ({ username }: CalDavAccountConfig): Promise<CalendarDiscovery> => ({
			username, calendars: [
				{ url: WORK, name: '工作', color: '#ff2968' },
				{ url: HOME, name: '家庭', color: '#1badf8' },
				{ url: SUBS, name: '节假日', readOnly: true },
			],
		})),
		removeAccount: vi.fn(async (id: string) => { removeAccount(settings, secrets, id); await host.save(); }),
		testSubscription: vi.fn(async () => 14),
		addSubscription: vi.fn(async (input) => { const sub = addSubscription(settings, secrets, input); await host.save(); return sub; }),
		hasSubscriptionUrl: (id) => !!secrets.subscriptionUrl(id),
		setSubscriptionUrl: (id, url) => secrets.setSubscriptionUrl(id, url),
		removeSubscription: vi.fn(async (id: string) => { removeSubscription(settings, secrets, id); await host.save(); }),
		syncNow: vi.fn(async () => {
			last = { at: new Date().toISOString(), ok: true, pulled: 7, created: 2, updated: 1, deleted: 0, errors: [] };
			return last;
		}),
		lastSync: () => last,
		sourceStatus: (id) => statuses.get(id),
		syncing: () => false,
		state: {},
	};
	return { host, settings, account: () => settings.accounts[0]! };
}

/** 连接页签（只画连接这几组）；others 换成两个占位入口 */
const connectTab = (host: ConnectHost) => renderDefs(connectGroups(host, [{ type: 'page', name: t('AI 助手'), items: [] }, { type: 'page', name: t('Full Calendar 导入'), items: [] }] as never) as unknown as Def[]);
const accountTab = (host: ConnectHost, id = ACC) => openPage(connectTab(host).page(id));
const press = async (el: MockElement) => { await el.click?.(); };

beforeEach(() => {
	setLang('zh');
	vi.stubGlobal('activeDocument', {});
	vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), setInterval: vi.fn(() => 1), setTimeout: vi.fn(() => 1) });
});
afterEach(() => { vi.unstubAllGlobals(); setLang('zh'); });

describe('设置：五个页签', () => {
	it('常规、外观、连接、项目、存储；每组只在自己的页签显示，旧页签名 planner 打开常规', () => {
		const tab = new LexDaysSettingTab({} as never, { settings: structuredClone(DEFAULT_SETTINGS) } as never);
		const defs = tab.getSettingDefinitions() as unknown as Def[];
		const headingsOn = () => defs.filter((d) => d.type === 'group' && d.heading && (d.visible as () => boolean)()).map((d) => d.heading);
		expect(headingsOn()).toEqual(['默认视图', '功能模块', '今日侧栏', '关于']);
		tab.selectTab('look');
		expect(headingsOn()).toEqual(['版面与缩放', '纸本样式', '字体', '色板与分类', '照片与贴纸']);
		tab.selectTab('connect');
		// 默认没开同步：只有总控和其他连接
		expect(headingsOn()).toEqual(['日历同步', '其他连接']);
		tab.selectTab('projects');
		expect(headingsOn()).toEqual(['项目笔记', '总览页显示', '卡片与详情']);
		tab.selectTab('storage');
		expect(headingsOn()).toEqual(['目录结构', '日记', '周记与月记', '习惯与日程', '书影音', '高级']);
		tab.selectTab('planner');
		expect(headingsOn()).toEqual(['默认视图', '功能模块', '今日侧栏', '关于']);
		// 常规顶部：启动、每周从哪天开始、农历；没有只读的「界面语言」占位行
		const top = defs.find((d) => d.type === 'group' && !d.heading && d.items?.some((i) => i.name === '每周从哪天开始'))!;
		expect(top.items!.map((i) => i.name)).toEqual(['启动时自动打开手账', '每周从哪天开始', '显示农历']);
		expect(top.items![0]).toMatchObject({
			desc: '启动 Obsidian 时，如果还没有手账标签页，就在主窗口自动打开。',
			control: { type: 'toggle', key: 'openOnStartup' },
		});
		expect(JSON.stringify(defs.map((d) => d.items?.map((i) => i.name)))).not.toContain('界面语言');
		// 其他连接：AI 助手、Full Calendar 导入是原生子页面，书影音剪藏模板是一行导出按钮
		const others = defs.find((d) => d.heading === '其他连接')!;
		expect(others.items!.map((i) => [i.type, i.name])).toEqual([['page', 'AI 助手'], ['page', 'Full Calendar 导入'], [undefined, '书影音剪藏模板']]);
	});

	it('外观四组的行和顺序；名字说清了的不配说明', () => {
		const tab = new LexDaysSettingTab({} as never, { settings: structuredClone(DEFAULT_SETTINGS) } as never);
		const defs = tab.getSettingDefinitions() as unknown as Def[];
		const group = (heading: string) => defs.find((d) => d.heading === heading)!.items!;
		expect(group('版面与缩放').map((i) => i.name)).toEqual(['手账大小', '侧栏大小', '中缝折痕']);
		expect(group('纸本样式').map((i) => i.name)).toEqual(['日程块样式', '周六周日着色', '红色强调', '月份和星期用英文手写体', '书影音书架样式']);
		// 书影音封面收拢进「照片与贴纸」，不再和日记图片开关分两处
		expect(group('照片与贴纸').map((i) => i.name).slice(0, 3)).toEqual(['日记里的图片', '贴纸大小', '日历上显示读完的书影音']);
		expect(group('字体').map((i) => i.name)).toEqual(['手写字体', '本机字体名', '内容字体', '内容字体大小', '内容字体加粗', '日期数字字体']);
		for (const name of ['手账大小', '侧栏大小', '中缝折痕', '红色强调', '月份和星期用英文手写体']) {
			expect([...group('版面与缩放'), ...group('纸本样式')].find((i) => i.name === name)?.desc, name).toBeUndefined();
		}
		expect(group('今日侧栏').map((i) => i.name)).toEqual(['待办', '习惯', '快速笔记', '收集箱', '贴纸', '收集箱排除的文件夹']);
		expect(group('默认视图').map((i) => i.name)).toEqual(['打开手账时先看', '周视图样式']);
	});

	it('返回上一层（B2）：先用设置窗口的 closePage；没有就点当前子页的返回按钮；都没有就重画设置列表', () => {
		const make = (setting: unknown, buttons: { click: () => void }[] = []) => {
			const tab = new LexDaysSettingTab({ setting } as never, { settings: structuredClone(DEFAULT_SETTINGS) } as never);
			const selectors: string[] = [];
			(tab as unknown as { containerEl: unknown }).containerEl = { ownerDocument: { querySelectorAll: (sel: string) => { selectors.push(sel); return buttons; } } };
			return { tab, back: () => (tab as unknown as { back: () => void }).back(), selectors, updates: () => (tab as unknown as { updates: number }).updates };
		};
		const closePage = vi.fn();
		const native = make({ closePage });
		native.back();
		expect(closePage).toHaveBeenCalledOnce();
		expect(native.selectors).toEqual([]);
		const first = { click: vi.fn() }, current = { click: vi.fn() };
		const viaButton = make({}, [first, current]);
		viaButton.back();
		expect(viaButton.selectors).toEqual(['.mod-settings .setting-page-back-button']);
		expect(current.click).toHaveBeenCalledOnce();
		expect(first.click).not.toHaveBeenCalled();
		const fallback = make({ closePage: () => { throw new Error('synthetic'); } }, [first, current]);
		fallback.back();
		expect(current.click).toHaveBeenCalledTimes(2);
		expect(first.click).not.toHaveBeenCalled();
		const bare = make(undefined);
		bare.back();
		expect(bare.updates()).toBe(1);
	});

	it('连接页签源码里不开 Modal、不靠主窗口 Notice', () => {
		for (const file of ['caldavPage', 'subscriptionPage', 'connect', 'fullCalendarPage']) {
			const source = readFileSync(new URL(`../src/settings/${file}.ts`, import.meta.url), 'utf8');
			expect(source, file).not.toMatch(/import \{[^}]*\b(Modal|Notice)\b/);
		}
	});
});

describe('连接页签：日历同步总控', () => {
	it('没开时只有总开关和其他连接；开了以后：同步间隔（含手动）、立即同步、账号、订阅', async () => {
		const off = makeHost({ enabled: false });
		const closed = connectTab(off.host);
		expect(closed.headings).toEqual(['日历同步', '其他连接']);
		expect(closed.order).toEqual(['开启日历同步', 'AI 助手', 'Full Calendar 导入']);
		all(closed.row('开启日历同步').controlEl).find((e) => e.flip)!.flip!(true);
		await vi.waitFor(() => expect(off.settings.enabled).toBe(true));

		const { host, settings } = makeHost();
		const p = connectTab(host);
		expect(p.headings).toEqual(['日历同步', '已连接的日历', '添加日历', '其他连接']);
		expect(all(p.find('同步间隔', 'select')).filter((e) => e.tag === 'option').map((e) => e.textContent)).toEqual(['手动', '15 分钟', '30 分钟', '60 分钟']);
		p.find('同步间隔', 'select').change?.('0');
		expect(settings.syncIntervalMin).toBe(0);
		// 存盘再读回来，手动还是手动
		expect(cleanCalDav(JSON.parse(JSON.stringify(settings))).syncIntervalMin).toBe(0);
		expect(cleanCalDav({ syncIntervalMin: 3 }).syncIntervalMin).toBe(5);
		// 还没接任何日历：只有「添加日历」，没有空的「已连接的日历」
		const empty = connectTab(makeHost({}, []).host);
		expect(empty.headings).toEqual(['日历同步', '添加日历', '其他连接']);
	});

	it('添加日历：七个入口一眼看全，每家一个原生子页面（独立 id），点进去服务商已选好、直接是那家的指引', () => {
		const { host } = makeHost({}, []);
		const groups = connectGroups(host, []) as unknown as Def[] & { cls?: string }[];
		const add = groups.find((g) => g.heading === '添加日历') as Def & { cls?: string };
		expect(add.cls).toBe('lp-provider-grid');
		expect(add.items!.map((i) => [i.type, i.id, i.name])).toEqual([
			['page', 'add-icloud', 'Apple iCloud'], ['page', 'add-wecom', '企业微信'], ['page', 'add-feishu', '飞书'], ['page', 'add-dingtalk', '钉钉'],
			['page', 'add-dida365', '滴答清单'], ['page', 'add-custom', '其他 CalDAV'], ['page', 'add-ics', 'URL 订阅'],
		]);
		expect(add.items!.find((i) => i.id === 'add-dida365')!.desc).toBe('ICS 订阅');
		const wecom = openPage(connectTab(host).page('add-wecom'));
		expect(wecom.order).toEqual(['服务商', '名称', '账号', '密码', '来源标签', '连接']);
		expect(wecom.row('服务商').descEl.textContent).toBe('在企业微信「日程 → 右上角设置 → 同步至其他日历」获取用户名和密码');
		expect(all(wecom.row('服务商').controlEl).some((e) => e.tag === 'select')).toBe(false);
		expect(all(wecom.row('服务商').controlEl).map((e) => e.textContent)).toContain('企业微信');
		const custom = openPage(connectTab(host).page('add-custom'));
		expect(custom.order).toEqual(['服务商', '名称', '服务器地址', '账号', '密码', '来源标签', '连接']);
		expect(openPage(connectTab(host).page('add-ics')).row('订阅链接').descEl.textContent).toBe('粘贴 .ics 或 webcal:// 链接');
		// 样式里七个图标按入口顺序挂上
		const css = readFileSync(new URL('../src/styles.src.css', import.meta.url), 'utf8');
		for (let i = 1; i <= 7; i++) expect(css).toContain(`.setting-group.lp-provider-grid > .setting-items > .setting-item:nth-child(${i}) { --lp-provider-icon:`);
	});

	it('立即同步：按钮原地显示「同步中…」，完成后刷新状态摘要', async () => {
		const { host } = makeHost({ pushEnabled: true, pushAccountId: ACC, pushCalendarUrl: WORK });
		const p = connectTab(host);
		expect(p.row('同步状态').descEl.textContent).toBe('还没有同步过');
		let resolve!: (s: SyncSummary) => void;
		vi.mocked(host.syncNow).mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
		const button = p.find('同步状态', 'button');
		const done = button.click?.();
		expect(button.textContent).toBe('同步中…');
		expect(button.disabled).toBe(true);
		const summary = { at: new Date().toISOString(), ok: true, pulled: 7, created: 2, updated: 1, deleted: 0, errors: [] };
		resolve(summary);
		vi.spyOn(host, 'lastSync').mockReturnValue(summary);
		await done;
		expect(button.textContent).toBe('立即同步');
		expect(host.updates).toBe(1);
		expect(p.row('同步状态').descEl.textContent).toMatch(/^上次同步 [0-9]{2}:[0-9]{2}：取回 7 条，推送 3 条$/);
		expect(syncStatusText(summary, false, false)).toMatch(/取回 7 条$/);
		expect(syncStatusText({ ...summary, ok: false, errors: [{ code: 'unreachable' }] }, false, true)).toContain('连不上服务器');
		expect(syncStatusText(undefined, true, true)).toBe('同步中…');
		// 多个账号时按出错的那个账号的服务商给提示
		const feishu = makeHost({}, [baseAccount(), baseAccount({ id: ACC2, preset: 'feishu', username: 'li' })]);
		vi.spyOn(feishu.host, 'lastSync').mockReturnValue({ ...summary, ok: false, errors: [{ code: 'auth', source: ACC2 }] });
		expect(connectTab(feishu.host).row('同步状态').descEl.textContent).toContain('飞书日历 CalDAV 专用用户名和密码');
	});

	it.each(['打开子页', '卸载列表', '关闭同步'])('手动同步期间%s，结束时不修改旧行或重画设置', async (action) => {
		const { host, settings } = makeHost();
		const list = connectTab(host);
		const row = list.row('同步状态');
		const done = press(list.find('同步状态', 'button'));
		Object.assign(row.settingEl, { isConnected: action !== '卸载列表', isShown: () => action !== '打开子页' });
		if (action === '关闭同步') settings.enabled = false;
		await done;
		expect(host.lastSync()?.ok).toBe(true);
		expect(host.updates).toBe(0);
		expect(row.descEl.textContent).toBe('同步中…');
	});

	it('推回手机日历：首次开启后能选目标，关闭再开保留目标，清空或删除账号后重载不再推送', async () => {
		const { app } = vaultHarness();
		const plugin = new LexDaysPlugin(app, {} as PluginManifest);
		const account = baseAccount({ calendars: [{ url: WORK, name: 'LexDays', color: 'red', enabled: true }] });
		await plugin.saveData({ ...DEFAULT_SETTINGS, overdueSince: TODAY, caldav: { enabled: true, accounts: [account] } });
		await plugin.loadSettings();
		const client = {
			fetchEvents: async () => [], listLexDaysEventRefs: vi.fn(async () => []),
			putEvent: vi.fn(async () => ({})), deleteEvent: vi.fn(async () => {}),
		};
		vi.spyOn(plugin, 'credentials', 'get').mockReturnValue(new CredentialStore(memoryBackend(), 'vault'));
		vi.spyOn(plugin, 'caldav', 'get').mockReturnValue(new CalDavSync({
			client, settings: () => plugin.settings.caldav, password: () => 'pw', store: memoryStateStore(),
			now: () => new Date(`${TODAY}T04:00:00Z`), timeZone: 'Asia/Shanghai',
			snapshot: () => [{ identity: 'a', title: '周会', date: TODAY, start: '09:00', end: '10:00' }],
		}));

		// 走设置页真实的 saveSettings → cleanCalDav → update，不能只断言点击瞬间的对象。
		const tab = new LexDaysSettingTab(app, plugin);
		tab.selectTab('connect');
		const draw = () => renderDefs((tab.getSettingDefinitions() as unknown as Def[]).filter((d) => d.type === 'group'));
		let page = draw();
		vi.spyOn(tab, 'update').mockImplementation(() => { page = draw(); });
		const save = vi.spyOn(plugin, 'saveSettings');
		const change = async (act: () => void) => {
			save.mockClear();
			act();
			expect(save).toHaveBeenCalledOnce();
			await save.mock.results[0]!.value;
		};
		const toggle = () => page.find('推回手机日历', 'checkbox-container');
		const target = () => page.find('推送到', 'select');
		const reload = async () => { await plugin.loadSettings(); page = draw(); };
		const expectNoPush = async () => {
			expect((await plugin.caldav.syncNow()).ok).toBe(true);
			expect(client.listLexDaysEventRefs).not.toHaveBeenCalled();
			expect(client.putEvent).not.toHaveBeenCalled();
			expect(client.deleteEvent).not.toHaveBeenCalled();
		};

		expect(page.rows.has('推送到')).toBe(false);
		await change(() => toggle().flip!(true));
		expect(toggle().checked).toBe(true);
		expect(page.row('推回手机日历').descEl.textContent).toContain('专属空日历');
		expect(target().children.map((o) => o.textContent)).toEqual(['选择日历', 'Apple iCloud · LexDays']);
		const value = target().children[1]!.value;
		await reload();
		expect(target().value).toBe('');
		await expectNoPush();

		await change(() => target().change!(value));
		await reload();
		expect(plugin.settings.caldav).toMatchObject({ pushEnabled: true, pushAccountId: ACC, pushCalendarUrl: WORK });
		await change(() => toggle().flip!(false));
		expect(toggle().checked).toBe(false);
		expect(page.rows.has('推送到')).toBe(false);
		await reload();
		await expectNoPush();
		await change(() => toggle().flip!(true));
		expect(target().value).toBe(value);
		expect((await plugin.caldav.syncNow()).created).toBe(1);
		expect(client.putEvent).toHaveBeenCalledOnce();
		client.listLexDaysEventRefs.mockClear();
		client.putEvent.mockClear();

		await change(() => target().change!(''));
		await reload();
		expect(plugin.settings.caldav).toMatchObject({ pushEnabled: true, pushAccountId: '', pushCalendarUrl: '' });
		expect(target().value).toBe('');
		await expectNoPush();
		await change(() => target().change!(value));
		const deleteAccount = () => press(openPage(page.page(ACC)).find('删除此账号', 'button'));
		await deleteAccount();
		await deleteAccount();
		await reload();
		expect(plugin.settings.caldav).toMatchObject({ accounts: [], pushEnabled: false, pushAccountId: '', pushCalendarUrl: '' });
		expect(page.rows.has('推回手机日历')).toBe(false);
		expect(page.rows.has('推送到')).toBe(false);
		await expectNoPush();
	});

	it('推回手机日历：有可写日历才出现；只能选一个目标，格式「账号 · 日历」，只读日历不在里面', async () => {
		const none = makeHost();
		expect(connectTab(none.host).rows.has('推回手机日历')).toBe(false);
		const wecom = baseAccount({ id: ACC2, preset: 'wecom', username: 'u', calendars: [{ url: HOME, name: '我的日程', color: 'green', enabled: true }] });
		const icloud = baseAccount({ calendars: [{ url: WORK, name: 'LexDays', color: 'red', enabled: true }, { url: SUBS, name: '节假日', color: 'blue', enabled: true, readOnly: true }] });
		const { host, settings } = makeHost({}, [icloud, wecom]);
		let p = connectTab(host);
		expect(p.rows.has('推回手机日历')).toBe(true);
		expect(p.rows.has('推送到')).toBe(false);
		all(p.row('推回手机日历').controlEl).find((e) => e.flip)!.flip!(true);
		await vi.waitFor(() => expect(settings.pushEnabled).toBe(true));
		p = connectTab(host);
		const options = all(p.find('推送到', 'select')).filter((e) => e.tag === 'option');
		expect(options.map((o) => o.textContent)).toEqual(['选择日历', 'Apple iCloud · LexDays', '企业微信 · 我的日程']);
		p.find('推送到', 'select').change?.(options[2]!.value);
		expect(settings).toMatchObject({ pushEnabled: true, pushAccountId: ACC2, pushCalendarUrl: HOME });
		p.find('推送到', 'select').change?.('');
		expect(settings).toMatchObject({ pushAccountId: '', pushCalendarUrl: '' });
	});
});

describe('连接页签：多个日历账号', () => {
	it('企微 + 飞书 + iCloud 并存：每个账号一行原生子页面，右侧是状态；页面 id 用账号 id，改名不丢页', () => {
		const accounts = [
			baseAccount({ id: ACC, preset: 'wecom', username: 'zhang', calendars: [{ url: WORK, name: '我的日程', color: 'green', enabled: true }, { url: HOME, name: '会议室', color: 'blue', enabled: true }] }),
			baseAccount({ id: ACC2, preset: 'feishu', username: 'li', calendars: [] }),
			baseAccount({ id: 'acc-0000000c', preset: 'icloud', name: '家里', username: 'me@icloud.com', calendars: [{ url: SUBS, name: '家庭', color: 'red', enabled: true }] }),
		];
		const { host } = makeHost({}, accounts);
		host.statuses.set(ACC, { lastSync: new Date().toISOString(), ok: true, pulled: 14 });
		host.statuses.set('acc-0000000c', { lastSync: new Date().toISOString(), ok: false, pulled: 0, lastError: 'auth' });
		const p = connectTab(host);
		expect([...p.pages.keys()]).toEqual([ACC, ACC2, 'acc-0000000c', 'add-icloud', 'add-wecom', 'add-feishu', 'add-dingtalk', 'add-dida365', 'add-custom', 'add-ics', 'AI 助手', 'Full Calendar 导入']);
		expect(p.order.slice(0, p.order.indexOf('家里') + 1).slice(-3)).toEqual(['企业微信', '飞书', '家里']);
		expect(entryValue(p, '企业微信')).toBe('已选 2 个日历 · 14 条');
		expect(entryValue(p, '飞书')).toBe('未连接');
		expect(entryValue(p, '家里')).toBe('账号或密码不对');
		expect(p.row('家里').settingEl.className).toContain('mod-warning');
		expect(p.row('企业微信').descEl.textContent).toBe('企微 · zhang');
		expect(accountStatus(accounts[0]!, undefined).text).toBe('已选 2 个日历');
	});

	it('账号子页面：服务商、名称、账号、密码、来源标签、连接；日历清单（色点 + 开关）；底部删除', () => {
		const { host } = makeHost({}, [baseAccount({ calendars: [{ url: WORK, name: '工作', color: 'red', enabled: true }, { url: SUBS, name: '节假日', color: 'blue', enabled: false, readOnly: true }] })]);
		const p = accountTab(host);
		expect(p.headings).toEqual(['日历']);
		expect(p.order).toEqual(['服务商', '名称', '邮箱或手机号', 'App 专用密码', '来源标签', '连接', '工作', '节假日', '删除此账号']);
		// iCloud 的取密码说明就近写在密码框下面，服务商下面不再重复
		expect(p.row('服务商').descEl.textContent).toBe('');
		expect(p.row('App 专用密码').descEl.textContent).toBe('在 account.apple.com 的「登录和安全」中生成 16 位 App 专用密码 只保存在这台设备上，不写进笔记库');
		expect(p.find('连接', 'button').textContent).toBe('连接并获取日历');
		expect(p.find('连接', 'button').className).toContain('mod-cta');
		expect(p.find('来源标签', 'input').placeholder).toBe('iCloud');
		expect(p.find('名称', 'input').placeholder).toBe('Apple iCloud');
		expect(p.find('工作', 'lp-cat-dot-btn').className).toContain('lp-pc-red');
		expect(p.find('删除此账号', 'button').className).toContain('mod-destructive');
		expect(p.rows.has('服务器地址')).toBe(false);
	});

	it('服务商：内置企业微信、飞书、钉钉一键填地址并换取密码指引；其他日历服务才填服务器地址（只收 https）', async () => {
		expect((['icloud', 'wecom', 'feishu', 'dingtalk', 'custom'] as const).map(presetServer)).toEqual([
			'https://caldav.icloud.com', 'https://caldav.wecom.work', 'https://caldav.feishu.cn', 'https://calendar.dingtalk.com', null,
		]);
		const { host, account } = makeHost({}, [baseAccount({ preset: 'custom', serverUrl: 'https://dav.jianguoyun.com/dav/' })]);
		const options = all(accountTab(host).find('服务商', 'select')).filter((e) => e.tag === 'option');
		expect(options.map((o) => [o.value, o.textContent])).toEqual([
			['icloud', 'Apple iCloud'], ['wecom', '企业微信'], ['feishu', '飞书'], ['dingtalk', '钉钉'], ['custom', '其他日历服务'],
		]);
		expect(accountTab(host).row('服务器地址').descEl.textContent).toBe('只支持 https:// 开头的地址');
		const hints = {
			wecom: '在企业微信「日程 → 右上角设置 → 同步至其他日历」获取用户名和密码',
			feishu: '在飞书「设置 → 日历 → CalDAV 同步配置」生成专用用户名和密码',
			dingtalk: '在钉钉日历「日历设置 → CalDAV 同步」生成专用用户名和密码',
			icloud: '',
		} as const;
		for (const [preset, hint] of Object.entries(hints) as [keyof typeof hints, string][]) {
			accountTab(host).find('服务商', 'select').change?.(preset);
			expect(account()).toMatchObject({ preset, serverUrl: presetServer(preset) });
			const page = accountTab(host);
			expect(page.row('服务商').descEl.textContent).toBe(hint);
			expect(page.rows.has('服务器地址')).toBe(false);
		}
		const ids = (['wecom', 'feishu', 'dingtalk'] as const).map((preset) => caldavAccountId({ preset, serverUrl: presetServer(preset)!, username: 'u' }));
		expect(new Set(ids).size).toBe(3);
		accountTab(host).find('服务商', 'select').change?.('custom');
		expect(account()).toMatchObject({ preset: 'custom', serverUrl: '' });
		accountTab(host).find('服务器地址', 'input').change?.('  https://dav.jianguoyun.com/dav/ ');
		expect(account().serverUrl).toBe('https://dav.jianguoyun.com/dav/');
		expect(cleanCalDav({ accounts: [{ preset: 'feishu' }] }).accounts[0]!.preset).toBe('feishu');
		expect(cleanCalDav({ accounts: [{ preset: 'lark-intl' }] }).accounts[0]!.preset).toBe('icloud');
	});

	it('名称和来源标签写进账号（标签最多 12 个字，清空就回到默认）', () => {
		const { host, account } = makeHost();
		const p = accountTab(host);
		p.find('名称', 'input').change?.(' 我的苹果 ');
		p.find('来源标签', 'input').change?.('苹果');
		expect(account()).toMatchObject({ name: '我的苹果', sourceLabel: '苹果' });
		p.find('来源标签', 'input').change?.('');
		expect(account().sourceLabel).toBeUndefined();
		expect(connectTab(host).order).toContain('我的苹果');
	});

	it('账号密码不对：按当前服务商提示，结果写在按钮那一行', async () => {
		const expected = {
			icloud: '登录失败。请核对邮箱或手机号（含区号），并使用 Apple 账户生成的 16 位 App 专用密码。请勿使用登录密码或锁屏密码。',
			wecom: '账号或密码不对，请确认在企业微信「日程 → 同步至其他日历」里复制了最新生成的密码',
			feishu: '账号或密码不对，请确认使用的是飞书日历 CalDAV 专用用户名和密码',
			dingtalk: '账号或密码不对，请确认使用的是钉钉日历 CalDAV 专用用户名和密码',
			custom: '账号或密码不对，请检查用户名和密码',
		} as const;
		for (const [preset, text] of Object.entries(expected) as [keyof typeof expected, string][]) {
			expect(syncErrorText('auth', preset)).toBe(text);
			const { host, account } = makeHost({}, [baseAccount({ preset, serverUrl: preset === 'custom' ? 'https://dav.example.com' : presetServer(preset)! })]);
			host.setPassword(account(), 'fake-test-pass-word');
			vi.mocked(host.discover).mockRejectedValueOnce(new CalDavError('auth', 401));
			const p = accountTab(host);
			await press(p.find('连接', 'button'));
			expect(p.row('连接').descEl.textContent).toBe(text);
			expect(accountTab(host).row('连接').descEl.textContent).toBe(text);
			if (preset !== 'icloud') expect(text).not.toContain('iCloud');
		}
		const { host } = makeHost();
		const p = accountTab(host);
		await press(p.find('连接', 'button'));
		expect(p.row('连接').descEl.textContent).toBe('请输入 16 位 App 专用密码');
		expect(host.discover).not.toHaveBeenCalled();
		vi.mocked(host.discover).mockRejectedValueOnce(new CalDavError('insecure-url'));
		p.find('App 专用密码', 'input').change?.('fake-test-pass-word');
		await press(p.find('连接', 'button'));
		expect(p.row('连接').descEl.textContent).toBe('只支持 https:// 开头的地址');
	});

	it('连接成功：列出日历（第一次全选，颜色落到 8 色），密码只进钥匙串、data.json 里没有，再打开不回显', async () => {
		const { host, account } = makeHost();
		const p = accountTab(host);
		expect(p.find('App 专用密码', 'input').type).toBe('password');
		p.find('App 专用密码', 'input').change?.('abcd-efgh-ijkl-mnop');
		await press(p.find('连接', 'button'));
		expect(host.discover).toHaveBeenCalledWith(expect.objectContaining({ id: ACC }), 'abcd-efgh-ijkl-mnop');
		expect(p.row('连接').descEl.textContent).toBe('找到 3 个日历');
		expect(account().calendars).toEqual([
			{ url: WORK, name: '工作', enabled: true, color: 'red' },
			{ url: HOME, name: '家庭', enabled: true, color: 'blue' },
			{ url: SUBS, name: '节假日', enabled: true, color: 'blue', readOnly: true },
		]);
		expect(host.secrets.accountPassword(account())).toBe('abcd-efgh-ijkl-mnop');
		for (const json of host.saved) expect(json).not.toContain('abcd-efgh-ijkl-mnop');
		await vi.waitFor(() => expect(host.syncNow).toHaveBeenCalled());
		const again = accountTab(host);
		expect(again.find('App 专用密码', 'input').value).toBe('');
		expect(again.find('App 专用密码', 'input').placeholder).toBe('••••••••');
		expect(again.order).toEqual(['服务商', '名称', '邮箱或手机号', 'App 专用密码', '来源标签', '连接', '工作', '家庭', '节假日', '删除此账号']);
	});

	it.each([
		['服务器地址', (p: ReturnType<typeof accountTab>) => p.find('服务器地址', 'input').change?.('https://evil.example.net/dav/')],
		['服务商', (p: ReturnType<typeof accountTab>) => p.find('服务商', 'select').change?.('feishu')],
		['账号', (p: ReturnType<typeof accountTab>) => p.find('账号', 'input').change?.('someone-else')],
	])('改了%s：旧密码当场清掉，密码框不再显示圆点，点「连接」只提示输入密码、一个请求都不发（B1）', async (_label, change) => {
		const { host, account } = makeHost({}, [baseAccount({ preset: 'custom', serverUrl: 'https://dav.example.com', username: 'zhang' })]);
		host.setPassword(account(), 'pw-zhang');
		const p = accountTab(host);
		expect(p.find('密码', 'input').placeholder).toBe('••••••••');
		change(p);
		expect(host.secrets.accountPassword(account())).toBeNull();
		expect(host.secrets.accountPassword({ ...account(), preset: 'custom', serverUrl: 'https://dav.example.com', username: 'zhang' })).toBeNull();
		expect(p.find('密码', 'input').placeholder).toBe('');
		expect(p.row('连接').descEl.textContent).toBe('服务器或账号改了，请重新输入密码');
		const again = accountTab(host);
		expect(again.find('密码', 'input').placeholder).toBe('');
		await press(again.find('连接', 'button'));
		expect(again.row('连接').descEl.textContent).toBe(_label === '账号' ? '请输入密码' : '请先填写账号和密码');
		expect(host.discover).not.toHaveBeenCalled();
	});

	it('只改名称或来源标签不动密码；服务器地址里带账号密码不存（N1）', () => {
		const { host, account } = makeHost({}, [baseAccount({ preset: 'custom', serverUrl: 'https://dav.example.com', username: 'zhang' })]);
		host.setPassword(account(), 'pw-zhang');
		const p = accountTab(host);
		p.find('名称', 'input').change?.('公司');
		p.find('来源标签', 'input').change?.('公司');
		expect(host.secrets.accountPassword(account())).toBe('pw-zhang');
		p.find('服务器地址', 'input').change?.('https://zhang:pw@dav.example.com/');
		expect(account().serverUrl).toBe('https://dav.example.com');
		expect(p.row('服务器地址').descEl.textContent).toBe('服务器地址里不要带账号和密码');
		for (const json of host.saved) expect(json).not.toContain('zhang:pw@');
	});

	it('上次同步出错时，账号子页和订阅子页原地说是什么问题（N8）', () => {
		const { host, settings } = makeHost({}, [baseAccount({ preset: 'wecom', username: 'u', calendars: [{ url: WORK, name: '工作', color: 'red', enabled: true }] })]);
		host.statuses.set(ACC, { lastSync: new Date().toISOString(), ok: false, pulled: 0, lastError: 'auth' });
		expect(accountTab(host).row('连接').descEl.textContent).toBe('账号或密码不对，请确认在企业微信「日程 → 同步至其他日历」里复制了最新生成的密码');
		const sub = addSubscription(settings, host.secrets, { preset: 'dida365', url: DIDA, name: '滴答清单' })!;
		host.statuses.set(sub.id, { lastSync: new Date().toISOString(), ok: false, pulled: 0, lastError: 'not-found' });
		expect(openPage(connectTab(host).page(sub.id)).row('订阅链接').descEl.textContent).toBe('链接已失效，请重新复制');
	});

	it('日历开关和色点（8 色选槽浮层，不带自定义取色）写进设置', async () => {
		const { host, settings, account } = makeHost();
		Object.assign(settings, mergeDiscovered(settings, ACC, [{ url: WORK, name: '工作', color: '#ff2968' }, { url: HOME, name: '家庭' }]));
		const on = () => account().calendars.filter((c) => c.enabled).map((c) => c.url);
		const p = accountTab(host);
		all(p.row('工作').controlEl).find((e) => e.flip)!.flip!(false);
		expect(on()).toEqual([HOME]);
		all(p.row('工作').controlEl).find((e) => e.flip)!.flip!(true);
		expect(on()).toEqual([WORK, HOME]);
		const dot = p.find('家庭', 'lp-cat-dot-btn');
		dot.dispatch('click', { stopPropagation() {} });
		const pop = all(dot.ownerDocument.body).find((e) => e.className === 'lp-slot-pop')!;
		const slots = all(pop).filter((e) => e.className.startsWith('lp-slot-btn'));
		expect(slots).toHaveLength(8);
		expect(all(pop).some((e) => e.className === 'lp-slot-custom')).toBe(false);
		slots.find((e) => e.className.includes('lp-pc-green'))!.dispatch('click', { stopPropagation() {} });
		expect(account().calendars.find((c) => c.url === HOME)?.color).toBe('green');
	});

	it('重新连接保留已选的日历和颜色；推送目标消失了就回到不推送', () => {
		const start = { ...cleanCalDav({ enabled: true }), accounts: [baseAccount()] };
		const before = mergeDiscovered(start, ACC, [{ url: WORK, name: '工作' }, { url: HOME, name: '家庭' }]);
		before.accounts[0]!.calendars = [{ url: WORK, name: '工作', enabled: false, color: 'blue' }, { url: HOME, name: '家庭', enabled: true, color: 'green' }];
		Object.assign(before, { pushEnabled: true, pushAccountId: ACC, pushCalendarUrl: WORK });
		const next = mergeDiscovered(before, ACC, [{ url: HOME, name: '家人' }, { url: SUBS, name: '节假日' }]);
		expect(next.accounts[0]!.calendars).toEqual([{ url: HOME, name: '家人', enabled: true, color: 'green' }, { url: SUBS, name: '节假日', enabled: false, color: 'blue' }]);
		expect(next).toMatchObject({ pushEnabled: false, pushAccountId: '', pushCalendarUrl: '' });
		const other = mergeDiscovered({ ...before, pushAccountId: ACC2 }, ACC, []);
		expect(other).toMatchObject({ pushEnabled: true, pushAccountId: ACC2, pushCalendarUrl: WORK });
	});

	it('添加日历账号：填好、连上以后才加进列表，密码进钥匙串，然后回到列表；能同时有企微 + 飞书 + 钉钉', async () => {
		const { host, settings } = makeHost({}, []);
		for (const [preset, user] of [['wecom', 'zhang'], ['feishu', 'li'], ['dingtalk', 'wang']] as const) {
			const q = openPage(connectTab(host).page(`add-${preset}`));
			q.find('账号', 'input').change?.(user);
			q.find('密码', 'input').change?.(`pw-${user}`);
			// 连上之前不进设置
			expect(settings.accounts.map((a) => a.username)).not.toContain(user);
			await press(q.find('连接', 'button'));
			expect(settings.accounts.at(-1)).toMatchObject({ preset, username: user, serverUrl: presetServer(preset) });
			expect(settings.accounts.at(-1)!.calendars).toHaveLength(3);
			expect(host.secrets.accountPassword(settings.accounts.at(-1)!)).toBe(`pw-${user}`);
			// 草稿清空，下次打开是新的
			expect(host.state.drafts?.[preset]).toBeUndefined();
		}
		expect(host.backs).toBe(3);
		expect(settings.accounts.map((a) => a.preset)).toEqual(['wecom', 'feishu', 'dingtalk']);
		for (const json of host.saved) for (const pw of ['pw-zhang', 'pw-li', 'pw-wang']) expect(json).not.toContain(pw);
		const list = connectTab(host);
		expect(list.headings).toContain('已连接的日历');
		expect([...list.pages.keys()].slice(0, 3)).toEqual(settings.accounts.map((a) => a.id));
	});

	it('添加账号连不上：账号不进设置，原地说原因', async () => {
		const { host, settings } = makeHost({}, []);
		vi.mocked(host.discover).mockRejectedValueOnce(new CalDavError('unreachable'));
		const p = openPage(connectTab(host).page('add-icloud'));
		p.find('邮箱或手机号', 'input').change?.('me@icloud.com');
		p.find('App 专用密码', 'input').change?.('fake-test-pass-word');
		await press(p.find('连接', 'button'));
		expect(settings.accounts).toEqual([]);
		expect(host.backs).toBe(0);
		expect(p.row('连接').descEl.textContent).toBe('无法连接 iCloud，请检查网络后重试');
	});

	it('删除此账号：第一次点变成「确认删除」，第二次才删；钥匙串里的密码当场清掉、推送目标跟着关掉，并返回列表', async () => {
		const { host, settings, account } = makeHost({ pushEnabled: true, pushAccountId: ACC, pushCalendarUrl: WORK }, [baseAccount({ calendars: [{ url: WORK, name: '工作', color: 'red', enabled: true }] })]);
		host.setPassword(account(), 'secret');
		let p = accountTab(host);
		await press(p.find('删除此账号', 'button'));
		expect(settings.accounts).toHaveLength(1);
		p = accountTab(host);
		expect(p.find('删除此账号', 'button').textContent).toBe('确认删除');
		expect(p.row('删除此账号').descEl.textContent).toBe('本机保存的密码会一起清除');
		await press(p.find('删除此账号', 'button'));
		expect(host.removeAccount).toHaveBeenCalledWith(ACC);
		expect(settings.accounts).toEqual([]);
		expect(host.secrets.accountPassword(baseAccount())).toBeNull();
		expect(settings).toMatchObject({ pushEnabled: false, pushAccountId: '' });
		expect(host.backs).toBe(1);
	});
});

describe('iCloud 连接子页', () => {
	const phone = '+86 (138) 1234-5678';
	const password = 'fake-test-pass-word';
	const draw = (host: ConnectHost) => openPage(connectTab(host).page('add-icloud'));
	const fill = (p: ReturnType<typeof draw>, user = phone, pw = password) => {
		p.find(t('邮箱或手机号'), 'input').change?.(user);
		p.find(t('App 专用密码'), 'input').change?.(pw);
	};
	const enter = (input: MockElement) => input.dispatch('keydown', { key: 'Enter', preventDefault() {}, stopPropagation() {} });

	it.each(['wecom', 'feishu', 'dingtalk', 'custom'])('已有账号从 iCloud 改为 %s，立即清空两栏，重画前后点击和回车都不外发', async (preset) => {
		const { host, account } = makeHost();
		const p = accountTab(host);
		host.setPassword(account(), 'previous');
		fill(p);
		vi.mocked(host.discover).mockRejectedValueOnce(new CalDavError('auth', 401));
		await press(p.find('连接', 'button'));
		expect(p.find('App 专用密码', 'input').value).toBe(password);
		p.find('服务商', 'select').change?.(preset);
		expect(host.state.typed?.[ACC]).toBeUndefined();
		expect(host.state.usernames?.[ACC]).toBeUndefined();
		expect(p.find('邮箱或手机号', 'input').value).toBe('');
		expect(p.find('App 专用密码', 'input').value).toBe('');
		enter(p.find('App 专用密码', 'input'));
		await press(p.find('连接', 'button'));
		const next = accountTab(host);
		expect(next.find('账号', 'input').value).toBe('');
		expect(next.find('密码', 'input').value).toBe('');
		expect(next.row('连接').descEl.textContent).toBe('服务器或账号改了，请重新输入密码');
		if (preset === 'custom') next.find('服务器地址', 'input').change?.('https://dav.example.com');
		next.find('账号', 'input').change?.('new-user');
		enter(next.find('账号', 'input'));
		await press(next.find('连接', 'button'));
		expect(host.discover).toHaveBeenCalledOnce();
		next.find('密码', 'input').change?.('new-password');
		await press(next.find('连接', 'button'));
		expect(host.discover).toHaveBeenLastCalledWith(expect.objectContaining({ preset, username: 'new-user' }), 'new-password');
	});

	it('添加页切换服务商后旧页与内存都不保留凭据，改自定义服务器也要重新填写', async () => {
		const { host } = makeHost({}, []);
		const p = draw(host);
		fill(p);
		const custom = openPage(connectTab(host).page('add-custom'));
		expect(host.state.drafts?.icloud).toBeUndefined();
		expect(host.state.typed?.['add-icloud']).toBeUndefined();
		expect(p.find('邮箱或手机号', 'input').value).toBe('');
		expect(p.find('App 专用密码', 'input').value).toBe('');
		custom.find('服务器地址', 'input').change?.('https://dav.example.com');
		custom.find('账号', 'input').change?.('new-user');
		custom.find('密码', 'input').change?.('new-password');
		custom.find('服务器地址', 'input').change?.('https://dav.example.net');
		expect(custom.find('账号', 'input').value).toBe('');
		expect(custom.find('密码', 'input').value).toBe('');
		custom.find('账号', 'input').change?.('another');
		await press(custom.find('连接', 'button'));
		enter(custom.find('密码', 'input'));
		const again = draw(host);
		expect(again.find('邮箱或手机号', 'input').value).toBe('');
		expect(again.find('App 专用密码', 'input').value).toBe('');
		expect(host.discover).not.toHaveBeenCalled();
	});

	it('同一账号 ID 的服务商被外部设置改动，原表单和重画后都不能带出旧密码', async () => {
		const { host, account } = makeHost();
		const p = accountTab(host);
		fill(p);
		Object.assign(account(), { preset: 'wecom', username: 'new-user' });
		enter(p.find('App 专用密码', 'input'));
		const next = accountTab(host);
		expect(next.find('密码', 'input').value).toBe('');
		expect(next.find('账号', 'input').value).toBe('new-user');
		await press(next.find('连接', 'button'));
		expect(host.discover).not.toHaveBeenCalled();
	});

	it('连接中切换添加入口，旧响应不能清掉重新打开后填的账号或关闭新页面', async () => {
		const { host } = makeHost({}, []);
		const original = draw(host);
		fill(original);
		const done = press(original.find('连接', 'button'));
		openPage(connectTab(host).page('add-ics'));
		expect(host.state.typed?.['add-icloud']).toBeUndefined();
		const next = draw(host);
		fill(next);
		await done;
		expect(host.save).not.toHaveBeenCalled();
		expect(host.backs).toBe(0);
		expect(next.find('App 专用密码', 'input').value).toBe(password);
		expect(next.find('连接', 'button').disabled).toBe(false);
	});

	it('首次逐字输入不提前报错，改动已填密码的账号需要重填，提示在重填后消失', () => {
		const { host } = makeHost({}, []);
		const p = draw(host);
		const user = p.find('邮箱或手机号', 'input');
		user.change?.('1');
		user.change?.('13');
		fill(p);
		expect(p.row('连接').descEl.textContent).toBe('');
		user.change?.('mail@icloud.com');
		expect(p.row('连接').descEl.textContent).toBe('服务器或账号改了，请重新输入密码');
		expect(p.find('App 专用密码', 'input').value).toBe('');
		p.find('App 专用密码', 'input').change?.(password);
		expect(p.row('连接').descEl.textContent).toBe('');
	});

	it('同一身份重画保留草稿，修改用户名后清掉密码，改回原账号仍可用原钥匙串', async () => {
		const { host, account } = makeHost();
		const previous = 'old1-test-pass-word';
		host.setPassword(account(), previous);
		fill(accountTab(host));
		const p = accountTab(host);
		expect(p.find('App 专用密码', 'input').value).toBe(password);
		p.find('邮箱或手机号', 'input').change?.('another@icloud.com');
		expect(p.find('App 专用密码', 'input').value).toBe('');
		enter(p.find('邮箱或手机号', 'input'));
		expect(host.discover).not.toHaveBeenCalled();
		p.find('邮箱或手机号', 'input').change?.(account().username);
		expect(p.find('App 专用密码', 'input').placeholder).toBe('••••••••');
		expect(p.row('连接').descEl.textContent).toBe('');
		await press(p.find('连接', 'button'));
		expect(host.discover).toHaveBeenCalledWith(expect.objectContaining({ username: account().username }), previous);
	});

	it.each(['zh', 'en'] as const)('%s 添加页必填项后选填、再连接，专用密码不完整不发请求，限流时提示等待', async (lang) => {
		setLang(lang);
		const { host } = makeHost({}, []);
		const p = draw(host);
		expect(p.order).toEqual(['服务商', '邮箱或手机号', 'App 专用密码', '名称（选填）', '来源标签（选填）', '连接'].map((s) => t(s)));
		const button = p.find(t('连接'), 'button');
		for (const short of ['x', 'abcd-efgh-ijkl-mno']) {
			fill(p, phone, short);
			await press(button);
			expect(p.row(t('连接')).descEl.textContent).toBe(t('请输入 16 位 App 专用密码'));
			expect(host.discover).not.toHaveBeenCalled();
		}
		const plain = 'abcdefghijklmnop';
		fill(p, phone, plain);
		vi.mocked(host.discover).mockRejectedValueOnce(new CalDavError('server', 429));
		await press(button);
		expect(p.row(t('连接')).descEl.textContent).toBe(lang === 'zh' ? '请求过于频繁，请过一会儿再试' : 'Too many requests. Try again later.');
		expect(host.discover).toHaveBeenCalledWith(expect.anything(), plain);
		expect(p.find(t('App 专用密码'), 'input').value).toBe(plain);
	});

	it.each([
		['', password], ['138-123', password], ['name@', password], ['a@@b.com', password], [phone, '   '],
	])('账号 %s 或密码不合法时原地报错，不请求、不刷新、不清空', async (username, pw) => {
		const { host } = makeHost({}, []);
		const p = draw(host);
		fill(p, username, pw);
		await press(p.find('连接', 'button'));
		expect(p.row('连接').descEl.textContent).toBe(pw.trim() ? '请输入有效的邮箱或手机号' : '请输入 16 位 App 专用密码');
		expect(p.find('邮箱或手机号', 'input').value).toBe(username);
		expect(p.find('App 专用密码', 'input').value).toBe(pw);
		expect(host.discover).not.toHaveBeenCalled();
		expect(host.save).not.toHaveBeenCalled();
		expect([host.backs, host.updates]).toEqual([0, 0]);
	});

	it.each(['zh', 'en'] as const)('%s 回车和点击共用防重入，401 后控件与草稿保留，宿主重画后仍能重试', async (lang) => {
		setLang(lang);
		const { host, settings } = makeHost({}, []);
		let fail!: (error: Error) => void;
		vi.mocked(host.discover).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
		const p = draw(host);
		fill(p);
		const user = p.find(t('邮箱或手机号'), 'input');
		const pass = p.find(t('App 专用密码'), 'input');
		const button = p.find(t('连接'), 'button');
		expect(user.type).toBe('text');
		expect(user.placeholder).toBe(lang === 'zh' ? 'name@icloud.com 或 +86 手机号' : 'name@icloud.com or +86 phone number');
		expect(pass.type).toBe('password');
		expect(button.type).toBe('button');
		const event = { key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn() };
		user.dispatch('keydown', { ...event, isComposing: true });
		expect(host.discover).not.toHaveBeenCalled();
		pass.dispatch('keydown', event);
		expect(event.preventDefault).toHaveBeenCalledOnce();
		expect(event.stopPropagation).toHaveBeenCalledOnce();
		expect(button.textContent).toBe(t('正在连接…'));
		expect(button.disabled).toBe(true);
		await press(button);
		user.dispatch('keydown', event);
		expect(host.discover).toHaveBeenCalledOnce();
		expect(host.save).not.toHaveBeenCalled();
		expect([host.backs, host.updates]).toEqual([0, 0]);
		const current = lang === 'zh' ? p : draw(host);
		const retry = current.find(t('连接'), 'button');
		expect(retry.disabled).toBe(true);
		fail(new CalDavError('auth', 401));
		await vi.waitFor(() => expect(retry.disabled).toBe(false));
		const error = current.row(t('连接')).descEl;
		expect(error.getAttribute('role')).toBe('alert');
		expect(error.textContent).toContain(lang === 'zh' ? '区号' : 'country code');
		expect(error.textContent.toLowerCase()).toContain(t('App 专用密码').toLowerCase());
		expect(error.textContent).toContain('16');
		if (lang === 'en') expect(error.textContent).not.toMatch(CJK);
		expect(error.textContent).not.toContain(password);
		expect(current.find(t('邮箱或手机号'), 'input').value).toBe(phone);
		expect(current.find(t('App 专用密码'), 'input').value).toBe(password);
		expect(draw(host).find(t('App 专用密码'), 'input').value).toBe(password);
		expect([host.backs, host.updates]).toEqual([0, 0]);
		expect(settings.accounts).toEqual([]);
		expect(host.syncNow).not.toHaveBeenCalled();
		expect(host.save).not.toHaveBeenCalled();
	});

	it('网络异常、空日历列表和保存异常均保留输入，重试只增加一个账号，错误与设置中没有密码', async () => {
		const { host, settings } = makeHost({}, []);
		const page = draw(host);
		fill(page);
		const save = vi.spyOn(host, 'setPassword');
		vi.mocked(host.discover).mockRejectedValueOnce(new Error(password)).mockResolvedValueOnce({ username: phone, calendars: [] });
		vi.mocked(host.save).mockRejectedValueOnce(new Error(password));
		for (const message of ['无法连接 iCloud', '没有找到日历', '无法保存日历账号']) {
			await press(page.find('连接', 'button'));
			expect(page.row('连接').descEl.textContent).toContain(message);
			expect(page.row('连接').descEl.textContent).not.toContain(password);
			expect(page.find('邮箱或手机号', 'input').value).toBe(phone);
			expect(page.find('App 专用密码', 'input').value).toBe(password);
			expect([host.backs, host.updates]).toEqual([0, 0]);
			expect(settings.accounts).toEqual([]);
			expect(host.syncNow).not.toHaveBeenCalled();
		}
		expect(save).toHaveBeenCalledOnce();
		expect(host.getPassword(save.mock.calls[0]![0])).toBeNull();
		await press(page.find('连接', 'button'));
		expect(settings.accounts).toHaveLength(1);
		expect(host.backs).toBe(1);
		expect(host.saved.join('')).not.toContain(password);
	});

	it.each([
		[false, 'write'], [true, 'write'], [false, 'refresh'], [true, 'refresh'],
	] as const)('真实设置保存，已有账号 %s，%s 抛错后重载，账号与凭据仍成对且只添加一次', async (existing, phase) => {
		const { app } = vaultHarness();
		const closePage = vi.fn();
		Object.assign(app, { setting: { closePage } });
		const plugin = new LexDaysPlugin(app, {} as PluginManifest);
		const old = baseAccount();
		await plugin.saveData({ ...DEFAULT_SETTINGS, overdueSince: TODAY, caldav: { enabled: true, accounts: existing ? [old] : [] } });
		await plugin.loadSettings();
		const backend = memoryBackend();
		const store = new CredentialStore(backend, 'test');
		if (existing) store.setAccountPassword(old, 'original');
		vi.spyOn(plugin, 'credentials', 'get').mockReturnValue(store);
		const syncNow = vi.fn(async () => ({}));
		vi.spyOn(plugin, 'caldav', 'get').mockReturnValue({ syncNow, sourceStatus: () => undefined } as unknown as CalDavSync);
		const username = '8613812345678';
		const discover = vi.spyOn(plugin, 'discoverCalendars').mockResolvedValue({ username, calendars: [{ url: HOME, name: '家庭' }] });
		const tab = new LexDaysSettingTab(app, plugin);
		tab.selectTab('connect');
		const open = () => openPage(renderDefs((tab.getSettingDefinitions() as unknown as Def[]).filter((d) => d.type === 'group')).page(existing ? ACC : 'add-icloud'));
		const p = open();
		fill(p);
		const fail = vi.fn(async () => { throw new Error('synthetic'); });
		if (phase === 'write') vi.mocked(plugin.saveData).mockImplementationOnce(fail);
		else Object.assign(plugin, { index: { refreshStorageSettings: fail } });
		await press(p.find('连接', 'button'));
		expect(fail).toHaveBeenCalledOnce();
		const memory = structuredClone(plugin.settings.caldav.accounts);
		await plugin.loadSettings();
		expect(plugin.settings.caldav.accounts).toEqual(memory);
		if (phase === 'write') {
			expect(memory).toEqual(existing ? [old] : []);
			expect(store.accountPassword(old)).toBe(existing ? 'original' : null);
			expect(p.row('连接').descEl.textContent).toBe('无法保存日历账号，请重试');
			expect(p.find('App 专用密码', 'input').value).toBe(password);
			expect(closePage).not.toHaveBeenCalled();
			expect(syncNow).not.toHaveBeenCalled();
			await press(p.find('连接', 'button'));
		} else {
			expect(p.row('连接').descEl.textContent).not.toContain('无法保存');
			expect(p.find('App 专用密码', 'input').value).toBe('');
			if (!existing) await press(open().find('连接', 'button'));
			expect(discover).toHaveBeenCalledOnce();
		}
		await plugin.loadSettings();
		expect(plugin.settings.caldav.accounts).toHaveLength(1);
		const saved = plugin.settings.caldav.accounts[0]!;
		expect(saved.username).toBe(username);
		const reloaded = new CredentialStore(backend, 'test');
		expect(reloaded.accountPassword(saved)).toBe(password);
		expect(reloaded.accountPassword(old)).toBeNull();
		expect(closePage).toHaveBeenCalledTimes(existing ? 0 : 1);
		expect(syncNow).toHaveBeenCalledOnce();
	});

	it.each(['credential', 'settings'])('同一账号换密码时 %s 写入失败，恢复旧密码，保留草稿可重试', async (phase) => {
		const { host, account } = makeHost();
		const original = 'orig-test-pass-word';
		host.setPassword(account(), original);
		const p = accountTab(host);
		fill(p, account().username);
		if (phase === 'credential') {
			vi.spyOn(host, 'setPassword').mockImplementationOnce((a, pw) => {
				host.secrets.setAccountPassword(a, pw);
				throw new Error('synthetic');
			});
		} else vi.mocked(host.save).mockRejectedValueOnce(new Error('synthetic'));
		await press(p.find('连接', 'button'));
		expect(host.getPassword(account())).toBe(original);
		expect(p.find('App 专用密码', 'input').value).toBe(password);
		expect(p.row('连接').descEl.textContent).toBe('无法保存日历账号，请重试');
		expect(host.syncNow).not.toHaveBeenCalled();
		await press(p.find('连接', 'button'));
		expect(host.getPassword(account())).toBe(password);
		expect(host.syncNow).toHaveBeenCalledOnce();
	});

	it.each(['back', 'update', 'both'])('保存后 %s 抛错，成功的表单不再接受点击或回车，仍同步且不删凭据', async (phase) => {
		const { host, settings, account } = makeHost({}, []);
		const fail = () => { throw new Error('synthetic'); };
		const back = vi.spyOn(host, 'back');
		const update = vi.spyOn(host, 'update');
		if (phase !== 'update') back.mockImplementation(fail);
		if (phase !== 'back') update.mockImplementation(fail);
		const p = draw(host);
		fill(p);
		const button = p.find('连接', 'button');
		await press(button);
		expect(back).toHaveBeenCalledOnce();
		expect(update).toHaveBeenCalledOnce();
		expect(button.disabled).toBe(true);
		expect(p.find('App 专用密码', 'input').value).toBe('');
		expect(p.find('邮箱或手机号', 'input').value).toBe('');
		expect(p.row('连接').descEl.textContent).toBe('找到 3 个日历');
		await press(button);
		enter(p.find('邮箱或手机号', 'input'));
		expect(host.discover).toHaveBeenCalledOnce();
		expect(host.syncNow).toHaveBeenCalledOnce();
		expect(host.getPassword(account())).toBe(password);
		expect(settings.accounts).toHaveLength(1);
		expect(host.state.drafts?.icloud).toBeUndefined();
		expect(host.state.typed?.['add-icloud']).toBeUndefined();
	});

	it.each([
		['手动同步', '切换页签'],
		['手动同步', '重开设置'],
		['连接后自动同步', '重开设置'],
	])('%s期间%s，结束后新挂载的状态行立即恢复可用', async (entry, navigation) => {
		const { app } = vaultHarness();
		Object.assign(app, { setting: { closePage: vi.fn() } });
		const plugin = new LexDaysPlugin(app, {} as PluginManifest);
		const manual = entry === '手动同步';
		const account = baseAccount({ calendars: [{ url: WORK, name: '工作', enabled: true, color: 'red' }] });
		plugin.settings = structuredClone(DEFAULT_SETTINGS);
		Object.assign(plugin.settings.caldav, { enabled: true, accounts: manual ? [account] : [] });
		const store = new CredentialStore(memoryBackend(), 'test');
		if (manual) store.setAccountPassword(account, password);
		vi.spyOn(plugin, 'credentials', 'get').mockReturnValue(store);
		vi.spyOn(plugin, 'discoverCalendars').mockResolvedValue({ username: account.username, calendars: account.calendars });

		let finish!: () => void;
		const pending = new Promise<void>((resolve) => { finish = resolve; });
		const client = new CalDavClient(mockTransport({}));
		vi.spyOn(client, 'fetchEvents').mockImplementation(async () => { await pending; return []; });
		const sync = new CalDavSync({
			client, settings: () => plugin.settings.caldav, password: (a) => store.accountPassword(a),
			store: memoryStateStore(), snapshot: () => [],
		});
		vi.spyOn(plugin, 'caldav', 'get').mockReturnValue(sync);
		const syncNow = vi.spyOn(sync, 'syncNow');
		const tab = new LexDaysSettingTab(app, plugin);
		const list = () => renderDefs((tab.getSettingDefinitions() as unknown as Def[]).filter((d) => d.type === 'group'));
		tab.selectTab('connect');
		const original = list();
		let clicked: Promise<void> | undefined;
		if (manual) {
			clicked = press(original.find('同步状态', 'button'));
		} else {
			const add = openPage(original.page('add-icloud'));
			fill(add, account.username);
			await press(add.find('连接', 'button'));
		}
		expect(sync.syncing).toBe(true);
		expect(client.fetchEvents).toHaveBeenCalledOnce();
		const previous = original.row('同步状态');
		const before = previous.descEl.textContent;
		Object.assign(previous.settingEl, { isConnected: false });
		if (navigation === '切换页签') tab.selectTab('look');
		else tab.hide();
		tab.selectTab('connect');
		const current = list();
		const update = vi.spyOn(tab, 'update');
		const button = current.find('同步状态', 'button');
		expect(button.disabled).toBe(true);
		expect(button.textContent).toBe('同步中…');
		expect(current.row('同步状态').descEl.textContent).toBe('同步中…');

		finish();
		expect(syncNow).toHaveBeenCalledOnce();
		await syncNow.mock.results[0]!.value;
		await clicked;
		expect(sync.syncing).toBe(false);
		expect(sync.lastSync?.ok).toBe(true);
		expect(button.disabled).toBe(false);
		expect(button.textContent).toBe('立即同步');
		expect(current.row('同步状态').descEl.textContent).toMatch(/取回 0 条$/);
		expect(previous.descEl.textContent).toBe(before);
		expect(update).not.toHaveBeenCalled();
	});

	it.each([true, false])('同步结束时仅更新仍挂载的状态行（挂载 %s），不重画新开的子页', async (mounted) => {
		const { host } = makeHost({}, []);
		const list = connectTab(host);
		const row = list.row('同步状态');
		const p = openPage(list.page('add-icloud'));
		let finish!: (s: SyncSummary) => void;
		const pending = new Promise<SyncSummary>((resolve) => { finish = resolve; });
		vi.mocked(host.syncNow).mockReturnValueOnce(pending);
		fill(p);
		await press(p.find('连接', 'button'));
		const updates = host.updates;
		const before = row.descEl.textContent;
		Object.assign(row.settingEl, { isConnected: mounted });
		const summary = { at: new Date().toISOString(), ok: true, pulled: 7, created: 0, updated: 0, deleted: 0, errors: [] };
		vi.spyOn(host, 'lastSync').mockReturnValue(summary);
		finish(summary);
		await pending;
		await vi.waitFor(() => expect(row.descEl.textContent).toBe(mounted ? syncStatusText(summary, false, false) : before));
		expect(host.updates).toBe(updates);
	});

	it('读取日历后等待保存期间仍不可重复提交，保存成功后才首次返回列表', async () => {
		const { host } = makeHost({}, []);
		const p = draw(host);
		fill(p);
		let finish!: () => void;
		vi.mocked(host.save).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
		const button = p.find('连接', 'button');
		const done = press(button);
		await vi.waitFor(() => expect(host.save).toHaveBeenCalledOnce());
		expect(button.disabled).toBe(true);
		await press(button);
		expect(host.discover).toHaveBeenCalledOnce();
		expect([host.backs, host.updates]).toEqual([0, 0]);
		finish();
		await done;
		expect(host.backs).toBe(1);
		expect(host.updates).toBeGreaterThan(0);
	});

	it('用户已主动离开子页，迟到的响应不会保存或关闭其他页面', async () => {
		const { host } = makeHost({}, []);
		const p = draw(host);
		fill(p);
		const done = press(p.find('连接', 'button'));
		Object.assign(p.row('连接').settingEl, { isConnected: false });
		await done;
		expect(host.save).not.toHaveBeenCalled();
		expect([host.backs, host.updates]).toEqual([0, 0]);
	});

	it('重连失败保留原用户名和密码，成功后把密码绑定到通过认证的新用户名', async () => {
		const { host, account } = makeHost();
		const old = { ...account() };
		host.setPassword(old, 'old-secret');
		const p = accountTab(host);
		p.find('邮箱或手机号', 'input').change?.(phone);
		await press(p.find('连接', 'button'));
		expect(host.discover).not.toHaveBeenCalled();
		fill(p);
		vi.mocked(host.discover).mockRejectedValueOnce(new CalDavError('auth', 401))
			.mockResolvedValueOnce({ username: '13812345678', calendars: [{ url: HOME, name: '家庭' }] });
		await press(p.find('连接', 'button'));
		expect(host.save).not.toHaveBeenCalled();
		expect(host.getPassword(old)).toBe('old-secret');
		expect(account()).toEqual(old);
		await press(p.find('连接', 'button'));
		expect(host.getPassword(old)).toBeNull();
		expect(account().username).toBe('13812345678');
		expect(host.getPassword(account())).toBe(password);
		expect(host.backs).toBe(0);
	});

	it('设置页 → Basic Auth → 保存 → 重载，只有日历列表和设置都保存成功才返回，后续同步使用成功格式', async () => {
		vi.stubGlobal('window', { ...window, setTimeout, clearTimeout });
		const { app } = vaultHarness();
		const closePage = vi.fn();
		Object.assign(app, { setting: { closePage } });
		const plugin = new LexDaysPlugin(app, {} as PluginManifest);
		await plugin.saveData({ ...DEFAULT_SETTINGS, overdueSince: TODAY, caldav: { enabled: true, accounts: [] } });
		await plugin.loadSettings();
		const username = '8613812345678';
		const header = 'Basic ' + btoa(username + ':' + password);
		const transport = mockTransport({
			'PROPFIND https://caldav.icloud.com/.well-known/caldav': (req) => req.headers.Authorization !== header
				? { status: 401, headers: {}, text: password }
				: ms('<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop><calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">/cal/</href></calendar-home-set></prop></propstat></response></multistatus>'),
			'PROPFIND https://caldav.icloud.com/cal/': ms('<multistatus xmlns="DAV:"><response><href>/cal/home/</href><propstat><prop><resourcetype><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype></prop></propstat></response></multistatus>'),
			'REPORT https://caldav.icloud.com/cal/home/': { status: 401, headers: {}, text: '' },
		});
		const client = new CalDavClient(transport);
		Object.assign(plugin, { caldavHttp: client });
		vi.spyOn(plugin, 'credentials', 'get').mockReturnValue(new CredentialStore(memoryBackend(), 'test'));
		vi.spyOn(plugin, 'caldav', 'get').mockReturnValue({ syncNow: vi.fn(async () => ({})) } as unknown as CalDavSync);
		const tab = new LexDaysSettingTab(app, plugin);
		tab.selectTab('connect');
		const list = () => renderDefs((tab.getSettingDefinitions() as unknown as Def[]).filter((d) => d.type === 'group'));
		const p = openPage(list().page('add-icloud'));
		fill(p);
		const save = vi.spyOn(plugin, 'saveSettings');
		const update = vi.spyOn(tab, 'update');
		const done = press(p.find('连接', 'button'));
		expect(closePage).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		await done;
		expect(save).toHaveBeenCalledOnce();
		expect(closePage).toHaveBeenCalledOnce();
		expect(closePage.mock.invocationCallOrder[0]).toBeGreaterThan(save.mock.invocationCallOrder[0]!);
		expect(update).toHaveBeenCalled();
		expect(list().headings).toContain('已连接的日历');
		expect(JSON.stringify(await plugin.loadData())).not.toContain(password);
		await plugin.loadSettings();
		const saved = plugin.settings.caldav.accounts[0]!;
		expect(saved.username).toBe(username);
		expect(saved.calendars[0]!.url).toBe('https://caldav.icloud.com/cal/home/');
		expect(plugin.credentials.accountPassword(saved)).toBe(password);
		expect(plugin.credentials.accountPassword({ ...saved, username: phone })).toBeNull();
		await expect(client.fetchEvents(saved, plugin.credentials.accountPassword(saved)!, saved.calendars[0]!.url, { from: TODAY, to: TODAY }))
			.rejects.toMatchObject({ status: 401 });
		expect(transport.calls).toHaveLength(5);
		expect(transport.calls.at(-1)!.headers.Authorization).toBe(header);
		const again = openPage(list().page('add-icloud'));
		expect(again.find('邮箱或手机号', 'input').value).toBe('');
		expect(again.find('App 专用密码', 'input').value).toBe('');
	});
});

describe('连接页签：日历订阅（滴答清单）', () => {
	it('添加滴答清单：一句指引，链接只进钥匙串（data.json 零落盘）；先试取一次再加，加好回到列表显示条数', async () => {
		const { host, settings } = makeHost();
		const p = openPage(connectTab(host).page('add-dida365'));
		expect(p.order).toEqual(['订阅链接', '名称', '添加']);
		expect(p.row('订阅链接').descEl.textContent).toBe('在滴答清单「设置 → 关联与导入 → 订阅滴答清单」开启并复制链接（只读）');
		expect(p.row('添加').descEl.textContent).toBe('只保存在本机钥匙串，不写进笔记库');
		p.find('订阅链接', 'input').change?.(DIDA);
		await press(p.find('添加', 'button'));
		expect(host.testSubscription).toHaveBeenCalledWith('https://api.dida365.com/calendar/feeds/secret-token/basic.ics');
		expect(settings.subscriptions).toEqual([expect.objectContaining({ preset: 'dida365', name: '滴答清单', enabled: true })]);
		const id = settings.subscriptions[0]!.id;
		expect(host.secrets.subscriptionUrl(id)).toBe('https://api.dida365.com/calendar/feeds/secret-token/basic.ics');
		for (const json of host.saved) expect(json).not.toMatch(/secret-token|dida365\.com/);
		expect(host.backs).toBe(1);
		expect(host.state.subDrafts?.dida365).toBeUndefined();
		expect(host.state.typed?.['add-dida365']).toBeUndefined();
		host.statuses.set(id, { lastSync: new Date().toISOString(), ok: true, pulled: 14 });
		const list = connectTab(host);
		expect(entryValue(list, '滴答清单')).toBe('14 条');
		expect(list.row('滴答清单').descEl.textContent).toBe('滴答');
	});

	it('链接不对：不加进列表，原地说原因（不是 https / webcal、链接失效、不是日历）', async () => {
		const { host, settings } = makeHost();
		const p = openPage(connectTab(host).page('add-dida365'));
		await press(p.find('添加', 'button'));
		expect(p.row('添加').descEl.textContent).toBe('请粘贴订阅链接');
		p.find('订阅链接', 'input').change?.('http://example.com/a.ics');
		await press(p.find('添加', 'button'));
		expect(p.row('添加').descEl.textContent).toBe('只支持 https:// 或 webcal:// 开头的链接');
		expect(host.testSubscription).not.toHaveBeenCalled();
		p.find('订阅链接', 'input').change?.(DIDA);
		vi.mocked(host.testSubscription).mockRejectedValueOnce(new CalDavError('not-found', 404));
		await press(p.find('添加', 'button'));
		expect(p.row('添加').descEl.textContent).toBe('链接已失效，请重新复制');
		vi.mocked(host.testSubscription).mockRejectedValueOnce(new CalDavError('not-caldav', 200));
		await press(p.find('添加', 'button'));
		expect(p.row('添加').descEl.textContent).toBe('这个链接不是日历订阅');
		expect(settings.subscriptions).toEqual([]);
		expect(host.backs).toBe(0);
	});

	it('订阅子页面：改名、来源标签、颜色、更新链接（先试取）、暂停；删除当场清掉钥匙串里的链接', async () => {
		const { host, settings } = makeHost();
		const sub = addSubscription(settings, host.secrets, { preset: 'dida365', url: DIDA, name: '滴答清单' })!;
		let p = openPage(connectTab(host).page(sub.id));
		expect(p.order).toEqual(['名称', '颜色', '来源标签', '订阅链接', '启用', '删除订阅']);
		expect(p.find('订阅链接', 'input').placeholder).toBe('••••••••');
		expect(p.find('订阅链接', 'input').value).toBe('');
		p.find('名称', 'input').change?.('工作清单');
		p.find('来源标签', 'input').change?.('任务');
		expect(settings.subscriptions[0]).toMatchObject({ name: '工作清单', sourceLabel: '任务' });
		p.find('订阅链接', 'input').change?.('webcal://api.dida365.com/calendar/feeds/new-token/basic.ics');
		await press(all(p.row('订阅链接').controlEl).find((e) => e.tag === 'button')!);
		expect(host.secrets.subscriptionUrl(sub.id)).toBe('https://api.dida365.com/calendar/feeds/new-token/basic.ics');
		expect(p.row('订阅链接').descEl.textContent).toBe('已更新，取到 14 条');
		all(p.row('启用').controlEl).find((e) => e.flip)!.flip!(false);
		await vi.waitFor(() => expect(settings.subscriptions[0]!.enabled).toBe(false));
		expect(entryValue(connectTab(host), '工作清单')).toBe('已暂停');
		for (const json of host.saved) expect(json).not.toMatch(/token/);
		p = openPage(connectTab(host).page(sub.id));
		await press(p.find('删除订阅', 'button'));
		p = openPage(connectTab(host).page(sub.id));
		await press(p.find('删除订阅', 'button'));
		expect(settings.subscriptions).toEqual([]);
		expect(host.secrets.subscriptionUrl(sub.id)).toBeNull();
		expect(host.backs).toBe(1);
	});
});

describe('连接页签：英文界面', () => {
	it('总控、账号列表、账号子页、添加账号、订阅子页、错误和状态零中文', async () => {
		setLang('en');
		const { host, settings } = makeHost({}, [
			baseAccount({ preset: 'custom', serverUrl: 'https://dav.example.com', calendars: [{ url: WORK, name: 'Work', color: 'red', enabled: true }] }),
			baseAccount({ id: ACC2, preset: 'wecom', username: 'u', calendars: [] }),
		]);
		addSubscription(settings, host.secrets, { preset: 'dida365', url: DIDA, name: 'TickTick' });
		host.statuses.set(ACC2, { lastSync: new Date().toISOString(), ok: false, pulled: 0, lastError: 'unreachable' });
		const list = connectTab(host);
		const pages = [...list.pages.values()].filter((d) => d.items?.length).map(openPage);
		for (const r of [list, ...pages]) for (const s of r.texts) expect(s, s).not.toMatch(CJK);
		expect(list.headings).toEqual(['Calendar sync', 'Connected calendars', 'Add calendar', 'Other connections']);
		const providers = all(openPage(list.page(ACC)).find('Provider', 'select')).filter((e) => e.tag === 'option').map((o) => o.textContent);
		expect(providers).toEqual(['Apple iCloud', 'WeCom', 'Feishu / Lark', 'DingTalk', 'Other calendar service']);
		const p = openPage(list.page(ACC));
		p.find('Password', 'input').change?.('pw');
		vi.mocked(host.discover).mockRejectedValueOnce(new CalDavError('not-caldav'));
		await press(p.find('Connect', 'button'));
		expect(p.row('Connect').descEl.textContent).toBe("This address isn't a calendar server. Check the server address.");
		for (const code of ['auth', 'unreachable', 'not-caldav', 'not-found', 'conflict', 'server', 'guard', 'insecure-url', 'no-password'] as const) {
			expect(syncStatusText({ at: new Date().toISOString(), ok: false, pulled: 0, created: 0, updated: 0, deleted: 0, errors: [{ code }] }, false, true)).not.toMatch(CJK);
			expect(subscriptionErrorText(code)).not.toMatch(CJK);
			for (const preset of ['icloud', 'wecom', 'feishu', 'dingtalk', 'custom'] as const) expect(syncErrorText(code, preset)).not.toMatch(CJK);
		}
		const sub = openPage(list.page('add-dida365'));
		expect(sub.row('Subscription link').descEl.textContent).toMatch(/^In TickTick/);
		for (const key of Object.keys(translations.zh)) expect(translations.en[key], key).toBeTruthy();
		expect(t('添加日历')).toBe('Add calendar');
		expect(t('其他 CalDAV')).toBe('Other CalDAV');
	});
});

const ext = (over: Partial<ExternalEvent> & { title: string; date: string }): ExternalEvent => ({
	key: `${over.title}|${over.date}`, allDay: false, calendar: '工作', color: 'red', sourceId: ACC, source: 'wecom', ...over,
});

async function plannerFixture(events: ExternalEvent[], note = '') {
	const h = vaultHarness();
	h.add(`${TODAY}.md`, note);
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	settings.weekStyle = 'timeline';
	settings.dailyFolder = '';
	settings.caldav = { ...settings.caldav, enabled: true };
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const externalEvents = vi.fn((from: string, to: string) => events.filter((e) => e.date <= to && (e.endDate ?? e.date) >= from));
	const plugin = {
		app: h.app, settings, index, projects, actions, externalEvents,
		showLunar: () => false, onRefresh: () => () => {}, openProject: vi.fn(), openSettings: vi.fn(), saveSettings: vi.fn(async () => {}),
	} as unknown as LexDaysPlugin;
	return { plugin, settings, externalEvents, h };
}

describe('外部日程进周、月视图', () => {
	it('拉取结果 → 只读条目：带来源日历名和所选颜色；没选颜色用蓝；服务器色值落到最近的色槽', () => {
		const cal = (url: string, name: string, color?: 'green') => ({ key: `${ACC}|${url}`, sourceId: ACC, source: 'icloud' as const, url, name, ...(color ? { color } : {}), events: [] });
		const list = toExternalEvents([
			{ calendar: cal(WORK, '工作', 'green'), event: { uid: 'a', title: '周会', date: TODAY, start: '09:00', end: '10:00', allDay: false } },
			{ calendar: cal(HOME, '家庭'), event: { uid: 'b', title: '', date: TODAY, endDate: '2026-12-10', allDay: true } },
		]);
		expect(list).toEqual([
			{ key: `${ACC}|${WORK}|a|${TODAY}|09:00`, title: '周会', date: TODAY, start: '09:00', end: '10:00', allDay: false, calendar: '工作', color: 'green', sourceId: ACC, source: 'icloud' },
			{ key: `${ACC}|${HOME}|b|${TODAY}|`, title: '家庭', date: TODAY, endDate: '2026-12-10', allDay: true, calendar: '家庭', color: 'blue', sourceId: ACC, source: 'icloud' },
		]);
		expect(externalOn(list, '2026-12-10').map((e) => e.title)).toEqual(['家庭']);
		expect([colorFromHex('#FF2968'), colorFromHex('#1BADF8'), colorFromHex('#63DA38'), colorFromHex('#a2845e'), colorFromHex('#8e8e93'), colorFromHex('#CC73E1')])
			.toEqual(['red', 'blue', 'green', 'orange', 'gray', 'purple']);
	});

	it('没开同步：周、月数据层不取外部日程（零开销）', async () => {
		const { plugin, settings, externalEvents } = await plannerFixture([ext({ title: '周会', date: TODAY, start: '09:00', end: '10:00' })]);
		settings.caldav.enabled = false;
		expect(weekModel(plugin, TODAY).days.every((d) => d.external.length === 0)).toBe(true);
		expect(monthModel(plugin, TODAY).rows.flatMap((r) => r.days).every((d) => d.external.length === 0)).toBe(true);
		expect(externalEvents).not.toHaveBeenCalled();
	});

	it('周数据层每天带上当天的外部日程；带时刻的和本地日程一起参与分栏', async () => {
		const events = [ext({ title: '客户电话', date: TODAY, start: '09:30', end: '10:30' }), ext({ title: '年假', date: TODAY, allDay: true, endDate: '2026-12-10' })];
		const { plugin } = await plannerFixture(events, '## 日程\n- 09:00 - 10:00 本地评审\n');
		const day = weekModel(plugin, TODAY).days.find((d) => d.date === TODAY)!;
		expect(day.external.map((e) => e.title)).toEqual(['年假', '客户电话']);
		expect(weekModel(plugin, TODAY).days.find((d) => d.date === '2026-12-10')!.external.map((e) => e.title)).toEqual(['年假']);
		const lanes = placeLanes([{ from: 540, to: 600, id: 'local' }, { from: 570, to: 630, id: 'ext' }]);
		expect(lanes.map((l) => [l.id, l.lane, l.lanes])).toEqual([['local', 0, 2], ['ext', 1, 2]]);
	});

	it('时间轴：外部日程块和本地日程并排、各占一半，不可拖动；全天的进全天区；不改笔记', async () => {
		const events = [
			ext({ title: '客户电话：和华东区的合作伙伴确认下一季度的联合推广排期', date: TODAY, start: '09:30', end: '10:30' }),
			ext({ title: '年假', date: TODAY, allDay: true, calendar: '家庭', color: 'green' }),
		];
		const { plugin, h } = await plannerFixture(events, '## 日程\n- 09:00 - 10:00 本地评审\n');
		const before = await h.app.vault.read(h.app.vault.getAbstractFileByPath(`${TODAY}.md`) as never);
		const html = render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: 'week', onDate: vi.fn() } }).body.replace(/<!--[\s\S]*?-->/g, '');
		const block = /<div class="(lp-tl2-b lp-sbar lp-pc-red lp-hv-[0-3] is-sched is-ext[^"]*)"([^>]*)>/.exec(html);
		expect(block).not.toBeNull();
		// 12-09 是周三，不是每页第一栏，没有钟点数字栏：左边只留 .2em 的缝
		const col = '(100% - 0.4em - 1 * var(--lp-sp-0)) / 2';
		expect(block![2]).toContain(`width: calc(${col})`);
		expect(block![2]).toContain(`left: calc(0.2em + (${col} + var(--lp-sp-0)) * 1)`);
		expect(block![2]).not.toContain('draggable="true"');
		expect(block![2]).toContain('来自「工作」');
		expect(block![1]).toContain('is-sublane');
		const local = /<div class="lp-tl2-b lp-sbar lp-pc-[a-z]+ lp-hv-[0-3] is-sched"[^>]*style="([^"]*)"/.exec(html);
		expect(local![1]).toContain(`width: calc(${col})`);
		expect(html).toMatch(/class="lp-tl2-chip lp-tl2-ext lp-pc-green"[^>]*title="年假\n全天\n来自「家庭」"/);
		expect(html).toContain('class="lp-ext-ic"');
		expect(await h.app.vault.read(h.app.vault.getAbstractFileByPath(`${TODAY}.md`) as never)).toBe(before);
	});

	it('月视图：外部日程按格叠进去，每格最多两条，多的收成 +n；只在本月的格子里', async () => {
		const events = [
			ext({ title: '早会', date: TODAY, start: '08:00', end: '08:30' }),
			ext({ title: '午餐', date: TODAY, start: '12:00', end: '13:00' }),
			ext({ title: '晚课', date: TODAY, start: '19:00', end: '21:00' }),
			ext({ title: '出差', date: '2026-11-30', endDate: '2026-12-01', allDay: true }),
		];
		const { plugin } = await plannerFixture(events);
		const m = monthModel(plugin, TODAY);
		const days = m.rows.flatMap((r) => r.days);
		const today = days.find((d) => d.date === TODAY)!;
		expect(today.external.map((e) => e.title)).toEqual(['早会', '午餐']);
		expect(today.extMore).toBe(1);
		expect(MONTH_EXTERNAL_MAX).toBe(2);
		expect(days.find((d) => d.date === '2026-12-01')!.external.map((e) => e.title)).toEqual(['出差']);
		expect(days.find((d) => d.date === '2026-11-30')!.external).toEqual([]);
		const html = render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: 'month', onDate: vi.fn() } }).body;
		expect(html).toMatch(/class="lp-sched lp-sbar lp-pc-red is-ext"/);
		expect(html).toContain('class="lp-ext-more">+1</div>');
		// 导出（只读）不截断
		expect(monthModel(plugin, TODAY, { unlimited: true }).rows.flatMap((r) => r.days).find((d) => d.date === TODAY)!.external).toHaveLength(3);
	});

	it('周视图八格：每天带外部日程（全天和定时），和月视图同一种只读彩条：来源胶囊在名字后、日历图标在行尾；不改笔记', async () => {
		const events = [
			ext({ title: '客户电话', date: TODAY, start: '09:30', end: '10:30' }),
			ext({ title: '年假', date: TODAY, allDay: true, endDate: '2026-12-10', calendar: '家庭', color: 'green' }),
		];
		const { plugin, settings, h } = await plannerFixture(events, '## 日程\n- 09:00 - 10:00 本地评审\n');
		settings.weekStyle = 'grid';
		const before = await h.app.vault.read(h.app.vault.getAbstractFileByPath(`${TODAY}.md`) as never);
		const html = render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: 'week', onDate: vi.fn() } }).body.replace(/<!--[\s\S]*?-->/g, '');
		expect(html).not.toContain('lp-tl2-');
		const rows = [...html.matchAll(/<div class="lp-sched lp-sbar (lp-pc-[a-z]+) is-ext"([^>]*)>([\s\S]*?)<\/div>/g)];
		// 左页先排到 10 号（年假的第二天，不带时刻），右页 9 号两条：全天在前、定时在后
		expect(rows.map((r) => [r[1], r[3]!.replace(/<[^>]+>/g, '')])).toEqual([
			['lp-pc-green', '年假企微'], ['lp-pc-green', '年假企微'], ['lp-pc-red', '09:30客户电话企微'],
		]);
		for (const r of rows) {
			// 来源胶囊在会省略的 .t 外面：名字长了只省略名字，胶囊和行尾图标始终完整
			expect(r[3]).toMatch(/<span class="t">[^<]+<\/span><span class="lp-tag is-mini lp-pc-gray lp-ext-src">企微<\/span><span class="lp-ext-ic" aria-hidden="true"><\/span>$/);
			expect(r[2]).not.toContain('draggable="true"');
			expect(r[2]).toContain('role="listitem"');
		}
		expect(rows[2]![2]).toContain('来自「工作」');
		// 其他日历服务叫「日历」，滴答清单订阅叫「滴答」；自定义短标签优先；英文界面用英文简称
		expect(externalSource({ ...events[1]!, source: 'custom' })).toBe('日历');
		expect(externalSource({ ...events[1]!, source: 'dida365' })).toBe('滴答');
		expect(externalSource({ ...events[1]!, source: 'ics' })).toBe('订阅');
		expect(externalSource({ ...events[1]!, sourceLabel: '公司' })).toBe('公司');
		setLang('en');
		expect(externalSource({ ...events[1]!, source: 'feishu' })).toBe('Feishu');
		expect(externalSource({ ...events[1]!, source: 'dida365' })).toBe('TickTick');
		expect(externalSource({ ...events[1]!, source: 'ics' })).toBe('ICS');
		setLang('zh');
		expect(await h.app.vault.read(h.app.vault.getAbstractFileByPath(`${TODAY}.md`) as never)).toBe(before);
	});

	it('右键只给只读信息：名字、时间、来源日历，全部不可点，没有编辑和删除', () => {
		externalMenu(ext({ title: '周会', date: TODAY, start: '09:00', end: '10:00', location: '三楼' }), { x: 0, y: 0 });
		const items = Menu.latest.items;
		expect(items.map((i) => i.title)).toEqual(['周会', '09:00 – 10:00', '三楼', '来自「工作」']);
		expect(items.every((i) => i.disabled && !i.click)).toBe(true);
		setLang('en');
		expect(externalWhen(ext({ title: 'x', date: TODAY, allDay: true, endDate: '2026-12-10' }))).toBe('All day 12/9–12/10');
		externalMenu(ext({ title: 'Standup', date: TODAY, start: '22:00', end: '08:00', endDate: '2026-12-10', calendar: 'Work' }), { x: 0, y: 0 });
		for (const i of Menu.latest.items) expect(i.title).not.toMatch(CJK);
		expect(Menu.latest.items.map((i) => i.title)).toEqual(['Standup', 'Dec 9 22:00 – Dec 10 08:00', 'From Work']);
	});

	it('重复日程某一次（RECURRENCE-ID）改到和常规那次同一天：key 全部唯一，周、月视图照常渲染', async () => {
		// 每天 09:00 的站会；12-10 那次改到 12-09 15:00，和 12-09 的常规那次落在同一天
		const ics = [
			'BEGIN:VCALENDAR', 'VERSION:2.0',
			'BEGIN:VEVENT', 'UID:standup-1', 'DTSTART:20261207T090000', 'DTEND:20261207T093000', 'RRULE:FREQ=DAILY;COUNT=5', 'SUMMARY:站会', 'END:VEVENT',
			'BEGIN:VEVENT', 'UID:standup-1', 'RECURRENCE-ID:20261210T090000', 'DTSTART:20261209T150000', 'DTEND:20261209T153000', 'SUMMARY:站会（改期）', 'END:VEVENT',
			'END:VCALENDAR',
		].join('\r\n');
		const parsed = parseIcsEvents(ics, { from: '2026-12-07', to: '2026-12-13' }, { timeZone: 'Asia/Shanghai' });
		const sameDay = parsed.filter((e) => e.date === TODAY);
		expect(sameDay.map((e) => [e.title, e.start])).toEqual([['站会', '09:00'], ['站会（改期）', '15:00']]);
		const cal = { key: `${ACC}|${WORK}`, sourceId: ACC, source: 'wecom' as const, url: WORK, name: '工作', events: parsed };
		// 同一份数据重复出现两次（服务器给了重复资源）也不撞 key
		const events = toExternalEvents([...parsed, parsed[0]!].map((event) => ({ calendar: cal, event })));
		const keys = events.map((e) => e.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(events.filter((e) => e.date === TODAY)).toHaveLength(2);

		const { plugin } = await plannerFixture(events);
		expect(new Set(weekModel(plugin, TODAY).days.flatMap((d) => d.external.map((e) => e.key))).size)
			.toBe(weekModel(plugin, TODAY).days.flatMap((d) => d.external).length);
		const week = render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: 'week', onDate: vi.fn() } }).body;
		expect(week).toContain('站会（改期）');
		const month = monthModel(plugin, TODAY, { unlimited: true }).rows.flatMap((r) => r.days);
		const monthKeys = month.flatMap((d) => d.external.map((e) => `${d.date}|${e.key}`));
		expect(new Set(monthKeys).size).toBe(monthKeys.length);
		const monthHtml = render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: 'month', onDate: vi.fn() } }).body;
		expect(monthHtml).toContain('is-ext');
	});

	it('样式：外部日程不加左侧竖条，颜色只用主题变量', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		const block = css.slice(css.indexOf('/* 外部日历的日程'), css.indexOf('/* 月历的期间'));
		expect(block).toContain('.lp-sched.lp-sbar.is-ext::before { border-left-width: 0;');
		expect(block).not.toMatch(/border-left:\s*[^0\s]|#[0-9a-f]{3,8}\b|rgb\(/i);
		expect(t('来自「{name}」', { name: 'A' })).toBe('来自「A」');
	});
});
