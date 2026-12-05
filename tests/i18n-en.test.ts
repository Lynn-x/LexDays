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
import { projectDetail } from '../src/stores/projects';
import { demoNotes } from '../src/tour/demo';
import { stepCopy, TOUR_DONE, TOUR_STEPS, TOUR_WELCOME } from '../src/tour/steps';
import TourOverlay from '../src/tour/TourOverlay.svelte';
import type { TourCallbacks, TourRenderState } from '../src/tour/types';
import DatePicker from '../src/views/DatePicker.svelte';
import TimeInput from '../src/views/TimeInput.svelte';
import Today from '../src/views/today/Today.svelte';
import { TodayView } from '../src/views/TodayView';
import { HabitModal } from '../src/views/today/HabitModal';
import { QuickNoteModal } from '../src/views/today/QuickNoteModal';
import { categoryMenu, DateModal, dayMenu, habitMenu, memoMenu, rescheduleMenu, scheduleMenu, spanMenu, taskMenu } from '../src/views/shared';
import { NewProjectModal, ProjectPicker, ProjectSwitchModal } from '../src/views/project/ProjectPicker';
import { cancelPending, startPending } from '../src/views/range.svelte';
import PendingInput from '../src/views/planner/PendingInput.svelte';
import Planner from '../src/views/planner/Planner.svelte';
import ProjectDetail from '../src/views/planner/ProjectDetail.svelte';
import { getLanguage, Menu, MockElement, Plugin, Setting, setTooltip, vaultHarness } from './support/obsidian';

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;
const TODAY = '2026-12-05';
const noChinese = (value: unknown) => expect(JSON.stringify(value)).not.toMatch(CJK);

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
		const labels: string[] = [];
		const element = (): any => new Proxy({}, { get: (_target, key) => {
			if (key === 'ownerDocument') return { createDocumentFragment: element };
			if (key === 'classList') return { add: () => {}, toggle: () => {} };
			if (key === 'value') return '';
			if (key === 'createDiv' || key === 'createSpan' || key === 'createEl') return (...args: unknown[]) => { labels.push(JSON.stringify(args)); return element(); };
			return (...args: unknown[]) => { labels.push(JSON.stringify(args)); return element(); };
		}, set: (_target, _key, value) => { if (typeof value === 'string') labels.push(value); return true; } });
		const setting = {
			settingEl: element(), controlEl: element(),
			addText: (fn: (text: any) => void) => { const text = element(); text.inputEl = element(); fn(text); },
			addButton: (fn: (button: any) => void) => fn(element()),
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
		f.add('Habits/30m Run.md', '---\nfrequency: "每天"\nstart: "2026-11-16"\nshowInSidebar: true\n---\n');
		f.settings.habitFolder = 'Habits';

		// 1. Edit habit modal (with legacy Chinese '每天' frequency in frontmatter and empty End date)
		const editHabit = new HabitModal(f.plugin, {
			name: '30m Run',
			path: 'Habits/30m Run.md',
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
		expect(updateHabitSpy).toHaveBeenCalledWith('Habits/30m Run.md', {
			frequency: 'daily',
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
		noChinese(newStrings);
		newHabit.close();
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
		projModal.open();
		noChinese(collectDomStrings(projModal.modalEl));
		projModal.close();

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
		taskMenu(f.plugin, task, { x: 0, y: 0 }, { onEdit: vi.fn(), inbox: true });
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
		habitMenu(f.plugin, { name: '30m Run', path: 'Habits/30m Run.md' }, { x: 0, y: 0 });
		noChinese(Menu.latest.items.map((i) => i.title));
		dayMenu(f.plugin, TODAY, { x: 0, y: 0 }, { onAddTask: vi.fn(), onAddSchedule: vi.fn(), onAddSpan: vi.fn() });
		noChinese(Menu.latest.items.map((i) => i.title));
		scheduleMenu(f.plugin, sched, { x: 0, y: 0 }, { onEdit: vi.fn() });
		noChinese(Menu.latest.items.map((i) => i.title));
		spanMenu(f.plugin, 'Launch', TODAY, { x: 0, y: 0 }, { onRename: vi.fn() });
		noChinese(Menu.latest.items.map((i) => i.title));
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

	it('renders sidebar, grid, timeline, month, five years, project overview and project detail without Chinese', async () => {
		const f = await fixture();
		for (const model of [todayModel(f.plugin), weekModel(f.plugin, TODAY), monthModel(f.plugin, TODAY), fiveModel(f.plugin, TODAY)]) noChinese(model);
		const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
		noChinese(clean(render(Today, { props: { plugin: f.plugin } }).body));
		for (const mode of ['week', 'month', 'five', 'projects'] as const) {
			for (const style of mode === 'week' ? ['grid', 'timeline'] as const : ['grid'] as const) {
				f.settings.weekStyle = style;
				const html = clean(render(Planner, { props: { plugin: f.plugin, view: {} as never, initial: TODAY, initialMode: mode, onDate: vi.fn() } }).body);
				noChinese(html);
			}
		}
		const detail = projectDetail(f.plugin, 'Projects/Launch.md', TODAY)!;
		expect(detail).not.toBeNull();
		const html = clean(render(ProjectDetail, { props: { plugin: f.plugin, detail, today: TODAY } }).body);
		noChinese(html); expect(html).toContain('Dec 31'); expect(html).toContain('26 days left');
	});

	it('runs all 11 tour steps & sandbox views in English with 0 Chinese leaks even when vault contains Chinese notes, habits, projects and preset categories', async () => {
		expect(TOUR_STEPS).toHaveLength(11);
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
			for (const [mode, style] of [['week', 'grid'], ['week', 'timeline'], ['month', 'grid'], ['five', 'grid']] as const) {
				settings.weekStyle = style;
				noChinese(clean(render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: mode, onDate: vi.fn() } }).body));
			}
		}
		index.leaveSandbox();
		noChinese(storageDefaults('en'));
	});
});

