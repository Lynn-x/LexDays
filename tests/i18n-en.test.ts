import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parse } from 'svelte/compiler';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Menu as ObsidianMenu, PluginManifest } from 'obsidian';

const { unmountSpy, mountedPickers } = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T) => value);
	return {
		unmountSpy: vi.fn(),
		mountedPickers: [] as { props: Record<string, unknown>; setValue: ReturnType<typeof vi.fn> }[],
	};
});
vi.mock('svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('svelte')>();
	return {
		...actual,
		mount: (component: unknown, options: { target: { innerHTML?: string; createDiv?: (o?: { cls?: string }) => { innerHTML?: string } }; props?: Record<string, unknown> }) => {
			const props = options.props ?? {};
			const html = (render as (c: unknown, o: { props: Record<string, unknown> }) => { body: string })(component, { props }).body.replace(/<!--[\s\S]*?-->/g, '');
			if (typeof options.target.createDiv === 'function') {
				options.target.createDiv({ cls: 'svelte-ssr-mount' }).innerHTML = html;
			} else {
				options.target.innerHTML = (options.target.innerHTML ?? '') + html;
			}
			const setValue = vi.fn();
			if ('onPick' in props) mountedPickers.push({ props, setValue });
			return { __ssr: html, setValue, focus: vi.fn() };
		},
		unmount: (...args: unknown[]) => {
			unmountSpy(...args);
			return Promise.resolve();
		},
	};
});
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('../src/views/TodayView', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/views/TodayView')>();
	return { ...actual };
});
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));

import LexDaysPlugin from '../src/main';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { Actions } from '../src/data/actions';
import { defaultCategories } from '../src/domain/category';
import { normalizeTimeInput, stepTimeInput } from '../src/domain/timeline';
import { initialSettings, migrateSettings } from '../src/settings/defaults';
import { LexDaysSettingTab } from '../src/settings/tab';
import { dateRange, displayCategoryName, getLang, monthDay, obsidianLanguage, setLang, showLunarDates, storageDefaults, t, todayMonth, translations, words, yearMonth } from '../src/i18n';
import { weekModel, weekTitle } from '../src/stores/week';
import { monthModel } from '../src/stores/month';
import { todayModel } from '../src/stores/today';
import { fiveModel } from '../src/stores/five';
import { loadYearNotes, yearModel } from '../src/stores/year';
import { projectDetail } from '../src/stores/projects';
import { demoNotes } from '../src/tour/demo';
import { stepCopy, TOUR_DONE, TOUR_STEPS, TOUR_WELCOME } from '../src/tour/steps';
import TourOverlay from '../src/tour/TourOverlay.svelte';
import type { TourCallbacks, TourRenderState } from '../src/tour/types';
import DatePicker from '../src/views/DatePicker.svelte';
import RepeatButton from '../src/views/RepeatButton.svelte';
import TimeInput from '../src/views/TimeInput.svelte';
import Today from '../src/views/today/Today.svelte';
import { TodayView } from '../src/views/TodayView';
import { HabitModal } from '../src/views/today/HabitModal';
import { fullCalendarPage } from '../src/settings/fullCalendarPage';
import type { CalendarImportPlan } from '../src/data/importers/fullCalendar';
import { openPage, type Def } from './support/settings-page';
import { ExportModal } from '../src/views/ExportModal';
import ExportStage from '../src/views/export/ExportStage.svelte';
import { ExportError, EXPORT_VALIDATION } from '../src/domain/exportPages';
import { ExportService } from '../src/data/export/service';
import { sectionEntries } from '../src/domain/note';
import { QuickNoteModal } from '../src/views/today/QuickNoteModal';
import { chooseScheduleScope, openRepeatMenu, categoryMenu, DateModal, dayMenu, habitMenu, memoMenu, periodicEntryMenu, projectMenu, rescheduleMenu, scheduleMenu, spanMenu, taskMenu } from '../src/views/shared';
import WeekFocus from '../src/views/planner/WeekFocus.svelte';
import { NewProjectModal, ProjectPicker, ProjectSwitchModal } from '../src/views/project/ProjectPicker';
import { cancelPending, startPending } from '../src/views/range.svelte';
import PendingInput from '../src/views/planner/PendingInput.svelte';
import Planner from '../src/views/planner/Planner.svelte';
import ProjectDetail from '../src/views/planner/ProjectDetail.svelte';
import { getLanguage, Menu, MockElement, Plugin, Setting, setTooltip, vaultHarness } from './support/obsidian';

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;
const TODAY = '2026-12-05';
const noChinese = (value: unknown) => expect(JSON.stringify(value)).not.toMatch(CJK);
function selectMenuItem(title: string) {
	const item = Menu.latest.items.find((i) => i.title === title);
	expect(item?.disabled, title).toBe(false);
	item!.click!();
}

async function fixture() {
	const h = vaultHarness();
	const settings = initialSettings('en', false);
	settings.folderLayout = 'flat';
	settings.showLunar = true; // An old saved preference must not leak Chinese lunar labels.
	h.add('Projects/Launch.md', '---\ntype: project\nstatus: active\ndeadline: 2026-12-31\n---\n## Goal\nShip the planner\n\n## Milestones\n- [ ] First release 📅 2026-12-10\n');
	h.add('Daily/2026-12-05.md', '## Tasks\n- [ ] Review [[Launch]] 📅 2026-12-05\n\n## Events\n- 09:00 - 10:00 Planning [[Launch]]\n\n## Summary\nA productive day\n\n## Notes\n- 12:00 Coffee break\n');
	const index = new TaskIndex(h.app, () => settings), projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = {
		app: h.app, settings, index, projects, actions,
		exporter: new ExportService(h.app, () => settings.weekStart),
		showLunar: () => showLunarDates(settings.showLunar),
		onRefresh: () => () => {},
		openProject: vi.fn(),
		openSettings: vi.fn(),
		saveSettings: vi.fn(async () => {}),
	} as unknown as LexDaysPlugin;
	return { ...h, plugin, settings, index };
}

function collectDomStrings(target: unknown): string[] {
	const root = target as MockElement;
	const bucket: string[] = [];
	const push = (v: string | undefined) => { if (v) bucket.push(v); };
	function walkEl(el: MockElement) {
		push(el.textContent);
		push(el.placeholder);
		push(el.title);
		push(el.value);
		for (const [k, v] of Object.entries(el.attrs)) {
			if (['placeholder', 'title', 'aria-label', 'value'].includes(k)) push(v);
		}
		if (el.innerHTML) {
			push(el.innerHTML.replace(/<[^>]+>/g, ' '));
			for (const m of el.innerHTML.matchAll(/\b(?:placeholder|title|aria-label|value)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
				push(m[1] ?? m[2]);
			}
		}
		for (const child of el.children) walkEl(child);
	}
	walkEl(root);
	return bucket;
}

function collectInputTypes(target: unknown): string[] {
	const root = target as MockElement;
	const types: string[] = [];
	function walkEl(el: MockElement) {
		if (el.tag === 'input' && el.type) types.push(el.type);
		if (el.innerHTML) {
			for (const m of el.innerHTML.matchAll(/<input\b[^>]*?\btype\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
				types.push(m[1] ?? m[2] ?? '');
			}
		}
		for (const child of el.children) walkEl(child);
	}
	walkEl(root);
	return types;
}

beforeEach(() => {
	vi.clearAllMocks();
	mountedPickers.length = 0;
	cancelPending();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(2026, 11, 5, 12));
	setLang('en'); getLanguage.mockReturnValue('en');
	vi.stubGlobal('activeDocument', {});
	vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), setInterval: vi.fn(() => 1), setTimeout: vi.fn(() => 1) });
});
afterEach(() => { cancelPending(); vi.useRealTimers(); vi.restoreAllMocks(); setLang('zh'); getLanguage.mockReturnValue('zh'); });

describe('Obsidian is the only display language source', () => {
	it.each(['zh', 'zh-cn', 'zh-TW', 'zh-Hant'])('%s selects Chinese', (locale) => {
		expect(obsidianLanguage(() => locale, () => 'en')).toBe('zh');
	});
	it.each(['en', 'en-US', 'ja', 'fr', 'de', 'ko', 'ru'])('%s selects English even when moment is Chinese', (locale) => {
		expect(obsidianLanguage(() => locale, () => 'zh-cn')).toBe('en');
	});
	it('falls back without the API, including throwing or empty locale readers', () => {
		expect(obsidianLanguage(undefined, () => 'zh-tw')).toBe('zh');
		expect(obsidianLanguage(() => { throw new Error('Unavailable'); }, () => 'fr')).toBe('en');
		expect(obsidianLanguage()).toBe('en');
		expect(obsidianLanguage(undefined, () => { throw new Error('Unavailable'); })).toBe('en');
		expect(obsidianLanguage(undefined, () => '')).toBe('en');
	});
	it('updates settings, commands and views from host language while preserving saved storage and categories', async () => {
		const h = vaultHarness(), plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
		const saved = initialSettings('zh', false);
		saved.language = 'zh'; saved.showLunar = true;
		(plugin as unknown as Plugin).data = saved as unknown as Record<string, unknown>;
		vi.mocked(plugin.addRibbonIcon).mockReturnValue({} as HTMLElement);
		vi.spyOn(plugin, 'openToday').mockResolvedValue();
		const update = vi.spyOn(LexDaysSettingTab.prototype, 'update');
		await plugin.onload();
		for (const callback of h.layoutCallbacks) await callback();
		expect(getLang()).toBe('en'); expect(plugin.showLunar()).toBe(false);
		const commands = vi.mocked(plugin.addCommand).mock.calls.map(([command]) => command);
		noChinese(commands.map((command) => command.name));
		expect(commands.find((command) => command.id === 'export-planner')?.name).toBe('Export planner…');
		const toggle = commands.find((command) => command.id === 'toggle-todo')!;
		expect(toggle.name).toBe('Toggle Todo');
		const { PlannerView } = await import('../src/views/PlannerView');
		const view = Object.assign(Object.create(PlannerView.prototype), { toggleTodo: vi.fn() });
		view.leaf = { view };
		const revealLeaf = vi.fn();
		Object.assign(h.rawApp.workspace, { getActiveViewOfType: () => view, getLeavesOfType: () => [], revealLeaf });
		await toggle.callback?.();
		expect(revealLeaf).toHaveBeenCalledWith(view.leaf);
		expect(view.toggleTodo).toHaveBeenCalledOnce();
		Object.assign(h.rawApp.workspace, { getActiveViewOfType: () => null });
		const open = vi.spyOn(plugin, 'openPlanner').mockResolvedValue();
		await toggle.callback?.();
		expect(open).toHaveBeenCalledWith(undefined, { todo: true });
		const refresh = vi.fn(); plugin.onRefresh(refresh);
		const poll = vi.mocked(window.setInterval).mock.calls[0]![0] as () => void;
		getLanguage.mockReturnValue('zh-tw'); poll();
		expect(plugin.showLunar()).toBe(true);
		expect(refresh).toHaveBeenCalled(); expect(update).toHaveBeenCalled();
		expect(commands.find((command) => command.id === 'open-planner')?.name).toBe('打开手账');
		getLanguage.mockReturnValue('ja'); await plugin.saveSettings();
		expect(getLang()).toBe('en'); expect(plugin.showLunar()).toBe(false); expect(refresh).toHaveBeenCalled();
		noChinese(commands.map((command) => command.name));
		expect(setTooltip).toHaveBeenLastCalledWith(expect.anything(), 'Open planner');
		expect(plugin.settings.categories).toEqual(saved.categories);
		expect(plugin.settings.tasksHeading).toBe(saved.tasksHeading);
		expect(plugin.settings.dailyFolder).toBe(saved.dailyFolder);
	});
});

