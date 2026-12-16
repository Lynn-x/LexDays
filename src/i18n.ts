// 界面文字的唯一出处（日记模板设计第十三节）。画面里只写中文原文、经 t() 取当前语言；英文只在这里。
// 语言只跟随 Obsidian；用户写的内容、已存目录和标题不翻译。

export type Lang = 'zh' | 'en';

let lang: Lang = 'zh';

export function setLang(l: Lang): void {
	lang = l;
}

export function getLang(): Lang {
	return lang;
}

/** 宿主 API 在入口注入；词典、纯规则和测试不依赖 Obsidian 运行时。 */
export function obsidianLanguage(getLanguage?: () => string, momentLocale?: () => string): Lang {
	for (const read of [getLanguage, momentLocale]) {
		try {
			const value = read?.();
			if (typeof value === 'string' && value.trim()) return value.trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
		} catch { /* 旧宿主没有 API 时继续回退；不读取 Obsidian 的内部存储。 */ }
	}
	return 'en';
}

/** 中文农历没有英文展示；已有 showLunar: true 也不能把中文带进英文界面。 */
export function showLunarDates(preference: boolean | null): boolean {
	return lang === 'zh' && preference !== false;
}

/** Stored heading aliases stay fixed in both interface languages. */
export const MONTHLY_SUMMARY_FALLBACKS = ['月度总结', '月度复盘', '本月总结', '本月复盘', 'Monthly review', 'Monthly summary'] as const;

