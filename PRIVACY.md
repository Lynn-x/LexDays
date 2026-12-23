# Privacy / 隐私

## English

LexDays reads and writes Markdown locally in your Obsidian vault. It collects no telemetry or analytics and has no account, server of its own, advertising or automatic updater. It doesn't call any AI service. It makes network requests only for the features below: calendar sync, books, films and music, and optional sticker downloads. Each section explains when a request is made, where it goes and what it contains.

## Calendar sync (optional)

Calendar access starts after you add a calendar account (iCloud, WeCom, Feishu, DingTalk or another CalDAV server) or a calendar subscription (such as TickTick) under **Settings → Connect**. It then connects only to the addresses you added, over `https://`, to read their events. Your user name and password are sent to that account's server to sign in. Subscriptions request only the link you added. While Obsidian is open, sync runs every 15 minutes by default. You can change the interval or choose **Manually**, which syncs once each time you open Obsidian and whenever you choose to sync.

If you turn on sending events to a phone calendar, LexDays uploads the title, time and repeat rule of planner events in the chosen date range to the calendar you picked. This happens during sync and shortly after you change an event. It updates or deletes only the events it added there. Nothing is sent anywhere else.

Server addresses, user names and chosen calendars are saved in `data.json`. Passwords and subscription links are saved only on this device: in Obsidian's keychain, or on older Obsidian versions in this vault's local app storage. They are never written to `data.json` or your notes and do not sync with your vault. Remove an account or subscription to stop syncing.

Tasks, events, quick notes, summaries, moods, habit check-ins and project information remain in your Markdown files. Settings, display preferences, category definitions and onboarding state are stored locally in `.obsidian/plugins/lexdays/data.json`. Bundled fonts load locally; no font service is contacted.

The plugin uses Obsidian's metadata cache to locate relevant notes and cached reads to get their contents. Before writing, it checks that the affected text still matches what was read. Edits that offer Undo also check for subsequent changes before restoring the previous content. Uninstalling LexDays leaves your notes intact.

## Books, films and music

LexDays goes online for **Add media** when you search, paste a link or add an item there. A search is sent to Douban. It also goes to Apple Search when you search all types or music, to look for podcasts, and when Douban has no match. A pasted link is requested from Douban or Xiaoyuzhou. Covers in the results, and the cover saved to your media folder, come from the image servers those services use. They receive the search text or link and standard request information such as your IP address. Requests use a browser user agent and no cookies. Your notes are not sent, and nothing is looked up in the background. If a media note's cover is a web address, LexDays downloads that image once when it shows the cover and keeps it in the plugin's `cache/` directory. That address can belong to any site, and the site receives your IP address.

## Photo stickers

The default manual mode uses images under `## Photos` or `## 照片` plus images you select. Automatic mode processes local images embedded in daily notes. Existing attachments stay unchanged. For new imports, LexDays reads only the original capture date and time and its offset from EXIF, then re-encodes pixels as WebP (up to 1600 px) without EXIF or GPS. The photo goes to your configured attachment folder. The daily note stores its embed and optional caption. Removing a dedicated photo row can trash the attachment if no other references remain.

Selection, exclusions, styles and captions for other embeds are stored in plugin settings. Derived images, masks, vault paths and hashes are stored in the plugin's `stickers/` directory. These local files may sync under your own sync settings. Exports include visible images and may embed the sticker font.

Optional downloads contact GitHub Releases and its distribution hosts only on request. GitHub receives standard request information such as your IP address. No photos, filenames, captions or note content are sent. You can install the same files locally. LexDays verifies SHA-256 before use and stores the model and font in the plugin's `downloads/` directory. Removing a download leaves already generated stickers in place.

Obsidian, BRAT, your chosen sync service and other plugins operate under their own policies. Installing or updating through Obsidian, BRAT or GitHub requires their network access; LexDays does not initiate that traffic. Clicking a web link opens it through Obsidian or your browser.

Issue reports are voluntary. Use fictional notes and remove personal information before attaching screenshots or examples to a public issue.

## 中文

