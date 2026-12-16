import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { vaultHarness } from './support/obsidian';
import { parseTaskLine, markDone, markOpen, setText, setTime } from '../src/domain/task';
import { parseScheduleLine, scheduleKey, schedulePath, setScheduleTimes } from '../src/domain/schedule';
import { ownSummary, summaryOf, parseFileTasks, parseMemos, parseSchedules } from '../src/domain/note';
import { fullCalendarEvent } from '../src/domain/fullCalendar';
import { nextDate } from '../src/domain/repeat';
import { TaskIndex } from '../src/data/index';
import { Writer } from '../src/data/writer';
import { Actions } from '../src/data/actions';
import { showToast } from '../src/data/toast';
import { FullCalendarImporter } from '../src/data/importers/fullCalendar';
import { dailyDateOf } from '../src/data/dailyNotes';
import { initialSettings } from '../src/settings/defaults';
import { fullCalendarPage, type FullCalendarState } from '../src/settings/fullCalendarPage';
import { all, openPage, type Def } from './support/settings-page';
import { setLang } from '../src/i18n';

afterEach(() => { setLang('zh'); vi.restoreAllMocks(); vi.clearAllMocks(); });
async function fixture() {
	const h = vaultHarness();
	const settings = initialSettings('en', false); settings.folderLayout = 'flat';
	const index = new TaskIndex(h.app, () => settings);
	const writer = new Writer(h.app, index);
	const importer = new FullCalendarImporter(h.app, index, writer);
	h.add('Events/README.md', 'Calendar source folder');
	await index.build();
	return { ...h, settings, index, writer, importer };
}
const event = (fields: string, body = '') => `---\ntitle: Team Sync\n${fields}\n---\n${body}`;
const convert = (fm: Record<string, unknown>, body = '') => fullCalendarEvent({ title: 'Team Sync', ...fm }, 'Events/Sync.md', body, '2026-12-15');

