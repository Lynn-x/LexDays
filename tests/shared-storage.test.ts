import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest } from 'obsidian';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/views/TodayView', () => ({ TODAY_VIEW: 'today', TodayView: class {} }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: {} }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { listHabits } from '../src/data/habits';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { LexDaysSettingTab } from '../src/settings/tab';
import { getLanguage, Plugin, vaultHarness } from './support/obsidian';
import { storageGroups } from '../src/settings/groups';
import { initialSettings, migrateSettings } from '../src/settings/defaults';
import { todayYmd } from '../src/domain/dates';
import { setLang, type Lang } from '../src/i18n';
import { weekModel } from '../src/stores/week';
import { monthModel } from '../src/stores/month';
import { yearModel } from '../src/stores/year';

async function setup(lang: Lang = 'en') {
	getLanguage.mockReturnValue(lang);
	setLang(lang);
	const h = vaultHarness();
	const plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
	await plugin.loadSettings();
	plugin.index = new TaskIndex(h.app, () => plugin.settings);
	const actions = new Actions(h.app, plugin.index, () => plugin.settings);
	const tab = new LexDaysSettingTab(h.app, plugin);
	return { ...h, plugin, index: plugin.index, actions, tab };
}

const habit = (name: string) => ({ name, frequency: 'daily', start: '2026-12-01', end: '', sidebar: true });
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('activeDocument', {}); });

