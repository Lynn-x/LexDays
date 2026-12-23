# Release notes / 版本说明

## LexDays 1.5.0

### 中文

- **照片贴纸** 从日记里选照片，或一次导入多张照片，按拍摄日期贴进手账。可以抠图、调大小、在边上写字，也可以在「贴纸」页按月翻看。
- **书影音** 搜书名、片名、专辑名，或粘贴豆瓣、小宇宙链接，把作品和封面存进笔记库。书架有四种样式可选。记下读完、看完或听完的日期，周、月、年视图里就能看到小封面。桌面月历把封面放在日期旁，放不下时优先显示日期、农历和心情。
- **专注计时** 从待办或日程开始计时，也可以直接开始自由专注。支持正计时和倒计时。结束后，在周时间轴上对照原来的安排和实际用时。
- **每周回顾** 「本周重点」下方可以看周记里的「本周总结」，点开就能回到周记。总结里的粗体和链接也能显示了。想看看以前写过什么，可以在「五年」里选「随便翻一天」。
- **习惯和重复安排** 可以设成每隔几天打卡，或每周打卡几次。在习惯菜单里选「查看打卡记录」，就能回看每天的打卡情况。待办和日程都能设成每年重复。
- **项目和待办** 新建项目时可以一起建同名文件夹，归档时能把资料一起收好。在日记以外的笔记里，把日期链接放在待办开头或末尾，就能把待办排到那一天。日记里的链接和句子中间的链接仍然只作引用。
- **全年计划本 PDF** 把年历、愿望清单、月历和每周计划合成一本，点日期就能跳转。可以带上已有记录，也可以导出空白本，打印出来手写。
- **手账外观** 手账背景默认跟随 Obsidian 主题。切换浅色和深色主题时，纸张底色也会跟着变。
- **月视图** 滚动查看更多习惯，停下时会对齐整行。
- **手机布局** 各页按窄屏重新排过。上下滑动周时间轴时，日期和全天安排会留在顶部。长按钟点区，可以在按住的时段新建日程。「五年」一次看一天，左右滑动就能翻日子。
- **打开手账** 遇到读不到的笔记，其他笔记仍能正常显示，可以点「重试」重新读取。

在设置的「常规」里可以开启「启动时自动打开手账」。现在也能用手机号连接 iCloud 日历，点 LexVoice 会议日程的标题可以打开对应的会议纪要。需要 Obsidian **1.13.0** 或更新版本。书影音搜索、在线封面和可选贴纸资源的联网说明见[隐私声明](PRIVACY.md)。

### English

- **Photo stickers** Pick photos from daily notes or import several at once and place them by capture date. Cut out the subject, resize a sticker, add a caption along the edge, or browse your stickers by month.
- **Books, films and music** Search by title or paste a Douban or Xiaoyuzhou link to save an item and its cover in your vault. Choose from four shelf styles. Record when you finished a book, film or album to see its cover in Week, Month and Year. On desktop, Month shows covers next to dates when there’s room.
- **Focus timer** Start from a task or event, or focus without a task. Use a stopwatch or a countdown, then compare the time you spent with your plan on the weekly timeline.
- **Weekly review** Find your weekly summary under **Focus**. Select the summary to open your weekly note. Summaries now display bold text and links. In **5 Years**, choose **Random past day** to revisit an old entry.
- **Habits and repeats** Set a habit for every few days or a number of times per week. Choose **View check-in stats** from the habit menu to see your history. Tasks and events can now repeat yearly.
- **Projects and tasks** Create a folder with the same name as a new project and archive its files together. Outside daily notes, a date link at the beginning or end of a task can set its date. Links in daily notes or in the middle of a sentence remain references.
- **Full-year planner PDF** Keep your year, wish list, months and weeks in one PDF with clickable dates. Include your entries or print a blank copy to fill in by hand.
- **Appearance** The planner background follows your Obsidian theme by default, including when you switch between light and dark mode.
- **Month** Scroll through more habits and the list settles on a full row.
- **On phones** Pages have been rearranged for narrow screens. Dates and all-day items stay at the top as you scroll through the hours on the weekly timeline. Long-press a time slot to add an event there. In **5 Years**, swipe to move one day at a time.
- **Opening the planner** If a note fails to load, the others still appear. Choose **Retry** to load the missing notes again.

