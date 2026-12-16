// 视图共用：图标、触屏长按、打开笔记、各类右键菜单、改期/改时间弹窗、分类菜单。
import { type App, Menu, Modal, type PaneType, Setting, TFile, setIcon } from 'obsidian';
import { createSubscriber } from 'svelte/reactivity';
import { schedulePath, type Schedule } from '../domain/schedule';
import type { FileMemo, SectionEntry } from '../domain/note';
import { addDays, todayYmd, weekday } from '../domain/dates';
import { withUntil, type ScheduleScope } from '../domain/recurringSchedule';
import { parseRepeat, REPEATS } from '../domain/repeat';
import { normalizeTimeInput, stepTimeInput } from '../domain/timeline';
import { calendarSourceName, displayCategoryName, monthDay, shortDateRange, t } from '../i18n';
import type { ExternalEvent } from '../data/caldav/external';
import type { Task } from '../data/index';
import type { Projects } from '../data/projects';
import { plainLinks } from '../data/projects';
import { listHabits } from '../data/habits';
import type { Habit } from '../domain/habit';
import { categoryOf, displayTags, projectCategory, parseSpanName, type Category, type DisplayTags, categoryTone } from '../domain/category';
import type { CategoryTarget } from '../data/actions';
import type LexDaysPlugin from '../main';
import { DateFieldGroup } from './dateField';
import { HabitModal } from './today/HabitModal';
import { ProjectPicker, type ProjectChoice, projectChoices } from './project/ProjectPicker';
import { subPopup } from './subPopup';

export { projectChoices, type ProjectChoice };

export interface MenuPos { x: number; y: number }
export type MenuTrigger = MouseEvent | MenuPos;

function isMouseEvt(at: MenuTrigger): at is MouseEvent {
	return typeof (at as MouseEvent).preventDefault === 'function' || !('x' in at && 'y' in at);
}

function showMenu(menu: Menu, at: MenuTrigger): void {
	if (isMouseEvt(at)) menu.showAtMouseEvent(at);
	else menu.showAtPosition(at);
}

function posOf(at: MenuTrigger): MenuPos {
	return isMouseEvt(at) ? { x: at.clientX ?? 0, y: at.clientY ?? 0 } : at;
}

/** Svelte 动作：<span use:icon={'check'}> */
export function icon(node: HTMLElement, name: string) {
	setIcon(node, name);
	return {
		update(n: string) {
			node.empty();
			setIcon(node, n);
		},
	};
}

/** 触屏长按共用动作：仅 pointerType === 'touch'，500ms 触发，移动 >8px 取消，触发后吞掉松手点击。 */
export type LongpressHandler = ((pos: MenuPos, e: PointerEvent) => void) | null | undefined;
const claimedPointers = new Set<number>();

export function longpress(node: HTMLElement, handler: LongpressHandler) {
	let fn = handler;
	let timer: number | null = null;
	let pid: number | null = null;
	let sx = 0;
	let sy = 0;
	let swallow = false;
	let swallowTimer: number | null = null;

	const clear = () => {
		if (timer !== null) { window.clearTimeout(timer); timer = null; }
		if (pid !== null) { claimedPointers.delete(pid); pid = null; }
	};

	const armSwallow = () => {
		swallow = true;
		if (swallowTimer !== null) window.clearTimeout(swallowTimer);
		swallowTimer = window.setTimeout(() => { swallow = false; swallowTimer = null; }, 800);
	};

	const onDown = (e: PointerEvent) => {
		if (!fn || e.pointerType !== 'touch' || claimedPointers.has(e.pointerId)) return;
		claimedPointers.add(e.pointerId);
		pid = e.pointerId;
		sx = e.clientX;
		sy = e.clientY;
		timer = window.setTimeout(() => {
			timer = null;
			armSwallow();
			fn?.({ x: sx, y: sy }, e);
		}, 500);
	};

	const onMove = (e: PointerEvent) => {
		if (pid === null || e.pointerId !== pid) return;
		if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) clear();
	};

	const onEnd = (e: PointerEvent) => {
		if (pid !== null && e.pointerId === pid) clear();
	};

	const onClick = (e: MouseEvent) => {
		if (!swallow) return;
		swallow = false;
		if (swallowTimer !== null) { window.clearTimeout(swallowTimer); swallowTimer = null; }
		e.preventDefault();
		e.stopPropagation();
	};

	const onContext = (e: MouseEvent) => {
		if (!swallow) return;
		e.preventDefault();
		e.stopPropagation();
	};

	let attached = false;
	const attach = () => {
		if (attached) return;
		attached = true;
		node.addEventListener('pointerdown', onDown);
		node.addEventListener('pointermove', onMove);
		node.addEventListener('pointerup', onEnd);
		node.addEventListener('pointercancel', onEnd);
		node.addEventListener('click', onClick, true);
		node.addEventListener('contextmenu', onContext, true);
	};
	const detach = () => {
		if (!attached) return;
		attached = false;
		node.removeEventListener('pointerdown', onDown);
		node.removeEventListener('pointermove', onMove);
		node.removeEventListener('pointerup', onEnd);
		node.removeEventListener('pointercancel', onEnd);
		node.removeEventListener('click', onClick, true);
		node.removeEventListener('contextmenu', onContext, true);
	};
	if (fn) attach();

	return {
		update(next: LongpressHandler) {
			fn = next;
			if (fn) attach();
			else { clear(); detach(); }
		},
		destroy() {
			clear();
			if (swallowTimer !== null) window.clearTimeout(swallowTimer);
			detach();
		},
	};
}

