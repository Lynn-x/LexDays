// 日记存储的唯一入口：独立配置，或跟随已启用的 Obsidian 核心日记。
import { type App, moment as hostMoment, normalizePath, TFile, TFolder } from 'obsidian';
import type { FolderLayout, LexDaysSettings } from '../settings/defaults';
import { getLang, storageDefaults } from '../i18n';
import { addDays, isoWeek, weekStart } from '../domain/dates';

// Keep the host date API narrow even when a review environment lacks Moment's declarations.
interface NoteMoment { format(pattern: string): string; isValid(): boolean }
const moment = hostMoment as unknown as (input?: string, format?: string, strict?: boolean) => NoteMoment;

export interface DailyNoteSettings {
	folder: string;
	format: string;
	template: string;
}

export interface DailyStorageSettings extends DailyNoteSettings {
	folderLayout: FolderLayout;
	monthFolderFormat: string;
	/** The original folder still determines where to look for old flat notes and reviews. */
	originalFolder: string;
	readFolders: string[];
}

interface InternalPlugins {
	internalPlugins?: {
		getPluginById?: (id: string) => { enabled?: boolean; instance?: { options?: unknown } } | null;
	};
	plugins?: { getPlugin?: (id: string) => { settings?: Record<string, unknown> } | null };
}

/** null 表示核心日记未启用；保留启用时用户明确设置的根目录。 */
export function coreDailyNoteSettings(app: App): DailyNoteSettings | null {
	const plugin = (app as unknown as InternalPlugins).internalPlugins?.getPluginById?.('daily-notes');
	if (!plugin?.instance || plugin.enabled === false) return null;
	return normalizeSettings(plugin.instance.options ?? {});
}

/** 升级前旧版本即使核心插件关闭也读取其配置；只在迁移时快照旧路径，避免搬走旧数据。 */
export function legacyDailyNoteSettings(app: App): DailyNoteSettings {
	return normalizeSettings((app as unknown as InternalPlugins).internalPlugins?.getPluginById?.('daily-notes')?.instance?.options ?? {});
}

function normalizeSettings(value: unknown): DailyNoteSettings {
	const opts = value && typeof value === 'object' ? value as Record<string, unknown> : {};
	return {
		folder: normalizeFolder(typeof opts.folder === 'string' ? opts.folder : ''),
		format: typeof opts.format === 'string' && opts.format.trim() ? opts.format.trim() : 'YYYY-MM-DD',
		template: typeof opts.template === 'string' ? opts.template.trim() : '',
	};
}

export function dailyNoteSettings(app: App, settings: LexDaysSettings): DailyStorageSettings {
	const core = settings.dailyMode === 'core' ? coreDailyNoteSettings(app) : null;
	const daily = core ?? normalizeSettings({ folder: settings.dailyFolder, format: settings.dailyFormat, template: settings.dailyTemplate });
	const folder = settings.folderLayout === 'shared' ? settings.sharedFolder : daily.folder;
	return {
		...daily, folder, originalFolder: daily.folder,
		folderLayout: settings.folderLayout, monthFolderFormat: settings.monthFolderFormat,
		readFolders: [...new Set([folder, daily.folder, ...settings.previousSharedFolders])],
	};
}

export type PeriodicNoteKind = 'weekly' | 'monthly';

/** 嵌套共用日记根目录；平铺保留手填目录 → 生效日记目录 → 语言默认目录的旧回退。 */
export function periodicNoteSettings(kind: PeriodicNoteKind, settings: LexDaysSettings, daily: DailyNoteSettings): Pick<DailyNoteSettings, 'folder' | 'format'> {
	return {
		folder: settings.folderLayout !== 'flat' ? normalizeFolder(daily.folder)
			: normalizeFolder(settings[`${kind}Folder`]) || normalizeFolder(daily.folder) || storageDefaults(getLang())[`${kind}Folder`],
		format: settings[`${kind}Format`],
	};
}

/** 仅首次安装时导入周记默认值；运行时索引、写回不调用此函数。 */
export function weeklyNoteDefaults(app: App): { folder: string; format: string } | null {
	const plugins = (app as unknown as InternalPlugins).plugins;
	const pn = plugins?.getPlugin?.('periodic-notes')?.settings as { weekly?: { folder?: string; format?: string; enabled?: boolean } } | undefined;
	if (pn?.weekly?.enabled) return { folder: normalizeFolder(pn.weekly.folder ?? ''), format: pn.weekly.format || 'gggg-[W]ww' };
	const cal = plugins?.getPlugin?.('calendar')?.settings as { weeklyNoteFolder?: string; weeklyNoteFormat?: string } | undefined;
	if (cal?.weeklyNoteFolder) return { folder: normalizeFolder(cal.weeklyNoteFolder), format: cal.weeklyNoteFormat || 'gggg-[W]ww' };
	return null;
}

export function normalizeFolder(f: string): string {
	const p = normalizePath(f.trim());
	return p === '/' || p === '.' ? '' : p;
}

