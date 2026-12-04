# LexDays

**English** | [简体中文](README.zh-CN.md) · [Release notes](RELEASE_NOTES.md)

A paper-style planner for Obsidian. Bring tasks and quick notes from daily notes, meeting notes and project notes into Today, weekly, monthly, five-year and project views. Changes go back to the relevant Markdown line or record block.

## What it does

| View | What you can do |
| --- | --- |
| Today sidebar | Work through due and overdue tasks, schedule the undated inbox, check habits and browse a quick-note timeline. Write a quick note, task or daily summary in the composer, and choose a mood beside it. |
| Week · eight-cell spread | See a focus cell and seven days across two pages. Add and edit tasks, quick notes and summaries on the page. |
| Week · timeline | Plan by the hour, create timed events by dragging, and move events or tasks to another time or day. Multi-day spans appear as highlighter strokes across the dates. |
| Month | See monthly goals, tasks, events, spans and daily moods. Add a task or an event on a date, or drag across dates to write a span. |
| Five-year diary | Compare the same date across five years. Read and edit bullet summaries alongside hand-drawn mood stickers, or open the original daily note. |
| Projects | Open an overview, then a project's detail page for its goal, status, deadline, milestones, tasks and events. Use the paper-style calendar to pick dates. |

The project overview has four sections: key figures, an eight-week stacked chart with time shares across projects, upcoming milestones and events, and a project list with each project's next task. Switch the chart between hours and completed tasks, and highlight a project across the charts and legend. Each overview module can be hidden separately. Detail pages add a daily activity heatmap, weekly or monthly trends and a milestone track. Weekly planning also shows time shares by category.

No other community plugin is required. LexDays can create and manage daily notes itself, or follow the core Daily notes configuration. Tasks-style dates and Thino-style quick notes remain readable without installing either plugin. Habits can be created, edited and archived while keeping past check-ins. Repeating tasks support daily, weekday, weekly and monthly rules; completing or cancelling an occurrence can create the next one.

## Appearance and categories

Choose **Follow theme**, **Paper watercolor**, **Chinese classic** or **Morning mist**. Colors derive from Obsidian theme variables and follow light and dark themes. Four locally bundled handwriting fonts are optional; interface text keeps the Obsidian font.

Categories associate a top-level tag with a display name and color. A note's first matching category tag sets its category; linked tasks and events can inherit their project's category when they have none of their own. Nested tags keep their detail. Editing a category's display name does not rename the stored tag. Categories, palettes and fonts are configured in settings.

## Start planning

1. Enable LexDays and open its planner or Today sidebar from the command palette. The first-run guide uses fictional notes in an isolated demonstration, without creating notes in your vault.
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

Habit definitions are individual notes in the configured habit folder. Chinese and English property names, such as `习惯/habits`, `心情/mood` and `频率/frequency`, are supported. Writes preserve existing property keys. Tasks and events can link to project notes with ordinary wiki links.

## Install

Requires **Obsidian 1.13.0 or later**. The interface supports English and Simplified Chinese and can follow Obsidian's language. Desktop and mobile use the same planner layout.

### Community plugins

After approval in the community directory, open **Settings → Community plugins → Browse**, search for **LexDays**, then install and enable it. A release on GitHub does not by itself mean directory approval.

### BRAT

Once the public release is available, install [BRAT](https://github.com/TfTHacker/obsidian42-brat). Run **BRAT: Add a beta plugin for testing**, enter `Lynn-x/LexDays`, select the release and enable LexDays.

### Manual

1. Download `main.js`, `manifest.json` and `styles.css` from the same [GitHub Release](https://github.com/Lynn-x/LexDays/releases).
2. Copy them into `<your vault>/.obsidian/plugins/lexdays/`.
3. Reload Obsidian and enable LexDays under Community plugins.

When updating, replace only those three files and keep `data.json` and your notes. Release bundles include `SHA256SUMS.txt` for checking downloads and the applicable third-party licenses.

## Privacy and write safety

LexDays reads and writes Markdown locally. **No network requests, telemetry, cloud uploads or account.** Fonts load locally. Obsidian, BRAT and your own sync service handle installation, updates and syncing under their own policies. See [Privacy](PRIVACY.md).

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
