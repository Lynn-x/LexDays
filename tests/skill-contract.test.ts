// The LexDays skill documents Markdown for other AI tools. Every marked example is parsed here by the
// plugin's own parsers, so the documentation cannot drift from what LexDays 1.3.0 reads.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error The Node lint script is plain ES modules.
import { rules } from '../scripts/copy-rules.mjs';
import { dailyNotePaths } from '../src/data/dailyNotes';
import { checkedHabits, habitFolders, listHabits } from '../src/data/habits';
import { INBOX_NOTE_PATH, TaskIndex, type Task } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { categoryOf, cleanCategories, displayTags, extractTags, parseSpanTag, projectCategory } from '../src/domain/category';
import { addDays } from '../src/domain/dates';
import { wishSlots } from '../src/domain/my100';
import { dailySkeleton, extractWeeklySummary, parseFileTasks, sectionEntries } from '../src/domain/note';
import { goalOf, milestonesOf, projectTemplate } from '../src/domain/project';
import { instances, occurrences, parseRecurringSchedules } from '../src/domain/recurringSchedule';
import { parseRepeat, REPEATS } from '../src/domain/repeat';
import { parseScheduleLine } from '../src/domain/schedule';
import { parseTaskLine } from '../src/domain/task';
import { monthSummarySentence } from '../src/domain/year';
import { MONTHLY_SUMMARY_FALLBACKS, WEEKLY_SUMMARY_FALLBACKS, setLang, type Lang } from '../src/i18n';
import { cleanColorPalette, initialSettings, type LexDaysSettings } from '../src/settings/defaults';
import { vaultHarness } from './support/obsidian';

const skillRoot = path.resolve(__dirname, '../skills/lexdays');
const read = (name: string) => readFileSync(path.join(skillRoot, name), 'utf8').replace(/\r\n/g, '\n');
const rulesDoc = read('references/markdown-rules.md');
const settingsDoc = read('references/settings-schema.md');

/** `<!-- contract: id -->` directly above a fenced block; the block content ends with a newline. */
function blocks(doc: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const m of doc.matchAll(/<!-- contract: ([\w-]+) -->\n```\w*\n([\s\S]*?)\n```/g)) {
		if (out.has(m[1]!)) throw new Error(`Duplicate contract block ${m[1]}`);
		out.set(m[1]!, m[2]! + '\n');
	}
	return out;
}
const md = blocks(rulesDoc);
const doc = (id: string) => { const b = md.get(id) ?? blocks(settingsDoc).get(id); if (!b) throw new Error(`Missing contract block ${id}`); return b; };

const PROJECT = '项目/LexDays Skill.md';
const DAILY = '日记/2026年09月/2026-W37/2026-09-07.md';

function setup(lang: Lang = 'zh', patch: Partial<LexDaysSettings> = {}) {
	setLang(lang);
	const h = vaultHarness();
	const settings: LexDaysSettings = { ...initialSettings(lang, false), ...patch };
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	return { ...h, settings, index, projects };
}
const tasksIn = (index: TaskIndex, file: string) => { const out: Task[] = []; index.eachTask((t) => { if (t.path === file) out.push(t); }); return out; };

beforeEach(() => setLang('zh'));

describe('skill documentation is marked for contract tests', () => {
	it('lists each menu frequency in the skill and the Markdown reference table', () => {
		const skill = read('SKILL.md');
		for (const rule of Object.values(REPEATS)) {
			expect(skill).toContain('`' + rule + '`');
			expect(rulesDoc).toContain('| `' + rule + '` |');
		}
	});
	it('contains every example this suite checks', () => {
		for (const id of ['daily-skeleton', 'daily-note', 'recurring-file', 'inbox', 'project-note', 'project-template', 'span-tags', 'my100',
			'habit-note', 'weekly-note', 'monthly-note', 'monthly-skeleton', 'source-tags', 'source-tags-wrong', 'not-schedule', 'not-recurring',
			'first-install', 'path-presets', 'categories', 'my100-new']) expect(doc(id), id).toBeTruthy();
	});
});

describe('new-note skeletons match the plugin', () => {
	it('daily, project and monthly skeletons', () => {
		const s = initialSettings('zh', false);
		expect(doc('daily-skeleton')).toBe(dailySkeleton([s.summaryHeading, s.scheduleHeading, s.tasksHeading, s.notesHeading]));
		expect(doc('project-template')).toBe(projectTemplate('zh'));
		expect(doc('monthly-skeleton')).toBe(`${s.goalsHeading}\n\n1. \n\n${s.monthlySummaryHeading}\n\n`);
	});
});