You can turn on **Open planner on startup** under **General** in settings. You can also connect to iCloud Calendar with a phone number and open LexVoice meeting notes from the event title. Requires Obsidian **1.13.0** or later. See [Privacy](PRIVACY.md) for details on media searches, online covers and optional sticker downloads.

### SHA-256

<!-- release-sha256:start -->
```text
eaca92efec626cb388108bfd6bd60abda9092b05a2140706d92d65e98c24b823  main.js
6179adcca0dad9073e71dfa8ee31b2191e43122f14a299b8d91dc94b040bf7fd  manifest.json
06c9449d782c9e67a711b1b7c9f6697d484bcdc02a493e8df7b0074cc55b8a4e  styles.css
```
<!-- release-sha256:end -->

## LexDays 1.4.1

### 中文

修复：首次开启「推回手机日历」开关时会自动弹回关闭、无法选择目标日历的问题。

### English

Fixed an issue where turning on "Push back to phone calendar" for the first time would snap back to off before you could pick a target calendar.

### SHA-256

<!-- release-sha256:start -->
```text
6ef6522e453847bdd8f3603665c4f71fcf27e1f701e058f052599559a106cc02  main.js
24c01aaebd9eede101f29aea7d7855b724f259c88f6dd129ea4ca0a1ff51155b  manifest.json
f5a6ccb1b217891e7ca8a85250fd7c7f3a350d3820f0b2b2440462015d29ebdc  styles.css
```
<!-- release-sha256:end -->

## LexDays 1.4.0

### 中文

- **同步日历**：可以同时连接 Apple iCloud、企业微信、飞书、钉钉和其他 CalDAV 日历，也能订阅滴答清单或任意日历链接。这些日程会显示在周时间轴、周视图和月视图里，每条后面标出来源。也可以把手账里的日程推送到手机上单独的一个日历。密码和订阅链接只存在这台设备的钥匙串里，不写进笔记库；服务器地址只接受 `https://`。
- **周时间轴更清爽**：去掉了重复的小时数字和密集的刻钟线，早上 9 点、中午 12 点、傍晚 6 点的线稍深一些。过去的日子变成浅灰，今天的日期用实心圆标出，当前时间用一枚红色小标签标出。日程块默认改成荧光笔样式，也可以在设置里换成彩墨框或格纹便签。几个日程时间重叠时，只有重叠的那一段变窄。有开始和结束时间的待办会带浅底色和细框。待办和日程的标签都放在项目那一行。一小时的日程也显示时间。改了项目，颜色跟着变。
- **子任务和更顺手的操作**：周视图、今天侧栏和 Todo 页默认展开子任务。在周视图添加待办时按 `Tab`，这一条就成为上一条的子任务。子任务就是 Markdown 里用 Tab 缩进的一行，改期时会跟着上一级一起移动。待办右键菜单更短了，今天侧栏去掉了悬停时多出来的对勾。Todo 页两栏之间的分割线可以拖动调宽，月视图里的项目名不再折行。
- **设置页分成五页**：常规、外观、连接、项目、存储。「连接」页列出 7 种日历来源，每种都写了设置步骤，在单独打开的设置窗口里也能正常使用。分类可以自己挑颜色，也可以直接输入色号。在快速笔记里输入 `#` 会提示分类和标签。按住 `Ctrl` 滚动鼠标滚轮可以调整手账和侧栏的字号。设置里新增安装 AI Skill 的入口，照着步骤就能装好。新手引导里补上了这几项新操作。
- **月视图和启动问题修复**：月视图不再只显示 3 个习惯，最多直接显示 5 行，更多的可以在格子里滑动查看，不出现滚动条。修复了习惯名折行后和下一行重叠、里程碑下方空出一大块的问题。周视图里今天的日期重新用实心圆标出。修复了 Obsidian 关闭期间在外部新建的项目笔记，重新打开后不显示的问题。

