// 设置页的每一组（Obsidian 1.13 起的声明式设置：只交清单，Obsidian 用自己的样式画，还能被设置搜索搜到）。
// 顺序照官方准则：常规的放最上面、不加标题；其余分组（完整度与架构.md 第五节）。
// 只放已经做了的项；P2、P3 的项等功能做了再加（docs/BACKLOG.md）。
import { setIcon, type App, type SettingDefinitionItem, type SettingGroupItem, type TFile } from 'obsidian';
import { displayCategoryName, getLang, recurringFileNames, showLunarDates, storageDefaults, t } from '../i18n';
import { coreDailyNoteSettings, dailyNotePaths, dailyNoteSettings } from '../data/dailyNotes';
import { todayYmd } from '../domain/dates';
import { cleanSharedFolder, DEFAULT_SHARED_FOLDER, sharedHabitFolder } from './sharedFolders';
import { SCRIPT_FONTS, type ColorPaletteId, type LexDaysSettings } from './defaults';
import { FontSuggest } from './fontSuggest';
import { CHROMATIC_COLORS, COLORS, colorLabel, type ColorKey } from '../domain/colors';
import { cleanCategories, noteTagError } from '../domain/category';
import type LexDaysPlugin from '../main';
import { FullCalendarImporter } from '../data/importers/fullCalendar';
import { FullCalendarImportModal } from '../views/FullCalendarImportModal';
import { showToast } from '../data/toast';

/** 设置页读写值（给自己画控件的项用） */
export interface SettingIO {
	app: App;
	get: (key: string) => unknown;
	set: (key: string, value: unknown) => Promise<void>;
}

/** 字体输入框：能手填，点开有本机字体的下拉（11-27 用户：「字体为什么不做成可以下拉选择的」） */
function fontItem(io: SettingIO, name: string, desc: string, key: string, placeholder: string, visible?: () => boolean): SettingGroupItem {
	return {
		name, desc, visible,
		render: (setting) => {
			setting.addText((text) => {
				const v = io.get(key);
				text.setPlaceholder(placeholder).setValue(typeof v === 'string' ? v : '');
				text.onChange((v) => void io.set(key, v));
				new FontSuggest(io.app, text.inputEl, (v) => void io.set(key, v));
			});
		},
	};
}

const notEmpty = (v: string) => (v.trim() ? undefined : t('不能为空'));

function noteTagsItem(name: string, key: keyof LexDaysSettings): SettingGroupItem {
	return { name, desc: t('多个标签用逗号分隔，写入新笔记开头的属性里。'), control: { type: 'text', key, validate: noteTagError } };
}

/** 通用：不加标题，放最上面 */
export function generalItems(): SettingGroupItem[] {
	return [
		{
			name: t('界面语言'),
			desc: t('跟随 Obsidian'),
		},
		{
			name: t('显示农历'),
			desc: t('中文界面默认打开'),
			visible: () => showLunarDates(null),
			control: { type: 'toggle', key: 'showLunar' },
		},
		{
			name: t('每周从哪天开始'),
			control: { type: 'dropdown', key: 'weekStart', options: { '1': t('周一'), '0': t('周日') } },
		},
	];
}

/** 视图：打开手账时先看哪个 */
export function viewsGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('视图'),
		items: [
			{ name: t('周视图'), desc: t('八格：纸质手账那样两页八格；时间轴：写了钟点的待办和日程画成色块'), control: { type: 'dropdown', key: 'weekStyle', options: { grid: t('八格'), timeline: t('时间轴') } } },
			{ name: t('打开手账时先看'), control: { type: 'dropdown', key: 'defaultView', options: { week: t('周'), month: t('月'), five: t('五年') } } },
		],
	};
}