describe('English dictionary, dates, 24h time helper and initialization', () => {
	it('has matching key sets and no Chinese in any English value', () => {
		expect(Object.keys(translations.zh).sort()).toEqual(Object.keys(translations.en).sort());
		expect(Object.keys(translations.en).length).toBeGreaterThan(300);
		for (const [key, value] of Object.entries(translations.en)) {
			expect(value, key).not.toMatch(CJK); expect(t(key), key).toBe(value);
		}
	});
	it('formats dates, all weekdays and months, week ranges, 24h time inputs and countdowns in English', () => {
		expect(weekTitle('2026-11-30', '2026-12-06')).toBe('Nov 30 – Dec 6, 2026');
		expect(dateRange('2026-12-28', '2027-01-03')).toBe('Dec 28, 2026 – Jan 3, 2027');
		expect(dateRange('2026-12-07', '2026-12-13')).toBe('Dec 7 – 13, 2026');
		expect(normalizeTimeInput('9:30')).toBe('09:30');
		expect(normalizeTimeInput('1405')).toBe('14:05');
		expect(normalizeTimeInput('9')).toBe('09:00');
		expect(normalizeTimeInput('09：30')).toBe('09:30');
		expect(normalizeTimeInput('24:00', true)).toBe('24:00');
		expect(normalizeTimeInput('24:00', false)).toBeNull();
		expect(normalizeTimeInput('29:00')).toBeNull();
		expect(stepTimeInput('09:00', 15)).toBe('09:15');
		expect(stepTimeInput('00:00', -15)).toBe('23:45');
		const timeHtml = render(TimeInput, { props: { value: '09:30', label: t('开始') } }).body.replace(/<!--[\s\S]*?-->/g, '');
		noChinese(timeHtml);
		expect(timeHtml).toContain('placeholder="HH:mm"');
		expect(timeHtml).not.toContain('type="time"');
		noChinese([yearMonth('2026-12'), monthDay('2026-12-31'), todayMonth(12, '十月廿七'),
			t('第 {n} 周', { n: 49 }), t('{d} 截止', { d: monthDay('2026-12-31') }), t('还有 {n} 天', { n: 26 }),
			t('今天截止'), t('已超期 {n} 天', { n: 2 }), t('最近 {d}', { d: monthDay(TODAY) }),
			...Array.from({ length: 7 }, (_, d) => [words.weekday(d), words.weekdayShort(d), words.weekdayNarrow(d)]),
			...Array.from({ length: 12 }, (_, m) => [words.month(m + 1), words.monthShort(m + 1)])]);
		for (const pref of [null, true, false]) expect(showLunarDates(pref)).toBe(false);
	});
	it('uses English defaults only for new vaults; migration keeps Chinese names and headings', () => {
		noChinese(initialSettings('en', false));
		const saved = initialSettings('zh', false), before = structuredClone(saved);
		const migrated = migrateSettings(saved as unknown as Record<string, unknown>, 'en');
		expect(saved).toEqual(before); expect(migrated).toMatchObject(before);
		setLang('zh'); expect(weekTitle('2026-11-30', '2026-12-06')).toContain('年');
		expect(showLunarDates(true)).toBe(true); expect(showLunarDates(false)).toBe(false);
	});
});