LexDays 在 Obsidian 库内本地读写 Markdown。插件不收集遥测、统计或使用记录，没有自己的账号、服务器、广告或自动更新，也不调用任何 AI 服务。只有日历同步、书影音和可选的贴纸下载这几项功能会联网，下面分别说明什么时候联网、连到哪里、发出去什么。

## 日历同步（可选）

你在「设置 → 连接」里添加了日历账号（iCloud、企业微信、飞书、钉钉或其他 CalDAV 服务器）或日历订阅（如滴答清单）后，LexDays 只通过 `https://` 访问你添加的地址，读取上面的日程。用户名和密码会发给这个账号的服务器用来登录，订阅只请求你添加的那个链接。Obsidian 开着时，默认每 15 分钟同步一次。间隔可以改，也可以选「手动」，每次打开 Obsidian 时同步一次，其余由你点「立即同步」。

如果你打开了推送到手机日历，它会把所选日期范围内手账日程的标题、时间和重复规则上传到你选定的那个日历。推送随同步进行，改了日程后不久也会推送。它只更新和删除自己加进去的日程。不会发送到其他任何地方。

服务器地址、用户名和选用的日历存在 `data.json`。密码和订阅链接只存在这台设备上：Obsidian 的钥匙串，旧版 Obsidian 则是本库的本机存储。它们不会写进 `data.json` 或笔记，也不会随库同步。删除账号或订阅即可停止同步。

待办、日程、快速笔记、总结、心情、习惯打卡和项目信息都保留在 Markdown 文件里。设置、显示偏好、分类定义和引导状态存放在本地 `.obsidian/plugins/lexdays/data.json`。内置字体随插件加载，不访问字体服务。

插件通过 Obsidian 元数据缓存定位相关笔记，再用缓存读取正文。写回前核对要修改的原文；提供撤销的操作，在还原前也会核对后续改动。卸载 LexDays 后，笔记仍然保留。

## 书影音

「采集书影音」在你搜索、粘贴链接或添加作品时联网。搜索会发给豆瓣。搜全部或音乐时，也会发给 Apple Search 找播客。豆瓣没有结果时，同样会再查 Apple Search。粘贴的链接向豆瓣或小宇宙读取。搜索结果里的封面和存进书影音文件夹的封面，来自这些服务存放图片的服务器。它们会收到搜索文字或链接，以及 IP 地址等常规请求信息。请求使用浏览器标识，不带 Cookie。笔记内容不会发送，平时也不会在后台查询。如果作品笔记的封面填的是网址，显示封面时会下载一次这张图，存在插件的 `cache/` 目录。这个网址可以是任何网站，对方会收到你的 IP 地址。

## 照片贴纸

默认手动模式使用日记「照片」或「Photos」节里的图片和你选中的图片。自动模式在本机处理日记内嵌的本地图片。现有附件保持原样。导入新照片时，只从 EXIF 读取拍摄日期、时间和时区偏移，把像素重新编码为最长边不超过 1600 像素、不带 EXIF 和 GPS 的 WebP，存入你设置的附件目录。日记保存内嵌链接和选填的边缘文字。删除照片专有行时，若没有其他引用，照片会移到回收站。

选择、忽略、样式和其他段落图片的边缘文字保存在插件设置中。衍生图片、蒙版、库内路径和指纹保存在插件的 `stickers/` 目录中。这些文件可能随你的同步设置同步。导出包含可见图片，也可能嵌入贴纸字体。

仅在主动下载时连接 GitHub Releases 及其分发服务。GitHub 可以收到 IP 地址等常规请求信息。照片、文件名、边缘文字和笔记内容不会上传。也可以从本地安装同一组文件。模型和字体经 SHA-256 校验后存入插件的 `downloads/` 目录。移除下载不会清空已有贴纸。

Obsidian、BRAT、你选择的同步服务和其他插件各自适用其隐私规则。通过 Obsidian、BRAT 或 GitHub 安装和更新时，网络访问由这些工具完成，LexDays 本身不参与。主动点击网页链接时，由 Obsidian 或浏览器打开。

提交问题反馈由你决定。公开反馈中的笔记示例请使用虚构内容，截图和附件请先去除个人信息。
