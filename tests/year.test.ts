import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type LexDaysPlugin from '../src/main';
import { TaskIndex, type DayInfo, type Task } from '../src/data/index';
import { Projects } from '../src/data/projects';
import type { Schedule } from '../src/domain/schedule';
import { addDays } from '../src/domain/dates';
import { moodSticker } from '../src/domain/mood';
import { parseTaskLine } from '../src/domain/task';
import type { StatsTask } from '../src/domain/project-stats';
import { splitInline } from '../src/domain/inline';
const T = (text: string) => ({ kind: 'text', text });
const S = (...c: unknown[]) => ({ kind: 'strong', children: c.map((x) => (typeof x === 'string' ? T(x) : x)) });
import { capSpans, doneTasksByMonth, firstSentence, sourceSentence, isLeapYear, monthSummarySentence, moodTrendStops, yearTimedMinutes, stickerLevel,
	yearBounds, yearCutoff, yearHabitRow, yearMoodGrid, yearShare, yearSpans, type YearDayInput, type YearAllocation } from '../src/domain/year';
import { initialSettings } from '../src/settings/defaults';
import { loadYearNotes, yearModel } from '../src/stores/year';
import { listHabits } from '../src/data/habits';
import { setLang, t } from '../src/i18n';
import { TFile, vaultHarness } from './support/obsidian';

vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock(import('../src/data/habits'), async (original) => ({
	...await original(), listHabits: vi.fn(() => []),
}));
const today = '2026-06-15';
const stickerOf = (word: string) => moodSticker(word)?.kind;
const input = (extra: Partial<YearDayInput> = {}): YearDayInput => ({ hasNote: true, hasEntry: true, summary: '', ...extra });
const timed = (extra: Partial<YearAllocation> = {}): YearAllocation => ({ minutes: 60, category: null, ...extra });
const stats = (extra: Partial<StatsTask> = {}): StatsTask => ({ status: 'x', ...extra });
const categories = [{ id: 'work', name: '工作', color: 'blue' as const }];

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${today}T12:00:00`)); vi.mocked(listHabits).mockReset().mockReturnValue([]); setLang('zh'); });
afterEach(() => { vi.useRealTimers(); setLang('zh'); });

describe('year boundaries and sparse mood grid', () => {
	it.each([[2028, 366, 29], [2026, 365, 28], [2100, 365, 28], [2000, 366, 29]])('uses real calendar days for %i', (year, days, feb) => {
		expect(yearBounds(year)).toEqual({ from: `${year}-01-01`, to: `${year}-12-31`, days });
		expect(isLeapYear(year)).toBe(days === 366);
		const grid = yearMoodGrid(year, `${year}-12-31`, () => undefined, stickerOf);
		expect(grid).toHaveLength(12); expect(grid[1]!.cells).toHaveLength(feb);
		for (const month of [4, 6, 9, 11]) expect(grid[month - 1]!.cells).toHaveLength(30);
		expect(grid.flatMap((m) => m.cells)).toHaveLength(days);
	});
	it('cuts past, current and future years correctly and never queries future cells', () => {
		expect(yearCutoff(2025, today)).toBe('2025-12-31'); expect(yearCutoff(2026, today)).toBe(today); expect(yearCutoff(2027, today)).toBe('2026-12-31');
		const dayOf = vi.fn(() => undefined);
		const cells = yearMoodGrid(2026, today, dayOf, stickerOf).flatMap((m) => m.cells);
		expect(cells.every((c) => c.mark === (c.date > today ? 'future' : 'none'))).toBe(true);
		expect(cells.filter((c) => c.today).map((c) => c.date)).toEqual([today]);
		expect(yearMoodGrid(2027, today, dayOf, stickerOf).flatMap((m) => m.cells).every((c) => c.mark === 'future')).toBe(true);
		expect(dayOf.mock.calls.length).toBe(cells.filter((c) => c.date <= today).length);
	});
	it('smooths seven-day mood windows across months, leaving future dates and empty stretches neutral', () => {
		const values = new Map([['2026-01-31', 1], ['2026-02-01', 5]]);
		const days = yearMoodGrid(2026, '2026-02-02', (d) => input({ mood: values.get(d) }), stickerOf).flatMap((m) => m.cells);
		const timeline = moodTrendStops(days).map((stop) => [Math.round(stop.position / 100 * days.length + 0.5), stop.strength]);
		expect(timeline).toEqual([[1, null], [27, null], [28, -100], [29, 0], [33, 0], [34, null], [365, null]]);
	});
	it('distinguishes blank templates, notes, moods and handwritten words', () => {
		const values = new Map<string, YearDayInput>([
			...Array.from({ length: 5 }, (_, i): [string, YearDayInput] => [`2026-01-0${i + 1}`, input({ mood: i + 1 })]),
			['2026-01-06', input({ moodWord: '有点累' })], ['2026-01-07', input({ moodWord: '开心推进' })],
			['2026-01-08', input({ moodWord: '无法归档' })], ['2026-01-09', input({ hasEntry: false })],
			['2026-01-10', input({ summary: '**做好了**。继续。' })],
		]);
		const cells = yearMoodGrid(2026, today, (d) => values.get(d), stickerOf)[0]!.cells;
		expect(cells.slice(0, 5).map((c) => [c.mark, c.level])).toEqual([1, 2, 3, 4, 5].map((n) => ['mood', n]));
		expect(cells[5]).toMatchObject({ mark: 'mood', level: 2, word: '有点累' });
		expect(cells[6]).toMatchObject({ mark: 'mood', level: 4 }); expect(cells[7]!.mark).toBe('word');
		expect(cells[8]!.mark).toBe('none'); expect(cells[9]).toMatchObject({ mark: 'note', summaryFirst: '做好了。' });
		expect(stickerLevel('plain')).toBeUndefined(); expect(stickerLevel('love')).toBe(5);
	});
});

describe('annual completions and timed shares', () => {
	it('uses completion, display then note dates, excludes cancelled, invalid and future records', () => {
		const tasks = [stats({ done: '2026-12-31', date: '2025-12-31' }), stats({ done: '2027-01-01', date: '2026-12-31' }),
			stats({ date: '2026-01-01' }), stats({ noteDate: '2026-02-01' }), stats({ status: '-', done: '2026-01-01' }),
			stats({ status: ' ', date: '2026-01-01' }), stats({ done: '2026-02-30' }), stats({ done: '2026-12-30' })];
		expect(doneTasksByMonth(tasks, '2026-01-01', '2026-12-31')).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
		expect(doneTasksByMonth(tasks, '2026-01-01', today).reduce((a, b) => a + b, 0)).toBe(2);
		expect(doneTasksByMonth(tasks, '2027-01-01', '2026-12-31').reduce((a, b) => a + b, 0)).toBe(0);
	});
	it('clips midnight and year edges, including a missing end crossing midnight', () => {
		const minutes = yearTimedMinutes('2026-01-01', '2026-12-31');
		expect(minutes('2025-12-31', '22:00', '02:00', '2026-01-01')).toBe(120);
		expect(minutes('2026-12-31', '22:00', '02:00', '2027-01-01')).toBe(120);
		expect(minutes('2026-01-01', '23:30')).toBe(60);
		const firstDay = yearTimedMinutes('2026-01-01', '2026-01-01');
		expect(firstDay('2026-01-01', '23:30')).toBe(30);
		expect(firstDay('2025-12-31', '23:30')).toBe(30);
		expect(firstDay('2026-01-01', '9:00')).toBe(60);
		expect(minutes('2020-01-01', '22:00', '02:00', '2030-01-01')).toBe(365 * 1440);
	});
	it('rejects malformed clocks, negative durations and invalid dates', () => {
		const minutes = yearTimedMinutes('2026-01-01', '2026-01-01');
		for (const [date, start, end, endDate] of [
			['2026-01-01', '24:00'], ['2026-01-01', '09:00', '25:00'], ['2026-01-01', '09:00', '08:00'],
			['2026-02-30', '09:00'], ['2026-01-01', '09:00', undefined, 'bad'], ['2026-01-01', '09:00', '09:00'],
		]) expect(minutes(date!, start!, end, endDate)).toBe(0);
		expect(minutes('2026-01-01', '09:00', '24:00')).toBe(900);
	});
	it('prefers categories, retains uncategorized minutes, and rounds percentages to 100.0', () => {
		const items = [0, 1, 2].map((i) => timed({ category: { id: String(i), name: String(i), color: 'blue' } }));
		const share = yearShare(items, items.map((i) => i.category!));
		expect(share.mode).toBe('category'); expect(share.segments.reduce((n, s) => n + s.percent, 0)).toBeCloseTo(100, 10);
		const mixed = yearShare([timed({ category: categories[0] }), timed()], categories);
		expect(mixed.totalMinutes).toBe(mixed.segments.reduce((n, s) => n + s.minutes, 0));
		expect(mixed.segments[1]).toMatchObject({ id: '', name: '', minutes: 60 });
	});
	it('falls back to project hours then none, keeping the total independent of display mode', () => {
		const items = [0, 1, 2].map((i) => timed({ project: { path: `${i}.md`, name: String(i), color: 'gray' } }));
		const share = yearShare([...items, timed()], []);
		expect(share.mode).toBe('project'); expect(share.totalMinutes).toBe(240);
		expect(share.segments.reduce((n, s) => n + s.minutes, 0)).toBe(240);
		expect(share.segments.reduce((n, s) => n + s.percent, 0)).toBe(100);
		expect(yearShare([timed()], [])).toEqual({ mode: 'none', totalMinutes: 60, segments: [] });
		expect(yearShare([], categories)).toEqual({ mode: 'none', totalMinutes: 0, segments: [] });
	});
});

describe('annual spans and habits', () => {
	it('keeps real cross-year boundaries and one-day spans', () => {
		const spans = yearSpans([{ name: '跨年', start: '2025-12-30', end: '2026-01-02' }, { name: '生日', start: today, end: today }, { name: '未来', start: '2027-01-01', end: '2027-01-02' }], '2026-01-01', today);
		expect(spans).toEqual([{ name: '跨年', start: '2025-12-30', end: '2026-01-02', days: 4 }, { name: '生日', start: today, end: today, days: 1 }]);
		expect(yearSpans([], '2026-01-01', today)).toEqual([]);
	});
	it('caps by duration with earlier ties, then restores chronological order without changing input', () => {
		const spans = Array.from({ length: 30 }, (_, i) => ({ name: String(i), start: addDays('2026-01-01', i), end: addDays('2026-01-01', i * 2), days: i + 1 }));
		const capped = capSpans(spans, 24);
		expect(capped.more).toBe(6); expect(capped.shown.map((s) => s.name)).toEqual(spans.slice(6).map((s) => s.name));
		expect(capSpans(spans.map((s) => ({ ...s, days: 1 })), 2).shown.map((s) => s.name)).toEqual(['0', '1']);
		expect(capSpans(spans, 0)).toEqual({ shown: [], more: 30 }); expect(spans[0]!.name).toBe('0');
	});
	it('counts only effective elapsed days and never queries future or out-of-range habit days', () => {
		const checked = vi.fn(() => true);
		const row = yearHabitRow(yearMoodGrid(2026, today, () => undefined, stickerOf), '2026-01-15', { start: '2026-01-10', end: '2026-01-20' }, checked);
		expect(row.months[0]).toMatchObject({ on: 6, active: 6, percent: 100 });
		expect(row.months[1]!.percent).toBe(0); expect(row.count).toBe(6);
		expect(row.months[0]!.days[8]).toBe('out'); expect(row.months[0]!.days[15]).toBe('future'); expect(row.months[0]!.days[20]).toBe('out');
		expect(checked).toHaveBeenCalledTimes(6);
		expect(yearHabitRow(yearMoodGrid(2028, today, () => undefined, stickerOf), '2028-12-31', {}, () => true).count).toBe(366);
	});
});

describe('summary sentences from the configured section only', () => {
	it('strips inline markdown and aliases, recognizes Chinese and English punctuation', () => {
		expect(firstSentence('**搬完** [[房子|家]]。还有事。')).toBe('搬完 家。');
		expect(firstSentence('Moved. Then continued.')).toBe('Moved.');
		expect(firstSentence('Version 1.2 is ready! Next.')).toBe('Version 1.2 is ready!');
		expect(firstSentence('a'.repeat(61))).toBe('a'.repeat(60) + '…');
		expect(firstSentence('😀'.repeat(61))).toBe('😀'.repeat(60) + '…');
	});
	it('keeps semicolons inside a sentence and only stops at sentence punctuation', () => {
		expect(firstSentence('A steady start; then shipped. Next month.')).toBe('A steady start; then shipped.');
		expect(firstSentence('起步平稳；随后交付。下月继续。')).toBe('起步平稳；随后交付。');
		expect(firstSentence('A steady start; then shipped')).toBe('A steady start; then shipped');
	});
	it('backs off partial English words without shortening complete words or Chinese text', () => {
		const prefix = 'A steady start and a calm finish; we shipped the app and';
		expect(firstSentence(`${prefix} polished the details.`)).toBe(`${prefix}…`);
		expect(firstSentence('Alpha beta gamma', 10)).toBe('Alpha beta…');
		expect(firstSentence('Alpha beta gamma', 11)).toBe('Alpha beta…');
		expect(firstSentence('Alpha beta gamma', 9)).toBe('Alpha…');
		expect(firstSentence('字'.repeat(61))).toBe('字'.repeat(60) + '…');
		expect(firstSentence('字'.repeat(60))).toBe('字'.repeat(60));
	});
	it('reads list and checkbox text, tries headings in priority order and honors empty sections', () => {
		expect(monthSummarySentence('## 月度总结\n- [x] 搬完家。还有事。', ['月度总结'])).toBe('搬完家。');
		expect(monthSummarySentence('## 月度复盘\n1. **搬家**。还有。', ['月度总结', '月度复盘'])).toBe('**搬家**。');
		expect(monthSummarySentence('## 月度复盘\n后备。\n## 月度总结\n\n## 其他\n正文。', ['月度总结', '月度复盘'])).toBe('');
		expect(monthSummarySentence('## 自定\nMoved. Then…', ['## 自定', 'Monthly review'])).toBe('Moved.');
	});
	it('never substitutes an unrelated body paragraph or a heading in YAML, code or comments', () => {
		const content = ['---', '## 月度总结', '伪内容。', '---', '正文不能当总结。', '```md', '## 月度总结', '代码。', '```', '<!--', '## 月度总结', '-->', '%%', '## 月度总结', '%%', '## 其他', '其他。'].join('\n');
		expect(monthSummarySentence(content, ['月度总结'])).toBe('');
		expect(monthSummarySentence('# 月度总结\n一级标题不认。', ['月度总结'])).toBe('');
	});
	it('skips code, comments, HTML, separators and subheadings within the section', () => {
		const content = ['## 月度总结', '~~~md', '代码。', '~~~', '<!-- comment -->', '%% hidden %%', '<div>HTML。</div>', '- - -', '### 小节', '> - [x] **搬完** [[房屋|家]]。后面。', '## 其他', '不能读。'].join('\n');
		expect(monthSummarySentence(content, ['月度总结'])).toBe('**搬完** [[房屋|家]]。');
		expect(monthSummarySentence('## 月度总结\n' + '字'.repeat(61), ['月度总结'])).toBe('字'.repeat(61));
	});
	it('keeps markdown source for the view and carries a closing marker after the stop', () => {
		expect(sourceSentence('**周末去河边散步，买了一束花。 **后面。')).toBe('**周末去河边散步，买了一束花。 **');
		expect(sourceSentence('**粗**。 **下一句**')).toBe('**粗**。');
		expect(sourceSentence('见 `a. b` 和 [[x. y]]。后句。')).toBe('见 `a. b` 和 [[x. y]]。');
	});
	it.each([
		['**第一句。第二句**', '**第一句。**', [S('第一句。')]],
		['==高。亮==', '==高。==', [{ kind: 'mark', children: [T('高。')] }]],
		['~~划。掉~~', '~~划。~~', [{ kind: 'del', children: [T('划。')] }]],
		['*斜。体*', '*斜。*', [{ kind: 'em', children: [T('斜。')] }]],
		['***粗斜。后***', '***粗斜。***', [S({ kind: 'em', children: [T('粗斜。')] })]],
		['**外 *里。后* 尾**', '**外 *里。***', [S(T('外 '), { kind: 'em', children: [T('里。')] })]],
		['`a。b` 后句。再一句。', '`a。b` 后句。', [{ kind: 'code', text: 'a。b' }, T(' 后句。')]],
		['**粗**。 **下一句**', '**粗**。', [S('粗'), T('。')]],
		['a * b。后', 'a * b。', [T('a * b。')]],
		['foo_bar。后', 'foo_bar。', [T('foo_bar。')]],
	])('formatting that spans sentences is closed at the cut: %s', (input, sentence, tokens) => {
		expect(sourceSentence(input)).toBe(sentence);
		expect(splitInline(sentence)).toEqual(tokens);
		expect(monthSummarySentence(`## 月度总结\n${input}`, ['月度总结'])).toBe(sentence);
	});
	it('ignores block HTML and indented code including fake headings inside them', () => {
		const content = '## 月度总结\n<div>\n## 假标题\n隐藏。\n</div>\n    代码。\n有效。后句。';
		expect(monthSummarySentence(content, ['月度总结'])).toBe('有效。');
	});
});