只有在你添加日历账号或订阅后，LexDays 才会联网，详见[隐私声明](PRIVACY.md)。需要 Obsidian **1.13.0** 或更新版本。

### English

- **Calendar sync**: connect Apple iCloud, WeCom, Feishu, DingTalk and other CalDAV calendars at the same time, or subscribe to TickTick or any calendar link. Their events appear in the week timeline, Week and Month views, each marked with where it came from. You can also send your planner events to a separate calendar on your phone. Passwords and subscription links stay in this device’s keychain and are never written to your vault. Server addresses must start with `https://`.
- **A cleaner week timeline**: repeated hour numbers and dense quarter-hour lines are gone; the 9 AM, noon and 6 PM lines are slightly darker. Past days turn light gray, today’s date sits in a solid circle and a small red label marks the current time. Events now look like highlighter strokes by default; switch to Ink frame or Grid sticky in Settings. When events overlap, only the overlapping part gets narrower. Tasks with a start and end time get a light fill and a thin outline. Tags on tasks and events sit on the project line. One-hour events keep their time. Changing an event’s project updates its color.
- **Subtasks and fewer clicks**: Week, the Today sidebar and the Todo page show subtasks by default. While adding a task in Week, press `Tab` to make it a subtask of the one above. A subtask is just a Tab-indented Markdown line and moves with its parent when rescheduled. The task context menu is shorter, and the extra check mark on hover in the Today sidebar is gone. Drag the divider between the two Todo columns to resize them; project names in Month no longer wrap.
- **Settings in five tabs**: General, Appearance, Connect, Projects and Storage. Connect lists 7 calendar sources, each with setup steps, and works in the separate settings window too. Pick any color for a category or type a color code. Type `#` in a quick note to get category and tag suggestions. Hold `Ctrl` and scroll to change the text size of the planner and sidebar. Settings now shows how to install the AI Skill, step by step. The welcome tour now covers these new shortcuts.
- **Month view and startup fixes**: Month shows all your habits instead of only 3, up to 5 rows at once; scroll inside the cell for more, with no scrollbar. Fixed habit names that wrapped and overlapped the next row, and a large gap below milestones. Today’s date in Week is in a solid circle again. Fixed project notes created outside Obsidian while it was closed not appearing after reopening.

LexDays only goes online after you add a calendar account or subscription; see [Privacy](PRIVACY.md). Requires Obsidian **1.13.0** or later.

### SHA-256

<!-- release-sha256:start -->
```text
51e9a7d63176ab0d0d475438826093bfe8617960e97f2ab97e9241353ddd488e  main.js
626fff98369487cca321529e5357fd8a6776a0ac356d8c72c20e7faf8675c89b  manifest.json
f5a6ccb1b217891e7ca8a85250fd7c7f3a350d3820f0b2b2440462015d29ebdc  styles.css
```
<!-- release-sha256:end -->

## LexDays 1.3.0

### 中文

- 从手账右边的 **Todo** 页签进入待办，用顶栏切换周、月、年和项目。周、月视图把待办和收集箱并排放。可以在上方添加待办，一键给收集箱里的待办排期，勾选后原地划掉。月视图可以查看各项目进度，点项目只看它的待办。年视图的 **My wishes 100** 把 100 条愿望列在一页，每年存成一篇独立的 Markdown 笔记，也可以导出为一张 A4。
- 日程可以每天、每个工作日、每周、每两周或每月重复，也能设结束日期。重复日程集中保存在 `重复日程.md`，未来的日记按需创建。拖动或删除时可以选「仅这一次」或「以后全部」，也可以一键撤销。重复待办也支持每两周一次。
- 待办和日程很多时，年视图也能更快打开。年视图以炭灰色衬线年份开头，宽屏上 12 个月排成四列三行。手写月名下可以读月度总结，高亮查看期间。底部用蓝橙色细带记录心情，每个习惯用 12 个方块显示各月的打卡情况。全年可以导出为一张 A4 海报。
- 周记和月记都可以选用自己的 Markdown 模板。
- 想把手账放在一起，可以把新笔记按月、周、日放进同一个总文件夹，也可以让新习惯放进去。以前的笔记留在原处，仍然能在手账里看到。
- 日记、周记、月记、项目和习惯可以分别设置默认标签。新建时会保留模板已有的标签。创建项目或习惯时，也可以直接添加标签。
- 项目可以单独选分类。链接到项目的记录会沿用分类颜色并计入分类统计，原有项目标签可以保留。修改分类时，像 `#工作/周报` 这样的子标签也会保留。

