import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { loadWishes, saveWish } from '../src/data/my100';
import { changeWish, wishSlots } from '../src/domain/my100';
import { exportFileName, pagesFor, pdfPageLayout } from '../src/domain/exportPages';
import { filterTodo, shortcutDate, todoModel } from '../src/stores/todo';
import { todayModel } from '../src/stores/today';
import { initialSettings } from '../src/settings/defaults';
import { setLang, t } from '../src/i18n';
import { vaultHarness } from './support/obsidian';
import Wishes from '../src/views/planner/Wishes.svelte';

async function fixture(files: Record<string, string> = {}) {
	const h = vaultHarness();
	for (const [path, text] of Object.entries(files)) h.add(path, text);
	const settings = initialSettings('en', false);
	settings.monthlyFolder = 'My reviews';
	settings.weekStart = 1;
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = { app: h.app, settings, index, projects, actions, showLunar: () => false } as LexDaysPlugin;
	return { ...h, plugin };
}

beforeEach(() => { vi.clearAllMocks(); setLang('en'); });
afterEach(() => { vi.restoreAllMocks(); setLang('zh'); });
const path = 'My reviews/2026-My100.md';

describe('My wishes 100', () => {
	it('reserves explicit numbers, fills holes in order, ignores samples and reads tags and links', () => {
		const content = ['---', '- [ ] metadata', '---', '~~~md', '- [ ] sample', '~~~', '<!--', '- [ ] hidden', '-->',
			'- [X] 3. Run #fitness [[Marathon|Race]]', '', '- [ ] First', '- [ ] 05.', '- [ ] Second', '  - [ ] nested', '- [ ] 101. Extra'].join('\r\n');
		const slots = wishSlots(content);
		expect(slots).toHaveLength(100);
		expect(slots.slice(0, 6).map((x) => x?.text)).toEqual(['First', 'Second', 'Run #fitness [[Marathon|Race]]', undefined, '', undefined]);
		expect(slots[2]).toMatchObject({ done: true, links: ['Marathon'], tags: ['fitness'] });
		expect(changeWish(content, 5, '- [ ] 05.', { text: 'Learn' })).toBe(content.replace('05.', '05. Learn'));
	});
	it('only patches the chosen line, preserves mixed endings and supports numeric wish text', () => {
		const text = 'preface\r\n- [ ] Walk\n- [x] 7. Read\r\nend';
		expect(changeWish(text, 7, '- [x] 7. Read', { done: false })).toBe(text.replace('[x]', '[ ]'));
		const changed = changeWish(text, 1, '- [ ] Walk', { text: '2. Travel' })!;
		expect(wishSlots(changed)[0]?.text).toBe('2. Travel');
		expect(wishSlots(changed)[6]?.text).toBe('Read');
		expect(changeWish(text, 7, null, { text: 'overwrite' })).toBeNull();
		expect(changeWish(text, 101, null, { text: 'outside' })).toBeNull();
		const broken = '---\n- [ ] metadata';
		expect(wishSlots(broken).every((slot) => slot === null)).toBe(true);
		expect(changeWish(broken, 1, null, { text: 'No write' })).toBeNull();
	});
	it('reads an absent year without creation, rejects blank input and undoes the entire first write', async () => {
		const h = await fixture({ 'notes.md': 'Unrelated' });
		const first = await loadWishes(h.plugin, '2026');
		expect(first).toEqual({ path, slots: Array(100).fill(null) });
		expect(await saveWish(h.plugin, '2026', path, 67, null, { text: '  ' })).toBe(false);
		expect([...h.contents.keys()]).toEqual(['notes.md']);
		expect(await saveWish(h.plugin, '2026', path, 67, null, { text: 'Run' })).toBe(true);
		expect(h.contents.get(path)).toBe('# 2026 My 100\n\n- [ ] 67. Run\n');
		expect((await loadWishes(h.plugin, '2026')).slots[66]?.text).toBe('Run');
		expect(showToast).toHaveBeenLastCalledWith('Saved', expect.any(Function));
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect([...h.contents]).toEqual([['notes.md', 'Unrelated']]);
	});
	it('serializes writes to different empty slots and refuses stale same-slot edits and stale undo', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const h = await fixture();
		const save = (n: number, text: string) => saveWish(h.plugin, '2026', path, n, null, { text });
		expect(await Promise.all([save(1, 'First'), save(2, 'Second'), save(1, 'Stale')])).toEqual([true, true, false]);
		expect(h.contents.get(path)).toBe('# 2026 My 100\n\n- [ ] First\n- [ ] Second\n');
		expect(await saveWish(h.plugin, '2026', path, 2, '- [ ] Second', { text: 'Updated' })).toBe(true);
		const undoEdit = vi.mocked(showToast).mock.calls.at(-1)![1]!;
		const toggle = () => saveWish(h.plugin, '2026', path, 2, '- [ ] Updated', { done: true });
		expect(await toggle()).toBe(true);
		await undoEdit();
		expect(h.contents.get(path)).toContain('- [x] Updated');
		expect(await toggle()).toBe(false);
	});
	it('refuses to write an open draft to a changed review folder or changed year', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const h = await fixture({ [path]: '# 2026 My 100' });
		const original = await loadWishes(h.plugin, '2026');
		h.plugin.settings.monthlyFolder = 'Other';
		expect(await saveWish(h.plugin, '2026', original.path, 1, null, { text: 'Draft' })).toBe(false);
		expect(await saveWish(h.plugin, '2027', original.path, 1, null, { text: 'Draft' })).toBe(false);
		expect([...h.contents]).toEqual([[path, '# 2026 My 100']]);
	});
	it('loads just the selected year, and plans one A4 portrait export under its own filename', async () => {
		const h = await fixture({ [path]: '- [x] One', 'My reviews/2027-My100.md': '- [ ] 100. Last' });
		h.cachedRead.mockClear();
		const year = await loadWishes(h.plugin, '2027');
		expect(year.slots[99]?.text).toBe('Last');
		expect(h.cachedRead.mock.calls.map(([file]) => file.path)).toEqual(['My reviews/2027-My100.md']);
		const scope = { kind: 'my100', date: '2027-01-10' } as const;
		expect(pagesFor(scope)).toEqual([scope]);
		expect(pdfPageLayout(1131, 1800, 'my100')).toMatchObject({ orientation: 'portrait', count: 1 });
		expect(exportFileName(scope, 'pdf')).toBe('2027-My100.pdf');
	});
	it('checks and unchecks a wish without showing a toast', async () => {
		const h = await fixture({ [path]: '- [ ] Read' });
		for (const done of [true, false]) {
			const raw = h.contents.get(path)!;
			expect(await saveWish(h.plugin, '2026', path, 1, raw, { done })).toBe(true);
			expect(h.contents.get(path)).toBe(done ? '- [x] Read' : '- [ ] Read');
			expect(showToast).not.toHaveBeenCalled();
		}
	});
});

