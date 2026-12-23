# LexDays 设置与笔记路径

LexDays 的设置存在 `<库>/<配置目录>/plugins/lexdays/data.json`。配置目录默认是 `.obsidian`，用户可以在 Obsidian 里改成别的名字（例如 `.obsidian-mobile`），先列出库根目录下以 `.` 开头、含 `plugins/lexdays/data.json` 的文件夹；有多个时问用户用哪个。

只读这个文件；唯一可以改的是第 8 节的分类和配色，而且要用户确认。

## 1. 关键字段

| 字段 | 含义 | `data.json` 缺这一项时 |
|---|---|---|
| `folderLayout` | 目录方式：`flat` 平铺、`nested` 按月→周→日、`shared` 按月→周→日并放进一个总文件夹 | `flat` |
| `dailyMode` | `core`：日记位置跟随 Obsidian 核心「日记」插件；`independent`：用下面三项 | `core` |
| `dailyFolder` / `dailyFormat` / `dailyTemplate` | 日记文件夹、文件名格式、模板路径 | `日记` / `YYYY-MM-DD` / 空 |
| `monthFolderFormat` | 嵌套时月文件夹名格式 | `YYYY年MM月`（英文 `YYYY-MM`） |
| `sharedFolder` | `shared` 时的总文件夹 | `LexDays` |
| `habitsInSharedFolder` / `sharedHabitFolderName` | `shared` 时习惯是否也放进总文件夹，以及子文件夹名 | `false` / `习惯`（英文 `Habits`） |
| `weeklyFolder` / `weeklyFormat` | 平铺时的周记文件夹、文件名格式 | 空 / `GGGG-[W]WW` |
| `monthlyFolder` / `monthlyFormat` | 平铺时的月记文件夹、文件名格式；也决定 My 100 的位置 | 空 / `YYYY-MM` |
| `habitFolder` | 习惯文件夹 | `习惯` |
| `projectFolder` | 项目目录，留空表示库根目录 | `项目` |
| `createProjectFolder` | 新建项目时创建同名文件夹 | `false` |
| `recurringFile` | 重复日程文件；空表示按默认位置 | 空 |
| `tasksHeading` / `scheduleHeading` / `notesHeading` / `summaryHeading` | 日记里的待办、日程、快速笔记、今日总结标题 | `## 待办` / `## 日程` / `## 快速笔记` / `## 今日总结` |
| `focusHeading` / `weeklySummaryHeading` / `goalsHeading` / `monthlySummaryHeading` | 周记重点、本周总结、月记目标、月度总结标题 | `## 本周重点` / `## 本周总结` / `## 本月目标` / `## 月度总结` |
| `spanPrefix` | 期间标签前缀 | `期间/` |
| `skipHeadings` | 这些标题下的待办不读 | `["## 今日会议概要"]` |
| `categories` | 分类列表，每项 `{ "id", "name", "color" }`；`id` 是写进笔记的标签 | 工作 / 生活 / 个人 |
| `dailyNoteTags` / `weeklyNoteTags` / `monthlyNoteTags` / `projectNoteTags` / `habitNoteTags` | 新建这类笔记时加进属性 `tags` 的标签，空格或逗号分隔 | 空 |
| `language` | 旧版本留下的值，不决定界面语言 | `auto` |

界面语言跟随 Obsidian，不在 `data.json` 里。判断语言看已有标题：`tasksHeading` 是 `## Tasks` 就是英文。

## 2. 没有 `data.json` 时

说明插件还没在这个库里启用过。先请用户在 Obsidian 里启用一次 LexDays，插件会写出 `data.json`。用户不方便时，按首次安装的默认值推导（中文）：

<!-- contract: first-install -->
```json
{
  "folderLayout": "nested",
  "dailyMode": "independent",
  "dailyFolder": "日记",
  "dailyFormat": "YYYY-MM-DD",
  "monthFolderFormat": "YYYY年MM月",
  "weeklyFolder": "复盘",
  "monthlyFolder": "复盘",
  "habitFolder": "习惯",
  "projectFolder": "项目",
  "createProjectFolder": false,
  "sharedFolder": "LexDays",
  "tasksHeading": "## 待办",
  "scheduleHeading": "## 日程",
  "notesHeading": "## 快速笔记",
  "summaryHeading": "## 今日总结",
  "spanPrefix": "期间/"
}
```

英文首次安装：`Daily`、`YYYY-MM`、`Reviews`、`Habits`、`Projects`、`## Tasks`、`## Events`、`## Notes`、`## Summary`、`span/`。如果 Obsidian 核心「日记」插件开着，首次安装是 `dailyMode: core`。

## 3. 日记文件夹从哪来