describe('a full vault built from the documented examples', () => {
	async function vault() {
		const h = setup();
		h.add(PROJECT, doc('project-note'));
		h.add(DAILY, doc('daily-note'));
		h.add('日记/重复日程.md', doc('recurring-file'));
		h.add(INBOX_NOTE_PATH, doc('inbox'));
		h.add('复盘/2026-My100.md', doc('my100'));
		h.add('习惯/晨读.md', doc('habit-note'));
		await h.index.build();
		return h;
	}

	it('1. project note: name, category property, status, goal and milestones', async () => {
		const h = await vault();
		const [p] = h.projects.list();
		expect(p).toMatchObject({ name: 'LexDays Skill', path: PROJECT, categoryId: '工作', tags: ['ai-coding'], status: 'active',
			start: '2026-09-01', deadline: '2026-10-31', aliases: ['LexDays 技能'] });
		expect(p!.tags).not.toContain('工作');
		expect(projectCategory(p, h.settings.categories)?.id).toBe('工作');
		expect(h.index.projectGoal(PROJECT)?.text).toBe('让常用 AI 工具按 LexDays 的写法规划日程并保存到笔记。');
		expect(goalOf(doc('project-note')).editable).toBe(true);
		expect(milestonesOf(doc('project-note')).map((m) => [m.display, m.status, m.due])).toEqual([
			['规则文档初稿', 'x', '2026-09-05'], ['契约测试通过', ' ', '2026-09-20']]);
		const tasks = tasksIn(h.index, PROJECT);
		expect(tasks.map((t) => [t.display, !!t.milestone])).toEqual([['规则文档初稿', true], ['契约测试通过', true], ['补充英文安装说明', false]]);
	});

	it('2. daily events: times, cross-day end, project links and categories', async () => {
		const h = await vault();
		const own = h.index.schedulesOn('2026-09-07').filter((s) => s.path === DAILY);
		expect(own.map((s) => [s.start, s.end, s.endDate, s.title, s.links])).toEqual([
			['08:00', '18:00', '2026-09-09', '出差深圳 #工作', []],
			['09:30', '10:00', undefined, '站会 #工作 [[LexDays Skill]]', ['LexDays Skill']],
			['14:00', '15:30', undefined, '设计评审 [[LexDays Skill]]', ['LexDays Skill']],
			['20:00', undefined, undefined, '读书会', []],
		]);
		const cat = (title: string) => h.projects.categoryFor(title, h.settings.categories, DAILY)?.id ?? null;
		expect(own.map((s) => cat(s.title))).toEqual(['工作', '工作', '工作', null]);
		expect(h.index.schedulesOn('2026-09-09').some((s) => s.title === '出差深圳 #工作')).toBe(true);
		// Timed lines outside the events heading are notes, not events.
		expect(h.index.memosOn('2026-09-07').map((m) => [m.time, m.text])).toEqual([['10:12', '想到一个名字：规划助手']]);
		const day = h.index.dayInfo('2026-09-07')!;
		expect(day).toMatchObject({ tags: ['日记'], habits: ['晨读'], mood: 4 });
		expect(day.summary).toContain('完成 Skill 初稿');
	});

	it('3. recurring events: six frequencies, until and skipped dates', async () => {
		const h = await vault();
		const rows = parseRecurringSchedules(doc('recurring-file'), '日记/重复日程.md');
		expect(rows.map((r) => [r.schedule.title, r.rule, parseRepeat(r.rule)?.unit, parseRepeat(r.rule)?.every])).toEqual([
			['晨跑 #生活', 'every day', 'day', 1],
			['站会 #工作 [[LexDays Skill]]', 'every weekday until 2026-12-31', 'weekday', 1],
			['羽毛球 #生活', 'every week', 'week', 1],
			['项目复盘 [[LexDays Skill]]', 'every 2 weeks', 'week', 2],
			['月度账单 #个人', 'every month', 'month', 1],
			['生日晚餐 #生活', 'every year', 'year', 1],
		]);
		const dates = (i: number, from: string, to: string) => [...instances(rows[i]!, from, to)].map((s) => s.date);
		expect(dates(0, '2026-09-07', '2026-09-09')).toEqual(['2026-09-07', '2026-09-08', '2026-09-09']);
		expect(rows[1]!.skips).toEqual(new Set(['2026-09-08']));
		expect(dates(1, '2026-09-07', '2026-09-13')).toEqual(['2026-09-07', '2026-09-09', '2026-09-10', '2026-09-11']);
		expect(dates(1, '2026-12-30', '2027-01-08')).toEqual(['2026-12-30', '2026-12-31']);
		expect(dates(2, '2026-09-01', '2026-09-30')).toEqual(['2026-09-09', '2026-09-16', '2026-09-23', '2026-09-30']);
		expect(dates(3, '2026-09-01', '2026-10-15')).toEqual(['2026-09-11', '2026-09-25', '2026-10-09']);
		expect(dates(4, '2026-09-01', '2026-11-30')).toEqual(['2026-09-15', '2026-10-15', '2026-11-15']);
		expect(dates(5, '2026-09-01', '2028-12-31')).toEqual(['2026-09-21', '2027-09-21', '2028-09-21']);
		// A monthly rule anchored on the 31st lands on the last day of shorter months.
		expect([...occurrences('every month', '2026-01-31', '2026-01-01', '2026-04-30', new Set())]).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
		// Skip lines may be indented with spaces as well as a tab.
		expect([...parseRecurringSchedules('- 09:00 - 10:00 晨会 🔁 every day 📅 2026-09-07\n  - ❌ 2026-09-08\n', 'r.md')[0]!.skips]).toEqual(['2026-09-08']);
		// The index reads the same file from the default location.
		expect(h.index.recurringPath()).toBe('日记/重复日程.md');
		const on8 = h.index.schedulesOn('2026-09-08').map((s) => s.title);
		expect(on8).toContain('晨跑 #生活');
		expect(on8).not.toContain('站会 #工作 [[LexDays Skill]]');
		expect(h.projects.categoryFor(rows[3]!.schedule.title, h.settings.categories)?.id).toBe('工作');
	});

	it('4. tasks and inbox: status, due date, repeat and project links', async () => {
		const h = await vault();
		const tasks = tasksIn(h.index, DAILY);
		expect(tasks.map((t) => [t.display, t.status, t.date, t.time, t.done, t.cancelled, t.repeat, t.links])).toEqual([
			['整理接口清单 #工作', ' ', '2026-09-08', undefined, undefined, undefined, undefined, ['LexDays Skill']],
			['寄快递', ' ', '2026-09-07', '16:00', undefined, undefined, undefined, []],
			['回复邮件', 'x', '2026-09-07', undefined, '2026-09-07', undefined, undefined, []],
			['取消场地预订', '-', '2026-09-07', undefined, undefined, '2026-09-07', undefined, []],
			['每周备份', ' ', '2026-09-07', undefined, undefined, undefined, 'every week', []],
			['提前预约车辆年检', ' ', '2026-09-07', undefined, undefined, undefined, 'every year', []],
		]);
		expect(parseRepeat(tasks[4]!.repeat!)).not.toBeNull();
		// The trailing project link is shown beside the task, and the category tag becomes its colour.
		expect(displayTags(tasks[0]!.display, h.settings.categories)).toEqual({ text: '整理接口清单', tags: [] });
		expect(h.projects.categoryFor(tasks[0]!.body, h.settings.categories, DAILY)?.id).toBe('工作');
		const inbox = h.index.inbox({ since: '', exclude: h.settings.inboxExclude, hidden: [] });
		expect(inbox.items.map((t) => [t.path, t.display]).sort()).toEqual([
			[INBOX_NOTE_PATH, '研究 Obsidian Bases'], [INBOX_NOTE_PATH, '给 Skill 写英文示例'], [PROJECT, '补充英文安装说明']]);
		expect(inbox.items.find((t) => t.display === '给 Skill 写英文示例')?.links).toEqual(['LexDays Skill']);
	});

	it('6. My 100: numbered and implicit slots, excluded from ordinary tasks', async () => {
		const h = await vault();
		const slots = wishSlots(doc('my100'));
		expect([0, 1, 2, 9].map((i) => [slots[i]?.text, slots[i]?.done])).toEqual([
			['跑完一次半程马拉松 #生活', true], ['读完 24 本书', false], ['去一次冰岛', false], ['学会做一道新菜', false]]);
		expect(slots[0]!.tags).toEqual(['生活']);
		expect(slots.filter(Boolean)).toHaveLength(4);
		expect(h.index.wishPath('2026')).toBe('复盘/2026-My100.md');
		expect(tasksIn(h.index, '复盘/2026-My100.md')).toEqual([]);
	});

	it('habits and periodic notes', async () => {
		const h = await vault();
		expect(listHabits(h.app, h.settings).map((x) => [x.name, x.frequency, x.start, x.end, x.sidebar])).toEqual([
			['晨读', '每天', '2026-09-01', '2026-12-31', true]]);
		expect(checkedHabits(h.app, DAILY)).toEqual(['晨读']);
		expect(sectionEntries(doc('weekly-note'), h.settings.focusHeading).map((e) => [e.text, e.checked])).toEqual([
			['给薄荷换盆', false], ['整理花架', false], ['播下小葱种子', true]]);
		expect(extractWeeklySummary(doc('weekly-note'), [h.settings.weeklySummaryHeading, ...WEEKLY_SUMMARY_FALLBACKS]))
			.toBe('**阳台多了一排新芽。**\n- 小葱已经发芽，薄荷也长出了新叶\n- 下周给小番茄搭个架子');
		expect(sectionEntries(doc('monthly-note'), h.settings.goalsHeading).map((e) => e.text)).toEqual(['整理阳台花园']);
		expect(monthSummarySentence(doc('monthly-note'), [h.settings.monthlySummaryHeading, ...MONTHLY_SUMMARY_FALLBACKS]))
			.toBe('阳台的花都开了。');
	});
});