describe('总文件夹', () => {
	it.each(['zh', 'en'] as const)('%s 默认保持原布局；设置只在选中总文件夹后显示，示例等于实际新建位置', async lang => {
		const h = await setup(lang);
		type Row = { name: string; desc?: string; visible?: () => boolean; control?: { key: string; validate?: (v: string) => unknown; options?: Record<string, string> } };
		const row = (key: string) => (storageGroups(h.app, () => h.plugin.settings) as unknown as { items: Row[] }[]).flatMap(g => g.items).find(r => r.control?.key === key)!;
		expect(initialSettings(lang, true).folderLayout).toBe('nested');
		expect(migrateSettings({ version: 12, folderLayout: 'flat', habitFolder: 'Custom' }, lang)).toMatchObject({ folderLayout: 'flat', habitFolder: 'Custom', habitsInSharedFolder: false });
		expect(row('sharedFolder').visible?.()).toBe(false);
		expect(row('habitsInSharedFolder').visible?.()).toBe(false);
		expect(row('folderLayout').control?.options?.shared).toBe(lang === 'en' ? 'Month → week → day, in one parent folder' : '按月→周→日，放进一个总文件夹');
		await h.tab.setControlValue('folderLayout', 'shared');
		await h.tab.setControlValue('sharedFolder', 'Personal/Planner');
		expect(row('dailyFolder').visible?.()).toBe(false);
		expect(row('sharedFolder').visible?.()).toBe(true);
		expect(row('sharedFolder').name).toBe(lang === 'en' ? 'Parent folder' : '总文件夹');
		expect(row('sharedFolder').desc).toContain(h.index.dailyWritePath(todayYmd()));
		expect(row('habitsInSharedFolder').visible?.()).toBe(true);
		expect(row('habitsInSharedFolder').desc).toContain(`Personal/Planner/${lang === 'en' ? 'Habits' : '习惯'}`);
		for (const invalid of ['', '/', '../Outside', 'Z:\\Outside']) {
			expect(row('sharedFolder').control?.validate?.(invalid)).toBeTruthy();
			await h.tab.setControlValue('sharedFolder', invalid);
		}
		expect(h.plugin.settings.sharedFolder).toBe('Personal/Planner');
		expect(h.contents.size).toBe(0);
		expect(h.app.vault.getAbstractFileByPath('Personal')).toBeNull();
	});

	it('excludes the active shared habit folder by default and respects an edited inbox list after reload', async () => {
		const h = await setup('zh');
		h.add('手账/习惯/阅读.md', '- [ ] 阅读');
		h.add('手账/会议.md', '- [ ] 跟进');
		const inbox = () => h.index.inbox({ since: '', exclude: h.plugin.settings.inboxExclude, hidden: [] }).items.map(task => task.path);
		await h.tab.setControlValue('folderLayout', 'shared');
		await h.tab.setControlValue('sharedFolder', '手账');
		expect(inbox()).toContain('手账/习惯/阅读.md');
		await h.tab.setControlValue('habitsInSharedFolder', true);
		expect(h.plugin.settings.inboxExclude).toContain('习惯');
		expect(inbox()).toEqual(['手账/会议.md']);
		// Previously the plugin also persisted its generated list, without recording its origin.
		const saved = (h.plugin as unknown as Plugin).data!;
		delete saved.inboxExcludeCustomized;
		saved.inboxExclude = ['习惯'];
		await h.plugin.loadSettings();
		expect(inbox()).toEqual(['手账/会议.md']);
		await h.tab.setControlValue('habitsInSharedFolder', false);
		expect(inbox()).toContain('手账/习惯/阅读.md');
		await h.tab.setControlValue('inboxExclude', '');
		await h.tab.setControlValue('habitsInSharedFolder', true);
		await h.plugin.loadSettings();
		expect(h.plugin.settings.inboxExclude).toEqual([]);
		expect(inbox()).toContain('手账/习惯/阅读.md');
	});

	it('keeps the original files editable across folder changes, disabling, and reloading', async () => {
		const h = await setup();
		const { plugin, tab, actions, index } = h;
		await tab.setControlValue('folderLayout', 'flat');
		await tab.setControlValue('dailyFolder', 'Old/Daily');
		await tab.setControlValue('habitFolder', 'Old/Routines');
		await tab.setControlValue('monthlyFolder', 'Old/Reviews');
		const legacy = h.add('Old/Daily/2026/2026-12/2026-12-09.md', '## Summary\nOriginal');
		const monthly = h.add('Old/Reviews/2026-12.md', '## Goals\n- Original');
		await actions.createHabit(habit('Walk'));
		const oldContents = new Map(h.contents);
		await tab.setControlValue('folderLayout', 'shared');
		expect(h.contents).toEqual(oldContents);
		expect(index.dailyPath('2026-12-09')).toBe(legacy.path);
		expect(index.dayInfo('2026-12-09')?.ownSummary).toBe('Original');
		await actions.setSummary('2026-12-09', 'Edited');
		expect(h.contents.get(legacy.path)).toContain('Edited');
		await actions.openMonthly('2026-12-09');
		expect(h.openFile).toHaveBeenLastCalledWith(monthly);
		await actions.createHabit(habit('Read'));
		expect(h.contents.has('Old/Routines/Read.md')).toBe(true);
		await tab.setControlValue('habitsInSharedFolder', true);
		await actions.createHabit(habit('Swim'));
		await actions.createHabit(habit('Walk'));
		expect([...h.contents.keys()].filter(p => p.endsWith('/Walk.md'))).toEqual(['Old/Routines/Walk.md']);
		const sharedDay = 'LexDays/2026-12/2026-W50/2026-12-12.md';
		await actions.addTask('2026-12-12', 'New task');
		expect(index.dailyPath('2026-12-12')).toBe(sharedDay);
		await actions.openWeekly('2026-12-12');
		await actions.openMonthly('2027-01-10');
		const weekly = 'LexDays/2026-12/2026-W50/2026-W50.md';
		expect(h.contents.has(weekly)).toBe(true);
		expect(h.contents.has('LexDays/2027-01/2027-01.md')).toBe(true);
		await tab.setControlValue('sharedFolder', 'Second');
		await actions.createHabit(habit('Cycle'));
		await actions.addTask('2026-12-13', 'Sunday');
		const secondDay = 'Second/2026-12/2026-W50/2026-12-13.md';
		expect(index.dailyPath('2026-12-13')).toBe(secondDay);
		await tab.setControlValue('habitsInSharedFolder', false);
		await actions.createHabit(habit('Run'));
		await tab.setControlValue('folderLayout', 'flat');
		const beforeReload = new Map(h.contents);
		await plugin.onExternalSettingsChange();
		expect(h.contents).toEqual(beforeReload);
		expect(index.periodicPath('weekly', '2026-12-12')).toBe(weekly);
		expect(index.dailyPath('2026-12-12')).toBe(sharedDay);
		expect(index.dailyPath('2026-12-13')).toBe(secondDay);
		expect(index.dailyWritePath('2026-12-14')).toBe('Old/Daily/2026-12-14.md');
		expect(listHabits(h.app, plugin.settings).map(x => x.path).sort()).toEqual([
			'LexDays/Habits/Swim.md', 'Old/Routines/Read.md', 'Old/Routines/Run.md', 'Old/Routines/Walk.md', 'Second/Habits/Cycle.md',
		]);
		await actions.updateHabit('LexDays/Habits/Swim.md', { sidebar: false });
		expect(listHabits(h.app, plugin.settings).find(x => x.name === 'Swim')?.sidebar).toBe(false);
	});

	it('honors core naming and template, the ISO week at New Year, and custom month formats with a year folder', async () => {
		const h = await setup();
		h.core.enabled = true; h.core.instance = { options: { folder: '', format: 'YYYY/MM/DD', template: 'Templates/Day' } };
		h.add('Templates/Day.md', 'Template {{date}}');
		const old = h.add('2026/12/31.md', 'Old year');
		await h.tab.setControlValue('dailyMode', 'core');
		await h.tab.setControlValue('folderLayout', 'shared');
		const saved = (h.plugin as unknown as Plugin).data!;
		saved.monthFolderFormat = 'YYYY/YYYY-MM';
		await h.plugin.onExternalSettingsChange();
		await h.actions.addTask('2027-01-01', 'Friday');
		const path = 'LexDays/2026/2026-12/2026-W53/2027/01/01.md';
		expect(h.contents.get(path)).toContain('Template 2027-01-01');
		expect(h.index.dailyPath('2027-01-01')).toBe(path);
		expect(h.index.dailyPath('2026-12-31')).toBe(old.path);
		expect(h.index.periodicPath('monthly', '2027-01-01')).toBe('LexDays/2027/2027-01/2027-01.md');
	});

	it('uses the selected copy for duplicate dates and habit names while preserving check-ins in both layouts', async () => {
		const h = await setup('zh');
		const oldDay = h.add('日记/2026-12-12.md', '---\n习惯: ["跑步"]\n---\n## 今日总结\n旧总结');
		const newDay = h.add('LexDays/2026年12月/2026-W50/2026-12-12.md', '---\n习惯: ["跑步"]\n---\n## 今日总结\n新总结');
		const oldHabit = h.add('习惯/跑步.md', '---\n频率: 每天\n---');
		const newHabit = h.add('LexDays/习惯/跑步.md', '---\n频率: 每天\n---');
		const untouched = new Map(h.contents);
		await h.tab.setControlValue('folderLayout', 'shared');
		h.plugin.projects = new Projects(h.app);
		expect(yearModel(h.plugin, '2026-12-12').habits.map(x => x.path)).toEqual([oldHabit.path]);
		await h.tab.setControlValue('habitsInSharedFolder', true);
		expect(h.index.dailyPath('2026-12-12')).toBe(newDay.path);
		expect(h.index.dayInfo('2026-12-12')?.ownSummary).toBe('新总结');
		for (const model of [weekModel(h.plugin, '2026-12-12'), monthModel(h.plugin, '2026-12-12'), yearModel(h.plugin, '2026-12-12')]) {
			expect(model.habits.map(x => x.path)).toEqual([newHabit.path]);
		}
		await h.tab.setControlValue('folderLayout', 'flat');
		expect(h.index.dailyPath('2026-12-12')).toBe(oldDay.path);
		expect(h.index.dayInfo('2026-12-12')).toMatchObject({ ownSummary: '旧总结', habits: ['跑步'] });
		expect(listHabits(h.app, h.plugin.settings).map(x => x.path)).toEqual([oldHabit.path]);
		expect(h.contents).toEqual(untouched);
	});

	it('reads files synced after switching away, without treating partial folder names as previous choices', async () => {
		const h = await setup();
		await h.tab.setControlValue('folderLayout', 'shared');
		await h.tab.setControlValue('habitsInSharedFolder', true);
		const input = new EventTarget();
		Object.assign(input, { tagName: 'INPUT' });
		const doc = { activeElement: input as EventTarget | null };
		Object.assign(h.tab, { containerEl: { ownerDocument: doc, contains: (el: EventTarget) => el === input } });
		await h.tab.setControlValue('sharedFolder', 'P');
		await h.tab.setControlValue('sharedFolder', 'Planner');
		doc.activeElement = null;
		input.dispatchEvent(new Event('blur'));
		await h.tab.setControlValue('folderLayout', 'flat');
		await h.plugin.onExternalSettingsChange();
		expect(h.plugin.settings.previousSharedFolders).toEqual(['Planner', 'LexDays']);
		expect(h.plugin.settings.previousHabitFolders).toEqual(['Planner/Habits', 'LexDays/Habits']);
		const file = h.add('Planner/2026-12/2026-W50/2026-12-12.md', '## Summary\nSynced');
		h.add('LexDays/Habits/Draw.md', '---\nfrequency: daily\n---');
		await h.index.onCreated(file as never);
		expect(h.index.dailyPath('2026-12-12')).toBe(file.path);
		expect(listHabits(h.app, h.plugin.settings).map(x => x.name)).toEqual(['Draw']);
	});
});
