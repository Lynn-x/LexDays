![LexDays](https://raw.githubusercontent.com/Lynn-x/LexDays/main/assets/hero-banner-en.png)

# LexDays

**English** | [简体中文](README.zh-CN.md) · [Release notes](RELEASE_NOTES.md)

A paper-style planner for Obsidian. Bring tasks and quick notes from daily notes, meeting notes and project notes into Today, weekly, monthly, yearly, five-year and project views. Changes go back to the relevant Markdown line or record block.

## What it does

| View | What you can do |
| --- | --- |
| Today sidebar | Work through due and overdue tasks, schedule the undated inbox, check habits and browse a quick-note timeline. Write a quick note, task or daily summary in the composer, and choose a mood beside it. |
| Week · eight-cell spread | See a focus cell and seven days across two pages. Add and edit tasks, quick notes and summaries on the page. Add, edit and delete weekly focus entries; changes go back to the weekly note. |
| Week · timeline | Plan by the hour, create timed events by dragging, and move events or tasks to another time or day. Multi-day spans appear as highlighter strokes across the dates. Add, edit and delete weekly focus entries here too. |
| Month | See monthly goals, tasks, events, spans and daily moods. Add a task or an event on a date, or drag across dates to write a span. |
| Year | See the full year, time shares, a 12 × 31 mood and entry grid, habit check-ins, spans and the opening sentence of each monthly review. Export a single-page annual poster as a 2262 × 3200 PNG or portrait A4 PDF. |
| Five-year diary | Compare the same date across five years. Read and edit bullet summaries alongside hand-drawn mood stickers, or open the original daily note. |
| Projects | Open an overview, then a project's detail page for its goal, status, deadline, milestones, tasks and events. Use the paper-style calendar to pick dates. |

Each project overview module can be hidden separately in settings.

No other community plugin is required. LexDays can create and manage daily notes itself, or follow the core Daily notes configuration. Tasks-style dates and Thino-style quick notes remain readable without installing either plugin. Habits can be created, edited and archived while keeping past check-ins. Tasks and events can repeat every day, on weekdays, every week, every two weeks, every month or every year. Completing or cancelling a repeating task can create the next one.

## New in 1.2.0

- **Year view.** Read the year on one page: time shares, blue-to-orange mood dots, habit check-ins, spans and monthly review highlights. A date without a daily note opens its week without creating a note.
- **Annual poster export.** Choose **More → Export…** from Year to save a 2262 × 3200 portrait PNG or a single portrait A4 PDF. Native desktop PDFs keep selectable text and vector graphics.
- **View menu on narrow screens.** Week, Month, Year, Five-year and Projects stay available in one dropdown. You can also install LexDays directly by searching for it in Obsidian Community plugins.

## New in 1.1.0

- **Export your planner.** Save a week, month or project as a high-resolution PNG or PDF. Choose a date range to collect weekly and monthly pages into one PDF. Desktop PDF keeps selectable text when native printing is available; mobile uses image pages.
- **Keep your existing notes.** Day Planner time entries and Periodic Notes weekly settings remain compatible. Preview a Full Calendar event folder before importing supported events, spans and repeating tasks; source files stay intact, existing imports are skipped, and the import can be undone.
- **Start with the planner open.** On a fresh desktop install, the weekly planner and Today sidebar open together. The 12-step guide uses sample data. Weekly focus and monthly goals also read plain paragraphs under their configured headings, alongside lists and checkboxes.

## Core views

### Weekly spread and Today sidebar

![Weekly focus, seven daily cells and the Today sidebar](https://raw.githubusercontent.com/Lynn-x/LexDays/main/assets/en-week-grid.jpg)

The eight-cell spread puts weekly focus beside seven days of spans, events, tasks, quick-note timelines and bullet summaries; Today adds a mini week calendar, due and overdue tasks, habits, an undated inbox and a composer. Edit entries on the page, check tasks, or use the sidebar composer for quick notes, tasks and daily summaries. Edits return to the source Markdown line or record block, and new daily entries go into that day's note. In both weekly layouts, add or edit weekly focus entries directly, or choose Delete from an entry's menu to remove its original line from the weekly note. The bottom notice offers Undo to restore the exact text.

### Month spread

![Month spread with monthly goals, multi-day spans, mood stickers and a habit check-in matrix](https://raw.githubusercontent.com/Lynn-x/LexDays/main/assets/en-month.jpg)

The month spread shows tasks and events by date, with multi-day spans across the calendar and mood stickers aligned to the right of each date header. Monthly goals and a habit check-in matrix sit below the calendar. Add or edit an entry on a date, or drag across dates to add a span; changes go back to the relevant Markdown notes and properties. In the weekly view, one click switches to Week Timeline for hourly planning.

### Five-year diary

![Daily summaries and mood stickers stacked by year from 2022 to 2026](https://raw.githubusercontent.com/Lynn-x/LexDays/main/assets/en-five-year.jpg)

Each date stacks five years of bullet summaries and hand-drawn mood stickers, so you can read the same day from 2022 to 2026 down a column. Edit a summary in place, or select a year to open its daily note. Each year's summary and mood stay in that day's Markdown note; this view brings them together without keeping a separate diary.

### Project overview

![Project figures, eight-week trends, time shares, milestones, events and project list](https://raw.githubusercontent.com/Lynn-x/LexDays/main/assets/en-projects-overview.png)

Key figures, an eight-week stacked chart and 30-day time shares sit above upcoming milestones and events; project rows show milestone progress and 56 days of activity. Switch the charts between hours and completed tasks, highlight a project, or open its detail page. The overview reads project notes and their linked Markdown tasks and events, so entries you edit keep their original notes as the source.

### Project detail

![Project activity heatmap, trends, milestone track and dated task and event timeline](https://raw.githubusercontent.com/Lynn-x/LexDays/main/assets/en-project-detail.jpg)

A 16-week daily activity heatmap, weekly or monthly trends and a milestone track sit above tasks and events collected from daily notes and grouped by year and month. Change the project's status, add or complete a milestone, filter the timeline, or edit an entry. Project details and milestones are written to the project note, while linked tasks and events are updated in their source Markdown notes.

## Appearance and categories

Choose **Follow theme**, **Paper watercolor**, **Chinese classic** or **Morning mist**. Colors derive from Obsidian theme variables and follow light and dark themes. Four locally bundled handwriting fonts are optional; interface text keeps the Obsidian font.

Categories associate a top-level tag with a display name and color. A note's first matching category tag sets its category; linked tasks and events can inherit their project's category when they have none of their own. Nested tags keep their detail. Editing a category's display name does not rename the stored tag. Categories, palettes and fonts are configured in settings.

## Start planning

1. Enable LexDays. A fresh desktop install opens the weekly planner and Today sidebar together; on mobile, open them from the command palette. The 12-step first-run guide uses fictional notes in an isolated demonstration, without creating notes in your vault.
2. Check the Daily notes settings: choose LexDays-managed notes or the core Daily notes configuration, then set the folder and optional template. Without a template, LexDays supplies a basic note structure.
3. Write in the Today composer, or add a task on a day in the weekly spread. Use the composer mode to switch between quick notes, tasks and daily summaries.
4. Open Projects for the overview; choose or create a project to see its detail page. Link tasks and events to the project to collect them there.

## Where notes are stored

New installations use a month → week → day layout. A month folder contains its monthly review and week folders; a week folder contains its weekly review and daily notes. A whole ISO week belongs to the month containing its Thursday, even when it crosses a month boundary. Folders are created only when a note is opened or written.

You can choose a flat layout instead. Existing installations keep their earlier layout, and changing the setting does not move or rename existing files. Daily notes in either supported layout can still be found. Folder names, date formats, headings and templates are configurable; changing the interface language does not translate existing notes.

For example, with English storage defaults:

```text
Daily/
  2026-12/
    2026-12.md
    2026-W49/
      2026-W49.md
      2026-12-03.md
```

## Markdown formats

With English headings configured, a daily note can contain:

```markdown
---
tags: [span/Work/Design-sprint]
habits: [Reading]
mood: 4
---

## Tasks
- [ ] Review the poster #Work [[Garden exhibition]] 📅 2026-12-03
- [ ] Water the plants 🔁 every week 📅 2026-12-03
- [x] Pick the next book ✅ 2026-12-03
- [-] Cancelled plan ❌ 2026-12-03

## Events
- 14:00 - 15:00 Poster review [[Garden exhibition]]

## Notes
- 09:12 🙂 The leaves have turned yellow #walk
  Take another walk after lunch.

## Summary
- Finished the poster draft.
- Made time for a walk.

```

The same `span/…` tag on consecutive daily notes forms a highlighter span. Its optional category segment connects it to a configured category. Chinese storage defaults use `期间/` and Chinese headings. Existing multi-day timed events remain readable with an end date before the end time.

Choose **Repeat** while creating an event or from its menu to set a frequency and an optional end date. The first saved series creates `Recurring Events.md` in the daily notes folder. Each series has one line, with skipped dates underneath. LexDays shows occurrences directly from that file. Plugins that read daily notes, such as Day Planner, can see the individual events saved there. When changing a recurring event, choose **This occurrence** or **This and future occurrences**. Undo restores the full change.

Habit definitions are individual notes in the configured habit folder. Chinese and English property names, such as `习惯/habits`, `心情/mood` and `频率/frequency`, are supported. Writes preserve existing property keys. Tasks and events can link to project notes with ordinary wiki links.

## Photo stickers

Daily notes can store a photo under `## Photos` as `- ![[photo.webp]] Sunday coffee`. Manual mode also supports choosing existing embeds. Automatic mode includes all local PNG, JPEG and WebP embeds unless excluded. New imports are re-encoded as WebP without EXIF or GPS. Cutouts, white pencil strokes and masks stay in the plugin directory. The U²-Netp model (2.7 MB) and LexDays Kai font (1.8 MB) are optional downloads with SHA-256 verification. Transparent images work offline without the model.

## Install

Requires **Obsidian 1.13.0 or later**. The interface supports English and Simplified Chinese and can follow Obsidian's language. Desktop and mobile use the same planner layout.

### Community plugins

Open **Settings → Community plugins → Browse** in Obsidian, search for **LexDays**, then install and enable it. LexDays is available in the [official community plugin directory](https://community.obsidian.md/plugins/lexdays).

### BRAT

Alternatively, install [BRAT](https://github.com/TfTHacker/obsidian42-brat). Run **BRAT: Add a beta plugin for testing**, enter `Lynn-x/LexDays`, select the release and enable LexDays.

### Manual

1. Download `main.js`, `manifest.json` and `styles.css` from the same [GitHub Release](https://github.com/Lynn-x/LexDays/releases).
2. Copy them into `<your vault>/.obsidian/plugins/lexdays/`.
3. Reload Obsidian and enable LexDays under Community plugins.

When updating, replace only those three files and keep `data.json` and your notes. Release notes list SHA-256 checksums for checking downloads; third-party licenses are in the repository.

## Use with AI agents (LexDays Skill)

The [LexDays Skill](skills/lexdays/) lets AI tools that support Agent Skills, such as Claude Code, Cursor and Codex, register projects, plan events and recurring events, draft your My 100 wishes for the year and change category colours in your vault. Everything it writes is plain Markdown that LexDays reads, tagged with the tool that wrote it, such as `#Claude`. Install it in one of three ways:

1. Run `npx skills add Lynn-x/LexDays --skill lexdays` in a terminal.
2. Send this to your AI tool: `Install this LexDays Skill for me: https://github.com/Lynn-x/LexDays/tree/main/skills/lexdays`
3. Download [lexdays-skill.zip](https://github.com/Lynn-x/LexDays/releases/latest/download/lexdays-skill.zip), unzip it and put the `lexdays` folder into your AI tool's skills folder.

## Privacy and write safety

LexDays reads and writes Markdown locally. **No telemetry or account required.** Network access is limited to calendars you configure, books, films and music you add (and their covers), and optional sticker resources you choose to download from GitHub. Fonts load locally. Obsidian, BRAT and your own sync service handle installation, updates and syncing under their own policies. See [Privacy](PRIVACY.md).

Before changing a note, LexDays checks the affected text. A conflicting edit stops the write. Ordinary checkboxes can be toggled back; other edits offer Undo, which also checks for subsequent changes. Content stays in Markdown when you uninstall. Settings, categories and display preferences are in `.obsidian/plugins/lexdays/data.json`.

The undated inbox includes unfinished tasks from non-daily notes modified since the configured start date. An edited older note can bring its existing undated tasks into the inbox; hide that note or exclude its folder if needed.

## Feedback and development

Report issues at [Lynn-x/LexDays](https://github.com/Lynn-x/LexDays/issues). Include versions, device and reproduction steps. Use fictional note samples.

In a source checkout, use Node.js 20.19+ or a newer supported LTS:

```sh
npm ci
npm test
npm run check
npm run lint
npm run build
```

The build generates `main.js` and `styles.css`; these and `manifest.json` are the plugin installation files.

## License

LexDays code is [MIT](LICENSE), Copyright (c) 2026 Lynnx. Bundled fonts use SIL OFL 1.1. Svelte and its bundled helpers retain their MIT notices. See [Third-party notices](THIRD_PARTY_NOTICES.md) and [licenses](licenses/).