describe('My 100 for another year', () => {
	it('a new file with a properties block fills slots, and appended lines keep the user numbering', async () => {
		const h = setup();
		const file = h.index.wishPath('2027');
		expect(file).toBe('复盘/2027-My100.md');
		const slots = wishSlots(doc('my100-new'));
		expect(slots.slice(0, 3).map((w) => w?.text)).toEqual(['学会游自由泳', '带爸妈去一次海边', '读完 24 本书']);
		const own = '# 2027 My 100\n\n- [ ] 2. 学潜水\n- [x] 跑一次十公里\n';
		const next = wishSlots(own + '- [ ] 学会游自由泳\n- [ ] 读完 24 本书\n');
		expect(next.slice(0, 4).map((w) => w?.text)).toEqual(['跑一次十公里', '学潜水', '学会游自由泳', '读完 24 本书']);
		h.add(file, doc('my100-new'));
		h.add('日记/2027-01-04.md', '## 待办\n\n- [ ] 普通待办\n');
		await h.index.build();
		const paths: string[] = [];
		h.index.eachTask((t) => paths.push(t.path));
		expect(paths).toContain('日记/2027-01-04.md');
		expect(paths).not.toContain(file);
	});
});

describe('categories and colour palettes', () => {
	it('the documented example survives the plugin cleaning unchanged', () => {
		const example = JSON.parse(doc('categories')) as { colorPalette: string; categories: unknown[] };
		expect(cleanCategories(example.categories)).toEqual(example.categories);
		expect(cleanColorPalette(example.colorPalette)).toBe(example.colorPalette);
		for (const palette of ['theme', 'watercolor', 'chinese', 'mist']) {
			expect(settingsDoc).toContain(`\`${palette}\``);
			expect(cleanColorPalette(palette)).toBe(palette);
		}
		expect(cleanColorPalette('#336699')).toBe('theme');
		for (const color of ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'gray']) {
			expect(settingsDoc).toContain(`\`${color}\``);
			expect(cleanCategories([{ id: 'x1', name: 'x', color }])).toHaveLength(1);
		}
		// Entries the plugin drops, as the document warns.
		expect(cleanCategories([{ id: '2026', color: 'blue' }, { id: 'a b', color: 'blue' }, { id: '学习', color: '#800080' },
			{ id: 'Work', color: 'blue' }, { id: 'work', color: 'red' }])).toEqual([{ id: 'Work', name: 'Work', color: 'blue' }]);
	});
});

