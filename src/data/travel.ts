// 旅行笔记的读写：只用元数据缓存定位、cachedRead 取正文；写回经 Writer，一次操作一条撤销。
import { TFile, TFolder, type App } from 'obsidian';
import { addDays } from '../domain/dates';
import { spanTag, withSpanTag, withoutSpanTag } from '../domain/spans';
import { recordId, type StickerItem } from '../domain/stickers';
import { appendDayText, newTripNote, parseTrip, sameTrip, scalarText, travelEnabled, tripKey, type Trip, type TripDay, type TripImage, type TripSlot } from '../domain/travel';
import { getLang, storageDefaults, t } from '../i18n';
import type LexDaysPlugin from '../main';
import { LineChangedError, type Tx } from './writer';
import { showToast } from './toast';
import { noteProperties } from './noteTags';

/** 找旅行笔记只需要库、设置和是否在示例期间（Actions 里也能调） */
export interface TravelHost { app: App; settings: Pick<LexDaysPlugin['settings'], 'travelFolder'> & { travelEnabled?: boolean }; index?: { sandboxed: boolean } }

export function travelFolder(plugin: TravelHost): string {
	return (plugin.settings.travelFolder || storageDefaults(getLang()).travelFolder).trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/** 这个路径在不在旅行文件夹里（改了要刷新视图、清缓存） */
export function inTravelFolder(plugin: TravelHost, path: string): boolean {
	return travelEnabled(plugin.settings) && isTravelPath(plugin, path);
}

/** 仅比较已知路径，不查库。功能关闭时索引据此跳过不含待办等内容的普通笔记。 */
export function isTravelPath(plugin: TravelHost, path: string): boolean {
	const folder = travelFolder(plugin);
	return !!folder && (path === folder || path.startsWith(folder + '/'));
}

/** 旅行文件夹（含子文件夹）里的笔记；新手引导的示例期间不列真实笔记 */
export function tripFiles(plugin: TravelHost): TFile[] {
	if (!travelEnabled(plugin.settings) || plugin.index?.sandboxed) return [];
	const root = plugin.app.vault.getAbstractFileByPath(travelFolder(plugin));
	const out: TFile[] = [];
	const walk = (f: unknown) => {
		if (f instanceof TFile && f.extension === 'md') out.push(f);
		else if (f instanceof TFolder) f.children.forEach(walk);
	};
	if (root instanceof TFolder) walk(root);
	return out;
}

const fmOf = (app: App, f: TFile): Record<string, unknown> | undefined => app.metadataCache.getFileCache(f)?.frontmatter;
const nameOf = (f: TFile) => f.basename.replace(/^\d{4}-\d{2}\s+/, '');

/** 期间关联的那篇旅行笔记（只读属性，给菜单和期间条上的图标用） */
export function tripForSpan(plugin: TravelHost, spanName: string): TFile | null {
	for (const f of tripFiles(plugin)) if (tripMatches(fmOf(plugin.app, f), f, spanName)) return f;
	return null;
}

/** 属性里的期间（去掉双链括号） */
function periodOf(fm: Record<string, unknown> | undefined): string {
	return scalarText(fm?.[tripKey(fm, 'period')]).replace(/^\[\[|\]\]$/g, '').trim();
}
function tripMatches(fm: Record<string, unknown> | undefined, f: TFile, spanName: string): boolean {
	return sameTrip({ period: periodOf(fm), name: nameOf(f) }, spanName);
}

/** 期间改名（或改分类）时，在同一事务里把关联旅行笔记的「期间」属性改成新名字，一次撤销一起还原。
 *  写之前再核对一次属性仍指向旧期间，不是就整组作废。 */
export async function renameTripPeriod(host: TravelHost, oldName: string, nextName: string) {
	for (const f of tripFiles(host)) {
		// 写入前选好旅行。缓存未就绪时只补读缺失的候选，不能当成「没有关联」。
		const cache = host.app.metadataCache.getFileCache(f);
		const props = cache ? cache.frontmatter : noteProperties(await host.app.vault.cachedRead(f));
		if (!tripMatches(props, f, oldName)) continue;
		if (!periodOf(props)) return;
		return (tx: Tx) => tx.frontmatter(f, (fm) => {
			if (!periodOf(fm) || !tripMatches(fm, f, oldName)) throw new LineChangedError();
			fm[tripKey(fm, 'period')] = nextName;
		});
	}
	return;
}

/** 解析结果按插件实例缓存：插件重载就是新的一份，不跨生命周期残留 */
const caches = new WeakMap<object, Map<string, { file: TFile; mtime: number; trip: Trip }>>();
function cacheOf(plugin: LexDaysPlugin) {
	let cache = caches.get(plugin);
	if (!cache) { cache = new Map(); caches.set(plugin, cache); }
	return cache;
}
/** 笔记删了、改名了：丢掉旧路径的缓存（文件夹改名时连同里面的） */
export function forgetTrip(plugin: LexDaysPlugin, path: string): void {
	const cache = caches.get(plugin);
	if (!cache) return;
	for (const key of [...cache.keys()]) if (key === path || key.startsWith(path + '/')) cache.delete(key);
}
export function clearTrips(plugin: LexDaysPlugin): void { caches.delete(plugin); }

/** 全部旅行，按开始日期从早到晚 */
export async function loadTrips(plugin: LexDaysPlugin, missing?: string[]): Promise<Trip[]> {
	if (!travelEnabled(plugin.settings)) return [];
	const trips: Trip[] = [], cache = cacheOf(plugin), live = new Set<string>();
	for (const f of tripFiles(plugin)) {
		live.add(f.path);
		const path = f.path, mtime = f.stat.mtime;
		const hit = cache.get(path);
		if (hit?.file === f && hit.mtime === mtime) { trips.push(hit.trip); continue; }
		try {
			const meta = plugin.app.metadataCache.getFileCache(f);
			const trip = parseTrip(path, await plugin.app.vault.cachedRead(f), meta?.frontmatter, meta?.embeds ?? []);
			if (f.path !== path || plugin.app.vault.getAbstractFileByPath(path) !== f) continue;
			if (mtime === f.stat.mtime) cache.set(path, { file: f, mtime, trip });
			trips.push(trip);
		} catch (error) {
			if (!missing) throw error;
			missing.push(path);
			if (hit?.file === f) trips.push(hit.trip);
		}
	}
	for (const key of [...cache.keys()]) if (!live.has(key)) cache.delete(key);
	return trips.sort((a, b) => (a.start || '9999').localeCompare(b.start || '9999') || a.name.localeCompare(b.name));
}

export function resolvePhoto(plugin: LexDaysPlugin, link: string, from: string): string | undefined {
	return plugin.app.metadataCache.getFirstLinkpathDest(link, from)?.path;
}

/** 旅行里的一张图做成贴纸条目：复用贴纸的抠图和缓存 */
export interface TripPhoto { photoPath: string; label: string; day: number; date: string; source: 'trip' | 'daily'; item: StickerItem }
function stickerItem(plugin: LexDaysPlugin, date: string, notePath: string, photoPath: string, label: string, line: number): StickerItem {
	const st = plugin.settings.stickers, record = st.records[recordId(date, photoPath)] ?? st.records[photoPath];
	return { date, path: notePath, line, raw: '', link: photoPath, inPhotos: false, dedicated: false, prefix: '', label,
		id: recordId(date, photoPath), photoPath, selected: true, nameOffset: record?.nameOffset ?? 0, screenshot: !!record?.screenshot,
		edgeStyle: record?.edgeStyle ?? st.defaultEdgeStyle, size: record?.size };
}

/** 旅行笔记里的图 + 起止日期内日记里的图，按图片路径去重 */
export function tripPhotos(plugin: LexDaysPlugin, trip: Trip): TripPhoto[] {
	if (!travelEnabled(plugin.settings)) return [];
	const out: TripPhoto[] = [], seen = new Set<string>();
	const dayDate = (img: TripImage) => trip.days[img.day]?.date || trip.start || '1970-01-01';
	for (const img of trip.images) {
		const photoPath = resolvePhoto(plugin, img.link, trip.path);
		if (!photoPath || seen.has(photoPath)) continue;
		seen.add(photoPath);
		const date = dayDate(img);
		out.push({ photoPath, label: img.label, day: img.day, date, source: 'trip', item: stickerItem(plugin, date, trip.path, photoPath, img.label, img.line) });
	}
	if (trip.start) {
		for (let d = trip.start; d <= trip.end; d = addDays(d, 1)) {
			for (const ref of plugin.stickers?.diaryImagesOn(d) ?? []) {
				if (seen.has(ref.photoPath)) continue;
				seen.add(ref.photoPath);
				const day = trip.days.findIndex((x) => x.date === d);
				out.push({ photoPath: ref.photoPath, label: ref.label, day, date: d, source: 'daily', item: ref });
			}
		}
	}
	plugin.stickers?.allowExternal(out.filter((p) => p.source === 'trip').map((p) => p.item));
	return out;
}

/** 新建旅行：在旅行文件夹建「2026-05 名字.md」；关联期间时把完整期间名（带分类，如「旅行/东京行」）写进属性。
 *  name 是文件名用的干净名字。返回新笔记路径 */
export async function createTrip(plugin: LexDaysPlugin, opts: { name: string; start: string; end: string; period?: string }): Promise<string | null> {
	if (!travelEnabled(plugin.settings)) return null;
	const folder = travelFolder(plugin), base = `${opts.start.slice(0, 7)} ${opts.name.replace(/[\\/:*?"<>|#^[\]]/g, ' ').trim() || t('旅行')}`;
	let path = `${folder}/${base}.md`;
	for (let i = 2; plugin.app.vault.getAbstractFileByPath(path); i++) path = `${folder}/${base} ${i}.md`;
	const ok = await plugin.actions.writer.run(t('已新建旅行'), async (tx) => {
		if (opts.period && !plugin.index.canChangeSpan(opts.start === opts.end ? [opts.start] : [opts.start, opts.end])) {
			throw new LineChangedError(t('日记没读全，暂时无法修改整段期间'));
		}
		await tx.note(path, newTripNote({ start: opts.start, end: opts.end, period: opts.period, lang: getLang() }), { createOnly: true });
	});
	return ok ? path : null;
}

/** 已有旅行笔记关联到期间：写完整期间名（带分类前缀，好按分类取色），起止日期按期间更新 */
export function linkTrip(plugin: LexDaysPlugin, file: TFile, spanName: string, dates: string[]): Promise<boolean> {
	if (!travelEnabled(plugin.settings)) return Promise.resolve(false);
	return plugin.actions.writer.run(t('已关联旅行'), (tx) => {
		if (!plugin.index.canChangeSpan(dates)) throw new LineChangedError(t('日记没读全，暂时无法修改整段期间'));
		return tx.frontmatter(file, (fm) => {
			fm[tripKey(fm, 'period', getLang())] = spanName;
			if (dates.length) { fm[tripKey(fm, 'start', getLang())] = dates[0]; fm[tripKey(fm, 'end', getLang())] = dates[dates.length - 1]; }
		});
	});
}

function file(plugin: LexDaysPlugin, path: string): TFile {
	const f = plugin.app.vault.getAbstractFileByPath(path);
	if (!(f instanceof TFile)) throw new LineChangedError();
	return f;
}

/** 那几天日记里这个期间的完整标签（带分类时是「期间/分类/名字」） */
function spanTagOn(plugin: LexDaysPlugin, date: string, period: string): string | null {
	const prefix = plugin.settings.spanPrefix.toLowerCase(), want = period.toLowerCase().replace(/\s+/g, '-');
	for (const raw of plugin.index.dayInfo(date)?.tags ?? []) {
		const tag = raw.replace(/^#/, ''), low = tag.toLowerCase();
		if (!low.startsWith(prefix)) continue;
		const rest = low.slice(prefix.length);
		if (rest === want || rest.endsWith('/' + want)) return tag;
	}
	return null;
}

/** 改旅行的起止日期；关联了期间时，那几天日记里的期间标签跟着挪，算一次撤销 */
export function setTripDates(plugin: LexDaysPlugin, trip: Trip, start: string, end: string): Promise<boolean> {
	if (!travelEnabled(plugin.settings)) return Promise.resolve(false);
	if (end < start) [start, end] = [end, start];
	const before: string[] = [];
	if (trip.start) for (let d = trip.start; d <= trip.end; d = addDays(d, 1)) before.push(d);
	const after: string[] = [];
	for (let d = start; d <= end && after.length < 366; d = addDays(d, 1)) after.push(d);
	const allowed = () => !trip.period || ((!before.length || plugin.index.canChangeSpan(before)) && plugin.index.canChangeSpan(after));
	const unavailable = t('日记没读全，暂时无法修改整段期间');
	if (!allowed()) { showToast(unavailable); return Promise.resolve(false); }
	return plugin.actions.writer.run(t('已改好'), async (tx) => {
		if (!allowed()) throw new LineChangedError(unavailable);
		const tag = trip.period ? before.map((d) => spanTagOn(plugin, d, trip.period)).find(Boolean) ?? spanTag(plugin.settings.spanPrefix, trip.period) : null;
		await tx.frontmatter(file(plugin, trip.path), (fm) => {
			if (!allowed()) throw new LineChangedError(unavailable);
			fm[tripKey(fm, 'start', getLang())] = start;
			fm[tripKey(fm, 'end', getLang())] = end;
		});
		if (!tag) return;
		for (const d of before) {
			if (after.includes(d)) continue;
			if (!allowed()) throw new LineChangedError(unavailable);
			const path = plugin.index.dailyPath(d);
			if (!path) continue;
			await tx.frontmatter(file(plugin, path), (fm) => { const next = withoutSpanTag(fm['tags'], tag); if (next !== fm['tags']) fm['tags'] = next; });
		}
		for (const d of after) {
			if (!allowed()) throw new LineChangedError(unavailable);
			if (before.includes(d) && spanTagOn(plugin, d, trip.period)) continue;
			const f = await tx.daily(d);
			await tx.frontmatter(f, (fm) => { const next = withSpanTag(fm['tags'], tag); if (next !== fm['tags']) fm['tags'] = next; });
		}
	});
}

/** 在某一天的游记末尾补一句；那天的小标题行变了就不写（抛 LineChangedError） */
export function appendTripDay(plugin: LexDaysPlugin, trip: Trip, day: TripDay, text: string): Promise<boolean> {
	if (!travelEnabled(plugin.settings)) return Promise.resolve(false);
	return plugin.actions.writer.run(t('已添加'), (tx) => tx.modify(file(plugin, trip.path), (c) => appendDayText(c, day, text)));
}

/** 拼贴排版存进插件设置，带撤销 */
export function saveTripLayout(plugin: LexDaysPlugin, tripPath: string, slots: Record<string, TripSlot> | null): Promise<boolean> {
	if (!travelEnabled(plugin.settings)) return Promise.resolve(false);
	const before = plugin.settings.travelLayouts, after = { ...before };
	if (slots && Object.keys(slots).length) after[tripPath] = slots;
	else delete after[tripPath];
	const apply = async (v: typeof before) => { plugin.settings.travelLayouts = v; await plugin.saveSettings(); };
	return plugin.actions.writer.run(t('已保存排版'), (tx) => tx.effect({
		apply: () => apply(after), unchanged: () => plugin.settings.travelLayouts === after, revert: () => apply(before),
	}));
}
