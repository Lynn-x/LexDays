// 外部日历同步引擎（Item 157 / 167）。
// 拉取：每个账号勾选的日历、每个日历订阅 → 内存里的只读事件，不写任何笔记；本插件推出去的 lexdays-* 事件不再显示第二遍。
// 账号之间、订阅之间互不牵连：一个失败只记在它自己名下，其余照常拉取和显示。
// 推送：LexDays 日程 → 用户指定的一个账号的一个日历；只增、改、删 lexdays-*.ics，用户自己的事件一个都不碰。
import type { App } from 'obsidian';
import { addDays } from '../../domain/dates';
import {
	icsContentHash, isLexDaysUid, lexDaysUid, looksLikeLexDaysUid, parseIcsEvents, serializeScheduleToIcs, zonedYmd,
	type IcsEvent, type LexDaysIcsEvent,
} from '../../domain/ics';
import type { ColorKey } from '../../domain/colors';
import type { CalDavAccountConfig, CalDavSettings, IcsSubscriptionConfig } from '../../settings/defaults';
import { CalDavError, isLexDaysHref, lexDaysHref, type CalDavClient, type CalDavErrorCode, type CalDavPreset } from './client';
import type { IcsSubscriptionClient } from './subscription';

/** 一个账号或订阅一次同步里最多容忍几个错误，到了就停手，网络抖动时不狂发请求 */
export const MAX_ERRORS_PER_RUN = 5;
/** 连续失败时自动同步的间隔翻倍，最多拉长到一天 */
const MAX_BACKOFF_MS = 24 * 3_600_000;

export type SyncErrorCode = CalDavErrorCode | 'guard' | 'no-password';

/** 外部日程的来源：CalDAV 账号按服务商；订阅里滴答清单是 dida365，其他 .ics 订阅是 ics */
export type ExternalSource = CalDavPreset | 'dida365' | 'ics';

export interface SyncError {
	code: SyncErrorCode;
	/** 出错的账号（acc-…）或订阅（sub-…） */
	source?: string;
	/** 出错的 CalDAV 日历地址；订阅不填（订阅链接是私密的） */
	calendar?: string;
}

export interface SyncSummary {
	at: string;
	ok: boolean;
	pulled: number;
	created: number;
	updated: number;
	deleted: number;
	errors: SyncError[];
	skipped?: 'disabled' | 'no-password';
}

/** 每个账号、每个订阅各自的上次同步结果 */
export interface SourceStatus {
	lastSync: string;
	ok: boolean;
	pulled: number;
	lastError?: SyncErrorCode;
}

export interface PushedRecord {
	href: string;
	etag?: string;
	/** 上次推上去的内容指纹 */
	hash: string;
	/** 这条日程覆盖的日期范围；只在窗口内的才会因为本地删掉而删远端 */
	from: string;
	to: string;
}

export interface CalDavSyncState {
	/** pushed 记录属于哪个目标日历；换了日历就从头记 */
	pushTarget: string;
	pushed: Record<string, PushedRecord>;
	lastSync?: SyncSummary;
	failures: number;
	sources: Record<string, SourceStatus>;
}

export interface SyncStateStore {
	load(): unknown;
	save(state: CalDavSyncState): void;
}

export type CalDavApi = Pick<CalDavClient, 'fetchEvents' | 'putEvent' | 'deleteEvent' | 'listLexDaysEventRefs'>;
export type IcsApi = Pick<IcsSubscriptionClient, 'fetchIcs'>;

export interface CalDavSyncDeps {
	client: CalDavApi;
	/** 拉订阅用；不给就不拉订阅 */
	ics?: IcsApi;
	settings: () => CalDavSettings;
	/** 账号的密码（本机钥匙串）；没有返回 null */
	password: (account: CalDavAccountConfig) => string | null;
	/** 订阅的链接（本机钥匙串）；没有返回 null */
	subscriptionUrl?: (subscription: IcsSubscriptionConfig) => string | null;
	/** 窗口内要推送的 LexDays 日程；索引还没建好时返回 null，这时不推送（免得把「还没读到」当成「全删了」） */
	snapshot: (range: { from: string; to: string }) => LexDaysIcsEvent[] | null;
	store: SyncStateStore;
	now?: () => Date;
	timeZone?: string;
	onChange?: () => void;
}