/** 原地编辑待办时的初始文字：去掉行首钟点与末尾项目链接，交由 setText 原样保留它们。 */
export function editableTaskText(task: Pick<Task, 'description' | 'display'>): string {
	const stripped = task.description
		.replace(/^\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?\s+/, '')
		.replace(/(\s*\[\[[^\]]+\]\])+\s*$/, '')
		.trim();
	return stripped || task.display || task.description;
}

export async function openLine(app: App, path: string, line: number, newLeaf: PaneType | boolean = false): Promise<void> {
	const f = app.vault.getAbstractFileByPath(path);
	if (!(f instanceof TFile)) return;
	await app.workspace.getLeaf(newLeaf).openFile(f, { eState: { line } });
}

export async function openTask(app: App, task: Task, newLeaf: PaneType | boolean = false): Promise<void> {
	await openLine(app, task.path, task.line, newLeaf);
}

export async function openPath(app: App, path: string, newLeaf: PaneType | boolean = false): Promise<void> {
	const f = app.vault.getAbstractFileByPath(path);
	if (f instanceof TFile) await app.workspace.getLeaf(newLeaf).openFile(f);
}

/** 改期菜单：今天、明天、下周一、选日期…（Todoist、Things 的改期菜单同样几项） */
export function rescheduleMenu(plugin: LexDaysPlugin, task: Task, at: MenuTrigger): void {
	const today = todayYmd();
	const nextMon = addDays(today, ((8 - weekday(today)) % 7) || 7);
	const menu = new Menu();
	const go = (d: string) => void plugin.actions.reschedule(task, d);
	if (task.date !== today) menu.addItem((i) => i.setTitle(t('今天')).setIcon('calendar-check').onClick(() => go(today)));
	menu.addItem((i) => i.setTitle(t('明天')).setIcon('sunrise').onClick(() => go(addDays(today, 1))));
	menu.addItem((i) => i.setTitle(t('下周一')).setIcon('calendar-range').onClick(() => go(nextMon)));
	menu.addItem((i) => i.setTitle(t('选日期…')).setIcon('calendar').onClick(() => {
		openTaskDateModal(plugin, task, 'date');
	}));
	showMenu(menu, at);
}

function openTaskDateModal(plugin: LexDaysPlugin, task: Task, focus: 'date' | 'time'): void {
	const initDate = task.date ?? todayYmd();
	const initStart = task.time ?? '';
	const initEnd = task.end ?? '';
	new DateModal(
		plugin.app,
		initDate,
		(date, start, end) => {
			void (async () => {
				const nextStart = start || null;
				const nextEnd = nextStart ? (end || null) : null;
				const timeChanged = (nextStart ?? '') !== initStart || (nextEnd ?? '') !== initEnd;
				const dateChanged = date !== task.date && (focus === 'date' || date !== initDate);
				if (timeChanged) await plugin.actions.setTaskTime(task, nextStart, nextEnd);
				if (dateChanged) await plugin.actions.reschedule(task, date);
			})();
		},
		{
			start: initStart,
			end: initEnd,
			focus,
			firstDay: plugin.settings.weekStart,
			title: focus === 'time' ? t('改时间') : t('改日期'),
			submitText: focus === 'time' ? t('保存') : t('改期'),
		},
	).open();
}