function host(tasks: Task[] = [], schedules: Schedule[] = []) {
	const infos = new Map<string, DayInfo>(), paths = new Map<string, string>();
	const files = new Map<string, TFile>(), contents = new Map<TFile, string>();
	const index = { version: 1, sandboxed: false, eachTask: vi.fn((fn: (t: Task) => void) => tasks.forEach(fn)),
		eachSchedule: vi.fn((fn: (s: Schedule, path: string) => void) => schedules.forEach((s) => fn(s, 'events.md'))),
		dayInfo: vi.fn((d: string) => infos.get(d)), dailyPath: vi.fn((d: string) => paths.get(d)), memosOn: vi.fn(() => []),
		spanRuns: vi.fn(() => []), tasksOn: vi.fn(() => { throw new Error('daily scan forbidden'); }), schedulesOn: vi.fn(() => { throw new Error('daily scan forbidden'); }),
		periodicPath: vi.fn((_kind: string, date: string) => `months/${date.slice(0, 7)}.md`), refreshStorageSettings: vi.fn(async () => {}) };
	const vault = { getAbstractFileByPath: vi.fn((p: string) => files.get(p)), cachedRead: vi.fn(async (f: TFile) => contents.get(f) ?? ''), create: vi.fn(), modify: vi.fn() };
	const projects = { version: 1, ofTask: vi.fn(() => undefined), categoryFor: Projects.prototype.categoryFor, ofText: () => undefined, byPath: () => undefined };
	const plugin = { index, projects, settings: initialSettings('zh', false), app: { vault } } as unknown as LexDaysPlugin;
	return { plugin, index, vault, infos, paths, files, contents, projects };
}
const task = (date: string, extra: Partial<Task> = {}): Task => ({ ...parseTaskLine('- [x] 09:00 - 10:00 工作')!, line: 0, raw: '- [x] 09:00 - 10:00 工作', path: 'tasks.md', isDaily: false, date, ...extra });