export interface CachedCalendar {
	/** 缓存里唯一：账号 id + 日历地址，或订阅 id */
	key: string;
	sourceId: string;
	source: ExternalSource;
	sourceLabel?: string;
	/** CalDAV 日历地址；订阅为空（链接不出钥匙串） */
	url: string;
	name: string;
	color?: ColorKey;
	events: IcsEvent[];
	fetchedAt?: string;
	error?: SyncErrorCode;
}

const STATE_KEY = 'lexdays-caldav-state';

/** 同步记录放本机（按库区分的 localStorage），不进 data.json，不随库同步。 */
export function localStateStore(app: App): SyncStateStore {
	return {
		load: () => app.loadLocalStorage(STATE_KEY) as unknown,
		save: (state) => app.saveLocalStorage(STATE_KEY, state),
	};
}

export function memoryStateStore(initial?: CalDavSyncState): SyncStateStore & { state?: CalDavSyncState } {
	const store: SyncStateStore & { state?: CalDavSyncState } = {
		state: initial,
		load: () => (store.state ? structuredClone(store.state) : null),
		save: (s) => { store.state = structuredClone(s); },
	};
	return store;
}

function cleanState(raw: unknown): CalDavSyncState {
	const v = raw && typeof raw === 'object' ? raw as Partial<CalDavSyncState> : {};
	const pushed: Record<string, PushedRecord> = {};
	if (v.pushed && typeof v.pushed === 'object') {
		for (const [uid, r] of Object.entries(v.pushed)) {
			if (isLexDaysUid(uid) && r && typeof r.href === 'string' && typeof r.hash === 'string') pushed[uid] = r;
		}
	}
	const sources: Record<string, SourceStatus> = {};
	if (v.sources && typeof v.sources === 'object') {
		for (const [id, st] of Object.entries(v.sources)) {
			if (st && typeof st.lastSync === 'string') sources[id] = st;
		}
	}
	return {
		pushTarget: typeof v.pushTarget === 'string' ? v.pushTarget : '',
		pushed,
		...(v.lastSync && typeof v.lastSync.at === 'string' ? { lastSync: v.lastSync } : {}),
		failures: typeof v.failures === 'number' && v.failures > 0 ? Math.floor(v.failures) : 0,
		sources,
	};
}

function codeOf(e: unknown): CalDavErrorCode {
	return e instanceof CalDavError ? e.code : 'server';
}

/** 一条推送日程覆盖的日期：重复的到 UNTIL，没写 UNTIL 就一直有效 */
function spanOf(ev: LexDaysIcsEvent): { from: string; to: string } {
	if (!ev.rrule) return { from: ev.date, to: ev.endDate && ev.endDate > ev.date ? ev.endDate : ev.date };
	const until = /UNTIL=(\d{4})(\d{2})(\d{2})/.exec(ev.rrule);
	return { from: ev.date, to: until ? `${until[1]}-${until[2]}-${until[3]}` : '9999-12-31' };
}

/** 写之前的最后一道关：地址的文件名和 UID 都得是本插件的格式，并且彼此对得上。 */
function ownsResource(href: string, uid: string): boolean {
	if (!isLexDaysUid(uid) || !isLexDaysHref(href)) return false;
	return href.replace(/\/+$/, '').split('/').pop() === `${uid.replace(/@.*$/, '')}.ics`;
}

export class CalDavSync {
	private cache = new Map<string, CachedCalendar>();
	private ranThisSession = false;
	private running: Promise<SyncSummary> | null = null;
	private state: CalDavSyncState;

	constructor(private deps: CalDavSyncDeps) {
		this.state = cleanState(deps.store.load());
	}

	get lastSync(): SyncSummary | undefined {
		return this.state.lastSync;
	}

