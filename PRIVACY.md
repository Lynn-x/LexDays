# Privacy / 隐私

## English

LexDays reads and writes Markdown locally in your Obsidian vault. It collects no telemetry or analytics and has no account, server of its own, advertising or automatic updater. By default it makes no network requests.

## Calendar sync (optional)

LexDays goes online only after you add a calendar account (iCloud, WeCom, Feishu, DingTalk or another CalDAV server) or a calendar subscription (such as TickTick) under **Settings → Connect**. It then connects only to the addresses you added, over `https://`, to read their events. If you turn on sending events to a phone calendar, it uploads the title, time and repeat rule of planner events in the chosen date range to the calendar you picked. Nothing is sent anywhere else.

Server addresses, user names and chosen calendars are saved in `data.json`. Passwords and subscription links are saved only on this device: in Obsidian's keychain, or on older Obsidian versions in this vault's local app storage. They are never written to `data.json` or your notes and do not sync with your vault. Remove an account or subscription to stop syncing.

Tasks, events, quick notes, summaries, moods, habit check-ins and project information remain in your Markdown files. Settings, display preferences, category definitions and onboarding state are stored locally in `.obsidian/plugins/lexdays/data.json`. Bundled fonts load locally; no font service is contacted.

The plugin uses Obsidian's metadata cache to locate relevant notes and cached reads to get their contents. Before writing, it checks that the affected text still matches what was read. Edits that offer Undo also check for subsequent changes before restoring the previous content. Uninstalling LexDays leaves your notes intact.

Obsidian, BRAT, your chosen sync service and other plugins operate under their own policies. Installing or updating through Obsidian, BRAT or GitHub requires their network access; LexDays does not initiate that traffic. Clicking a web link opens it through Obsidian or your browser.

Issue reports are voluntary. Use fictional notes and remove personal information before attaching screenshots or examples to a public issue.

## 中文

LexDays 在 Obsidian 库内本地读写 Markdown。插件不收集遥测、统计或使用记录，没有自己的账号、服务器、广告或自动更新。默认不联网。

## 日历同步（可选）

只有你在「设置 → 连接」里添加了日历账号（iCloud、企业微信、飞书、钉钉或其他 CalDAV 服务器）或日历订阅（如滴答清单）后，LexDays 才会联网，而且只通过 `https://` 访问你添加的地址，读取上面的日程。如果你打开了推送到手机日历，它会把所选日期范围内手账日程的标题、时间和重复规则上传到你选定的那个日历。不会发送到其他任何地方。

服务器地址、用户名和选用的日历存在 `data.json`。密码和订阅链接只存在这台设备上：Obsidian 的钥匙串，旧版 Obsidian 则是本库的本机存储。它们不会写进 `data.json` 或笔记，也不会随库同步。删除账号或订阅即可停止同步。

待办、日程、快速笔记、总结、心情、习惯打卡和项目信息都保留在 Markdown 文件里。设置、显示偏好、分类定义和引导状态存放在本地 `.obsidian/plugins/lexdays/data.json`。内置字体随插件加载，不访问字体服务。

插件通过 Obsidian 元数据缓存定位相关笔记，再用缓存读取正文。写回前核对要修改的原文；提供撤销的操作，在还原前也会核对后续改动。卸载 LexDays 后，笔记仍然保留。

Obsidian、BRAT、你选择的同步服务和其他插件各自适用其隐私规则。通过 Obsidian、BRAT 或 GitHub 安装和更新时，网络访问由这些工具完成，LexDays 本身不参与。主动点击网页链接时，由 Obsidian 或浏览器打开。

提交问题反馈由你决定。公开反馈中的笔记示例请使用虚构内容，截图和附件请先去除个人信息。