describe('English settings, views, modals, menus, preset categories and tour', () => {
	it('renders the folder switch, project rename, archive and unarchive in English', async () => {
		const f = await fixture();
		const tab = new LexDaysSettingTab(f.app, f.plugin);
		tab.selectTab('projects');
		const defs = tab.getSettingDefinitions();
		noChinese(defs);
		expect(t('存储')).toBe('Storage');
		const group = defs.find((d) => 'heading' in d && d.heading === 'Project notes') as unknown as { items: { name: string }[] };
		const folder = group.items.findIndex((i) => i.name === 'Projects folder');
		expect(folder).toBeGreaterThanOrEqual(0);
		expect(group.items[folder + 1]).toEqual({
			name: 'Create a folder for each new project',
			desc: 'Place each new project in its own folder, such as Name/Name.md, so attachments stay together. Existing projects stay where they are.',
			control: { type: 'toggle', key: 'createProjectFolder' },
		});
		f.settings.createProjectFolder = true;
		const path = (await f.plugin.actions.createProject('Sample'))!;
		expect(path).toBe('Projects/Sample/Sample.md');
		const modal = new NewProjectModal(f.plugin, path);
		modal.open();
		noChinese(collectDomStrings(modal.modalEl));
		const form = modal.contentEl as unknown as MockElement;
		const inputs = form.querySelectorAll('input');
		expect(inputs).toHaveLength(1);
		expect(inputs[0]!.value).toBe('Sample');
		inputs[0]!.change!('Review');
		await form.querySelector('.mod-cta')!.click!();
		const renamed = f.plugin.projects.find('Review')!;
		expect(renamed.path).toBe('Projects/Review/Review.md');
		projectMenu(f.plugin, renamed, { x: 0, y: 0 });
		noChinese(Menu.latest.items.map((i) => i.title));
		expect(Menu.latest.items.map((i) => i.title)).toEqual(expect.arrayContaining(['Rename', 'Archive']));
		const archived = (await f.plugin.actions.archiveProject(renamed.path))!;
		projectMenu(f.plugin, f.plugin.projects.byPath(archived)!, { x: 0, y: 0 });
		noChinese(Menu.latest.items.map((i) => i.title));
		expect(Menu.latest.items.map((i) => i.title)).toContain('Unarchive');
		noChinese([t('已取消归档'), t('已有同名文件或文件夹')]);
	});
	it('renders the active parent folder, new note example and habit location in English', async () => {
		const f = await fixture();
		f.settings.folderLayout = 'shared';
		f.settings.sharedFolder = 'Planner';
		f.settings.habitsInSharedFolder = true;
		const tab = new LexDaysSettingTab(f.app, f.plugin);
		const definitions = tab.getSettingDefinitions();
		noChinese(definitions);
		const text = JSON.stringify(definitions);
		expect(text).toContain('Month → week → day, in one parent folder');
		expect(text).toContain('Example daily note: Planner/');
		expect(text).toContain('New habits go in Planner/Habits');
		// 习惯也进了总文件夹：「习惯笔记放在」藏起来
		type Item = { control?: { key: string }; visible?: () => boolean; items?: Item[] };
		const flat = (items: Item[]): Item[] => items.flatMap((i) => [i, ...flat(i.items ?? [])]);
		expect(flat(definitions as unknown as Item[]).find((i) => i.control?.key === 'habitFolder')?.visible?.()).toBe(false);
	});
	it.each(['zh', 'en'] as const)('retains the %s vault category ID on disk across display-language changes', async (vaultLanguage) => {
		const f = await fixture();
		f.settings.categories = defaultCategories(vaultLanguage);
		const path = 'Projects/Launch.md';
		const id = f.settings.categories[0]!.id;
		setLang('en');
		expect(await f.plugin.actions.setCategory({ kind: 'project', path }, id)).toBe(true);
		const written = f.contents.get(path);
		expect(written).toContain(`lexdays-category: ${id}\n`);
		expect(weekModel(f.plugin, TODAY).share[0]).toMatchObject({ id, name: 'Work', minutes: 60 });
		setLang('zh');
		expect(projectDetail(f.plugin, path)?.category?.id).toBe(id);
		expect(f.contents.get(path)).toBe(written);
	});
	it('uses the same six repeat choices for events and tasks and edits an inclusive end date in DatePicker', async () => {
		const f = await fixture();
		const task = f.index.tasksOn(TODAY)[0]!, sched = f.index.schedulesOn(TODAY)[0]!;
		for (const open of [() => taskMenu(f.plugin, task, { x: 0, y: 0 }), () => scheduleMenu(f.plugin, sched, { x: 0, y: 0 })]) {
			open(); selectMenuItem('Repeat');
			expect(Menu.latest.items.map((i) => i.title)).toEqual([
				'No repeat', 'Every day', 'Weekdays', 'Every week', 'Every two weeks', 'Every month', 'Every year', 'End date…',
			]);
			expect(Menu.latest.items.at(-1)?.disabled).toBe(true);
			noChinese(Menu.latest.items.map((i) => i.title));
		}
		const choose = vi.fn();
		openRepeatMenu(f.plugin, 'every 2 weeks until 2026-12-30', { x: 0, y: 0 }, choose);
		expect(Menu.latest.items.find((i) => i.checked)?.title).toBe('Every two weeks');
		selectMenuItem('End date…');
		const picker = mountedPickers.at(-1)!.props;
		expect(picker).toMatchObject({ label: 'End date', value: '2026-12-30', clearable: true, initialOpen: true });
		(picker.onPick as (d: string) => void)('');
		expect(choose).toHaveBeenCalledWith('every 2 weeks');
	});
	it.each([
		['zh', '重复', '每年'], ['en', 'Repeat', 'Every year'],
	] as const)('selecting the yearly option in %s writes the same Markdown for tasks and events', async (lang, repeat, yearly) => {
		const f = await fixture();
		setLang(lang);
		const pos = { x: 0, y: 0 };
		const task = f.index.tasksOn(TODAY)[0]!;
		const setTask = vi.spyOn(f.plugin.actions, 'setRepeat');
		taskMenu(f.plugin, task, pos);
		selectMenuItem(repeat); selectMenuItem(yearly);
		expect(await setTask.mock.results[0]!.value).toBe(true);
		expect(f.contents.get(task.path)).toContain(task.raw + ' 🔁 every year\n');
		expect(f.index.tasksOn(TODAY)[0]!.repeat).toBe('every year');

		const event = f.index.schedulesOn(TODAY)[0]!;
		const setEvent = vi.spyOn(f.plugin.actions, 'setScheduleRepeat');
		scheduleMenu(f.plugin, event, pos);
		selectMenuItem(repeat); selectMenuItem(yearly);
		expect(await setEvent.mock.results[0]!.value).toBe(true);
		expect(f.contents.get(task.path)).not.toContain(event.raw);
		expect(f.contents.get(f.index.recurringPath())).toBe(event.raw + ' 🔁 every year 📅 ' + TODAY + '\n');
		const next = f.index.schedulesOn('2027-12-05')[0]!;
		expect(next.series).toMatchObject({ anchor: TODAY, rule: 'every year' });
		scheduleMenu(f.plugin, next, pos); selectMenuItem(repeat);
		expect(Menu.latest.items.filter((i) => i.checked).map((i) => i.title)).toEqual([yearly]);
		const button = render(RepeatButton, { props: { plugin: f.plugin, rule: next.series!.rule } }).body;
		expect(button).toContain(`aria-label="${repeat}"`);
		expect(button).toContain('aria-pressed="true"');
		if (lang === 'en') noChinese([button, Menu.latest.items.map((i) => i.title)]);
	});
	it('keeps the end date when switching to yearly and checks the saved rule in the other language', async () => {
		const f = await fixture();
		const choose = vi.fn();
		openRepeatMenu(f.plugin, 'every month until 2030-12-05', { x: 0, y: 0 }, choose);
		selectMenuItem('Every year');
		expect(choose).toHaveBeenCalledWith('every year until 2030-12-05');
		setLang('zh');
		openRepeatMenu(f.plugin, choose.mock.calls[0]![0], { x: 0, y: 0 }, choose);
		expect(Menu.latest.items.find((i) => i.checked)?.title).toBe('每年');
		expect(Menu.latest.items.at(-1)?.disabled).toBe(false);
	});
	it('shows exactly two localized occurrence choices and allows dismissal without writing', async () => {
		vi.stubGlobal('activeDocument', { querySelector: () => null, documentElement: { clientWidth: 800, clientHeight: 600 } });
		vi.stubGlobal('window', { setTimeout });
		try {
			const first = chooseScheduleScope();
			expect(Menu.latest.items.map((i) => i.title)).toEqual(['This occurrence', 'This and future occurrences']);
			Menu.latest.items[1]!.click!(); expect(await first).toBe('following');
			const cancelled = chooseScheduleScope(); Menu.latest.hide(); expect(await cancelled).toBeNull();
		} finally { vi.unstubAllGlobals(); }
	});
	it('renders recurring instances in the read-only PNG and PDF export stage with no vault writes', async () => {
		const f = await fixture();
		await f.index.onCreated(f.add('Daily/Recurring Events.md', '- 11:00 - 12:00 Rehearsal [[Launch]] 🔁 every day until 2026-12-05 📅 2026-12-04') as never);
		const snapshot = [...f.contents];
		for (const page of [
			{ kind: 'week', weekStyle: 'grid' }, { kind: 'week', weekStyle: 'timeline' },
			{ kind: 'month' }, { kind: 'project', projectPath: 'Projects/Launch.md' },
		] as const) {
			const output = render(ExportStage, { props: { plugin: f.plugin, page: { ...page, date: TODAY } as never } }).body;
			expect(output).toContain('Rehearsal'); expect(output).toContain('aria-label="Repeat"');
			expect(output).not.toContain('lp-repeat-button'); expect(output).not.toContain('every day until');
			noChinese(output.replace(/<!--[\s\S]*?-->/g, ''));
		}
		expect([...f.contents]).toEqual(snapshot);
	});
	it('Calendar dates different from the note date still open the exact original source line', async () => {
		const f = await fixture();
		const file = f.add('Daily/2026-12-01.md', '## Legacy\n- Planning [startTime:: 09:00] [date:: 2026-12-05]');
		await f.index.onCreated(file as never);
		const schedule = f.index.schedulesOn(TODAY).find((s) => s.path === file.path)!;
		scheduleMenu(f.plugin, schedule, { x: 0, y: 0 });
		await Menu.latest.items.find((item) => item.title === t('打开原笔记'))?.click?.();
		expect(f.openFile).toHaveBeenCalledWith(file, { eState: { line: 1 } });
	});
	it('Full Calendar preview uses translated counts, safety note and exclusive end boundary', () => {
		setLang('en');
		const plan: CalendarImportPlan = { folder: 'Events', scanned: 6, schedules: 1, spans: 1, tasks: 2, existing: 1, skipped: 1, notes: [], writes: [], sources: new Map(), configuration: '' };
		const page = openPage(fullCalendarPage({ folder: () => 'Events', scan: vi.fn(), importPlan: vi.fn(), update: vi.fn(), state: { plan } }) as unknown as Def);
		const text = page.texts;
		noChinese(text);
		expect(text.join(' ')).toContain('exclusive');
		expect(text.join(' ')).toContain('source folder stays unchanged');
		expect(text.join(' ')).toContain('Already present');
		const inputs = [...page.rows.values()].flatMap((r) => collectInputTypes(r.settingEl));
		expect(inputs).not.toContain('date');
		expect(inputs).not.toContain('time');
	});
	it.each(['zh', 'en'] as const)('renders every settings group from a %s vault, including storage placeholders and preset categories, without Chinese', async (savedLanguage) => {
		const f = await fixture();
		const savedStorage = storageDefaults(savedLanguage);
		// Simulate a Chinese-initialized vault (with persisted ['工作', '生活', '个人'] categories and Chinese headings) opened in English Obsidian:
		f.settings.categories = defaultCategories(savedLanguage);
		const savedCategories = structuredClone(f.settings.categories);
		Object.assign(f.settings, {
			summaryHeading: savedStorage.summaryHeading,
			tasksHeading: savedStorage.tasksHeading,
			notesHeading: savedStorage.notesHeading,
			focusHeading: savedStorage.focusHeading,
			goalsHeading: savedStorage.goalsHeading,
			monthlySummaryHeading: savedStorage.monthlySummaryHeading,
		});
		const tab = new LexDaysSettingTab(f.app, f.plugin);
		const definitions = tab.getSettingDefinitions();
		noChinese(definitions);
		const startup = (definitions as unknown as Def[]).flatMap((d) => d.items ?? []).find((i) => i.control?.key === 'openOnStartup');
		expect(startup).toMatchObject({
			name: 'Open planner on startup',
			desc: 'Open the planner when Obsidian starts unless a planner tab is already open.',
		});
		const storageCopy = JSON.stringify(definitions);
		for (const label of ['Weekly note template', 'Monthly note template', 'Leave blank to use the default template.', '{{title}}', '{{date:YYYY-MM}}', '{{week}}']) {
			expect(storageCopy).toContain(label);
		}
		for (const kind of ['daily', 'weekly', 'monthly', 'project', 'habit']) {
			expect(storageCopy).toContain('Default ' + kind + ' note tags');
		}
		const labels: string[] = [];
		const element = (): any => new Proxy({}, { get: (_target, key) => {
			if (key === 'ownerDocument') return { createDocumentFragment: element };
			if (key === 'classList') return { add: () => {}, toggle: () => {} };
			if (key === 'value') return '';
			if (key === 'createDiv' || key === 'createSpan' || key === 'createEl') return (...args: unknown[]) => { labels.push(JSON.stringify(args)); return element(); };
			return (...args: unknown[]) => { labels.push(JSON.stringify(args)); return element(); };
		}, set: (_target, _key, value) => { if (typeof value === 'string') labels.push(value); return true; } });
		const setting = {
			settingEl: element(), controlEl: element(), descEl: element(),
			addText: (fn: (text: any) => void) => {
				const inputEl = element();
				const text: any = new Proxy({}, { get: (_target, key) => (key === 'inputEl' ? inputEl
					: (...args: unknown[]) => { labels.push(JSON.stringify(args)); return text; }) });
				fn(text);
			},
			addButton: (fn: (button: any) => void) => fn(element()),
			addToggle: (fn: (toggle: any) => void) => fn(element()),
			addDropdown: (fn: (dropdown: any) => void) => fn(element()),
		};
		const visit = (items: any[]) => { for (const item of items) { item.render?.(setting); if (item.items) visit(item.items); } };
		visit(definitions);
		noChinese(labels);
		expect(labels.join(' ')).toContain('Work');
		expect(labels.join(' ')).toContain('Life');
		expect(labels.join(' ')).toContain('Personal');
		expect(labels.join(' ')).toContain('Microsoft YaHei');
		expect(labels.join(' ')).toContain('Morning Mist');
		// Underlying persisted category ids/names remain untouched in data.json!
		expect(f.settings.categories).toEqual(savedCategories);
	});

	it('keeps preset names and IDs unchanged when a translated settings input loses focus or a category menu item is selected', async () => {
		const f = await fixture();
		f.settings.categories = defaultCategories('zh');
		const original = structuredClone(f.settings.categories);
		const listeners = new WeakMap<MockElement, Map<string, () => void>>();
		vi.spyOn(MockElement.prototype, 'addEventListener').mockImplementation(function (this: MockElement, ...args: unknown[]) {
			const [type, callback] = args as [string, () => void];
			if (!listeners.has(this)) listeners.set(this, new Map());
			listeners.get(this)!.set(type, callback);
		});
		const tab = new LexDaysSettingTab(f.app, f.plugin);
		type Item = { name?: string; items?: Item[]; render?: (s: Setting) => void };
		const flatten = (items: Item[]): Item[] => items.flatMap(item => [item, ...flatten(item.items ?? [])]);
		const categories = flatten(tab.getSettingDefinitions() as unknown as Item[]).find(item => item.name === t('分类'))!;
		const setting = new Setting();
		categories.render!(setting);
		const input = setting.controlEl.querySelector('.lp-cat-name-input')!;
		expect(input.value).toBe('Work');
		listeners.get(input)!.get('blur')!();
		expect(f.plugin.saveSettings).not.toHaveBeenCalled();
		expect(f.settings.categories).toEqual(original);

		const setCategory = vi.spyOn(f.plugin.actions, 'setCategory').mockResolvedValue(true);
		const target = { kind: 'project', path: 'Projects/Launch.md' } as const;
		categoryMenu(f.plugin, target, null, { x: 0, y: 0 });
		Menu.latest.items.find(item => item.title === 'Work')!.click!();
		expect(setCategory).toHaveBeenCalledWith(target, original[0]!.id);
		expect(f.settings.categories).toEqual(original);

		input.value = 'Client work';
		listeners.get(input)!.get('blur')!();
		await Promise.resolve();
		expect(f.settings.categories).toEqual([{ ...original[0], name: 'Client work' }, ...original.slice(1)]);
		expect(f.plugin.saveSettings).toHaveBeenCalledTimes(1);
	});

	it('translates persisted preset categories [工作, 生活, 个人] -> [Work, Life, Personal] in Pending Span, Week/Month views, Share bar, Project detail and Category menu without mutating data.json', async () => {
		const h = vaultHarness();
		const settings = initialSettings('en', false);
		settings.folderLayout = 'flat';
		settings.categories = defaultCategories('zh'); // Persisted ['工作', '生活', '个人'] from Chinese vault!
		settings.showCategoryDotLabel = true;
		const beforeCats = structuredClone(settings.categories);

		h.add('Projects/Launch.md', '---\ntype: project\nstatus: active\ntags: ["工作"]\ndeadline: 2026-12-31\n---\n## Goal\nShip the planner\n');
		h.add('Daily/2026-12-05.md', '## Tasks\n- [ ] 14:00 - 15:00 Write spec #个人 📅 2026-12-05\n\n## Events\n- 09:00 - 10:30 Sync #工作\n- 12:00 - 13:00 Walk #生活\n');
		const index = new TaskIndex(h.app, () => settings);
		const projects = new Projects(h.app);
		const actions = new Actions(h.app, index, () => settings, projects);
		await index.build();
		const plugin = {
			app: h.app, settings, index, projects, actions,
			showLunar: () => false, onRefresh: () => () => {}, openProject: vi.fn(),
		} as unknown as LexDaysPlugin;

		// 1. Start Pending Span across Dec 5–6 and render PendingInput + Week Grid + Week Timeline + Month
		startPending(['2026-12-05', '2026-12-06'], plugin);
		const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
		const pendingHtml = clean(render(PendingInput, { props: { plugin } }).body);
		noChinese(pendingHtml);
		expect(pendingHtml).toContain('Work');
		expect(pendingHtml).toContain('Life');
		expect(pendingHtml).toContain('Personal');
		expect(pendingHtml).toContain('Span name');

		settings.showCategoryDotLabel = false;
		const pendingDotOnlyHtml = clean(render(PendingInput, { props: { plugin } }).body);
		noChinese(pendingDotOnlyHtml);
		expect(pendingDotOnlyHtml).toContain('title="Work"');
		settings.showCategoryDotLabel = true;

		for (const mode of ['week', 'month'] as const) {
			for (const style of mode === 'week' ? ['grid', 'timeline'] as const : ['grid'] as const) {
				settings.weekStyle = style;
				const html = clean(render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: mode, onDate: vi.fn() } }).body);
				noChinese(html);
				expect(html).toContain('Work');
				expect(html).toContain('Life');
				expect(html).toContain('Personal');
			}
		}
		cancelPending();

		// 2. ProjectDetail header category badge shows 'Work' for tag '工作'
		const detail = projectDetail(plugin, 'Projects/Launch.md', TODAY)!;
		const detailHtml = clean(render(ProjectDetail, { props: { plugin, detail, today: TODAY } }).body);
		noChinese(detailHtml);
		expect(detailHtml).toContain('>Work<');

		// 3. Category context menu shows Work / Life / Personal / Uncategorized, while keeping raw category.id intact
		categoryMenu(plugin, { kind: 'project', path: 'Projects/Launch.md' }, detail.category, { x: 0, y: 0 });
		const catTitles = Menu.latest.items.map((i) => i.title);
		expect(catTitles).toEqual(['Work', 'Life', 'Personal', 'Uncategorized']);
		noChinese(catTitles);

		// 4. Custom user category names remain untouched; zh mode restores '工作 / 生活 / 个人'
		expect(displayCategoryName('Custom 分类')).toBe('Custom 分类');
		expect(settings.categories).toEqual(beforeCats);
		setLang('zh');
		expect(settings.categories.map((c) => displayCategoryName(c.name))).toEqual(['工作', '生活', '个人']);
	});

	it('renders Edit habit, New habit, DateModal, NewProjectModal, QuickNoteModal, SuggestModals, all context Menus and expanded DatePicker with 0 Chinese characters', async () => {
		const f = await fixture();
		f.add('Habits/25m Walk.md', '---\nfrequency: "每天"\nstart: "2026-11-16"\nshowInSidebar: true\n---\n');
		f.settings.habitFolder = 'Habits';

		// 1. Edit habit modal (with legacy Chinese '每天' frequency in frontmatter and empty End date)
		const editHabit = new HabitModal(f.plugin, {
			name: '25m Walk',
			path: 'Habits/25m Walk.md',
			frequency: '每天',
			start: '2026-11-16',
			end: '',
			sidebar: true,
			tags: ['Life'],
		});
		editHabit.open();
		const editStrings = collectDomStrings(editHabit.modalEl);
		expect(editStrings.join('\n')).toContain('Edit habit');
		expect(editStrings.join('\n')).toContain('2026-11-16');
		expect(editStrings.join('\n')).toContain('Select date');
		noChinese(editStrings);
		expect(collectInputTypes(editHabit.modalEl)).not.toContain('date');
		expect(collectInputTypes(editHabit.modalEl)).not.toContain('time');
		const updateHabitSpy = vi.spyOn(f.plugin.actions, 'updateHabit').mockResolvedValue(true);
		const [startPicker, endPicker] = mountedPickers;
		expect(startPicker!.props.clearable).toBe(false);
		expect(endPicker!.props.clearable).toBe(true);
		(startPicker!.props.onPick as (d: string) => void)('2026-12-01');
		(endPicker!.props.onPick as (d: string) => void)('');
		expect(startPicker!.setValue).toHaveBeenCalledWith('2026-12-01');
		expect(endPicker!.setValue).toHaveBeenCalledWith('');
		const saveBtn = (editHabit.contentEl as unknown as MockElement).querySelector('.mod-cta')!;
		await saveBtn.click?.();
		// #188 起弹窗传频率的规范原值，写回时由 frequencyForLanguage 按笔记语言写成 daily。
		expect(updateHabitSpy).toHaveBeenCalledWith('Habits/25m Walk.md', {
			frequency: '每天',
			start: '2026-12-01',
			end: '',
			sidebar: true,
		});
		expect(unmountSpy).toHaveBeenCalledTimes(2);

		// 2. New habit modal
		unmountSpy.mockClear();
		const newHabit = new HabitModal(f.plugin);
		newHabit.open();
		const newStrings = collectDomStrings(newHabit.modalEl);
		expect(newStrings.join('\n')).toContain('New habit');
		expect(newStrings.join('\n')).toContain('Select date');
		expect(newStrings).toContain('Tags');
		expect(newStrings).toContain('Separate tags with commas');
		noChinese(newStrings);
		const habitForm = newHabit.contentEl as unknown as MockElement;
		const habitInputs = habitForm.querySelectorAll('input');
		habitInputs[0]!.change!('Evening walk');
		habitInputs.find((field) => field.attrs['aria-label'] === 'Tags')!.value = 'Walk, #Outside';
		await habitForm.querySelector('.mod-cta')!.click!();
		expect(f.contents.get('Habits/Evening walk.md')).toContain('tags: ["Walk","Outside"]');
		expect(unmountSpy).toHaveBeenCalledTimes(2);

		// 3. DateModal (task reschedule / 24h HH:mm time modal — zero native date or time inputs)
		unmountSpy.mockClear();
		mountedPickers.length = 0;
		const onDone = vi.fn();
		const dateModal = new DateModal(f.app, '2026-12-05', onDone, { start: '09:00', end: '10:00', firstDay: 1 });
		dateModal.open();
		const dateStrings = collectDomStrings(dateModal.modalEl);
		expect(dateStrings.join('\n')).toContain('Change date');
		expect(dateStrings.join('\n')).toContain('HH:mm');
		noChinese(dateStrings);
		expect(collectInputTypes(dateModal.modalEl)).not.toContain('date');
		expect(collectInputTypes(dateModal.modalEl)).not.toContain('time');
		(mountedPickers[0]!.props.onPick as (d: string) => void)('2026-12-12');
		await (dateModal.contentEl as unknown as MockElement).querySelector('.mod-cta')!.click?.();
		expect(onDone).toHaveBeenCalledWith('2026-12-12', '09:00', '10:00');
		expect(unmountSpy).toHaveBeenCalledTimes(1);

		// 4. NewProjectModal, QuickNoteModal, ProjectPicker, ProjectSwitchModal
		const projModal = new NewProjectModal(f.plugin);
		f.settings.projectNoteTags = 'Plan';
		projModal.open();
		noChinese(collectDomStrings(projModal.modalEl));
		const projectForm = projModal.contentEl as unknown as MockElement;
		const [nameInput, tagInput] = projectForm.querySelectorAll('input');
		expect(tagInput!.attrs['aria-label']).toBe('Tags');
		expect(tagInput!.value).toBe('Plan');
		nameInput!.change!('Tagged project');
		tagInput!.value += ', #Outside';
		await projectForm.querySelector('.mod-cta')!.click!();
		expect(f.contents.get('Projects/Tagged project.md')).toContain('tags: ["Plan","Outside"]');

		const quickModal = new QuickNoteModal(f.app, f.plugin);
		quickModal.open();
		noChinese(collectDomStrings(quickModal.modalEl));
		quickModal.close();

		const picker = new ProjectPicker(f.plugin, vi.fn()) as unknown as { placeholder: string; emptyStateText: string };
		const switcher = new ProjectSwitchModal(f.plugin) as unknown as { placeholder: string; emptyStateText: string };
		noChinese([picker.placeholder, picker.emptyStateText, switcher.placeholder, switcher.emptyStateText]);

		// 5. All context Menu builders (taskMenu + Repeat submenu + Category submenu, rescheduleMenu, memoMenu, habitMenu, dayMenu, scheduleMenu, spanMenu, TodayView.onPaneMenu)
		const task = f.index.tasksOn(TODAY)[0]!;
		const sched = f.index.schedulesOn(TODAY)[0]!;
		const memo = f.index.memosOn(TODAY)[0]!;
		taskMenu(f.plugin, task, { x: 0, y: 0 }, { inbox: true });
		const taskItems = [...Menu.latest.items];
		noChinese(taskItems.map((i) => i.title));
		// Trigger Repeat submenu and Category submenu from taskMenu
		taskItems.find((i) => i.title === 'Repeat')?.click?.();
		noChinese(Menu.latest.items.map((i) => i.title));
		taskItems.find((i) => i.title === 'Category')?.click?.();
		noChinese(Menu.latest.items.map((i) => i.title));

		rescheduleMenu(f.plugin, task, { x: 0, y: 0 });
		noChinese(Menu.latest.items.map((i) => i.title));
		memoMenu(f.plugin, TODAY, memo, { x: 0, y: 0 }, { onEdit: vi.fn() });
		noChinese(Menu.latest.items.map((i) => i.title));
		habitMenu(f.plugin, { name: '25m Walk', path: 'Habits/25m Walk.md' }, { x: 0, y: 0 });
		noChinese(Menu.latest.items.map((i) => i.title));
		dayMenu(f.plugin, TODAY, { x: 0, y: 0 }, { onAddTask: vi.fn(), onAddSchedule: vi.fn(), onAddSpan: vi.fn() });
		noChinese(Menu.latest.items.map((i) => i.title));
		scheduleMenu(f.plugin, sched, { x: 0, y: 0 }, { onEdit: vi.fn() });
		noChinese(Menu.latest.items.map((i) => i.title));
		spanMenu(f.plugin, 'Launch', TODAY, { x: 0, y: 0 }, { onRename: vi.fn() });
		noChinese(Menu.latest.items.map((i) => i.title));
		for (const checked of [false, true]) {
			periodicEntryMenu(
				f.plugin,
				'Weekly/2026-W49.md',
				{ line: 2, raw: 'Ship release', text: 'Ship release', checked, checkbox: checked },
				{ x: 0, y: 0 },
				{ onToggle: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn() },
			);
			noChinese(Menu.latest.items.map((i) => i.title));
		}
		const paneMenu = new Menu();
		TodayView.prototype.onPaneMenu.call({ plugin: f.plugin }, paneMenu as unknown as ObsidianMenu, 'sidebar-context-menu');
		noChinese(paneMenu.items.map((i) => i.title));

		// 6. DatePicker.svelte in closed + expanded calendar states
		const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
		const openWithVal = clean(render(DatePicker, {
			props: {
				value: '2026-11-16', today: TODAY, firstDay: 1, label: t('开始日期'),
				placeholder: t('选择日期'), showIcon: true, clearable: false, fixed: true, initialOpen: true, onPick: vi.fn(),
			},
		}).body);
		noChinese(openWithVal);
		expect(openWithVal).toContain('November 2026');
		expect(openWithVal).toContain('Previous month');
		expect(openWithVal).toContain('Next month');
		expect(openWithVal).toContain('Today');
		expect(openWithVal).not.toContain('Clear date');

		const openOptionalVal = clean(render(DatePicker, {
			props: {
				value: '2026-12-20', today: TODAY, firstDay: 0, label: t('结束日期'),
				placeholder: t('选择日期'), showIcon: true, clearable: true, fixed: true, initialOpen: true, onPick: vi.fn(),
			},
		}).body);
		noChinese(openOptionalVal);
		expect(openOptionalVal).toContain('December 2026');
		expect(openOptionalVal).toContain('Clear date');

		const openEmptyVal = clean(render(DatePicker, {
			props: {
				value: '', today: TODAY, firstDay: 1, label: t('结束日期'),
				placeholder: t('选择日期'), showIcon: true, clearable: true, fixed: true, initialOpen: true, onPick: vi.fn(),
			},
		}).body);
		noChinese(openEmptyVal);
		expect(openEmptyVal).toContain('Select date');
		expect(openEmptyVal).toContain('December 2026');
	});

	it('renders sidebar, grid, timeline, month, year, five years, project overview and project detail without Chinese', async () => {
		const f = await fixture();
		for (const model of [todayModel(f.plugin), weekModel(f.plugin, TODAY), monthModel(f.plugin, TODAY), yearModel(f.plugin, TODAY), fiveModel(f.plugin, TODAY)]) noChinese(model);
		noChinese(await loadYearNotes(f.plugin, 2026));
		const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
		noChinese(clean(render(Today, { props: { plugin: f.plugin } }).body));
		for (const mode of ['week', 'month', 'year', 'five', 'projects'] as const) {
			for (const style of mode === 'week' ? ['grid', 'timeline'] as const : ['grid'] as const) {
				f.settings.weekStyle = style;
				const html = clean(render(Planner, { props: { plugin: f.plugin, view: {} as never, initial: TODAY, initialMode: mode, onDate: vi.fn() } }).body);
				noChinese(html);
			}
		}
		// Render WeekFocus in empty and populated states in English:
		for (const timeline of [false, true]) {
			const emptyFocus = clean(render(WeekFocus, {
				props: {
					plugin: f.plugin,
					weeklyDate: TODAY,
					onReload: vi.fn(),
					timeline,
					weekly: { expectedWeeklyPath: 'Weekly/2026-W49.md', weeklyNoteExists: false, focusEntries: [] },
				},
			}).body);
			noChinese(emptyFocus);
			expect(emptyFocus).toContain('Add focus to weekly note');

			expect(emptyFocus).not.toContain('Focus may be in');
			expect(emptyFocus).not.toContain('Storage settings');

			const existingEmptyFocus = clean(render(WeekFocus, {
				props: {
					plugin: f.plugin,
					weeklyDate: TODAY,
					onReload: vi.fn(),
					timeline,
					weekly: { expectedWeeklyPath: 'Weekly/2026-W49.md', weeklyNoteExists: true, focusEntries: [] },
				},
			}).body);
			noChinese(existingEmptyFocus);
			expect(existingEmptyFocus).toContain('Add focus to weekly note');
			expect(existingEmptyFocus).not.toContain('lp-focus-mismatch');

			const populatedFocus = clean(render(WeekFocus, {
				props: {
					plugin: f.plugin,
					weeklyDate: TODAY,
					onReload: vi.fn(),
					timeline,
					weekly: {
						expectedWeeklyPath: 'Weekly/2026-W49.md',
						weeklyNoteExists: true,
						focusEntries: [
							{ line: 1, raw: 'Write release notes', text: 'Write release notes', checked: false, checkbox: false },
							{ line: 2, raw: '- [x] Tag v1.1', text: 'Tag v1.1', checked: true, checkbox: true },
						],
					},
				},
			}).body);
			noChinese(populatedFocus);
			expect(populatedFocus).toContain('Write release notes');
			expect(populatedFocus).toContain('Tag v1.1');
			expect(populatedFocus).toContain('lp-focus-del');
			expect(populatedFocus).toContain('aria-label="Delete"');

			const readonlyFocus = clean(render(WeekFocus, {
				props: {
					plugin: f.plugin,
					weeklyDate: TODAY,
					onReload: vi.fn(),
					timeline,
					readonly: true,
					weekly: {
						expectedWeeklyPath: 'Weekly/2026-W49.md',
						weeklyNoteExists: true,
						focusEntries: [
							{ line: 1, raw: 'Write release notes', text: 'Write release notes', checked: false, checkbox: false },
							{ line: 2, raw: '- [x] Tag v1.1', text: 'Tag v1.1', checked: true, checkbox: true },
						],
					},
				},
			}).body);
			noChinese(readonlyFocus);
			expect(readonlyFocus).not.toContain('lp-focus-del');
		}
		const detail = projectDetail(f.plugin, 'Projects/Launch.md', TODAY)!;
		expect(detail).not.toBeNull();
		const html = clean(render(ProjectDetail, { props: { plugin: f.plugin, detail, today: TODAY } }).body);
		noChinese(html); expect(html).toContain('Dec 31'); expect(html).toContain('26 days left');
	});

	it('renders ExportModal (including Date range expanded state, dynamic week/month titles and all validation prompts) and ExportStage across all views with 0 Chinese characters and 0 native date/time inputs', async () => {
		const f = await fixture();
		f.settings.categories = defaultCategories('zh'); // Chinese-initialized preset categories must still render in English
		f.settings.showLunar = true;
		f.add('Habits/Read.md', '---\nfrequency: "每天"\nstart: "2026-11-01"\nshowInSidebar: true\n---\n');
		f.settings.habitFolder = 'Habits';
		const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
		expect('导出失败：{reason}' in translations.en).toBe(false);

		// 1. ExportModal in Project Detail, Projects Overview, Week, Month, and expanded Date range states
		unmountSpy.mockClear();
		mountedPickers.length = 0;
		const detailModal = new ExportModal(f.plugin, { mode: 'projects', date: TODAY, project: 'Projects/Launch.md' });
		detailModal.open();
		const detailStrings = collectDomStrings(detailModal.modalEl);
		noChinese(detailStrings);
		expect(detailStrings.join('\n')).toContain('Export');
		expect(detailStrings.join('\n')).toContain('Content');
		expect(detailStrings.join('\n')).toContain('This week');
		expect(detailStrings.join('\n')).toContain('This month');
		expect(detailStrings.join('\n')).toContain('This year');
		expect(detailStrings.join('\n')).toContain('This project');
		expect(detailStrings.join('\n')).toContain('Projects overview');
		expect(detailStrings.join('\n')).toContain('Date range');
		expect(detailStrings.join('\n')).toContain('Format');
		expect(detailStrings.join('\n')).toContain('Image (PNG)');
		expect(detailStrings.join('\n')).toContain('PDF');
		expect(collectInputTypes(detailModal.modalEl)).not.toContain('date');
		expect(collectInputTypes(detailModal.modalEl)).not.toContain('time');

		// Switch to Date range (expanded state) and verify every inline validation prompt in English
		detailModal.selectContent('range');
		const rangeStrings = collectDomStrings(detailModal.modalEl);
		noChinese(rangeStrings);
		expect(rangeStrings.join('\n')).toContain('Start');
		expect(rangeStrings.join('\n')).toContain('End');
		expect(rangeStrings.join('\n')).toContain('Pages');
		expect(rangeStrings.join('\n')).toContain('Week');
		expect(rangeStrings.join('\n')).toContain('Month');
		expect(rangeStrings.join('\n')).toContain('Format');
		expect(rangeStrings.join('\n')).toContain('PDF');
		expect(collectInputTypes(detailModal.modalEl)).not.toContain('date');
		expect(collectInputTypes(detailModal.modalEl)).not.toContain('time');

		// Validation 1: reversed dates
		detailModal.setStartDate('2026-12-20');
		detailModal.setEndDate('2026-12-01');
		const reversedStrings = collectDomStrings(detailModal.modalEl);
		noChinese(reversedStrings);
		expect(reversedStrings.join('\n')).toContain('End date is before start date');

		// Validation 2: > 12 months
		detailModal.setStartDate('2026-01-01');
		detailModal.setEndDate('2027-01-01');
		const tooLongStrings = collectDomStrings(detailModal.modalEl);
		noChinese(tooLongStrings);
		expect(tooLongStrings.join('\n')).toContain('Export up to 12 months');

		// Validation 3: no page types selected
		detailModal.setStartDate('2026-12-01');
		detailModal.setEndDate('2026-12-31');
		detailModal.setPageTypes(false, false);
		const noTypesStrings = collectDomStrings(detailModal.modalEl);
		noChinese(noTypesStrings);
		expect(noTypesStrings.join('\n')).toContain('Select at least one page type');

		// Validation 4: invalid date
		detailModal.setPageTypes(true, true);
		detailModal.setEndDate('invalid');
		const invalidDateStrings = collectDomStrings(detailModal.modalEl);
		noChinese(invalidDateStrings);
		expect(invalidDateStrings.join('\n')).toContain('Select valid dates');
		detailModal.close();
		expect(unmountSpy).toHaveBeenCalledTimes(2);

		// Validation 5: empty project & runtime TOO_TALL_FOR_PNG + Exporting… state
		const emptyProjModal = new ExportModal(f.plugin, { scope: { kind: 'project', projectPath: '' } });
		emptyProjModal.open();
		const emptyProjStrings = collectDomStrings(emptyProjModal.modalEl);
		noChinese(emptyProjStrings);
		expect(emptyProjStrings.join('\n')).toContain('Select a project');

		emptyProjModal.selectContent('project-overview');
		let releaseExport!: () => void;
		const runSpy = vi.spyOn(f.plugin.exporter, 'run').mockImplementationOnce(
			() => new Promise<never>((_, reject) => {
				releaseExport = () => reject(new ExportError('TOO_TALL_FOR_PNG'));
			}),
		);
		const pendingSubmit = emptyProjModal.submit();
		const exportingStrings = collectDomStrings(emptyProjModal.modalEl);
		noChinese(exportingStrings);
		expect(exportingStrings.join('\n')).toContain('Exporting…');
		releaseExport();
		await pendingSubmit;
		expect(runSpy).toHaveBeenCalledOnce();
		const tallStrings = collectDomStrings(emptyProjModal.modalEl);
		noChinese(tallStrings);
		expect(tallStrings.join('\n')).toContain('Too long for an image. Choose PDF.');
		emptyProjModal.close();

		// Navigated to a non-current week/month/year in English: uses English weekTitle, yearMonth & plain year with 0 Chinese
		const pastModal = new ExportModal(f.plugin, { mode: 'year', date: '2025-11-15', weekStart: 1 });
		pastModal.open();
		const pastStrings = collectDomStrings(pastModal.modalEl);
		noChinese(pastStrings);
		expect(pastStrings.join('\n')).toContain('Nov 10 – 16, 2025');
		expect(pastStrings.join('\n')).toContain('November 2025');
		expect(pastStrings.join('\n')).toContain('2025');
		pastModal.close();

		// Verify every EXPORT_VALIDATION constant translates cleanly without Chinese
		for (const key of Object.values(EXPORT_VALIDATION)) noChinese(t(key));

		// 2. ExportStage across all 6 read-only views (week grid, week timeline, month, year, project overview, project detail + empty fallback)
		const stagePages = [
			{ kind: 'week' as const, date: '2026-11-30', startDate: '2026-11-30', endDate: '2026-12-06', weekStyle: 'grid' as const },
			{ kind: 'week' as const, date: '2026-11-30', startDate: '2026-11-30', endDate: '2026-12-06', weekStyle: 'timeline' as const },
			{ kind: 'month' as const, date: '2026-12-01', startDate: '2026-12-01', endDate: '2026-12-31' },
			{ kind: 'year' as const, date: '2026-01-01', startDate: '2026-01-01', endDate: '2026-12-31' },
			{ kind: 'project' as const, projectOverview: true },
			{ kind: 'project' as const, projectOverview: false, projectPath: 'Projects/Launch.md' },
			{ kind: 'project' as const, projectOverview: false, projectPath: 'Projects/Missing.md' },
		];
		for (const page of stagePages) {
			const stageHtml = clean(render(ExportStage, {
				props: {
					plugin: f.plugin,
					page,
					readonly: true,
					initialWeekly: { expectedWeeklyPath: '', weeklyNoteExists: true, focusEntries: sectionEntries('## Focus\nShip v1.1 export\n- [x] Export reviewed', 'Focus') },
					initialGoals: sectionEntries('## Goals\nLaunch\n- [x] Goal reviewed', 'Goals'),
					initialNotes: Array.from({ length: 12 }, (_, m) => ({
						month: m + 1,
						path: `Monthly/2026-${String(m + 1).padStart(2, '0')}.md`,
						exists: m === 11,
						sentence: m === 11 ? 'Shipped the annual poster.' : '',
					})),
				},
			}).body);
			noChinese(stageHtml);
			expect(stageHtml).not.toContain('lp-focus-del');
			expect(stageHtml).not.toMatch(/<input\b[^>]*?\btype\s*=\s*['"](?:date|time)['"]/i);
		}
	});

	it('runs all 12 tour steps & sandbox views in English with 0 Chinese leaks even when vault contains Chinese notes, habits, projects and preset categories', async () => {
		expect(TOUR_STEPS).toHaveLength(12);
		for (const step of TOUR_STEPS) {
			for (const touch of [false, true]) {
				const copy = stepCopy(step, touch);
				noChinese([t(copy.title), copy.groups.map((g) => [g.heading && t(g.heading), ...g.items.map((text) => t(text))]), step.compose && t(step.compose.text)]);
			}
		}
		noChinese([t(TOUR_WELCOME.title), t(TOUR_WELCOME.body), t(TOUR_DONE.title), TOUR_DONE.groups.map((g) => g.items.map((text) => t(text)))]);

		const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
		const tourCallbacks: TourCallbacks = {
			onStart: vi.fn(), onDismiss: vi.fn(), onNext: vi.fn(), onPrev: vi.fn(),
			onSkip: vi.fn(), onDone: vi.fn(), onPopoverResize: vi.fn(),
		};
		const baseTourState: TourRenderState = {
			phase: 'welcome', stepIndex: 0, totalSteps: TOUR_STEPS.length,
			title: t(TOUR_WELCOME.title), body: t(TOUR_WELCOME.body), groups: [],
			holeRect: { x: 10, y: 10, width: 200, height: 100 },
			holeRects: [{ x: 10, y: 10, width: 200, height: 100 }],
			holePath: 'M0,0H800V600H0Z',
			popoverPos: { x: 20, y: 120, width: 300, height: 180, side: 'bottom' },
			demo: 'none', spots: [], spotMode: 'none', spotActive: -1,
			isMobile: false, targetDoc: {} as Document, transitioning: false,
		};
		noChinese(clean(render(TourOverlay, { props: { initialState: baseTourState, callbacks: tourCallbacks } }).body));
		TOUR_STEPS.forEach((step, idx) => {
			const copy = stepCopy(step, false);
			const stepState: TourRenderState = {
				...baseTourState,
				phase: 'step',
				stepIndex: idx,
				title: t(copy.title),
				body: '',
				groups: copy.groups.map((g) => ({ ...(g.heading ? { heading: t(g.heading) } : {}), items: g.items.map((x) => t(x)) })),
				demo: step.demo,
				demoLabels: step.demo === 'none' ? undefined : {
					spanExample: t('杭州出差'),
					untimedTask: t('整理本周计划'),
					timedBlock: t('14:00 写方案'),
					draggedHint: t('拖进钟点区，变成带时间的待办'),
				},
			};
			noChinese(clean(render(TourOverlay, { props: { initialState: stepState, callbacks: tourCallbacks } }).body));
		});
		const doneTourState: TourRenderState = {
			...baseTourState,
			phase: 'done',
			title: t(TOUR_DONE.title),
			body: '',
			groups: TOUR_DONE.groups.map((g) => ({ ...(g.heading ? { heading: t(g.heading) } : {}), items: g.items.map((x) => t(x)) })),
		};
		noChinese(clean(render(TourOverlay, { props: { initialState: doneTourState, callbacks: tourCallbacks } }).body));

		// Populate a Chinese vault (Chinese categories, Chinese habits, Chinese due project, Chinese monthly goals) and enter tour sandbox in English mode
		const h = vaultHarness();
		const settings = initialSettings('zh', false);
		settings.folderLayout = 'flat';
		h.add('习惯/运动30分钟.md', '---\n频率: 每天\n开始: 2026-11-01\n显示在侧栏: true\n---\n');
		h.add('项目/青柚咖啡品牌升级.md', `---\ntype: 项目\n状态: 进行中\n截止: ${TODAY}\n---\n## 里程碑\n- [ ] 定稿 📅 ${TODAY}\n`);
		h.add('月记/2026-12.md', '## 本月目标\n- 完成品牌升级\n');
		h.add('周记/2026-W49.md', '## 本周重点\n真实中文周重点\n');
		h.add('归档/2026年第49周.md', '错位中文周记\n');
		const index = new TaskIndex(h.app, () => settings);
		const projects = new Projects(h.app);
		const actions = new Actions(h.app, index, () => settings, projects);
		await index.build();
		const plugin = {
			app: h.app, settings, index, projects, actions,
			showLunar: () => showLunarDates(settings.showLunar),
			onRefresh: () => () => {}, openProject: vi.fn(),
		} as unknown as LexDaysPlugin;

		for (const omit of [undefined, 'task', 'memo', 'summary', 'mood'] as const) {
			index.enterSandbox(demoNotes(TODAY, settings, t, omit));
			noChinese(clean(render(Today, { props: { plugin } }).body));
			for (const [mode, style] of [['week', 'grid'], ['week', 'timeline'], ['month', 'grid'], ['year', 'grid'], ['five', 'grid']] as const) {
				settings.weekStyle = style;
				const page = clean(render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: mode, onDate: vi.fn() } }).body);
				noChinese(page);
				if (mode === 'week') {
					expect(page).toContain('Finalize the proposal draft');
					expect(page).toContain('Hand off work before vacation');
				}
			}
		}
		index.leaveSandbox();
		noChinese(storageDefaults('en'));
	});
});