	get syncing(): boolean {
		return !!this.running;
	}

	/** 某个账号或订阅上次同步的结果 */
	sourceStatus(id: string): SourceStatus | undefined {
		return this.state.sources[id];
	}

	/** 拉取到的日历：按账号、日历的先后，订阅排在后面 */
	calendars(): CachedCalendar[] {
		const s = this.deps.settings();
		return [
			...s.accounts.filter((a) => a.enabled).flatMap((a) => a.calendars.filter((c) => c.enabled).map((c) => calendarKey(a.id, c.url))),
			...s.subscriptions.filter((x) => x.enabled).map((x) => x.id),
		].flatMap((k) => this.cache.get(k) ?? []);
	}

	/** 和 [from, to] 相交的外部事件 */
	eventsBetween(from: string, to: string): { calendar: CachedCalendar; event: IcsEvent }[] {
		return this.calendars().flatMap((calendar) => calendar.events
			.filter((e) => e.date <= to && (e.endDate ?? e.date) >= from)
			.map((event) => ({ calendar, event })));
	}

	/** 立即同步；正在跑时返回同一个结果，不会并发跑两遍。 */
	syncNow(): Promise<SyncSummary> {
		if (!this.running) this.running = this.run().finally(() => { this.running = null; });
		return this.running;
	}

	/** 定时器调：开着、到点、不在退避期才跑。 */
	tick(): Promise<SyncSummary> | null {
		return this.deps.settings().enabled && this.due() ? this.syncNow() : null;
	}

	due(): boolean {
		const last = this.state.lastSync?.at;
		if (!last) return true;
		const base = this.deps.settings().syncIntervalMin * 60_000;
		// 手动：这次打开 Obsidian 还没取过才取（照 iOS「获取新数据 → 手动」：打开应用时取一次）
		if (!base) return !this.ranThisSession;
		const wait = Math.min(MAX_BACKOFF_MS, base * 2 ** Math.min(this.state.failures, 6));
		return this.now().getTime() - Date.parse(last) >= wait;
	}

	private now(): Date {
		return this.deps.now?.() ?? new Date();
	}

	private async run(): Promise<SyncSummary> {
		const s = this.deps.settings();
		const now = this.now();
		const summary: SyncSummary = { at: now.toISOString(), ok: false, pulled: 0, created: 0, updated: 0, deleted: 0, errors: [] };
		if (!s.enabled) return { ...summary, skipped: 'disabled' };
		const today = zonedYmd(now, this.deps.timeZone);
		const range = { from: addDays(today, -s.syncWindowPastDays), to: addDays(today, s.syncWindowFutureDays) };

		// 还没填用户名的账号（设置页刚建的空账号）不算，不报「没存密码」
		const accounts = s.accounts.filter((a) => a.enabled && a.username.trim());
		const subscriptions = this.deps.ics ? s.subscriptions.filter((x) => x.enabled) : [];
		const passwords = new Map(accounts.map((a) => [a.id, this.deps.password(a)]));
		const links = new Map(subscriptions.map((x) => [x.id, this.deps.subscriptionUrl?.(x) ?? null]));
		const ready = [...passwords.values(), ...links.values()].filter(Boolean).length;
		if (!ready && passwords.size + links.size > 0) return { ...summary, skipped: 'no-password' };

		this.prune(s);
		const authFailed = new Set<string>();
		for (const account of accounts) {
			const password = passwords.get(account.id);
			if (!password) { this.markSource(account.id, summary, 0, 'no-password'); continue; }
			const before = summary.pulled;
			const first = await this.pullAccount(account, password, range, summary);
			if (first === 'auth') authFailed.add(account.id);
			this.markSource(account.id, summary, summary.pulled - before, first);
		}
		for (const sub of subscriptions) {
			const before = summary.pulled;
			const error = await this.pullSubscription(sub, links.get(sub.id) ?? null, range, summary);
			this.markSource(sub.id, summary, summary.pulled - before, error);
		}

		const pushAccount = accounts.find((a) => a.id === s.pushAccountId);
		const pushPassword = pushAccount ? passwords.get(pushAccount.id) : null;
		const pushErrors = () => summary.errors.filter((e) => e.source === s.pushAccountId).length;
		if (s.pushEnabled && s.pushCalendarUrl && pushAccount && pushPassword && !authFailed.has(pushAccount.id) && pushErrors() < MAX_ERRORS_PER_RUN) {
			const pushRange = { from: range.from, to: addDays(today, s.pushHorizonDays) };
			await this.push(s.pushCalendarUrl, pushAccount, pushPassword, pushRange, now, summary);
		}
		summary.ok = summary.errors.length === 0;
		this.state.failures = summary.ok ? 0 : this.state.failures + 1;
		this.state.lastSync = summary;
		this.ranThisSession = true;
		this.deps.store.save(this.state);
		this.deps.onChange?.();
		return summary;
	}