需要 Obsidian **1.13.0** 或更新版本。

### English

- Open **Todo** on the right edge of the planner and use the top bar to switch between Week, Month, Year and Projects. Week and Month put tasks beside the inbox. Add a task at the top, schedule an inbox task in one click, or check off a task and see it crossed out in place. In Month, see each project’s progress and select a project to see its tasks. In Year, **My wishes 100** shows all 100 wishes on one page. Each year has its own Markdown note and fits on one A4 sheet when exported.
- Events can repeat daily, on weekdays, weekly, every two weeks or monthly, with an optional end date. They share one note, `Recurring Events.md`, so future daily notes are created only when needed. When moving or deleting an event, choose **This occurrence** or **This and future occurrences**. Either change can be undone in one click. Tasks can now repeat every two weeks too.
- Year view opens faster in planners with lots of tasks and events. The year appears in charcoal serif type. On a wide screen, twelve months sit in four columns and three rows, with handwritten month names, monthly reviews and highlighted spans. A narrow blue-to-orange strip shows mood across the year, and each habit has a square for every month. Export the whole year as a one-page A4 poster.
- Choose your own Markdown templates for weekly and monthly notes.
- Keep new planner notes in one parent folder, arranged by month, week and day. New habits can share that folder too. Earlier notes stay in their original folders and remain visible in the planner.
- Set default tags separately for daily, weekly, monthly, project and habit notes. New notes keep the tags from your template as well. You can also add tags when creating a project or habit.
- Give a project its own category and keep its existing tags. Entries linked to the project use its category color and count toward that category’s totals. Changing a category now keeps nested tags such as `#work/weekly-report`.

Requires Obsidian **1.13.0** or later.

### SHA-256

<!-- historical-sha256:start -->
```text
3ec1fa31b7e3bc30deb567ee0d1ddbcc9d8cf1c58e1464f71098dea5c386d7e3  main.js
7e21daa1f5c96949cdecbbf5a76dc7548651e605589c8fa2860f6e240692cf5b  manifest.json
9a9fe2f484fe0614ff25f0fe1d42c18eedebef6fcc7893954cedeadcf5ebb3c3  styles.css
```
<!-- historical-sha256:end -->

## 1.2.1

### 中文

- 修复部分主题或中文字体回退下，导出 PNG 的年度分区标题、期间名称末字换行、重叠的问题。
- 导出时保持项目双图并排，日期范围仍在统计行右侧。

需要 Obsidian **1.13.0+**。更新时只替换 `main.js`、`manifest.json`、`styles.css`，保留 `data.json` 和所有笔记。

### English

- Fixed PNG exports where Chinese section headings or span names wrapped at the last character and overlapped under some themes or fallback fonts.
- Project exports keep the two charts side by side and the date range on the right of the statistics row.

Requires Obsidian **1.13.0+**. Replace only `main.js`, `manifest.json`, and `styles.css`; keep `data.json` and all notes.

### SHA-256

<!-- historical-sha256:start -->
```text
c30b4a4e59606cdd74d6cd4df45b701ec9c642c880551645bc41f3055883d6e1  main.js
ad34b5bd353c95d3ce1ed76cf4723ad2b7300160341beeefa0f8fef55681b821  manifest.json
5890e40114d73742a9eaf889894389cc292f55d236ee49a3d68fd1625862cf3d  styles.css
```
<!-- historical-sha256:end -->

## 1.2.0

### 中文