describe('inline Calendar fields stay at the parser boundary', () => {
	it('explicit event dates keep the actual source path and distinct identity across different daily files', async () => {
		const h = await fixture();
		for (const day of ['01', '02']) h.add(`Daily/2026-12-${day}.md`, '## Legacy\n- Sync [[Launch]] #work [startTime:: 09:00] [date:: 2026-12-15]');
		await h.index.build();
		const schedules = h.index.schedulesOn('2026-12-15');
		expect(schedules).toHaveLength(2);
		expect(new Set(schedules.map(scheduleKey)).size).toBe(2);
		expect(schedules.map((s) => schedulePath(s, h.index))).toEqual(['Daily/2026-12-01.md', 'Daily/2026-12-02.md']);
		expect(schedules.every((s) => s.line === 1)).toBe(true);
	});
	it.each(['[ ]', '[x]', '[X]'])('parses timed %s tasks and keeps original fields on toggle', (status) => {
		const raw = `- ${status} Team Sync [[Launch]] #work [startTime:: 09:00] [endTime:: 10:30] [date:: 2026-12-15]`;
		const p = parseTaskLine(raw)!;
		expect(p).toMatchObject({ time: '09:00', end: '10:30', eventDate: '2026-12-15', display: 'Team Sync Launch #work', links: ['Launch'] });
		expect(markDone(raw, '2026-12-15')).toContain('[startTime:: 09:00] [endTime:: 10:30] [date:: 2026-12-15]');
		expect(markOpen(raw)).toContain('[startTime:: 09:00]');
		expect(setText(raw, 'Changed')).toContain('[date:: 2026-12-15]');
	});
	it('parses parenthesized fields, single clocks and plain-list events outside headings', () => {
		const raw = '- Team Sync [[Launch]] #work (startTime:: 9:00) (endTime:: 10:30)';
		expect(parseScheduleLine(raw)).toMatchObject({ start: '09:00', end: '10:30', title: 'Team Sync [[Launch]] #work', links: ['Launch'] });
		expect(parseTaskLine('- [ ] Call (startTime:: 09:00)')?.time).toBe('09:00');
		expect(parseSchedules(`## Legacy\n${raw}\n`, '## Events')).toEqual([{ line: 1, raw }]);
		expect(parseMemos(`## Notes\n${raw}\n`, [], '## Notes')).toEqual([]);
		expect(parseSchedules(`\`\`\`\n${raw}\n\`\`\``, '## Events')).toEqual([]);
		expect(setScheduleTimes(raw, '2026-12-15', '11:00', '12:00')).toContain('(startTime:: 11:00) (endTime:: 12:00)');
		expect(setTime('- [ ] Call [startTime:: 09:00]', '11:00')).toBe('- [ ] Call [startTime:: 11:00]');
		expect(setTime('- [ ] Call [startTime:: 09:00] [endTime:: 10:00]', '11:00')).toBe('- [ ] Call [startTime:: 11:00] [endTime:: 12:00]');
		expect(setScheduleTimes('- Call [startTime:: 09:00]', '2026-12-15', '11:00', '12:00')).toBe('- Call [startTime:: 11:00] [endTime:: 12:00]');
		expect(parseTaskLine('- [ ] Call 📅 2026-12-15 [startTime:: 09:00]')?.time).toBe('09:00');
	});
	it('reads all-day single-day and exclusive spans without rewriting notes', async () => {
		const h = await fixture();
		const content = '## Tasks\n- [ ] Submit #work [allDay:: true] [date:: 2026-12-15]\n- Retreat [allDay:: true] [date:: 2026-12-15] [endDate:: 2026-12-18]\n';
		h.add('Daily/2026-12-01.md', content); await h.index.build();
		expect(h.index.tasksOn('2026-12-15').map((t) => t.display)).toEqual(['Submit #work', 'Retreat']);
		expect(h.index.tasksOn('2026-12-17')).toHaveLength(1);
		expect(h.index.tasksOn('2026-12-18')).toHaveLength(0);
		expect(h.contents.get('Daily/2026-12-01.md')).toBe(content);
	});
	it('toggle relocates the exact source line and preserves neighbors and inline syntax', async () => {
		const h = await fixture(); const raw = '- [ ] Sync [startTime:: 09:00] [endTime:: 10:30]';
		const path = 'Daily/2026-12-15.md'; h.add(path, `before\n${raw}\nafter`); await h.index.build();
		const task = h.index.tasksOn('2026-12-15')[0]!;
		h.contents.set(path, `added\nbefore\n${raw}\nafter`);
		const actions = new Actions(h.app, h.index, () => h.settings);
		expect(await actions.toggle(task)).toBe(true);
		expect(h.contents.get(path)).toMatch(/^added\nbefore\n- \[x\] Sync \[startTime:: 09:00\] \[endTime:: 10:30\] ✅ \d{4}-\d{2}-\d{2}\nafter$/);
		expect(task).toMatchObject({ path, line: 1, raw });
	});
});