const EN: Record<string, string> = {
	'添加本周待办…': 'Add a task this week…', '添加本月待办…': 'Add a task this month…',
	'随手放进收集箱…': 'Add to inbox…', '待排期': 'Unscheduled', '接下来': 'Up next', '本周内': 'This week',
	'本月项目': 'Projects this month', '未完成': 'Open', '按项目': 'By project',
	'收集箱笔记已隐藏': 'The inbox note is hidden',
	'Todo': 'Todo', '切换 Todo': 'Toggle Todo', '没有项目': 'No project', '全部项目': 'All projects',
	'My wishes 100': 'My wishes 100', 'of {year}': 'of {year}', '添加愿望': 'Add wish',
	'愿望 {n}': 'Wish {n}', '已完成 {n} 个，展开': '{n} completed, expand',
	'读取愿望失败': 'Could not load wishes',
	'本年': 'This year',
	'{y} 年': '{y}',
	'日记天数': 'Days journaled', '日程小时': 'Event hours', '期间段数': 'Spans',
	'完成 {n} 条': '{n} done',
	'日记 {n} 天': 'Days journaled: {n}',
	'完成待办 {n} 条': 'Tasks done: {n}',
	'日程 {n} 小时': 'Event hours: {n}',
	'期间 {n} 段': 'Spans: {n}',
	'没有记录': 'No entry',
	'没记心情': 'No mood',
	'月度总结': 'Monthly review',
	'{n} 天': '{n} d',
	'还有 {n} 段': '{n} more',
	'导出…': 'Export…',
	'导出手账…': 'Export planner…',
	'导出': 'Export',
	'本周': 'This week',
	'内容': 'Content',
	'本月': 'This month',
	'这个项目': 'This project',
	'项目总览': 'Projects overview',
	'日期范围': 'Date range',
	'页面': 'Pages',
	'格式': 'Format',
	'图片（PNG）': 'Image (PNG)',
	'PDF': 'PDF',
	'导出中…': 'Exporting…',
	'结束日期早于开始日期': 'End date is before start date',
	'最多导出 12 个月': 'Export up to 12 months',
	'请至少选择一种页面': 'Select at least one page type',
	'请选择有效日期': 'Select valid dates',
	'请选择项目': 'Select a project',
	'内容太长，请选 PDF': 'Too long for an image. Choose PDF.',
	'已导出到 {path}': 'Exported to {path}',
	'无法读取图片或字体': 'an image or font cannot be loaded',
	'无法导出此页面：{reason}': 'Cannot export this page: {reason}',
	'读取图片或字体超时': 'loading an image or font timed out',
	'图片加载失败': 'an image cannot be loaded',
	'页面生成超时': 'page generation timed out',
	'页面生成失败': 'page generation failed',
	'图片无法保存': 'the image cannot be saved',
	'没有可导出的内容': 'there is no content to export',
	'无法生成 PDF': 'the PDF cannot be created',
	'文件无法保存': 'the file cannot be saved',
	'选择日期时请用 PDF': 'Choose PDF for custom dates',
	'手账 {name}': 'Planner {name}',
	'项目 {name}': 'Project {name}',
	'{start} 至 {end}': '{start} to {end}',
	'兼容历史总结标题': 'Legacy summary headings',
	'多个标题用逗号分隔；仍兼容五年日记': 'Separate headings with commas; the legacy five-year heading is also supported',
	'Full Calendar 导入': 'Import Full Calendar',
	'事件文件夹': 'Event folder',
	'导入': 'Import',
	'扫描文件': 'Files scanned',
	'待写入日程': 'Events to import',
	'跨天期间': 'Multi-day spans',
	'已存在跳过': 'Already present',
	'不匹配跳过': 'Unsupported files',
	'已导入 Full Calendar': 'Imported Full Calendar',
	'请选择库内的事件文件夹': 'Select an event folder inside the vault',
	'事件文件夹不存在': 'Event folder does not exist',
	'日记位于事件文件夹内，请先调整日记目录': 'Daily notes are inside the event folder. Change the daily note folder first.',
	'扫描失败：{e}': 'Scan failed: {e}',
	'不匹配': 'Unsupported event',
	'属性格式不支持': 'Unsupported properties',
	'多选星期拆为每周待办': 'Multiple weekdays become separate weekly tasks',
	'未设开始日期，按扫描日期开始': 'No start date; starts on the scan date',
	'结束日期不晚于开始日期，按单日导入': 'End date is not after the start date; imported as one day',
	'期间超过一百年，未导入': 'Spans longer than 100 years are not imported',
	'期间标签格式不支持，未导入': 'Unsupported span tags; import cancelled',
	'工作': 'Work', '生活': 'Life', '个人': 'Personal',
	'微软雅黑': 'Microsoft YaHei',
	'每日投入热力图': 'Daily activity heatmap',
	'投入趋势': 'Activity trend',
	'里程碑刻度线': 'Milestone track',
	'跨项目投入占比': 'Project effort share',
	'跨项目投入趋势': 'Project effort trend',
	'项目热力条': 'Project activity strip',
	'关键数字': 'Key figures', '近期里程碑': 'Upcoming milestones', '近期日程': 'Upcoming events', '下一条待办': 'Next task',
	'没做完的待办': 'Open tasks', '本周活跃': 'Active this week', '小时': 'h',
	'按周': 'Weekly', '按月': 'Monthly', '投入时长': 'Time spent', '完成待办': 'Completed tasks',
	'近 30 天': 'Last 30 days', '完成待办 {n}': 'Completed {n}', '没有活动': 'No activity', '活跃度 {n} / 4': 'Activity {n} / 4', '少': 'Less', '多': 'More', '已超期': 'Overdue',
	'清除日期': 'Clear date', '选择日期': 'Select date', '上个月': 'Previous month', '下个月': 'Next month',
	'新手引导': 'Tour',
	'共 12 步，使用示例数据，不会改动你的笔记。': '12 steps using sample data. Your notes will not be changed.',
	'原地添加或点「打开周记」，写进本周周记。': "Add inline or select Open weekly note to write into this week's note.",
	'「本周重点」下用列表或直接写字都会显示。': 'Both list items and plain lines under the Focus heading appear here.',
	'敲定方案初稿': 'Finalize the proposal draft',
	'休年假前交接手头工作': 'Hand off work before vacation',
	'添加本周重点': 'Add focus',
	'添加本周重点，写进周记': 'Add focus to weekly note',
	'已新建周记': 'Created weekly note',
	'打开': 'Open',
	'默认直接输入回车，按当前时间记入「快速笔记」。': 'Type a note and press Enter to save it under Notes with the current time.',
	'输入 # 或 [[ 可直接选分类、标签和项目。': 'Type # or [[ to pick categories, tags, or projects.',
	'同时显示在周视图对应日期内。': 'Also shown on that date in the week view.',
	'当前为示例数据，结束后恢复你的笔记。': 'This tour uses sample data. Your notes reappear when it ends.',
	'切换到「记成待办」后输入，添加今日待办。': 'Choose "Make it a task" to add a task for today.',
	'同时显示在侧栏「今天」与周视图中。': 'Shown under Today in the sidebar and in the week view.',
	'切换到「记成今日总结」，编写或修改当日总结。': 'Choose "Save as today\'s summary" to write or edit your summary.',
	'同时显示在输入框上方、周视图与「五年」视图。': 'Shown above the input box, in the week view, and in 5 Years.',
	'选定心情后输入，图标会附在该条快速笔记前。': 'Pick a mood before typing to attach its icon to that note.',
	'当日心情同步显示在「五年」与月视图的表情贴纸中。': 'Your mood also appears in 5 Years and the month view.',
	'分类占比': 'Category share',
	'按时长比例统计本周各分类的日程与待办。': 'Shows time spent on events and timed tasks this week, grouped by category.',
	'分类与配色可在设置中修改。': 'Edit categories and colors in Settings.',
	'展示当天的期间、日程、待办、快速笔记与总结。': "Shows the day's spans, events, tasks, notes, and summary.",
	'单击条目原地编辑，空白处右键新建待办或日程。': 'Click an item to edit inline; right-click empty space to add tasks or events.',
	'在「添加待办」里按 Tab 可建子任务。': 'Press Tab in "Add task" to add a subtask.',
	'单击条目原地编辑，长按空白处新建待办或日程。': 'Tap an item to edit inline; long-press empty space to add tasks or events.',
	'在空白处横向拖选多天，输入名称新建期间。': 'Drag horizontally across days and type a name to create a span.',
	'长按某天空白处，选择「新建期间」。': 'Long-press empty space on a day and choose New span.',
	'用于出差、假期、考试周等跨天安排。': 'For multi-day plans such as trips, vacations, or exam weeks.',
	'八格与时间轴': 'Grid and timeline',
	'八格按天浏览全周待办、快速笔记与总结。': 'Grid shows tasks, notes, and summaries by day.',
	'时间轴按小时排列日程与带时间的待办。': 'Timeline arranges events and timed tasks by hour.',
	'横向拖选多天可新建期间。': 'Drag across days to create a span.',
	'长按空白处，选择「新建期间」。': 'Long-press empty space and choose New span.',
	'未定时间的待办可拖入下方时段排定时间。': 'Drag an untimed task into a time slot below to schedule it.',
	'在空白时段竖向拖动，新建日程。': 'Drag vertically on an empty slot to create an event.',
	'长按空白时段，选择「新建日程」。': 'Long-press an empty slot and choose New event.',
	'选中后拖动上下边缘，调整起止时间。': 'Select a block and drag its top or bottom edge to change its start or end time.',
	'杭州出差': 'Business trip',
	'14:00 写方案': '14:00 Write a proposal',
	'拖进钟点区，变成带时间的待办': 'Drag a task into a time slot to set its time',
	'月视图': 'Month view',
	'跨天期间在月历上连成整条色带。': 'Multi-day spans appear as continuous bars on the month grid.',
	'单击日期空白处跳回所在周，双击新建待办。': 'Click empty space on a day to open its week; double-click to add a task.',
	'按年份纵向对照五年里同一天的今日总结与心情。': 'View summaries and moods for the same date across five years.',
	'点击格子直接补写，点击年份数字打开原日记。': 'Click a box to write inline; click a year to open that daily note.',
	'早上顺路买了热拿铁，今天天气真好': 'Grabbed a hot latte; great weather today',
	'晚上回家记得顺路拿快递': 'Pick up a package on the way home',
	'上午把方案初稿写完了': 'Finished the first draft this morning',
	'下班去理了发，顺路买了水果': 'Got a haircut after work and bought some fruit',
	'开心': 'happy',
	'平静': 'calm',
	'周会': 'Weekly sync',
	'预约体检': 'Book a check-up',
	'健身': 'Gym',
	'给家里打个电话': 'Call home',
	'和朋友吃饭': 'Dinner with friends',
	'读 30 页书': 'Read 30 pages',
	'年假': 'Vacation',
	'搬进新家的第一个周末，阳光很好。': 'First weekend in the new place. Lots of sun.',
	'以后再说': 'Not now', '上一步': 'Back', '下一步': 'Next', '跳过': 'Skip', '完成': 'Done',
	'整理本周计划': 'Plan the week',
	'可以开始用了': "You're all set",
	'更多操作在右键菜单中，触屏长按唤出。': 'More actions are in the right-click menu (long-press on touch).',
	'按住 Ctrl + 滚轮可缩放手账与侧栏字号。': 'Hold Ctrl/Cmd and scroll to zoom the planner or sidebar.',
	'设置「连接」可同步日历、安装 AI Skill。': 'Sync calendars and install the AI Skill in Settings → Connect.',
	'重新查看：右上角「更多」→「新手引导」。': 'Replay anytime from More → Tour at the top right.',
	'编辑': 'Edit', '改名': 'Rename', '归档': 'Archive', '已归档': 'Archived', '编辑习惯': 'Edit habit',
	'收集箱': 'Inbox', '展开': 'Expand', '收集箱里隐藏这篇笔记': 'Hide this note from inbox',
	'收集箱不看的文件夹': 'Folders excluded from inbox', '每行一个文件夹；留空表示不排除': 'One folder per line; leave empty to exclude none',
	'去掉日期': 'Remove date', '改时间…': 'Change time…', '改时间': 'Change time', '打开日记': 'Open daily note', '重复': 'Repeat', '不重复': 'No repeat',
	'每周': 'Every week', '每月': 'Every month', '已做完，下一条在 {d}': 'Done, next on {d}',
	'已做完，重复规则不支持': 'Done, repeat rule is not supported',
	// 顶行
	'周': 'Week', '月': 'Month', '年': 'Year', '五年': '5 Years', '今天': 'Today', '返回': 'Back',
	'上一页': 'Previous', '下一页': 'Next', '更多': 'More', '手账': 'Planner',
	// 星期
	'一': 'Mon', '二': 'Tue', '三': 'Wed', '四': 'Thu', '五': 'Fri', '六': 'Sat', '日': 'Sun',
	'周一': 'Mon', '周二': 'Tue', '周三': 'Wed', '周四': 'Thu', '周五': 'Fri', '周六': 'Sat', '周日': 'Sun',
	// 侧栏和视图
	'已过期': 'Overdue', '全部改到今天': 'Move all to today', '习惯': 'Habits', '全部习惯': 'All habits',
	'快速笔记': 'Notes', '心情': 'Mood', '今日总结': "Today's summary", 	'本周重点': 'Focus', '本月目标': 'Goals', '写月度总结': 'Monthly review', '添加待办': 'Add task',
	'记点什么，回车存进今天的日记': "Write a note; Enter saves to today's daily note",
	'加标签': 'Add tag', '记成待办': 'Make it a task', '保存': 'Save', '新建': 'New', '已结束': 'Ended', '连续': 'Streak',
	'全天': 'All day', '五年日记': 'Five years', '待办': 'Tasks',
	'调整栏宽': 'Resize columns',
	'做完': 'Done', '改期': 'Reschedule', '不做': "Won't do", '打开原笔记': 'Open note',
	'改日期': 'Change date', '标为已取消': 'Mark as cancelled', '标为没做完': 'Mark as not done',
	'明天': 'Tomorrow', '下周一': 'Next Monday', '选日期…': 'Pick a date…', '纪要': 'Minutes', '日记': 'Daily note',
	'今天没有待办': 'Nothing due today', '还没有快速笔记': 'No notes yet', '还没有习惯': 'No habits yet',
	'新建习惯': 'New habit', '打开周记': 'Open weekly note', '手账设置': 'Planner settings', '关闭': 'Close',
	'打开「今天」': 'Open Today', '打开手账': 'Open planner', '记一条快速笔记': 'Add a quick note',
	'第 {n} 周': 'Week {n}', '撤销': 'Undo', '已撤销': 'Undone',
	// 改动后的提示
	'已做完': 'Done', '已标为没做完': 'Marked as not done', '已标为不做': "Marked won't do", '已改到 {d}': 'Moved to {d}',
	'已把 {n} 条改到今天': 'Moved {n} to today', '已添加待办': 'Task added', '已记下': 'Saved', '已打卡': 'Checked in',
	'已取消打卡': 'Check-in removed', '已改好': 'Updated', '已建好习惯': 'Habit created',
	'这一行在笔记里已经变了，没有改动': 'That line changed in the note — nothing was written',
	'笔记在这之后又改过，没有撤销': 'The note changed since — undo skipped',
	'无法保存笔记：{e}': 'Could not save the note: {e}',
	// 习惯弹窗
	'每两周': 'Every two weeks', '仅这一次': 'This occurrence', '以后全部': 'This and future occurrences',
	'重复日程文件': 'Recurring events file', '结束日期…': 'End date…',
	'名称': 'Name', '频率': 'Frequency', '开始日期': 'Start date', '结束日期': 'End date', '不填就是一直坚持': 'Leave blank for no end date',
	'显示在侧栏': 'Show in sidebar', '「今天」侧栏的习惯里出现这一项': 'Show it under Habits in Today', '建好': 'Create', '取消': 'Cancel',
	'每天': 'Every day', '工作日': 'Weekdays', '已有同名习惯': 'A habit with this name exists',
	// 设置页
	'通用': 'General', '界面语言': 'Language', '跟随 Obsidian': 'Follow Obsidian',
	'跟随 Obsidian 时，Obsidian 是中文就显示中文，否则显示英文': 'Uses Chinese when Obsidian is set to Chinese; otherwise, English',
	'显示农历': 'Show lunar dates', '中文界面默认打开': 'On by default in Chinese', '每周从哪天开始': 'Week starts on',
	'侧栏「今天」': 'Today sidebar', '显示的块': 'Sections', '右键侧栏标签也能改': 'Right-click the sidebar tab to change these settings',
	'日记在哪、怎么命名': 'Daily note location and format', '跟随 Obsidian 的「日记」核心插件设置': "Follows Obsidian's Daily notes core plugin",
	'待办写在': 'Tasks go under', '快速笔记写在': 'Notes go under', '格式 - HH:mm 内容': 'Format: - HH:mm text',
	'周记放在': 'Weekly notes folder', '周记命名': 'Weekly note format', '本周重点写在': 'Focus goes under',
	'留空则与日记同目录': 'Leave blank to use the daily notes folder',
	'目录组织方式': 'Folder layout',
	'按月→周→日，放进一个总文件夹': 'Month → week → day, in one parent folder',
	'总文件夹': 'Parent folder',
	'新建的日记、周记和月记都放在总文件夹里。已有笔记留在原处，仍可查看和编辑。': 'New daily, weekly, and monthly notes go in the parent folder. You can still open and edit existing notes where they are.',
	'新日记示例：{path}': 'Example daily note: {path}',
	'请填写库内的文件夹名称': 'Enter a folder name within this vault',
	'新习惯也放进总文件夹': 'Keep new habits in the parent folder',
	'开启后，新习惯存到 {folder}。已有习惯留在原处，可以照常打卡和编辑。': 'New habit notes will go in {folder}. You can still track and edit existing habits where they are.',
	'日记命名和模板': 'Daily note format and template',
	'按月→周→日嵌套（推荐）': 'Month → week → day (recommended)',
	'平铺（日记与复盘分开）': 'Flat (separate daily notes and reviews)',
	'嵌套时月记放月目录、周记放周目录，整周按周四所在月份归档；写入或打开时才创建，已有笔记不移动。': "Monthly notes go in month folders; weekly notes go in week folders under the month containing that week's Thursday. Folders and notes are created only when opened or written to. Existing notes stay in place.",
	'习惯笔记放在': 'Habit notes folder', '每个习惯一篇笔记，属性里写频率和起止日期': 'One note per habit, with frequency, start date, and end date in its properties',
	'字体': 'Fonts', '手写字体': 'Script font', '月份和星期的手写字用哪款': 'Used for handwritten months and weekdays',
	'用本机装的字体': 'A font installed on this computer', '本机字体名': 'Installed font name',
	'外观': 'Appearance', '颜色': 'Colors', '跟随主题': 'Follow theme',
	'日程块样式': 'Event style', '荧光笔': 'Highlighter', '彩墨框': 'Ink frame', '格纹便签': 'Grid sticky',
	'色板': 'Palette', '纸本水彩': 'Paper Watercolor', '中国传统色': 'Chinese Classic', '晨雾柔彩': 'Morning Mist',
	'分类': 'Categories', '其他': 'Other', '无分类': 'Uncategorized', '颜色与分类': 'Colors and categories',
	'添加分类': 'Add category', '自定义颜色': 'Custom color', '色号': 'Hex code', '分类名不能全是数字（Obsidian 标签不支持纯数字）': 'Category names can’t be only numbers (Obsidian tags don’t allow it)', '已经有同名分类了': 'A category with this name already exists', '分类名只能包含文字、数字、下划线或短横线': 'Category names can only contain letters, numbers, underscores or hyphens', '分类名称': 'Category name', '添加': 'Add',
	'色块点选显示分类名称': 'Show category names in dot picker', '拖选新建期间时，在每个分类色点后同时显示对应的分类名称': 'Display each category name next to its color dot when creating a span',
	'{name} {hours} 小时（{p}%）': '{name} {hours}h ({p}%)',
	'跟随主题的强调色和配色': "Uses your theme's accent and colors",
	'大小': 'Size', '侧栏的字整体放大或缩小，比例不变': 'Scale all sidebar text, keeping proportions', '手账大小': 'Planner size', '手账的字整体放大或缩小，比例不变': 'Scale all planner text, keeping proportions',
	'中缝折痕': 'Center fold', '左右两页中间画一道淡折痕': 'A faint fold between the two pages',
	'周六周日着色': 'Color weekends', '周六用蓝，周日和节假日用红（取主题的红、蓝）': "Saturdays use your theme's blue; Sundays and holidays use its red",
	'用红色做强调色': 'Red accent', '关掉时用主题的强调色': "Off: use the theme's accent",
	'月份和星期用手写体': 'Handwritten months and weekdays', '中文界面把「11 月」「周四」换成手写的 November、Thursday': 'Shows November, Thursday in a script font',
	'内容字体': 'Content font', '待办、期间、日程、笔记这些你写的内容用这款（中英文都是），界面文字不变；点开选本机装的字体，留空跟随 Obsidian 的界面字体': 'Used for your tasks, spans, events, and notes in any language. Interface text keeps its font. Choose an installed font, or leave blank to use the Obsidian interface font',
	'内容字体大小': 'Content font size', '手写体看着偏小时调大': 'Increase if a handwriting font looks small',
	'已删除': 'Deleted', '已归到 {p}': 'Moved to {p}', '归到项目…': 'Move to project…', '归到哪个项目': 'Move to which project', '不归任何项目': 'No project', '打开那天的日记': "Open that day's note", '删除': 'Delete',
	'红': 'Red', '橙': 'Orange', '黄': 'Yellow', '绿': 'Green', '青': 'Cyan', '蓝': 'Blue', '紫': 'Purple', '灰': 'Gray',
	'内容字体加粗': 'Bold content font', '手写体笔画太细时打开': 'Turn on if handwriting strokes look too thin',
	'日期数字字体': 'Date number font', '留空用界面字体': 'Leave blank to use the interface font',
	'（默认）': ' (default)', '不能为空': 'Cannot be empty', '周视图': 'Week view', '八格': 'Grid', '时间轴': 'Timeline', '八格：纸质手账那样两页八格；时间轴：写了钟点的待办和日程画成色块': 'Grid: two-page spread like a paper planner; Timeline: timed tasks and events as blocks', '改成时间轴': 'Switch to timeline', '改成八格': 'Switch to grid', '很差': 'Awful', '不太好': 'Bad', '一般': 'Meh', '不错': 'Good', '很好': 'Great', '侧栏大小': 'Sidebar size', '存储': 'Storage', '已添加日程': 'Event added', '日程': 'Event', '期间': 'Span', '新建日程': 'New event', '开始': 'Start', '结束': 'End', '日程写在': 'Events go under', '记成今日总结': "Save as today's summary", '已新建期间': 'Span created', '还没有本月目标': 'No goals this month', '新建期间': 'New span', '期间名称': 'Span name',
	'写一句今天的总结': 'One line about today', '这天没有日记': 'No daily note for this date',
	'写进今天日记的「今日总结」': "Saved to today's summary", '改到 {d}': 'Move to {d}', '打开月记': 'Open monthly note',
	'取自第一段': 'From the first paragraph', '待办 {a} / {b}': 'Tasks {a} / {b}', 	'打开手账时先看': 'Open planner on', '月记放在': 'Monthly notes folder',
	'月记命名': 'Monthly note format', '本月目标写在': 'Goals go under', '期间的标签前缀': 'Span tag prefix',
	'日记属性 tags 里带这个前缀的标签，连着几天就在月历上连成一条': 'Tags with this prefix on consecutive daily notes appear as a continuous bar in the month view',
	'视图': 'Views', '期间和日程': 'Spans and events', '今日总结写在': 'Summary goes under', '收起': 'Show less', '还有 {n} 条': '{n} more',
	'日记存储': 'Daily note storage', '跟随 Obsidian 核心「日记」插件': 'Follow Obsidian Daily notes', '由 LexDays 独立管理': 'Manage with LexDays',
	'日记放在': 'Daily notes folder', '日记命名': 'Daily note format', '日记模板': 'Daily note template',
	'周记模板': 'Weekly note template', '月记模板': 'Monthly note template',
	'选择库里的 Markdown 文件，新建时使用。留空用默认模板。可用 {{title}}、{{date}}、{{date:YYYY-MM}}、{{week}}、{{month}} 和 {{year}}。': 'Choose a Markdown file in your vault for new notes. Leave blank to use the default template. You can use {{title}}, {{date}}, {{date:YYYY-MM}}, {{week}}, {{month}} and {{year}}.',
	'日记默认标签': 'Default daily note tags', '周记默认标签': 'Default weekly note tags',
	'月记默认标签': 'Default monthly note tags', '项目笔记默认标签': 'Default project note tags',
	'习惯笔记默认标签': 'Default habit note tags',
	'多个标签用逗号分隔，写入新笔记开头的属性里。': 'Separate tags with commas to add them to the properties at the top of new notes.',
	'标签': 'Tags', '多个标签用逗号分隔': 'Separate tags with commas',
	'请检查模板开头的标签后重试': 'Check the tags at the top of the template and try again',
	'标签「{tag}」无效，可用 #手账 或 #手账/周记': '“{tag}” is not a valid tag. Try #journal or #journal/weekly.',
	'未启用核心日记时使用以下配置': 'Use these settings when Daily notes is disabled',
	'月度总结写在': 'Monthly review goes under', '高级': 'Advanced', '跳过的标题': 'Skip headings', '每行一个标题；留空表示不跳过': 'One heading per line; leave empty to skip none',
	// 项目页
	'项目': 'Projects', '所有项目': 'All projects', '打开项目': 'Open projects', '新建项目': 'New project', '查看项目': 'Show project',
	'新建项目「{n}」': 'Create project "{n}"', '输入名字，回车新建项目': 'Type a name and press Enter to create a project',
	'项目名': 'Project name', '还没有项目': 'No projects yet', '已新建项目 {p}': 'Project {p} created',
	'已有同名笔记，没有新建项目': 'A note with this name already exists; no project was created',
	'新项目放在': 'New projects folder', '进行中': 'Active', '暂停': 'Paused', '已完成': 'Done',
	'写一句目标': 'Describe the goal in one line', '截止': 'Due', '设截止日': 'Set due date',
	'{d} 截止': 'Due {d}', '{p} 截止': '{p} due', '今天截止': 'Due today', '还有 {n} 天': '{n} days left', '已超期 {n} 天': '{n} days overdue',
	'里程碑': 'Milestones', '里程碑 {a} / {b}': 'Milestones {a} / {b}', '时间 {p}%': 'Time {p}%',
	'添加里程碑': 'Add milestone', '已添加里程碑': 'Milestone added', '已完成 {n} 个': '{n} done',
	'做完 {n}': '{n} done', '没做完 {n}': '{n} open', '日程 {n}': 'Events {n}', '{n} 次': '{n} events', '{h} 小时': '{h} h',
	'最近 {d}': 'Last {d}', '{n} 天没动': 'No activity for {n} days', '全部': 'All', '只看没做完的': 'Open only',
	'没有日期': 'No date', '更早': 'Earlier', '还有 {n} 个': '{n} more',
	'配合 AI 工具使用': 'AI Skill', '安装 Skill': 'Install Skill',
	'让你的 AI 工具按 LexDays 格式登记项目、规划日程与愿望，并写进手账': 'Let your AI tool register projects, plan schedules, and write directly to your LexDays notes.',
	'帮我安装这个 LexDays Skill：{url}': 'Install this LexDays Skill for me: {url}',
	'直接发给你的 AI 工具': 'Send to your AI tool', '复制指令': 'Copy prompt', '已复制，发给你的 AI 工具即可安装': 'Copied. Send it to your AI tool to install.',
	'用终端一行安装': 'Install from the terminal', '复制命令': 'Copy command', '已复制': 'Copied', '已复制终端命令': 'Terminal command copied',
	'手动下载离线包': 'Download manually', '解压后放进 AI 工具的 Skills 文件夹': "Unzip it into your AI tool's skills folder.",
	'下载压缩包（zip）': 'Download zip', '无法复制，请手动选中文字复制': 'Could not copy. Select the text and copy it manually.',
	'日历同步（苹果 / 安卓）': 'Calendar sync (Apple / Android)',
	'在手账里显示手机日历的日程，也能把手账日程放进手机日历': 'Show phone calendar events in your planner, and add planner events to your phone calendar.',
	'已开启': 'On', '未开启': 'Off', '账户': 'Account', '开启日历同步': 'Enable calendar sync',
	'服务商': 'Provider', '其他日历服务': 'Other calendar service',
	'企业微信': 'WeCom', '飞书': 'Feishu / Lark', '钉钉': 'DingTalk',
	'在企业微信「日程 → 右上角设置 → 同步至其他日历」获取用户名和密码': 'In WeCom, open Calendar → Settings (top right) → Sync to other calendars to get your username and password.',
	'在飞书「设置 → 日历 → CalDAV 同步配置」生成专用用户名和密码': 'In Feishu, open Settings → Calendar → CalDAV sync to create a username and password for LexDays.',
	'在钉钉日历「日历设置 → CalDAV 同步」生成专用用户名和密码': 'In DingTalk Calendar, open Calendar settings → CalDAV sync to create a username and password for LexDays.',
	'登录 account.apple.com → 登录与安全 → App 专用密码，生成 16 位专用密码；账号填 Apple ID 邮箱': 'Sign in at account.apple.com → Sign-In and Security → App-Specific Passwords and create a 16-character password. Use your Apple ID email as the username.',
	'支持安卓 DAVx5、坚果云、Fastmail 等；安卓用户也可在企微/飞书/钉钉里开启同步到系统日历': 'Works with DAVx5 on Android, Jianguoyun, Fastmail, and similar services. On Android, you can also turn on system calendar sync in WeCom, Feishu, or DingTalk.',
	'服务器地址': 'Server address', '账号': 'Username', '密码': 'Password',
	'只保存在这台设备上，不写进笔记库': 'Saved only on this device, never in your vault.',
	'连接': 'Connect', '连接并获取日历列表': 'Connect and get calendars', '正在连接…': 'Connecting…',
	'找到 {n} 个日历': 'Found {n} calendars', '请先填写账号和密码': 'Enter your username and password first.',
	'请填写服务器地址': 'Enter the server address.',
	'账号或密码不对，请确认使用的是 Apple App 专用密码': 'Wrong username or password. Make sure you are using an Apple app-specific password.',
	'账号或密码不对，请确认在企业微信「日程 → 同步至其他日历」里复制了最新生成的密码': 'Wrong username or password. In WeCom, open Calendar → Sync to other calendars and copy the newest password.',
	'账号或密码不对，请确认使用的是飞书日历 CalDAV 专用用户名和密码': 'Wrong username or password. Make sure you are using the CalDAV username and password from Feishu Calendar.',
	'账号或密码不对，请确认使用的是钉钉日历 CalDAV 专用用户名和密码': 'Wrong username or password. Make sure you are using the CalDAV username and password from DingTalk Calendar.',
	'账号或密码不对，请检查用户名和密码': 'Wrong username or password. Check them and try again.',
	'连不上服务器，请检查网络和服务器地址': "Can't reach the server. Check your network and the server address.",
	'这个地址不是日历服务器，请检查服务器地址': "This address isn't a calendar server. Check the server address.",
	'找不到这个日历，请重新连接': 'Calendar not found. Connect again.',
	'有日程刚在别处改过，下次同步会再试': 'An event was just changed somewhere else. It will be tried again at the next sync.',
	'没有读到本地日程，为防误删，这次没有删除手机日历里的日程': 'No planner events were found, so nothing was deleted from your phone calendar this time.',
	'只支持 https:// 开头的地址': 'Only https:// addresses are supported.',
	'日历服务器暂时出错，稍后会自动重试': 'The calendar server had a problem. LexDays will try again later.',
	'显示的日历': 'Calendars to show', '推送到手机日历': 'Add to phone calendar', '推送日程到': 'Add events to',
	'不推送（只看外部日历）': "Don't add (view calendars only)",
	'建议在手机日历里新建一个叫 LexDays 的日历，插件只管理自己同步过去的日程，不会动你原有的日程': 'Create a calendar named LexDays on your phone first. LexDays only manages the events it adds there and never changes your other events.',
	'同步': 'Sync', '同步间隔': 'Sync every', '{n} 分钟': '{n} minutes', '同步状态': 'Status',
	'立即同步': 'Sync now', '同步中…': 'Syncing…', '还没有同步过': 'Not synced yet', '还没有保存密码': 'No password saved yet',
	'上次同步 {time}：取回 {a} 条': 'Last synced {time}: {a} received', '上次同步 {time}：取回 {a} 条，推送 {b} 条': 'Last synced {time}: {a} received, {b} sent',
	'上次同步 {time}：{error}': 'Last synced {time}: {error}',
	'来自「{name}」': 'From {name}',
	// 设置页（Item 167：五个页签）
	'常规': 'General', '默认视图': 'Default view', '周视图样式': 'Week view style', '今日侧栏': 'Today sidebar',
	'收集箱排除的文件夹': 'Inbox excluded folders', '每行一个': 'One per line', '多个用逗号分隔': 'Separate with commas',
	'版面与缩放': 'Layout and zoom', '纸本样式': 'Paper style', '周六用蓝，周日和节假日用红': 'Saturdays in blue; Sundays and holidays in red',
	'红色强调': 'Red accent', '月份和星期用英文手写体': 'Handwritten English months and weekdays', '用于月份和星期': 'Used for months and weekdays',
	'用于待办、日程、笔记等你写的内容；留空跟随界面字体': 'Used for your tasks, events, and notes. Leave blank to use the interface font.',
	'留空跟随界面字体': 'Leave blank to use the interface font', '色板与分类': 'Palette and categories', '新建期间时显示分类名': 'Show category names when creating a span',
	'项目笔记': 'Project notes', '总览页显示': 'Overview', '卡片与详情': 'Cards and details',
	'目录结构': 'Folder structure', '已有笔记留在原处': 'Existing notes stay where they are',
	'跨月的一周归到周四所在的月份；已有笔记不移动': "A week that spans two months goes under the month of its Thursday. Existing notes don't move.",
	'新习惯存到 {folder}；已有习惯留在原处': 'New habits go in {folder}. Existing habits stay where they are.',
	'当前路径': 'Current location', '周记与月记': 'Weekly and monthly notes', '习惯与日程': 'Habits and events',
	'连续几天的日记带同一个标签，月历上连成一条': 'When consecutive daily notes share the tag, the month view joins them into one bar',
	'留空用默认模板；可用 {{title}}、{{date}}、{{date:YYYY-MM}}、{{week}}、{{month}}、{{year}}': 'Leave blank to use the default template. You can use {{title}}, {{date}}, {{date:YYYY-MM}}, {{week}}, {{month}}, and {{year}}.',
	'AI 助手': 'AI assistant', '让 AI 工具把项目、日程和愿望写进手账': 'Let your AI tool add projects, events, and wishes to your planner.',
	'用终端安装': 'Install from the terminal', '手动下载': 'Download manually', '无法复制': "Couldn't copy",
	'扫描并预览': 'Scan and preview', '预览': 'Preview', '确认导入': 'Import',
	'只往对应日期的日记里加，原文件夹不动': 'Adds to the daily notes for those dates; the source folder stays unchanged.', '全天事件的结束日不含当天': 'All-day end dates are exclusive',
	'已导入 {n} 条': '{n} imported',
	// 连接页签
	'日历同步': 'Calendar sync', '外部日历的日程显示在周视图和月视图里': 'Show events from other calendars in the week and month views',
	'手动': 'Manually', '推回手机日历': 'Add events to phone calendar',
	'建议先在手机日历新建一个「LexDays」专属空日历再选它；只维护插件写入的日程，不碰原有日程': 'Create an empty calendar named “LexDays” on your phone first, then choose it here. LexDays only manages the events it adds and never touches your existing events.',
	'推送到': 'Add to', '选择日历': 'Choose a calendar', '其他连接': 'Other connections',
	'连接并获取日历': 'Connect and get calendars', '来源标签': 'Source label', '显示在每条日程旁': 'Shown next to each event',
	'只保存在本机钥匙串，不写进笔记库': 'Saved only in this device’s keychain, never in your vault.',
	'未连接': 'Not connected', '已选 {n} 个日历': '{n} calendars selected', '已选 {n} 个日历 · {m} 条': '{n} calendars · {m} events',
	'账号或密码不对': 'Wrong username or password', '连不上服务器': "Can't reach server", '同步出错': 'Sync error',
	'日历': 'Calendars', '删除此账号': 'Delete account', '本机保存的密码会一起清除': 'The password saved on this device is removed too.', '确认删除': 'Confirm delete',
	'滴答清单': 'TickTick', '类型': 'Type',
	'在滴答清单「设置 → 关联与导入 → 订阅滴答清单」开启并复制链接（只读）': 'In TickTick, open Settings → Integrations & Import → Calendar Subscription, turn it on, and copy the link (read-only).',
	'粘贴 .ics 或 webcal:// 链接': 'Paste an .ics or webcal:// link', '订阅链接': 'Subscription link', '请粘贴订阅链接': 'Paste the subscription link.',
	'正在添加…': 'Adding…', '更新': 'Update', '已更新，取到 {n} 条': 'Updated: {n} events', '启用': 'Enabled', '已暂停': 'Paused',
	'删除订阅': 'Delete subscription', '本机保存的链接会一起清除': 'The link saved on this device is removed too.',
	'链接已失效，请重新复制': 'This link no longer works. Copy it again.', '链接已失效': 'Link expired', '这个链接不是日历订阅': "This link isn't a calendar subscription.",
	'只支持 https:// 或 webcal:// 开头的链接': 'Only https:// or webcal:// links are supported.',
	'服务器或账号改了，请重新输入密码': 'The server or username changed. Enter the password again.', '请输入密码': 'Enter the password.',
	'已连接的日历': 'Connected calendars', '添加日历': 'Add calendar', '其他 CalDAV': 'Other CalDAV', 'URL 订阅': 'URL subscription', 'ICS 订阅': 'ICS subscription', '日历订阅': 'Calendar subscription',
	'服务器地址里不要带账号和密码': 'Don’t put a username or password in the server address.', '{n} 条': '{n} events',
	'添加子任务': 'Add subtask', '子任务': 'Subtask', '已添加子任务': 'Subtask added',
	'子任务 {d}/{n}': 'Subtasks {d}/{n}',
};