class RepeatEndModal extends Modal {
	private dates = new DateFieldGroup();
	constructor(private plugin: LexDaysPlugin, private until: string, private choose: (date: string) => void, private finish?: () => void) {
		super(plugin.app);
	}
	onOpen(): void {
		this.setTitle(t('结束日期'));
		this.dates.mount(this.contentEl, { value: this.until, firstDay: this.plugin.settings.weekStart, label: t('结束日期'),
			clearable: true, initialOpen: true, onChange: (d) => { this.choose(d); this.close(); } });
	}
	onClose(): void { this.dates.destroy(); this.contentEl.empty(); this.finish?.(); }
}

export function openRepeatMenu(plugin: LexDaysPlugin, current: string | undefined, pos: MenuPos,
	choose: (rule: string | null) => void, finish?: () => void): void {
	const cur = current?.trim().toLowerCase() ?? '';
	const base = withUntil(cur);
	const parsed = parseRepeat(cur);
	const menu = new Menu();
	const items: [string, string | null][] = [
		['不重复', null], ['每天', REPEATS.daily], ['工作日', REPEATS.weekday], ['每周', REPEATS.weekly],
		['每两周', REPEATS.biweekly], ['每月', REPEATS.monthly],
	];
	for (const [label, rule] of items) {
		menu.addItem((i) => i.setTitle(t(label)).setChecked(base === (rule ?? ''))
			.onClick(() => choose(rule ? withUntil(rule, parsed?.until) : null)));
	}
	let pickingDate = false;
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('结束日期…')).setIcon('calendar').setDisabled(!parsed).onClick(() => {
		pickingDate = true;
		new RepeatEndModal(plugin, parsed?.until ?? '', (d) => choose(withUntil(base, d)), finish).open();
	}));
	if (finish) menu.onHide(() => window.setTimeout(() => { if (!pickingDate) finish(); }, 0));
	menu.showAtPosition(pos);
}

export function chooseScheduleScope(): Promise<ScheduleScope | null> {
	const doc = activeDocument;
	const anchor = doc.querySelector('.lp-sched:hover, .lp-tl2-b:hover, .lp-pj-item:hover') ?? doc.activeElement;
	const rect = anchor && anchor !== doc.body ? anchor.getBoundingClientRect() : undefined;
	const pos = { x: rect?.left ?? doc.documentElement.clientWidth / 2, y: rect?.bottom ?? doc.documentElement.clientHeight / 2 };
	return new Promise((resolve) => {
		const menu = new Menu();
		menu.addItem((i) => i.setTitle(t('仅这一次')).onClick(() => resolve('once')));
		menu.addItem((i) => i.setTitle(t('以后全部')).onClick(() => resolve('following')));
		menu.onHide(() => window.setTimeout(() => resolve(null), 0));
		menu.showAtPosition(pos, doc);
	});
}

/** 右键 / 长按一条待办 */
export function taskMenu(
	plugin: LexDaysPlugin,
	task: Task,
	at: MenuTrigger,
	opts: { inbox?: boolean; onAddSub?: () => void } = {},
): void {
	// 页面上点一下就能做的（做完、编辑、查看项目）不进菜单；三组：改属性、子任务和状态、原笔记和删除
	if (isMouseEvt(at)) at.preventDefault();
	const pos = posOf(at);
	const menu = new Menu();
	// 能原地展开的视图（侧栏、待办页、周八格）给 onAddSub；其余在点的位置浮出输入气泡
	const addSub = () => (opts.onAddSub ? opts.onAddSub() : subPopup(plugin, task, pos));
	menu.addItem((i) => i.setTitle(t('改日期')).setIcon('calendar').onClick(() => taskDateMenu(plugin, task, pos)));
	menu.addItem((i) => i.setTitle(t('改时间…')).setIcon('clock').onClick(() => openTaskDateModal(plugin, task, 'time')));
	addCategoryMenu(menu, plugin, { kind: 'task', task }, plugin.projects.categoryFor(task.body, plugin.settings.categories, task.path), pos);
	// 一直显示：空库也能在选择框里输名字新建并挂上
	menu.addItem((i) => i.setTitle(t('归到项目…')).setIcon('folder-kanban').onClick(() => pickTaskProject(plugin, task)));
	if (opts.inbox) {
		menu.addItem((i) => i.setTitle(t('收集箱里隐藏这篇笔记')).setIcon('eye-off').onClick(async () => {
			if (!plugin.settings.inboxHidden.includes(task.path)) {
				plugin.settings.inboxHidden = [...plugin.settings.inboxHidden, task.path];
				await plugin.saveSettings();
			}
		}));
	}
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('添加子任务')).setIcon('list-checks').onClick(addSub));
	menu.addItem((i) => i.setTitle(t('重复')).setIcon('repeat').onClick(() => openRepeatMenu(plugin, task.repeat, pos, (rule) => void plugin.actions.setRepeat(task, rule))));
	if (task.status !== '-') menu.addItem((i) => i.setTitle(t('标为已取消')).setIcon('x').onClick(() => void plugin.actions.cancel(task)));
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => void openTask(plugin.app, task)));
	menu.addItem((i) => i.setTitle(t('删除')).setIcon('trash-2').setWarning(true).onClick(() => void plugin.actions.deleteTask(task)));
	showMenu(menu, at);
}

