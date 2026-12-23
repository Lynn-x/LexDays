// 视图共用：图标、触屏长按、打开笔记、各类右键菜单、改期/改时间弹窗、分类菜单。
import { modalKeyboard } from './keyboard';
import { addTravelItems } from './travelMenu';
import { type App, Menu, Modal, Notice, type PaneType, Setting, TFile, setIcon } from 'obsidian';
import { createSubscriber, SvelteMap } from 'svelte/reactivity';
import { plannedMinutes, scheduleMinutes, schedulePath, type Schedule } from '../domain/schedule';
import type { FileMemo, SectionEntry } from '../domain/note';
import { addDays, todayYmd, weekday } from '../domain/dates';
import { withUntil, type ScheduleScope } from '../domain/recurringSchedule';
import { parseRepeat, REPEATS } from '../domain/repeat';
import { taskTitle } from '../domain/task';
import { normalizeTimeInput, stepTimeInput } from '../domain/timeline';
import { calendarSourceName, displayCategoryName, monthDay, shortDateRange, t } from '../i18n';
import type { ExternalEvent } from '../data/caldav/external';
import type { Task } from '../data/index';
import type { Project, Projects } from '../data/projects';
import { statusLabel, type Goal } from '../domain/project';
import { plainLinks } from '../data/projects';
import { listHabits } from '../data/habits';
import type { Habit } from '../domain/habit';
import { categoryOf, displayTags, projectCategory, parseSpanName, type Category, type DisplayTags, categoryTone } from '../domain/category';
import type { CategoryTarget, FocusTarget } from '../data/actions';
import type LexDaysPlugin from '../main';
import { DateFieldGroup } from './dateField';
import { HabitModal } from './today/HabitModal';
import { HabitStatsDialog } from './habitStats';
import { NewProjectModal, ProjectPicker, type ChooseProject, type ProjectChoice, projectChoices } from './project/ProjectPicker';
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

/** 触屏长按共用动作：仅 pointerType === 'touch'，500ms 触发，移动 >8px 取消，触发后吞掉松手点击。
 *  菜单是长按唤出的：手指还按着时菜单已经升起，松手那一下会落在菜单项上。触发后到手指抬起再过一小会儿，
 *  整个文档的松手类事件（pointerup、touchend、mouse*、click）都拦下，要重新点一次才算选中（12-22 审查：长按待办松手直接开始了专注）。 */
const RELEASE_TYPES = ['pointerup', 'touchend', 'mousedown', 'mouseup', 'click'] as const;
export function guardRelease(doc: Pick<Document, 'addEventListener' | 'removeEventListener'>, pointerId: number, onLift?: () => void, after = 350, max = 4000): () => void {
	const CAPTURE = { capture: true };
	let done = false;
	let tail: number | null = null;
	const stop = (ev: Event) => { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); };
	const lift = (ev: Event) => {
		const id = (ev as PointerEvent).pointerId;
		if (id !== undefined && id !== pointerId) return;
		if (tail !== null) return;
		onLift?.();
		tail = window.setTimeout(release, after);
	};
	const release = () => {
		if (done) return;
		done = true;
		if (tail !== null) window.clearTimeout(tail);
		window.clearTimeout(cap);
		doc.removeEventListener('pointerup', lift, CAPTURE);
		doc.removeEventListener('pointercancel', lift, CAPTURE);
		for (const type of RELEASE_TYPES) doc.removeEventListener(type, stop, CAPTURE);
	};
	// 先登记「抬起」再登记拦截：同一个 pointerup 先记下手指抬起，再被拦下
	doc.addEventListener('pointerup', lift, CAPTURE);
	doc.addEventListener('pointercancel', lift, CAPTURE);
	for (const type of RELEASE_TYPES) doc.addEventListener(type, stop, CAPTURE);
	const cap = window.setTimeout(release, max);
	return release;
}
/** 手机上待办复选框只有 13–16px：行首那块（样式里各行的 ::before，行这么高、宽到文字前面）点了也算点复选框。
 *  点在行本身（而不是行里的字、按钮）上、横坐标在复选框右边沿加一道间距以内，转给这一行自己的复选框。 */