- 新增年视图：一页看全年刻度与时间占比、12 × 31 蓝橙心情与记录点阵、习惯全年打卡、期间和 12 个月总结首句。点没有日记的日期会打开对应周，不会新建空笔记。
- 年视图「更多 → 导出…」默认选择本年，可保存为 2262 × 3200 竖版高清 PNG 或单页 A4 竖版 PDF。桌面原生 PDF 保留可选中文字和矢量图形；移动端及原生打印不可用时使用图片 PDF。
- 窄屏顶栏把周、月、年、五年、项目收在视图下拉菜单里。
- LexDays 已在官方社区插件市场上架。在 Obsidian「设置 → 第三方插件 → 社区插件市场」搜索 LexDays，安装并启用即可。

需要 Obsidian **1.13.0+**。更新时只替换 `main.js`、`manifest.json`、`styles.css`，保留 `data.json` 和所有笔记。

### English

- Added Year view: see the year's timeline and time shares, a 12 × 31 grid of blue-to-orange mood and entry dots, habit check-ins, spans, and the opening sentence of each monthly review. A date without a daily note opens its week without creating a note.
- In Year view, **More → Export…** selects **This year** by default. Save a 2262 × 3200 portrait PNG or a single portrait A4 PDF. Native desktop PDFs keep selectable text and vector graphics; mobile and fallback PDFs use image pages.
- On narrow screens, Week, Month, Year, Five-year and Projects are available from a view dropdown.
- LexDays is available in the official community plugin directory. In Obsidian, open **Settings → Community plugins → Browse**, search for **LexDays**, then install and enable it.

Requires Obsidian **1.13.0+**. Replace only `main.js`, `manifest.json`, and `styles.css`; keep `data.json` and all notes.

### SHA-256

<!-- historical-sha256:start -->
```text
b2e8ed247603e8bcf6b3e1e34906140e67ba75a5a9a35b239c7a674bcddc8a78  main.js
1116d9a8427435e6ca442fe1b8b4bf7207b62ae253e765b212f23808b72ed551  manifest.json
1f8fdde39623eed3ea0d9cb11cf95a4a02f29a60eda3822b327f279f5165f30d  styles.css
```
<!-- historical-sha256:end -->

## 1.1.1

### 中文

- 修复部分第三方主题声明了未加载或缺失字体时，导出图片等待后失败的问题。导出异常会提示具体原因。
- 周八格和时间轴的「本周重点」支持悬停点击行尾删除按钮，或清空后保存，同步删除周记对应行，支持撤销。移除多余的路径猜测提示。

需要 Obsidian **1.13.0+**。更新时只替换 `main.js`、`manifest.json`、`styles.css`，保留 `data.json` 和所有笔记。

### English

- Fixed image exports failing after a wait when a third-party theme declares fonts that are missing or have not loaded. Export errors now show a specific reason.
- In the weekly grid and timeline, hover over a Weekly focus entry to delete it, or clear its text and save. This removes the corresponding line from the weekly note and supports undo. Removed unnecessary path suggestions.

Requires Obsidian **1.13.0+**. Replace only `main.js`, `manifest.json`, and `styles.css`; keep `data.json` and all notes.

### SHA-256

<!-- historical-sha256:start -->
```text
4c1772ae29f1278873a1fd8aabd8b94ee63e42e95172f3fd1481792a15203722  main.js
3577136c24670c23311b65ef129f7ac6b9629c96734e8479a22c2b3e0792ba03  manifest.json
7f1ae6d019a3d184dfec02ac412f10b624a780ee572d47c72a2b6450c2a17b1f  styles.css
```
<!-- historical-sha256:end -->

## 1.1.0

### 中文

这次更新让手账可以导出，也让已有日历和周记更容易接着用。

#### 手账图片与多页 PDF

- 在手账「更多 → 导出…」中，把周八格、周时间轴、月历或项目页保存为高清 PNG、PDF。
- 选日期范围，把周页、月页放进同一份 PDF，最多 12 个月、66 页。周起始日跟随设置，长内容完整展开；短页适配 A4 横页，长页继续分页。
- 图片保留当前主题；PDF 使用浅色页面。桌面原生打印可用时，PDF 保留可选中文字与矢量图表；移动端及打印不可用时使用图片 PDF。
- 文件保存到库内附件目录，重名不覆盖；导出不改笔记正文。