1. `dailyMode` 是 `core`，并且 `<配置目录>/core-plugins.json` 里 `daily-notes` 开着：读 `<配置目录>/daily-notes.json` 的 `folder`、`format`（空时 `YYYY-MM-DD`）、`template`。
2. 否则用 `dailyFolder`、`dailyFormat`、`dailyTemplate`。
3. `folderLayout` 是 `shared` 时，新日记的根文件夹换成 `sharedFolder`。

下文把这一步得到的文件夹叫「日记根」。

## 4. 各类笔记的路径

日期格式用 Moment.js 写法：`YYYY` 年、`MM` 月、`DD` 日、`GGGG` ISO 周所在年、`WW` ISO 周数，方括号里是原样文字。

| 笔记 | `flat` | `nested` | `shared` |
|---|---|---|---|
| 日记 | `日记根/<日期>.md` | `日记根/<月>/<YYYY-Www>/<日期>.md` | `sharedFolder/<月>/<YYYY-Www>/<日期>.md` |
| 周记 | `weeklyFolder/<周>.md`（空则用日记根） | 与当周日记同一文件夹 | 与当周日记同一文件夹 |
| 月记 | `monthlyFolder/<月>.md`（空则用日记根） | `日记根/<月>/<月>.md` | `sharedFolder/<月>/<月>.md` |
| 重复日程 | `recurringFile`；空则 `日记根/重复日程.md`（英文 `Recurring Events.md`） | 同左 | `sharedFolder/重复日程.md` |
| My 100 | `monthlyFolder/YYYY-My100.md`；`monthlyFolder` 空时放在月记所在文件夹 | 同左 | 同左 |
| 习惯 | `habitFolder/<名称>.md` | 同左 | `habitsInSharedFolder` 为 `true` 时 `sharedFolder/sharedHabitFolderName/<名称>.md`，否则同左 |
| 项目 | 默认 `projectFolder/<名称>.md`，开启 `createProjectFolder` 后新建到 `projectFolder/<名称>/<名称>.md` | 同左 | 同左 |
| 收集箱 | 库根目录 `LexDays Inbox.md` | 同左 | 同左 |

- 嵌套时，日记和周记放进**这一周的周四**所在月份的文件夹；周文件夹名是 ISO 周 `YYYY-Www`。月记放在它自己的月份。
- 新建之前先找已有文件：同一天的日记如果已经在别的位置（旧的平铺位置、`YYYY-MM` 或 `YYYY年MM月` 月文件夹），一律用已有的那篇，不新建第二篇。重复日程文件也一样：日记根下已经有 `重复日程.md` 或 `Recurring Events.md` 就用它。
- 「项目 → 项目笔记」中的「新项目放在」和「新建项目时创建同名文件夹」分别对应上述两个字段。两种布局可同时使用，切换开关不移动已有项目。项目目录和固定的 `归档/` 子目录只认直属笔记及一层同名主页。库根的平铺笔记和目录外的旧项目要有 `type: 项目` 或 `type: project`。旧归档仍归档，同名项目文件夹里的其他文档不单列。具体规则见 `markdown-rules.md` 第 4 节。
- `data.json` 没写 `projectFolder`、库里没有默认的 `项目` 文件夹，而已有项目笔记都集中在别的文件夹时，不要直接新建 `项目/`，在预览里问用户放进已有的项目文件夹还是默认文件夹。

## 5. 推导示例

以下示例都按 `dailyMode: independent`、中文界面。`base` 是首次安装的默认值（上面第 2 节），每个预设只列和它不同的字段。

<!-- contract: path-presets -->
```json
{
  "nested": {},
  "flat": { "folderLayout": "flat" },
  "flat-empty": { "folderLayout": "flat", "weeklyFolder": "", "monthlyFolder": "" },
  "shared": { "folderLayout": "shared", "sharedFolder": "手账", "habitsInSharedFolder": true },
  "nested-en": { "language": "en" }
}
```

