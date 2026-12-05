# Release notes / 版本说明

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

<!-- release-sha256:start -->
```text
3e3d40398b23a25f4a02102dad5fd05684da03f25d92a559c691c19e30bb7609  main.js
c25f02f58e29452979c10839b9e2ae3c917d54a699708770556b9cdd0b014f10  manifest.json
99db8b64942e01a7c44a8900658f49b15ea73cd5c503f2d069cac7863e3b5b73  styles.css
```
<!-- release-sha256:end -->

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

<!-- release-sha256:start -->
```text
55648871c913472e9f0f11e1fc2f13d0bb1d64f272fa63d3730fc7dcd5f487b2  main.js
f195c9505bd8e5595faa88d4702d14350ab9e2a27f6a959015bd86e01cd63099  manifest.json
5693c52c193c4b7bae320314beac32a645f30345cb59ca87f454e68ab6b9f44c  styles.css
```
<!-- release-sha256:end -->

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

<!-- release-sha256:start -->
```text
2185cc799e9ce43178ec5d1e7ae2331f37a238af7c558206a3eac4b4ea73a8d2  main.js
925ba105253264bbb78e53751da2bdd5a9f85e0208f7a03af8fbbe5dee362709  manifest.json
7da6b5f41315b6503cadd2dd80ba512cf99e6058b63030f6d0578c3d9e1ceeb4  styles.css
```
<!-- release-sha256:end -->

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