export const CHECKBOX_ROWS = '.lp-task, .lp-row, .lp-tl2-chip, .lp-sub-row, .lp-focus-item, .lp-w100-row';
export function checkboxZoneClick(e: MouseEvent): void {
	const row = e.target as HTMLElement | null;
	if (!row || e.defaultPrevented || !row.matches?.(CHECKBOX_ROWS)) return;
	const box = [...row.children].find((c) => c.tagName === 'INPUT' && c.classList.contains('task-list-item-checkbox')) as HTMLInputElement | undefined;
	if (!box || box.disabled) return;
	if (e.clientX > box.getBoundingClientRect().right + parseFloat(getComputedStyle(row).columnGap || '0') + 1) return;
	box.click();
}

/** 时间轴钟点区里带钟点的待办块：复选框也只有 13px，块左上角复选框周围那一小块（样式里块的 ::after，约 24×24、最多到块宽一半往里）
 *  点了也算点复选框（第七轮；第八轮收小，并排的窄块点正中不会勾上）。
 *  块自己点一下是选中，所以在捕获阶段先接住，转给复选框后不再往下传 */
export function blockCheckboxZone(e: MouseEvent): void {
	const block = e.target as HTMLElement | null;
	if (!block?.matches?.('.lp-tl2-b')) return;
	const box = [...block.children].find((c) => c.tagName === 'INPUT' && c.classList.contains('task-list-item-checkbox')) as HTMLInputElement | undefined;
	if (!box || box.disabled) return;
	const zone = getComputedStyle(block, '::after'), r = block.getBoundingClientRect();
	if (e.clientX > r.left + (parseFloat(zone.width) || 0) || e.clientY > r.top + (parseFloat(zone.height) || 0)) return;
	e.stopPropagation();
	e.preventDefault();
	box.click();
}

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
		const id = e.pointerId;
		timer = window.setTimeout(() => {
			timer = null;
			armSwallow();
			// 拦截在唤出菜单之前装好；被拦下的 pointerup 到不了 onEnd，手指抬起时在这里收尾
			if (node.ownerDocument) guardRelease(node.ownerDocument, id, () => { if (pid === id) clear(); });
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
	const stripped = taskTitle(task.description.replace(/^\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?\s+/, ''), true).trim();
	return stripped || task.display || task.description;
}

/** 每个输入独立保留草稿。回车连按不重复提交，旧请求不清空后输入的文字。 */
export function projectDraft<T extends string | null>(empty: T) {
	let turn = 0, saving = -1;
	return {
		text: empty as string | T,
		get turn() { return turn; },
		get value() { return this.text; },
		set value(next: string | T) {
			if (next !== this.text) turn++;
			this.text = next;
		},
		async save(write: (text: string) => Promise<boolean>) {
			const text = this.value, edit = turn;
			if (text === null || saving === edit) return false;
			saving = edit;
			try {
				if (await write(text) !== true || turn !== edit) return false;
				this.value = empty;
				return true;
			} catch (error) {
				console.error('LexDays: project draft', error);
				return false;
			} finally {
				if (saving === edit) saving = -1;
			}
		},
	};
}

/** 每个主页实例独立维护目标原行。等上一笔结算，才确定下一笔应核对的原行。 */
export function projectGoalDraft() {
	let origin: { goal: Goal | null } = { goal: null };
	let pending = Promise.resolve();
	let writing: { base: typeof origin; text: string } | undefined;
	let submitted = -1;
	const changed = (goal: Goal | null) => origin.goal?.raw !== goal?.raw || origin.goal?.editable !== goal?.editable;
	return {
		input: projectDraft(null),
		get value() { return this.input.value; },
		set value(next: string | null) { this.input.value = next; },
		conflicts: [] as string[],
		get conflict() { return this.conflicts.at(-1) ?? null; },
		sync(goal: Goal | null, focused: boolean) {
			if (!changed(goal)) return;
			// 当前写入的通知可以早于确认。这里不推进原行，拒写后会重新核对快照。
			if (writing?.base === origin && goal?.editable && writing.text === goal.text) return;
			const text = this.value;
			if (text !== null && text !== (origin.goal?.text ?? '')) {
				if (!this.conflicts.includes(text)) this.conflicts.push(text);
				// 不打断尚在进行的单行输入，失焦时仍按旧原行核对。
				if (focused && this.input.turn !== submitted && goal?.editable !== false) return;
			}
			this.value = null;
			origin = { goal };
		},
		focus(goal: Goal | null) {
			this.sync(goal, false);
			this.value ??= goal?.text ?? '';
		},
		submit(actions: Pick<LexDaysPlugin['actions'], 'setProjectGoal'>, path: string, file: TFile,
			active: () => boolean, current: () => Goal | null) {
			const base = origin, edit = this.input.turn;
			return this.input.save((text) => {
				submitted = edit;
				const write = pending.then(async () => {
					// 等浏览器处理完移除引起的失焦，再核对文件和输入节点。
					if (!active()) return false;
					// 第二稿也可能改回了原文，必须等第一笔确认后才能判断是否相同。
					if (text.trim() === (base.goal?.text ?? '')) return true;
					// 仍从同一原行开始的连续编辑共用 base。另一个文件或外部新版本有自己的原行。
					writing = { base, text: text.trim() };
					let ok = false;
					try {
						ok = await actions.setProjectGoal(path, text, file, base.goal, (goal) => {
							if (active() && goal.editable && goal.text === text.trim()) base.goal = goal;
						});
						return ok;
					} finally {
						writing = undefined;
						if (!ok && active() && origin === base && this.input.turn === edit) this.sync(current(), false);
					}
				});
				pending = write.then(() => undefined, () => undefined);
				return write;
			});
		},
	};
}

/** 每次进入编辑独立收取一次提交。Enter 和失焦共享这次机会，写回的排队由 Writer 负责。 */
export function milestoneEditSession(task: Task, actions: Pick<LexDaysPlugin['actions'], 'editTaskText'>) {
	const original = editableTaskText(task);
	let submitted = false;
	const draft = projectDraft('');
	draft.value = original;
	// 编辑框记下的逐字来源，只对提交时的原稿有效；失败后改过重试框就不再沿用。
	let sent: { value: string; origins: readonly number[] } | undefined;
	return Object.assign(draft, {
		task,
		retry() {
			return draft.save((text) => {
				const value = text.trim();
				return actions.editTaskText(task, value, sent?.value === value ? sent.origins : {});
			});
		},
		async submit(text: string, active: () => boolean, close: (saving: boolean) => void, origins?: readonly number[]) {
			// 等浏览器移除可能触发失焦的旧输入后，核对文件、节点和会话。
			await Promise.resolve();
			if (submitted || !active()) return;
			submitted = true;
			const value = text.trim();
			const saving = !!value && value !== original.trim();
			close(saving);
			if (!saving) return;
			draft.value = text;
			sent = origins ? { value, origins } : undefined;
			return this.retry();
		},
	});
}

/** 每个项目详情独立持有。用会话区分同一项的先后两稿，旧请求只能结算自己。 */
export function milestoneDrafts() {
	type Session = ReturnType<typeof milestoneEditSession>;
	const entries = new SvelteMap<Session, 'pending' | 'failed'>();
	return {
		entries,
		// 在途稿只占原来的标题位置，写回失败才需要独立的重试框。
		pending(task: Task, index: LexDaysPlugin['index']) {
			for (const [session, state] of entries) {
				if (state === 'pending' && index.sameMilestone(session.task, task)) return session.value;
			}
			return undefined;
		},
		get failed() {
			return [...entries.keys()].filter((session) => entries.get(session) === 'failed');
		},
		start(task: Task, { index, actions }: Pick<LexDaysPlugin, 'index' | 'actions'>) {
			for (const session of entries.keys()) {
				if (index.sameMilestone(session.task, task)) entries.delete(session);
			}
			return milestoneEditSession(task, actions);
		},
		async submit(session: Session, text: string, active: () => boolean, close: () => void, origins?: readonly number[]) {
			const ok = await session.submit(text, active, (saving) => {
				close();
				if (saving) entries.set(session, 'pending');
			}, origins);
			if (ok) entries.delete(session);
			else if (ok === false && entries.has(session)) entries.set(session, 'failed');
		},
		async retry(session: Session) {
			if (entries.get(session) === 'failed' && await session.retry()) entries.delete(session);
		},
	};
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
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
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
		['每两周', REPEATS.biweekly], ['每月', REPEATS.monthly], ['每年', REPEATS.yearly],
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

export function focusTitle(plugin: LexDaysPlugin, target: FocusTarget): string {
	if (!target) return t('自由专注');
	if (target.kind === 'task') return plainLinks(taskParts(target.task, plugin.settings.categories).text) || t('待办');
	return scheduleParts(target.schedule.title, plugin.projects, plugin.settings.categories).text || t('日程');
}

export function startFocus(plugin: LexDaysPlugin, target: FocusTarget): void {
	if (plugin.index.sandboxed) return;
	if (!plugin.focus.start(plugin.actions.bindFocusTarget(target), target ? focusTitle(plugin, target) : '')) new Notice(t('请先完成或放弃当前专注'));
}

function focusMenu(menu: Menu, plugin: LexDaysPlugin, target: FocusTarget): void {
	if (plugin.index.sandboxed) return;
	menu.addItem((i) => i.setTitle(t('开始专注')).setIcon('timer').onClick(() => startFocus(plugin, target)));
	menu.addSeparator();
}

/** 右键 / 长按一条待办 */
export function taskMenu(
	plugin: LexDaysPlugin,
	task: Task,
	at: MenuTrigger,
	opts: { inbox?: boolean; onAddSub?: () => void } = {},
): void {
	// 开始专注排在三组常用操作之前：改属性、子任务和状态、原笔记和删除。
	if (isMouseEvt(at)) at.preventDefault();
	const pos = posOf(at);
	const menu = new Menu();
	// 能原地展开的视图（侧栏、待办页、周八格）给 onAddSub；其余在点的位置浮出输入气泡
	const addSub = () => (opts.onAddSub ? opts.onAddSub() : subPopup(plugin, task, pos));
	focusMenu(menu, plugin, { kind: 'task', task });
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

/** 只允许去掉行内显式日期，日记里的待办随后仍继承所在日期。 */
function taskDateMenu(plugin: LexDaysPlugin, task: Task, pos: MenuPos): void {
	const today = todayYmd();
	const menu = new Menu();
	const go = (d: string) => void plugin.actions.reschedule(task, d);
	menu.addItem((i) => i.setTitle(t('今天')).setIcon('calendar-check').onClick(() => go(today)));
	menu.addItem((i) => i.setTitle(t('明天')).setIcon('sunrise').onClick(() => go(addDays(today, 1))));
	menu.addItem((i) => i.setTitle(t('选日期…')).setIcon('calendar').onClick(() => openTaskDateModal(plugin, task, 'date')));
	if (task.due) {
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

/** 项目总览右键、长按和详情页的状态菜单共用同一组操作。 */
export function projectMenu(plugin: LexDaysPlugin, project: Project, at: MenuTrigger): void {
	if (isMouseEvt(at)) at.preventDefault();
	const menu = new Menu();
	const { path } = project;
	const expectedFile = plugin.projects.selectedFile(project) ?? null;
	for (const status of ['active', 'paused', 'done'] as const) {
		menu.addItem((i) => i.setTitle(t(statusLabel(status))).setChecked(status === project.status)
			.onClick(() => void plugin.actions.setProjectStatus(path, status, expectedFile, project)));
	}
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => void openPath(plugin.app, path)));
	const selection = plugin.projects.selectForMove(project);
	if (selection && selection.file === expectedFile) {
		menu.addItem((i) => i.setTitle(t('改名')).setIcon('pencil').onClick(() => new NewProjectModal(plugin, path, selection).open()));
		menu.addItem((i) => i.setTitle(selection.archived ? t('取消归档') : t('归档')).setIcon(selection.archived ? 'archive-restore' : 'archive')
			.onClick(() => void plugin.actions.archiveProject(path, !selection.archived, selection)));
	}
	showMenu(menu, at);
}

/** 习惯的右键 / 长按：编辑、查看打卡记录、打开原笔记、归档 */
export function habitMenu(plugin: LexDaysPlugin, habit: Pick<Habit, 'name' | 'path'>, at: MenuTrigger): void {
	if (isMouseEvt(at)) at.preventDefault();
	const full = listHabits(plugin.app, plugin.settings).find((h) => h.path === habit.path);
	const menu = new Menu();
	if (full) menu.addItem((i) => i.setTitle(t('编辑')).setIcon('pencil').onClick(() => new HabitModal(plugin, full).open()));
	if (full) addCategoryMenu(menu, plugin, { kind: 'habit', path: full.path }, categoryOf(full.tags, plugin.settings.categories), posOf(at));
	menu.addItem((i) => i.setTitle(t('查看打卡记录')).setIcon('bar-chart-2').onClick(() => new HabitStatsDialog(plugin, habit.path).open()));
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
	opts: { onAddTask?: () => void; onAddSchedule?: () => void; onAddSpan?: () => void; onAddSticker?: () => void } = {},
): void {
	if (isMouseEvt(at)) at.preventDefault();
	const menu = new Menu();
	if (opts.onAddTask) menu.addItem((i) => i.setTitle(t('添加待办')).setIcon('plus').onClick(() => opts.onAddTask?.()));
	if (opts.onAddSchedule) menu.addItem((i) => i.setTitle(t('新建日程')).setIcon('clock').onClick(() => opts.onAddSchedule?.()));
	if (opts.onAddSpan) menu.addItem((i) => i.setTitle(t('新建期间')).setIcon('calendar-range').onClick(() => opts.onAddSpan?.()));
	if (opts.onAddSticker) menu.addItem((i) => i.setTitle(t('添加贴纸')).setIcon('image-plus').onClick(() => opts.onAddSticker?.()));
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
	focusMenu(menu, plugin, { kind: 'schedule', schedule: s });
	if (opts.onEdit) menu.addItem((i) => i.setTitle(t('编辑')).setIcon('pencil').onClick(() => opts.onEdit?.()));
	menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => void openLine(plugin.app, path, s.line)));
	menu.addItem((i) => i.setTitle(t('重复')).setIcon('repeat').onClick(() => {
		const retained = plugin.index.retainedScheduleRule(s);
		openRepeatMenu(plugin, s.series?.rule ?? retained?.rule, pos, (rule) => void plugin.actions.setScheduleRepeat(s, path, rule, retained));
	}));
	addCategoryMenu(menu, plugin, { kind: 'schedule', schedule: s, path }, plugin.projects.categoryFor(s.title, plugin.settings.categories, path), pos);
	menu.addItem((i) => i.setTitle(t('归到项目…')).setIcon('folder-kanban').onClick(() => pickProject(plugin,
		(target, create) => void plugin.actions.setScheduleProject(s, path, target, (n) => !!plugin.projects.resolve(n, path), create))));
	const owner = plugin.projects.ofText(s.title, path);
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
	if (plugin.index.ready === false && !plugin.index.canChangeSpan(dates)) {
		menu.addItem(i => i.setTitle(t('日记没读全，暂时无法修改整段期间')).setDisabled(true));
		menu.addItem(i => i.setTitle(t('重试')).setIcon('refresh-cw').onClick(() => plugin.index.retryFailed()));
		menu.addItem(i => i.setTitle(t('打开日记')).setIcon('file-text').onClick(() => void plugin.actions.openDaily(date)));
		showMenu(menu, at);
		return;
	}
	if (opts.onRename) menu.addItem((i) => i.setTitle(t('改名')).setIcon('pencil').onClick(() => opts.onRename?.(dates)));
	menu.addItem((i) => i.setTitle(t('打开日记')).setIcon('file-text').onClick(() => void plugin.actions.openDaily(date)));
	addCategoryMenu(menu, plugin, { kind: 'span', name, dates }, plugin.projects.spanCategory(parsed, plugin.settings.categories), posOf(at));
	addTravelItems(menu, plugin, name, dates);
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

function durationLabel(minutes: number): string {
	return (minutes >= 60 ? Math.floor(minutes / 60) + 'h' : '') + (minutes % 60 || !minutes ? minutes % 60 + 'm' : '');
}

export function actualLabel(s: Schedule): string {
	const ranges = s.actualRanges;
	if (!ranges?.length) return '';
	return t('实 {time}', { time: ranges.length > 1 ? durationLabel(scheduleMinutes(s)) : `${ranges[0]!.start}–${ranges[0]!.end}` });
}

export function scheduleComparison(s: Schedule): string | undefined {
	if (!s.actualRanges?.length) return;
	return t('计划 {plan}（{budget}） · 实际 {actual}（{spent}）', {
		plan: s.start + (s.end ? '–' + s.end : ''), budget: durationLabel(plannedMinutes(s)),
		actual: s.actualRanges.map((r) => `${r.start}–${r.end}`).join(', '), spent: durationLabel(scheduleMinutes(s)),
	});
}

const LEAD_LINK = /^\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]\s+(.+?)\s*$/;
const TRAIL_LINK = /^(.+?)\s+\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]\s*$/;
const ONLY_LINK = /^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/;