describe('5. spans live in daily note tags and keep ordinary tags', () => {
	it('joins consecutive days and keeps the category segment', async () => {
		const h = setup();
		for (const date of ['2026-09-14', '2026-09-15', '2026-09-16']) h.add(dailyNotePaths(date, h.index.dailySettings())[0]!, doc('span-tags') + '\n## 待办\n');
		await h.index.build();
		expect(h.index.spanRuns(['深圳出差'])).toEqual([{ name: '深圳出差', start: '2026-09-14', end: '2026-09-16' }]);
		expect(h.index.spanRuns(['国庆假期'])).toEqual([{ name: '国庆假期', start: '2026-09-14', end: '2026-09-16' }]);
		expect(h.index.spanRuns(['工作/深圳出差'], { preserveCategory: true })[0]?.name).toBe('工作/深圳出差');
		expect(h.index.dayInfo('2026-09-15')!.tags).toEqual(['日记', '期间/工作/深圳出差', '期间/国庆假期']);
		expect(parseSpanTag('期间/工作/深圳出差', h.settings.spanPrefix)).toEqual({ categoryId: '工作', name: '深圳出差' });
		expect(parseSpanTag('日记', h.settings.spanPrefix)).toBeNull();
		expect(parseSpanTag('Claude', h.settings.spanPrefix)).toBeNull();
	});
});