/** 地名数据表：城市词典与底图区名只用来按名字找坐标，不是界面文字。按变量名整表放行。 */
const GAZETTEER: Record<string, string[]> = {
	'domain/travel-geo.ts': ['RAW'],
	'domain/travel-basemap.ts': ['MAIN', 'BASEMAP'],
};

/** Exact deferred-copy UI containers translated via t() at render time. */
const DEFERRED: Record<string, string[]> = {
	'domain/exportPages.ts': ['EXPORT_VALIDATION'],
	'settings/tab.ts': ['TABS'], 'settings/colors.ts': ['PALETTES'],
	'views/TodayView.ts': ['BLOCKS'], 'views/shared.ts': ['items'],
	'views/planner/Planner.svelte': ['SEGS', 'WEEK_STYLES'],
	'views/planner/Projects.svelte': ['METRICS'],
	'views/planner/ProjectDetail.svelte': ['KINDS', 'GRAINS', 'METRICS'],
	'views/MediaView.svelte': ['MEDIA_LABELS'],
	'views/media/Detail.svelte': ['KIND_LABELS', 'START_LABELS', 'FINISH_LABELS', 'START_ON', 'FINISH_ON'],
	'tour/steps.ts': ['UNTIMED', 'RESIZE', 'TODAY_CELL', 'SPAN_USE', 'DEMO_MEMO', 'DEMO_MOOD_MEMO', 'DEMO_TASK', 'DEMO_SUMMARY', 'TOUR_STEPS', 'TOUR_WELCOME', 'TOUR_DONE'],
};