#### 保留 Full Calendar 历史

- 在存储设置选择 Full Calendar 事件文件夹，先扫描预览，再确认导入支持的日程、跨天期间和重复待办。
- 原文件保留，备注可通过来源双链打开；已有导入会跳过，不支持的记录列在预览里，整次写入可撤销。
- 除了独立事件文件夹的预览导入，日记内的 `[startTime::]` / `[endTime::]` / `[allDay::]` 内联语法、`YYYY/YYYY-MM/` 年月子目录里的历史日记，以及旧总结标题别名，都能免改直读。
- 继续兼容 Day Planner 的钟点日程写法与 Periodic Notes 的首次周记配置，不需要先改写旧笔记。

#### 打开就能开始

- 桌面首次安装同时打开周手账与侧栏「今天」；已有安装不额外开页。新手引导共 12 步（新增「本周重点」说明，演示过程不改动库内真实笔记）。
- 周记「本周重点」、月记「本月目标」下直接写普通段落，也能显示在手账里；列表和复选框继续可用，编辑沿用原行格式。
- 本周重点为空、但同周周记可能在其他目录时，可以直接打开候选笔记或检查存储设置，不会自动移动文件。

需要 Obsidian **1.13.0+**，与 1.0.3 相同。更新时只替换 `main.js`、`manifest.json`、`styles.css`，保留 `data.json` 与所有笔记。

### English

This update adds planner exports and makes it easier to keep using existing calendar and weekly notes.

#### Planner images and multipage PDFs

- Use **More → Export…** to save a weekly spread, Week Timeline, month or project page as a high-resolution PNG or PDF.
- Choose a date range to collect weekly and monthly pages into one PDF, up to 12 months and 66 pages. Your week-start setting is preserved. Content expands in full; short pages fit one landscape A4 sheet and longer pages continue across sheets.
- PNG follows your current theme. PDF uses light pages. When native desktop printing is available, PDFs keep selectable text and vector charts; mobile and fallback PDFs use image pages.
- Exports create new attachments without overwriting existing files or changing your notes.

#### Keep Full Calendar history

- Select a Full Calendar event folder in Storage settings, preview the scan, then import supported events, multi-day spans and repeating tasks.
- Source files stay intact. Links retain access to source notes, existing imports are skipped, unsupported records appear in the preview, and the whole import can be undone.
- In addition to previewing imports from a dedicated event folder, LexDays reads `[startTime::]` / `[endTime::]` / `[allDay::]` inline fields in daily notes, historical notes in `YYYY/YYYY-MM/` subfolders, and legacy summary heading aliases without changes to your notes.
- Day Planner time-entry formats and the initial import of Periodic Notes weekly settings remain compatible, without rewriting old notes first.

#### Start with the planner open

- A fresh desktop install opens the weekly planner and Today sidebar together. Existing installations keep their workspace. The 12-step guide now includes Weekly focus and demonstrates each feature without changing the real notes in your vault.
- Weekly focus and monthly goals read plain paragraphs under their configured headings as well as lists and checkboxes. Edits preserve the original line format.
- If weekly focus is empty and a matching weekly note may be elsewhere, open that note or check Storage settings. LexDays does not move it automatically.

Requires **Obsidian 1.13.0+**, unchanged from 1.0.3. When updating, replace only `main.js`, `manifest.json` and `styles.css`; keep `data.json` and all notes.

### SHA-256

<!-- historical-sha256:start -->
```text
74f410496fcb3e5e18a03398751f3e25b0f4f9a27c64390e300cf7f86af415e5  main.js
913a4421714476eba54acbdd53565b9c8ef836e57fa12c8a61758a3fed10ed3b  manifest.json
9607b8fff861b57ae28a1fcffa7a8ed68bea7d6fed47dba060f08a84144ad36c  styles.css
```
<!-- historical-sha256:end -->

## 1.0.3

### English