describe('year store traversal, cache and read boundaries', () => {
	it('retains categorized span identities and separates equal labels across categories', async () => {
		const h = vaultHarness(), settings = initialSettings('zh', false);
		settings.folderLayout = 'flat'; settings.dailyFolder = 'journal'; settings.dailyFormat = 'YYYY-MM-DD';
		for (const [date, name] of [
			['2025-12-31', '工作/东京调研'], ['2026-01-01', '工作/东京调研'],
			['2026-01-02', '生活/东京调研'], ['2026-01-03', '东京调研'],
			['2026-01-04', '个人/阅读'],
		]) h.add(`journal/${date}.md`, `---\ntags: ["#期间/${name}"]\n---\n`);
		const index = new TaskIndex(h.app, () => settings), projects = new Projects(h.app); await index.build();
		const plugin = { app: h.app, settings, index, projects } as unknown as LexDaysPlugin;
		const model = yearModel(plugin, '2026-01-01');
		expect(model.spans).toEqual([
			{ name: '工作/东京调研', start: '2025-12-31', end: '2026-01-01', days: 2 },
			{ name: '生活/东京调研', start: '2026-01-02', end: '2026-01-02', days: 1 },
			{ name: '东京调研', start: '2026-01-03', end: '2026-01-03', days: 1 },
			{ name: '个人/阅读', start: '2026-01-04', end: '2026-01-04', days: 1 },
		]);
		expect(model.figures.spans).toBe(4);
		// Project feeds still match and merge by display name through the default mode.
		expect(index.spanRuns(['东京调研'])).toEqual([{ name: '东京调研', start: '2025-12-31', end: '2026-01-03' }]);
	});
	it('aggregates the production in-memory index with categories, cross-year spans and summaries', async () => {
		const h = vaultHarness(), settings = initialSettings('zh', false);
		settings.folderLayout = 'flat'; settings.dailyFolder = 'journal'; settings.dailyFormat = 'YYYY-MM-DD'; settings.categories = categories;
		h.add('journal/2025-12-31.md', '---\ntags: ["期间/跨年"]\n---\n');
		h.add('journal/2026-01-01.md', '---\ntags: ["期间/跨年"]\n心情: 有点累\n---\n## 今日总结\n**搬家**。休息。\n## 待办\n- [x] 09:00 - 10:00 工作 #work ✅ 2026-01-01\n## 日程\n- 22:00 - 2026-01-02 02:00 行程 #work\n');
		h.add('journal/2026-01-02.md', '## 待办\n\n## 今日总结\n');
		const index = new TaskIndex(h.app, () => settings), projects = new Projects(h.app); await index.build();
		const plugin = { app: h.app, settings, index, projects } as unknown as LexDaysPlugin;
		const taskScan = vi.spyOn(index, 'tasksOn'), scheduleScan = vi.spyOn(index, 'schedulesOn');
		const model = yearModel(plugin, '2026-12-01');
		expect(model.figures).toEqual({ noteDays: 2, doneTasks: 1, minutes: 300, spans: 1 });
		expect(model.months[0]).toMatchObject({ noteDays: 2, doneTasks: 1, highlights: model.spans });
		expect(model.months[1]).toMatchObject({ noteDays: 0, doneTasks: 0, highlights: [] });
		expect(model.spans[0]).toEqual({ name: '跨年', start: '2025-12-31', end: '2026-01-01', days: 2 });
		expect(model.share).toMatchObject({ mode: 'category', totalMinutes: 300 });
		expect(model.months[0]!.cells[0]).toMatchObject({ mark: 'mood', level: 2, summaryFirst: '搬家。' });
		expect(taskScan).not.toHaveBeenCalled(); expect(scheduleScan).not.toHaveBeenCalled();
	});
	it('returns zero figures for empty and future years without per-day task scans', () => {
		const h = host();
		for (const year of [2026, 2027]) {
			const model = yearModel(h.plugin, `${year}-01-01`);
			expect(model.figures).toEqual({ noteDays: 0, doneTasks: 0, minutes: 0, spans: 0 }); expect(model.share.mode).toBe('none');
		}
		expect(h.index.eachTask).toHaveBeenCalledTimes(2); expect(h.index.eachSchedule).toHaveBeenCalledTimes(2); expect(h.index.spanRuns).toHaveBeenCalledTimes(2);
		expect(h.index.tasksOn).not.toHaveBeenCalled(); expect(h.index.schedulesOn).not.toHaveBeenCalled(); expect(h.vault.cachedRead).not.toHaveBeenCalled();
	});
	it('counts occupied diary days, uses ownSummary and exposes the existing daily path', () => {
		const h = host([task('2026-01-01')], [{ date: '2026-01-02', start: '09:00', end: '10:00', title: '日程', links: [], line: 0, raw: '' }]);
		for (const d of ['2026-01-01', '2026-01-02', '2026-01-03']) { h.paths.set(d, `${d}.md`); h.infos.set(d, { mood: undefined, tags: [], habits: [], summary: '回退正文不能算内容', ownSummary: '' }); }
		h.plugin.settings.categories = categories;
		const model = yearModel(h.plugin, '2026-01-01');
		expect(model.figures).toEqual({ noteDays: 2, doneTasks: 1, minutes: 120, spans: 0 });
		expect(model.months[0]!.cells[2]).toMatchObject({ mark: 'none', summaryFirst: '' });
		expect(model.dailyPath('2026-01-01')).toBe('2026-01-01.md'); expect(model.dailyPath('2026-01-04')).toBeUndefined();
		expect(listHabits).toHaveBeenCalledOnce();
	});
	it('caches three recent models and invalidates by index, week start, date and language', () => {
		const h = host(), first = yearModel(h.plugin, '2026-01-01');
		expect(yearModel(h.plugin, '2026-12-31')).toBe(first);
		yearModel(h.plugin, '2025-01-01'); yearModel(h.plugin, '2024-01-01');
		expect(yearModel(h.plugin, '2026-01-01')).toBe(first);
		yearModel(h.plugin, '2023-01-01');
		const calls = h.index.eachTask.mock.calls.length;
		yearModel(h.plugin, '2025-01-01'); expect(h.index.eachTask).toHaveBeenCalledTimes(calls + 1);
		h.index.version++; expect(yearModel(h.plugin, '2026-01-01')).not.toBe(first);
		h.plugin.settings.weekStart = 0; const next = yearModel(h.plugin, '2026-01-01');
		vi.setSystemTime(new Date('2026-06-16T12:00:00')); expect(yearModel(h.plugin, '2026-01-01')).not.toBe(next);
		setLang('en'); expect(yearModel(h.plugin, '2026-01-01')).not.toBe(next);
		const english = yearModel(h.plugin, '2026-01-01'); h.plugin.settings.categories = categories;
		expect(yearModel(h.plugin, '2026-01-01')).not.toBe(english);
	});
	it('filters habit effective years and isolates sandbox habits', () => {
		const h = host();
		vi.mocked(listHabits).mockReturnValue([{ name: '阅读', path: 'habits/read.md', tags: [], frequency: '每天', sidebar: true, start: '2026-01-02', end: '2026-02-01' },
			{ name: '旧习惯', path: 'old.md', tags: [], frequency: '每天', sidebar: true, end: '2025-12-31' }]);
		h.infos.set('2026-01-02', { habits: ['阅读'], tags: [], summary: '', ownSummary: '' });
		expect(yearModel(h.plugin, '2026-01-01').habits.map((h) => [h.name, h.count])).toEqual([['阅读', 1]]);
		h.index.sandboxed = true; expect(yearModel(h.plugin, '2026-01-01').habits).toEqual([]); expect(listHabits).toHaveBeenCalledOnce();
	});
	it('reads only existing files among twelve deterministic monthly paths, without creating or modifying', async () => {
		const h = host();
		const file = new TFile('months/2026-02.md'); h.files.set(file.path, file); h.contents.set(file, '## 月度复盘\n- [x] 搬完家。还有。');
		const notes = await loadYearNotes(h.plugin, 2026);
		expect(notes).toHaveLength(12); expect(notes[1]).toEqual({ month: 2, path: file.path, exists: true, sentence: '搬完家。' });
		expect(notes[0]).toEqual({ month: 1, path: 'months/2026-01.md', exists: false, sentence: '' });
		expect(h.index.refreshStorageSettings).toHaveBeenCalledOnce(); expect(h.index.periodicPath).toHaveBeenCalledTimes(12);
		expect(h.vault.cachedRead).toHaveBeenCalledExactlyOnceWith(file); expect(h.vault.create).not.toHaveBeenCalled(); expect(h.vault.modify).not.toHaveBeenCalled();
	});
	it('isolates sandbox reads both before and after settings refresh', async () => {
		const h = host(); h.index.sandboxed = true;
		expect((await loadYearNotes(h.plugin, 2026)).every((n) => !n.exists && !n.path && !n.sentence)).toBe(true);
		expect(h.index.refreshStorageSettings).not.toHaveBeenCalled();
		h.index.sandboxed = false; h.index.refreshStorageSettings.mockImplementation(async () => { h.index.sandboxed = true; });
		expect((await loadYearNotes(h.plugin, 2026)).every((n) => !n.path)).toBe(true);
		expect(h.vault.getAbstractFileByPath).not.toHaveBeenCalled(); expect(h.vault.cachedRead).not.toHaveBeenCalled();
	});
	it('aggregates 3000 tasks and 3000 schedules in under 80ms, then hits cache in under 1ms', () => {
		const tasks = Array.from({ length: 3000 }, (_, i) => task(addDays('2026-01-01', i % 150)));
		const schedules = tasks.map((t, line) => ({ date: t.date!, title: '日程 #work', start: '11:00', end: '12:00', links: [], line, raw: '' }));
		const h = host(tasks, schedules); h.plugin.settings.categories = categories;
		const start = performance.now(), model = yearModel(h.plugin, '2026-01-01'), elapsed = performance.now() - start;
		const cacheStart = performance.now(), cached = yearModel(h.plugin, '2026-12-31'), hit = performance.now() - cacheStart;
		expect(cached).toBe(model); expect(model.figures.doneTasks).toBe(3000); expect(model.figures.minutes).toBe(360000);
		expect(h.index.eachTask).toHaveBeenCalledOnce(); expect(h.index.eachSchedule).toHaveBeenCalledOnce(); expect(h.index.spanRuns).toHaveBeenCalledOnce();
		expect(elapsed).toBeLessThan(80); expect(hit).toBeLessThan(1);
		console.log(`yearModel synthetic 3000 tasks + 3000 schedules: ${elapsed.toFixed(3)} ms; cached ${hit.toFixed(3)} ms`);
	});
	it('provides all eleven bilingual entries', () => {
		const entries = [['本年', 'This year'], ['{y} 年', '{y}'], ['日记 {n} 天', 'Days journaled: {n}'], ['完成待办 {n} 条', 'Tasks done: {n}'], ['日程 {n} 小时', 'Event hours: {n}'], ['期间 {n} 段', 'Spans: {n}'], ['没有记录', 'No entry'], ['没记心情', 'No mood'], ['月度总结', 'Monthly review'], ['{n} 天', '{n} d'], ['还有 {n} 段', '{n} more']];
		for (const [key, en] of entries) { setLang('zh'); expect(t(key!)).toBe(key); setLang('en'); expect(t(key!)).toBe(en); }
	});
	it('keeps attribution scoped to the note and preserves project order when durations are grouped', () => {
		const h = host([
			task('2026-01-01', { path: 'A.md' }),
			task('2026-01-02', { path: 'B.md' }),
			task('2026-01-03', { path: 'A.md' }),
			task('2026-01-04', { path: 'A.md', body: '[[C]]' }),
		]);
		const vault = vaultHarness();
		for (const name of ['A', 'B', 'C']) vault.add(name + '.md', '---\ntype: project\nlexdays-category: ' + name + '\n---');
		h.plugin.projects = new Projects(vault.app);
		h.plugin.settings.categories = [];
		const share = () => yearModel(h.plugin, '2026-01-01').share.segments.map((s) => [s.id, s.minutes]);
		expect(share()).toEqual([['A.md', 120], ['B.md', 60], ['C.md', 60]]);
		h.plugin.settings.categories = ['C', 'B', 'A'].map((id) => ({ id, name: id, color: 'blue' }));
		expect(share()).toEqual([['C', 60], ['B', 60], ['A', 120]]);
	});
});