// Explicit, file-locked Markdown / frontmatter / lunar parser compatibility whitelist.
// Zero UI files (views, settings/groups.ts, settings/tab.ts, stores, tour) are allowed here.
const COMPAT_CJK: Record<string, readonly string[]> = {
	'domain/category.ts': ['期间/'],
	'domain/stickers.ts': ['/^(照片|Photos)$/i'], // Existing Markdown headings in both languages.
	'domain/colors.ts': ['红', '橙', '黄', '绿', '青', '蓝', '紫', '灰'],
	'domain/dates.ts': [
		'初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
		'十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
		'廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
	],
	'domain/habit.ts': [
		'习惯', '工作日', '频率', '开始', '结束', '显示在侧栏',
		// #188 频率写进习惯笔记的原值：每天、每周N次、每N天。
		'每天', '每周', '次', '每', '天', '/^每周(\\d+)次$/', '/^每(\\d+)天$/',
	],
	// 二十四节气只在开启农历时显示，与 dates.ts 的农历日名同类。
	'domain/yearbook.ts': [
		'小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
		'小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至',
	],
	'domain/mood.ts': [
		'很差', '不太好', '一般', '不错', '很好',
		'开心', '高兴', '愉快', '快乐', '幸福', '满足',
		'平静', '松弛', '惬意', '舒服', '安静', '放松',
		'还行', '普通',
		'充实', '干劲', '专注', '成就感', '开心推进', '兴奋',
		'期待', '心动', '浪漫', '小确幸', '甜',
		'疲惫', '累', '困', '放空', '疲倦',
		'难过', '低落', '失落', '委屈', '伤心', '不开心', '不高兴',
		'烦躁', '郁闷', '焦虑', '压力', '生气', '烦',
	],
	'domain/note.ts': ['## 快速笔记', '## 日程', '## 待办', '## 五年日记'],
	'domain/project.ts': [
		'项目', '暂停', '已交付', '已完成', '完成', '归档', '进行中',
		'状态', '截止', '截止日期', '开始', '里程碑', '## 里程碑',
		'定位', '目标', '终点', '愿景',
		'type: 项目', '状态: 进行中', '截止:',
		'/(^|\\/)[^/]*(模板|template)[^/]*\\//i', '/模板|template/i',
	],
	'domain/properties.ts': [
		'习惯', '频率', '开始', '结束', '显示在侧栏', '心情', '状态', '截止', '项目', '工作日', '每天',
		'每周', '次', '每', '天', '/^每周\\s*(\\d+)\\s*次$/', '/^每\\s*(\\d+)\\s*天$/', '/^每周(\\d+)次$/', '/^每(\\d+)天$/',
	],
	'domain/share.ts': ['其他'],
	'domain/task.ts': ['(来源', '（来源', '/[（(]来源[:：][^)）]*[)）]/'],
	'domain/timeline.ts': ['/：/g'],
	'data/actions.ts': ['心情', '习惯', '频率', '开始', '结束', '显示在侧栏'],
	'data/dailyNotes.ts': ['YYYY年MM月', 'YYYY年', 'MM月'],
	'data/habits.ts': ['频率', '开始', '结束', '显示在侧栏', '习惯'],
	'data/index.ts': ['心情', '习惯'],
	'data/projects.ts': ['/主页$/'],
	'domain/travel-geo.ts': ['/[市县区]$/'], // 地名后缀，查城市坐标时去掉。
	// #189 书影音笔记的属性名、类别和状态写法（含豆瓣、微信读书、Web Clipper 的常见写法），只用于识别笔记。
	'domain/media.ts': [
		'书影音', '书', '书籍', '图书', '读书', '影视', '电影', '剧集', '电视剧', '纪录片', '动画', '番剧', '音乐', '专辑', '单曲', '播客', '想读', '想看', '想听', '待读', '待看', '待听', '未读', '未看', '未听', '在读', '在看', '在听', '正在读', '正在看', '正在听', '阅读中', '读到', '读过', '看过', '听过', '读完', '看完', '听完', '已读', '已看', '已听', '完成', '已完成', '/(\\d{4})\\s*[-/.年]\\s*(\\d{1,2})\\s*[-/.月]\\s*(\\d{1,2})/', '标题', '书名', '片名', '名称', '作者', '导演', '音乐人', '歌手', '艺术家', '主播', '创作者', '节目', '封面', '海报', '状态', '阅读状态', '评分', '我的评分', '星级', '开始', '开始日期', '开始阅读', '开始时间', '完成日期', '标记日期', '短评', '书评', '影评', '乐评', '感想', '划线', '摘录', '书摘', '简介', '内容简介', '链接', '来源', '类型', '类别', '别名', '读', '看', '听', '想', '在', '过',
		'年份', '出版年', '上映日期', '发行时间',
	],
	// #189 剪藏模板：豆瓣、小宇宙等中文站点的模板内容，导出给 Web Clipper 使用。
	'domain/media-clipper.ts': [
		'## 划线', '## 记录', '豆瓣读书', '书', '想读', '作者', '评分', '豆瓣电影', '影视', '想看', '导演', '上映', '豆瓣音乐', '音乐', '想听', '音乐人', '小宇宙单集', '主播', '书影音', '封面', '状态', '开始日期', '完成日期', '短评', '简介',
	],
	// #226 旅行笔记的属性键、按天小标题与日期段写法（跟随笔记语言）。
	'domain/travel.ts': [
		'开始', '结束', '地点', '城市', '坐标', '封面', '期间', '颜色', '年', '月', '日',
		'/^(?:第\\s*(\\d+)\\s*天|day\\s*(\\d+))\\s*[·・.,，:：\\-—]?\\s*/i', '/^(?:(\\d{4})年)?(\\d{1,2})月(\\d{1,2})日/',
	],
	'settings/defaults.ts': ['## 今日会议概要'],
};