- Follow Obsidian's language throughout the planner, Today sidebar, settings, menus and first-run guide. Built-in category labels also display in English in existing Chinese setups; stored tags, custom names and notes stay unchanged.
- Use the paper-style mini calendar for date selection and a 24-hour HH:mm time input for events, independent of the operating system's regional date and time controls.
- Enlarge the eyes and mouths on hand-drawn mood stickers by 32% for clearer expressions.
- Give the English and Chinese guides separate banners and screenshots. The English guide now illustrates the month spread, monthly goals, spans, mood stickers and habit check-ins.
- Install the same three plugin files: main.js, manifest.json and styles.css. GitHub Actions generates build provenance attestations; SHA-256 checksums are listed below.

### 中文

- 手账、今天侧栏、设置、菜单和首次引导完整跟随 Obsidian 语言。旧中文配置中的内置分类也可显示为英文，已存储标签、自定义名称和笔记保持原样。
- 日期统一使用纸本迷你日历，日程时间使用 24 小时制 HH:mm 输入，不受操作系统日期与时间区域格式影响。
- 手绘简笔画心情贴纸的眼睛与嘴巴放大 32%，表情更清晰。
- 中英文指南分别使用各自的头图与实机截图；中文头图更新副标题，英文指南展示月视图、月目标、期间、心情贴纸与习惯打卡。
- 仍只需安装 main.js、manifest.json、styles.css 三件套，GitHub Actions 提供构建来源证明，SHA-256 校验值见下方。

### SHA-256

<!-- historical-sha256:start -->
```text
3e3d40398b23a25f4a02102dad5fd05684da03f25d92a559c691c19e30bb7609  main.js
c25f02f58e29452979c10839b9e2ae3c917d54a699708770556b9cdd0b014f10  manifest.json
99db8b64942e01a7c44a8900658f49b15ea73cd5c503f2d069cac7863e3b5b73  styles.css
```
<!-- historical-sha256:end -->

## 1.0.2

### English

- Show a hand-drawn mood sticker at the upper right of each month-view date header, replacing the full-cell mood tint. The compact sticker uses a 2.15em size.
- Update the mood step in the first-run guide to describe the stickers in Month and 5 Years.
- Add the new LexDays banner and five screenshots covering the weekly spread with Today, weekly timeline, five-year diary, project overview and project detail. Both READMEs use full image URLs.
- Install the same three plugin files as before. This release includes GitHub build provenance attestations and the SHA-256 checksums below.

### 中文

- 月视图取消整格心情底色，改在日期顶栏右上角显示手绘心情小表情，紧凑尺寸为 2.15em。
- 首次引导的心情步骤同步说明月视图与「五年」中的表情贴纸。
- 加入 LexDays 宣传主图和五张界面实机图，介绍周八格与今天侧栏、周时间轴、五年同日、项目总览和项目详情，两份 README 均使用完整图片地址。
- 仍只需安装插件三件套，本次发布附 GitHub 构建来源证明，SHA-256 校验值见下方。

### SHA-256

<!-- historical-sha256:start -->
```text
55648871c913472e9f0f11e1fc2f13d0bb1d64f272fa63d3730fc7dcd5f487b2  main.js
f195c9505bd8e5595faa88d4702d14350ab9e2a27f6a959015bd86e01cd63099  manifest.json
5693c52c193c4b7bae320314beac32a645f30345cb59ca87f454e68ab6b9f44c  styles.css
```
<!-- historical-sha256:end -->

## 1.0.1

### English

- Use Obsidian's CSS and element APIs for font suggestions, settings, project menus and tooltips, and the guided tour.
- Narrow the host date and daily-note configuration types; safely ignore malformed core daily-note options.
- Keep the repository license as the standard MIT text. Font licenses remain in the third-party notices.
- Publish the three plugin files with GitHub build provenance attestations. SHA-256 checksums are listed below.

### 中文

- 字体建议、设置、项目菜单与提示、新手引导统一使用 Obsidian 的样式和元素接口。
- 明确日期与核心日记配置的读取类型，异常配置安全回退。
- LICENSE 保留标准 MIT 原文，字体授权继续见第三方声明。
- Release 仅提供插件三件套，并附 GitHub 构建来源证明；SHA-256 校验值见下方。

### SHA-256