	/** 设置里删掉、关掉的账号和订阅：缓存和状态都清掉 */
	private prune(s: CalDavSettings): void {
		const wanted = new Set([
			...s.accounts.filter((a) => a.enabled).flatMap((a) => a.calendars.filter((c) => c.enabled).map((c) => calendarKey(a.id, c.url))),
			...s.subscriptions.filter((x) => x.enabled).map((x) => x.id),
		]);
		for (const key of [...this.cache.keys()]) if (!wanted.has(key)) this.cache.delete(key);
		const ids = new Set([...s.accounts.map((a) => a.id), ...s.subscriptions.map((x) => x.id)]);
		for (const id of Object.keys(this.state.sources)) if (!ids.has(id)) delete this.state.sources[id];
	}

	private markSource(id: string, summary: SyncSummary, pulled: number, error: SyncErrorCode | undefined): void {
		if (error === 'no-password') summary.errors.push({ code: error, source: id });
		this.state.sources[id] = { lastSync: summary.at, ok: !error, pulled, ...(error ? { lastError: error } : {}) };
	}

	/** 拉一个账号勾选的日历；返回这个账号遇到的第一个错误（遇到认证失败就不再试它别的日历，别的账号不受影响） */
	private async pullAccount(account: CalDavAccountConfig, password: string, range: { from: string; to: string }, summary: SyncSummary): Promise<SyncErrorCode | undefined> {
		let first: SyncErrorCode | undefined;
		let count = 0;
		for (const cal of account.calendars.filter((c) => c.enabled)) {
			const key = calendarKey(account.id, cal.url);
			const meta = {
				key, sourceId: account.id, source: account.preset as ExternalSource, url: cal.url, name: cal.name, color: cal.color,
				...(account.sourceLabel ? { sourceLabel: account.sourceLabel } : {}),
			};
			try {
				const remote = await this.deps.client.fetchEvents(account, password, cal.url, range);
				const events = remote.flatMap((r) => this.parse(r.ics, range));
				this.cache.set(key, { ...meta, events, fetchedAt: summary.at });
				summary.pulled += events.length;
			} catch (e) {
				const code = codeOf(e);
				first ??= code;
				summary.errors.push({ code, source: account.id, calendar: cal.url });
				// 拉取失败时保留上次的结果，界面不会突然变空
				this.cache.set(key, { ...meta, events: this.cache.get(key)?.events ?? [], error: code });
				if (code === 'auth' || ++count >= MAX_ERRORS_PER_RUN) break;
			}
		}
		return first;
	}

	private async pullSubscription(sub: IcsSubscriptionConfig, url: string | null, range: { from: string; to: string }, summary: SyncSummary): Promise<SyncErrorCode | undefined> {
		if (!url || !this.deps.ics) return 'no-password';
		const meta = {
			key: sub.id, sourceId: sub.id, source: (sub.preset === 'dida365' ? 'dida365' : 'ics') as ExternalSource, url: '',
			name: sub.name, color: sub.color, ...(sub.sourceLabel ? { sourceLabel: sub.sourceLabel } : {}),
		};
		try {
			const text = await this.deps.ics.fetchIcs(url);
			const events = this.parse(text, range);
			this.cache.set(sub.id, { ...meta, events, fetchedAt: summary.at });
			summary.pulled += events.length;
			return undefined;
		} catch (e) {
			const code = codeOf(e);
			summary.errors.push({ code, source: sub.id });
			this.cache.set(sub.id, { ...meta, events: this.cache.get(sub.id)?.events ?? [], error: code });
			return code;
		}
	}

