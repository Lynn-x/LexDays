<script lang="ts">
	import ReadError from '../ReadError.svelte';
	import TripPin from '../TripPin.svelte';
	import { spanDisplayName, withSpanName, categoryTone } from '../../domain/category';
	// 月视图（native_views.month_view）：一整页，月历占满宽度；下面一条本月目标和习惯，各占一半。
	// 点日期开那天日记；单击待办/日程原地改；空白双击新建待办（单击看周延后 250ms）；空白右键/长按出菜单；横拖几天原地写期间。
	import { onDestroy, tick as nextTick, untrack } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { PlannerView } from '../PlannerView';
	import { PLANNER_VIEW } from '../PlannerView';
	import type { Task } from '../../data/index';
	import { defaultTimes, scheduleKey, schedulePath, type Schedule } from '../../domain/schedule';
	import { goalName, goalProgress, loadMonthlyGoals, monthModel, type MonthDay } from '../../stores/month';
	import { dayDeadlines } from '../../stores/projects';
	import { todayYmd } from '../../domain/dates';
	import { extractPendingNewProjects, projectSuggest } from '../project/linkSuggest';
	import { taskInput } from '../taskInput';
	import type { SectionEntry } from '../../domain/note';
	import { isCancelled, isDone } from '../../domain/task';
	import { addDays } from '../../domain/dates';
	import { t } from '../../i18n';
	import {
		dayMenu, editableTaskText, habitMenu, habitTone, icon, longpress, openLine, periodicEntryMenu, schedTone, scheduleMenu, scheduleParts, taskParts,
		spanMenu, taskMenu, taskTone, toneOf, type MenuTrigger, openProjectOf } from '../shared';
	import { HabitModal } from '../today/HabitModal';
	import { dropOn, endDrag, isDragging, startDrag, startDragSchedule } from '../drag';
	import { inPending, pending, startPending } from '../range.svelte';
	import PendingInput from './PendingInput.svelte';
	import RepeatButton from '../RepeatButton.svelte';
	import TimeInput from '../TimeInput.svelte';
	import MoodSticker from '../MoodSticker.svelte';
	import ProjectDot from '../ProjectDot.svelte';
	import SchedTitle from '../SchedTitle.svelte';
	import SubBadge from '../SubBadge.svelte';
	import ExternalSched from './ExternalSched.svelte';
	import TagPills from '../TagPills.svelte';
	import TaskTitle from '../TaskTitle.svelte';
	import StickerStampStack, { STICKER_BUTTON } from '../stickers/StickerStampStack.svelte';
	import MediaPosters from '../media/Posters.svelte';
	import type { MediaItem } from '../../domain/media';
	import { importStickerFiles, openDayStickerPicker } from '../stickers/popovers';
	import { hasFileTransfer, isEditableTarget, readStickersByDate } from '../stickers/shared';
	import type { StickerItem } from '../../domain/stickers';

	let { plugin, view, anchor, tick, onWeek, readonly = false, initialGoals, picked = null, narrow = false }:
		{ plugin: LexDaysPlugin; view?: PlannerView; anchor: string; tick: number; onWeek?: (d: string) => void; readonly?: boolean; initialGoals?: SectionEntry[];
			/** 随便翻一天抽中的那天：格子标出来 */
			picked?: string | null;
			/** 窄栏（手机）：每周按自己的内容定高，空周压矮、忙的一周不被截（审查 B5） */
			narrow?: boolean } = $props();
	/** 那天读完的书影音（设置 → 外观可关；示例期间不显示） */
	function mediaOn(date: string): MediaItem[] {
		void tick;
		return plugin.settings.mediaEnabled === false || plugin.settings.mediaPosters === false || plugin.index.sandboxed ? [] : plugin.media?.finishedOn(date) ?? [];
	}
	// 窄栏和只读导出仍按原样和照片一起排在格底。
	const coverInHeader = $derived(!narrow && !readonly);

	const m = $derived.by(() => { void tick; return monthModel(plugin, anchor, { unlimited: readonly }); });

	// 本月目标统一读取原行快照；纸面最多展示 3 条，导出只读展示全部。
	let goalState = $state<{ path: string; entries: SectionEntry[] }>(untrack(() => ({ path: m.monthlyPath, entries: initialGoals ?? [] })));
	let goalSeq = 0;
	let goalMissing = $state<string[]>([]);

	async function reloadGoals(targetAnchor = anchor) {
		const req = ++goalSeq;
		const missing: string[] = [];
		const entries = await loadMonthlyGoals(plugin, targetAnchor, missing);
		if (req !== goalSeq || targetAnchor !== anchor) return;
		goalMissing = missing;
		goalState = { path: monthModel(plugin, anchor).monthlyPath, entries };
	}

	$effect(() => {
		void tick;
		const curAnchor = anchor;
		const curPath = m.monthlyPath;
		if (plugin.index.sandboxed) {
			goalSeq++;
			goalState = { path: curPath, entries: [] };
			return;
		}
		if (readonly && initialGoals !== undefined) {
			goalSeq++;
			goalState = { path: curPath, entries: initialGoals };
			return;
		}
		void reloadGoals(curAnchor);
	});

	const gkey = (entry: SectionEntry) => `${entry.line}:${entry.raw}`;
	const goals = $derived.by(() => {
		void tick;
		const entries = !plugin.index.sandboxed && goalState.path === m.monthlyPath ? goalState.entries : [];
		return (readonly ? entries : entries.slice(0, 3)).map((entry) => {
			const g = goalName(entry.text);
			const p = g.project ? goalProgress(plugin, m.first, m.last, g.project) : { done: 0, total: 0 };
			return { entry, name: g.name, ...p };
		});
	});
	let editGoalKey = $state<string | null>(null);
	let editGoalVal = $state('');
	let editGoalNewProjects = new Set<string>();
	let goalBusy = $state(false);

	const tkey = (x: Task) => `${x.path}:${x.line}`;
	const skey = scheduleKey;

	// 原地编辑状态
	let editTaskKey = $state<string | null>(null);
	let editTaskVal = $state('');
	const editInput = taskInput();
	let editTaskNewProjects = new Set<string>();
	let draftDate = $state<string | null>(null);
	let draftVal = $state('');
	let draftNewProjects = new Set<string>();
	let taskBusy = false;
	let busyRows = $state<Record<string, boolean>>({});

	let choosingRepeat = $state(false);
	let schedDraft = $state<{ rule?: string; date: string; start: string; end: string; title: string } | null>(null);
	let schedEdit = $state<{ key: string; s: Schedule; path: string; start: string; end: string; title: string } | null>(null);
	let schedNewProjects = new Set<string>();
	let schedBusy = false;
	const today = $derived.by(() => { void tick; return todayYmd(); });

	let spanRename = $state<{ name: string; dates: string[]; value: string } | null>(null);

	// 单击跳周延后 250ms 以区分双击新建待办
	let weekTimer: number | null = null;
	onDestroy(() => {
		if (weekTimer !== null) window.clearTimeout(weekTimer);
	});

	function cancelWeekTimer() {
		if (weekTimer !== null) { window.clearTimeout(weekTimer); weekTimer = null; }
	}

	function focusEl(node: HTMLInputElement) {
		window.setTimeout(() => {
			node.focus();
			node.setSelectionRange(node.value.length, node.value.length);
		}, 0);
	}

	function clearInline() {
		editTaskKey = null;
		editTaskNewProjects = new Set();
		draftDate = null;
		draftVal = '';
		draftNewProjects = new Set();
		schedDraft = null;
		schedEdit = null;
		schedNewProjects = new Set();
		spanRename = null;
		editGoalKey = null;
		editGoalNewProjects = new Set();
	}

	async function toggleGoal(entry: SectionEntry) {
		if (plugin.index.sandboxed || goalBusy) return;
		goalBusy = true;
		try {
			await plugin.actions.changePeriodicEntry('monthly', m.monthlyPath, entry, { checked: !entry.checked });
			await reloadGoals();
		} finally { goalBusy = false; }
	}

	function startEditGoal(entry: SectionEntry) {
		if (plugin.index.sandboxed || goalBusy) return;
		cancelWeekTimer();
		clearInline();
		editGoalKey = gkey(entry);
		editGoalVal = entry.text;
	}

	async function commitEditGoal(entry: SectionEntry) {
		if (goalBusy || editGoalKey !== gkey(entry)) return;
		const next = editGoalVal.trim();
		const newProjects = extractPendingNewProjects(next, editGoalNewProjects);
		editGoalKey = null;
		editGoalNewProjects = new Set();
		if (!next || next === entry.text.trim()) return;
		goalBusy = true;
		try {
			await plugin.actions.changePeriodicEntry('monthly', m.monthlyPath, entry, { text: next }, newProjects);
			await reloadGoals();
		} finally { goalBusy = false; }
	}

	async function removeGoal(entry: SectionEntry) {
		if (plugin.index.sandboxed || goalBusy) return;
		editGoalKey = null;
		goalBusy = true;
		try {
			await plugin.actions.changePeriodicEntry('monthly', m.monthlyPath, entry, { remove: true });
			await reloadGoals();
		} finally { goalBusy = false; }
	}

	async function toggleTask(task: Task) {
		const k = tkey(task);
		if (busyRows[k]) return;
		busyRows = { ...busyRows, [k]: true };
		try { await plugin.actions.toggle(task); }
		finally {
			const next = { ...busyRows };
			delete next[k];
			busyRows = next;
		}
	}

	function startEditTask(task: Task) {
		if (isDone(task.status) || isCancelled(task.status)) return;
		cancelWeekTimer();
		clearInline();
		editTaskKey = tkey(task);
		editTaskVal = editableTaskText(task);
	}

	async function commitEditTask(task: Task) {
		if (taskBusy || editTaskKey !== tkey(task)) return;
		const v = editTaskVal.trim();
		const orig = editableTaskText(task).trim();
		const newProjects = extractPendingNewProjects(v, editTaskNewProjects);
		editTaskKey = null;
		editTaskNewProjects = new Set();
		if (!v || v === orig) return;
		taskBusy = true;
		const origins = editInput.read(v);
		try { await plugin.actions.editTaskText(task, v, newProjects.length ? { newProjects, origins } : origins); } finally { taskBusy = false; }
	}

	function startDraft(date: string) {
		cancelWeekTimer();
		clearInline();
		draftDate = date;
		draftVal = '';
	}

	async function commitDraft(thenNew: boolean) {
		if (taskBusy || !draftDate) return;
		const date = draftDate;
		const v = draftVal.trim();
		const newProjects = extractPendingNewProjects(v, draftNewProjects);
		draftNewProjects = new Set();
		if (!v) { draftDate = null; draftVal = ''; return; }
		taskBusy = true;
		const ok = await plugin.actions.addTask(date, v, newProjects.length ? { newProjects } : undefined);
		draftDate = ok && thenNew ? date : null;
		draftVal = '';
		await nextTick();
		taskBusy = false;
	}

	function startNewSched(date: string) {
		cancelWeekTimer();
		clearInline();
		const { start, end } = defaultTimes();
		schedDraft = { date, start, end, title: '' };
	}

	function startEditSched(s: Schedule) {
		const path = schedulePath(s, plugin.index);
		if (!path) return;
		cancelWeekTimer();
		clearInline();
		schedEdit = { key: skey(s), s, path, start: s.start, end: s.end ?? '', title: s.title };
	}

	async function commitSchedDraft() {
		if (schedBusy || !schedDraft) return;
		const cur = schedDraft;
		const newProjects = extractPendingNewProjects(cur.title, schedNewProjects);
		schedDraft = null;
		schedNewProjects = new Set();
		if (!cur.title.trim()) return;
		schedBusy = true;
		try {
			await plugin.actions.addSchedule(cur.date, {
				start: cur.start || '09:00',
				end: cur.end || undefined,
				title: cur.title.trim(),
			}, { newProjects, rule: cur.rule });
		} finally { schedBusy = false; }
	}

	async function commitSchedEdit() {
		if (schedBusy || !schedEdit) return;
		const cur = schedEdit;
		const newProjects = extractPendingNewProjects(cur.title, schedNewProjects);
		schedEdit = null;
		schedNewProjects = new Set();
		const title = cur.title.trim();
		if (!title) return;
		if (title === cur.s.title && cur.start === cur.s.start && cur.end === (cur.s.end ?? '')) return;
		schedBusy = true;
		try {
			await plugin.actions.editSchedule(cur.s, cur.path, {
				start: cur.start || cur.s.start,
				end: cur.end,
				title,
			}, newProjects.length ? { newProjects } : undefined);
		} finally { schedBusy = false; }
	}

	function schedFocusout(e: FocusEvent, isDraft: boolean) {
		if (choosingRepeat) return;
		const next = e.relatedTarget as Node | null;
		if (next && (e.currentTarget as HTMLElement).contains(next)) return;
		if (!document.hasFocus()) return;
		if (isDraft) void commitSchedDraft();
		else void commitSchedEdit();
	}

	function schedKeydown(e: KeyboardEvent, isDraft: boolean) {
		if (e.isComposing) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			if (isDraft) void commitSchedDraft();
			else void commitSchedEdit();
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			if (isDraft) schedDraft = null;
			else schedEdit = null;
		}
	}

	async function commitSpanRename() {
		const r = spanRename;
		spanRename = null;
		if (!r) return;
		const next = r.value.trim();
		if (next && next !== spanDisplayName(r.name)) await plugin.actions.renameSpan(r.name, withSpanName(r.name, next), r.dates);
	}

	const BLANK_IGNORE = `.lp-mt, .lp-pj-deadline, .lp-n, .lp-sched, .lp-sched-edit, .lp-more, .lp-pending, .lp-md-posters, ${STICKER_BUTTON}, input, textarea`;
	const stickersByDate = $derived(plugin.index.sandboxed ? new Map() : readStickersByDate(plugin));
	const habitCountCol = $derived(m.habits.some((h) => h.target !== undefined) ? '3.4em' : '2em');
	let monthEl = $state<HTMLElement | null>(null);
	let hoverDateYmd: string | null = null;

	$effect(() => {
		if (readonly) return;
		const doc = monthEl?.ownerDocument;
		if (!doc) return;
		const onPaste = (e: ClipboardEvent) => {
			if (!hoverDateYmd || !plugin.stickers || isEditableTarget(e.target) || !e.clipboardData) return;
			const files = plugin.stickers.transferredPhotos(e.clipboardData, 'clipboard');
			if (!files.length) return;
			e.preventDefault();
			void importStickerFiles(plugin, files, { date: hoverDateYmd });
		};
		doc.addEventListener('paste', onPaste);
		return () => doc.removeEventListener('paste', onPaste);
	});

	function openBlankMenu(date: string, at: MenuTrigger, target: EventTarget | null) {
		if ((target as HTMLElement | null)?.closest(BLANK_IGNORE)) return;
		cancelWeekTimer();
		dayMenu(plugin, date, at, {
			onAddTask: () => startDraft(date),
			onAddSchedule: () => startNewSched(date),
			onAddSpan: () => { clearInline(); startPending([date], plugin); },
			onAddSticker: () => openDayStickerPicker(plugin, date, at, (target as HTMLElement | null)?.ownerDocument ?? activeDocument),
		});
	}

	// 按住拖过几天：在月历上原地拖出一条荧光笔，直接写期间
	let selStart = $state<string | null>(null);
	let selEnd = $state<string | null>(null);
	const inSel = (d: string) => {
		if (!selStart || !selEnd) return false;
		const [a, b] = selStart <= selEnd ? [selStart, selEnd] : [selEnd, selStart];
		return d >= a && d <= b;
	};
	// 触屏点一下某天空白处：和鼠标单击一样跳到那一周（手机上那一周按天竖排、这天滚到眼前，看得到当天全部内容）；
	// 手指拖动、长按菜单不算点
	let tap: { date: string; x: number; y: number; at: number } | null = null;
	function down(e: PointerEvent, d: MonthDay) {
		if (e.pointerType === 'touch') {
			tap = (e.target as HTMLElement).closest(BLANK_IGNORE) ? null : { date: d.date, x: e.clientX, y: e.clientY, at: e.timeStamp };
			return;
		}
		if (e.button !== 0 || (e.target as HTMLElement).closest(BLANK_IGNORE)) return;
		selStart = d.date;
		selEnd = d.date;
	}
	function enter(d: MonthDay) {
		if (selStart) selEnd = d.date;
	}
	function up(d: MonthDay, e?: PointerEvent) {
		if (tap) {
			const t0 = tap;
			tap = null;
			if (e && t0.date === d.date && Math.hypot(e.clientX - t0.x, e.clientY - t0.y) < 10 && e.timeStamp - t0.at < 400) {
				cancelWeekTimer();
				weekTimer = window.setTimeout(() => { weekTimer = null; onWeek?.(d.date); }, 250);
			}
			return;
		}
		if (!selStart) return;
		const [a, b] = selStart <= d.date ? [selStart, d.date] : [d.date, selStart];
		selStart = null;
		selEnd = null;
		if (a === b) {
			// 单击延后 250ms 跳周；若 250ms 内双击则取消跳周并新建待办
			cancelWeekTimer();
			weekTimer = window.setTimeout(() => {
				weekTimer = null;
				onWeek?.(a);
			}, 250);
			return;
		}
		cancelWeekTimer();
		clearInline();
		const dates: string[] = [];
		for (let x = a; x <= b; x = addDays(x, 1)) dates.push(x);
		startPending(dates, plugin);
	}

	function onBlankDblClick(e: MouseEvent, d: MonthDay) {
		if ((e.target as HTMLElement).closest(BLANK_IGNORE)) return;
		e.stopPropagation();
		startDraft(d.date);
	}

	let dropDate = $state<string | null>(null);

	function hoverDate(e: MouseEvent, d: MonthDay) {
		if (!d.dailyPath || !view) return;
		plugin.app.workspace.trigger('hover-link', { event: e, source: PLANNER_VIEW, hoverParent: view, targetEl: e.currentTarget, linktext: d.dailyPath, sourcePath: '' });
	}