<!-- historical-sha256:start -->
```text
2185cc799e9ce43178ec5d1e7ae2331f37a238af7c558206a3eac4b4ea73a8d2  main.js
925ba105253264bbb78e53751da2bdd5a9f85e0208f7a03af8fbbe5dee362709  manifest.json
7da6b5f41315b6503cadd2dd80ba512cf99e6058b63030f6d0578c3d9e1ceeb4  styles.css
```
<!-- historical-sha256:end -->

## 1.0.0

Initial release. Community-directory availability depends on listing approval.

### English

- Use LexDays on its own: daily notes, tasks, quick notes, events, multi-day spans, habits, moods, summaries and projects need no other community plugin.
- Keep the Today sidebar open for due and overdue tasks, an undated inbox, habits and a quick-note timeline. Use the same composer for tasks, quick notes and daily summaries; choose a mood beside it.
- Plan a week in an eight-cell spread or an hourly timeline. Draw multi-day highlighter spans, create timed events and drag events or tasks to reschedule them.
- View the month with goals, spans, events and moods. Compare the same date across five years with bullet summaries and hand-drawn mood stickers.
- See Projects in four sections: key figures, an eight-week stacked chart with project time shares, upcoming milestones and events, and the project list with next tasks. Switch between hours and completed tasks, highlight projects across charts, or hide individual modules. Detail pages include an activity heatmap, trends and a milestone track. Dates use a paper-style picker.
- Organize new daily, weekly and monthly notes in month → week → day folders, or keep a flat layout. Existing notes remain in place; an ISO week belongs to the month containing its Thursday.
- Choose Follow theme, Paper watercolor, Chinese classic or Morning mist. Categories connect top-level tags with colors; linked tasks and events can inherit their project's category.
- Read and write Chinese or English note properties while preserving existing keys. Repeating tasks support daily, weekday, weekly and monthly options.
- Keep everything local. Writes check the original text, ordinary checkboxes can be toggled back, and other edits offer Undo. The plugin makes no network requests and includes no telemetry.

Requires Obsidian 1.13.0 or later. The interface supports English and Simplified Chinese. Desktop and mobile use the same planner layout.

Install `main.js`, `manifest.json` and `styles.css` from the same release. Keep your existing `data.json` when updating. See the [README](README.md) and [privacy statement](PRIVACY.md).

### 中文

- 不用安装其他第三方插件，就能管理日记、待办、快速笔记、日程、期间、习惯、心情、总结和项目。
- 侧栏「今天」汇集今天与已过期待办、无日期收集箱、习惯和快速笔记时间轴。底部输入框可写待办、快速笔记或今日总结，旁边直接选心情。
- 周视图可切换八格和钟点时间轴。横拖日期画荧光笔期间，按钟点建日程，拖动待办或日程改期。
- 月视图汇集本月目标、期间、日程和心情。五年同日并排回看分点总结和手绘简笔画心情贴纸。
- 项目总览分四段：关键数字、近 8 周跨项目堆叠柱图与投入占比、近期里程碑与日程、附下一条待办的项目列表。可切换投入时长与完成待办数，联动高亮项目，按需隐藏各模块。详情页提供热力图、投入趋势和里程碑刻度线，日期用纸感日历选择器。
- 新日记支持月→周→日嵌套，也可保持平铺。已有笔记不搬动；完整 ISO 周归入周四所在月份。
- 提供跟随主题、纸本水彩、中国传统色和晨雾柔彩四套配色。分类用一级标签关联颜色，待办和日程可继承所链接项目的分类。
- 中英文笔记属性均可读写，保留已有键名。重复待办支持每天、工作日、每周、每月。
- 全部数据本地保存。写回先核对原文，普通勾选可再次点击还原，其他改动提供撤销。插件零网络请求、零遥测。

需要 Obsidian 1.13.0 或更新版本，界面支持简体中文和英文。桌面和移动端使用同一套手账布局。

安装时从同一版本下载 `main.js`、`manifest.json`、`styles.css`。更新时保留已有 `data.json`。详见[中文说明](README.zh-CN.md)与[隐私声明](PRIVACY.md)。