	private parse(ics: string, range: { from: string; to: string }): IcsEvent[] {
		try {
			return parseIcsEvents(ics, range, { timeZone: this.deps.timeZone }).filter((e) => !looksLikeLexDaysUid(e.uid));
		} catch {
			return [];
		}
	}

	private async push(target: string, account: CalDavAccountConfig, password: string, range: { from: string; to: string }, now: Date, summary: SyncSummary): Promise<void> {
		const desired = this.deps.snapshot(range);
		if (!desired) return;
		if (this.state.pushTarget !== target) this.state = { ...this.state, pushTarget: target, pushed: {} };
		const source = account.id;
		const fail = (e: unknown) => {
			summary.errors.push({ code: codeOf(e), source, calendar: target });
			return summary.errors.filter((x) => x.source === source).length >= MAX_ERRORS_PER_RUN;
		};
		let refs;
		try {
			refs = await this.deps.client.listLexDaysEventRefs(account, password, target);
		} catch (e) {
			fail(e);
			return;
		}
		const remote = new Map(refs.filter((r) => ownsResource(r.href, r.uid)).map((r) => [r.uid, r]));
		const pushed = { ...this.state.pushed };
		const wanted = new Set<string>();
		let stop = false;

		for (const ev of desired) {
			const uid = lexDaysUid(ev.identity);
			if (wanted.has(uid)) continue;
			wanted.add(uid);
			const ics = serializeScheduleToIcs([ev], { now, timeZone: this.deps.timeZone });
			const hash = icsContentHash(ics);
			const span = spanOf(ev);
			const base = pushed[uid];
			const r = remote.get(uid);
			if (r && base && base.hash === hash) {
				pushed[uid] = { ...base, href: r.href, ...(r.etag ? { etag: r.etag } : {}), ...span };
				continue;
			}
			const href = r?.href ?? lexDaysHref(target, uid);
			if (!ownsResource(href, uid)) { summary.errors.push({ code: 'guard', source, calendar: target }); continue; }
			try {
				const res = await this.deps.client.putEvent(account, password, href, ics, r?.etag);
				pushed[uid] = { href, ...(res.etag ? { etag: res.etag } : {}), hash, ...span };
				if (r) summary.updated++; else summary.created++;
			} catch (e) {
				if (fail(e)) { stop = true; break; }
			}
		}

		const deletions: [string, NonNullable<ReturnType<typeof remote.get>>][] = [];
		for (const [uid, base] of Object.entries(pushed)) {
			if (wanted.has(uid)) continue;
			const r = remote.get(uid);
			if (!r) { delete pushed[uid]; continue; }
			// 窗口外的不算「本地删掉了」，留着不动
			if (base.from <= range.to && base.to >= range.from) deletions.push([uid, r]);
		}
		// 本地一条日程都没有、却要删远端：多半是日记位置设错或还没读到，先不删
		if (!stop && deletions.length && !desired.length) summary.errors.push({ code: 'guard', source, calendar: target });
		else if (!stop) {
			for (const [uid, r] of deletions) {
				if (!ownsResource(r.href, uid)) { summary.errors.push({ code: 'guard', source, calendar: target }); continue; }
				try {
					await this.deps.client.deleteEvent(account, password, r.href, r.etag);
					delete pushed[uid];
					summary.deleted++;
				} catch (e) {
					if (fail(e)) break;
				}
			}
		}
		this.state.pushed = pushed;
	}
}

/** 缓存键：同一个日历地址挂在两个账号下也分得开 */
function calendarKey(accountId: string, url: string): string {
	return `${accountId}|${url}`;
}