function walkSrc(dir = 'src'): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walkSrc(path.join(dir, e.name)) : [path.join(dir, e.name).replaceAll('\\', '/')],
	);
}

// Gate A: Zero tolerance for native OS-locale inputs (date, time, datetime-local, month, week), showPicker, and un-localed toLocale*/Intl APIs across src/
function scanNativeDateAndLocaleApis(file: string, source: string): string[] {
	const hits: string[] = [];
	const isSvelte = file.endsWith('.svelte');
	const scripts = isSvelte
		? [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!)
		: [source];

	const NATIVE_TYPES = /^(?:date|time|datetime-local|month|week)$/;
	const strVal = (node: ts.Node | undefined): string | undefined =>
		node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;

	for (const code of scripts) {
		const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
		function visit(node: ts.Node) {
			if (ts.isJSDoc(node)) return;
			if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
				const rhs = strVal(node.right);
				const isTypeProp = (ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'type')
					|| (ts.isElementAccessExpression(node.left) && strVal(node.left.argumentExpression) === 'type');
				if (isTypeProp && rhs && NATIVE_TYPES.test(rhs)) hits.push(`${file}: native date/time input`);
			}
			if (ts.isPropertyAssignment(node)) {
				const propName = ts.isIdentifier(node.name) ? node.name.text : strVal(node.name);
				const rhs = strVal(node.initializer);
				// Web Clipper 模板的属性类型字段（domain/media-clipper.ts）不是输入框。
				if (propName === 'type' && rhs && NATIVE_TYPES.test(rhs) && file !== 'domain/media-clipper.ts') hits.push(`${file}: native date/time input`);
			}
			if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
				const method = ts.isPropertyAccessExpression(node.expression)
					? node.expression.name.text
					: ts.isIdentifier(node.expression) ? node.expression.text : '';
				const arg0 = strVal(node.arguments?.[0]);
				const arg1 = strVal(node.arguments?.[1]);
				// 例外只有两处：农历显示；外部日历的时区换算（domain/ics.ts，固定 en-US 取数字，不显示给用户）
				if (method === 'DateTimeFormat' && !(file === 'domain/dates.ts' && arg0 === 'zh-CN-u-ca-chinese')
					&& !(file === 'domain/ics.ts' && arg0 === 'en-US')) {
					hits.push(`${file}: DateTimeFormat outside explicit Chinese lunar calendar`);
				}
				if (method === 'setType' && arg0 && NATIVE_TYPES.test(arg0)) hits.push(`${file}: setType(date/time)`);
				if ((method === 'setAttribute' || method === 'setAttr') && arg0 === 'type' && arg1 && NATIVE_TYPES.test(arg1)) {
					hits.push(`${file}: setAttribute('type', date/time)`);
				}
			}
			if (ts.isIdentifier(node)) {
				if (node.text === 'showPicker') hits.push(`${file}: showPicker`);
				if (/^(?:toLocaleDateString|toLocaleTimeString|toLocaleString|RelativeTimeFormat)$/.test(node.text)) {
					hits.push(`${file}: OS-locale formatting API`);
				}
			}
			ts.forEachChild(node, visit);
		}
		visit(tree);
	}

	if (isSvelte) {
		const markup = source
			.replace(/<script[^>]*>[\s\S]*?<\/script>/g, '')
			.replace(/<!--[\s\S]*?-->/g, '');
		if (/\btype\s*=\s*(?:['"](?:date|time|datetime-local|month|week)['"]|\{\s*['"`](?:date|time|datetime-local|month|week)['"`]\s*\})/.test(markup)) {
			hits.push(`${file} markup: native date/time input`);
		}
	}
	return hits;
}