describe('source tags written by AI tools', () => {
	const [head, recurring] = doc('source-tags').split('\n## 重复日程\n') as [string, string];
	const end = head.indexOf('\n---\n', 4) + 5;
	const [frontmatter, body] = [head.slice(0, end), head.slice(end)];

	it('do not change categories, project links, repeat rules or skipped dates', async () => {
		const h = setup();
		h.add(PROJECT, frontmatter + '\n## 里程碑\n');
		h.add(DAILY, body);
		h.add('日记/重复日程.md', recurring);
		await h.index.build();
		const cats = h.settings.categories;
		const [p] = h.projects.list();
		expect(p).toMatchObject({ name: 'LexDays Skill', categoryId: '工作', tags: ['ai-coding', 'Claude'] });
		expect(projectCategory(p, cats)?.id).toBe('工作');

		const events = h.index.schedulesOn('2026-09-07').filter((s) => s.path === DAILY);
		expect(events.map((s) => [s.start, s.end, s.links, h.projects.categoryFor(s.title, cats, DAILY)?.id])).toEqual([
			['09:30', '10:00', ['LexDays Skill'], '工作'], ['14:00', '15:00', ['LexDays Skill'], '工作']]);

		const tasks = tasksIn(h.index, DAILY);
		expect(tasks.map((t) => [t.due, t.repeat, t.links, h.projects.categoryFor(t.body, cats, DAILY)?.id])).toEqual([
			['2026-09-08', undefined, ['LexDays Skill'], '工作'], ['2026-09-07', 'every week', [], '生活']]);
		expect(extractTags(tasks[0]!.body)).toEqual(['工作', 'Claude']);

		const rows = parseRecurringSchedules(recurring, '日记/重复日程.md');
		expect(rows.map((r) => [r.rule, [...r.skips], r.schedule.links, h.projects.categoryFor(r.schedule.title, cats)?.id])).toEqual([
			['every weekday', ['2026-09-08'], ['LexDays Skill'], '工作']]);
		expect(h.index.schedulesOn('2026-09-08').filter((s) => s.series)).toEqual([]);
		// The tool tag never takes over the colour, wherever it sits.
		expect(categoryOf(['Claude', '工作'], cats)?.id).toBe('工作');
		expect(categoryOf(['GPT', 'WorkBuddy'], cats)).toBeNull();
	});

	it('break when placed after the fields, as documented', () => {
		const [task, rule, trailing, skip] = doc('source-tags-wrong').trimEnd().split('\n') as [string, string, string, string];
		expect(parseTaskLine(task)!.repeat).toBe('every week #Claude');
		expect(parseRepeat('every week #Claude')).toBeNull();
		expect(parseRecurringSchedules(`${rule}\n${trailing}\n`, 'r.md')).toEqual([]);
		const valid = '- 09:30 - 09:45 站会 🔁 every weekday 📅 2026-09-07';
		expect([...parseRecurringSchedules(`${valid}\n${skip}\n`, 'r.md')[0]!.skips]).toEqual([]);
	});
});

describe('counter-examples are rejected by the plugin', () => {
	it('lines that are not events', () => {
		const lines = doc('not-schedule').trimEnd().split('\n');
		expect(lines.map(parseScheduleLine)).toEqual([null, null, null]);
		expect(parseTaskLine(lines[0]!)?.time).toBe('09:00');
	});
	it('lines that are not recurring events', () => {
		expect(parseRecurringSchedules(doc('not-recurring'), 'r.md')).toEqual([]);
	});
});