/** 侧栏「今天」显示哪几块（右键侧栏标签也能改） */
export function sidebarGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('侧栏「今天」'),
		items: [
			{ name: t('待办'), desc: t('右键侧栏标签也能改'), control: { type: 'toggle', key: 'blocks.todo' } },
			{ name: t('习惯'), control: { type: 'toggle', key: 'blocks.habit' } },
			{ name: t('快速笔记'), control: { type: 'toggle', key: 'blocks.notes' } },
			{ name: t('收集箱'), control: { type: 'toggle', key: 'blocks.inbox' } },
			{ name: t('收集箱不看的文件夹'), desc: t('每行一个文件夹；留空表示不排除'), control: { type: 'textarea', key: 'inboxExclude' } },
		],
	};
}

/** Last row on the General tab; close the modal before revealing any targets. */
export function tourItem(plugin: LexDaysPlugin): SettingDefinitionItem {
	return { name: t('新手引导'), render: (setting) => {
		setting.addButton((button) => button.setButtonText(t('开始')).onClick(() => {
			plugin.closeSettings();
			void plugin.startTour();
		}));
	} };
}

/** 日记存储：跟随核心插件或独立配置；各写在哪个标题下。 */
export function dailyGroup(app: App, settings: () => LexDaysSettings): SettingDefinitionItem {
	const independent = () => settings().dailyMode === 'independent' || !coreDailyNoteSettings(app);
	const flat = () => settings().folderLayout === 'flat';
	const shared = () => settings().folderLayout === 'shared';
	const daily = dailyNoteSettings(app, settings());
	const templateDesc = t('选择库里的 Markdown 文件，新建时使用。留空用默认模板。可用 {{title}}、{{date}}、{{date:YYYY-MM}}、{{week}}、{{month}} 和 {{year}}。');
	const markdownFile = (file: TFile) => file.extension.toLowerCase() === 'md';
	return {
		type: 'group',
		heading: t('日记'),
		items: [
			{ name: t('目录组织方式'), desc: shared() ? t('新建的日记、周记和月记都放在总文件夹里。已有笔记留在原处，仍可查看和编辑。')
				: t('嵌套时月记放月目录、周记放周目录，整周按周四所在月份归档；写入或打开时才创建，已有笔记不移动。'),
				control: { type: 'dropdown', key: 'folderLayout', options: { nested: t('按月→周→日嵌套（推荐）'), flat: t('平铺（日记与复盘分开）'), shared: t('按月→周→日，放进一个总文件夹') } } },
			{ name: t('总文件夹'), visible: shared,
				desc: shared() ? t('新日记示例：{path}', { path: dailyNotePaths(todayYmd(), daily)[0]! }) : undefined,
				control: { type: 'folder', key: 'sharedFolder', placeholder: DEFAULT_SHARED_FOLDER,
					validate: (v) => cleanSharedFolder(v) ? undefined : t('请填写库内的文件夹名称') } },
			{ name: t('新习惯也放进总文件夹'), visible: shared,
				desc: shared() ? t('开启后，新习惯存到 {folder}。已有习惯留在原处，可以照常打卡和编辑。', { folder: sharedHabitFolder(settings()) }) : undefined,
				control: { type: 'toggle', key: 'habitsInSharedFolder' } },
			{ name: shared() ? t('日记命名和模板') : t('日记存储'),
				desc: shared() && settings().dailyMode === 'core' && independent() ? t('未启用核心日记时使用以下配置') : undefined,
				control: { type: 'dropdown', key: 'dailyMode', options: { core: t('跟随 Obsidian 核心「日记」插件'), independent: t('由 LexDays 独立管理') } } },
			{
				name: t('日记在哪、怎么命名'), visible: () => !shared(),
				desc: settings().dailyMode === 'core' && !coreDailyNoteSettings(app) ? t('未启用核心日记时使用以下配置') : undefined,
				render: (setting) => {
					const d = dailyNoteSettings(app, settings());
					setting.controlEl.createSpan({ cls: 'lp-setting-value', text: `${d.folder || '/'} · ${d.format}` });
				},
			},
			{ name: t('日记放在'), visible: () => independent() && !shared(), control: { type: 'folder', key: 'dailyFolder', placeholder: '/' } },
			{ name: t('日记命名'), visible: independent, control: { type: 'text', key: 'dailyFormat', placeholder: 'YYYY-MM-DD', validate: notEmpty } },
			{ name: t('重复日程文件'), desc: t('留空则与日记同目录'), control: { type: 'text', key: 'recurringFile', placeholder: recurringFileNames[getLang()] } },
			{ name: t('日记模板'), visible: independent, control: { type: 'text', key: 'dailyTemplate' } },
			noteTagsItem(t('日记默认标签'), 'dailyNoteTags'),
			{ name: t('今日总结写在'), control: { type: 'text', key: 'summaryHeading', placeholder: storageDefaults(getLang()).summaryHeading, validate: notEmpty } },
			{ name: t('兼容历史总结标题'), desc: t('多个标题用逗号分隔；仍兼容五年日记'), control: { type: 'text', key: 'summaryAliases' } },
			{ name: t('待办写在'), control: { type: 'text', key: 'tasksHeading', placeholder: storageDefaults(getLang()).tasksHeading, validate: notEmpty } },
			{ name: t('快速笔记写在'), desc: t('格式 - HH:mm 内容'), control: { type: 'text', key: 'notesHeading', placeholder: storageDefaults(getLang()).notesHeading, validate: notEmpty } },
			{ name: t('周记放在'), visible: flat, desc: t('留空则与日记同目录'), control: { type: 'folder', key: 'weeklyFolder', placeholder: t('留空则与日记同目录') } },
			{ name: t('周记命名'), control: { type: 'text', key: 'weeklyFormat', placeholder: 'GGGG-[W]WW', validate: notEmpty } },
			{ name: t('周记模板'), desc: templateDesc, control: { type: 'file', key: 'weeklyTemplate', filter: markdownFile } },
			noteTagsItem(t('周记默认标签'), 'weeklyNoteTags'),
			{ name: t('本周重点写在'), control: { type: 'text', key: 'focusHeading', placeholder: storageDefaults(getLang()).focusHeading, validate: notEmpty } },
			{ name: t('月记放在'), visible: flat, desc: t('留空则与日记同目录'), control: { type: 'folder', key: 'monthlyFolder', placeholder: t('留空则与日记同目录') } },
			{ name: t('月记命名'), control: { type: 'text', key: 'monthlyFormat', placeholder: 'YYYY-MM', validate: notEmpty } },
			{ name: t('月记模板'), desc: templateDesc, control: { type: 'file', key: 'monthlyTemplate', filter: markdownFile } },
			noteTagsItem(t('月记默认标签'), 'monthlyNoteTags'),
			{ name: t('本月目标写在'), control: { type: 'text', key: 'goalsHeading', placeholder: storageDefaults(getLang()).goalsHeading, validate: notEmpty } },
			{ name: t('月度总结写在'), control: { type: 'text', key: 'monthlySummaryHeading', placeholder: storageDefaults(getLang()).monthlySummaryHeading, validate: notEmpty } },
		],
	};
}