// Gate B: Comment-stripped exhaustive CJK literal & template scanner across all src/**/*.{ts,svelte}
function scanSourceCjk(file: string, source: string): string[] {
	const hits: string[] = [];
	const isSvelte = file.endsWith('.svelte');
	const scripts = isSvelte
		? [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!)
		: [source];

	for (const script of scripts) {
		const tree = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, true);
		function visit(node: ts.Node) {
			const isText = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
				|| ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);
			const isRegex = ts.isRegularExpressionLiteral(node);
			if (isText || isRegex) {
				const value = node.text;
				if (CJK.test(value)) {
					const compatAllowed = COMPAT_CJK[file]?.includes(value) ?? false;
					let uiTranslated = false, gazetteer = false;
					for (let parent = node.parent; parent; parent = parent.parent) {
						if (ts.isCallExpression(parent)) {
							const callee = parent.expression.getText(tree);
							if (parent.arguments[0] === node && ['t', 'tr', 'this.host.translate', 'this.addLocalizedCommand'].includes(callee)) {
								uiTranslated = true;
							}
							if (file === 'tour/demo.ts' && ((callee === 'task' && parent.arguments[1] === node) || (callee === 'schedule' && parent.arguments[3] === node))) {
								uiTranslated = true;
							}
						}
						if (ts.isVariableDeclaration(parent) && DEFERRED[file]?.includes(parent.name.getText(tree))) {
							uiTranslated = true;
						}
						if (ts.isVariableDeclaration(parent) && GAZETTEER[file]?.includes(parent.name.getText(tree))) {
							gazetteer = true;
						}
					}
					const hasValidEn = value in translations.en && !CJK.test(translations.en[value]!);
					if (!compatAllowed && !gazetteer && (!uiTranslated || !hasValidEn)) {
						hits.push(`${file}: ${value}`);
					}
				}
			}
			ts.forEachChild(node, visit);
		}
		visit(tree);
		if (!/^(?:domain|data)\//.test(file) && file !== 'views/Word.svelte' && /(?:getLang\(\)|\blang)\s*[!=]==?\s*['"](?:zh|en)['"]\s*\?/.test(script)) {
			hits.push(`${file}: language conditional`);
		}
	}

	if (isSvelte) {
		const html = parse(source).html;
		function template(node: any, ancestors: any[] = []) {
			if (!node || typeof node !== 'object') return;
			if (node.type === 'Comment') return;
			const value = node.type === 'Text' ? node.data : node.type === 'Literal' ? node.value : node.type === 'TemplateElement' ? node.value.raw : undefined;
			if (typeof value === 'string' && CJK.test(value)) {
				const translated = ancestors.some((p) => p.type === 'CallExpression' && p.callee?.name === 't');
				const hasValidEn = value in translations.en && !CJK.test(translations.en[value]!);
				if (!translated || !hasValidEn) hits.push(`${file} template: ${value}`);
			}
			for (const [key, child] of Object.entries(node)) if (key !== 'parent') {
				if (Array.isArray(child)) child.forEach((c) => template(c, [...ancestors, node]));
				else if (child && typeof child === 'object') template(child, [...ancestors, node]);
			}
		}
		template(html);
	}
	return hits;
}

