# LexDays Skill

[中文](#中文) · [English](#english)

## 中文

让你常用的 AI 工具直接在 Obsidian 里帮你登记项目、排日程、记待办。AI 写进去的内容就是 LexDays 1.4.1 能读的普通 Markdown，在手账里马上能看到。

### 安装

任选一种：

1. 终端运行：

   ```sh
   npx skills add Lynn-x/LexDays --skill lexdays
   ```

2. 把这句话发给你的 AI 工具：

   ```text
   帮我安装这个 LexDays Skill：https://github.com/Lynn-x/LexDays/tree/main/skills/lexdays
   ```

3. 下载 [lexdays-skill.zip](https://github.com/Lynn-x/LexDays/releases/latest/download/lexdays-skill.zip)，解压后把 `lexdays` 文件夹放进你的 AI 工具的 Skills 文件夹。

### 需要

- Obsidian 库里已安装并启用过 LexDays 1.3.0 或更高版本
- 一个支持 Agent Skills（`SKILL.md`）的 AI 工具，并且它能读写你的库所在的文件夹

不需要安装任何依赖。

### 手动安装

把整个 `lexdays` 文件夹复制到工具的 Skills 文件夹里：

| 工具 | 只给自己用（所有项目） | 只给某个项目用 |
|---|---|---|
| Claude Code | `~/.claude/skills/lexdays/` | `<项目>/.claude/skills/lexdays/` |
| Cursor | `~/.cursor/skills/lexdays/` | `<项目>/.cursor/skills/lexdays/` |
| Windsurf | `~/.codeium/windsurf/skills/lexdays/` | `<项目>/.windsurf/skills/lexdays/` |
| Codex、Trae、Antigravity、OpenCode 等 | 见该工具的 Skills 文档 | 很多工具也读 `<项目>/.agents/skills/lexdays/` |

各工具的目录可能随版本变化，以工具当前文档为准。工具不支持 Skills 时，可以把 `SKILL.md` 的正文作为自定义规则导入，并把 `references` 文件夹放在它能读到的位置。

### 怎么用

第一次使用时，AI 会问你 Obsidian 库在哪个文件夹。之后直接说：

- 「把当前这个仓库登记成 LexDays 项目，分类是工作，10 月底截止。」
- 「帮我排一下下周：周一到周五 9:30 站会，周三下午两点设计评审。」
- 「每两周周五下午三点项目复盘，到年底为止，下周五那次跳过。」
- 「把这几件事记进收集箱：研究 Obsidian Bases、给插件写英文说明。」
- 「9 月 14 日到 16 日做项目调研，标成工作期间。」
- 「和我聊聊，帮我生成 2027 年的 100 个愿望写进 LexDays。」
- 「把「学习」分类加上，用紫色。」
- 「这个月的总结写一句：完成 Skill 初稿并通过测试。」
- 「我这周四下午还有空吗？手上有哪些项目在进行？」（只看不写）

AI 会先列出要写的内容和文件，你确认后才写。不用事事交代，做完一步它会顺手问你要不要再往前落一步，比如把项目拆成里程碑、把里程碑排进日程。它写的内容都带一个标签说明是哪个工具写的（例如 `#Claude`），你也可以让它换成别的标签名。

### 安全

- 只追加或修改它负责的那一行，不改你写的段落、属性和标签。
- 只读 LexDays 和核心日记插件的设置；只有你要求改分类或配色时，才在你确认后改 LexDays 的设置。
- 改错了可以用 Obsidian 的文件恢复或你的版本管理找回。

## English

Lets your AI tool register projects, plan events and add tasks in your Obsidian vault. Everything it writes is plain Markdown that LexDays 1.4.1 reads directly.

### Install

Pick one:

1. Run in a terminal:

   ```sh
   npx skills add Lynn-x/LexDays --skill lexdays
   ```

2. Send this to your AI tool:

   ```text
   Install this LexDays Skill for me: https://github.com/Lynn-x/LexDays/tree/main/skills/lexdays
   ```

3. Download [lexdays-skill.zip](https://github.com/Lynn-x/LexDays/releases/latest/download/lexdays-skill.zip), unzip it and put the `lexdays` folder into your AI tool's skills folder.

### Requirements

- LexDays 1.3.0 or later installed and enabled at least once in the vault
- An AI tool that supports Agent Skills (`SKILL.md`) and can read and write the vault folder

No dependencies to install.

### Manual install

Copy the whole `lexdays` folder into your tool's skills folder:

| Tool | For all your projects | For one project |
|---|---|---|
| Claude Code | `~/.claude/skills/lexdays/` | `<project>/.claude/skills/lexdays/` |
| Cursor | `~/.cursor/skills/lexdays/` | `<project>/.cursor/skills/lexdays/` |
| Windsurf | `~/.codeium/windsurf/skills/lexdays/` | `<project>/.windsurf/skills/lexdays/` |
| Codex, Trae, Antigravity, OpenCode and others | See the tool's skills documentation | Many tools also read `<project>/.agents/skills/lexdays/` |

Folder names can change between versions; follow your tool's current documentation. If a tool has no skills support, import the body of `SKILL.md` as a custom rule and keep the `references` folder where the tool can read it.

### Use

The first time, the AI asks where your Obsidian vault is. Then try:

- "Register this repository as a LexDays project in the Work category, due at the end of October."
- "Plan next week: stand-up 9:30 every weekday, design review Wednesday 2 pm."
- "Project review every two weeks on Friday at 3 pm until the end of the year; skip next Friday."
- "Add to my inbox: look into Obsidian Bases, write the English guide."
- "Mark September 14 to 16 as a work period for project research."
- "Talk with me and write my 100 wishes for 2027 into LexDays."
- "Add a Study category in purple."
- "Write this month's summary: finished the skill draft and its tests."
- "Am I free on Thursday afternoon? Which projects are active?" (read only)

The AI shows what it will write and where, and waits for your confirmation. You do not have to direct every step: after each one it offers the next, such as breaking a project into milestones or putting a milestone on the calendar. Everything it writes carries a tag naming the tool, such as `#Claude`; you can ask it to use another tag.

### Safety

- It only adds or changes the line it is responsible for; your paragraphs, properties and tags stay as they are.
- It reads only the LexDays and core Daily notes settings, and changes the LexDays settings only when you ask to change categories or colours, after you confirm.
- To undo a change, use Obsidian's file recovery or your version control.