/** 中文原文就是键：从同一份词条导出双语字典，避免维护第二份键清单。 */
export const translations = {
	zh: Object.fromEntries(Object.keys(EN).map((key) => [key, key])),
	en: EN,
};

const PRESET_CATEGORIES = new Set(['工作', '生活', '个人']);

/** 只用于首装：分类 id 由首装语言固定，切换显示语言不改用户分类。 */
export function categoryNames(l: Lang): string[] {
	return ['工作', '生活', '个人'].map((key) => translations[l][key]!);
}

/** 外部日程行尾的来源简称：内置服务商用品牌简称，其他 CalDAV 服务叫「日历」，滴答清单订阅叫「滴答」，其他订阅叫「订阅」。 */
export function calendarSourceName(preset: string): string | undefined {
	const names: Record<string, [string, string]> = {
		wecom: ['企微', 'WeCom'], feishu: ['飞书', 'Feishu'], dingtalk: ['钉钉', 'DingTalk'], icloud: ['iCloud', 'iCloud'], custom: ['日历', 'Calendar'],
		dida365: ['滴答', 'TickTick'], ics: ['订阅', 'ICS'],
	};
	const pair = names[preset];
	return pair ? pair[lang === 'zh' ? 0 : 1] : undefined;
}

/** 内置预设分类名在界面显示层跟随当前语言（工作/生活/个人 → Work/Life/Personal），不改动已存 id 与用户自定义名。 */
export function displayCategoryName(name: string): string {
	return PRESET_CATEGORIES.has(name) ? t(name) : name;
}