</script>

<svelte:window onpointerup={readonly ? undefined : () => { if (selStart && selEnd) { selStart = null; selEnd = null; } }} />

{#if !readonly}<ReadError missing={goalMissing} retry={() => reloadGoals()} />{/if}
<div class="lp-spread" bind:this={monthEl}>
	<div class="lp-page is-single">
		<div class="lp-cal2" class:is-desktop={coverInHeader} style:grid-template-rows={`auto repeat(${m.rows.length}, ${readonly || narrow ? 'auto' : 'minmax(min-content, 1fr)'})`}>
			<div class="lp-mrow is-head"><div></div>{#each m.head as h, i (i)}<div class="h">{h}</div>{/each}</div>
			{#each m.rows as row (row.days[0]!.date)}
				{@const pc = readonly ? [] : row.days.map((d, i) => (inPending(d.date) ? i : -1)).filter((i) => i >= 0)}
				{@const lanes = row.lanes + (pc.length ? 1 : 0) + row.schedLanes}
				<div class="lp-mrow" style:grid-template-rows={`auto ${'auto '.repeat(lanes)}1fr`}>
					<div class="wk" style="grid-row: 1 / -1">W{row.wk}</div>
					{#each row.days as d, c (d.date)}
						{@const dayMedia = mediaOn(d.date)}
						{@const cls = `${d.inMonth ? '' : ' is-out'}${!readonly && inSel(d.date) ? ' is-range' : ''}${!readonly && dropDate === d.date ? ' is-range' : ''}${picked === d.date || (narrow && !readonly && draftDate === d.date) ? ' is-picked' : ''}`}
						<div class={`dh${cls}`} style:grid-column={c + 2} role="gridcell" tabindex="-1"
							onpointerdown={readonly ? undefined : (e) => down(e, d)} onpointerenter={readonly ? undefined : () => enter(d)} onpointerup={readonly ? undefined : (e) => { e.stopPropagation(); up(d, e); }}
							ondblclick={readonly ? undefined : (e) => onBlankDblClick(e, d)}
							oncontextmenu={readonly ? undefined : (e) => openBlankMenu(d.date, e, e.target)}
							use:longpress={readonly ? null : (pos, e) => openBlankMenu(d.date, pos, e.target)}
							ondragover={readonly ? undefined : (e) => { if (isDragging() || hasFileTransfer(e.dataTransfer)) { e.preventDefault(); dropDate = d.date; } }}
							ondragleave={readonly ? undefined : () => { if (dropDate === d.date) dropDate = null; }}
							ondrop={readonly ? undefined : (e) => {
								e.preventDefault();
								dropDate = null;
								if (hasFileTransfer(e.dataTransfer) && plugin.stickers) {
									const files = plugin.stickers.transferredPhotos(e.dataTransfer!, 'file');
									if (files.length) void importStickerFiles(plugin, files, { date: d.date });
									return;
								}
								dropOn(plugin, d.date);
							}}>
							<span class="lp-n {d.cls}" role="link" tabindex="-1" onmouseover={readonly ? undefined : (e) => hoverDate(e, d)} onfocus={readonly ? undefined : () => {}}
								onclick={readonly ? undefined : (e) => void plugin.actions.openDaily(d.date, e.ctrlKey || e.metaKey)} onkeydown={readonly ? undefined : () => {}}>{d.n}</span>
							{#if d.lunar}<span class="lp-lu">{d.lunar}</span>{/if}
							{#if coverInHeader && dayMedia.length}
								<span class="lp-mday-media">
									<MediaPosters {plugin} items={dayMedia} max={1} variant="month" />
								</span>
							{/if}
							{#if d.mood}<MoodSticker kind={d.mood.kind} label={d.mood.label} date={d.date} compact />{/if}
						</div>
						{@const dayStickers = stickersByDate.get(d.date) ?? []}
						{@const coverAtFoot = !coverInHeader && dayMedia.length > 0}
						{@const showSticker = dayStickers.some((i: StickerItem) => i.selected)}
						<div class={`dc${cls}`} class:has-foot={showSticker || !coverInHeader} style:grid-column={c + 2} style:grid-row={`${2 + lanes} / span 1`} role="gridcell" tabindex="-1"
							onpointerdown={readonly ? undefined : (e) => down(e, d)} onpointerenter={readonly ? undefined : () => enter(d)} onpointerup={readonly ? undefined : (e) => { e.stopPropagation(); up(d, e); }}
							onmouseenter={readonly ? undefined : () => { hoverDateYmd = d.date; }} onmouseleave={readonly ? undefined : () => { if (hoverDateYmd === d.date) hoverDateYmd = null; }}
							ondblclick={readonly ? undefined : (e) => onBlankDblClick(e, d)}
							oncontextmenu={readonly ? undefined : (e) => openBlankMenu(d.date, e, e.target)}
							use:longpress={readonly ? null : (pos, e) => openBlankMenu(d.date, pos, e.target)}
							ondragover={readonly ? undefined : (e) => { if (isDragging() || hasFileTransfer(e.dataTransfer)) { e.preventDefault(); dropDate = d.date; } }}
							ondragleave={readonly ? undefined : () => { if (dropDate === d.date) dropDate = null; }}
							ondrop={readonly ? undefined : (e) => {
								e.preventDefault();
								dropDate = null;
								if (hasFileTransfer(e.dataTransfer) && plugin.stickers) {
									const files = plugin.stickers.transferredPhotos(e.dataTransfer!, 'file');
									if (files.length) void importStickerFiles(plugin, files, { date: d.date });
									return;
								}
								dropOn(plugin, d.date);
							}}>
							{#each d.schedules as s (skey(s))}
								{#if !readonly && schedEdit?.key === skey(s)}
									<div class="lp-sched-edit" role="group" onfocusout={(e) => schedFocusout(e, false)} onpointerdown={(e) => e.stopPropagation()}>
										<TimeInput bind:value={schedEdit.start} label={t('开始')} onkeydown={(e) => schedKeydown(e, false)} />
										<span class="lp-time-sep">–</span>
										<TimeInput bind:value={schedEdit.end} label={t('结束')} allowEnd24 onkeydown={(e) => schedKeydown(e, false)} />
										<input type="text" bind:value={schedEdit.title} placeholder={t('名称')} use:focusEl
											use:projectSuggest={{ plugin, sourcePath: schedEdit.path, onApply: (next, created) => { if (schedEdit) schedEdit.title = next; if (created) schedNewProjects.add(created); } }}
											onkeydown={(e) => schedKeydown(e, false)} />
									</div>
								{:else}
									{@const lbl = scheduleParts(s, plugin.projects, plugin.settings.categories)}
									<div class="lp-sched {schedTone(plugin, s.title, s.path)}" title={readonly ? undefined : `${s.start}${s.end ? `–${s.end}` : ''} ${lbl.text}`.trim()} role="button" tabindex={readonly ? -1 : 0} draggable={!readonly}
										onclick={readonly ? undefined : (e) => { e.stopPropagation(); startEditSched(s); }}
										onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startEditSched(s)}
										ondragstart={readonly ? undefined : (e) => startDragSchedule(e, plugin, s)} ondragend={readonly ? undefined : endDrag}
										oncontextmenu={readonly ? undefined : (e) => scheduleMenu(plugin, s, e, { onEdit: () => startEditSched(s) })}
										use:longpress={readonly ? null : (pos) => scheduleMenu(plugin, s, pos, { onEdit: () => startEditSched(s) })}>
										<b>{s.start}</b><span class="t"><SchedTitle {plugin} text={lbl.text} link={lbl.link} sourcePath={s.path ?? ''} {readonly} />{#if s.series}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}<TagPills {plugin} tags={lbl.tags} /></span>{#if lbl.project}<ProjectDot {plugin} source={s} name={lbl.project} {readonly} />{/if}
									</div>
								{/if}
							{/each}
							<!-- 外部日历的日程：只读，一行一条，多的收成 +n -->
							{#each d.external as ev (ev.key)}<ExternalSched {ev} date={d.date} {readonly} />{/each}
							{#if d.extMore}<div class="lp-ext-more">+{d.extMore}</div>{/if}
							{#if !readonly && schedDraft?.date === d.date}
								<div class="lp-sched-edit" role="group" onfocusout={(e) => schedFocusout(e, true)} onpointerdown={(e) => e.stopPropagation()}>
									<TimeInput bind:value={schedDraft.start} label={t('开始')} onkeydown={(e) => schedKeydown(e, true)} />
									<span class="lp-time-sep">–</span>
									<TimeInput bind:value={schedDraft.end} label={t('结束')} allowEnd24 onkeydown={(e) => schedKeydown(e, true)} />
									<input type="text" bind:value={schedDraft.title} placeholder={t('名称')} use:focusEl
										use:projectSuggest={{ plugin, sourcePath: d.dailyPath, onApply: (next, created) => { if (schedDraft) schedDraft.title = next; if (created) schedNewProjects.add(created); } }}
										onkeydown={(e) => schedKeydown(e, true)} />
										<RepeatButton {plugin} bind:rule={schedDraft.rule} bind:choosing={choosingRepeat} />
								</div>
							{/if}
							{#if d.inMonth}
								{#each dayDeadlines(plugin, d.date, today) as dl (dl.project.path)}
									<div class="lp-pj-deadline is-compact lp-pc-{categoryTone(dl.category)}" class:is-over={dl.overdue} role="button" tabindex={readonly ? -1 : 0}
										onclick={readonly ? undefined : (e) => { e.stopPropagation(); cancelWeekTimer(); void plugin.openProject(dl.project.path); }}
										onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && void plugin.openProject(dl.project.path)}>
										<span class="lp-pj-flag is-solid" use:icon={'flag'} aria-hidden="true"></span>
										<span class="lp-pj-deadline-tx">{t('{p} 截止', { p: dl.project.shortName })}</span>
									</div>
								{/each}
							{/if}
							{#each d.tasks as task, i (tkey(task))}
								{@const done = isDone(task.status)}
								{@const shown = taskParts(task, plugin.settings.categories)}
								{@const cancel = isCancelled(task.status)}
								<div class="lp-mt {taskTone(plugin, task)}" class:is-done={done} class:is-cancel={cancel} class:is-editing={!readonly && editTaskKey === tkey(task)}
									draggable={!readonly && editTaskKey !== tkey(task)} role="listitem"
									ondragstart={readonly ? undefined : (e) => startDrag(e, task)} ondragend={readonly ? undefined : endDrag}
									oncontextmenu={readonly ? undefined : (e) => taskMenu(plugin, task, e)}
									use:longpress={readonly ? null : (pos) => taskMenu(plugin, task, pos)}>
									<input type="checkbox" class="task-list-item-checkbox" checked={done || cancel} data-task={cancel ? '-' : undefined}
										disabled={readonly || !!busyRows[tkey(task)]}
										aria-label={done || cancel ? t('标为没做完') : t('做完')}
										onclick={readonly ? undefined : (e) => { e.preventDefault(); e.stopPropagation(); void toggleTask(task); }} />
									{#if !readonly && editTaskKey === tkey(task)}
										<input class="lp-edit lp-ink" type="text" bind:value={editTaskVal} use:editInput.track use:focusEl
											use:projectSuggest={{ plugin, sourcePath: task.path, onApply: (next, created, caret, range) => { editInput.replace(next, caret, range); editTaskVal = next; if (created) editTaskNewProjects.add(created); } }}
											onpointerdown={(e) => e.stopPropagation()}
											onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitEditTask(task); } if (e.key === 'Escape') { e.preventDefault(); editTaskKey = null; } }}
											onblur={() => void commitEditTask(task)} />
									{:else}
										{#if task.milestone}
											<span class="lp-pj-flag" class:is-clickable={!readonly} role="button" tabindex="-1" aria-label={t('里程碑')} use:icon={'flag'}
												onclick={readonly ? undefined : (e) => { cancelWeekTimer(); openProjectOf(plugin, task, e); }}
												onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && openProjectOf(plugin, task, e)}></span>
										{/if}
										<span role="textbox" tabindex={readonly ? -1 : 0} aria-readonly={readonly ? 'true' : 'false'} class="lp-ink"
											onclick={readonly ? undefined : (e) => { e.stopPropagation(); startEditTask(task); }}
											onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startEditTask(task)}><TaskTitle {plugin} text={shown.text} sourcePath={task.path} {readonly} /><TagPills {plugin} tags={shown.tags} />{#if task.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}</span>
										<SubBadge {task} />
										{#if !readonly && i === d.tasks.length - 1 && d.more > 0}<span class="lp-more" role="button" tabindex="-1" onclick={(e) => { e.stopPropagation(); cancelWeekTimer(); onWeek?.(d.date); }} onkeydown={() => {}}>+{d.more}</span>{/if}
									{/if}
								</div>
							{/each}
							{#if !readonly && draftDate === d.date}
								<div class="lp-mt is-editing">
									<input type="checkbox" class="task-list-item-checkbox" disabled />
									<input class="lp-edit lp-ink" type="text" bind:value={draftVal} use:focusEl
										use:projectSuggest={{ plugin, sourcePath: d.dailyPath, onApply: (next, created) => { draftVal = next; if (created) draftNewProjects.add(created); } }}
										onpointerdown={(e) => e.stopPropagation()}
										onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitDraft(true); } if (e.key === 'Escape') { e.preventDefault(); draftDate = null; draftVal = ''; } }}
										onblur={() => void commitDraft(false)} />
								</div>
							{/if}
							{#if coverAtFoot || showSticker}
								<!-- 格子底部一行：左边书影音封面章，右边贴纸，并排各自缩放，窄屏也不互相压住 -->
								<div class="lp-mcell-foot">
									{#if coverAtFoot}
										<MediaPosters {plugin} items={dayMedia} max={1} variant="month" {readonly} />
									{/if}
									{#if showSticker}
										<div class="lp-mcell-sticker">
											<StickerStampStack {plugin} items={dayStickers} size={256} variant="month" fit {readonly} />
										</div>
									{/if}
								</div>
							{/if}
						</div>
					{/each}
					{#each row.spans as sp (sp.name + sp.start)}
						<div class="lp-span lp-hl {toneOf(plugin, sp.name)}" class:is-start={!sp.contL} class:is-end={!sp.contR} class:is-one={sp.start === sp.end && !sp.contL && !sp.contR} role="listitem"
							oncontextmenu={readonly ? undefined : (e) => spanMenu(plugin, sp.name, row.days[sp.start]!.date, e, { onRename: (dates) => { clearInline(); spanRename = { name: sp.name, dates, value: spanDisplayName(sp.name) }; } })}
							use:longpress={readonly ? null : (pos) => spanMenu(plugin, sp.name, row.days[sp.start]!.date, pos, { onRename: (dates) => { clearInline(); spanRename = { name: sp.name, dates, value: spanDisplayName(sp.name) }; } })}
							style:grid-column={`${sp.start + 2} / ${sp.end + 3}`} style:grid-row={2 + sp.lane}>
							{#if !readonly && spanRename && spanRename.name === sp.name}
								<input class="lp-pending lp-ink" type="text" bind:value={spanRename.value} use:focusEl
									onpointerdown={(e) => e.stopPropagation()}
									onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitSpanRename(); } if (e.key === 'Escape') { e.preventDefault(); spanRename = null; } }}
									onblur={() => void commitSpanRename()} />
							{:else}
								<span class="lp-ink">{spanDisplayName(sp.name)}</span>
							{/if}
							{#if !sp.contR}<TripPin {plugin} name={sp.name} {readonly} {tick} />{/if}
						</div>
					{/each}
					<!-- 跨天的日程：横跨几格的一条，放在期间下面 -->
					{#each row.scheds as x (x.name)}
						{#if !readonly && schedEdit?.key === skey(x.s)}
							<div class="lp-sched-edit lp-mbar" role="group"
								style:grid-column={`${x.start + 2} / ${x.end + 3}`} style:grid-row={2 + row.lanes + (pc.length ? 1 : 0) + x.lane}
								onfocusout={(e) => schedFocusout(e, false)} onpointerdown={(e) => e.stopPropagation()}>
								<TimeInput bind:value={schedEdit.start} label={t('开始')} onkeydown={(e) => schedKeydown(e, false)} />
								<span class="lp-time-sep">–</span>
								<TimeInput bind:value={schedEdit.end} label={t('结束')} allowEnd24 onkeydown={(e) => schedKeydown(e, false)} />
								<input type="text" bind:value={schedEdit.title} placeholder={t('名称')} use:focusEl
									use:projectSuggest={{ plugin, sourcePath: schedEdit.path, onApply: (next, created) => { if (schedEdit) schedEdit.title = next; if (created) schedNewProjects.add(created); } }}
									onkeydown={(e) => schedKeydown(e, false)} />
							</div>
						{:else}
							{@const lbl = scheduleParts(x.s, plugin.projects, plugin.settings.categories)}
							<div class="lp-sched lp-sbar lp-mbar {schedTone(plugin, x.s.title, x.s.path)}" class:is-cont-l={x.cont} title={readonly ? undefined : `${x.s.start}${x.s.end ? `–${x.s.end}` : ''} ${lbl.text}`.trim()} role="button" tabindex={readonly ? -1 : 0} draggable={!readonly}
								onclick={readonly ? undefined : (e) => { e.stopPropagation(); startEditSched(x.s); }}
								onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startEditSched(x.s)}
								ondragstart={readonly ? undefined : (e) => startDragSchedule(e, plugin, x.s)} ondragend={readonly ? undefined : endDrag}
								oncontextmenu={readonly ? undefined : (e) => scheduleMenu(plugin, x.s, e, { onEdit: () => startEditSched(x.s) })}
								use:longpress={readonly ? null : (pos) => scheduleMenu(plugin, x.s, pos, { onEdit: () => startEditSched(x.s) })}
								style:grid-column={`${x.start + 2} / ${x.end + 3}`} style:grid-row={2 + row.lanes + (pc.length ? 1 : 0) + x.lane}>
								<b>{x.cont ? '→' : x.s.start}</b><span class="t"><SchedTitle {plugin} text={lbl.text} link={lbl.link} sourcePath={x.s.path ?? ''} {readonly} />{#if x.s.series}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}<TagPills {plugin} tags={lbl.tags} /></span>{#if lbl.project}<ProjectDot {plugin} source={x.s} name={lbl.project} {readonly} />{/if}
							</div>
						{/if}
					{/each}
					{#if pc.length}
						{@const pStart = row.days[pc[0]!]!.date === pending.dates![0]}
						{@const pEnd = row.days[pc[pc.length - 1]!]!.date === pending.dates![pending.dates!.length - 1]}
						<div class="lp-span lp-hl is-new lp-pc-{pending.color}" class:is-start={pStart} class:is-end={pEnd} class:is-one={pc.length === 1 && pStart && pEnd} style:grid-column={`${pc[0]! + 2} / ${pc[pc.length - 1]! + 3}`} style:grid-row={2 + row.lanes}>
							{#if pStart}<PendingInput {plugin} />{:else}<span class="lp-ink">{pending.value || '\u00a0'}</span>{/if}
						</div>
					{/if}
				</div>
			{/each}
		</div>
		<div class="lp-mfoot">
			<div>
				<div class="lp-sec">
					<span>{t('本月目标')}</span>
					{#if !readonly}
						<span class="lp-act" role="button" tabindex="0" onclick={() => void plugin.actions.openMonthly(m.first)}
							onkeydown={(e) => e.key === 'Enter' && void plugin.actions.openMonthly(m.first)}>{t('打开月记')}</span>
					{/if}
				</div>
				{#each goals as g (gkey(g.entry))}
					{@const gk = gkey(g.entry)}
					{#if readonly}
						<div class="lp-goal" class:is-done={g.entry.checked} class:no-progress={g.total === 0} role="listitem">
							<input type="checkbox" class="task-list-item-checkbox" checked={g.entry.checked} disabled aria-label={g.entry.checked ? t('标为没做完') : t('做完')} />
							<span class="lp-goal-tx lp-ink">{g.name}</span>
							{#if g.total > 0}
								<div class="bar"><i style:width={`${Math.round((100 * g.done) / g.total)}%`}></i></div>
								<span class="c">{g.done} / {g.total}</span>
							{/if}
						</div>
					{:else}
					<div class="lp-goal" class:is-done={g.entry.checked} class:no-progress={g.total === 0} class:is-editing={editGoalKey === gk}
						role="listitem"
						oncontextmenu={(e) => periodicEntryMenu(plugin, m.monthlyPath, g.entry, e, {
							onToggle: () => void toggleGoal(g.entry),
							onEdit: () => startEditGoal(g.entry),
							onDelete: () => void removeGoal(g.entry),
						})}
						use:longpress={(pos) => periodicEntryMenu(plugin, m.monthlyPath, g.entry, pos, {
							onToggle: () => void toggleGoal(g.entry),
							onEdit: () => startEditGoal(g.entry),
							onDelete: () => void removeGoal(g.entry),
						})}>
						<input type="checkbox" class="task-list-item-checkbox" checked={g.entry.checked}
							disabled={goalBusy}
							aria-label={g.entry.checked ? t('标为没做完') : t('做完')}
							onclick={(e) => { e.preventDefault(); e.stopPropagation(); void toggleGoal(g.entry); }} />
						{#if editGoalKey === gk}
							<input class="lp-edit lp-ink" type="text" bind:value={editGoalVal} use:focusEl
								use:projectSuggest={{ plugin, sourcePath: m.monthlyPath, onApply: (next, created) => { editGoalVal = next; if (created) editGoalNewProjects.add(created); } }}
								onpointerdown={(e) => e.stopPropagation()}
								onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitEditGoal(g.entry); } if (e.key === 'Escape') { e.preventDefault(); editGoalKey = null; } }}
								onblur={() => void commitEditGoal(g.entry)} />
						{:else}
							<span class="lp-goal-tx lp-ink" role="textbox" tabindex="0" aria-readonly="false"
								onclick={() => { if (plugin.index.sandboxed) return; if (g.entry.checked) void openLine(plugin.app, m.monthlyPath, g.entry.line); else startEditGoal(g.entry); }}
								onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); startEditGoal(g.entry); } }}>{g.name}</span>
						{/if}
						{#if g.total > 0}
							<div class="bar"><i style:width={`${Math.round((100 * g.done) / g.total)}%`}></i></div>
							<span class="c">{g.done} / {g.total}</span>
						{/if}
					</div>
					{/if}
				{:else}
					{#if readonly}
						<div class="lp-empty">{t('还没有本月目标')}</div>
					{:else}
						<div class="lp-empty is-action" role="button" tabindex="0"
							onclick={() => void plugin.actions.openMonthly(m.first)}
							onkeydown={(e) => e.key === 'Enter' && void plugin.actions.openMonthly(m.first)}>{t('还没有本月目标')}</div>
					{/if}
				{/each}
			</div>
			<div>
				<div class="lp-sec">
					<span>{t('习惯')}</span>
					{#if !readonly}
						<span class="lp-act" role="button" tabindex="0"
							onclick={() => new HabitModal(plugin).open()}
							onkeydown={(e) => e.key === 'Enter' && new HabitModal(plugin).open()}>{t('新建习惯')}</span>
					{/if}
				</div>
				<div class="lp-hab-list">
				{#each m.habits as h (h.name)}
					<div class="lp-hab {habitTone(plugin, h)}" role="listitem" style:grid-template-columns={`6.5em repeat(${h.cells.length}, 1fr) ${habitCountCol}`}
						oncontextmenu={readonly ? undefined : (e) => habitMenu(plugin, h, e)}
						use:longpress={readonly ? null : (pos) => habitMenu(plugin, h, pos)}>
						<span title={h.name}>{h.name}</span>{#each h.cells as c, i (i)}<i class={c}></i>{/each}<span class="c" class:is-met={h.target !== undefined && h.count >= h.target}>{h.target !== undefined ? `${h.count}/${h.target}` : h.count}</span>
					</div>
				{:else}
					{#if readonly}
						<div class="lp-empty">{t('还没有习惯')}</div>
					{:else}
						<div class="lp-empty is-action" role="button" tabindex="0"
							onclick={() => new HabitModal(plugin).open()}
							onkeydown={(e) => e.key === 'Enter' && new HabitModal(plugin).open()}>{t('还没有习惯')}</div>
					{/if}
				{/each}
				</div>
			</div>
		</div>
	</div>
</div>
