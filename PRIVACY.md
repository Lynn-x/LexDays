# Privacy / 隐私

## English

LexDays reads and writes Markdown locally in your Obsidian vault. It makes no network requests, collects no telemetry or analytics, and uploads no notes, file names, usage records or settings to a cloud service. It has no account, server, advertising or automatic updater.

Tasks, events, quick notes, summaries, moods, habit check-ins and project information remain in your Markdown files. Settings, display preferences, category definitions and onboarding state are stored locally in `.obsidian/plugins/lexdays/data.json`. Bundled fonts load locally; no font service is contacted.

The plugin uses Obsidian's metadata cache to locate relevant notes and cached reads to get their contents. Before writing, it checks that the affected text still matches what was read. Edits that offer Undo also check for subsequent changes before restoring the previous content. Uninstalling LexDays leaves your notes intact.

Obsidian, BRAT, your chosen sync service and other plugins operate under their own policies. Installing or updating through Obsidian, BRAT or GitHub requires their network access; LexDays itself does not initiate it. Clicking a web link opens it through Obsidian or your browser.

Issue reports are voluntary. Use fictional notes and remove personal information before attaching screenshots or examples to a public issue.

## 中文

LexDays 完全在 Obsidian 库内本地读写 Markdown。插件不发起网络请求，不收集遥测、统计或使用记录，不向云端上传笔记、文件名或设置。没有账号、服务器、广告或自动更新。

待办、日程、快速笔记、总结、心情、习惯打卡和项目信息都保留在 Markdown 文件里。设置、显示偏好、分类定义和引导状态存放在本地 `.obsidian/plugins/lexdays/data.json`。内置字体随插件加载，不访问字体服务。

插件通过 Obsidian 元数据缓存定位相关笔记，再用缓存读取正文。写回前核对要修改的原文；提供撤销的操作，在还原前也会核对后续改动。卸载 LexDays 后，笔记仍然保留。

Obsidian、BRAT、你选择的同步服务和其他插件各自适用其隐私规则。通过 Obsidian、BRAT 或 GitHub 安装和更新时，网络访问由这些工具完成，LexDays 本身不发起请求。主动点击网页链接时，由 Obsidian 或浏览器打开。

提交问题反馈由你决定。公开反馈中的笔记示例请使用虚构内容，截图和附件请先去除个人信息。