describe('indexed Todo scopes', () => {
	it('uses the project category in the monthly workbench, project groups and wishes', async () => {
		const h = await fixture({
			'Alpha.md': '---\ntype: project\ntags: [Work/report]\n---\n- [ ] Project task 📅 2026-12-10',
			[path]: '- [ ] 1. Visit [[Alpha]]\n- [ ] 2. Learn #Work [[Alpha]]',
		});
		const category = h.plugin.settings.categories[1]!;
		expect(await h.plugin.actions.setCategory({ kind: 'project', path: 'Alpha.md' }, category.id)).toBe(true);
		for (const mode of ['month', 'projects'] as const) {
			const model = todoModel(h.plugin, mode, '2026-12-10', '2026-12-10');
			const groups = mode === 'month' ? model.projects : model.groups;
			expect(groups.find((group) => group.key === 'Alpha.md')?.tone).toBe(category.color);
		}
		const initial = await loadWishes(h.plugin, '2026');
		const html = render(Wishes, { props: { plugin: h.plugin, year: '2026', initial } }).body;
		expect(html.match(/lp-w100-row lp-pc-\w+/g)?.slice(0, 2)).toEqual([
			'lp-w100-row lp-pc-green', 'lp-w100-row lp-pc-blue',
		]);
		expect(html.match(/lp-tdo-pj lp-pc-green/g)).toHaveLength(2);
		expect(h.contents.get('Alpha.md')).toContain('tags: [Work/report]');
	});
	it('excludes the annual wish file in the shared folder but indexes same-name ordinary notes', async () => {
		const ordinary = 'Notes/2026-My100.md';
		const h = await fixture({ [ordinary]: '- [ ] Ordinary task' });
		const { settings, index } = h.plugin;
		settings.folderLayout = 'shared';
		settings.sharedFolder = 'Personal/Planner';
		settings.monthlyFolder = '';
		await index.refreshStorageSettings();

		const annual = 'Personal/Planner/2026-My100.md';
		expect((await loadWishes(h.plugin, '2026')).path).toBe(annual);
		expect(await saveWish(h.plugin, '2026', annual, 1, null, { text: 'Annual wish' })).toBe(true);
		const file = h.app.vault.getMarkdownFiles().find((f) => f.path === annual)!;
		const indexed = () => todayModel(h.plugin).inbox.items.map((task) => task.path);
		await index.onChanged(file, h.contents.get(annual)!, h.app.metadataCache.getFileCache(file)!);
		expect(indexed()).toEqual([ordinary]);
		h.cachedRead.mockClear();
		await index.build();
		expect(h.cachedRead.mock.calls.map(([read]) => read.path)).not.toContain(annual);
		expect(index.stats().tasks).toBe(1);
		expect(indexed()).toEqual([ordinary]);
		expect((await loadWishes(h.plugin, '2026')).slots[0]?.text).toBe('Annual wish');
	});
	it('keeps annual wish writes out of the sidebar and all Todo dimensions across index updates and rebuilds', async () => {
		const h = await fixture({
			'Alpha.md': '---\ntype: project\n---\n- [ ] File report 📅 2026-12-10',
			'Outside/2026-My100.md': '- [ ] Ordinary inbox item',
		});
		const { index } = h.plugin;
		const snapshot = () => ({
			sidebar: todayModel(h.plugin).inbox,
			overdue: index.overdue('2026-12-12', ''),
			todo: (['week', 'month', 'projects'] as const).map((mode) => todoModel(h.plugin, mode, '2026-12-12', '2026-12-12')),
		});
		const before = snapshot();
		expect(before.sidebar.total).toBe(1);
		expect(before.todo.map((model) => model.total)).toEqual([1, 1, 2]);
		for (const year of ['2025', '2026', '2027']) {
			const annual = index.wishPath(year);
			expect(await saveWish(h.plugin, year, annual, 26, null, { text: 'Project wish [[Alpha]]' })).toBe(true);
			expect(await saveWish(h.plugin, year, annual, 67, null, { text: 'Swim 📅 2026-12-10' })).toBe(true);
			expect(h.contents.get(annual)).toContain('- [ ] 26. Project wish');
			const file = h.app.vault.getMarkdownFiles().find((f) => f.path === annual)!;
			await index.onChanged(file, h.contents.get(annual)!, h.app.metadataCache.getFileCache(file)!);
			expect((await loadWishes(h.plugin, year)).slots[66]?.text).toContain('Swim');
			expect(snapshot()).toEqual(before);
		}
		h.cachedRead.mockClear();
		await index.build();
		expect(snapshot()).toEqual(before);
		expect(h.cachedRead.mock.calls.map(([f]) => f.path).sort()).toEqual(['Alpha.md', 'Outside/2026-My100.md']);
	});
	it('tracks the configured wish folder in nested layout and falls back to the periodic folder when empty', async () => {
		const h = await fixture({ [path]: '- [ ] Old wish', 'Daily/2026-My100.md': '- [ ] New wish' });
		const { settings, index } = h.plugin;
		settings.folderLayout = 'nested';
		settings.dailyFolder = 'Daily';
		await index.refreshStorageSettings();
		const paths = () => {
			const out: string[] = [];
			index.eachTask((task) => out.push(task.path));
			return out;
		};
		expect(paths()).toEqual(['Daily/2026-My100.md']);
		settings.monthlyFolder = '';
		await index.refreshStorageSettings();
		expect(index.wishPath('2026')).toBe('Daily/2026-My100.md');
		expect(paths()).toEqual([path]);
	});
	it('removes an ordinary file from Todo on rename into the annual path and indexes it again on rename out', async () => {
		const h = await fixture({ 'Draft.md': '- [ ] 26. Handwritten' });
		const { index } = h.plugin;
		const rename = async (from: string, to: string) => {
			const oldFile = h.rawApp.vault.getMarkdownFiles().find((f) => f.path === from)!;
			const content = h.contents.get(from)!;
			await h.rawApp.fileManager.trashFile(oldFile);
			const newFile = await h.app.vault.create(to, content);
			await index.onRenamed(newFile, from);
		};
		expect(index.stats().tasks).toBe(1);
		const draft = h.app.vault.getMarkdownFiles()[0]!;
		let finishRead!: (text: string) => void;
		h.cachedRead.mockImplementationOnce(() => new Promise<string>((resolve) => { finishRead = resolve; }));
		const pending = index.onCreated(draft);
		await vi.waitFor(() => expect(finishRead).toBeTypeOf('function'));
		await rename('Draft.md', path);
		draft.path = path;
		finishRead(h.contents.get(path)!);
		await pending;
		expect(index.stats().tasks).toBe(0);
		expect((await loadWishes(h.plugin, '2026')).slots[25]?.text).toBe('Handwritten');
		await rename(path, 'Tasks.md');
		expect(todayModel(h.plugin).inbox.items.map((task) => task.path)).toEqual(['Tasks.md']);
	});
	it('groups days, overdue, inbox, calendar weeks and shared projects with unique progress totals', async () => {
		const h = await fixture({
			'Alpha.md': '---\ntype: project\n---\n- [ ] Own',
			'Beta.md': '---\ntype: project\n---',
			'Lists.md': ['- [x] Read [[Alpha]] 📅 2026-12-07', '- [ ] Run [[Beta]] [[Alpha]] 📅 2026-12-10',
				'- [ ] Late 📅 2026-11-30', '- [ ] Later 📅 2026-12-13', '- [ ] Inbox', '- [-] Dropped'].join('\n'),
		});
		h.cachedRead.mockClear();
		const model = (dim: 'week' | 'month' | 'projects', date = '2026-12-12') => todoModel(h.plugin, dim, date, '2026-12-12');
		const week = model('week');
		expect(week).toMatchObject({ done: 1, total: 3 });
		expect(week.groups[0]!.rows.map((r) => r.display)).toEqual(['Late', 'Run']);
		expect(week.groups.map((g) => g.key)).toEqual(['overdue', 'week']);
		expect(week.completed.map((r) => r.display)).toEqual(['Read']);
		expect(week.inbox.map((r) => r.display).sort()).toEqual(['Inbox', 'Own']);
		expect(model('week', '2026-12-20').total).toBe(0);
		const month = model('month');
		expect(month).toMatchObject({ done: 1, total: 3 });
		expect(month.groups.map((g) => [g.key, g.rows.length])).toEqual([['overdue', 1], ['2026-12-07', 1]]);
		expect(month.inbox).toEqual(week.inbox);
		expect(month.projects.map((p) => [p.key, p.rows.filter((r) => r.status === 'x').length, p.rows.length])).toEqual([
			['Alpha.md', 1, 2], ['Beta.md', 0, 1], ['', 0, 1],
		]);
		expect(filterTodo(month, 'Beta.md', false).groups.flatMap((g) => g.rows.map((r) => r.display))).toEqual(['Run']);
		expect(filterTodo(month, '', false).groups.flatMap((g) => g.rows.map((r) => r.display))).toEqual(['Later']);
		expect(filterTodo(month, 'Alpha.md', false).completed.map((r) => r.display)).toEqual(['Read']);
		expect(filterTodo(month, null, true).completed).toEqual([]);
		expect(model('month', '2026-11-01').total).toBe(1);
		const projects = model('projects');
		expect(projects).toMatchObject({ done: 1, total: 6 });
		expect(projects.groups.map((g) => [g.key, g.rows.map((r) => r.display)])).toEqual([
			['Alpha.md', ['Read', 'Run', 'Own']], ['Beta.md', ['Run']], ['', ['Late', 'Later', 'Inbox']],
		]);
		expect(h.cachedRead).not.toHaveBeenCalled();
	});
	it('retains the approved tab name in both languages and translates wish actions', () => {
		expect(t('Todo')).toBe('Todo');
		expect(t('愿望 {n}', { n: 2 })).toBe('Wish 2');
		setLang('zh');
		expect(t('Todo')).toBe('Todo');
	});

	it.each([
		['today', '2028-02-28'], ['tomorrow', '2028-02-29'], ['week', '2028-03-05'], ['month', '2028-02-29'],
	] as const)('creates the top-entry task in the selected daily note (%s)', async (choice, date) => {
		const h = await fixture({ 'Projects/Alpha.md': '---\ntype: project\n---' });
		const target = shortcutDate(choice, '2028-02-28', 1, '2028-02-28');
		expect(target).toBe(date);
		expect(shortcutDate('week', '2028-02-28', 0, date)).toBe('2028-03-04');
		expect(await h.plugin.actions.addTask(target, 'Review', { project: { name: 'Alpha', create: false } })).toBe(true);
		const task = h.plugin.index.tasksOn(date)[0]!;
		expect(task).toMatchObject({ isDaily: true, noteDate: date, display: 'Review' });
		expect(h.plugin.projects.ofTask(task)?.name).toBe('Alpha');
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect([...h.contents.keys()]).toEqual(['Projects/Alpha.md']);
	});
	it.each(['today', 'week', 'month'] as const)('captures without a date and schedules the original inbox line with one undo (%s)', async (choice) => {
		const h = await fixture({ [path]: '- [ ] 77. Private wish' });
		const { actions, index } = h.plugin;
		const view = () => todoModel(h.plugin, 'month', '2026-12-10', '2026-12-10');
		await actions.addInboxTask('Send photos');
		expect(view().inbox.map((r) => r.display)).toEqual(['Send photos']);
		const row = view().inbox[0]!;
		const before = h.contents.get(row.path);
		const date = shortcutDate(choice, '2026-12-10', 1, '2026-12-10');
		expect(await actions.reschedule(row, date)).toBe(true);
		expect(h.contents.get(row.path)).toContain('Send photos 📅 ' + date);
		expect(index.tasksOn(date)[0]!.path).toBe(row.path);
		expect(view().inbox).toEqual([]);
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(h.contents.get(row.path)).toBe(before);
		expect(view().inbox).toHaveLength(1);
	});
	it('keeps the newest inbox capture on the first page and preserves previous notes on undo', async () => {
		const original = Array.from({ length: 23 }, (_, n) => '- [ ] Earlier ' + n).join('\n');
		const h = await fixture({ 'Other.md': original, 'LexDays Inbox.md': '# Notes\n\n' + original });
		const before = [...h.contents];
		await h.plugin.actions.addInboxTask('Newest');
		for (const mode of ['week', 'month'] as const) {
			expect(todoModel(h.plugin, mode, '2026-12-10').inbox[0]?.display).toBe('Newest');
		}
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect([...h.contents]).toEqual(before);
	});
	it('does not present pre-install dates as upcoming tasks or bulk-reschedule them', async () => {
		const h = await fixture({ 'Notes.md': '- [ ] Old 📅 2026-12-07\n- [ ] New 📅 2026-12-11' });
		h.plugin.settings.overdueSince = '2026-12-10';
		const week = todoModel(h.plugin, 'week', '2026-12-10', '2026-12-10');
		expect(week.groups.map((g) => [g.key, g.rows.map((r) => r.display)])).toEqual([['week', ['New']]]);
	});
	it('keeps a newly checked duplicate separate from a historical one after source line numbers shift', async () => {
		const today = '2026-12-10';
		const path = 'Tasks.md';
		const original = '- [x] Review 📅 ' + today + '\n- [ ] Review 📅 ' + today;
		const h = await fixture({ [path]: original });
		const before = todoModel(h.plugin, 'week', today, today);
		expect(await h.plugin.actions.toggle(before.groups[0]!.rows[0]!)).toBe(true);
		h.contents.set(path, 'Meeting notes\n' + h.contents.get(path)!);
		await h.plugin.index.build();
		const after = todoModel(h.plugin, 'week', today, today, before.positions);
		expect(after.groups).toMatchObject([{ key: 'today', rows: [{ line: 2, status: 'x' }] }]);
		expect(after.completed.map((r) => r.line)).toEqual([1]);
		expect(await h.plugin.actions.toggle(after.groups[0]!.rows[0]!)).toBe(true);
		expect(h.contents.get(path)).toBe('Meeting notes\n' + original);
	});
	it.each(['week', 'month'] as const)('retains the last overdue row and the original inbox position in %s', async (mode) => {
		const h = await fixture({
			'List.md': '- [ ] Late 📅 2026-12-02\n- [ ] First\n- [ ] Second',
			'LexDays Inbox.md': '- [ ] New capture',
		});
		const { plugin } = h;
		const today = '2026-12-10';
		let model = todoModel(plugin, mode, today, today);
		const overdue = model.groups[0]!.rows[0]!;
		const unscheduled = model.inbox[1]!;
		expect(unscheduled.display).toBe('First');
		expect(await plugin.actions.toggle(overdue)).toBe(true);
		expect(await plugin.actions.toggle(unscheduled)).toBe(true);
		model = todoModel(plugin, mode, today, today, model.positions);
		expect(model.groups).toMatchObject([{ key: 'overdue', rows: [{ display: 'Late', status: 'x' }] }]);
		expect(model.inbox.map((r) => [r.display, r.status])).toEqual([['New capture', ' '], ['First', 'x'], ['Second', ' ']]);
		expect(model.completed).toEqual([]);
		expect(filterTodo(model, null, true).inbox.map((r) => r.display)).toEqual(['New capture', 'Second']);
		expect(filterTodo(model, null, true).groups).toEqual([]);
		plugin.settings.inboxHidden = ['List.md'];
		expect(todoModel(plugin, mode, today, today, model.positions).inbox.map((r) => r.display)).toEqual(['New capture']);
		const reopened = todoModel(plugin, mode, today, today);
		expect(reopened.groups).toEqual([]);
		expect(reopened.completed.map((r) => r.display)).toEqual(mode === 'month' ? ['Late'] : []);
	});
	it('moves the entire visible overdue group in one Writer transaction and restores all source blocks with one undo', async () => {
		const h = await fixture({
			'Daily/2026-12-08.md': '## Tasks\n- [ ] Phone\n  - details\n- [ ] Email',
			'Work.md': '- [ ] Read 📅 2026-12-09\nUnrelated',
		});
		const before = [...h.contents];
		const rows = todoModel(h.plugin, 'month', '2026-12-10', '2026-12-10').groups[0]!.rows;
		expect(rows).toHaveLength(3);
		const run = vi.spyOn(h.plugin.actions.writer, 'run');
		expect(await h.plugin.actions.rescheduleAll(rows, '2026-12-10')).toBe(true);
		expect(run).toHaveBeenCalledTimes(1);
		expect(showToast).toHaveBeenCalledTimes(1);
		expect(h.plugin.index.tasksOn('2026-12-10')).toHaveLength(3);
		await vi.mocked(showToast).mock.calls[0]![1]!();
		expect([...h.contents]).toEqual(before);
	});
});
