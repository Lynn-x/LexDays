<script lang="ts">
	import TripPin from '../TripPin.svelte';
	import { spanDisplayName, withSpanName, categoryTone } from '../../domain/category';
	// 周视图的一天（native_views.day）：日期、星期、农历；期间、日程、待办、快速笔记；
	// 纸上点哪写哪：单击待办/日程/速记原地改，空白右键/长按出菜单（添加待办/新建日程/新建期间/打开日记）。
	import { tick as nextTick } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { SummaryDraft } from '../../data/actions';
	import type { PlannerView } from '../PlannerView';
	import { PLANNER_VIEW } from '../PlannerView';
	import type { Task } from '../../data/index';
	import { isListSummary, type FileMemo } from '../../domain/note';
	import SummaryLines from '../SummaryLines.svelte';
	import { defaultTimes, scheduleKey, schedulePath, type Schedule } from '../../domain/schedule';
	import type { WeekDay } from '../../stores/week';
	import { weekSource } from '../../stores/labels';
	import { dayDeadlines } from '../../stores/projects';
	import { addDays, todayYmd } from '../../domain/dates';
	import { pendingSegment, pendingSpanWidth, WEEK_GRID_LAYOUT } from '../../domain/spans';
	import { extractPendingNewProjects, projectSuggest } from '../project/linkSuggest';
	import { taskInput } from '../taskInput';
	import { isCancelled, isDone, newTaskLine, setText } from '../../domain/task';
	import { t, words } from '../../i18n';
	import { MOODS } from '../../domain/mood';
	import {
		actualLabel, dayMenu, editableTaskText, icon, longpress, memoMenu, schedTone, scheduleComparison, scheduleMenu, scheduleParts,
		spanMenu, taskMenu, taskParts, taskTone, toneOf, type MenuTrigger, openProjectOf } from '../shared';
	import ProjectDot from '../ProjectDot.svelte';
	import SubBadge from '../SubBadge.svelte';
	import SubItems from '../SubItems.svelte';
	import { isSubOpen, startSubAdd, toggleSubOpen } from '../subState';
	import ExternalSched from './ExternalSched.svelte';
	import TagPills from '../TagPills.svelte';
	import TaskTitle from '../TaskTitle.svelte';
	import SchedTitle from '../SchedTitle.svelte';
	import { dropOn, endDrag, isDragging, startDrag, startDragSchedule } from '../drag';
	import { finishRange, inPending, inRange, pending, range, startPending } from '../range.svelte';
	import PendingInput from './PendingInput.svelte';
	import RepeatButton from '../RepeatButton.svelte';
	import TimeInput from '../TimeInput.svelte';
	import InlineText from '../InlineText.svelte';
	import StickerStampStack, { STICKER_BUTTON } from '../stickers/StickerStampStack.svelte';
	import { importStickerFiles, openDayStickerPicker } from '../stickers/popovers';
	import { hasFileTransfer, isEditableTarget, readStickersByDate, weekStickerSpace } from '../stickers/shared';
	import MediaPosters from '../media/Posters.svelte';

	let dropOver = $state(false);

	let { plugin, view, day, col, readonly = false, tick = 0, picked = null }: { plugin: LexDaysPlugin; view?: PlannerView; day: WeekDay; col?: number; readonly?: boolean; tick?: number;
		/** 随便翻一天抽中的那天：格子标出来 */
		picked?: string | null } = $props();

	const key = (x: Task) => `${x.path}:${x.line}`;
	const skey = scheduleKey;

	let editKey = $state<string | null>(null);
	let editValue = $state('');
	const editInput = taskInput();
	let editNewProjects = new Set<string>();
	/** 正在输入的新待办：anchor＝接在哪条后面（null＝接在那天日记「## 待办」最后）；sub＝按了 Tab，写成上一条的子待办 */
	let draft = $state<{ anchor: Task | null; value: string; sub?: boolean } | null>(null);
	let draftNewProjects = new Set<string>();
	const deadlines = $derived(plugin.index.sandboxed ? [] : dayDeadlines(plugin, day.date, todayYmd()));
	const finishedMedia = $derived.by(() => plugin.settings.mediaEnabled === false || plugin.settings.mediaPosters === false || plugin.index.sandboxed ? [] : plugin.media?.finishedOn(day.date) ?? []);
	const pendingSeg = $derived.by(() => {
		const ds = pending.dates;
		if (readonly || !ds || col === undefined || !ds.includes(day.date)) return null;
		const selected = Array.from({ length: WEEK_GRID_LAYOUT.length }, (_, i) => ds.includes(addDays(day.date, i - col)));
		return pendingSegment(col, selected, WEEK_GRID_LAYOUT.rowBreaks, WEEK_GRID_LAYOUT.foldCols);
	});
	let busy = false;
	let busyRows = $state<Record<string, boolean>>({});

	// 日程原地新建 / 编辑
	let choosingRepeat = $state(false);
	let schedDraft = $state<{ rule?: string; start: string; end: string; title: string } | null>(null);
	let schedEdit = $state<{ key: string; s: Schedule; path: string; start: string; end: string; title: string } | null>(null);
	let schedNewProjects = new Set<string>();
	let schedBusy = false;

	// 期间原地改名
	let spanRename = $state<{ name: string; dates: string[]; value: string } | null>(null);

	// 快速笔记原地编辑
	let editMemoLine = $state<number | null>(null);
	let memoOriginal: FileMemo;
	let editMemoValue = $state('');
	let memoBusy = false;

	// 今日总结原地编辑
	let editSummary = $state(false);
	let summaryOriginal: SummaryDraft | null = null;
	const unavailable = $derived.by(() => { void tick; return plugin.index.dayUnreadable(day.date); });
	let editSummaryValue = $state('');
	let summaryBusy = false;

	function focusEl(node: HTMLInputElement) {
		window.setTimeout(() => {
			node.focus();
			node.setSelectionRange(node.value.length, node.value.length);
		}, 0);
	}

	function focusArea(node: HTMLTextAreaElement) {
		window.setTimeout(() => {
			node.focus();
			node.setSelectionRange(node.value.length, node.value.length);
		}, 0);
	}

	function clearInline() {
		editKey = null;
		editNewProjects = new Set();
		draft = null;
		draftNewProjects = new Set();
		schedDraft = null;
		schedEdit = null;
		schedNewProjects = new Set();
		spanRename = null;
		if (!memoBusy) editMemoLine = null;
		if (!summaryBusy) editSummary = false;
	}

	async function toggleTask(task: Task) {
		const k = key(task);
		if (busyRows[k]) return;
		busyRows = { ...busyRows, [k]: true };
		try { await plugin.actions.toggle(task); }
		finally {
			const next = { ...busyRows };
			delete next[k];
			busyRows = next;
		}
	}

	function startEdit(task: Task) {
		if (isDone(task.status) || isCancelled(task.status)) return;
		clearInline();
		editKey = key(task);
		editValue = editableTaskText(task);
	}

	async function commitEdit(task: Task, thenNew: boolean) {
		if (busy || editKey !== key(task)) return;
		const v = editValue;
		const orig = editableTaskText(task);
		const newProjects = extractPendingNewProjects(v, editNewProjects);
		busy = true;
		editKey = null;
		editNewProjects = new Set();
		let raw = task.raw;
		if (v.trim() && v.trim() !== orig.trim()) {
			const origins = editInput.read(v);
			const ok = await plugin.actions.editTaskText(task, v, newProjects.length ? { newProjects, origins } : origins);
			if (ok) raw = setText(task.raw, v, origins, task.isDaily) ?? task.raw;
		}
		if (thenNew) draft = { anchor: { ...task, raw, description: v }, value: '' };
		await nextTick();
		busy = false;
	}

	/** 新待办怎么落：接在日记里没写 📅 的那条下面；否则写进那天日记「## 待办」最后；子待办模式写在输入框上面那条待办下面 */
	async function commitDraft(thenNew: boolean) {
		if (!draft || busy) return;
		if (draft.sub) { await commitSubDraft(thenNew); return; }
		const { anchor, value } = draft;
		const newProjects = extractPendingNewProjects(value, draftNewProjects);
		draftNewProjects = new Set();
		if (!value.trim()) { draft = null; return; }
		busy = true;
		let next: Task | null = null;
		let ok: boolean;
		const opts = newProjects.length ? { newProjects } : undefined;
		if (anchor && anchor.isDaily && !anchor.due && anchor.date === day.date) {
			ok = await plugin.actions.addTaskAfter(anchor, value, opts);
			const raw = newTaskLine(value, anchor.indent, anchor.bullet);
			next = { ...anchor, raw, line: anchor.line + 1, description: value };
		} else {
			ok = await plugin.actions.addTask(day.date, value, opts);
		}
		draft = ok && thenNew ? { anchor: next, value: '' } : null;
		await nextTick();
		busy = false;
	}

	function editKeydown(e: KeyboardEvent, task: Task) {
		if (e.isComposing) return;
		if (e.key === 'Enter') { e.preventDefault(); void commitEdit(task, true); }
		if (e.key === 'Escape') { e.preventDefault(); editKey = null; }
	}

	async function commitSubDraft(thenNew: boolean) {
		const parent = draftParent;
		if (!draft || !parent) return;
		const value = draft.value.trim();
		if (!value) { draft = null; return; }
		busy = true;
		const ok = await plugin.actions.addSubtask(parent, value);
		draft = ok && thenNew ? { anchor: draft.anchor, value: '', sub: true } : null;
		await nextTick();
		busy = false;
	}

	function draftKeydown(e: KeyboardEvent) {
		if (e.isComposing || !draft) return;
		if (e.key === 'Tab' && !e.shiftKey && !draft.sub && draftParent) { e.preventDefault(); draft.sub = true; return; }
		if (e.key === 'Tab' && e.shiftKey && draft.sub) { e.preventDefault(); draft.sub = false; return; }
		if (e.key === 'Backspace' && draft.sub && !draft.value) { e.preventDefault(); draft.sub = false; return; }
		if (e.key === 'Enter') { e.preventDefault(); void commitDraft(true); }
		if (e.key === 'Escape') { e.preventDefault(); draft = null; }
	}

	// 日程原地新建 / 编辑
	function startNewSchedule() {
		clearInline();
		const { start, end } = defaultTimes();
		schedDraft = { start, end, title: '' };
	}

	function startEditSchedule(s: Schedule) {
		const path = schedulePath(s, plugin.index);
		if (!path) return;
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
			await plugin.actions.addSchedule(day.date, {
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

	// 期间改名
	async function commitSpanRename() {
		const r = spanRename;
		spanRename = null;
		if (!r) return;
		const next = r.value.trim();
		if (next && next !== spanDisplayName(r.name)) await plugin.actions.renameSpan(r.name, withSpanName(r.name, next), r.dates);
	}

	// 快速笔记原地编辑
	function startMemoEdit(m: FileMemo) {
		if (unavailable) return;
		clearInline();
		memoOriginal = m;
		editMemoLine = m.line;
		editMemoValue = m.text;
	}

	async function commitMemoEdit(m: FileMemo) {
		if (memoBusy || editMemoLine !== m.line) return;
		const val = editMemoValue;
		const opened = memoOriginal;
		if (val.trim() === opened.text.trim()) { editMemoLine = null; return; }
		memoBusy = true;
		try {
			if (await plugin.actions.editMemo(day.date, opened, val) && opened === memoOriginal && val === editMemoValue) editMemoLine = null;
		} finally { memoBusy = false; }
	}

	function memoKeydown(e: KeyboardEvent, m: FileMemo) {
		if (e.isComposing) return;
		if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void commitMemoEdit(m); }
		if (e.key === 'Escape') { e.preventDefault(); editMemoLine = null; }
	}

	// 今日总结原地编辑
	function startSummaryEdit() {
		summaryOriginal = plugin.actions.beginSummary(day.date, day.summary);
		if (!summaryOriginal) return;
		clearInline();
		editSummary = true;
		editSummaryValue = day.summary;
	}

	async function commitSummaryEdit() {
		if (summaryBusy || !editSummary) return;
		const val = editSummaryValue;
		const opened = summaryOriginal;
		if (!opened || val.trim() === (opened.original ?? '').trim()) { editSummary = false; return; }
		summaryBusy = true;
		try {
			const ok = await plugin.actions.setSummary(day.date, val, opened);
			if (opened === summaryOriginal && ok && val === editSummaryValue) editSummary = false;
		} finally { summaryBusy = false; }
	}

	function summaryKeydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void commitSummaryEdit(); }
		if (e.key === 'Escape') { e.preventDefault(); editSummary = false; }
	}

	/** 鼠标停在日期上：Obsidian 自己的页面预览，内容就是那天的日记 */
	function hoverDate(e: MouseEvent) {
		if (!day.dailyPath || !view) return;
		plugin.app.workspace.trigger('hover-link', {
			event: e, source: PLANNER_VIEW, hoverParent: view, targetEl: e.currentTarget, linktext: day.dailyPath, sourcePath: '',
		});
	}

	const BLANK_IGNORE = `.lp-row, .lp-pj-deadline, .lp-add, .lp-dnum, .lp-sched, .lp-sched-edit, .lp-wspan, .lp-tl-item, .lp-wsum, .lp-pending, ${STICKER_BUTTON}, input, textarea`;

	const stickers = $derived(plugin.index.sandboxed ? [] : (readStickersByDate(plugin).get(day.date) ?? []));
	let cellEl = $state<HTMLElement | null>(null);
	let hovered = false;
	let freeSpace = $state(999);
	let cellWidth = $state(400);
	let cellEm = $state(15);
	let stickerBottom = $state(12);
	let measured = $state(false);
	const space = $derived(weekStickerSpace(cellWidth, freeSpace, cellEm, stickers.length));
	const useBadge = $derived(stickers.length > 0 && measured && space.badge);

	function measureStickerSpace() {
		if (!cellEl || !stickers.length || typeof cellEl.getBoundingClientRect !== 'function') return;
		const win = cellEl.ownerDocument?.defaultView ?? window;
		const cellRect = cellEl.getBoundingClientRect();
		if (!cellRect.height) return;
		cellWidth = cellRect.width || 400;
		const css = win.getComputedStyle(cellEl);
		const em = parseFloat(css.fontSize) || 15;
		cellEm = em;
		const padBottom = parseFloat(css.paddingBottom) || em;
		const sumEl = cellEl.querySelector<HTMLElement>(':scope > .lp-wsum');
		const sumRect = sumEl ? sumEl.getBoundingClientRect() : null;
		const floorY = sumRect ? sumRect.top : cellRect.bottom - padBottom;
		stickerBottom = sumRect ? Math.max(padBottom, (cellRect.bottom - sumRect.top) + em) : padBottom;
		let contentBottom = cellRect.top;
		const parts = [
			cellEl.querySelector<HTMLElement>(':scope > .lp-dh'),
			cellEl.querySelector<HTMLElement>(':scope > .lp-wextra'),
			cellEl.querySelector<HTMLElement>(':scope > .lp-rows'),
			cellEl.querySelector<HTMLElement>(':scope > .lp-wmemo'),
		];
		for (const el of parts) {
			if (!el) continue;
			const r = el.getBoundingClientRect();
			if (el.classList.contains('lp-wmemo') || el.classList.contains('lp-rows')) {
				const inner = el.classList.contains('lp-wmemo') ? el.querySelector<HTMLElement>('.lp-tl') : null;
				const bottom = inner ? inner.getBoundingClientRect().bottom : r.top + el.scrollHeight;
				contentBottom = Math.max(contentBottom, bottom);
			} else {
				contentBottom = Math.max(contentBottom, r.bottom);
			}
		}
		// Hover reveals the add row. Keep its space available so the stamp stays under the pointer.
		const add = cellEl.querySelector<HTMLElement>(':scope > .lp-rows > .lp-add');
		const pendingAdd = add && !add.offsetHeight ? parseFloat(win.getComputedStyle(add).minHeight) || 0 : 0;
		freeSpace = floorY - contentBottom - pendingAdd;
		measured = true;
	}

	$effect(() => {
		void stickers.length;
		void day.tasks.length;
		void day.memos.length;
		void day.daySchedules.length;
		void day.schedGrid.length;
		void day.spanGrid.length;
		void day.summary;
		const el = cellEl;
		if (!el || !stickers.length) {
			measured = false;
			return;
		}
		measureStickerSpace();
		const win = el.ownerDocument?.defaultView ?? window;
		const raf = win.requestAnimationFrame?.(() => measureStickerSpace());
		const RO = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
		const ro = RO ? new RO(() => measureStickerSpace()) : null;
		ro?.observe(el);
		for (const part of el.querySelectorAll(':scope > .lp-dh, :scope > .lp-wextra, :scope > .lp-rows, :scope > .lp-wmemo > .lp-tl, :scope > .lp-wsum')) ro?.observe(part);
		return () => {
			if (raf !== undefined) win.cancelAnimationFrame?.(raf);
			ro?.disconnect();
		};
	});

	$effect(() => {
		if (readonly) return;
		const doc = cellEl?.ownerDocument;
		if (!doc) return;
		const onPaste = (e: ClipboardEvent) => {
			if (!hovered || !plugin.stickers || isEditableTarget(e.target) || !e.clipboardData) return;
			const files = plugin.stickers.transferredPhotos(e.clipboardData, 'clipboard');
			if (!files.length) return;
			e.preventDefault();
			void importStickerFiles(plugin, files, { date: day.date });
		};
		doc.addEventListener('paste', onPaste);
		return () => doc.removeEventListener('paste', onPaste);
	});

	function openBlankMenu(at: MenuTrigger, target: EventTarget | null) {
		if ((target as HTMLElement | null)?.closest(BLANK_IGNORE)) return;
		dayMenu(plugin, day.date, at, {
			onAddTask: () => { clearInline(); draft = { anchor: null, value: '' }; },
			onAddSchedule: startNewSchedule,
			onAddSpan: () => { clearInline(); startPending([day.date], plugin); },
			onAddSticker: () => openDayStickerPicker(plugin, day.date, at, cellEl?.ownerDocument ?? activeDocument),
		});
	}

	// 桌面按住格子空白处拖到别的天，松手原地写期间
	function rangeDown(e: PointerEvent) {
		if (e.pointerType === 'touch' || e.button !== 0 || (e.target as HTMLElement).closest(BLANK_IGNORE)) return;
		range.start = day.date;
		range.end = day.date;
	}
	function rangeEnter() {
		if (range.start) range.end = day.date;
	}
	function rangeUp() {
		const dates = finishRange(day.date);
		if (dates) { clearInline(); startPending(dates, plugin); }
	}

	const draftAfter = $derived(draft?.anchor ? day.tasks.findIndex((x) => x.path === draft!.anchor!.path && x.raw === draft!.anchor!.raw) : -1);
	/** 输入框上面那条待办：按 Tab 时新字写成它的子待办 */
	const draftParent = $derived(draft ? (draftAfter >= 0 ? day.tasks[draftAfter] : day.tasks[day.tasks.length - 1]) ?? null : null);
	const hasExtra = $derived(
		day.daySchedules.length > 0 || day.schedGrid.length > 0 || day.spanGrid.length > 0 || day.external.length > 0
		|| (!readonly && (inPending(day.date) || schedDraft !== null)),
	);