export function advancedStorageGroup(): SettingDefinitionItem {
	return {
		type: 'group', heading: t('高级'), items: [{
			name: t('跳过的标题'), desc: t('每行一个标题；留空表示不跳过'),
			control: { type: 'textarea', key: 'skipHeadings' },
		}],
	};
}

export function fullCalendarGroup(plugin: LexDaysPlugin): SettingDefinitionItem {
	return { type: 'group', heading: t('Full Calendar 导入'), items: [
		{ name: t('事件文件夹'), control: { type: 'folder', key: 'fullCalendarFolder' } },
		{ name: t('导入'), render: (setting) => {
			setting.addButton((button) => button.setButtonText(t('扫描并预览导入')).onClick(async () => {
				button.setDisabled(true);
				try {
					const importer = new FullCalendarImporter(plugin.app, plugin.index, plugin.actions.writer);
					const plan = await importer.scan(plugin.settings.fullCalendarFolder);
					new FullCalendarImportModal(plugin.app, importer, plan).open();
				} catch (e) { showToast(t('扫描失败：{e}', { e: e instanceof Error ? e.message : String(e) })); }
				finally { button.setDisabled(false); }
			}));
		} },
	] };
}

export function spansGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('期间和日程'),
		items: [
			{ name: t('日程写在'), control: { type: 'text', key: 'scheduleHeading', placeholder: storageDefaults(getLang()).scheduleHeading, validate: notEmpty } },
			{ name: t('期间的标签前缀'), desc: t('日记属性 tags 里带这个前缀的标签，连着几天就在月历上连成一条'), control: { type: 'text', key: 'spanPrefix', placeholder: storageDefaults(getLang()).spanPrefix, validate: notEmpty } },
		],
	};
}