/** 右键「改日期」的下一级：今天、明天、选日期…，有日期的非日记待办末尾多一条「去掉日期」 */
function taskDateMenu(plugin: LexDaysPlugin, task: Task, pos: MenuPos): void {
	const today = todayYmd();
	const menu = new Menu();
	const go = (d: string) => void plugin.actions.reschedule(task, d);
	menu.addItem((i) => i.setTitle(t('今天')).setIcon('calendar-check').onClick(() => go(today)));
	menu.addItem((i) => i.setTitle(t('明天')).setIcon('sunrise').onClick(() => go(addDays(today, 1))));
	menu.addItem((i) => i.setTitle(t('选日期…')).setIcon('calendar').onClick(() => openTaskDateModal(plugin, task, 'date')));
	if (!task.isDaily && task.due) {
		menu.addSeparator();
		menu.addItem((i) => i.setTitle(t('去掉日期')).setIcon('calendar-off').onClick(() => void plugin.actions.clearDue(task)));
	}
	showMenu(menu, pos);
}

/** 快速笔记的右键 / 长按：编辑、打开原笔记、删除 */
export function memoMenu(
	plugin: LexDaysPlugin,
	date: string,
	memo: FileMemo,
	at: MenuTrigger,
	opts: { onEdit?: () => void } = {},
): void {
	if (isMouseEvt(at)) at.preventDefault();
	const path = plugin.index.dailyPath(date);
	const menu = new Menu();
	if (opts.onEdit) menu.addItem((i) => i.setTitle(t('编辑')).setIcon('pencil').onClick(() => opts.onEdit?.()));
	if (path) menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => void openLine(plugin.app, path, memo.line)));
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('删除')).setIcon('trash-2').setWarning(true).onClick(() => void plugin.actions.deleteMemo(date, memo)));
	showMenu(menu, at);
}

/** 本周重点 / 本月目标条目的右键与长按：做完、编辑、打开原笔记、删除 */
export function periodicEntryMenu(
	plugin: LexDaysPlugin,
	path: string,
	entry: SectionEntry,
	at: MenuTrigger,
	opts: { onToggle?: () => void; onEdit?: () => void; onDelete?: () => void } = {},
): void {
	if (isMouseEvt(at)) at.preventDefault();
	const menu = new Menu();
	if (opts.onToggle) {
		menu.addItem((i) => i.setTitle(entry.checked ? t('标为没做完') : t('做完'))
			.setIcon(entry.checked ? 'rotate-ccw' : 'check')
			.onClick(() => opts.onToggle?.()));
	}
	if (opts.onEdit) menu.addItem((i) => i.setTitle(t('编辑')).setIcon('pencil').onClick(() => opts.onEdit?.()));
	if (path) menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => { if (!plugin.index.sandboxed) void openLine(plugin.app, path, entry.line); }));
	if (opts.onDelete) {
		menu.addSeparator();
		menu.addItem((i) => i.setTitle(t('删除')).setIcon('trash-2').setWarning(true).onClick(() => opts.onDelete?.()));
	}
	showMenu(menu, at);
}

