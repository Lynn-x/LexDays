import { cleanStickers, type StickerSettings } from '../domain/stickers';
import { cleanTravelLayouts, type TravelLayouts } from '../domain/travel';
export type { StickerSettings, StickerEdgeStyle, StickerDiaryMode } from '../domain/stickers';
// 设置的类型和默认值（data.json 只放设置，数据存储调研交接第 4 条）。
// 外观三项默认全开，和界面稿一致；中缝折痕默认关（11-26 用户：「为什么没有这个效果的」，附图 主题-7-英文界面）。
import { cleanCategories, defaultCategories, type Category } from '../domain/category';
import { colorFromHex, colorKey, type ColorKey } from '../domain/colors';
import { hasUserInfo, isCalDavPreset, type CalDavPreset } from '../data/caldav/client';
import { caldavAccountId } from '../data/caldav/credentials';
import { stableHash } from '../domain/ics';
import { folderDefaults, storageDefaults, type Lang } from '../i18n';
import { TOUR_VERSION } from '../tour/steps';
import { sharedFolderSettings, sharedHabitFolder } from './sharedFolders';

export type ColorPaletteId = 'theme' | 'watercolor' | 'chinese' | 'mist';

export function cleanColorPalette(value: unknown): ColorPaletteId {
	return value === 'watercolor' || value === 'chinese' || value === 'mist' ? value : 'theme';
}

/** 时间轴日程块的样式：荧光笔（默认）、彩墨框、格纹便签（Item 154） */
export type ScheduleStyle = 'highlighter' | 'frame' | 'sticky';
export const SCHEDULE_STYLES: readonly ScheduleStyle[] = ['highlighter', 'frame', 'sticky'];

export function cleanScheduleStyle(value: unknown): ScheduleStyle {
	return value === 'frame' || value === 'sticky' ? value : 'highlighter';
}

/** 书影音总览的书架外观（Item 189 V5）：半透硫酸纸插袋（默认）、水彩雾面亚克力、纸色细搁条、立体亚克力陈列架。只换皮肤，不换交互 */
export type MediaShelfStyle = 'vellum' | 'frosted' | 'rail' | 'acrylic';
export const MEDIA_SHELF_STYLES: readonly MediaShelfStyle[] = ['vellum', 'frosted', 'rail', 'acrylic'];

export function cleanMediaShelfStyle(value: unknown): MediaShelfStyle {
	return value === 'frosted' || value === 'rail' || value === 'acrylic' ? value : 'vellum';
}

/** Todo 周/月双栏左栏占比（%）：拖动中间分割线调整（Item 156）。钳在 32–76，两栏按钮都不被挤掉。 */
export const TODO_SPLIT = { default: 62, min: 32, max: 76 } as const;

export function cleanTodoSplit(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return TODO_SPLIT.default;
	return Math.round(Math.min(TODO_SPLIT.max, Math.max(TODO_SPLIT.min, value)) * 10) / 10;
}

/**
 * 外部日历同步（Item 157 / 167）。data.json 里只存开关、服务器地址、用户名、日历和订阅的元数据；
 * 密码和订阅链接（链接里常带私密令牌）只在本机钥匙串，绝不进 data.json。
 */