/** Exact deferred-copy UI containers translated via t() at render time. */
const DEFERRED: Record<string, string[]> = {
	'settings/tab.ts': ['TABS'], 'settings/groups.ts': ['PALETTES'],
	'views/TodayView.ts': ['BLOCKS'], 'views/shared.ts': ['items'],
	'views/planner/Planner.svelte': ['SEGS', 'WEEK_STYLES'],
	'views/planner/Projects.svelte': ['METRICS'],
	'views/planner/ProjectDetail.svelte': ['KINDS', 'GRAINS', 'METRICS'],
	'tour/steps.ts': ['UNTIMED', 'RESIZE', 'TODAY_CELL', 'SPAN_USE', 'DEMO_MEMO', 'DEMO_MOOD_MEMO', 'DEMO_TASK', 'DEMO_SUMMARY', 'TOUR_STEPS', 'TOUR_WELCOME', 'TOUR_DONE'],
};

// Explicit, file-locked Markdown / frontmatter / lunar parser compatibility whitelist.
// Zero UI files (views, settings/groups.ts, settings/tab.ts, stores, tour) are allowed here.
const COMPAT_CJK: Record<string, readonly string[]> = {
	'domain/category.ts': ['期间/'],
	'domain/colors.ts': ['红', '橙', '黄', '绿', '青', '蓝', '紫', '灰'],
	'domain/dates.ts': [
		'初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
		'十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
		'廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
	],
	'domain/habit.ts': ['习惯', '工作日', '频率', '开始', '结束', '显示在侧栏'],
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
	'domain/properties.ts': ['习惯', '频率', '开始', '结束', '显示在侧栏', '心情', '状态', '截止', '项目', '工作日', '每天'],
	'domain/share.ts': ['其他'],
	'domain/task.ts': ['(来源', '（来源', '/[（(]来源[:：][^)）]*[)）]/'],
	'domain/timeline.ts': ['/：/g'],
	'data/actions.ts': ['心情', '习惯', '频率', '开始', '结束', '显示在侧栏'],
	'data/dailyNotes.ts': ['YYYY年MM月'],
	'data/habits.ts': ['频率', '开始', '结束', '显示在侧栏', '习惯'],
	'data/index.ts': ['心情', '习惯'],
	'data/projects.ts': ['/主页$/'],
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
				if (propName === 'type' && rhs && NATIVE_TYPES.test(rhs)) hits.push(`${file}: native date/time input`);
			}
			if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
				const method = ts.isPropertyAccessExpression(node.expression)
					? node.expression.name.text
					: ts.isIdentifier(node.expression) ? node.expression.text : '';
				const arg0 = strVal(node.arguments?.[0]);
				const arg1 = strVal(node.arguments?.[1]);
				if (method === 'DateTimeFormat' && !(file === 'domain/dates.ts' && arg0 === 'zh-CN-u-ca-chinese')) {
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
					let uiTranslated = false;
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
					}
					const hasValidEn = value in translations.en && !CJK.test(translations.en[value]!);
					if (!compatAllowed && (!uiTranslated || !hasValidEn)) {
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
	it('finds zero native date/time/month/week inputs, showPicker, or OS-locale formatting APIs across src/', () => {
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
	it('verifies every non-comment CJK literal in src/ (excluding src/i18n.ts) is translated via t() or locked in COMPAT_CJK', () => {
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