export function habitsGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('习惯'),
		items: [
			{ name: t('习惯笔记放在'), desc: t('每个习惯一篇笔记，属性里写频率和起止日期'), control: { type: 'folder', key: 'habitFolder', placeholder: storageDefaults(getLang()).habitFolder } },
			noteTagsItem(t('习惯笔记默认标签'), 'habitNoteTags'),
		],
	};
}

export function projectsGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('项目'),
		items: [
			{ name: t('新项目放在'), control: { type: 'folder', key: 'projectFolder', placeholder: t('项目') } },
			noteTagsItem(t('项目笔记默认标签'), 'projectNoteTags'),
			{ name: t('关键数字'), control: { type: 'toggle', key: 'projectWidgets.overviewFigures' } },
			{ name: t('跨项目投入趋势'), control: { type: 'toggle', key: 'projectWidgets.overviewTrend' } },
			{ name: t('跨项目投入占比'), control: { type: 'toggle', key: 'projectWidgets.overviewShare' } },
			{ name: t('近期里程碑'), control: { type: 'toggle', key: 'projectWidgets.overviewMilestones' } },
			{ name: t('近期日程'), control: { type: 'toggle', key: 'projectWidgets.overviewSchedules' } },
			{ name: t('下一条待办'), control: { type: 'toggle', key: 'projectWidgets.cardNextTask' } },
			{ name: t('项目热力条'), control: { type: 'toggle', key: 'projectWidgets.cardSparkline' } },
			{ name: t('每日投入热力图'), control: { type: 'toggle', key: 'projectWidgets.heatmap' } },
			{ name: t('投入趋势'), control: { type: 'toggle', key: 'projectWidgets.trend' } },
			{ name: t('里程碑刻度线'), control: { type: 'toggle', key: 'projectWidgets.milestoneTrack' } },
		],
	};
}

export function fontsGroup(s: () => LexDaysSettings, io: SettingIO): SettingDefinitionItem {
	const options: Record<string, string> = {};
	SCRIPT_FONTS.forEach(([k, n], i) => { options[k] = i === 0 ? n + t('（默认）') : n; });
	options.local = t('用本机装的字体');
	return {
		type: 'group',
		heading: t('字体'),
		items: [
			{ name: t('手写字体'), desc: t('月份和星期的手写字用哪款'), control: { type: 'dropdown', key: 'scriptFont', options } },
			fontItem(io, t('本机字体名'), '', 'localScriptFont', 'LHF Stanford Script', () => s().scriptFont === 'local'),
		],
	};
}