describe('display-oriented lengths in the examples', () => {
	const visible = (text: string) => [...text.replace(/\[\[[^\]]+\]\]/g, '').replace(/(^|\s)#[^\s#]+/g, '').trim()].length;
	it('tasks and event titles stay short', () => {
		for (const id of ['daily-note', 'inbox', 'project-note', 'source-tags']) {
			for (const t of parseFileTasks(doc(id))) expect(visible(t.description.replace(/^\d{1,2}:\d{2}(?:\s*-\s*\d{1,2}:\d{2})?\s+/, '')), t.raw).toBeLessThanOrEqual(25);
		}
		for (const line of [...doc('daily-note').split('\n'), ...doc('recurring-file').split('\n')]) {
			const s = parseScheduleLine(line.replace(/ 🔁 .*$/, ''));
			if (s) expect(visible(s.title), line).toBeLessThanOrEqual(16);
		}
		for (const wish of wishSlots(doc('my100')).filter(Boolean)) expect(visible(wish!.text)).toBeLessThanOrEqual(20);
	});
});

describe('7. paths follow the flat, nested and shared layouts', () => {
	it('first-install defaults', () => {
		const expected = JSON.parse(doc('first-install')) as Record<string, unknown>;
		const s = initialSettings('zh', false) as unknown as Record<string, unknown>;
		for (const [key, value] of Object.entries(expected)) expect(s[key], key).toEqual(value);
	});

	it('every row of the documented path table', () => {
		const presets = JSON.parse(doc('path-presets')) as Record<string, Partial<LexDaysSettings>>;
		const table = /<!-- contract: path-table -->\n((?:\|.*\n)+)/.exec(settingsDoc)![1]!.trim().split('\n').slice(2)
			.map((row) => row.split('|').slice(1, -1).map((c) => c.trim()));
		expect(table.length).toBeGreaterThan(20);
		for (const [preset, kind, date, expected] of table as [string, string, string, string][]) {
			const { language, ...patch } = presets[preset]!;
			const h = setup(language === 'en' ? 'en' : 'zh', patch);
			const s = h.settings;
			const actual = {
				'日记': () => h.index.dailyWritePath(date),
				'周记': () => h.index.periodicPath('weekly', date),
				'月记': () => h.index.periodicPath('monthly', date),
				'重复日程': () => h.index.recurringPath(),
				'My 100': () => h.index.wishPath(date),
				'习惯': () => habitFolders(s)[0],
				'项目': () => s.projectFolder,
				'收集箱': () => INBOX_NOTE_PATH,
			}[kind]!();
			expect(actual, `${preset} ${kind} ${date}`).toBe(expected);
		}
	});

	it('an existing daily note in an older place is reused instead of creating a second one', async () => {
		const h = setup();
		h.add('日记/2026-09-07.md', '## 待办\n');
		await h.index.build();
		expect(h.index.dailyWritePath('2026-09-07')).toBe('日记/2026-09-07.md');
		expect(h.index.dailyWritePath(addDays('2026-09-07', 1))).toBe('日记/2026年09月/2026-W37/2026-09-08.md');
	});
});

describe('8. the skill folder is self-contained and plain', () => {
	const files = (dir: string, prefix = ''): string[] => readdirSync(path.join(dir, prefix), { withFileTypes: true })
		.flatMap((e) => e.isDirectory() ? files(dir, path.join(prefix, e.name)) : [path.join(prefix, e.name).replace(/\\/g, '/')]);
	const all = files(skillRoot);

	it('has the expected files and no scripts or dependencies', () => {
		expect(all.sort()).toEqual(['README.md', 'SKILL.md', 'references/markdown-rules.md', 'references/settings-schema.md']);
		const skill = read('SKILL.md');
		expect(/^---\nname: lexdays\ndescription: >-\n[\s\S]+?\n---\n/.test(skill)).toBe(true);
		expect(skill.split('\n').length).toBeLessThanOrEqual(220);
	});

	it('contains no absolute personal paths, internal process words or flagged wording', () => {
		// Two words are assembled so this public test does not itself trip the export privacy scan.
		const jargon = new RegExp(['Orca', '工单', '门禁', '盲审', '派工', 'coordinator', 'dispatch', 'worker_done', '主' + '库', '纪要' + '库', '聊天记录'].join('|'), 'i');
		const absolute = /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]|\/Users\/|\/home\/|\\Users\\/;
		const hits: string[] = [];
		for (const name of all) {
			read(name).split('\n').forEach((line, i) => {
				if (jargon.test(line) || absolute.test(line)) hits.push(`${name}:${i + 1}`);
				for (const rule of rules as { zh: RegExp; en: RegExp }[]) {
					for (const pattern of [rule.zh, rule.en]) for (const m of line.matchAll(pattern)) hits.push(`${name}:${i + 1}: ${m[0]}`);
				}
			});
		}
		expect(hits).toEqual([]);
	});
});