/** 待办给人看的文字：定颜色的分类标签不显示，其余标签拿出来画胶囊；只管显示，编辑和写回仍用原文。 */
export function taskParts(task: Pick<Task, 'description' | 'display' | 'due' | 'project'>, categories: readonly Category[]): DisplayTags {
	return displayTags(task.display || (task.due ? task.project ?? '' : task.description), categories);
}

type ScheduleSource = Pick<Schedule, 'title' | 'path'>;
export type ProjectSource = Task | ScheduleSource | string;

function projectOf(projects: Projects, source: ProjectSource): Project | undefined {
	if (typeof source !== 'string') {
		return 'title' in source ? projects.ofText(source.title, source.path) : projects.ofTask(source);
	}
	// 只有标题时，优先采用「归到项目」写在末尾的明确主页路径，避免前面的正文短链抢占。
	const target = TRAIL_LINK.exec(source)?.[2]?.trim();
	const exact = target?.includes('/') ? projects.byPath(target.replace(/\.md$/i, '') + '.md') : undefined;
	return exact ?? projects.ofText(source);
}

/** 只拆出与圆点指向同一主页的首尾链接，其余链接留在正文。 */
export function scheduleParts(source: ScheduleSource | string, projects?: Projects, categories: readonly Category[] = []): { text: string; project?: string; tags: string[]; link?: string } {
	const rawTitle = typeof source === 'string' ? source : source.title;
	const path = typeof source === 'string' ? undefined : source.path;
	const { text: title, tags } = displayTags(rawTitle, categories);
	// 标题只剩一条内链（LexVoice 会议日程 `[[纪要路径|会议标题]] [[关联项目]]`）：显示别名，点了打开那篇纪要
	const withLink = (r: { text: string; project?: string; tags: string[] }, rest: string) => {
		const only = ONLY_LINK.exec(rest.trim());
		// 项目自己的链接仍走项目徽章，不当成纪要
		return only && !projects?.resolve(only[1]!.split('#')[0]!.trim(), path) ? { ...r, link: only[1]!.trim() } : r;
	};
	if (projects) {
		const owner = projectOf(projects, source);
		const trail = TRAIL_LINK.exec(title);
		if (owner && trail && trail[1]!.trim() && projects.resolve(trail[2]!, path)?.path === owner.path) {
			return withLink({ text: plainLinks(trail[1]!.trim(), projects, path), project: trail[3] ?? owner.shortName, tags }, trail[1]!);
		}
		const lead = LEAD_LINK.exec(title);
		if (owner && lead && lead[3]!.trim() && projects.resolve(lead[1]!, path)?.path === owner.path) {
			return withLink({ text: plainLinks(lead[3]!.trim(), projects, path), project: lead[2] ?? owner.shortName, tags }, lead[3]!);
		}
	}
	return withLink({ text: plainLinks(title, projects, path), tags }, title);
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
export function projectMark(plugin: LexDaysPlugin, source: ProjectSource): { name: string; tone: string } | null {
	const project = projectOf(categoryProjects(plugin), source);
	if (!project) return null;
	return { name: project.shortName, tone: `lp-pc-${categoryTone(projectCategory(project, plugin.settings.categories))}` };
}

/** 点项目圆点：直接进那个项目的详情页；认不到项目就什么都不做，点击照常往下传 */
export function openProjectOf(plugin: LexDaysPlugin, source: ProjectSource, e: Event): void {
	const project = projectOf(plugin.projects, source);
	if (!project) return;
	e.stopPropagation();
	e.preventDefault();
	void plugin.openProject(project.path);
}

export function pickTaskProject(plugin: LexDaysPlugin, task: Task): void {
	pickProject(plugin, (target, create) => void plugin.actions.setTaskProject(task, target, (n) => !!plugin.projects.resolve(n, task.path), create));
}

export function pickProject(plugin: LexDaysPlugin, done: ChooseProject): void {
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
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
		this.value = initial;
		this.startVal = opts.start ?? '';
		this.endVal = opts.end ?? '';
	}

	private offKeyboard: (() => void) | null = null;
	onOpen(): void {
		this.dates.destroy();
		this.setTitle(this.opts.title ?? t('改日期'));
		this.offKeyboard?.();
		this.offKeyboard = modalKeyboard(this.modalEl);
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
		this.offKeyboard?.();
		this.offKeyboard = null;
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