export function appearanceGroup(io: SettingIO): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('外观'),
		items: [
			{ name: t('侧栏大小'), desc: t('侧栏的字整体放大或缩小，比例不变'), control: { type: 'slider', key: 'sideZoom', min: 80, max: 140, step: 5, displayFormat: (v) => `${v}%` } },
			{ name: t('手账大小'), desc: t('周视图的字整体放大或缩小，比例不变'), control: { type: 'slider', key: 'mainZoom', min: 80, max: 140, step: 5, displayFormat: (v) => `${v}%` } },
			{ name: t('中缝折痕'), desc: t('左右两页中间画一道淡折痕'), control: { type: 'toggle', key: 'fold' } },
			{ name: t('周六周日着色'), desc: t('周六用蓝，周日和节假日用红（取主题的红、蓝）'), control: { type: 'toggle', key: 'weekendColor' } },
			{ name: t('用红色做强调色'), desc: t('关掉时用主题的强调色'), control: { type: 'toggle', key: 'accentRed' } },
			{ name: t('月份和星期用手写体'), desc: t('中文界面把「11 月」「周四」换成手写的 November、Thursday'), control: { type: 'toggle', key: 'scriptWords' } },
			fontItem(io, t('内容字体'), t('待办、期间、日程、笔记这些你写的内容用这款（中英文都是），界面文字不变；点开选本机装的字体，留空跟随 Obsidian 的界面字体'), 'cnFont', t('微软雅黑')),
			{ name: t('内容字体大小'), desc: t('手写体看着偏小时调大'), control: { type: 'slider', key: 'inkScale', min: 80, max: 180, step: 5, displayFormat: (v) => `${v}%` } },
			{ name: t('内容字体加粗'), desc: t('手写体笔画太细时打开'), control: { type: 'toggle', key: 'inkBold' } },
			fontItem(io, t('日期数字字体'), t('留空用界面字体'), 'numberFont', ''),
		],
	};
}

const PALETTES: [ColorPaletteId, string][] = [
	['theme', '跟随主题'],
	['watercolor', '纸本水彩'],
	['chinese', '中国传统色'],
	['mist', '晨雾柔彩'],
];

let activeSlotPicker: { anchor: HTMLElement; close: () => void } | null = null;

/** 关闭设置页当前展开的 8 色选槽浮层。 */
export function closeSlotPicker(): void {
	activeSlotPicker?.close();
}

function nextCategoryColor(existing: readonly { color: ColorKey }[]): ColorKey {
	const used = new Set(existing.map((c) => c.color));
	return CHROMATIC_COLORS.find((c) => !used.has(c)) ?? CHROMATIC_COLORS[existing.length % CHROMATIC_COLORS.length]!;
}

function openSlotPicker(anchor: HTMLButtonElement, current: ColorKey, onPick: (color: ColorKey) => void): void {
	if (activeSlotPicker?.anchor === anchor) {
		closeSlotPicker();
		return;
	}
	closeSlotPicker();
	const doc = anchor.ownerDocument;
	const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
	const pop = doc.body.createDiv();
	pop.className = 'lp-slot-pop';
	pop.setAttribute('role', 'dialog');
	pop.setAttribute('aria-label', t('颜色'));

	const grid = pop.createDiv();
	grid.className = 'lp-slot-grid';

	let closed = false;
	const onDown = (e: Event) => {
		const target = e.target as Node | null;
		if (target && (pop.contains?.(target) || anchor.contains?.(target))) return;
		close();
	};
	const onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		e.stopPropagation();
		close();
		anchor.focus?.();
	};
	const onDismiss = () => close();
	const close = () => {
		if (closed) return;
		closed = true;
		if (activeSlotPicker?.close === close) activeSlotPicker = null;
		anchor.setAttribute('aria-expanded', 'false');
		doc.removeEventListener?.('pointerdown', onDown, true);
		doc.removeEventListener?.('keydown', onKey, true);
		doc.removeEventListener?.('scroll', onDismiss, true);
		win?.removeEventListener?.('resize', onDismiss);
		pop.remove?.();
	};
	activeSlotPicker = { anchor, close };
	anchor.setAttribute('aria-expanded', 'true');

	for (const [key, label] of COLORS) {
		const btn = grid.createEl('button');
		btn.type = 'button';
		const active = key === current;
		btn.className = active ? `lp-slot-btn lp-pc-${key} is-active` : `lp-slot-btn lp-pc-${key}`;
		btn.setAttribute('aria-label', t(label));
		btn.setAttribute('aria-pressed', String(active));
		btn.title = t(label);
		btn.addEventListener('click', (e) => {
			e.stopPropagation?.();
			close();
			if (key !== current) onPick(key);
		});

	}



	if (typeof anchor.getBoundingClientRect === 'function' && typeof pop.getBoundingClientRect === 'function') {
		const ar = anchor.getBoundingClientRect();
		const pr = pop.getBoundingClientRect();
		const vw = win?.innerWidth ?? 1024;
		const vh = win?.innerHeight ?? 768;
		const left = Math.max(8, Math.min(ar.left, vw - pr.width - 8));
		const below = ar.bottom + 6;
		const top = below + pr.height <= vh - 8 ? below : Math.max(8, ar.top - pr.height - 6);
		pop.setCssStyles({ left: `${left}px`, top: `${top}px` });
	}

	const bind = () => {
		if (closed || activeSlotPicker?.close !== close) return;
		doc.addEventListener?.('pointerdown', onDown, true);
		doc.addEventListener?.('keydown', onKey, true);
		doc.addEventListener?.('scroll', onDismiss, true);
		win?.addEventListener?.('resize', onDismiss);
	};
	if (typeof win?.setTimeout === 'function') win.setTimeout(bind, 0);
	else bind();
}

