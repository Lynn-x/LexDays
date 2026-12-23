// 「连接」页签里的日历账号：每个账号一个 Obsidian 原生子页面（type: 'page'），在设置所在的窗口里打开，不用 Modal。
// 参照 Apple 设置「日历 → 账户」：列表一行一个账号、右侧是状态；点进去改账号、选日历，底部删除账号。
// 密码只经 host 存进本机钥匙串，绝不写进 data.json。
import type { Setting, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import { CALDAV_PRESETS, CalDavError, hasUserInfo, icloudUsernames, isCalDavPreset, PRESET_SERVERS, type CalDavErrorCode, type CalDavPreset, type CalendarDiscovery, type CalendarInfo } from '../data/caldav/client';
import type { SourceStatus, SyncErrorCode, SyncSummary } from '../data/caldav/sync';
import { addAccount } from '../data/caldav/sources';
import { caldavAccountId } from '../data/caldav/credentials';
import { colorFromHex, colorLabel, type ColorKey } from '../domain/colors';
import { hhmm, todayYmd, ymd } from '../domain/dates';
import { calendarSourceName, monthDay, t } from '../i18n';
import { openSlotPicker } from './colors';
import { EXTERNAL_DEFAULT_COLOR, type CalDavAccountConfig, type CalDavCalendarConfig, type CalDavSettings, type IcsPreset, type IcsSubscriptionConfig } from './defaults';

/** 内置服务商的服务器地址（显示用，不带末尾斜杠）；其他日历服务返回 null，由用户自己填 */
export function presetServer(preset: CalDavPreset): string | null {
	return preset === 'custom' ? null : PRESET_SERVERS[preset].replace(/\/$/, '');
}

/** 服务商下拉的名字：品牌名不翻译中文，英文界面用对应的英文名 */
export function presetLabel(preset: CalDavPreset): string {
	switch (preset) {
		case 'icloud': return 'Apple iCloud';
		case 'wecom': return t('企业微信');
		case 'feishu': return t('飞书');
		case 'dingtalk': return t('钉钉');
		default: return t('其他日历服务');
	}
}

/** 选了服务商以后，「服务商」下面那一句：去哪里拿用户名和密码。iCloud 的说明写在密码框下面，就近说要填什么 */
export function presetHint(preset: CalDavPreset): string {
	switch (preset) {
		case 'icloud': return '';
		case 'wecom': return t('在企业微信「日程 → 右上角设置 → 同步至其他日历」获取用户名和密码');
		case 'feishu': return t('在飞书「设置 → 日历 → CalDAV 同步配置」生成专用用户名和密码');
		case 'dingtalk': return t('在钉钉日历「日历设置 → CalDAV 同步」生成专用用户名和密码');
		default: return t('支持安卓 DAVx5、坚果云、Fastmail 等；安卓用户也可在企微/飞书/钉钉里开启同步到系统日历');
	}
}

/** 设置页给「连接」页签的能力：读写设置、本机钥匙串、找日历、测试订阅、立即同步、返回上一层。测试里换成假的。 */
export interface ConnectHost {
	settings: () => CalDavSettings;
	save: (options?: { refresh?: boolean }) => Promise<void>;
	/** 保存时暂缓的索引和视图刷新。 */
	refreshSettings?: () => Promise<void>;
	/** 重画设置页（显示 / 隐藏行、刷新列表） */
	update: () => void;
	/** 回到上一层（添加完、删除后） */
	back: () => void;
	getPassword: (account: CalDavAccountConfig) => string | null;
	setPassword: (account: CalDavAccountConfig, password: string) => void;
	/** 清掉这个账号身份（服务商 + 地址 + 用户名）下存的密码 */
	forgetPassword: (account: CalDavAccountConfig) => void;
	discover: (account: CalDavAccountConfig, password: string) => Promise<CalendarDiscovery>;
	removeAccount: (id: string) => Promise<void>;
	/** 拉一次订阅链接，返回同步范围内的日程条数；失败抛 CalDavError */
	testSubscription: (url: string) => Promise<number>;
	addSubscription: (input: { preset: IcsPreset; url: string; name: string }) => Promise<IcsSubscriptionConfig | null>;
	hasSubscriptionUrl: (id: string) => boolean;
	setSubscriptionUrl: (id: string, url: string) => void;
	removeSubscription: (id: string) => Promise<void>;
	syncNow: () => Promise<SyncSummary>;
	lastSync: () => SyncSummary | undefined;
	sourceStatus: (id: string) => SourceStatus | undefined;
	syncing: () => boolean;
	/** 跨重画保留的页面状态（只在内存里） */
	state: ConnectState;
}

/** 新账号还没连上之前填的内容 */
export interface AccountDraft {
	preset: CalDavPreset;
	name: string;
	serverUrl: string;
	username: string;
	sourceLabel: string;
}

export interface ConnectState {
	/** 正在输入、还没保存的密码或链接；键是账号 / 订阅 id，新建的用添加页的 id（add-wecom、add-dida365…） */
	typed?: Record<string, string>;
	/** 每个子页面上一次操作的结果，原地显示 */
	result?: Record<string, { ok: boolean; text: string }>;
	busy?: Record<string, boolean>;
	/** 仅在连接期间保留当前控件。宿主重画子页时，结果和按钮状态跟到新的一行。 */
	connecting?: Record<string, ConnectionControls>;
	/** 只有实际打开的账号页可以保留输入。声明其他子页不算切换。 */
	accountForm?: { key: string; sameServer: () => boolean; clear: () => void };
	refreshSyncStatus?: () => void;
	/** 已有 iCloud 账号的新用户名在验证成功前只留在此页。 */
	usernames?: Record<string, string>;
	/** 点了一次「删除」、等第二次确认的账号或订阅 */
	confirm?: string;
	/** 添加页草稿只在当前服务商的子页重画时保留 */
	drafts?: Partial<Record<CalDavPreset, AccountDraft>>;
	subDrafts?: Partial<Record<IcsPreset, { name: string }>>;
}

/** 「添加日历」里每个入口的子页面 id：CalDAV 用 add-<服务商>；订阅用 add-dida365 和 add-ics（不和 add-custom 撞） */
export const addPageId = (preset: CalDavPreset) => `add-${preset}`;
export const addSubscriptionPageId = (preset: IcsPreset) => (preset === 'dida365' ? 'add-dida365' : 'add-ics');

/** 添加页的标题：其他日历服务在入口里叫「其他 CalDAV」，和 URL 订阅分开 */
export function addPageName(preset: CalDavPreset): string {
	return preset === 'custom' ? t('其他 CalDAV') : presetLabel(preset);
}

/** 账号密码不对时，按当前服务商说该去哪里核对 */
function authErrorText(preset: CalDavPreset): string {
	switch (preset) {
		case 'icloud': return t('登录失败。请核对邮箱或手机号（含区号），并使用 Apple 账户生成的 16 位 App 专用密码。请勿使用登录密码或锁屏密码。');
		case 'wecom': return t('账号或密码不对，请确认在企业微信「日程 → 同步至其他日历」里复制了最新生成的密码');
		case 'feishu': return t('账号或密码不对，请确认使用的是飞书日历 CalDAV 专用用户名和密码');
		case 'dingtalk': return t('账号或密码不对，请确认使用的是钉钉日历 CalDAV 专用用户名和密码');
		default: return t('账号或密码不对，请检查用户名和密码');
	}
}

/** 错误代码 → 用户能懂的一句话（认证失败按服务商给提示） */
export function syncErrorText(code: SyncErrorCode | undefined, preset: CalDavPreset = 'custom'): string {
	switch (code) {
		case 'auth': return authErrorText(preset);
		case 'unreachable': return preset === 'icloud' ? t('无法连接 iCloud，请检查网络后重试') : t('连不上服务器，请检查网络和服务器地址');
		case 'not-caldav': return t('这个地址不是日历服务器，请检查服务器地址');
		case 'not-found': return t('找不到这个日历，请重新连接');
		case 'conflict': return t('有日程刚在别处改过，下次同步会再试');
		case 'guard': return t('没有读到本地日程，为防误删，这次没有删除手机日历里的日程');
		case 'insecure-url': return t('只支持 https:// 开头的地址');
		case 'no-password': return t('还没有保存密码');
		default: return t('日历服务器暂时不可用，请过一会儿再试');
	}
}

/** 列表右侧的短状态：出错时只说是什么问题，细节进子页面看 */
function shortError(code: SyncErrorCode): string {
	switch (code) {
		case 'auth': return t('账号或密码不对');
		case 'no-password': return t('还没有保存密码');
		case 'unreachable': return t('连不上服务器');
		default: return t('同步出错');
	}
}

function whenText(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '';
	const day = ymd(d);
	return day === todayYmd() ? hhmm(d) : `${monthDay(day)} ${hhmm(d)}`;
}

/** 「同步状态」那一行的说明 */
export function syncStatusText(last: SyncSummary | undefined, syncing: boolean, pushOn: boolean, preset: CalDavPreset = 'custom'): string {
	if (syncing) return t('同步中…');
	if (!last) return t('还没有同步过');
	if (last.skipped === 'no-password') return t('还没有保存密码');
	const time = whenText(last.at);
	if (!last.ok) return t('上次同步 {time}：{error}', { time, error: syncErrorText(last.errors[0]?.code, preset) });
	const sent = last.created + last.updated + last.deleted;
	return pushOn ? t('上次同步 {time}：取回 {a} 条，推送 {b} 条', { time, a: last.pulled, b: sent })
		: t('上次同步 {time}：取回 {a} 条', { time, a: last.pulled });
}

/** 账号在列表和推送下拉里的名字：自定义名，没有就用服务商名 */
export function accountName(account: Pick<CalDavAccountConfig, 'name' | 'preset'>): string {
	return account.name.trim() || presetLabel(account.preset);
}

/** 账号列表右侧的状态：未连接 / 出了什么错 / 已选几个日历、取回几条 */
export function accountStatus(account: CalDavAccountConfig, status: SourceStatus | undefined): { text: string; warn: boolean } {
	if (status?.lastError) return { text: shortError(status.lastError), warn: true };
	if (!account.calendars.length) return { text: t('未连接'), warn: false };
	const n = account.calendars.filter((c) => c.enabled).length;
	if (!status) return { text: t('已选 {n} 个日历', { n }), warn: false };
	return { text: t('已选 {n} 个日历 · {m} 条', { n, m: status.pulled }), warn: false };
}

/** 连接成功后合并这个账号的日历列表：保留已选的和自选的颜色；第一次连接默认全选。推送目标在这个账号下消失或变只读，就回到不推送。 */
export function mergeDiscovered(s: CalDavSettings, accountId: string, found: readonly CalendarInfo[]): CalDavSettings {
	const account = s.accounts.find((a) => a.id === accountId);
	if (!account) return s;
	const old = new Map(account.calendars.map((c) => [c.url, c]));
	const firstTime = !account.calendars.length;
	const calendars: CalDavCalendarConfig[] = found.map((c) => {
		const prev = old.get(c.url);
		const color: ColorKey = prev?.color ?? colorFromHex(c.color ?? '') ?? EXTERNAL_DEFAULT_COLOR;
		return { url: c.url, name: c.name, enabled: firstTime ? true : !!prev?.enabled, color, ...(c.readOnly ? { readOnly: true } : {}) };
	});
	const accounts = s.accounts.map((a) => (a.id === accountId ? { ...a, calendars } : a));
	const target = s.pushAccountId === accountId ? calendars.find((c) => c.url === s.pushCalendarUrl) : undefined;
	const pushGone = s.pushAccountId === accountId && (!target || target.readOnly);
	return { ...s, accounts, ...(pushGone ? { pushEnabled: false, pushAccountId: '', pushCalendarUrl: '' } : {}) };
}

export function errorCode(e: unknown): CalDavErrorCode {
	return e instanceof CalDavError ? e.code : 'unreachable';
}

/** 子页面原地显示的那一句结果 */
export function showResult(host: ConnectHost, key: string, setting: Setting, ok: boolean, text: string): void {
	(host.state.result ??= {})[key] = { ok, text };
	setting.descEl.setAttribute('role', ok ? 'status' : 'alert');
	setting.setDesc(text);
}

/** 8 色色点：点开是选槽浮层（不带自定义取色）；颜色名做无障碍标签 */
export function colorDot(setting: Setting, color: () => ColorKey, onPick: (color: ColorKey) => void): void {
	setting.settingEl.addClass('lp-cal-row');
	const dot = setting.controlEl.createEl('button');
	dot.type = 'button';
	dot.className = `lp-cat-dot-btn lp-pc-${color()}`;
	dot.setAttribute('aria-label', t(colorLabel(color())));
	dot.setAttribute('aria-haspopup', 'dialog');
	dot.setAttribute('aria-expanded', 'false');
	dot.title = t(colorLabel(color()));
	dot.addEventListener('click', (e) => {
		e.stopPropagation?.();
		openSlotPicker(dot, { color: color() }, (pick) => { if ('color' in pick) onPick(pick.color); }, false);
	});
}

/** 「删除」按钮：第一次点变成「确认删除」，第二次才删（Apple HIG：破坏性操作要确认，按钮说清结果） */
export function deleteRow(host: ConnectHost, id: string, label: string, warning: string, remove: () => Promise<void>): SettingGroupItem {
	return { name: label, render: (setting) => {
		const armed = host.state.confirm === id;
		if (armed) setting.setDesc(warning);
		setting.addButton((button) => {
			button.setButtonText(armed ? t('确认删除') : t('删除')).setDestructive();
			button.onClick(async () => {
				if (host.state.confirm !== id) {
					host.state.confirm = id;
					host.update();
					return;
				}
				host.state.confirm = undefined;
				button.setDisabled(true);
				await remove();
				host.back();
				host.update();
			});
		});
	} };
}

interface AccountFields {
	key: string;
	get: () => AccountDraft;
	patch: (next: Partial<AccountDraft>, redraw?: boolean) => void;
	/** 连接那一行没有新结果时显示的话：这个账号上次同步的错误 */
	status?: () => string;
	/** 从「添加日历」的某一家点进来：服务商已定，只显示那一家的指引，不给下拉 */
	adding?: boolean;
}

/** 账号身份（服务商 + 地址 + 用户名）变没变：变了，旧密码就不能再用 */
function identityChanged(before: Pick<AccountDraft, 'preset' | 'serverUrl' | 'username'>, next: Partial<AccountDraft>): boolean {
	return (next.preset !== undefined && next.preset !== before.preset)
		|| (next.serverUrl !== undefined && next.serverUrl !== before.serverUrl)
		|| (next.username !== undefined && next.username !== before.username);
}

/** 用通过认证的用户名同时保存账号和本机密码。保存失败时保留草稿，重试不会重复添加。 */
async function saveConnection(host: ConnectHost, f: AccountFields, found: CalendarDiscovery, password: string): Promise<CalDavAccountConfig | undefined> {
	const before = { ...host.settings() };
	const previous = before.accounts.find((a) => a.id === f.key);
	const next = { ...before, accounts: [...before.accounts] };
	let account: CalDavAccountConfig;
	if (f.adding) {
		const draft = f.get();
		account = addAccount(next, { ...draft, username: found.username });
		if (draft.sourceLabel) account.sourceLabel = draft.sourceLabel;
	} else {
		if (!previous) throw new CalDavError('not-found');
		account = { ...previous, username: found.username };
		next.accounts[next.accounts.indexOf(previous)] = account;
	}
	const changed = previous && caldavAccountId(previous) !== caldavAccountId(account);
	const oldPassword = previous && !changed && host.getPassword(previous);
	const saved = mergeDiscovered(next, account.id, found.calendars);
	try {
		host.setPassword(account, password);
		Object.assign(host.settings(), saved);
		await host.save({ refresh: false });
	} catch (e) {
		Object.assign(host.settings(), before);
		if (oldPassword) host.setPassword(account, oldPassword);
		else host.forgetPassword(account);
		throw e;
	}
	return changed ? previous : undefined;
}

interface ConnectionControls {
	row: Setting;
	setBusy: (busy: boolean) => void;
	finish: (found: CalendarDiscovery) => void;
}

/** 只刷新同步状态。用户可能已进入另一个子页，不能在同步完成时重画设置。 */
async function syncConnectedAccount(host: ConnectHost): Promise<void> {
	try { await host.syncNow(); } catch { /* 同步错误由状态行显示 */ }
	host.state.refreshSyncStatus?.();
}

/** 点击和回车共用一条提交路径。失败只改本行，避免 update 重建原生子页面。 */
async function connectAccount(host: ConnectHost, f: AccountFields, stored: () => string | null, active: ConnectionControls): Promise<void> {
	const { key } = f;
	const { state } = host;
	const connecting = state.connecting ??= {};
	if (connecting[key]) return;
	const cur = { ...f.get() };
	const icloud = cur.preset === 'icloud';
	const onPage = () => active.row.settingEl.isConnected !== false && connecting[key] === active;
	const current = () => onPage() && !identityChanged(cur, f.get());
	const fail = (text: string) => showResult(host, key, active.row, false, text);
	if (cur.preset === 'custom' && !cur.serverUrl.trim()) return fail(t('请填写服务器地址'));
	if (icloud && !icloudUsernames(cur.username).length) return fail(t('请输入有效的邮箱或手机号'));
	if (!cur.username.trim()) return fail(t('请先填写账号和密码'));
	const password = state.typed?.[key]?.trim() || stored() || '';
	if (icloud && password.replace(/[-\s]/g, '').length < 16) return fail(t('请输入 16 位 App 专用密码'));
	if (!password) return fail(t('请输入密码'));

	connecting[key] = active;
	active.setBusy(true);
	active.row.setDesc('');
	if (state.result) delete state.result[key];
	let found: CalendarDiscovery;
	let previous: CalDavAccountConfig | undefined;
	let saved = false;
	try {
		try {
			found = await host.discover({ ...cur, id: key, enabled: true, calendars: [] }, password);
		} catch (e) {
			if (!current()) return;
			if (e instanceof CalDavError && e.status === 429) return fail(t('请求过于频繁，请过一会儿再试'));
			const code = errorCode(e);
			if (icloud && (code === 'not-caldav' || code === 'server')) return fail(t('无法读取 iCloud 日历，请重试'));
			return fail(syncErrorText(code, cur.preset));
		}
		// 不用过期的结果覆盖新身份，也不关掉用户后来打开的页面。
		if (!current()) return;
		if (icloud && !found.calendars.length) return fail(t('没有找到日历，请先在 iCloud 中创建日历'));
		previous = await saveConnection(host, f, found, password);
		saved = true;
	} catch {
		if (onPage()) fail(t('无法保存日历账号，请重试'));
		return;
	} finally {
		if (!saved && connecting[key] === active) {
			delete connecting[key];
			active.setBusy(false);
		}
	}

	// 此时设置和新凭据均已落盘。先清空并封住原添加表单，再单独处理返回、刷新与同步。
	const visible = onPage();
	if (connecting[key] === active) active.finish(found);
	if (previous) {
		try { host.forgetPassword(previous); } catch { /* 旧键与当前身份隔离，不能撤销新凭据。 */ }
	}
	if (visible) {
		if (f.adding) {
			try { host.back(); } catch { /* 仍尝试刷新列表，原表单已禁用。 */ }
		}
		try { host.update(); } catch { /* 保留原行的成功状态。 */ }
	}
	void syncConnectedAccount(host).catch(() => { /* 同步状态行可能已被宿主替换。 */ });
	try { await host.refreshSettings?.(); } catch { /* 写入已成功，索引会在下一轮刷新时重试。 */ }
}

/** 账号的几项：服务商、名称、服务器地址（只有其他日历服务）、账号、密码、来源标签、连接按钮。已有账号和新账号共用。
 *  新加 iCloud 时名称和来源标签是选填，排在必填项后面、连接按钮前面。 */
function accountRows(host: ConnectHost, f: AccountFields, stored: () => string | null): SettingGroupItem[] {
	const { state } = host;
	const { key } = f;
	const preset = f.get().preset;
	const icloud = preset === 'icloud';
	const optionalLast = f.adding && icloud;
	let connectButton: HTMLButtonElement | undefined;
	let usernameInput: HTMLInputElement | undefined;
	let passwordInput: HTMLInputElement | undefined;
	let serverInput: HTMLInputElement | undefined;
	let provider: HTMLSelectElement | undefined;
	const clearPassword = () => {
		if (state.typed) delete state.typed[key];
		if (passwordInput) {
			passwordInput.value = '';
			passwordInput.placeholder = '';
		}
	};
	const sameServer = () => {
		const now = f.get();
		return now.preset === preset && (preset !== 'custom' || now.serverUrl === serverInput?.value.trim());
	};
	const form = { key, sameServer, clear: () => {
		clearPassword();
		if (usernameInput) usernameInput.value = '';
		if (state.usernames) delete state.usernames[key];
		if (state.result) delete state.result[key];
		if (state.connecting) delete state.connecting[key];
		if (f.adding && state.drafts) delete state.drafts[preset];
	} };
	const submitOnEnter = (event: KeyboardEvent) => {
		if (event.key !== 'Enter' || event.isComposing) return;
		event.preventDefault();
		event.stopPropagation();
		if (!event.repeat && !connectButton?.disabled) connectButton?.click();
	};
	// 先清内存和控件，再改目标服务器。改回已保存的 iCloud 用户名时仍可使用原钥匙串。
	let connectRow: Setting | null = null;
	const reenter = t('服务器或账号改了，请重新输入密码');
	const patch = (next: Partial<AccountDraft>, redraw?: boolean) => {
		if (state.accountForm !== form) return;
		const before = f.get();
		const changed = identityChanged(before, next);
		const serverChanged = changed && (next.preset !== undefined || next.serverUrl !== undefined);
		const hadPassword = !!(state.typed?.[key] || passwordInput?.placeholder);
		if (serverChanged) {
			if (usernameInput) usernameInput.value = '';
			if (state.usernames) delete state.usernames[key];
			if (next.preset) {
				form.clear();
				delete state.accountForm;
			}
			next.username = '';
		}
		if (changed) clearPassword();
		f.patch(next, redraw);
		if (!changed || !connectRow) return;
		if (stored()) {
			if (passwordInput) passwordInput.placeholder = '••••••••';
			if (state.result) delete state.result[key];
			connectRow.setDesc('');
		} else if (hadPassword) {
			showResult(host, key, connectRow, false, reenter);
		}
	};
	const name: SettingGroupItem = { name: optionalLast ? t('名称（选填）') : t('名称'), render: (setting) => {
		setting.addText((text) => text.setPlaceholder(presetLabel(f.get().preset)).setValue(f.get().name)
			.onChange((v) => patch({ name: v.trim() })));
	} };
	const label: SettingGroupItem = { name: optionalLast ? t('来源标签（选填）') : t('来源标签'), desc: t('显示在每条日程旁'), render: (setting) => {
		setting.addText((text) => text.setPlaceholder(calendarSourceName(f.get().preset) ?? '').setValue(f.get().sourceLabel)
			.onChange((v) => patch({ sourceLabel: v.trim().slice(0, 12) })));
	} };
	return [
		{ name: t('服务商'), desc: presetHint(f.get().preset), render: (setting) => {
			const last = state.accountForm;
			if (last && (last.key !== key || !last.sameServer())) last.clear();
			state.accountForm = form;
			if (f.adding) {
				setting.controlEl.createSpan({ cls: 'lp-setting-value', text: presetLabel(f.get().preset) });
				return;
			}
			setting.addDropdown((dd) => {
				provider = dd.selectEl;
				for (const p of CALDAV_PRESETS) dd.addOption(p, presetLabel(p));
				dd.setValue(f.get().preset).onChange((v) => {
					if (!isCalDavPreset(v) || v === f.get().preset) return;
					const fixed = presetServer(v);
					// 内置服务商自动填地址；切回其他日历服务时，清掉内置的地址，留下用户自己填过的
					const own = CALDAV_PRESETS.some((p) => presetServer(p) === f.get().serverUrl) ? '' : f.get().serverUrl;
					patch({ preset: v, serverUrl: fixed ?? own }, true);
				});
			});
		} },
		...(optionalLast ? [] : [name]),
		{ name: t('服务器地址'), desc: t('只支持 https:// 开头的地址'), visible: () => f.get().preset === 'custom', render: (setting) => {
			setting.addText((text) => {
				serverInput = text.inputEl;
				text.setPlaceholder('https://dav.example.com').setValue(f.get().serverUrl).onChange((v) => {
					// 地址里带账号密码的不存，原地说
					if (hasUserInfo(v)) { form.clear(); setting.setDesc(t('服务器地址里不要带账号和密码')); return; }
					setting.setDesc(t('只支持 https:// 开头的地址'));
					patch({ serverUrl: v.trim() });
				});
			});
		} },
		{ name: icloud ? t('邮箱或手机号') : t('账号'), render: (setting) => {
			setting.addText((text) => {
				usernameInput = text.inputEl;
				usernameInput.type = 'text';
				usernameInput.autocapitalize = 'off';
				usernameInput.spellcheck = false;
				usernameInput.addEventListener('keydown', submitOnEnter);
				text.setPlaceholder(icloud ? t('name@icloud.com 或 +86 手机号') : '').setValue(f.get().username)
					.onChange((v) => patch({ username: v.trim() }));
			});
		} },
		{ name: icloud ? t('App 专用密码') : t('密码'),
			desc: icloud ? `${t('在 account.apple.com 的「登录和安全」中生成 16 位 App 专用密码')} ${t('只保存在这台设备上，不写进笔记库')}` : t('只保存在这台设备上，不写进笔记库'),
			render: (setting) => {
			setting.addText((text) => {
				const input = text.inputEl;
				input.type = 'password';
				input.autocomplete = 'off';
				input.addEventListener('keydown', submitOnEnter);
				passwordInput = input;
				text.setPlaceholder(stored() ? '••••••••' : '').setValue(state.typed?.[key] ?? '');
				text.onChange((v) => {
					if (state.accountForm !== form || !sameServer()) return;
					(state.typed ??= {})[key] = v;
					if (v && state.result?.[key]?.text === reenter) {
						delete state.result[key];
						connectRow?.setDesc('');
					}
				});
			});
		} },
		...(optionalLast ? [name, label] : [label]),
		{ name: t('连接'), desc: host.state.result?.[f.key]?.text ?? f.status?.() ?? '', render: (setting) => {
			connectRow = setting;
			setting.settingEl.addClass('lp-cal-connect');
			if (host.state.result?.[f.key]?.ok === false) setting.descEl.setAttribute('role', 'alert');
			setting.addButton((button) => {
				connectButton = button.buttonEl;
				connectButton.type = 'button';
				button.setCta();
				const setBusy = (busy: boolean) => {
					button.setDisabled(busy).setButtonText(busy ? t('正在连接…') : t('连接并获取日历'));
					if (usernameInput) usernameInput.readOnly = busy;
					if (passwordInput) passwordInput.readOnly = busy;
					if (serverInput) serverInput.readOnly = busy;
					if (provider) provider.disabled = busy;
				};
				const finish = (found: CalendarDiscovery) => {
					form.clear();
					const text = t('找到 {n} 个日历', { n: found.calendars.length });
					if (f.adding) {
						button.setButtonText(t('连接并获取日历'));
						setting.descEl.setAttribute('role', 'status');
						setting.setDesc(text);
					} else {
						setBusy(false);
						if (usernameInput) usernameInput.value = found.username;
						if (passwordInput) passwordInput.placeholder = '••••••••';
						showResult(host, key, setting, true, text);
					}
				};
				const controls = { row: setting, setBusy, finish };
				const pending = state.connecting?.[key];
				if (pending) Object.assign(pending, controls);
				setBusy(!!pending);
				button.onClick((event) => {
					event?.preventDefault();
					event?.stopPropagation();
					if (state.accountForm !== form || button.buttonEl.disabled) return;
					if (!sameServer()) { form.clear(); return; }
					return connectAccount(host, f, stored, controls);
				});
			});
		} },
	];
}

/** 已有账号的子页面：账号 → 日历 → 删除 */
export function accountPage(host: ConnectHost, account: CalDavAccountConfig): SettingDefinitionItem {
	const s = host.settings;
	const id = account.id;
	const acc = () => s().accounts.find((a) => a.id === id) ?? account;
	const save = async (redraw = false) => { await host.save(); if (redraw) host.update(); };
	const fields: AccountFields = {
		key: id,
		get: () => ({ ...acc(), username: host.state.usernames?.[id] ?? acc().username, sourceLabel: acc().sourceLabel ?? '' }),
		patch: (next, redraw) => {
			if (acc().preset === 'icloud' && next.preset === undefined && next.username !== undefined) {
				(host.state.usernames ??= {})[id] = next.username;
				return;
			}
			const { sourceLabel, ...rest } = next;
			// 身份变了：旧身份下的密码当场清掉，绝不拿去连新服务器
			if (identityChanged(acc(), rest)) host.forgetPassword({ ...acc() });
			Object.assign(acc(), rest);
			if (sourceLabel !== undefined) {
				if (sourceLabel) acc().sourceLabel = sourceLabel;
				else delete acc().sourceLabel;
			}
			void save(redraw);
		},
		status: () => {
			const error = host.sourceStatus(id)?.lastError;
			return error ? syncErrorText(error, acc().preset) : '';
		},
	};
	const stored = () => fields.get().username === acc().username ? host.getPassword(acc()) : null;
	const setCalendar = (url: string, next: Partial<CalDavCalendarConfig>) => {
		acc().calendars = acc().calendars.map((c) => (c.url === url ? { ...c, ...next } : c));
		return host.save();
	};
	const calendarRows: SettingGroupItem[] = account.calendars.map((cal) => ({
		name: cal.name, render: (setting: Setting) => {
			const cur = () => acc().calendars.find((c) => c.url === cal.url);
			colorDot(setting, () => cur()?.color ?? EXTERNAL_DEFAULT_COLOR, (color) => { void setCalendar(cal.url, { color }).then(() => host.update()); });
			setting.addToggle((toggle) => toggle.setValue(!!cur()?.enabled).onChange((v) => void setCalendar(cal.url, { enabled: v })));
		},
	}));
	const status = () => accountStatus(acc(), host.sourceStatus(id));
	return {
		type: 'page',
		id,
		name: accountName(account),
		desc: [account.sourceLabel ?? calendarSourceName(account.preset), account.username].filter(Boolean).join(' · '),
		displayValue: () => status().text,
		status: () => (status().warn ? 'warning' : null),
		items: [
			{ type: 'group', cls: account.preset === 'icloud' ? 'lp-icloud-account' : undefined, items: accountRows(host, fields, stored) },
			{ type: 'group', heading: t('日历'), visible: () => acc().calendars.length > 0, items: calendarRows },
			{ type: 'group', items: [deleteRow(host, id, t('删除此账号'), t('本机保存的密码会一起清除'), () => host.removeAccount(id))] },
		],
	} as SettingDefinitionItem;
}

/** 「添加日历」里某一家的子页面：服务商已选好；填好、连上以后才真正加进设置，然后回到列表 */
export function addAccountPage(host: ConnectHost, preset: CalDavPreset): SettingDefinitionItem {
	const key = addPageId(preset);
	const draft = () => host.state.drafts?.[preset] ?? { preset, name: '', serverUrl: presetServer(preset) ?? '', username: '', sourceLabel: '' };
	const fields: AccountFields = {
		key,
		get: draft,
		patch: (next) => { (host.state.drafts ??= {})[preset] = { ...draft(), ...next }; },
		adding: true,
	};
	return {
		type: 'page',
		id: key,
		name: addPageName(preset),
		items: [{ type: 'group', cls: preset === 'icloud' ? 'lp-icloud-account' : undefined, items: accountRows(host, fields, () => null) }],
	} as SettingDefinitionItem;
}