/** 首装时固定目录命名；之后切换界面语言不改变存储路径。 */
export function folderDefaults(l: Lang) {
	return l === 'zh' ? { monthFolderFormat: 'YYYY年MM月', reviewFolder: '复盘' }
		: { monthFolderFormat: 'YYYY-MM', reviewFolder: 'Reviews' };
}

/** 新存储的语言默认名称；不翻译已有笔记或用户填写的路径和标题。 */
export const recurringFileNames = { zh: '重复日程.md', en: 'Recurring Events.md' };
export function storageDefaults(l: Lang) {
	return l === 'zh' ? {
		dailyFolder: '日记', weeklyFolder: '周记', monthlyFolder: '月记', habitFolder: '习惯', projectFolder: '项目',
		tasksHeading: '## 待办', notesHeading: '## 快速笔记', summaryHeading: '## 今日总结',
		focusHeading: '## 本周重点', goalsHeading: '## 本月目标', monthlySummaryHeading: '## 月度总结',
		scheduleHeading: '## 日程', spanPrefix: '期间/',
	} : {
		dailyFolder: 'Daily', weeklyFolder: 'Weekly', monthlyFolder: 'Monthly', habitFolder: 'Habits', projectFolder: 'Projects',
		tasksHeading: '## Tasks', notesHeading: '## Notes', summaryHeading: '## Summary',
		focusHeading: '## Focus', goalsHeading: '## Goals', monthlySummaryHeading: '## Monthly review',
		scheduleHeading: '## Events', spanPrefix: 'span/',
	};
}