/** 习惯的右键 / 长按：编辑、打开原笔记、归档 */
export function habitMenu(plugin: LexDaysPlugin, habit: Pick<Habit, 'name' | 'path'>, at: MenuTrigger): void {
	if (isMouseEvt(at)) at.preventDefault();
	const full = listHabits(plugin.app, plugin.settings).find((h) => h.path === habit.path);
	const menu = new Menu();
	if (full) menu.addItem((i) => i.setTitle(t('编辑')).setIcon('pencil').onClick(() => new HabitModal(plugin, full).open()));
	if (full) addCategoryMenu(menu, plugin, { kind: 'habit', path: full.path }, categoryOf(full.tags, plugin.settings.categories), posOf(at));
	menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => void openPath(plugin.app, habit.path)));
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('归档')).setIcon('archive').onClick(() => void plugin.actions.archiveHabit(habit.path)));
	showMenu(menu, at);
}

/** 空白处右键 / 长按：添加待办、新建日程、新建期间、打开日记 */
export function dayMenu(
	plugin: LexDaysPlugin,
	date: string,
	at: MenuTrigger,
	opts: { onAddTask?: () => void; onAddSchedule?: () => void; onAddSpan?: () => void } = {},
): void {
	if (isMouseEvt(at)) at.preventDefault();
	const menu = new Menu();
	if (opts.onAddTask) menu.addItem((i) => i.setTitle(t('添加待办')).setIcon('plus').onClick(() => opts.onAddTask?.()));
	if (opts.onAddSchedule) menu.addItem((i) => i.setTitle(t('新建日程')).setIcon('clock').onClick(() => opts.onAddSchedule?.()));
	if (opts.onAddSpan) menu.addItem((i) => i.setTitle(t('新建期间')).setIcon('calendar-range').onClick(() => opts.onAddSpan?.()));
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('打开日记')).setIcon('file-text').onClick(() => void plugin.actions.openDaily(date)));
	showMenu(menu, at);
}

/** 日程的右键 / 长按：编辑、打开、分类、归到项目、删除 */
export function scheduleMenu(
	plugin: LexDaysPlugin,
	s: Schedule,
	at: MenuTrigger,
	opts: { onEdit?: () => void } = {},
): void {
	const path = schedulePath(s, plugin.index);
	if (!path) return;
	if (isMouseEvt(at)) at.preventDefault();
	const pos = posOf(at);
	const menu = new Menu();
	if (opts.onEdit) menu.addItem((i) => i.setTitle(t('编辑')).setIcon('pencil').onClick(() => opts.onEdit?.()));
	menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => void openLine(plugin.app, path, s.line)));
	menu.addItem((i) => i.setTitle(t('重复')).setIcon('repeat').onClick(() =>
		openRepeatMenu(plugin, s.series?.rule, pos, (rule) => void plugin.actions.setScheduleRepeat(s, path, rule))));
	addCategoryMenu(menu, plugin, { kind: 'schedule', schedule: s, path }, plugin.projects.categoryFor(s.title, plugin.settings.categories, path), pos);
	menu.addItem((i) => i.setTitle(t('归到项目…')).setIcon('folder-kanban').onClick(() => pickProject(plugin,
		(name, create) => void plugin.actions.setScheduleProject(s, path, name, (n) => !!plugin.projects.resolve(n), create))));
	const owner = plugin.projects.ofText(s.title);
	if (owner) menu.addItem((i) => i.setTitle(t('查看项目')).setIcon('folder-open').onClick(() => void plugin.openProject(owner.path)));
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('删除')).setIcon('trash-2').setWarning(true).onClick(() => void plugin.actions.deleteSchedule(s, path)));
	showMenu(menu, at);
}

/** 外部日历日程的时间：全天 / 09:00 – 10:00 / 12 月 3 日 22:00 – 12 月 4 日 08:00 */
export function externalWhen(ev: ExternalEvent): string {
	if (ev.allDay) return ev.endDate ? `${t('全天')} ${shortDateRange(ev.date, ev.endDate)}` : t('全天');
	if (ev.endDate) return `${monthDay(ev.date)} ${ev.start ?? ''} – ${monthDay(ev.endDate)} ${ev.end ?? ''}`.trim();
	return ev.end ? `${ev.start ?? ''} – ${ev.end}` : ev.start ?? '';
}

/** 悬停提示：名字、时间、来自哪个日历 */
export function externalTip(ev: ExternalEvent): string {
	return [ev.title, externalWhen(ev), ev.location ?? '', t('来自「{name}」', { name: ev.calendar })].filter(Boolean).join('\n');
}

/** 外部日程的来源简称：用户自定义的短标签优先；否则按来源给企微 / 飞书 / 钉钉 / iCloud / 日历 / 滴答 / 订阅 */
export function externalSource(ev: ExternalEvent): string {
	return ev.sourceLabel ?? calendarSourceName(ev.source) ?? ev.calendar;
}