describe('Gate A: Native OS-locale input & formatting API zero-tolerance guard', () => {
	it('finds zero native date/time/month/week inputs, showPicker, or OS-locale formatting APIs across src/', { timeout: 20_000 }, () => {
		const files = walkSrc('src').filter((f) => /\.(?:ts|svelte)$/.test(f));
		const hits = files.flatMap((file) => scanNativeDateAndLocaleApis(path.relative('src', file).replaceAll('\\', '/'), readFileSync(file, 'utf8')));
		expect(hits).toEqual([]);
	});

	it('catches every native date/time input and OS-locale API pattern while ignoring comments', () => {
		expect(scanNativeDateAndLocaleApis('views/Test.svelte', '<input type="date" />')).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.svelte', '<input type="time" />')).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.svelte', "<input type='datetime-local'>")).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.ts', "tx.inputEl.type = 'date';")).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.ts', "tx.inputEl.type = 'time';")).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.ts', "tx.setType('date');")).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.ts', 'el.showPicker();')).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.ts', 'new Date().toLocaleDateString();')).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.ts', 'new Intl.DateTimeFormat();')).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('domain/dates.ts', 'new Intl.DateTimeFormat();')).not.toEqual([]);
		expect(scanNativeDateAndLocaleApis('domain/dates.ts', "new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' });")).toEqual([]);
		expect(scanNativeDateAndLocaleApis('views/Test.svelte', '<!-- <input type="date"><input type="time"> --><script>/** <input type="time"> */\n// tx.inputEl.type = "time"</script><button type="button">OK</button>')).toEqual([]);
	});
});

describe('Gate B: Exhaustive comment-stripped CJK literal guard across src/**/*.{ts,svelte}', () => {
	it('verifies every non-comment CJK literal in src/ (excluding src/i18n.ts) is translated via t() or locked in COMPAT_CJK', { timeout: 20_000 }, () => {
		const files = walkSrc('src')
			.filter((f) => /\.(?:ts|svelte)$/.test(f) && f !== 'src/i18n.ts');
		const hits = files.flatMap((file) => scanSourceCjk(path.relative('src', file).replaceAll('\\', '/'), readFileSync(file, 'utf8')));
		expect(hits).toEqual([]);
		for (const key of Object.keys(COMPAT_CJK)) {
			expect(key).toMatch(/^(?:domain\/|data\/|settings\/defaults\.ts$)/);
		}
	});

	it('detects bare Chinese in setPlaceholder, attributes, Notices, templates, untranslated keys and language ternaries', () => {
		expect(scanSourceCjk('views/Test.ts', "const label = '保存';")).not.toEqual([]);
		expect(scanSourceCjk('views/HabitModal.ts', "tx.setPlaceholder('运动30分钟');")).not.toEqual([]);
		expect(scanSourceCjk('views/Test.ts', "new Notice('已保存');")).not.toEqual([]);
		expect(scanSourceCjk('settings/Test.ts', "const item = { placeholder: '习惯' };")).not.toEqual([]);
		expect(scanSourceCjk('views/Test.svelte', '<input placeholder="运动30分钟" aria-label="名称" title="保存" />')).toHaveLength(3);
		expect(scanSourceCjk('views/Test.svelte', '<button title="保存">今天</button>')).toHaveLength(2);
		expect(scanSourceCjk('views/Test.svelte', '<p>{t("未收录的中文")}</p>')).not.toEqual([]);
		expect(scanSourceCjk('views/Test.ts', "const label = lang === 'zh' ? 'Today' : 'Today';")).not.toEqual([]);
		expect(scanSourceCjk('views/Test.svelte', '<!-- 中文注释 --><p>{t("今天")}</p>')).toEqual([]);
	});
});