/** 同一句中文在某处要换个英文说法：命令面板里的「新手引导」 */
const EN_IN: Record<'command', Record<string, string>> = {
	command: { '新手引导': 'Take the tour' },
};

/** 取当前语言的界面文字；没收录的原样返回（方便发现漏了哪句）。{n} 之类按 vars 替换 */
export function t(zh: string, vars?: Record<string, string | number>, context?: 'command'): string {
	let s = lang === 'zh' ? zh : (context ? EN_IN[context][zh] : undefined) ?? EN[zh] ?? zh;
	if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
	return s;
}

export function shortDateRange(start: string, end: string): string {
	const short = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
	return start === end ? short(start) : `${short(start)}–${short(end)}`;
}

export function yearHours(minutes: number): string {
	const hours = minutes / 60;
	return new Intl.NumberFormat(getLang(), { maximumFractionDigits: hours < 9.95 ? 1 : 0 }).format(hours);
}

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_EN_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_CN_SHORT = ['日', '一', '二', '三', '四', '五', '六'];

export const words = {
	monthEn: (m: number) => MONTHS_EN[m - 1] ?? '',
	monthEnShort: (m: number) => MONTHS_EN_SHORT[m - 1] ?? '',
	/** 图表上的月份小字：「12 月」/「Dec」 */
	monthShort: (m: number) => (getLang() === 'zh' ? `${m} 月` : MONTHS_EN_SHORT[m - 1] ?? ''),
	weekdayEn: (d: number) => WEEKDAYS_EN[d] ?? '',
	weekdayCn: (d: number) => WEEKDAYS_CN[d] ?? '',
	weekdayShort: (d: number) => t(WEEKDAYS_CN_SHORT[d] ?? ''),
	weekday: (d: number) => t(WEEKDAYS_CN[d] ?? ''),
	/** 窄表头（习惯格子）：中文「一」，英文只取首字母「M」，照纸质习惯表和苹果日历小月历 */
	weekdayNarrow: (d: number) => (getLang() === 'zh' ? (WEEKDAYS_CN_SHORT[d] ?? '') : (WEEKDAYS_EN[d] ?? '').charAt(0)),
	month: (m: number) => lang === 'zh' ? `${m} 月` : MONTHS_EN[m - 1] ?? '',
};