/** 外部日历的日程只读：右键只列出名字、时间和来源日历，没有编辑、删除这些项 */
export function externalMenu(ev: ExternalEvent, at: MenuTrigger): void {
	if (isMouseEvt(at)) at.preventDefault();
	const menu = new Menu();
	menu.addItem((i) => i.setTitle(ev.title).setIcon('calendar').setDisabled(true));
	menu.addItem((i) => i.setTitle(externalWhen(ev)).setIcon('clock').setDisabled(true));
	if (ev.location) menu.addItem((i) => i.setTitle(ev.location!).setIcon('map-pin').setDisabled(true));
	menu.addItem((i) => i.setTitle(t('来自「{name}」', { name: ev.calendar })).setIcon('calendar-range').setDisabled(true));
	showMenu(menu, at);
}

/** 从某天起向前后找出同期间的全部连续日期 */
export function spanDates(plugin: LexDaysPlugin, name: string, date: string): string[] {
	const want = (plugin.settings.spanPrefix + name).toLowerCase();
	const has = (d: string) => (plugin.index.dayInfo(d)?.tags ?? []).some((x) => x.replace(/^#/, '').toLowerCase() === want);
	const dates = [date];
	for (let d = addDays(date, -1); has(d); d = addDays(d, -1)) dates.unshift(d);
	for (let d = addDays(date, 1); has(d); d = addDays(d, 1)) dates.push(d);
	return dates;
}

/** 期间的右键 / 长按：改名、打开那天日记、分类、删除整段 */
export function spanMenu(
	plugin: LexDaysPlugin,
	name: string,
	date: string,
	at: MenuTrigger,
	opts: { onRename?: (dates: string[]) => void } = {},
): void {
	if (isMouseEvt(at)) at.preventDefault();
	const dates = spanDates(plugin, name, date);
	const parsed = parseSpanName(name);
	const menu = new Menu();
	if (opts.onRename) menu.addItem((i) => i.setTitle(t('改名')).setIcon('pencil').onClick(() => opts.onRename?.(dates)));
	menu.addItem((i) => i.setTitle(t('打开那天的日记')).setIcon('file-text').onClick(() => void plugin.actions.openDaily(date)));
	addCategoryMenu(menu, plugin, { kind: 'span', name, dates }, plugin.projects.spanCategory(parsed, plugin.settings.categories), posOf(at));
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('删除')).setIcon('trash-2').setWarning(true).onClick(() => void plugin.actions.deleteSpan(name, dates)));
	showMenu(menu, at);
}

function menuDoc(at: MenuTrigger): Document | null {
	if (isMouseEvt(at) && at.view?.document && typeof at.view.document.createDocumentFragment === 'function') {
		return at.view.document;
	}
	if (typeof activeDocument !== 'undefined' && typeof activeDocument.createDocumentFragment === 'function') {
		return activeDocument;
	}
	return null;
}

function categoryMenuTitle(doc: Document | null, category: Pick<Category, 'name' | 'color'>): string | DocumentFragment {
	const shown = displayCategoryName(category.name);
	if (!doc) return shown;
	const frag = doc.createDocumentFragment();
	const row = doc.body.createSpan();
	row.className = 'lp-cat-menu-item';
	const dot = row.createSpan();
	dot.className = `lp-cat-menu-dot lp-pc-${categoryTone(category)}`;
	dot.setAttribute('aria-hidden', 'true');
	const label = row.createSpan();
	label.className = 'lp-cat-menu-label';
	label.textContent = shown;
	frag.appendChild(row);
	return frag;
}

/** 右键菜单「分类」入口：点开弹出带彩色圆点的原生分类菜单。 */
function addCategoryMenu(menu: Menu, plugin: LexDaysPlugin, target: CategoryTarget, current: Category | null, pos: MenuPos): void {
	menu.addItem((i) => i.setTitle(t('分类')).setIcon('tags').onClick(() => categoryMenu(plugin, target, current, pos)));
}

export function categoryMenu(plugin: LexDaysPlugin, target: CategoryTarget, current: Category | null, at: MenuTrigger): void {
	const menu = new Menu();
	const doc = menuDoc(at);
	for (const category of plugin.settings.categories) {
		menu.addItem((i) => i.setTitle(categoryMenuTitle(doc, category)).setChecked(current?.id === category.id)
			.onClick(() => void plugin.actions.setCategory(target, category.id)));
	}
	if (plugin.settings.categories.length) menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('无分类')).setChecked(current === null).onClick(() => void plugin.actions.setCategory(target, null)));
	showMenu(menu, at);
}