/** 颜色与分类：色板、分类列表，加一个「色点后跟不跟分类名称」的开关；所有对象共用这一份分类设置。 */
export function colorsGroup(plugin: LexDaysPlugin, io?: SettingIO): SettingDefinitionItem {
	const items: SettingGroupItem[] = [];
	const setVal = async (key: string, value: unknown) => {
		if (io) {
			await io.set(key, value);
			return;
		}
		if (key === 'colorPalette') {
			plugin.settings.colorPalette = value as ColorPaletteId;
		} else if (key === 'categories') {
			plugin.settings.categories = cleanCategories(value);
		}
		await plugin.saveSettings();
	};

	// 第 1 块：色板（4 张一键换肤卡片：跟随主题 / 纸本水彩 / 中国传统色 / 晨雾柔彩）
	items.push({
		name: t('色板'),
		render: (setting) => {
			setting.settingEl.addClass('lp-palette-item');
			const grid = setting.controlEl.createDiv();
			grid.className = 'lp-palette-grid';
			grid.setAttribute('role', 'radiogroup');
			grid.setAttribute('aria-label', t('色板'));
			let activeId: ColorPaletteId = plugin.settings.colorPalette;
			const cards = new Map<ColorPaletteId, HTMLButtonElement>();
			const sync = () => {
				for (const [id, btn] of cards) {
					const on = id === activeId;
					btn.classList.toggle('is-active', on);
					btn.setAttribute('aria-checked', String(on));
				}
			};
			for (const [id, label] of PALETTES) {
				const btn = grid.createEl('button');
				btn.type = 'button';
				btn.className = 'lp-palette-card';
				btn.setAttribute('data-lp-palette', id);
				btn.setAttribute('role', 'radio');
				const nameEl = btn.createSpan();
				nameEl.className = 'lp-palette-name';
				nameEl.textContent = t(label);
				const dotsEl = btn.createSpan();
				dotsEl.className = 'lp-palette-dots';
				dotsEl.setAttribute('aria-hidden', 'true');
				for (const color of CHROMATIC_COLORS) {
					const dot = dotsEl.createSpan();
					dot.className = `lp-palette-dot lp-pc-${color}`;

				}

				btn.addEventListener('click', () => {
					if (activeId === id) return;
					activeId = id;
					sync();
					void setVal('colorPalette', id);
				});

				cards.set(id, btn);
			}
			sync();

		},
	});

	// 第 2 块：分类列表（[色点 → 8 色浮层] + [显示名输入] + [name !== id 时浅灰 #id] + [删除] + 底部添加分类）
	items.push({
		name: t('分类'),
		render: (setting) => {
			setting.settingEl.addClass('lp-cat-block');
			const wrap = setting.controlEl.createDiv();
			wrap.className = 'lp-cat-wrap';
			const list = wrap.createDiv();
			list.className = 'lp-cat-list';

			const updateCategory = (id: string, patch: { name?: string; color?: ColorKey }) =>
				setVal('categories', plugin.settings.categories.map((c) => (c.id === id ? { ...c, ...patch } : c)));

			for (const category of plugin.settings.categories) {
				const row = list.createDiv();
				row.className = 'lp-cat-item';

				const shownName = displayCategoryName(category.name);
				const dotBtn = row.createEl('button');
				dotBtn.type = 'button';
				dotBtn.className = `lp-cat-dot-btn lp-pc-${category.color}`;
				dotBtn.setAttribute('aria-label', `${shownName} · ${t(colorLabel(category.color))}`);
				dotBtn.setAttribute('aria-haspopup', 'dialog');
				dotBtn.setAttribute('aria-expanded', 'false');
				dotBtn.title = t(colorLabel(category.color));
				dotBtn.addEventListener('click', (e) => {
					e.stopPropagation?.();
					openSlotPicker(dotBtn, category.color, (color) => void updateCategory(category.id, { color }));
				});

				const main = row.createDiv();
				main.className = 'lp-cat-main';

				const input = main.createEl('input');
				input.type = 'text';
				input.className = 'lp-cat-name-input';
				input.value = shownName;
				input.setAttribute('aria-label', shownName);
				const commit = () => {
					const next = input.value.trim();
					if (!next) {
						input.value = shownName;
						return;
					}
					input.value = next;
					if (next !== shownName && next !== category.name) void updateCategory(category.id, { name: next });
				};
				input.addEventListener('blur', commit);
				input.addEventListener('keydown', (e) => {
					if (e.isComposing) return;
					if (e.key === 'Escape') {
						input.value = shownName;
						e.preventDefault();
						input.blur();
					} else if (e.key === 'Enter') {
						e.preventDefault();
						input.blur();
					}
				});


				if (category.name !== category.id) {
					const idEl = main.createSpan();
					idEl.className = 'lp-cat-id';
					idEl.textContent = `#${category.id}`;

				}

				const delBtn = row.createEl('button');
				delBtn.type = 'button';
				delBtn.className = 'clickable-icon lp-cat-del';
				delBtn.setAttribute('aria-label', t('删除'));
				delBtn.title = t('删除');
				setIcon(delBtn, 'trash-2');
				delBtn.addEventListener('click', () => {
					closeSlotPicker();
					void setVal('categories', plugin.settings.categories.filter((c) => c.id !== category.id));
				});


			}

			const addRow = wrap.createDiv();
			addRow.className = 'lp-cat-add';
			const addIcon = addRow.createSpan();
			addIcon.className = 'lp-cat-add-ic';
			addIcon.setAttribute('aria-hidden', 'true');
			setIcon(addIcon, 'plus');

			const addInput = addRow.createEl('input');
			addInput.type = 'text';
			addInput.className = 'lp-cat-add-input';
			addInput.placeholder = t('添加分类');
			addInput.setAttribute('aria-label', t('添加分类'));

			const addBtn = addRow.createEl('button');
			addBtn.type = 'button';
			addBtn.className = 'lp-cat-add-btn';
			addBtn.textContent = t('添加');

			const submitAdd = () => {
				const raw = addInput.value.trim().replace(/^#/, '');
				if (!raw) {
					addInput.focus?.();
					return;
				}
				const next = cleanCategories([
					...plugin.settings.categories,
					{ id: raw, name: raw, color: nextCategoryColor(plugin.settings.categories) },
				]);
				if (next.length > plugin.settings.categories.length) {
					addInput.value = '';
					closeSlotPicker();
					void setVal('categories', next);
				}
			};
			addInput.addEventListener('keydown', (e) => {
				if (e.isComposing) return;
				if (e.key === 'Enter') {
					e.preventDefault();
					submitAdd();
				} else if (e.key === 'Escape') {
					addInput.value = '';
					e.preventDefault();
					addInput.blur();
				}
			});
			addBtn.addEventListener('click', submitAdd);



		},
	});

	items.push({
		name: t('色块点选显示分类名称'),
		desc: t('拖选新建期间时，在每个分类色点后同时显示对应的分类名称'),
		control: { type: 'toggle', key: 'showCategoryDotLabel' },
	});

	return { type: 'group', heading: t('颜色与分类'), items };
}