/** 侧栏月份与农历，由同一处控制显示语言。 */
export function todayMonth(month: number, lunar: string): string {
	return lang === 'zh' ? `${month} 月${lunar ? ' · 农历' + lunar : ''}` : words.monthEn(month);
}

/** 周区间也用于五年翻页：同月省略第二个月，跨年两端均写年份。 */
export function dateRange(a: string, b: string): string {
	const [y1, m1, d1] = a.split('-').map(Number) as [number, number, number];
	const [y2, m2, d2] = b.split('-').map(Number) as [number, number, number];
	if (lang === 'zh') {
		if (y1 !== y2) return `${y1} 年 ${m1} 月 ${d1} 日 – ${y2} 年 ${m2} 月 ${d2} 日`;
		if (m1 !== m2) return `${y1} 年 ${m1} 月 ${d1} 日 – ${m2} 月 ${d2} 日`;
		return `${y1} 年 ${m1} 月 ${d1} 日 – ${d2} 日`;
	}
	if (y1 !== y2) return `${words.monthEnShort(m1)} ${d1}, ${y1} – ${words.monthEnShort(m2)} ${d2}, ${y2}`;
	if (m1 !== m2) return `${words.monthEnShort(m1)} ${d1} – ${words.monthEnShort(m2)} ${d2}, ${y1}`;
	return `${words.monthEnShort(m1)} ${d1} – ${d2}, ${y1}`;
}

/** 时间线的年月标题：「2026 年 12 月」/「December 2026」；ym = 'YYYY-MM' */
export function yearMonth(ym: string): string {
	const [y, m] = ym.split('-').map(Number);
	return lang === 'zh' ? `${y} 年 ${m} 月` : `${words.monthEn(m ?? 1)} ${y}`;
}

/** 「11 月 27 日」/「Nov 27」 */
export function monthDay(ymd: string): string {
	const [, m, d] = ymd.split('-').map(Number);
	return lang === 'zh' ? `${m} 月 ${d} 日` : `${words.monthEnShort(m ?? 1)} ${d}`;
}
