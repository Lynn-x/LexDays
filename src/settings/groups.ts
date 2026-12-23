// 「存储」和「项目」页签的分组（Obsidian 1.13 起的声明式设置：只交清单，Obsidian 用自己的样式画，还能被设置搜索搜到）。
// 按用户要回答的问题分组：笔记放哪、叫什么名、写在哪个标题下；项目页里哪些图表开着。
import { travelEnabled } from '../domain/travel';
import { TRAVEL_AVAILABLE } from '../domain/features';
import type { App, SettingDefinitionItem, SettingGroupItem, TFile } from 'obsidian';
import { getLang, recurringFileNames, storageDefaults, t } from '../i18n';
import { coreDailyNoteSettings, dailyNotePaths, dailyNoteSettings } from '../data/dailyNotes';
import { todayYmd } from '../domain/dates';
import { noteTagError } from '../domain/category';
import { cleanSharedFolder, DEFAULT_SHARED_FOLDER, sharedHabitFolder } from './sharedFolders';
import type { LexDaysSettings } from './defaults';

type HeadingKey = keyof LexDaysSettings & keyof ReturnType<typeof storageDefaults>;

const notEmpty = (v: string) => (v.trim() ? undefined : t('不能为空'));
const markdownFile = (file: TFile) => file.extension.toLowerCase() === 'md';

function noteTagsItem(name: string, key: keyof LexDaysSettings): SettingGroupItem {
	return { name, desc: t('多个用逗号分隔'), control: { type: 'text', key, validate: noteTagError } };
}

/** 「某某写在」：写进笔记的哪个标题下；不能留空 */
function headingItem(name: string, key: HeadingKey, desc?: string): SettingGroupItem {
	return { name, desc, control: { type: 'text', key, placeholder: storageDefaults(getLang())[key], validate: notEmpty } };
}