export function notePath(folder: string, format: string, date: string): string {
	const name = moment(date, 'YYYY-MM-DD').format(format);
	return normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`);
}

/** ISO 周归属于周四所在月份，与用户选择的视图周起始日无关。只计算路径，不创建目录。 */
function nestedFolder(folder: string, monthFormat: string, date: string, monthly = false): string {
	const thursday = addDays(weekStart(date, 1), 3);
	const month = moment(monthly ? date : thursday, 'YYYY-MM-DD').format(monthFormat);
	const { year, week } = isoWeek(date);
	return normalizePath([folder, month, monthly ? '' : `${year}-W${String(week).padStart(2, '0')}`].filter(Boolean).join('/'));
}

/** New files use the first path. Lookups also try known layouts in previously used folders. */
function storagePaths(date: string, daily: DailyStorageSettings, flat: string, format: string, monthly = false): string[] {
	const nested = (folder: string, month: string) => notePath(nestedFolder(folder, month, date, monthly), format, date);
	const paths = new Set([daily.folderLayout === 'flat' ? flat : nested(daily.folder, daily.monthFolderFormat), flat]);
	for (const folder of daily.readFolders) {
		for (const month of new Set([daily.monthFolderFormat, 'YYYY年MM月', 'YYYY-MM'])) paths.add(nested(folder, month));
	}
	return [...paths];
}

export function dailyNotePaths(date: string, s: DailyStorageSettings): string[] {
	return storagePaths(date, s, notePath(s.originalFolder, s.format, date), s.format);
}

export function periodicNotePaths(kind: PeriodicNoteKind, date: string, settings: LexDaysSettings, daily: DailyStorageSettings): string[] {
	const flat = periodicNoteSettings(kind, { ...settings, folderLayout: 'flat' }, { ...daily, folder: daily.originalFolder });
	return storagePaths(date, daily, notePath(flat.folder, flat.format, date), flat.format, kind === 'monthly');
}

/** 历史日记只接受与日期一致的年/月目录；项目、会议、备份目录不认。新建规则仍由 dailyNotePaths 决定。 */
export function dailyDateOf(path: string, s: DailyNoteSettings & Partial<DailyStorageSettings>): string | null {
	if (!path.endsWith('.md')) return null;
	for (const folder of s.readFolders ?? [s.folder]) {
		if (folder && !path.startsWith(folder + '/')) continue;
		const date = dateInFolder(path, folder, s);
		if (date) return date;
	}
	return null;
}

function dateInFolder(path: string, folder: string, s: DailyNoteSettings & Partial<DailyStorageSettings>): string | null {
	let rel = path.slice(0, -3);
	if (folder) rel = rel.slice(folder.length + 1);
	const m = moment(rel, s.format, true);
	if (m.isValid()) return m.format('YYYY-MM-DD');
	const nested = moment(rel.split('/').slice(-s.format.split('/').length).join('/'), s.format, true);
	if (nested.isValid()) {
		const date = nested.format('YYYY-MM-DD');
		if (['YYYY年MM月', 'YYYY-MM', s.monthFolderFormat].some((format) =>
			format && notePath(nestedFolder(folder, format, date), s.format, date) === path)) return date;
	}
	const parts = rel.split('/');
	const basename = parts.pop()!;
	for (const format of [s.format.includes('/') ? '' : s.format, 'YYYY-MM-DD', 'YYYY.MM.DD'].filter(Boolean)) {
		const day = moment(basename, format, true);
		if (!day.isValid() || day.format(format) !== basename) continue;
		const allowed = new Set(['YYYY', 'YYYY年', 'MM', 'M', 'MM月', 'YYYY-MM', 'YYYY.MM', 'YYYY年MM月'].map((f) => day.format(f)));
		if (parts.every((p) => allowed.has(p))) return day.format('YYYY-MM-DD');
	}
	return null;
}

/** 日记与周月记共用日期、时间和标题。周月记另支持 ISO 周数、月份和年份。 */
export function applyTemplate(text: string, date: string, title: string, periodic = false): string {
	const m = moment(date, 'YYYY-MM-DD');
	const now = moment();
	const values: Record<string, string> = { title };
	if (periodic) Object.assign(values, { week: m.format('WW'), month: m.format('MM'), year: m.format('YYYY') });
	return text.replace(/{{\s*(?:(date|time)(?:\s*:\s*([^{}]+?))?|(title|week|month|year))\s*}}/gi,
		(token, clock: string | undefined, format: string | undefined, name: string | undefined) => {
			if (name) return values[name.toLowerCase()] ?? token;
			return clock?.toLowerCase() === 'time' ? now.format(format ?? 'HH:mm') : m.format(format ?? 'YYYY-MM-DD');
		});
}

export async function readTemplate(app: App, templatePath: string): Promise<string | null> {
	const path = templatePath.trim();
	if (!path) return null;
	const p = normalizePath(/\.md$/i.test(path) ? path : path + '.md');
	const f = app.vault.getAbstractFileByPath(p);
	return f instanceof TFile ? app.vault.cachedRead(f) : null;
}

export async function ensureFolder(app: App, path: string): Promise<void> {
	const dir = path.split('/').slice(0, -1).join('/');
	if (!dir) return;
	const existing = app.vault.getAbstractFileByPath(dir);
	if (existing instanceof TFolder) return;
	await app.vault.createFolder(dir);
}