</script>

{#snippet editTimes()}
	<!-- 回车保存后输入框卸载也会触发 blur，此时编辑状态已经清空。 -->
	<TimeInput bind:value={() => schedEdit?.start ?? '', (v) => { if (schedEdit) schedEdit.start = v; }} label={t('开始')} onkeydown={(e) => schedKeydown(e, false)} />
	<span class="lp-time-sep">–</span>
	<TimeInput bind:value={() => schedEdit?.end ?? '', (v) => { if (schedEdit) schedEdit.end = v; }} label={t('结束')} allowEnd24 onkeydown={(e) => schedKeydown(e, false)} />
{/snippet}

{#snippet draftRow()}
	<div class="lp-row is-editing" class:is-sub={draft!.sub}>
		<input type="checkbox" class="task-list-item-checkbox" disabled />
		<input class="lp-edit lp-ink" type="text" bind:value={draft!.value} use:focusEl placeholder={draft!.sub ? t('子任务') : undefined}
			use:projectSuggest={{ plugin, sourcePath: day.dailyPath, onApply: (next, created) => { if (draft) draft.value = next; if (created) draftNewProjects.add(created); } }}
			onkeydown={draftKeydown} onblur={() => void commitDraft(false)} />
	</div>
{/snippet}

<div class="lp-cell" bind:this={cellEl} data-lp-tour="day-cell" data-date={day.date} style:--lp-day={col ?? null} class:is-today={day.today} class:is-picked={picked === day.date} class:is-editing={!readonly && (editKey !== null || draft !== null)} class:is-drop={!readonly && dropOver} class:is-range={!readonly && inRange(day.date)} role="group"
	onpointerdown={readonly ? undefined : rangeDown} onpointerenter={readonly ? undefined : rangeEnter} onpointerup={readonly ? undefined : rangeUp}
	onmouseenter={readonly ? undefined : () => { hovered = true; }} onmouseleave={readonly ? undefined : () => { hovered = false; }}
	oncontextmenu={readonly ? undefined : (e) => openBlankMenu(e, e.target)}
	use:longpress={readonly ? null : (pos, e) => openBlankMenu(pos, e.target)}
	ondragover={readonly ? undefined : (e) => { if (isDragging() || hasFileTransfer(e.dataTransfer)) { e.preventDefault(); dropOver = true; } }}
	ondragleave={readonly ? undefined : (e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) dropOver = false; }}
	ondrop={readonly ? undefined : (e) => {
		e.preventDefault();
		dropOver = false;
		if (hasFileTransfer(e.dataTransfer) && plugin.stickers) {
			const files = plugin.stickers.transferredPhotos(e.dataTransfer!, 'file');
			if (files.length) void importStickerFiles(plugin, files, { date: day.date });
			return;
		}
		dropOn(plugin, day.date);
	}}>
	<div class="lp-dh">
		<span class="lp-dnum {day.cls}" class:is-today={day.today} role="link" tabindex="-1"
			onmouseover={readonly ? undefined : hoverDate} onfocus={readonly ? undefined : () => {}}
			onclick={readonly ? undefined : (e) => void plugin.actions.openDaily(day.date, e.ctrlKey || e.metaKey)} onkeydown={readonly ? undefined : () => {}}>{day.n}</span>
		<div class="lp-dh-meta">
			<div class="lp-wd">{words.weekday(day.wd)}</div>
			{#if day.lunar}<div class="lp-lunar">{day.lunar}</div>{/if}
		</div>
		{#if day.today}<span class="lp-todaytag">{t('今天')}</span>{/if}
		{#if finishedMedia.length}<MediaPosters {plugin} items={finishedMedia} max={2} variant="week" {readonly} />{/if}
		{#if useBadge}
			<div class="lp-dh-right">
				<StickerStampStack {plugin} items={stickers} size={160} variant="badge" fit {readonly} />
			</div>
		{/if}
	</div>
	{#if hasExtra}
		<div class="lp-wextra">
			<!-- 期间放最上面、按道对齐，同一排连着的几天才连得成一笔；没有的道留空占位 -->
			{#each day.spanGrid as c, lane (lane)}
				{#if c}
					<div class="lp-wspan {toneOf(plugin, c.name)}" class:is-start={c.start} class:is-end={c.tail} class:is-cont={!c.cols} class:is-one={c.cols === 1 && c.start && c.tail} class:is-wide={c.cols > 1} class:has-fold={c.foldCol > 0} class:lbl-r={c.foldCol > 0 && c.foldCol * 2 < c.cols} style:--lp-cols={c.cols || null} style:--lp-folds={c.folds || null} style:--lp-fk={c.foldCol || null} title={readonly ? undefined : spanDisplayName(c.name)}
						role="listitem"
						oncontextmenu={readonly ? undefined : (e) => spanMenu(plugin, c.name, day.date, e, { onRename: (dates) => { clearInline(); spanRename = { name: c.name, dates, value: spanDisplayName(c.name) }; } })}
						use:longpress={readonly ? null : (pos) => spanMenu(plugin, c.name, day.date, pos, { onRename: (dates) => { clearInline(); spanRename = { name: c.name, dates, value: spanDisplayName(c.name) }; } })}>
						{#if !readonly && spanRename && spanRename.name === c.name && c.cols}
							<input class="lp-pending lp-ink" type="text" bind:value={spanRename.value} use:focusEl
								onpointerdown={(e) => e.stopPropagation()}
								onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitSpanRename(); } if (e.key === 'Escape') { e.preventDefault(); spanRename = null; } }}
								onblur={() => void commitSpanRename()} />
						{:else if c.cols}
							<span class="lp-ink">{spanDisplayName(c.name)}</span>
						{/if}
						{#if c.tail}<TripPin {plugin} name={c.name} {readonly} {tick} />{/if}
					</div>
				{:else}
					<div class="lp-wspan is-blank"></div>
				{/if}
			{/each}
			<!-- 跨天的日程：和期间一样按道对齐，同一排连着的几天连成一条 -->
			{#each day.schedGrid as c, lane (lane)}
				{@const sc = c ? day.schedMap.get(c.name) : undefined}
				{#if c && c.cols && sc}
					{#if !readonly && schedEdit?.key === skey(sc)}
						<div class="lp-sched-edit" role="group" onfocusout={(e) => schedFocusout(e, false)} onpointerdown={(e) => e.stopPropagation()}>
							{@render editTimes()}
							<input type="text" bind:value={schedEdit.title} placeholder={t('名称')} use:focusEl
								use:projectSuggest={{ plugin, sourcePath: schedEdit.path, onApply: (next, created) => { if (schedEdit) schedEdit.title = next; if (created) schedNewProjects.add(created); } }}
								onkeydown={(e) => schedKeydown(e, false)} />
						</div>
					{:else}
						{@const lbl = scheduleParts(sc, plugin.projects, plugin.settings.categories)}
						<div class="lp-sched lp-sbar lp-sbar-wide {schedTone(plugin, sc.title, sc.path)}" class:is-cont-l={!c.start} class:lp-focus-row={!!sc.actualRanges?.length} style:--lp-cols={c.cols} style:--lp-folds={c.folds || null} title={readonly ? undefined : scheduleComparison(sc) ?? `${sc.start}${sc.end ? `–${sc.end}` : ''} ${lbl.text}`.trim()}
							role="button" tabindex={readonly ? -1 : 0} draggable={!readonly}
							onclick={readonly ? undefined : () => startEditSchedule(sc)}
							onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startEditSchedule(sc)}
							ondragstart={readonly ? undefined : (e) => startDragSchedule(e, plugin, sc)} ondragend={readonly ? undefined : endDrag}
							oncontextmenu={readonly ? undefined : (e) => scheduleMenu(plugin, sc, e, { onEdit: () => startEditSchedule(sc) })}
							use:longpress={readonly ? null : (pos) => scheduleMenu(plugin, sc, pos, { onEdit: () => startEditSchedule(sc) })}>
							<b>{c.start ? sc.start : '→'}</b><span class="t"><SchedTitle {plugin} text={lbl.text} link={lbl.link} sourcePath={sc.path ?? ''} {readonly} />{#if sc.series}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}<TagPills {plugin} tags={lbl.tags} /></span>{#if lbl.project}<ProjectDot {plugin} source={sc} name={lbl.project} {readonly} />{/if}
							{#if sc.actualRanges?.length && c.start}<span class="lp-actual-label">{actualLabel(sc)}</span>{/if}
						</div>
					{/if}
				{:else}
					<div class="lp-sched lp-sched-blank"></div>
				{/if}
			{/each}
			{#each day.daySchedules as s (skey(s))}
				{#if !readonly && schedEdit?.key === skey(s)}
					<div class="lp-sched-edit" role="group" onfocusout={(e) => schedFocusout(e, false)} onpointerdown={(e) => e.stopPropagation()}>
						{@render editTimes()}
						<input type="text" bind:value={schedEdit.title} placeholder={t('名称')} use:focusEl
							use:projectSuggest={{ plugin, sourcePath: schedEdit.path, onApply: (next, created) => { if (schedEdit) schedEdit.title = next; if (created) schedNewProjects.add(created); } }}
							onkeydown={(e) => schedKeydown(e, false)} />
					</div>
				{:else}
					{@const lbl = scheduleParts(s, plugin.projects, plugin.settings.categories)}
					<div class="lp-sched {schedTone(plugin, s.title, s.path)}" class:lp-focus-row={!!s.actualRanges?.length} title={readonly ? undefined : scheduleComparison(s) ?? `${s.start}${s.end ? `–${s.end}` : ''} ${lbl.text}`.trim()} role="button" tabindex={readonly ? -1 : 0} draggable={!readonly}
						onclick={readonly ? undefined : () => startEditSchedule(s)}
						onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startEditSchedule(s)}
						ondragstart={readonly ? undefined : (e) => startDragSchedule(e, plugin, s)} ondragend={readonly ? undefined : endDrag}
						oncontextmenu={readonly ? undefined : (e) => scheduleMenu(plugin, s, e, { onEdit: () => startEditSchedule(s) })}
						use:longpress={readonly ? null : (pos) => scheduleMenu(plugin, s, pos, { onEdit: () => startEditSchedule(s) })}>
						<b>{s.start}{#if s.end && s.actualRanges?.length}<span class="lp-plan-end">–{s.end}</span>{/if}</b><span class="t"><SchedTitle {plugin} text={lbl.text} link={lbl.link} sourcePath={s.path ?? ''} {readonly} />{#if s.series}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}<TagPills {plugin} tags={lbl.tags} /></span>{#if lbl.project}<ProjectDot {plugin} source={s} name={lbl.project} {readonly} />{/if}
						{#if s.actualRanges?.length}<span class="lp-actual-label">{actualLabel(s)}</span>{/if}
					</div>
				{/if}
			{/each}
			<!-- 外部日历的日程：只读，和月视图同一种行 -->
			{#each day.external as ev (ev.key)}<ExternalSched {ev} date={day.date} {readonly} />{/each}
			{#if !readonly && schedDraft}
				<div class="lp-sched-edit" role="group" onfocusout={(e) => schedFocusout(e, true)} onpointerdown={(e) => e.stopPropagation()}>
					<TimeInput bind:value={schedDraft.start} label={t('开始')} onkeydown={(e) => schedKeydown(e, true)} />
					<span class="lp-time-sep">–</span>
					<TimeInput bind:value={schedDraft.end} label={t('结束')} allowEnd24 onkeydown={(e) => schedKeydown(e, true)} />
					<input type="text" bind:value={schedDraft.title} placeholder={t('名称')} use:focusEl
						use:projectSuggest={{ plugin, sourcePath: day.dailyPath, onApply: (next, created) => { if (schedDraft) schedDraft.title = next; if (created) schedNewProjects.add(created); } }}
						onkeydown={(e) => schedKeydown(e, true)} />
						<RepeatButton {plugin} bind:rule={schedDraft.rule} bind:choosing={choosingRepeat} />
				</div>
			{/if}
			{#if !readonly && inPending(day.date)}
				{@const ds = pending.dates!}
				<div class="lp-wspan is-new lp-pc-{pending.color}" class:is-start={day.date === ds[0]} class:is-end={day.date === ds[ds.length - 1]} class:is-one={ds.length === 1} class:is-fold-l={pendingSeg?.foldL ?? false} class:is-fold-r={pendingSeg?.foldR ?? false}>
					{#if day.date === ds[0]}<PendingInput {plugin} width={pendingSeg ? pendingSpanWidth(pendingSeg) : undefined} />{:else if pendingSeg?.isSegStart}<div class="lp-pending-wrap is-preview" style:width={pendingSpanWidth(pendingSeg)}><span class="lp-ink">{pending.value || '\u00a0'}</span></div>{/if}{#if day.date === ds[ds.length - 1]}<i></i>{/if}
				</div>
			{/if}
		</div>
	{/if}
	<div class="lp-rows">
		{#each deadlines as dl (dl.project.path)}
			<div class="lp-pj-deadline lp-pc-{categoryTone(dl.category)}" class:is-over={dl.overdue} role="button" tabindex={readonly ? -1 : 0}
				onclick={readonly ? undefined : (e) => { e.stopPropagation(); void plugin.openProject(dl.project.path); }}
				onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && void plugin.openProject(dl.project.path)}>
				<span class="lp-pj-flag is-solid" use:icon={'flag'} aria-hidden="true"></span>
				<span class="lp-pj-deadline-tx">{t('{p} 截止', { p: dl.project.shortName })}</span>
			</div>
		{/each}
		{#each day.tasks as task, i (key(task))}
			{@const done = isDone(task.status)}
			{@const cancel = isCancelled(task.status)}
			{@const owner = plugin.projects.ofTask(task)}
			{@const shown = taskParts(task, plugin.settings.categories)}
			<div class="lp-row {taskTone(plugin, task)}" class:is-done={done} class:is-cancel={cancel} class:is-editing={!readonly && editKey === key(task)}
				role="listitem" draggable={!readonly && editKey !== key(task)}
				ondragstart={readonly ? undefined : (e) => startDrag(e, task)} ondragend={readonly ? undefined : endDrag}
				oncontextmenu={readonly ? undefined : (e) => taskMenu(plugin, task, e, { onAddSub: () => startSubAdd('week', task) })}
				use:longpress={readonly ? null : (pos) => taskMenu(plugin, task, pos, { onAddSub: () => startSubAdd('week', task) })}>
				<input type="checkbox" class="task-list-item-checkbox" checked={done || cancel} data-task={cancel ? '-' : undefined}
					disabled={readonly || !!busyRows[key(task)]}
					aria-label={done || cancel ? t('标为没做完') : t('做完')}
					onclick={readonly ? undefined : (e) => { e.preventDefault(); void toggleTask(task); }} />
				{#if !readonly && editKey === key(task)}
					<input class="lp-edit lp-ink" type="text" bind:value={editValue} use:editInput.track use:focusEl
						use:projectSuggest={{ plugin, sourcePath: task.path, onApply: (next, created, caret, range) => { editInput.replace(next, caret, range); editValue = next; if (created) editNewProjects.add(created); } }}
						onkeydown={(e) => editKeydown(e, task)} onblur={() => void commitEdit(task, false)} />
				{:else}
					{#if task.milestone}
						<span class="lp-pj-flag" class:is-clickable={!readonly} role="button" tabindex="-1" aria-label={t('里程碑')} use:icon={'flag'}
							onclick={readonly ? undefined : (e) => openProjectOf(plugin, task, e)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && openProjectOf(plugin, task, e)}></span>
					{/if}
					<span class="lp-t" role="textbox" tabindex={readonly ? -1 : 0} aria-readonly={readonly ? 'true' : 'false'}
						onclick={readonly ? undefined : () => startEdit(task)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startEdit(task)}
					>{#if task.time}<span class="lp-time lp-ink">{task.time}</span>{/if}<span class="lp-ink"><TaskTitle {plugin} text={shown.text} sourcePath={task.path} {readonly} /></span><TagPills {plugin} tags={shown.tags} />{#if task.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}</span>
					<SubBadge {task} open={!readonly && isSubOpen('week', task)} onToggle={readonly ? undefined : () => toggleSubOpen('week', task)} />
					{#if owner}<ProjectDot {plugin} source={task} {readonly} />{:else}<span class="lp-src">{weekSource(task)}</span>{/if}
				{/if}
			</div>
			{#if !readonly && isSubOpen('week', task)}<SubItems {plugin} {task} scope="week" />{/if}
			{#if !readonly && draft && draftAfter === i}{@render draftRow()}{/if}
		{/each}
		{#if !readonly && draft && draftAfter < 0}{@render draftRow()}{/if}
		{#if !readonly && !draft}
			<div class="lp-add" role="button" tabindex="0"
				onclick={() => { clearInline(); draft = { anchor: null, value: '' }; }}
				onkeydown={(e) => { if (e.key === 'Enter') { clearInline(); draft = { anchor: null, value: '' }; } }}>
				<span use:icon={'plus'}></span>{t('添加待办')}
			</div>
		{/if}
	</div>
	{#if day.memos.length}
		<div class="lp-wmemo" class:is-overflow={!readonly && day.memos.length > 3}>
			<div class="lp-tl">
				{#each day.memos as m (m.line)}
					<div class="lp-tl-item" role="listitem"
						oncontextmenu={readonly ? undefined : (e) => memoMenu(plugin, day.date, m, e, { onEdit: () => startMemoEdit(m) })}
						use:longpress={readonly ? null : (pos) => memoMenu(plugin, day.date, m, pos, { onEdit: () => startMemoEdit(m) })}>
						<b class="lp-ink">{m.time}</b><i></i>
						{#if !readonly && editMemoLine === m.line}
							<textarea class="lp-memo-edit lp-ink-box" rows="2" bind:value={editMemoValue} use:focusArea
								onpointerdown={(e) => e.stopPropagation()}
								onkeydown={(e) => memoKeydown(e, m)} onblur={() => void commitMemoEdit(m)}></textarea>
						{:else}
							<span class="lp-ink lp-memo-body" role="textbox" tabindex={readonly ? -1 : 0} aria-readonly={readonly ? 'true' : 'false'}
								onclick={readonly ? undefined : () => startMemoEdit(m)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startMemoEdit(m)}>
								{#if m.mood}<span class="lp-memo-mood" aria-label={t(MOODS[m.mood - 1]!.label)} use:icon={MOODS[m.mood - 1]!.icon}></span>{/if}<InlineText {plugin} text={m.text} sourcePath={day.dailyPath ?? ''} source={PLANNER_VIEW} hoverParent={view} {readonly} />
							</span>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}
	{#if unavailable && !readonly}<span class="lp-empty is-error">{t('无法读取这天的日记，暂时无法编辑')}</span>{/if}
	{#if day.summary || (!readonly && editSummary)}
		<div class="lp-wsum" class:is-editing={!readonly && editSummary} title={readonly || editSummary ? undefined : day.summary}>
			<span class="lp-lead lp-wsum-ic" aria-hidden="true" use:icon={'quote'}></span>
			{#if !readonly && editSummary}
				<textarea class="lp-wsum-edit lp-ink-box" readonly={unavailable} rows={Math.min(4, Math.max(1, editSummaryValue.split('\n').length))} bind:value={editSummaryValue} use:focusArea
					onpointerdown={(e) => e.stopPropagation()}
					onkeydown={summaryKeydown} onblur={() => void commitSummaryEdit()}></textarea>
			{:else}
				<span class="lp-wsum-tx lp-ink" class:is-list={isListSummary(day.summary)} role="textbox" tabindex={readonly || unavailable ? -1 : 0} aria-readonly={readonly || unavailable}
					onclick={readonly ? undefined : startSummaryEdit} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && startSummaryEdit()}><SummaryLines {plugin} text={day.summary} sourcePath={day.dailyPath ?? ''} source={PLANNER_VIEW} hoverParent={view} {readonly} /></span>
			{/if}
		</div>
	{/if}
	{#if stickers.length > 0 && !useBadge}
		<div class="lp-wcell-stickers" style:--lp-stk-side={`${space.side}px`} style:bottom={`${Math.round(stickerBottom)}px`}>
			<StickerStampStack {plugin} items={stickers} size={256} variant="week" max={space.max} showLabel={space.label} {readonly} />
		</div>
	{/if}
</div>