describe('historical daily folders and summary aliases', () => {
	it.each(['Daily/2024/2024-05/2024-05-12.md', 'Daily/2024/05/2024-05-12.md', 'Daily/2024/05/2024.05.12.md'])('recognizes %s', (path) => {
		expect(dailyDateOf(path, { folder: 'Daily', format: 'YYYY-MM-DD', template: '' })).toBe('2024-05-12');
	});
	it.each(['Daily/2024/04/2024-05-12.md', 'Daily/Projects/2024-05-12.md', 'Daily/2024/05/Meeting.md', 'Daily/2024/05/2024-02-30.md', 'Other/2024/05/2024-05-12.md'])('rejects %s', (path) => {
		expect(dailyDateOf(path, { folder: 'Daily', format: 'YYYY-MM-DD', template: '' })).toBeNull();
	});
	it('core format containing slashes stays the single creation rule and legacy notes are reused', async () => {
		const h = await fixture(); h.core.enabled = true; h.core.instance = { options: { folder: 'Journal', format: 'YYYY/MM/YYYY-MM-DD' } }; h.settings.dailyMode = 'core';
		h.add('Journal/2023/10/2023-10-05.md', '## Daily Review\nOld summary');
		h.settings.summaryAliases = '## 随笔, ## 复盘, ## Daily Review'; await h.index.build();
		expect(h.index.dayInfo('2023-10-05')?.ownSummary).toBe('Old summary');
		expect(h.index.dailyWritePath('2023-10-05')).toBe('Journal/2023/10/2023-10-05.md');
		expect(h.index.dailyWritePath('2026-12-15')).toBe('Journal/2026/12/2026-12-15.md');
	});
	it('summary priority is configured heading, aliases in order, then built-in legacy; empty sections stay empty', () => {
		const content = '## Summary\nCurrent\n## 随笔\nLegacy one\n## Daily Review\nLegacy two\n## 五年日记\nOldest';
		expect(ownSummary(content, '## Summary', '## 随笔, ## Daily Review')).toBe('Current');
		expect(summaryOf(content, '## Missing', '## Daily Review, ## 随笔')).toBe('Legacy two');
		expect(ownSummary(content, '## Missing')).toBe('Oldest');
		expect(summaryOf('Unrelated\n## Daily Review\n', '## Summary', '## Daily Review')).toBe('');
	});
});

describe('Full Calendar conversion', () => {
	it('timed YAML, completed date and body backlinks produce standard records', () => {
		const parsed = convert({ date: '2026-12-15', allDay: false, startTime: '09:00', endTime: '10:30' }, 'Meeting notes\n---\nPreserved').entries[0]!;
		expect(parsed.line).toContain('- 09:00 - 10:30 Team Sync [[Events/Sync]]');
		expect(parseScheduleLine(parsed.line)?.links).toContain('Events/Sync');
		expect(convert({ date: '2026-12-15', startTime: '09:00', completed: '2026-12-16' }).entries[0]?.line).toContain('- [x] 09:00 Team Sync ✅ 2026-12-16');
		expect(convert({ date: '2026-12-15', allDay: true, completed: true }).entries[0]?.line).toContain('- [x]');
	});
	it.each([['2026-12-16', 'task', undefined], ['2026-12-18', 'span', '2026-12-17'], ['2026-12-15', 'task', undefined], ['2026-12-14', 'task', undefined]])('exclusive endDate %s maps to %s ending %s', (endDate, kind, last) => {
		expect(convert({ date: '2026-12-15', allDay: true, endDate }).entries[0]).toMatchObject({ kind, endDate: last });
	});
	it('multi-day notes retain a start-day backlink companion', () => {
		const result = convert({ date: '2026-12-15', endDate: '2026-12-18' }, 'Minutes');
		expect(result.entries.map((e) => e.kind)).toEqual(['span', 'task']);
		expect(result.entries[1]?.line).toContain('[[Events/Sync]]');
	});
	it.each([[['M','T','W','R','F'], 'every weekday'], [[0,1,2,3,4,5,6], 'every day'], [['T'], 'every week']])('maps weekday rules %j to %s', (days, rule) => {
		const result = convert({ type: 'recurring', daysOfWeek: days, startRecur: '2026-12-15', endRecur: '2026-12-22' });
		expect(result.entries[0]?.rule).toBe(`${rule} until 2026-12-21`);
		expect(nextDate('every week until 2026-12-21', '2026-12-15', '2026-12-15')).toBeNull();
	});
	it('splits multiple weekdays and respects start/end recurrence boundaries', () => {
		const result = convert({ type: 'recurring', daysOfWeek: ['T', 'R'], startRecur: '2026-12-15', endRecur: '2026-12-18' });
		expect(result.entries.map((e) => e.date)).toEqual(['2026-12-15', '2026-12-17']);
		expect(result.notes).toContain('split-weekdays');
		expect(convert({ type: 'recurring', daysOfWeek: ['M'], startRecur: '2026-12-15', endRecur: '2026-12-15' }).entries).toEqual([]);
	});
	it.each([{ date: '2026-02-30' }, { date: '2026-12-15', startTime: '25:00' }, { type: 'rrule', date: '2026-12-15' }, { type: 'recurring', daysOfWeek: ['X'] }])('does not guess unsupported or invalid properties %j', (fields) => {
		expect(convert(fields).entries).toEqual([]);
	});
});