const LEAD_LINK = /^\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]\s+(.+?)\s*$/;
const TRAIL_LINK = /^(.+?)\s+\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]\s*$/;

/** 待办给人看的文字：定颜色的分类标签不显示，其余标签拿出来画胶囊；只管显示，编辑和写回仍用原文。 */
export function taskParts(task: Pick<Task, 'description' | 'display'>, categories: readonly Category[]): DisplayTags {
	return displayTags(task.display || task.description, categories);
}

/** 日程标题拆出末尾或开头的项目短名，供界面降一级字号轻显；仅含链接或非已知项目时原样走 plainLinks。标签同 taskParts。 */
export function scheduleParts(rawTitle: string, projects?: Pick<Projects, 'shortNameOf'>, categories: readonly Category[] = []): { text: string; project?: string; tags: string[] } {
	const { text: title, tags } = displayTags(rawTitle, categories);
	if (projects) {
		const lookup = (target: string, alias?: string) => {
			const short = projects.shortNameOf(target) ?? projects.shortNameOf(target.split('/').pop() ?? target);
			return short ? (alias ?? short) : undefined;
		};
		const trail = TRAIL_LINK.exec(title);
		if (trail) {
			const proj = lookup(trail[2]!, trail[3]);
			if (proj && trail[1]!.trim()) return { text: plainLinks(trail[1]!.trim(), projects), project: proj, tags };
		}
		const lead = LEAD_LINK.exec(title);
		if (lead) {
			const proj = lookup(lead[1]!, lead[2]);
			if (proj && lead[3]!.trim()) return { text: plainLinks(lead[3]!.trim(), projects), project: proj, tags };
		}
	}
	return { text: plainLinks(title, projects), tags };
}

// 改项目分类时，历史行及其组件的 props 都不会变。让这些色点订阅现有刷新事件。
const categorySubscriptions = new WeakMap<LexDaysPlugin, () => void>();
function categoryProjects(plugin: LexDaysPlugin): Projects {
	let track = categorySubscriptions.get(plugin);
	if (!track) {
		track = createSubscriber((update) => plugin.onRefresh(update));
		categorySubscriptions.set(plugin, track);
	}
	track();
	return plugin.projects;
}

/** 待办或日程的所属项目：名字和项目自己的分类色，给行尾的项目圆点用；没有所属项目返回 null。 */
export function projectMark(plugin: LexDaysPlugin, source: Task | string): { name: string; tone: string } | null {
	const projects = categoryProjects(plugin);
	const project = typeof source === 'string' ? projects.ofText(source) : projects.ofTask(source);
	if (!project) return null;
	return { name: project.shortName, tone: `lp-pc-${categoryTone(projectCategory(project, plugin.settings.categories))}` };
}

/** 点项目圆点：直接进那个项目的详情页；认不到项目就什么都不做，点击照常往下传 */
export function openProjectOf(plugin: LexDaysPlugin, source: Task | string, e: Event): void {
	const project = typeof source === 'string' ? plugin.projects.ofText(source) : plugin.projects.ofTask(source);
	if (!project) return;
	e.stopPropagation();
	e.preventDefault();
	void plugin.openProject(project.path);
}

export function pickTaskProject(plugin: LexDaysPlugin, task: Task): void {
	pickProject(plugin, (name, create) => void plugin.actions.setTaskProject(task, name, (n) => !!plugin.projects.resolve(n), create));
}

export function pickProject(plugin: LexDaysPlugin, done: (name: string | null, create: boolean) => void): void {
	new ProjectPicker(plugin, done).open();
}

export interface DateModalOptions {
	start?: string;
	end?: string;
	focus?: 'date' | 'time';
	firstDay?: 0 | 1;
	title?: string;
	submitText?: string;
}

export class DateModal extends Modal {
	private value: string;
	private startVal: string;
	private endVal: string;
	private dates = new DateFieldGroup();

	constructor(
		app: App,
		initial: string,
		private done: (d: string, start: string | null, end: string | null) => void,
		private opts: DateModalOptions = {},
	) {
		super(app);
		this.value = initial;
		this.startVal = opts.start ?? '';
		this.endVal = opts.end ?? '';
	}