/** 存储页签的六组：目录结构 → 日记 → 周记与月记 → 习惯与日程 → 旅行与书影音 → 高级 */
export function storageGroups(app: App, settings: () => LexDaysSettings): SettingDefinitionItem[] {
	const independent = () => settings().dailyMode === 'independent' || !coreDailyNoteSettings(app);
	const flat = () => settings().folderLayout === 'flat';
	const shared = () => settings().folderLayout === 'shared';
	const habitsShared = () => shared() && settings().habitsInSharedFolder;
	const daily = dailyNoteSettings(app, settings());
	const templateDesc = t('留空用默认模板；可用 {{title}}、{{date}}、{{date:YYYY-MM}}、{{week}}、{{month}}、{{year}}');
	const travel = () => travelEnabled(settings());
	const media = () => settings().mediaEnabled !== false;
	const sameAsDaily = t('留空则与日记同目录');
	return [
		{ type: 'group', heading: t('目录结构'), items: [
			{ name: t('目录组织方式'),
				desc: shared() ? t('已有笔记留在原处') : flat() ? undefined : t('跨月的一周归到周四所在的月份；已有笔记不移动'),
				control: { type: 'dropdown', key: 'folderLayout', options: { nested: t('按月→周→日嵌套（推荐）'), flat: t('平铺（日记、周记、月记分开放）'), shared: t('按月→周→日，放进一个总文件夹') } } },
			{ name: t('总文件夹'), visible: shared,
				desc: shared() ? t('新日记示例：{path}', { path: dailyNotePaths(todayYmd(), daily)[0]! }) : undefined,
				control: { type: 'folder', key: 'sharedFolder', placeholder: DEFAULT_SHARED_FOLDER,
					validate: (v) => cleanSharedFolder(v) ? undefined : t('请填写库内的文件夹名称') } },
			{ name: t('新习惯也放进总文件夹'), visible: shared,
				desc: shared() ? t('新习惯存到 {folder}；已有习惯留在原处', { folder: sharedHabitFolder(settings()) }) : undefined,
				control: { type: 'toggle', key: 'habitsInSharedFolder' } },
		] },
		{ type: 'group', heading: t('日记'), items: [
			{ name: shared() ? t('日记命名和模板') : t('日记存储'),
				desc: settings().dailyMode === 'core' && !coreDailyNoteSettings(app) ? t('未启用核心日记时使用以下配置') : undefined,
				control: { type: 'dropdown', key: 'dailyMode', options: { core: t('跟随 Obsidian 核心「日记」插件'), independent: t('由 LexDays 独立管理') } } },
			{ name: t('当前路径'), visible: () => !shared(), render: (setting) => {
				const d = dailyNoteSettings(app, settings());
				setting.controlEl.createSpan({ cls: 'lp-setting-value', text: `${d.folder || '/'} · ${d.format}` });
			} },
			{ name: t('日记放在'), visible: () => independent() && !shared(), control: { type: 'folder', key: 'dailyFolder', placeholder: '/' } },
			{ name: t('日记命名'), visible: independent, control: { type: 'text', key: 'dailyFormat', placeholder: 'YYYY-MM-DD', validate: notEmpty } },
			{ name: t('日记模板'), visible: independent, control: { type: 'text', key: 'dailyTemplate' } },
			noteTagsItem(t('日记默认标签'), 'dailyNoteTags'),
			headingItem(t('今日总结写在'), 'summaryHeading'),
			{ name: t('总结的其他标题'), desc: t('多个用逗号分隔'), control: { type: 'text', key: 'summaryAliases' } },
			headingItem(t('待办写在'), 'tasksHeading'),
			headingItem(t('快速笔记写在'), 'notesHeading', t('格式 - HH:mm 内容')),
		] },
		{ type: 'group', heading: t('周记与月记'), items: [
			{ name: t('周记放在'), visible: flat, control: { type: 'folder', key: 'weeklyFolder', placeholder: sameAsDaily } },
			{ name: t('周记命名'), control: { type: 'text', key: 'weeklyFormat', placeholder: 'GGGG-[W]WW', validate: notEmpty } },
			{ name: t('周记模板'), desc: templateDesc, control: { type: 'file', key: 'weeklyTemplate', filter: markdownFile } },
			noteTagsItem(t('周记默认标签'), 'weeklyNoteTags'),
			headingItem(t('本周重点写在'), 'focusHeading'),
			headingItem(t('本周总结写在'), 'weeklySummaryHeading'),
			{ name: t('月记放在'), visible: flat, control: { type: 'folder', key: 'monthlyFolder', placeholder: sameAsDaily } },
			{ name: t('月记命名'), control: { type: 'text', key: 'monthlyFormat', placeholder: 'YYYY-MM', validate: notEmpty } },
			{ name: t('月记模板'), desc: templateDesc, control: { type: 'file', key: 'monthlyTemplate', filter: markdownFile } },
			noteTagsItem(t('月记默认标签'), 'monthlyNoteTags'),
			headingItem(t('本月目标写在'), 'goalsHeading'),
			headingItem(t('月度总结写在'), 'monthlySummaryHeading'),
		] },
		{ type: 'group', heading: t('习惯与日程'), items: [
			{ name: t('习惯放在'), visible: () => !habitsShared(), control: { type: 'folder', key: 'habitFolder', placeholder: storageDefaults(getLang()).habitFolder } },
			noteTagsItem(t('习惯笔记默认标签'), 'habitNoteTags'),
			{ name: t('重复日程文件'), desc: sameAsDaily, control: { type: 'text', key: 'recurringFile', placeholder: recurringFileNames[getLang()] } },
			headingItem(t('日程写在'), 'scheduleHeading'),
			{ name: t('期间的标签前缀'), desc: t('连续几天的日记带同一个标签，月历上连成一条'),
				control: { type: 'text', key: 'spanPrefix', placeholder: storageDefaults(getLang()).spanPrefix, validate: notEmpty } },
		] },
		{ type: 'group', heading: travel() ? (media() ? t('旅行与书影音') : t('旅行')) : t('书影音'), visible: () => travel() || media(), items: [
			...(TRAVEL_AVAILABLE ? [{ name: t('旅行放在'), visible: travel, control: { type: 'folder', key: 'travelFolder', placeholder: storageDefaults(getLang()).travelFolder } }] satisfies SettingGroupItem[] : []),
			{ name: t('书影音放在'), visible: media, control: { type: 'folder', key: 'mediaFolder', placeholder: storageDefaults(getLang()).mediaFolder } },
		] },
		{ type: 'group', heading: t('高级'), items: [
			{ name: t('跳过的标题'), desc: t('这些标题下的列表不当成待办；每行一个'), control: { type: 'textarea', key: 'skipHeadings' } },
		] },
	];
}

const widget = (name: string, key: string): SettingGroupItem => ({ name, control: { type: 'toggle', key: `projectWidgets.${key}` } });

/** 项目页签的三组：项目笔记放哪 → 总览页显示什么 → 卡片与详情显示什么 */
export function projectsGroups(): SettingDefinitionItem[] {
	return [
		{ type: 'group', heading: t('项目笔记'), items: [
			{ name: t('项目放在'), control: { type: 'folder', key: 'projectFolder', placeholder: t('项目') } },
			{ name: t('新建项目时创建同名文件夹'),
				desc: t('每个新项目都放在自己的同名文件夹里（如 项目名/项目名.md），方便把项目附件收在一起；已有项目不移动。'),
				control: { type: 'toggle', key: 'createProjectFolder' } },
			noteTagsItem(t('项目笔记默认标签'), 'projectNoteTags'),
		] },
		{ type: 'group', heading: t('总览页显示'), items: [
			widget(t('关键数字'), 'overviewFigures'),
			widget(t('跨项目投入趋势'), 'overviewTrend'),
			widget(t('跨项目投入占比'), 'overviewShare'),
			widget(t('近期里程碑'), 'overviewMilestones'),
			widget(t('近期日程'), 'overviewSchedules'),
		] },
		{ type: 'group', heading: t('卡片与详情'), items: [
			widget(t('下一条待办'), 'cardNextTask'),
			widget(t('项目热力条'), 'cardSparkline'),
			widget(t('每日投入热力图'), 'heatmap'),
			widget(t('投入趋势'), 'trend'),
			widget(t('里程碑刻度线'), 'milestoneTrack'),
		] },
	];
}