describe('preview, read-only source, atomic import and idempotency', () => {
	it('recurring seeds without a start date stay idempotent on later scanning days', async () => {
		const h = await fixture();
		h.add('Events/Repeat.md', event('type: recurring\ndaysOfWeek:\n  - M\n  - T\n  - W\n  - R\n  - F'));
		const first = await h.importer.scan('Events', '2026-12-15');
		expect(first.tasks).toBe(1); expect(await h.importer.import(first)).toBe(true);
		const second = await h.importer.scan('Events', '2026-12-16');
		expect(second.writes).toEqual([]); expect(second.existing).toBe(1);
	});
	it('concurrent confirmations and replaying the same plan create zero duplicate lines', async () => {
		const h = await fixture(); h.add('Events/Sync.md', event('date: 2026-12-15\nstartTime: "09:00"'));
		const a = await h.importer.scan('Events'), b = await h.importer.scan('Events');
		expect(await Promise.all([h.importer.import(a), h.importer.import(b)])).toEqual([true, true]);
		expect(await h.importer.import(a)).toBe(true);
		expect(h.contents.get('Daily/2026-12-15.md')?.match(/^- 09:00/gm)).toHaveLength(1);
	});
	it('preserves CRLF and unrelated YAML comments when appending to a multiline tags list', async () => {
		const h = await fixture(); h.add('Events/Trip.md', '\uFEFF' + event('date: 2026-12-15\nendDate: 2026-12-17\nallDay: true'));
		const before = '---\r\ntags:\r\n  - work # original\r\ncustom: keep # comment\r\n---\r\nBody\r\n';
		h.add('Daily/2026-12-15.md', before); await h.index.build();
		expect(await h.importer.import(await h.importer.scan('Events'))).toBe(true);
		expect(h.contents.get('Daily/2026-12-15.md')).toBe(before.replace('custom:', '  - "span/Team-Sync"\r\ncustom:'));
	});
	it('writer rolls back already imported files if a later destination fails', async () => {
		const h = await fixture();
		h.add('Events/A.md', event('date: 2026-12-15\nallDay: true'));
		h.add('Events/B.md', event('date: 2026-12-16\nallDay: true'));
		const before = new Map(h.contents), plan = await h.importer.scan('Events');
		const process = h.rawApp.vault.process;
		vi.spyOn(h.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			if (file.path === 'Daily/2026-12-16.md') throw new Error('Simulated disk failure');
			return process(file, fn);
		});
		expect(await h.importer.import(plan)).toBe(false);
		expect(h.contents).toEqual(before);
	});
	it('a storage-setting change while confirming cannot create a daily note inside the protected source folder', async () => {
		const h = await fixture(); h.add('Events/Sync.md', event('date: 2026-12-15\nallDay: true'));
		const plan = await h.importer.scan('Events'), before = new Map(h.contents);
		h.cachedRead.mockImplementationOnce(async (file) => {
			h.settings.dailyFolder = 'Events'; await h.index.refreshStorageSettings();
			return h.contents.get(file.path)!;
		});
		expect(await h.importer.import(plan)).toBe(false);
		expect(h.contents).toEqual(before);
	});
	it('reads only selected source files and corresponding daily notes', async () => {
		const h = await fixture();
		h.add('Events/Sync.md', event('date: 2026-12-15\nallDay: true'));
		h.add('Projects/Unrelated.md', 'Ordinary project'); await h.index.build(); h.cachedRead.mockClear();
		await h.importer.scan('Events');
		expect(h.cachedRead.mock.calls.map(([file]) => file.path)).not.toContain('Projects/Unrelated.md');
	});
	it('scans recursive YAML, previews counts with no writes, imports, rescans with zero new rows and undoes the whole batch', async () => {
		const h = await fixture();
		const sources = new Map([
			['Events/Sync.md', event('date: 2026-12-15\nallDay: false\nstartTime: "09:00"\nendTime: "10:30"', 'Minutes')],
			['Events/Sub/Trip.md', event('date: 2026-12-15\nallDay: true\nendDate: 2026-12-18', 'Trip notes')],
			['Events/One.md', event('date: 2026-12-19\nallDay: true')],
			['Events/Repeat.md', event('type: recurring\nstartRecur: 2026-12-15\nendRecur: 2026-12-22\ndaysOfWeek: [T, R]')],
		]);
		for (const [path, content] of sources) h.add(path, content);
		const target = '---\ntags: [work]\ncustom: untouched # keep comment\n---\n## Summary\nKeep this\n';
		h.add('Daily/2026-12-15.md', target); await h.index.build();
		const before = new Map(h.contents);
		const plan = await h.importer.scan('Events', '2026-12-15');
		expect(plan).toMatchObject({ scanned: 5, schedules: 1, spans: 1, tasks: 4, skipped: 1 });
		expect(h.contents).toEqual(before);
		expect(await h.importer.import(plan)).toBe(true);
		for (const [path, content] of sources) expect(h.contents.get(path)).toBe(content);
		expect(h.contents.get('Daily/2026-12-15.md')).toContain('custom: untouched # keep comment');
		expect(h.contents.get('Daily/2026-12-17.md')).toContain('span/Team-Sync');
		expect(h.contents.has('Daily/2026-12-18.md')).toBe(false);
		const after = new Map(h.contents);
		const second = await h.importer.scan('Events', '2026-12-15');
		expect(second.writes).toHaveLength(0);
		expect(await h.importer.import(second)).toBe(true);
		expect(h.contents).toEqual(after);
		const undo = vi.mocked(showToast).mock.calls.find((c) => typeof c[1] === 'function')?.[1];
		expect(undo).toBeTypeOf('function'); await undo!();
		expect(h.contents).toEqual(before);
	});
	it('matches old daily records by title/time or source link and skips fenced examples', async () => {
		const h = await fixture();
		h.add('Events/Sync.md', event('date: 2026-12-15\nstartTime: "09:00"\nendTime: "10:30"'));
		h.add('Daily/2026/12/2026-12-15.md', '## Tasks\n- [x] 09:00 - 10:30 Team Sync ✅ 2026-12-15');
		await h.index.build();
		expect((await h.importer.scan('Events')).writes).toEqual([]);
		h.contents.set('Daily/2026/12/2026-12-15.md', '## Events\n- 12:00 Changed [[Events/Sync]]');
		expect((await h.importer.scan('Events')).writes).toEqual([]);
		h.contents.set('Daily/2026/12/2026-12-15.md', '```\n- 09:00 - 10:30 Team Sync\n```');
		expect((await h.importer.scan('Events')).writes).toHaveLength(1);
	});
	it('legacy duplicate detection preserves project links and category tags in the title identity', async () => {
		const h = await fixture();
		h.add('Events/Sync.md', '---\ntitle: "Sync [[Launch]] #work"\ndate: 2026-12-15\nstartTime: "09:00"\n---');
		h.add('Daily/2026-12-15.md', '## Legacy\n- Sync [[Launch]] #work [startTime:: 09:00]'); await h.index.build();
		expect((await h.importer.scan('Events')).writes).toEqual([]);
	});
	it('rejects edited preview sources, edited destinations and overlapping source targets without partial writes', async () => {
		const h = await fixture(); h.add('Events/Sync.md', event('date: 2026-12-15\nallDay: true'));
		const plan = await h.importer.scan('Events'); h.contents.set('Events/Sync.md', event('date: 2026-12-16\nallDay: true'));
		expect(await h.importer.import(plan)).toBe(false); expect(h.contents.has('Daily/2026-12-15.md')).toBe(false);
		const plan2 = await h.importer.scan('Events'); h.add('Daily/2026-12-16.md', 'User edit');
		expect(await h.importer.import(plan2)).toBe(false); expect(h.contents.get('Daily/2026-12-16.md')).toBe('User edit');
		h.settings.dailyFolder = 'Events'; await h.index.build();
		await expect(h.importer.scan('Events')).rejects.toThrow();
	});
	it('English sub-page has zero Chinese and import remains disabled with nothing to write', async () => {
		setLang('en'); const h = await fixture(); const plan = await h.importer.scan('Events');
		const page = fullCalendarPage({ folder: () => 'Events', scan: vi.fn(), importPlan: vi.fn(), update: vi.fn(), state: { plan } }) as unknown as Def;
		const r = openPage(page);
		expect(r.texts.join(' ')).not.toMatch(/[\u3400-\u9fff]/);
		expect(r.texts.join(' ')).toContain('exclusive');
		expect(r.find('Import', 'button').disabled).toBe(true);
		expect(r.find('Import', 'button').className).toContain('mod-cta');
	});
	it('native sub-page: scan → preview counts in place → import writes notes and shows the result in place (no Modal)', async () => {
		const h = await fixture(); h.add('Events/Sync.md', event('date: 2026-12-15\nallDay: true'));
		const state: FullCalendarState = {};
		const update = vi.fn();
		const host = { folder: () => 'Events', scan: (f: string) => h.importer.scan(f), importPlan: (p: Parameters<typeof h.importer.import>[0]) => h.importer.import(p), update, state };
		let r = openPage(fullCalendarPage(host) as unknown as Def);
		expect(r.headings).toEqual([]);
		expect(r.order).toEqual(['事件文件夹', '扫描并预览']);
		await r.find('扫描并预览', 'button').click?.();
		expect(update).toHaveBeenCalled();
		r = openPage(fullCalendarPage(host) as unknown as Def);
		expect(r.headings).toEqual(['预览']);
		expect(state.plan!.scanned).toBeGreaterThan(0);
		expect(all(r.row('扫描文件').controlEl).map((e) => e.textContent)).toContain(String(state.plan!.scanned));
		expect(r.row('确认导入').descEl.textContent).toBe('只往对应日期的日记里加，原文件夹不动');
		await r.find('确认导入', 'button').click?.();
		expect(h.contents.has('Daily/2026-12-15.md')).toBe(true);
		r = openPage(fullCalendarPage(host) as unknown as Def);
		expect(r.headings).toEqual([]);
		expect(r.row('扫描并预览').descEl.textContent).toMatch(/^已导入 \d+ 条$/);
		const failing = { ...host, scan: async () => { throw new Error('事件文件夹不存在'); }, state: {} as FullCalendarState };
		await openPage(fullCalendarPage(failing) as unknown as Def).find('扫描并预览', 'button').click?.();
		expect(openPage(fullCalendarPage(failing) as unknown as Def).row('扫描并预览').descEl.textContent).toBe('扫描失败：事件文件夹不存在');
	});
	it('completed imported recurring seeds stop at the exclusive end rather than spawning forever', async () => {
		const h = await fixture(); h.add('Events/Sync.md', event('type: recurring\ndaysOfWeek: [T]\nstartRecur: 2026-12-15\nendRecur: 2026-12-16'));
		expect(await h.importer.import(await h.importer.scan('Events'))).toBe(true);
		const actions = new Actions(h.app, h.index, () => h.settings);
		expect(await actions.toggle(h.index.tasksOn('2026-12-15')[0]!)).toBe(true);
		expect(parseFileTasks(h.contents.get('Daily/2026-12-15.md')!).filter((t) => t.status === 'x')).toHaveLength(1);
		expect(h.contents.has('Daily/2026-12-22.md')).toBe(false);
	});
});
