import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { occurrences, parseRecurringSchedules, type ScheduleScope } from '../src/domain/recurringSchedule';
import { scheduleKey } from '../src/domain/schedule';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { weekModel } from '../src/stores/week';
import { yearModel } from '../src/stores/year';
import { projectDetail } from '../src/stores/projects';
import { vaultHarness } from './support/obsidian';

const path = '日记/重复日程.md';
const monday = '2026-12-07', today = '2026-12-09', friday = '2026-12-11';
const line = '- 09:00 - 10:00 Standup [[Atlas]] #work 🔁 every day 📅 ' + monday;
const project = 'Projects/Atlas.md';
const before = ['# Team', line, '\t- ❌ 2026-12-12', '\t- See notes', '', 'Untouched', ''].join('\r\n');
async function fixture(content?: string, custom = '') {
	const h = vaultHarness();
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	settings.categories = [{ id: 'work', name: 'Work', color: 'blue' }];
	settings.recurringFile = custom;
	if (content !== undefined) h.add(custom || path, content);
	const index = new TaskIndex(h.app, () => settings), projects = new Projects(h.app);
	const choose = vi.fn<() => Promise<ScheduleScope | null>>().mockResolvedValue('once');
	const actions = new Actions(h.app, index, () => settings, projects, choose);
	await index.build();
	const plugin = { app: h.app, settings, index, projects, actions, showLunar: () => false } as LexDaysPlugin;
	return { ...h, settings, index, actions, projects, choose, plugin, on: (d: string) => index.schedulesOn(d)[0]! };
}
async function undo() {
	const restore = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(restore).toBeTypeOf('function');
	await restore!();
}
beforeEach(() => {
	vi.clearAllMocks(); setLang('zh');
	vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(today + 'T12:00:00'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('Markdown and bounded recurrence', () => {
	it.each([
		['every 2 weeks until 2027-01-04', monday, '2026-12-08', '2027-02-15', ['2026-12-21', '2027-01-04']],
		['every month', '2024-01-31', '2024-02-01', '2024-04-30', ['2024-02-29', '2024-03-31', '2024-04-30']],
		['every year', '2024-02-29', '2027-01-01', '2028-12-31', ['2027-02-28', '2028-02-29']],
		['every weekday', '2026-12-05', '2026-12-05', '2026-12-08', [monday, '2026-12-08']],
		['every week on Monday', monday, monday, friday, []],
		['every day until 2026-02-31', monday, monday, friday, []],
	] as const)('%s, anchored on %s', (rule, anchor, from, to, expected) => {
		expect([...occurrences(rule, anchor, from, to, new Set())]).toEqual(expected);
	});
	it('keeps a leap-day birthday anchored across a skipped year and an inclusive end date', async () => {
		const rule = 'every year until 2028-02-29';
		const f = await fixture(`- 18:00 Birthday 🔁 ${rule} 📅 2024-02-29\n\t- ❌ 2026-02-28\n`);
		expect(f.on('2025-02-28').series).toMatchObject({ anchor: '2024-02-29', rule });
		expect(f.index.schedulesOn('2026-02-28')).toEqual([]);
		expect(f.on('2027-02-28').title).toBe('Birthday');
		expect(f.index.schedulesOn('2028-02-28')).toEqual([]);
		expect(f.on('2028-02-29').title).toBe('Birthday');
		expect(f.index.schedulesOn('2029-02-28')).toEqual([]);
		expect([...f.contents.keys()]).toEqual([path]);
	});
	it('ignores prose, examples, invalid rules and orphan skips; keeps separate skip lists', () => {
		const rows = parseRecurringSchedules(['---', line, '---', '```md', line, '```', '%%', line, '%%',
			'  ' + line, line.replace('every day', 'every unknown'), line, '\t- ❌ ' + friday,
			'# Other', '\t- ❌ ' + today, line].join('\n'), path);
		expect(rows.map((r) => [...r.skips])).toEqual([[friday], []]);
		expect(rows[0]!.schedule).toMatchObject({ title: 'Standup [[Atlas]] #work', links: ['Atlas'] });
	});
	it('empty reads and distant projections write no files; filename survives language switches', async () => {
		const f = await fixture();
		expect(f.index.schedulesOn('2088-01-01')).toEqual([]);
		expect(f.contents.size).toBe(0);
		setLang('en');
		const create = vi.spyOn(f.rawApp.vault, 'create');
		expect(await f.actions.addSchedule(monday, { start: '09:00', title: 'Standup' }, { rule: 'every day' })).toBe(true);
		const english = '日记/Recurring Events.md';
		expect([...f.contents.keys()]).toEqual([english]);
		expect(create).toHaveBeenCalledExactlyOnceWith(english, '- 09:00 Standup 🔁 every day 📅 ' + monday + '\n');
		setLang('zh'); await f.index.build();
		expect(f.index.recurringPath()).toBe(english);
		const a = f.on('2088-01-01'), b = f.on('2088-01-02');
		expect(a.series?.date).toBe('2088-01-01');
		expect(scheduleKey(a)).not.toBe(scheduleKey(b));
		expect(f.index.dailyPath(a.date)).toBeUndefined(); expect(f.index.memosOn(a.date)).toEqual([]);
		expect([...f.contents.keys()]).toEqual([english]);
		await undo(); expect(f.contents.size).toBe(0);
	});
	it('refreshes an explicitly configured file on manual edit, delete and storage reconfiguration', async () => {
		const custom = 'Meetings/Team.md', f = await fixture(line, custom);
		const file = f.rawApp.vault.getAbstractFileByPath(custom)!;
		const changed = line.replace('every day', 'every 2 weeks until 2026-12-21');
		f.contents.set(custom, changed);
		await f.index.onChanged(file as never, changed, f.cache(file as never));
		expect(f.index.schedulesOn(today)).toEqual([]); expect(f.on('2026-12-21').series?.path).toBe(custom);
		f.settings.recurringFile = ''; await f.index.refreshStorageSettings();
		expect(f.index.schedulesOn(monday)).toEqual([]);
		f.settings.recurringFile = custom; await f.index.refreshStorageSettings();
		await f.rawApp.fileManager.trashFile(file as never); f.index.onDeleted(custom);
		expect(f.index.schedulesOn(monday)).toEqual([]);
	});

	it('reuses the rule file after changing parent folders and tags only the newly detached daily note', async () => {
		const f = await fixture();
		f.settings.folderLayout = 'shared';
		f.settings.sharedFolder = 'Planner';
		f.settings.dailyNoteTags = 'journal/daily';
		expect(await f.actions.addSchedule(monday, { start: '09:00', title: 'Standup' }, { rule: 'every day' })).toBe(true);
		const original = new Map(f.contents);
		const rules = 'Planner/重复日程.md';
		expect([...original.keys()]).toEqual([rules]);
		expect(original.get(rules)).not.toContain('journal/daily');
		f.settings.previousSharedFolders = ['Planner'];
		f.settings.sharedFolder = 'New';
		await f.index.refreshStorageSettings();
		expect(f.index.recurringPath()).toBe(rules);
		expect(await f.actions.moveSchedule(f.on(today), rules, friday, '12:30')).toBe(true);
		const daily = f.index.dailyPath(friday)!;
		expect(daily).toMatch(/^New\//);
		expect(f.contents.get(daily)).toContain('journal/daily');
		expect(f.index.schedulesOn(friday).find(s => !s.series)?.start).toBe('12:30');
		await undo();
		expect(f.contents).toEqual(original);
	});
});

describe('Undoable occurrence edits', () => {
	it('keeps rule comments and a final block ID out of the title, frequency and detached occurrences', async () => {
		const suffix = ' <!-- note 🔁 every day 📅 2027-01-01 --> ^rule-id';
		const source = line + suffix + '\r\n\t- ❌ ' + friday + '\r\n';
		const f = await fixture(source);
		expect(f.on(monday)).toMatchObject({ title: 'Standup [[Atlas]] #work', series: { rule: 'every day' } });
		expect(f.on(monday).suffix).toBeUndefined();
		expect(await f.actions.setScheduleRepeat(f.on(monday), path, 'every week')).toBe(true);
		expect(f.contents.get(path)).toBe(line.replace('every day', 'every week') + suffix + '\r\n\t- ❌ ' + friday + '\r\n');
		expect(await f.actions.setScheduleRepeat(f.on(monday), path, 'every week until 2027-01-04')).toBe(true);
		expect(f.contents.get(path)).toBe(line.replace('every day', 'every week until 2027-01-04') + suffix + '\r\n\t- ❌ ' + friday + '\r\n');
		expect(f.on('2027-01-04').suffix).toBeUndefined();
	});
	it('edits the skipped anchor only, retaining other skips, notes, end date and unskipped lookalikes', async () => {
		const daily = '日记/' + monday + '.md';
		const original = '## 日程\n- 09:00-10:00 Standup [[Atlas]] #work <!-- keep --> ^eve\n';
		const bounded = line.replace('every day', 'every day until 2027-01-04');
		const source = [line, bounded, '\t- ❌ ' + monday, '\t- See notes', '\t- ❌ 2026-12-14', 'Untouched', ''].join('\r\n');
		const f = await fixture(source);
		await f.index.onCreated(f.add(daily, original) as never);
		const anchor = () => f.index.schedulesOn(monday).find((s) => s.path === daily)!;
		expect(f.index.retainedScheduleRule(anchor())?.rule).toBe('every day until 2027-01-04');
		expect(await f.actions.setScheduleRepeat(anchor(), daily, 'every week until 2027-01-04')).toBe(true);
		expect(f.contents.get(path)).toBe(source.replace(bounded, bounded.replace('every day', 'every week')));
		expect(f.index.schedulesOn('2026-12-14')).toHaveLength(1);
		expect(f.index.schedulesOn('2026-12-21')).toHaveLength(2);
		expect(await f.actions.setScheduleRepeat(anchor(), daily, null)).toBe(true);
		expect(f.contents.get(path)).toBe([line, '\t- See notes', 'Untouched', ''].join('\r\n'));
		expect(f.contents.get(daily)).toBe(original);
	});
	it('rejects changed skips, changed source text and ambiguous retained rules without touching either file', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const daily = '日记/' + monday + '.md', original = '## 日程\n- 09:00-10:00 Standup [[Atlas]] #work ^eve\n';
		const rule = line + '\n\t- ❌ ' + monday + '\n';
		const f = await fixture(rule);
		await f.index.onCreated(f.add(daily, original) as never);
		const anchor = f.on(monday);
		f.contents.set(path, rule + '\t- ❌ ' + friday + '\n');
		expect(await f.actions.setScheduleRepeat(anchor, daily, null)).toBe(false);
		expect(f.contents.get(path)).toBe(rule + '\t- ❌ ' + friday + '\n');
		f.contents.set(path, rule);
		f.contents.set(daily, original + '- 09:00-10:00 Standup [[Atlas]] #work ^other\n');
		await f.index.build();
		expect(f.index.schedulesOn(monday)).toHaveLength(2);
		expect(await f.actions.setScheduleRepeat(f.on(monday), daily, 'every week')).toBe(false);
		expect(f.contents.get(path)).toBe(rule);
		f.contents.set(daily, original);
		await f.index.build();
		f.contents.set(daily, original.replace('^eve', '^renamed'));
		expect(await f.actions.setScheduleRepeat(anchor, daily, 'every week')).toBe(false);
		expect(f.contents.get(path)).toBe(rule);
		f.contents.set(daily, original);
		f.contents.set(path, rule + rule);
		await f.index.build();
		expect(await f.actions.setScheduleRepeat(f.on(monday), daily, null)).toBe(false);
		expect(f.contents.get(path)).toBe(rule + rule);
		expect(f.contents.get(daily)).toBe(original);
	});
	it('converts a normal event in one transaction and undoes both files', async () => {
		const f = await fixture(), daily = '日记/' + monday + '.md';
		const original = '## 日程\r\n- 10:00 Weekly\r\n\r\n## 待办\r\n';
		await f.index.onCreated(f.add(daily, original) as never);
		expect(await f.actions.setScheduleRepeat(f.on(monday), daily, 'every 2 weeks until 2026-12-21')).toBe(true);
		expect(f.contents.get(daily)).not.toContain('Weekly'); expect(f.on('2026-12-21').title).toBe('Weekly');
		expect(f.index.schedulesOn('2027-01-04')).toEqual([]);
		await undo(); expect([...f.contents]).toEqual([[daily, original]]);
	});
	it('only this occurrence moves to a real entry; one undo restores bytes and removes the newly created daily note', async () => {
		const f = await fixture(before), target = '2027-01-01', s = f.on(today);
		expect(await f.actions.moveSchedule(s, path, target, '12:30')).toBe(true);
		expect(f.index.schedulesOn(today)).toEqual([]);
		expect(f.contents.get(path)).toContain('\t- ❌ ' + today + '\r\n');
		const detached = f.index.schedulesOn(target).find((v) => !v.series)!;
		expect(detached).toMatchObject({ start: '12:30', end: '13:30', title: s.title });
		expect(f.contents.size).toBe(2);
		await undo(); expect([...f.contents]).toEqual([[path, before]]);
	});
	it('an unfinished Markdown fence cannot swallow an event converted from a daily note', async () => {
		const malformed = '# Team\n\x60\x60\x60markdown\n';
		const f = await fixture(malformed), daily = '日记/' + monday + '.md';
		const source = '## 日程\n- 09:00 Meeting\n';
		await f.index.onCreated(f.add(daily, source) as never);
		expect(await f.actions.setScheduleRepeat(f.on(monday), daily, 'every day')).toBe(false);
		expect(f.contents.get(daily)).toBe(source); expect(f.contents.get(path)).toBe(malformed);
	});
	it('one-off deletion only skips; stale duplicate edits and cancelled choices write nothing', async () => {
		const f = await fixture(before), s = f.on(today);
		f.choose.mockResolvedValueOnce(null);
		expect(await f.actions.deleteSchedule(s, path)).toBe(false); expect(f.contents.get(path)).toBe(before);
		const results = await Promise.all([f.actions.deleteSchedule(s, path), f.actions.deleteSchedule(s, path)]);
		expect(results).toEqual([true, false]); expect(f.contents.size).toBe(1);
		expect(f.contents.get(path)!.split('❌ ' + today)).toHaveLength(2);
		const restore = vi.mocked(showToast).mock.calls.find((c) => c[1])![1]!;
		await restore(); expect(f.contents.get(path)).toBe(before);
	});
	it('failure while writing a detached entry restores the rule and the new daily note', async () => {
		const f = await fixture(before), process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			if (file.path !== path) throw new Error('disk full');
			await process(file, fn);
		});
		expect(await f.actions.setScheduleRange(f.on(today), path, '12:30', '14:00')).toBe(false);
		expect([...f.contents]).toEqual([[path, before]]);
	});
	it('following changes split before the selected day, shift future skips, preserve unrelated notes and undo', async () => {
		const f = await fixture(before);
		f.choose.mockResolvedValue('following');
		expect(await f.actions.moveSchedule(f.on(today), path, '2026-12-10', '11:30')).toBe(true);
		expect(f.on(monday).start).toBe('09:00');
		expect(f.index.schedulesOn(today)).toEqual([]); expect(f.on(friday).start).toBe('11:30');
		expect(f.index.schedulesOn('2026-12-13')).toEqual([]);
		expect(f.contents.get(path)).toContain('every day until 2026-12-08 📅 ' + monday);
		expect(f.contents.get(path)).toContain('\t- See notes\r\n'); expect(f.contents.size).toBe(1);
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('moving the last occurrence past its old end date shifts the inclusive boundary and keeps the old dates', async () => {
		const source = line.replace('every day', 'every day until ' + today);
		const f = await fixture(source);
		f.choose.mockResolvedValue('following');
		expect(await f.actions.moveSchedule(f.on(today), path, friday)).toBe(true);
		expect(f.on(monday).series?.rule).toBe('every day until 2026-12-08');
		expect(f.index.schedulesOn(today)).toEqual([]);
		expect(f.on(friday).series?.rule).toBe('every day until ' + friday);
		expect(f.index.schedulesOn('2026-12-12')).toEqual([]);
		await undo(); expect(f.contents.get(path)).toBe(source);
	});
	it('following deletion on the first day removes the rule and skips only; later deletion retains the past', async () => {
		const f = await fixture(before); f.choose.mockResolvedValue('following');
		await f.actions.deleteSchedule(f.on(monday), path);
		expect(f.contents.get(path)).toBe('# Team\r\n\t- See notes\r\n\r\nUntouched\r\n');
		await undo(); await f.actions.deleteSchedule(f.on(today), path);
		expect(f.on(monday).title).toContain('Standup'); expect(f.index.schedulesOn(today)).toEqual([]);
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('following deletion leaves commented and fenced skips verbatim, including their indentation', async () => {
		const examples = '  <!-- Example\r\n  - ❌ ' + friday + '\r\n  -->\r\n  ~~~md\r\n  - ❌ ' + friday + '\r\n  ~~~\r\n';
		const source = line + '\r\n\t- ❌ ' + friday + '\r\n' + examples;
		const f = await fixture(source);
		f.choose.mockResolvedValue('following');
		expect(await f.actions.deleteSchedule(f.on(monday), path)).toBe(true);
		expect(f.contents.get(path)).toBe(examples);
		await undo(); expect(f.contents.get(path)).toBe(source);
	});
	it('splitting a series stops before a comment containing unindented example text', async () => {
		const examples = '  <!-- Example\ntext\r\n  - ❌ ' + friday + '\n  -->\r\n';
		const source = line + '\r\n\t- ❌ ' + friday + '\r\n' + examples;
		const f = await fixture(source);
		expect(await f.actions.setScheduleRepeat(f.on(today), path, 'every week')).toBe(true);
		expect(f.contents.get(path)).toBe([
			line.replace('every day', 'every day until 2026-12-08'),
			line.replace('every day', 'every week').replace(monday, today),
			'\t- ❌ ' + friday, examples,
		].join('\r\n'));
		expect(f.on(today).series?.rule).toBe('every week');
		await undo(); expect(f.contents.get(path)).toBe(source);
	});
	it('rename first occurrence updates original rule, stopping includes that day, and tags/links update the whole rule', async () => {
		const f = await fixture(before); f.choose.mockResolvedValue('following');
		await f.actions.editSchedule(f.on(monday), path, { title: 'Review' });
		expect(f.on(today).title).toBe('Review'); expect(parseRecurringSchedules(f.contents.get(path)!, path)).toHaveLength(1);
		await f.index.onCreated(f.add(project, '---\ntype: project\n---\n') as never);
		expect(await f.actions.setScheduleProject(f.on(today), path, 'Atlas', () => false)).toBe(true);
		const cat = f.settings.categories[0]!;
		await f.actions.setCategory({ kind: 'schedule', schedule: f.on(today), path }, cat.id);
		expect(f.on(monday).links).toContain('Projects/Atlas'); expect(f.on(friday).title).toContain('#' + cat.id);
		await f.actions.setScheduleRepeat(f.on(today), path, null);
		expect(f.on(today).series?.rule).toBe('every day until ' + today);
		expect(f.index.schedulesOn(friday)).toEqual([]); expect(f.choose).toHaveBeenCalledTimes(1);
	});
});

it('week counts planned instances, year and project count only elapsed dates and next project occurrence is bounded', async () => {
	const f = await fixture(line);
	await f.index.onCreated(f.add(project, '---\ntype: project\n---\n') as never);
	const snapshot = [...f.contents], reads = f.cachedRead.mock.calls.length;
	const week = weekModel(f.plugin, today);
	expect(week.share.reduce((n, seg) => n + seg.minutes, 0)).toBe(7 * 60);
	expect(yearModel(f.plugin, today).figures).toMatchObject({ noteDays: 0, minutes: 3 * 60 });
	const detail = projectDetail(f.plugin, project, today)!;
	expect(detail.schedules).toEqual({ count: 3, minutes: 180 });
	expect(detail.items.filter((i) => i.schedule && i.date! > today).map((i) => i.date)).toEqual(['2026-12-10']);
	expect(projectDetail(f.plugin, project, friday)!.schedules).toEqual({ count: 5, minutes: 300 });
	expect(f.cachedRead.mock.calls.length).toBe(reads); expect([...f.contents]).toEqual(snapshot);
});