export interface CalDavCalendarConfig {
	url: string;
	name: string;
	/** 勾选了才拉取显示 */
	enabled: boolean;
	/** 8 色色槽，跟随主题变色；不存服务器给的色值 */
	color: ColorKey;
	/** 只读日历不能当推送目标 */
	readOnly?: boolean;
}
export interface CalDavAccountConfig {
	/** 稳定唯一：acc-<8 位十六进制>；钥匙串里的密码按它存 */
	id: string;
	/** 自定义显示名；空着时界面按服务商显示 */
	name: string;
	preset: CalDavPreset;
	/** 只有 custom 用；内置服务商固定走 PRESET_SERVERS */
	serverUrl: string;
	username: string;
	enabled: boolean;
	/** 上次连接找到的全部日历（含没勾选的） */
	calendars: CalDavCalendarConfig[];
	/** 来源胶囊的短标签；空着时按服务商（企微 / 飞书 / 钉钉 / iCloud / 日历） */
	sourceLabel?: string;
}
export type IcsPreset = 'dida365' | 'custom';
export const ICS_PRESETS: readonly IcsPreset[] = ['dida365', 'custom'];
/** 只读日历订阅。链接不在这里：按 id 存在本机钥匙串。 */
export interface IcsSubscriptionConfig {
	/** 稳定唯一：sub-<8 位十六进制> */
	id: string;
	preset: IcsPreset;
	name: string;
	/** 来源胶囊的短标签；空着时按类型（滴答 / 订阅） */
	sourceLabel?: string;
	color: ColorKey;
	enabled: boolean;
}
export interface CalDavSettings {
	/** 总开关：关着时不发任何网络请求 */
	enabled: boolean;
	accounts: CalDavAccountConfig[];
	subscriptions: IcsSubscriptionConfig[];
	/** 推送只有一个目标（哪个账号的哪个日历），多账号也不会重复推送 */
	pushEnabled: boolean;
	pushAccountId: string;
	pushCalendarUrl: string;
	/** 推送今天往后多少天的日程 */
	pushHorizonDays: number;
	syncIntervalMin: number;
	syncWindowPastDays: number;
	syncWindowFutureDays: number;
}
export const CALDAV_INTERVAL = { default: 15, min: 5, max: 1440 } as const;
export const CALDAV_WINDOW = { past: 30, future: 90, max: 365 } as const;
export const EXTERNAL_DEFAULT_COLOR: ColorKey = 'blue';

const ACCOUNT_ID = /^acc-[0-9a-f]{8,16}$/;
const SUBSCRIPTION_ID = /^sub-[0-9a-f]{8,16}$/;