	onOpen(): void {
		this.dates.destroy();
		this.setTitle(this.opts.title ?? t('改日期'));
		let startInput: HTMLInputElement | null = null;
		const submit = () => {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(this.value)) return;
			const startNorm = normalizeTimeInput(this.startVal, false);
			const endNorm = normalizeTimeInput(this.endVal, true);
			if (startNorm === null || endNorm === null) return;
			this.close();
			this.done(this.value, startNorm || null, startNorm && endNorm ? endNorm : null);
		};
		const bindTimeInput = (
			el: HTMLInputElement,
			allowEnd24: boolean,
			getVal: () => string,
			setVal: (v: string) => void,
		) => {
			el.type = 'text';
			el.inputMode = 'numeric';
			el.maxLength = 5;
			el.addClass('lp-time-field');
			el.addEventListener('blur', () => {
				const norm = normalizeTimeInput(el.value, allowEnd24);
				if (norm !== null) { el.value = norm; setVal(norm); }
				else el.value = getVal();
			});
			el.addEventListener('keydown', (e) => {
				if (!e.isComposing && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
					e.preventDefault();
					const step = e.shiftKey ? 60 : 15;
					const next = stepTimeInput(el.value, e.key === 'ArrowUp' ? step : -step);
					el.value = next;
					setVal(next);
					return;
				}
				if (!e.isComposing && e.key === 'Enter') {
					e.preventDefault();
					const norm = normalizeTimeInput(el.value, allowEnd24);
					if (norm !== null) { el.value = norm; setVal(norm); submit(); }
				}
			});
		};
		const dateRow = new Setting(this.contentEl).setName(t('改日期'));
		const dateTrigger = this.dates.mount(dateRow.controlEl, {
			value: this.value,
			firstDay: this.opts.firstDay ?? 1,
			label: t('改日期'),
			clearable: false,
			onChange: (v) => { this.value = v; },
		});
		new Setting(this.contentEl).setName(t('开始')).addText((tx) => {
			startInput = tx.inputEl;
			tx.setPlaceholder('HH:mm').setValue(this.startVal).onChange((v) => { this.startVal = v; });
			bindTimeInput(tx.inputEl, false, () => this.startVal, (v) => { this.startVal = v; });
		});
		new Setting(this.contentEl).setName(t('结束')).addText((tx) => {
			tx.setPlaceholder('HH:mm').setValue(this.endVal).onChange((v) => { this.endVal = v; });
			bindTimeInput(tx.inputEl, true, () => this.endVal, (v) => { this.endVal = v; });
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(this.opts.submitText ?? t('改期')).setCta().onClick(submit))
			.addButton((b) => b.setButtonText(t('取消')).onClick(() => this.close()));
		window.setTimeout(() => (this.opts.focus === 'time' ? startInput : dateTrigger)?.focus(), 0);
	}

	onClose(): void {
		this.dates.destroy();
		this.contentEl.empty();
	}
}

/** 所有外观只取同一分类规则，无分类走铅笔灰；笔触形状与分类无关。 */
export function toneOf(plugin: LexDaysPlugin, name: string): string {
	const span = parseSpanName(name);
	const category = categoryProjects(plugin).spanCategory(span, plugin.settings.categories);
	return `lp-pc-${categoryTone(category)} ${strokeOf(name)}`;
}

/** 荧光笔的笔触（四种之一）按名字固定，同名每次画出来都一样。 */
export function strokeOf(name: string): string {
	let h = 0;
	for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	return `lp-hv-${(h >> 3) % 4}`;
}

export function schedTone(plugin: LexDaysPlugin, title: string, path?: string): string {
	return `lp-sbar lp-pc-${categoryTone(categoryProjects(plugin).categoryFor(title, plugin.settings.categories, path))}`;
}

export function taskTone(plugin: LexDaysPlugin, task: Task): string {
	return `lp-pc-task lp-pc-${categoryTone(categoryProjects(plugin).categoryFor(task.body, plugin.settings.categories, task.path))}`;
}

export function habitTone(plugin: LexDaysPlugin, habit: Pick<Habit, 'tags'>): string {
	return `lp-pc-${categoryTone(categoryOf(habit.tags, plugin.settings.categories))}`;
}

export function tagTone(plugin: LexDaysPlugin, tag: string): string {
	return `lp-pc-${categoryTone(categoryOf([tag], plugin.settings.categories))}`;
}