<!-- contract: path-table -->
| 预设 | 笔记 | 日期 | 路径 |
|---|---|---|---|
| nested | 日记 | 2026-09-07 | 日记/2026年09月/2026-W37/2026-09-07.md |
| nested | 日记 | 2026-03-30 | 日记/2026年04月/2026-W14/2026-03-30.md |
| nested | 周记 | 2026-09-07 | 日记/2026年09月/2026-W37/2026-W37.md |
| nested | 月记 | 2026-03-30 | 日记/2026年03月/2026-03.md |
| nested | 重复日程 | - | 日记/重复日程.md |
| nested | My 100 | 2026 | 复盘/2026-My100.md |
| nested | 习惯 | - | 习惯 |
| nested | 项目 | - | 项目 |
| nested | 收集箱 | - | LexDays Inbox.md |
| flat | 日记 | 2026-09-07 | 日记/2026-09-07.md |
| flat | 周记 | 2026-09-07 | 复盘/2026-W37.md |
| flat | 月记 | 2026-09-07 | 复盘/2026-09.md |
| flat | 重复日程 | - | 日记/重复日程.md |
| flat | My 100 | 2026 | 复盘/2026-My100.md |
| flat-empty | 周记 | 2026-09-07 | 日记/2026-W37.md |
| flat-empty | 月记 | 2026-09-07 | 日记/2026-09.md |
| flat-empty | My 100 | 2026 | 日记/2026-My100.md |
| shared | 日记 | 2026-09-07 | 手账/2026年09月/2026-W37/2026-09-07.md |
| shared | 周记 | 2026-09-07 | 手账/2026年09月/2026-W37/2026-W37.md |
| shared | 月记 | 2026-09-07 | 手账/2026年09月/2026-09.md |
| shared | 重复日程 | - | 手账/重复日程.md |
| shared | My 100 | 2026 | 复盘/2026-My100.md |
| shared | 习惯 | - | 手账/习惯 |
| nested-en | 日记 | 2026-09-07 | Daily/2026-09/2026-W37/2026-09-07.md |
| nested-en | 周记 | 2026-09-07 | Daily/2026-09/2026-W37/2026-W37.md |
| nested-en | 重复日程 | - | Daily/Recurring Events.md |
| nested-en | My 100 | 2026 | Reviews/2026-My100.md |
| nested-en | 习惯 | - | Habits |
| nested-en | 项目 | - | Projects |

注意 `shared` 的 My 100：`monthlyFolder` 不为空时仍放在 `monthlyFolder`，不进总文件夹。

## 6. 新建笔记时加的标签

新建日记、周记、月记、项目、习惯时，把对应 `*NoteTags` 里的标签并进属性 `tags`：已有的不重复，原有成员和顺序不动。没有属性区时新建一个 `tags` 属性。

## 7. 模板

`dailyTemplate`（或核心日记的 `template`）、`weeklyTemplate`、`monthlyTemplate` 是库里的笔记路径，可以不带 `.md`。有模板时新建笔记用模板内容，并替换这些变量：

| 变量 | 替换成 |
|---|---|
| `{{date}}`、`{{date:格式}}` | 这篇笔记的日期，默认 `YYYY-MM-DD` |
| `{{time}}`、`{{time:格式}}` | 当前时间，默认 `HH:mm` |
| `{{title}}` | 文件名（不含 `.md`） |
| `{{week}}`、`{{month}}`、`{{year}}` | 只在周记、月记里替换：ISO 周数、月份、年份 |

模板文件不存在时，按 `markdown-rules.md` 里的骨架新建。然后再合并 `*NoteTags` 和来源标签（第 6 节）。

## 8. 修改分类和配色

用户要求「给某个分类换颜色」「新增分类」「换一套配色」时，可以改 `data.json`，只改下面两个字段。Obsidian 发现文件变了会自动重新载入 LexDays 设置，不用重启。

<!-- contract: categories -->
```json
{
  "colorPalette": "watercolor",
  "categories": [
    { "id": "工作", "name": "工作", "color": "blue" },
    { "id": "生活", "name": "生活", "color": "green" },
    { "id": "个人", "name": "个人", "color": "orange" },
    { "id": "学习", "name": "学习", "color": "purple" }
  ]
}
```

- `colorPalette`：整套配色，只能是 `theme`（跟随主题）、`watercolor`（纸本水彩）、`chinese`（中国传统色）、`mist`（晨雾柔彩）。其他值会变回 `theme`。
- `categories[].color`：只能是 `red`、`orange`、`yellow`、`green`、`cyan`、`blue`、`purple`、`gray`。具体色值由配色决定，不能写 `#RRGGBB`。
- `categories[].id`：写进笔记的标签，只能用字母、数字、`_`、`-`，不能全是数字，不能和别的 id 重名（不分大小写）。**已有分类的 id 绝不能改**，否则旧笔记里的 `#工作`、`lexdays-category: 工作` 全部失去颜色。要改显示的名字，改 `name`。
- `categories[].name`：界面显示名，可以随便改。
- **不合法的分类条目会被插件直接丢掉**，所以写之前逐条按上面检查。
- 新增分类追加到列表末尾；删除分类要用户明确同意，并提醒他们旧笔记里的这个标签会变成普通标签。

改的步骤：

1. 读出整个 `data.json`。
2. 把改前、改后的 `categories` / `colorPalette` 并排给用户看，等用户确认。
3. 只替换这两个字段的值，其他字段、字段顺序和缩进原样保留；文件仍是合法 JSON。
4. 写完再读一遍，确认能解析、其他字段没变。