/** 新账号 / 新订阅的 id：前缀 + 8 位随机十六进制 */
export function newSourceId(prefix: 'acc' | 'sub'): string {
	const bytes = new Uint8Array(4);
	crypto.getRandomValues(bytes);
	return `${prefix}-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function isIcsPreset(v: unknown): v is IcsPreset {
	return ICS_PRESETS.includes(v as IcsPreset);
}

const textOf = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
const objOf = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {});
const intIn = (x: unknown, def: number, min: number, max: number) =>
	Math.min(max, Math.max(min, typeof x === 'number' && Number.isFinite(x) ? Math.round(x) : def));
const label = (x: unknown) => { const v = textOf(x).slice(0, 12); return v ? { sourceLabel: v } : {}; };

function cleanCalendars(raw: unknown): CalDavCalendarConfig[] {
	const seen = new Set<string>();
	return (Array.isArray(raw) ? raw as unknown[] : []).flatMap((c) => {
		const o = objOf(c);
		const url = textOf(o.url);
		if (!url || seen.has(url)) return [];
		seen.add(url);
		const color = colorKey(o.color) ?? colorFromHex(textOf(o.color)) ?? EXTERNAL_DEFAULT_COLOR;
		return [{ url, name: textOf(o.name) || url, enabled: o.enabled !== false, color, ...(o.readOnly === true ? { readOnly: true } : {}) }];
	});
}

/** 旧版（1.3 之前）单账号：discovered 是全部日历，calendars 是勾选了的 → 新版一个账号、日历带 enabled */
function legacyAccount(v: Record<string, unknown>): CalDavAccountConfig {
	const preset = isCalDavPreset(v.preset) ? v.preset : 'icloud';
	const serverUrl = hasUserInfo(textOf(v.serverUrl)) ? '' : textOf(v.serverUrl);
	const username = textOf(v.username);
	const chosen = cleanCalendars(v.calendars);
	const found = cleanCalendars(v.discovered);
	const chosenUrls = new Set(chosen.map((c) => c.url));
	const calendars = [
		...found.map((c) => ({ ...c, enabled: chosenUrls.has(c.url), color: chosen.find((x) => x.url === c.url)?.color ?? c.color })),
		...chosen.filter((c) => !found.some((f) => f.url === c.url)),
	];
	// id 由旧账号身份算出来，几台设备各自迁移得到同一个 id
	return { id: `acc-${caldavAccountId({ preset, serverUrl, username }).slice(0, 8)}`, name: '', preset, serverUrl, username, enabled: true, calendars };
}

function cleanAccounts(raw: unknown): CalDavAccountConfig[] {
	const seen = new Set<string>();
	return (Array.isArray(raw) ? raw as unknown[] : []).flatMap((a, i) => {
		const o = objOf(a);
		const preset = isCalDavPreset(o.preset) ? o.preset : 'icloud';
		// 地址里带账号密码的不留（不让凭据躺在 data.json 里）
		const serverUrl = hasUserInfo(textOf(o.serverUrl)) ? '' : textOf(o.serverUrl);
		const username = textOf(o.username);
		let id = textOf(o.id).toLowerCase();
		if (!ACCOUNT_ID.test(id) || seen.has(id)) id = `acc-${stableHash(`${preset}|${serverUrl}|${username}|${i}`).slice(0, 8)}`;
		if (seen.has(id)) return [];
		seen.add(id);
		return [{ id, name: textOf(o.name), preset, serverUrl, username, enabled: o.enabled !== false, calendars: cleanCalendars(o.calendars), ...label(o.sourceLabel) }];
	});
}

/** 只留元数据：混进来的 url、token、password 一律丢掉 */
function cleanSubscriptions(raw: unknown): IcsSubscriptionConfig[] {
	const seen = new Set<string>();
	return (Array.isArray(raw) ? raw as unknown[] : []).flatMap((s) => {
		const o = objOf(s);
		const id = textOf(o.id).toLowerCase();
		if (!SUBSCRIPTION_ID.test(id) || seen.has(id)) return [];
		seen.add(id);
		const preset = isIcsPreset(o.preset) ? o.preset : 'custom';
		const color = colorKey(o.color) ?? EXTERNAL_DEFAULT_COLOR;
		return [{ id, preset, name: textOf(o.name), ...label(o.sourceLabel), color, enabled: o.enabled !== false }];
	});
}

/** 只留认识的键（旧 data.json 没有这一项时补默认；混进来的 password、订阅链接之类一律丢掉）；旧版单账号无损迁移成 accounts[0]。 */
export function cleanCalDav(value: unknown): CalDavSettings {
	const v = objOf(value);
	const legacy = !Array.isArray(v.accounts) && (!!textOf(v.username) || (Array.isArray(v.calendars) && v.calendars.length > 0)
		|| (Array.isArray(v.discovered) && v.discovered.length > 0));
	const accounts = legacy ? [legacyAccount(v)] : cleanAccounts(v.accounts);
	const pushCalendarUrl = textOf(v.pushCalendarUrl);
	let pushAccountId = textOf(v.pushAccountId).toLowerCase();
	if (!accounts.some((a) => a.id === pushAccountId)) {
		// 旧版只有一个账号；新版没写清楚的，按哪个账号有这个日历来认
		pushAccountId = accounts.find((a) => a.calendars.some((c) => c.url === pushCalendarUrl))?.id ?? (legacy ? accounts[0]!.id : '');
	}
	const pushOk = !!pushAccountId && !!pushCalendarUrl;
	return {
		enabled: v.enabled === true,
		accounts,
		subscriptions: cleanSubscriptions(v.subscriptions),
		pushEnabled: v.pushEnabled === true,
		pushAccountId: pushOk ? pushAccountId : '',
		pushCalendarUrl: pushOk ? pushCalendarUrl : '',
		pushHorizonDays: intIn(v.pushHorizonDays, CALDAV_WINDOW.future, 1, CALDAV_WINDOW.max),
		// 0 是手动：只在打开 Obsidian 时取一次，其余点「立即同步」
		syncIntervalMin: v.syncIntervalMin === 0 ? 0 : intIn(v.syncIntervalMin ?? v.intervalMinutes, CALDAV_INTERVAL.default, CALDAV_INTERVAL.min, CALDAV_INTERVAL.max),
		syncWindowPastDays: intIn(v.syncWindowPastDays, CALDAV_WINDOW.past, 0, CALDAV_WINDOW.max),
		syncWindowFutureDays: intIn(v.syncWindowFutureDays, CALDAV_WINDOW.future, 1, CALDAV_WINDOW.max),
	};
}

export type ScriptFont = 'mrs' | 'herr' | 'corinthia' | 'greatvibes' | 'local';
export type BlockKey = 'todo' | 'habit' | 'notes' | 'inbox' | 'stickers';
export type FolderLayout = 'nested' | 'flat' | 'shared';
/** 项目页可关的模块：总览从上到下七个，详情三个。一张清单同时管类型、默认值和清洗，加开关只加一个词。 */
export const PROJECT_WIDGET_KEYS = [
	'overviewFigures', 'overviewTrend', 'overviewShare', 'overviewMilestones', 'overviewSchedules', 'cardNextTask', 'cardSparkline',
	'heatmap', 'trend', 'milestoneTrack',
] as const;
export type ProjectWidgetKey = typeof PROJECT_WIDGET_KEYS[number];
export type ProjectWidgets = Record<ProjectWidgetKey, boolean>;

/** 没存过或存坏了的开关一律按开：旧 data.json 里没有的新键自动补上，不用迁移。 */
export function cleanProjectWidgets(value: unknown): ProjectWidgets {
	const saved = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
	return Object.fromEntries(PROJECT_WIDGET_KEYS.map((k) => [k, typeof saved[k] === 'boolean' ? saved[k] : true])) as ProjectWidgets;
}

export interface LexDaysSettings extends ReturnType<typeof sharedFolderSettings> {
	/** 设置的版本号，升级时迁移旧值用 */
	version: number;
	tourSeen: number;
	/** 旧安装的值只保留兼容；显示语言始终跟随 Obsidian。 */
	language: 'auto' | 'zh' | 'en';
	openOnStartup: boolean;
	/** null：按语言默认（中文开、英文关） */
	showLunar: boolean | null;
	weekStart: 0 | 1;
	stickers: StickerSettings;
	blocks: Record<BlockKey, boolean>;
	inboxExclude: string[];
	inboxExcludeCustomized: boolean;
	inboxHidden: string[];
	dailyMode: 'core' | 'independent';
	folderLayout: FolderLayout;
	/** 首装语言决定月目录名，之后不跟随界面语言变化。 */
	monthFolderFormat: string;
	dailyFolder: string;
	dailyFormat: string;
	dailyTemplate: string;
	dailyNoteTags: string;
	weeklyNoteTags: string;
	monthlyNoteTags: string;
	projectNoteTags: string;
	habitNoteTags: string;
	recurringFile: string;
	tasksHeading: string;
	notesHeading: string;
	summaryHeading: string;
	summaryAliases: string;
	fullCalendarFolder: string;
	/** 日记里跳过这些标题下的待办（LexVoice 写的会议概要） */
	skipHeadings: string[];
	weeklyFolder: string;
	weeklyFormat: string;
	weeklyTemplate: string;
	focusHeading: string;
	weeklySummaryHeading: string;
	monthlyFolder: string;
	monthlyFormat: string;
	monthlyTemplate: string;
	goalsHeading: string;
	monthlySummaryHeading: string;
	/** 期间：日记属性 tags 里带这个前缀的标签，连着几天就在月历上连成一条 */
	spanPrefix: string;
	colorPalette: ColorPaletteId;
	scheduleStyle: ScheduleStyle;
	/** Todo 周/月双栏左栏占比（%），见 TODO_SPLIT */
	todoSplit: number;
	categories: Category[];
	/** 拖选新建期间时，分类色点后面跟不跟分类名称（默认只有色点） */
	showCategoryDotLabel: boolean;
	/** 日程写在日记哪个标题下 */
	scheduleHeading: string;
	/** 周视图：八格（纸质手账两页八格）或时间轴（写了钟点的画成色块） */
	weekStyle: 'grid' | 'timeline';
	/** 打开手账时先看 */
	defaultView: 'week' | 'month' | 'five';
	habitFolder: string;
	/** 项目目录，兼容平铺、同名文件夹与归档，目录外保留 type 项目识别。 */
	projectFolder: string;
	/** 只影响新建位置，开启后写入 名称/名称.md。 */
	createProjectFolder: boolean;
	projectWidgets: ProjectWidgets;
	/** 旅行笔记放在哪个文件夹 */
	travelFolder: string;
	/** 旅行拼贴的位置和大小：旅行笔记路径 → 图片路径 → 位置（不写进笔记正文） */
	travelLayouts: TravelLayouts;
	/** 左右两页中缝画一道淡折痕（11-26 用户：「把折痕换成可选项，这种也挺好的」，默认关） */
	fold: boolean;
	/** 侧栏「今天」、手账整体放大缩小，百分比（11-26 用户：「设置页里有滑块可以调节……整体放大或者缩小」） */
	sideZoom: number;
	mainZoom: number;
	weekendColor: boolean;
	accentRed: boolean;
	scriptWords: boolean;
	scriptFont: ScriptFont;
	localScriptFont: string;
	cnFont: string;
	/** 内容字体大小（%）：手写体字面普遍偏小，调大到和界面字看着一样大 */
	inkScale: number;
	/** 内容字体加粗：手写体只有一种细的字重，字周围描一圈同色的边加粗（11-27 用户：「字太小太细，没那么加粗」） */
	inkBold: boolean;
	numberFont: string;
	/** 「已过期」从哪天算起：装插件那天（不批量迁移旧待办） */
	overdueSince: string;
	/** 日期链接首次作为排期生效的日期，跨设备取较早值。 */
	linkOverdueSince: string;
	caldav: CalDavSettings;
	/** 书影音文件夹（含 书 / 影视 / 音乐 子文件夹）；带作品类别属性的笔记放哪都认 */
	mediaFolder: string;
	/** 周、月、年视图在读完那天显示作品封面 */
	mediaPosters: boolean;
	/** 书影音总览的书架外观 */
	mediaShelfStyle: MediaShelfStyle;
	/** 旅行手账总开关：关掉后书口签、期间上的入口和相关设置一起收起，笔记不动 */
	travelEnabled: boolean;
	/** 书影音手账总开关：关掉后书口签、封面章、《 补全和相关设置一起收起，也不扫库，笔记不动 */
	mediaEnabled: boolean;
}

export const SETTINGS_VERSION = 13;

export const DEFAULT_SETTINGS: LexDaysSettings = {
	...storageDefaults('zh'),
	...sharedFolderSettings({}, 'zh'),
	version: SETTINGS_VERSION,
	tourSeen: TOUR_VERSION,
	language: 'auto',
	openOnStartup: false,
	showLunar: null,
	weekStart: 1,
	blocks: { todo: true, habit: true, notes: true, inbox: true, stickers: true },
	inboxExclude: [storageDefaults('zh').habitFolder],
	inboxExcludeCustomized: false,
	inboxHidden: [],
	dailyMode: 'core',
	folderLayout: 'flat',
	monthFolderFormat: folderDefaults('zh').monthFolderFormat,
	dailyFormat: 'YYYY-MM-DD',
	dailyTemplate: '',
	dailyNoteTags: '',
	weeklyNoteTags: '',
	monthlyNoteTags: '',
	projectNoteTags: '',
	createProjectFolder: false,
	habitNoteTags: '',
	recurringFile: '',
	summaryAliases: '',
	fullCalendarFolder: '',
	skipHeadings: ['## 今日会议概要'],
	weeklyFolder: '',
	weeklyFormat: 'GGGG-[W]WW',
	weeklyTemplate: '',
	monthlyFolder: '',
	monthlyFormat: 'YYYY-MM',
	monthlyTemplate: '',
	colorPalette: 'theme',
	scheduleStyle: 'highlighter',
	todoSplit: TODO_SPLIT.default,
	categories: defaultCategories('zh'),
	showCategoryDotLabel: false,
	defaultView: 'week',
	weekStyle: 'grid',
	projectWidgets: cleanProjectWidgets(undefined),
	travelLayouts: {},
	fold: false,
	sideZoom: 100,
	mainZoom: 100,
	weekendColor: true,
	accentRed: true,
	scriptWords: true,
	scriptFont: 'mrs',
	localScriptFont: '',
	cnFont: '',
	inkScale: 100,
	inkBold: false,
	numberFont: '',
	overdueSince: '',
	linkOverdueSince: '',
	mediaPosters: true,
	mediaShelfStyle: 'vellum',
	travelEnabled: true,
	mediaEnabled: true,
	caldav: cleanCalDav(undefined),
	stickers: cleanStickers(undefined),
};

/** 只在 loadData() 为空时使用；升级仍用旧默认补缺，绝不翻译已有配置。 */
export function initialSettings(lang: Lang, coreEnabled: boolean): LexDaysSettings {
	const folders = folderDefaults(lang);
	return {
		...DEFAULT_SETTINGS, ...storageDefaults(lang), ...sharedFolderSettings({}, lang),
		folderLayout: 'nested', monthFolderFormat: folders.monthFolderFormat,
		weeklyFolder: folders.reviewFolder, monthlyFolder: folders.reviewFolder,
		tourSeen: 0,
		blocks: { ...DEFAULT_SETTINGS.blocks }, skipHeadings: [],
		projectWidgets: { ...DEFAULT_SETTINGS.projectWidgets },
		caldav: cleanCalDav(undefined),
		stickers: cleanStickers(undefined),
		categories: defaultCategories(lang),
		dailyMode: coreEnabled ? 'core' : 'independent',
		inboxExclude: defaultInboxExclude(storageDefaults(lang).habitFolder, ''), inboxHidden: [],
	};
}

export function defaultInboxExclude(habitFolder: string, dailyTemplate: string, layout?: ReturnType<typeof sharedFolderSettings> & { folderLayout: FolderLayout }): string[] {
	const parent = dailyTemplate.replace(/\\/g, '/').split('/').slice(0, -1).join('/');
	const sharedHabits = layout?.folderLayout === 'shared' && layout.habitsInSharedFolder ? sharedHabitFolder(layout) : '';
	return [...new Set([habitFolder, parent, sharedHabits].map((f) => f.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean))];
}

export const SCRIPT_FONTS: [ScriptFont, string][] = [
	['mrs', 'Mrs Saint Delafield'],
	['herr', 'Herr Von Muellerhoff'],
	['corinthia', 'Corinthia'],
	['greatvibes', 'Great Vibes'],
];

/** 旧版本存下的设置升级到当前版本 */
export function migrateSettings(saved: Record<string, unknown>, lang: Lang = 'zh'): Record<string, unknown> {
	const out = { ...saved };
	const v = typeof out.version === 'number' ? out.version : 1;
	for (const key of ['dailyNoteTags', 'weeklyNoteTags', 'monthlyNoteTags', 'projectNoteTags', 'habitNoteTags']) {
		if (typeof out[key] !== 'string') delete out[key];
	}
	if (v < 2) {
		// 第 1 版外观四项默认关，存进 data.json 的都是默认值、不是用户选的；去掉后用新的默认（全开）
		for (const k of ['paper', 'weekendColor', 'accentRed', 'scriptWords']) delete out[k];
	}
	// 第 3 版：「纸页」只剩中缝折痕，改名 fold、默认关；旧的 paper 是我们给的默认值，不沿用
	delete out.paper;
	// 第 4 版：去掉「晚上收尾」（11-27 用户：「晚上收尾那个模块，我要骂了，软件工程四十年」）；心情成了普通的一块
	delete out.eveningStart;
	delete out.wrappedUp;
	const blocks = out.blocks && typeof out.blocks === 'object' ? { ...out.blocks as Record<string, unknown> } : undefined;
	if (blocks) out.blocks = blocks;
	if (blocks && 'evening' in blocks) delete blocks.evening;
	// 第 5 版：心情挪到输入框右上角（11-27 用户），侧栏不再有单独一块
	if (blocks && 'mood' in blocks) delete blocks.mood;
	// 第 7 版：收集箱开关与排除项，明确保存的空数组保留。
	out.stickers = cleanStickers(out.stickers);
	out.blocks = { ...blocks, stickers: typeof blocks?.stickers === 'boolean' ? blocks.stickers : true, inbox: typeof blocks?.inbox === 'boolean' ? blocks.inbox : true };
	// 第 10 版：只留分类配置，清掉废弃的颜色表；显式清空的分类不恢复默认。
	for (const parts of [['color', 'Names'], ['tag', 'Colors'], ['span', 'Colors'], ['schedule', 'Colors']]) delete out[parts.join('')];
	out.categories = out.categories === undefined ? defaultCategories(out.language === 'zh' || out.language === 'en' ? out.language : lang) : cleanCategories(out.categories);
	out.colorPalette = cleanColorPalette(out.colorPalette);
	// 日程块样式：没有这一项或值不认识，按默认的荧光笔。
	out.scheduleStyle = cleanScheduleStyle(out.scheduleStyle);
	// 月视图照片样式已去掉，月格统一用贴纸；旧设置里存的值清掉。
	delete out.monthPhotoStyle;
	// Todo 双栏比例：没有这一项或值不对，按默认 62，越界的钳回范围内。
	out.todoSplit = cleanTodoSplit(out.todoSplit);
	out.openOnStartup = out.openOnStartup === true;
	// 色点后跟分类名称：旧设置没有这一项或值不是 true，一律按关（只有色点）。
	out.showCategoryDotLabel = out.showCategoryDotLabel === true;
	// 第 9 版：旧安装补缺视为看过；显式的 0（首装尚未回应）须跨设备保留。
	out.tourSeen = typeof out.tourSeen === 'number' && Number.isSafeInteger(out.tourSeen) && out.tourSeen >= 0 ? out.tourSeen : TOUR_VERSION;
	// 第 11 版：老用户零迁移，空缺或非法值保持平铺；显式选择嵌套的同步值保留。
	const folderLayout: FolderLayout = out.folderLayout === 'nested' || out.folderLayout === 'shared' ? out.folderLayout : 'flat';
	if (typeof out.monthFolderFormat !== 'string' || !out.monthFolderFormat.trim()) {
		out.monthFolderFormat = folderDefaults(out.language === 'zh' || out.language === 'en' ? out.language : lang).monthFolderFormat;
	}
	// 第 12 版：项目展示模块默认全开，显式关闭保留，非法值/缺项补齐，丢弃未知键。
	out.projectWidgets = cleanProjectWidgets(out.projectWidgets);
	if (typeof out.projectFolder !== 'string') delete out.projectFolder;
	if ('createProjectFolder' in out) out.createProjectFolder = out.createProjectFolder === true;
	// 旅行：文件夹空缺补默认，拼贴位置只留合法值。
	if (typeof out.travelFolder !== 'string' || !out.travelFolder.trim()) delete out.travelFolder;
	out.travelLayouts = cleanTravelLayouts(out.travelLayouts);
	// 书影音书架外观：没有这一项或值不认识，按默认的半透硫酸纸插袋。
	out.mediaShelfStyle = cleanMediaShelfStyle(out.mediaShelfStyle);
	// 功能模块默认开；只认布尔值，坏值删掉补默认。
	for (const key of ['travelEnabled', 'mediaEnabled'] as const) if (typeof out[key] !== 'boolean') delete out[key];
	// 外部日历：旧设置没有这一项就补默认（关）；只留认识的键。
	out.caldav = cleanCalDav(out.caldav);
	const layout = { ...sharedFolderSettings(out, out.language === 'zh' || out.language === 'en' ? out.language : lang), folderLayout };
	Object.assign(out, layout);
	for (const key of ['inboxExclude', 'inboxHidden'] as const) {
		out[key] = Array.isArray(out[key]) ? (out[key] as unknown[]).filter((v): v is string => typeof v === 'string')
			: key === 'inboxExclude' ? defaultInboxExclude(typeof out.habitFolder === 'string' ? out.habitFolder : DEFAULT_SETTINGS.habitFolder,
				typeof out.dailyTemplate === 'string' ? out.dailyTemplate : '', layout) : [];
	}
	out.version = SETTINGS_VERSION;
	return out;
}
