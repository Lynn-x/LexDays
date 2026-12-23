<script lang="ts">
	import TripPin from '../TripPin.svelte';
	import { spanDisplayName, withSpanName, categoryTone } from '../../domain/category';
	// 周视图·时间轴（法文格）：全天区双击新建待办、横拖建期间；
	// 块单击选中、再点一次或回车原地改名、双击打开原行、拖边改时长；空白竖拖建日程，手机长按空白出菜单。
	import { tick as nextTick } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { WeekDay } from '../../stores/week';
	import type { Task } from '../../data/index';
	import { pendingSegment, pendingSpanWidth, WEEK_TIMELINE_LAYOUT, type SpanCell } from '../../domain/spans';
	import { actualUnion, defaultTimes, scheduleKey, schedulePath, type Schedule } from '../../domain/schedule';
	import type { Habit } from '../../domain/habit';
	import { isCancelled, isDone } from '../../domain/task';
	import { DAY_END, DAY_START, EDGE_GUTTER_EM, HOUR_GUTTER_EM, fromMinutes, laneBox, placeLanes, pos, segmentOn, timeAt, toMinutes } from '../../domain/timeline';
	import { hhmm, todayYmd } from '../../domain/dates';
	import { monthDay, t, words } from '../../i18n';
	import { dayDeadlines, type stalledProjects as StalledFn } from '../../stores/projects';
	import { extractPendingNewProjects, projectSuggest } from '../project/linkSuggest';
	import { taskInput } from '../taskInput';
	import {
		dayMenu, editableTaskText, externalMenu, externalTip, habitMenu, habitTone, icon, longpress, openPath, openTask, schedTone, strokeOf,
		scheduleComparison, scheduleMenu, scheduleParts, spanMenu, taskMenu, taskParts, taskTone, toneOf, type MenuTrigger, openProjectOf, projectMark } from '../shared';
	import ProjectDot from '../ProjectDot.svelte';
	import SubBadge from '../SubBadge.svelte';
	import TagPills from '../TagPills.svelte';
	import TaskTitle from '../TaskTitle.svelte';
	import SchedTitle from '../SchedTitle.svelte';
	import { dragDuration, dropAt, endDrag, isDragging, startDrag, startDragSchedule } from '../drag';
	import { finishRange, inPending, inRange, pending, range, startPending } from '../range.svelte';
	import type { WeeklyNoteState } from '../../data/periodicNotes';
	import type { ExternalEvent } from '../../data/caldav/external';
	import RepeatButton from '../RepeatButton.svelte';
	import PendingInput from './PendingInput.svelte';
	import WeekFocus from './WeekFocus.svelte';
	import WeekSummary from './WeekSummary.svelte';
	import StickerStampStack from '../stickers/StickerStampStack.svelte';
	import { importStickerFiles, openDayStickerPicker } from '../stickers/popovers';
	import { hasFileTransfer, readStickersByDate } from '../stickers/shared';

	let { plugin, days, tick, weekly, onReloadWeekly, weeklyDate, habits, stalled = [], readonly = false, narrow = false }:
		{ plugin: LexDaysPlugin; days: WeekDay[]; tick: number; weekly: WeeklyNoteState; onReloadWeekly?: () => Promise<void> | void; weeklyDate: string; habits: (Habit & { cells: string[] })[]; stalled?: ReturnType<typeof StalledFn>; readonly?: boolean;
			/** 窄栏（手机）：一屏三天横着滑，刻度单独一列钉在最左边，每天不再各画一列 */
			narrow?: boolean } = $props();

	const HOURS = Array.from({ length: DAY_END - DAY_START }, (_, i) => DAY_START + i);
	const MIN_INK_MINUTES = 18;
	const pct = (v: number) => `${(v * 100).toFixed(3)}%`;

	interface Block { key: string; from: number; to: number; title: string; tags: string[]; time: string; src: string; done: boolean; task?: Task; schedule?: { path?: string; line: number }; sched?: Schedule; ext?: ExternalEvent; resizable: boolean; lane: number; lanes: number; layer?: 'plan' | 'actual'; shifted?: string }
	type Entry = Omit<Block, 'lane' | 'lanes'>;

	/** 一天里要画的色块：写了钟点的待办（没写结束就画一小时）、日程；时间重叠的那一簇才并排收窄，其余占满整列 */
	function blocksOf(d: WeekDay): Block[] {
		const out: (Entry & { layers?: Entry[] })[] = [];
		const single = (entry: Entry) => out.push({ ...entry, ...inkSpan(entry), layers: [entry] });
		for (const task of d.tasks) {
			if (!task.time) continue;
			const from = toMinutes(task.time);
			const to = task.end && toMinutes(task.end) > from ? toMinutes(task.end) : from + 60;
			const shown = taskParts(task, plugin.settings.categories);
			out.push({ key: `t:${task.path}:${task.line}`, from, to, title: shown.text, tags: shown.tags, time: task.time, src: task.project ?? '', done: isDone(task.status) || isCancelled(task.status), task, resizable: true });
		}
		for (const s of d.schedules) {
			const seg = segmentOn(d.date, s);
			if (!seg) continue;
			// 跨天的日程先不给拖上下边（起止在不同的天）
			const plan: Entry = { key: `s:${scheduleKey(s)}`, ...seg, title: s.title, tags: [], time: s.date === d.date ? s.start : '', src: '', done: false, schedule: { path: schedulePath(s, plugin.index), line: s.line }, sched: s, resizable: !s.endDate || s.endDate === s.date };
			if (!s.actualRanges?.length || d.date !== s.date) { single(plan); continue; }
			plan.layer = 'plan';
			const actual = actualUnion(s.actualRanges).map((r, i): Entry => ({
				...plan, key: plan.key + ':actual:' + i, layer: 'actual', resizable: false,
				from: toMinutes(r.start), to: toMinutes(r.end), time: r.start + '–' + r.end,
			}));
			if (!actual.some((a) => a.from < seg.to && a.to > seg.from)) plan.shifted = actual[0]!.time.slice(0, 5);
			// 仅把相交的笔触合并后参与分栏，错峰空档不占道。分栏后再还原每一笔的真实高度。
			let group: (Entry & { layers: Entry[] }) | undefined;
			for (const layer of [plan, ...actual].sort((a, b) => a.from - b.from)) {
				const footprint = inkSpan(layer);
				if (!group || group.to <= footprint.from) {
					group = { ...layer, ...footprint, layers: [layer] };
					out.push(group);
				} else {
					group.to = Math.max(group.to, footprint.to);
					group.layers.push(layer);
				}
			}
		}
		// 外部日历的日程：只读，和本地日程一起分栏，不重叠
		for (const e of d.external) {
			if (e.allDay || !e.start) continue;
			const seg = segmentOn(d.date, { date: e.date, start: e.start, end: e.end, endDate: e.endDate });
			if (!seg) continue;
			single({ key: `x:${e.key}`, from: seg.from, to: seg.to, title: e.title, tags: [], time: '', src: '', done: false, ext: e, resizable: false });
		}
		return placeLanes(out).flatMap((b) => {
			if (!b.layers) return [b];
			if (b.layers.length === 1) return [{ ...b.layers[0]!, lane: b.lane, lanes: b.lanes }];
			// 极短的相邻实测在所属栏内并排，原计划始终占完整的一栏。
			const strokes = b.layers.filter((a) => a.layer === 'actual').map((a) => ({ ...inkSpan(a), a }));
			const columns = new Map(placeLanes(strokes).map((stroke) => [stroke.a.key, stroke]));
			return b.layers.map((layer) => {
				const { lane = 0, lanes = 1 } = columns.get(layer.key) ?? {};
				return { ...layer, lane: b.lane * lanes + lane, lanes: b.lanes * lanes };
			});
		});
	}

	// 只给分栏预留最小笔画的空间（窄屏约半个字号），实际起止和统计仍用原分钟。
	function inkSpan(b: Entry) {
		if (b.to - b.from >= MIN_INK_MINUTES) return { from: b.from, to: b.to };
		const from = Math.min(b.from, DAY_END * 60 - MIN_INK_MINUTES);
		return { from, to: from + MIN_INK_MINUTES };
	}

	const today = $derived.by(() => { void tick; return todayYmd(); });
	const view = $derived.by(() => {
		void tick;
		return days.map((d) => ({ d, deadlines: plugin.index.sandboxed ? [] : dayDeadlines(plugin, d.date, today), allDay: d.tasks.filter((x) => !x.time), extAllDay: d.external.filter((e) => e.allDay || !e.start), blocks: blocksOf(d) }));
	});

	// 全天区新建/编辑待办、期间改名
	let allDayDraft = $state<{ date: string; value: string } | null>(null);
	let allDayDraftNew = new Set<string>();
	let allDayEdit = $state<{ key: string; task: Task; value: string } | null>(null);
	let allDayEditNew = new Set<string>();
	const allDayInput = taskInput();
	let spanRename = $state<{ name: string; dates: string[]; value: string } | null>(null);
	let draftBusy = false;

	// 「全天」一律按这周最多那天的条数留高度，七栏的钟点行才对得齐
	const adLines = $derived(Math.max(1, ...view.map((v) => v.deadlines.length + v.allDay.length + v.extAllDay.length + v.d.spans.length + (!readonly && allDayDraft?.date === v.d.date ? 1 : 0))));
	// 窄栏（手机）全天区最多摆 AD_CAP 行，多出来的那天在最后一行写「+N」，点开七天一起展开；钟点区始终留在屏上（12-22 审查 A1）
	const AD_CAP = 4;
	let adOpen = $state(false);
	const adCapped = $derived(narrow && !readonly && !adOpen && adLines > AD_CAP);
	const adShown = $derived((adCapped ? AD_CAP : adLines) + (!readonly && pending.dates ? 1 : 0));
	/** 窄栏点开「+N」后全天区有高度上限、在里面滚（钟点区不被挤没）：七栏各自是一个滚动区，滚一栏其余跟着滚，各道始终横着对齐 */
	function syncAllday(node: HTMLElement, on: boolean) {
		let enabled = on;
		const onScroll = (e: Event) => {
			const src = e.target as HTMLElement;
			if (!enabled || !src.classList?.contains('lp-tl2-allday')) return;
			for (const el of node.querySelectorAll<HTMLElement>('.lp-tl2-allday.is-open')) if (el !== src && el.scrollTop !== src.scrollTop) el.scrollTop = src.scrollTop;
		};
		node.addEventListener('scroll', onScroll, { capture: true, passive: true });
		return { update: (v: boolean) => { enabled = v; }, destroy: () => node.removeEventListener('scroll', onScroll, { capture: true }) };
	}
	const adCount = (v: { deadlines: unknown[]; allDay: unknown[]; extAllDay: unknown[]; d: { spans: unknown[] } }) => v.deadlines.length + v.allDay.length + v.extAllDay.length + v.d.spans.length;

	const nowText = $derived.by(() => { void tick; return hhmm(); });
	const nowMin = $derived(toMinutes(nowText));
	// 早九点、午十二点、晚六点三道节律线略实一档（照国誉自我手帐的 24 小时纸）；整点细实线、半点淡点线。
	// 每格画的是下沿那条线（h + 1 点），左上角的钟点数字是上沿（h 点），所以线和数字分开判断
	const BEATS = new Set([9, 12, 18]);

	// 拖待办或日程进来：虚线预览按自身时长（无结束时间默认 60 分钟）
	let ghost = $state<{ date: string; time: string; duration: number } | null>(null);
	const ratioOf = (e: { clientY: number }, el: HTMLElement) => { const r = el.getBoundingClientRect(); return (e.clientY - r.top) / r.height; };

	const stickersByDate = $derived(plugin.index.sandboxed ? new Map() : readStickersByDate(plugin));

	function colOver(e: DragEvent, date: string) {
		if (hasFileTransfer(e.dataTransfer)) {
			e.preventDefault();
			return;
		}
		if (!isDragging()) return;
		e.preventDefault();
		ghost = { date, time: timeAt(ratioOf(e, e.currentTarget as HTMLElement)), duration: dragDuration() };
	}
	function colDrop(e: DragEvent, date: string) {
		e.preventDefault();
		ghost = null;
		if (hasFileTransfer(e.dataTransfer) && plugin.stickers) {
			const files = plugin.stickers.transferredPhotos(e.dataTransfer!, 'file');
			if (files.length) void importStickerFiles(plugin, files, { date });
			return;
		}
		const time = timeAt(ratioOf(e, e.currentTarget as HTMLElement));
		dropAt(plugin, date, time);
	}

	// 单击选中、再点一次（间隔 >300ms）或按回车原地改名、双击打开原行、拖把手改时长
	let picked = $state<string | null>(null);
	let pickedAt = 0;
	let editBlock = $state<{ key: string; b: Block; value: string } | null>(null);
	let editBlockNew = new Set<string>();
	const blockInput = taskInput();
	let rz = $state<{ key: string; edge: 'top' | 'bottom'; from: number; to: number; body: HTMLElement; b: Block } | null>(null);

	function startBlockEdit(b: Block) {
		editBlockNew = new Set();
		editBlock = { key: b.key, b, value: b.task ? editableTaskText(b.task) : b.title };
	}

	async function commitBlockEdit() {
		const cur = editBlock;
		const newProjects = cur ? extractPendingNewProjects(cur.value, editBlockNew) : [];
		editBlock = null;
		editBlockNew = new Set();
		if (!cur) return;
		const v = cur.value.trim();
		if (!v) return;
		const opts = newProjects.length ? { newProjects } : undefined;
		if (cur.b.task) {
			const origins = blockInput.read(v);
			if (v !== editableTaskText(cur.b.task).trim()) await plugin.actions.editTaskText(cur.b.task, v, opts ? { ...opts, origins } : origins);
		} else if (cur.b.sched && cur.b.schedule?.path) {
			if (v !== cur.b.sched.title.trim()) await plugin.actions.editSchedule(cur.b.sched, cur.b.schedule.path, { title: v }, opts);
		}
	}

	function onBlockClick(b: Block) {
		if (editBlock?.key === b.key) return;
		const now = Date.now();
		// 实测可能完全盖住计划。选中时把原计划和调节把手提到顶层，拖动仍只改计划。
		const key = b.layer === 'actual' && b.sched ? `s:${scheduleKey(b.sched)}` : b.key;
		if (picked === key && now - pickedAt > 300) {
			startBlockEdit(b);
			return;
		}
		picked = key;
		pickedAt = now;
	}

	function startResize(e: PointerEvent, b: Block, edge: 'top' | 'bottom') {
		e.preventDefault();
		e.stopPropagation();
		const body = (e.currentTarget as HTMLElement).closest('.lp-tl2-body') as HTMLElement | null;
		if (!body) return;
		rz = { key: b.key, edge, from: b.from, to: b.to, body, b };
		window.addEventListener('pointermove', resizeMove);
		window.addEventListener('pointerup', resizeUp, { once: true });
	}
	function resizeMove(e: PointerEvent) {
		if (!rz) return;
		const m = toMinutes(timeAt(ratioOf(e, rz.body)));
		rz = rz.edge === 'top' ? { ...rz, from: Math.min(m, rz.to - 15) } : { ...rz, to: Math.max(m, rz.from + 15) };
	}
	function resizeUp() {
		window.removeEventListener('pointermove', resizeMove);
		const r = rz;
		rz = null;
		if (!r || (r.from === r.b.from && r.to === r.b.to)) return;
		const [a, z] = [fromMinutes(r.from), fromMinutes(Math.min(r.to, DAY_END * 60 - 1))];
		if (r.b.task) void plugin.actions.setTaskRange(r.b.task, a, z);
		else if (r.b.sched && r.b.schedule?.path) void plugin.actions.setScheduleRange(r.b.sched, r.b.schedule.path, a, z);
	}

	// 选中一块：回车原地改名，Delete / Backspace 删掉
	function keyWindow(e: KeyboardEvent) {
		if (!picked || e.isComposing) return;
		if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
		const b = view.flatMap((v) => v.blocks).find((x) => x.key === picked);
		if (!b || b.ext) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			startBlockEdit(b);
			return;
		}
		if (e.key === 'Delete' || e.key === 'Backspace') {
			e.preventDefault();
			picked = null;
			if (b.task) void plugin.actions.deleteTask(b.task);
			else if (b.sched && b.schedule?.path) void plugin.actions.deleteSchedule(b.sched, b.schedule.path);
		}
	}
	const span = (b: Block) => (rz?.key === b.key ? { from: rz.from, to: rz.to } : { from: b.from, to: b.to });

	// 在空白处按住往下拖：拖出一块，松手就在这块里直接写名字（触屏禁用拖建，走长按「新建日程」）
	let choosingRepeat = $state(false);
	let sel = $state<{ rule?: string; date: string; a: string; b: string; editing?: boolean; value?: string } | null>(null);
	let selNew = new Set<string>();
	function down(e: PointerEvent, date: string) {
		if (!(e.target as HTMLElement).closest('.lp-tl2-b')) picked = null;
		if (e.pointerType === 'touch' || e.button !== 0 || sel?.editing || (e.target as HTMLElement).closest('.lp-tl2-b, .lp-pending, input')) return;
		const t0 = timeAt(ratioOf(e, e.currentTarget as HTMLElement));
		sel = { date, a: t0, b: t0 };
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function move(e: PointerEvent) {
		if (!sel || sel.editing) return;
		sel = { ...sel, b: timeAt(ratioOf(e, e.currentTarget as HTMLElement)) };
	}
	function up() {
		if (!sel || sel.editing) return;
		const [a, b] = sel.a <= sel.b ? [sel.a, sel.b] : [sel.b, sel.a];
		if (toMinutes(b) - toMinutes(a) < 15) { sel = null; return; }
		sel = { date: sel.date, a, b, editing: true, value: '' };
	}
	/** 新建日程（菜单里的「新建日程」）：手机上从钟点区长按的，从手指按的那个半点开始、一小时；从全天区来的才用「现在之后的整点」
	 *  （第七轮复核：往下滚到晚上长按，框出现在看不见的「现在之后的整点」，也存成了那个钟点） */
	function startTouchSchedule(date: string, at?: { y: number; body: HTMLElement }) {
		let { start, end } = defaultTimes();
		if (at) {
			const r = at.body.getBoundingClientRect();
			const min = DAY_START * 60 + Math.max(0, Math.min(1, (at.y - r.top) / r.height)) * (DAY_END - DAY_START) * 60;
			const from = Math.min(Math.floor(min / 30) * 30, DAY_END * 60 - 60);
			start = fromMinutes(from);
			end = fromMinutes(from + 60);
		}
		sel = { date, a: start, b: end, editing: true, value: '' };
	}
	let settled = false;
	function focusEl(node: HTMLInputElement) {
		settled = false;
		window.setTimeout(() => {
			node.focus();
			node.setSelectionRange(node.value.length, node.value.length);
		}, 0);
	}
	function saveSel() {
		const s = sel;
		const newProjects = s?.value ? extractPendingNewProjects(s.value, selNew) : [];
		sel = null;
		selNew = new Set();
		if (s?.editing && s.value?.trim()) void plugin.actions.addSchedule(s.date, { start: s.a, end: s.b, title: s.value.trim() }, { newProjects, rule: s.rule });
	}
	function selKey(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'Enter') { e.preventDefault(); settled = true; saveSel(); }
		if (e.key === 'Escape') { e.preventDefault(); settled = true; sel = null; selNew = new Set(); }
	}

	async function commitAllDayDraft(thenNew: boolean) {
		if (draftBusy || !allDayDraft) return;
		const cur = allDayDraft;
		const newProjects = extractPendingNewProjects(cur.value, allDayDraftNew);
		allDayDraftNew = new Set();
		if (!cur.value.trim()) { allDayDraft = null; return; }
		draftBusy = true;
		const ok = await plugin.actions.addTask(cur.date, cur.value.trim(), newProjects.length ? { newProjects } : undefined);
		if (ok && thenNew) startAllDayDraft(cur.date);
		else allDayDraft = null;
		await nextTick();
		draftBusy = false;
	}

	async function commitAllDayEdit() {
		const cur = allDayEdit;
		const newProjects = cur ? extractPendingNewProjects(cur.value, allDayEditNew) : [];
		allDayEdit = null;
		allDayEditNew = new Set();
		if (!cur) return;
		const v = cur.value.trim();
		const origins = allDayInput.read(v);
		if (v && v !== editableTaskText(cur.task).trim()) await plugin.actions.editTaskText(cur.task, v, newProjects.length ? { newProjects, origins } : origins);
	}

	async function commitSpanRename() {
		const r = spanRename;
		spanRename = null;
		if (!r) return;
		const next = r.value.trim();
		if (next && next !== spanDisplayName(r.name)) await plugin.actions.renameSpan(r.name, withSpanName(r.name, next), r.dates);
	}

	function openBlankMenu(date: string, at: MenuTrigger, target: EventTarget | null, body?: HTMLElement | null) {
		if ((target as HTMLElement | null)?.closest('.lp-tl2-chip, .lp-pj-deadline, .lp-tl2-b, .lp-wspan, .lp-pending, .lp-dh-right, .lp-stk-stack, input')) return;
		dayMenu(plugin, date, at, {
			onAddTask: () => startAllDayDraft(date),
			onAddSchedule: () => startTouchSchedule(date, body ? { y: 'clientY' in at ? at.clientY : at.y, body } : undefined),
			onAddSpan: () => startPending([date], plugin),
			onAddSticker: () => openDayStickerPicker(plugin, date, at, (target as HTMLElement | null)?.ownerDocument ?? activeDocument),
		});
	}

	// 「全天」里按住横着拖过几天：拖出一笔，原地写期间
	function adDown(e: PointerEvent, date: string) {
		if (e.pointerType === 'touch' || e.button !== 0 || (e.target as HTMLElement).closest('.lp-tl2-chip, .lp-pj-deadline, .lp-pending, .lp-wspan, input')) return;
		range.start = date;
		range.end = date;
	}
	function adUp(date: string) {
		const dates = finishRange(date);
		if (dates) startPending(dates, plugin);
	}
	function adDblClick(e: MouseEvent, date: string) {
		if ((e.target as HTMLElement).closest('.lp-tl2-chip, .lp-pj-deadline, .lp-pending, .lp-wspan, input')) return;
		startAllDayDraft(date);
	}
	/** 全天区里添加待办：手机上全天区收着（写着「+N」）时先展开，输入框才不会排在「+N」后面被裁掉（第七轮复核） */
	function startAllDayDraft(date: string) {
		if (narrow && adLines + 1 > AD_CAP) adOpen = true;
		allDayDraft = { date, value: '' };
	}

	const [timelineFold] = WEEK_TIMELINE_LAYOUT.foldCols;
	// 新建期间在当前周各列的分段与跨中缝延伸信息
	const pendingSel = $derived.by(() => {
		const ds = pending.dates;
		return ds ? days.map((d) => ds.includes(d.date)) : null;
	});

	function openBlock(b: Block, e: MouseEvent) {
		editBlock = null;
		if (b.task) void openTask(plugin.app, b.task, e.ctrlKey || e.metaKey);
		else if (b.schedule?.path) void openPath(plugin.app, b.schedule.path, e.ctrlKey || e.metaKey);
	}
</script>

{#snippet spanSeg(c: SpanCell | null, date: string)}
	{#if c}
		<!-- 窄栏（手机）每天画自己那一截（全天区要钉在顶上、不透明，整笔跨栏会被后一栏盖住）：收笔按这天算，和前后两天接上的那头不羽化 -->
		<div class="lp-wspan {toneOf(plugin, c.name)}" class:is-start={c.start} class:is-end={narrow ? c.end : c.tail} class:is-join-l={narrow && !c.start && date !== days[0]?.date} class:is-join-r={narrow && !c.end && !c.more} class:is-cont={!c.cols} class:is-one={c.cols === 1 && c.start && c.tail} class:is-wide={c.cols > 1} class:has-fold={c.foldCol > 0} class:lbl-r={c.foldCol > 0 && c.foldCol * 2 < c.cols} style:--lp-cols={c.cols || null} style:--lp-folds={c.folds || null} style:--lp-fk={c.foldCol || null} title={readonly ? undefined : spanDisplayName(c.name)}
			role="listitem"
			oncontextmenu={readonly ? undefined : (e) => spanMenu(plugin, c.name, date, e, { onRename: (dates) => { spanRename = { name: c.name, dates, value: spanDisplayName(c.name) }; } })}
			use:longpress={readonly ? null : (pos) => spanMenu(plugin, c.name, date, pos, { onRename: (dates) => { spanRename = { name: c.name, dates, value: spanDisplayName(c.name) }; } })}>
			{#if !readonly && spanRename && spanRename.name === c.name && c.cols}
				<input class="lp-pending lp-ink" type="text" bind:value={spanRename.value} use:focusEl
					onpointerdown={(e) => e.stopPropagation()}
					onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitSpanRename(); } if (e.key === 'Escape') { e.preventDefault(); spanRename = null; } }}
					onblur={() => void commitSpanRename()} />
			{:else if c.cols}
				<span class="lp-ink">{spanDisplayName(c.name)}</span>
			{/if}{#if c.end || c.more}<i></i>{/if}{#if c.tail}<TripPin {plugin} name={c.name} {readonly} {tick} />{/if}
		</div>
	{:else}
		<div class="lp-wspan is-blank"></div>
	{/if}
{/snippet}

{#snippet dayCol(item: { d: WeekDay; deadlines: ReturnType<typeof dayDeadlines>; allDay: Task[]; extAllDay: ExternalEvent[]; blocks: Block[] }, col: number)}
	{@const d = item.d}
	<!-- 每页第一栏（周一、周五）带钟点刻度；本周已过去的日子退后一档（导出时不分过去未来） -->
	{@const scale = !narrow && (col === 0 || col === 4)}
	<!-- 窄栏全天区收起时：多出来的那天只画前三行，第四行是「+N」，收起的条目不渲染（复审 6：原来盖在条目上，露半截字） -->
	{@const lim = adCapped && adCount(item) > AD_CAP ? AD_CAP - 1 : Infinity}
	{@const dayStickers = stickersByDate.get(d.date) ?? []}
	<div class="lp-tl2-day" data-date={d.date} class:has-scale={scale} class:is-last={col === 3 || col === 6} class:is-today={d.today} class:is-past={!readonly && d.date < today}>
		<div class="lp-tl2-head lp-dh">
			<span class="lp-dnum {d.cls}" class:is-today={d.today} role="link" tabindex="-1" aria-current={d.today ? 'date' : undefined}
				onclick={readonly ? undefined : (e) => void plugin.actions.openDaily(d.date, e.ctrlKey || e.metaKey)} onkeydown={readonly ? undefined : () => {}}>{d.n}</span>
			<div>
				<div class="lp-wd">{words.weekday(d.wd)}</div>
				{#if d.lunar}<div class="lp-lunar">{d.lunar}</div>{/if}
			</div>
			{#if dayStickers.length > 0}
				<div class="lp-dh-right lp-tl2-stk">
					<StickerStampStack {plugin} items={dayStickers} size={160} variant="badge" max={1} showLabel={false} {readonly} />
				</div>
			{/if}
		</div>
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div class="lp-tl2-allday" class:is-range={!readonly && inRange(d.date)} class:is-open={narrow && adOpen && adLines > AD_CAP} role="list" style:--lp-ad-n={adShown}
			onpointerdown={readonly ? undefined : (e) => adDown(e, d.date)} onpointerenter={readonly ? undefined : () => { if (range.start) range.end = d.date; }} onpointerup={readonly ? undefined : () => adUp(d.date)}
			ondblclick={readonly ? undefined : (e) => adDblClick(e, d.date)}
			oncontextmenu={readonly ? undefined : (e) => openBlankMenu(d.date, e, e.target)}
			use:longpress={readonly ? null : (pos, e) => openBlankMenu(d.date, pos, e.target)}
			ondragover={readonly ? undefined : (e) => { if (isDragging() || hasFileTransfer(e.dataTransfer)) e.preventDefault(); }}
			ondrop={readonly ? undefined : (e) => {
				e.preventDefault();
				if (hasFileTransfer(e.dataTransfer) && plugin.stickers) {
					const files = plugin.stickers.transferredPhotos(e.dataTransfer!, 'file');
					if (files.length) void importStickerFiles(plugin, files, { date: d.date });
					return;
				}
				dropAt(plugin, d.date, null);
			}}>
			<!-- 期间放最上面，按道对齐 -->
			{#each d.spans.slice(0, lim) as c, lane (lane)}{@render spanSeg(c, d.date)}{/each}
			{#if !readonly && inPending(d.date) && pendingSel}
				{@const ds = pending.dates!}
				{@const seg = pendingSegment(col, pendingSel, WEEK_TIMELINE_LAYOUT.rowBreaks, WEEK_TIMELINE_LAYOUT.foldCols)}
				<div class="lp-wspan is-new lp-pc-{pending.color}" class:is-start={d.date === ds[0]} class:is-end={d.date === ds[ds.length - 1]} class:is-one={ds.length === 1} class:is-fold-l={seg.foldL} class:is-fold-r={seg.foldR}>
					{#if d.date === ds[0]}<PendingInput {plugin} width={pendingSpanWidth(seg)} />{/if}{#if d.date === ds[ds.length - 1]}<i></i>{/if}
				</div>
			{:else if !readonly && pending.dates}
				<div class="lp-wspan is-blank"></div>
			{/if}
			{#each item.deadlines.slice(0, Math.max(0, lim - d.spans.length)) as dl (dl.project.path)}
				<div class="lp-pj-deadline is-compact lp-pc-{categoryTone(dl.category)}" class:is-over={dl.overdue} role="button" tabindex={readonly ? -1 : 0}
					onclick={readonly ? undefined : (e) => { e.stopPropagation(); void plugin.openProject(dl.project.path); }}
					onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && void plugin.openProject(dl.project.path)}>
					<span class="lp-pj-flag is-solid" use:icon={'flag'} aria-hidden="true"></span>
					<span class="lp-pj-deadline-tx">{t('{p} 截止', { p: dl.project.shortName })}</span>
				</div>
			{/each}
			{#each item.allDay.slice(0, Math.max(0, lim - d.spans.length - item.deadlines.length)) as task (task.path + ':' + task.line)}
				{@const done = isDone(task.status)}
				{@const cancel = isCancelled(task.status)}
				{@const tk = `${task.path}:${task.line}`}
				{@const shown = taskParts(task, plugin.settings.categories)}
				<div class="lp-tl2-chip {taskTone(plugin, task)}" class:is-done={done} class:is-cancel={cancel} role="listitem"
					draggable={!readonly && allDayEdit?.key !== tk}
					ondragstart={readonly ? undefined : (e) => startDrag(e, task)} ondragend={readonly ? undefined : endDrag}
					oncontextmenu={readonly ? undefined : (e) => taskMenu(plugin, task, e)}
					use:longpress={readonly ? null : (pos) => taskMenu(plugin, task, pos)}>
					<input type="checkbox" class="task-list-item-checkbox" checked={done || cancel} data-task={cancel ? '-' : undefined}
						disabled={readonly}
						aria-label={done || cancel ? t('标为没做完') : t('做完')}
						onclick={readonly ? undefined : (e) => { e.preventDefault(); e.stopPropagation(); void plugin.actions.toggle(task); }} />
					{#if !readonly && allDayEdit?.key === tk}
						<input class="lp-edit lp-ink" type="text" bind:value={allDayEdit.value} use:allDayInput.track use:focusEl
							use:projectSuggest={{ plugin, sourcePath: task.path, onApply: (next, created, caret, range) => { allDayInput.replace(next, caret, range); if (allDayEdit) allDayEdit.value = next; if (created) allDayEditNew.add(created); } }}
							onpointerdown={(e) => e.stopPropagation()}
							onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitAllDayEdit(); } if (e.key === 'Escape') { e.preventDefault(); allDayEdit = null; } }}
							onblur={() => void commitAllDayEdit()} />
					{:else}
						{#if task.milestone}
							<span class="lp-pj-flag" class:is-clickable={!readonly} role="button" tabindex="-1" aria-label={t('里程碑')} use:icon={'flag'}
								onclick={readonly ? undefined : (e) => openProjectOf(plugin, task, e)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && openProjectOf(plugin, task, e)}></span>
						{/if}
						<span class="lp-ink" role="link" tabindex="-1" onclick={readonly ? undefined : (e) => void openTask(plugin.app, task, e.ctrlKey || e.metaKey)} onkeydown={readonly ? undefined : () => {}}><TaskTitle {plugin} text={shown.text} sourcePath={task.path} {readonly} /><TagPills {plugin} tags={shown.tags} />{#if task.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}</span>
							<SubBadge {task} />
							<ProjectDot {plugin} source={task} {readonly} />
					{/if}
				</div>
			{/each}
			{#each item.extAllDay.slice(0, Math.max(0, lim - d.spans.length - item.deadlines.length - item.allDay.length)) as ev (ev.key)}
				<div class="lp-tl2-chip lp-tl2-ext lp-pc-{ev.color}" role="listitem" title={readonly ? undefined : externalTip(ev)}
					oncontextmenu={readonly ? undefined : (e) => externalMenu(ev, e)}
					use:longpress={readonly ? null : (pos) => externalMenu(ev, pos)}>
					<span class="lp-ink"><span class="lp-ext-ic" use:icon={'calendar'} aria-hidden="true"></span>{ev.title}</span>
				</div>
			{/each}
			{#if lim !== Infinity}
				<button type="button" class="lp-tl2-more" onpointerdown={(e) => e.stopPropagation()} onclick={(e) => { e.stopPropagation(); adOpen = true; }}>+{adCount(item) - AD_CAP + 1}</button>
			{/if}
			{#if !readonly && allDayDraft?.date === d.date}
				<div class="lp-tl2-chip is-editing">
					<input type="checkbox" class="task-list-item-checkbox" disabled />
					<input class="lp-edit lp-ink" type="text" bind:value={allDayDraft.value} use:focusEl
						use:projectSuggest={{ plugin, sourcePath: d.dailyPath, onApply: (next, created) => { if (allDayDraft) allDayDraft.value = next; if (created) allDayDraftNew.add(created); } }}
						onpointerdown={(e) => e.stopPropagation()}
						onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitAllDayDraft(true); } if (e.key === 'Escape') { e.preventDefault(); allDayDraft = null; } }}
						onblur={() => void commitAllDayDraft(false)} />
				</div>
			{/if}
		</div>
		<div class="lp-tl2-body" data-lp-tour="timeline-body" data-date={d.date} role="grid" tabindex="-1"
			ondragover={readonly ? undefined : (e) => colOver(e, d.date)} ondragleave={readonly ? undefined : () => { if (ghost?.date === d.date) ghost = null; }} ondrop={readonly ? undefined : (e) => colDrop(e, d.date)}
			onpointerdown={readonly ? undefined : (e) => down(e, d.date)} onpointermove={readonly ? undefined : move} onpointerup={readonly ? undefined : up}
			oncontextmenu={readonly ? undefined : (e) => openBlankMenu(d.date, e, e.target, narrow ? e.currentTarget as HTMLElement : null)}
			use:longpress={readonly ? null : (pos, e) => openBlankMenu(d.date, pos, e.target, narrow ? (e.target as HTMLElement | null)?.closest<HTMLElement>('.lp-tl2-body') : null)}>
			{#each HOURS as h (h)}
				<div class="lp-tl2-hour" class:is-beat={BEATS.has(h + 1)} class:is-beat-at={BEATS.has(h)} style:top={pct(pos(h * 60))} style:height={pct(pos((h + 1) * 60) - pos(h * 60))}>{#if scale && h > DAY_START}<span>{String(h).padStart(2, '0')}</span>{/if}</div>
			{/each}
			{#each item.blocks as b (b.key)}
				{@const sp = span(b)}
				{@const ink = !b.task && pos(sp.to) > pos(sp.from) && (b.layer === 'actual' || sp.to - sp.from < MIN_INK_MINUTES)}
				{@const top = ink ? `min(${pct(pos(sp.from))}, 100% - var(--lp-ink-height))` : pct(pos(sp.from))}
				{@const cancel = !!b.task && isCancelled(b.task.status)}
				{@const box = laneBox(b.lane, b.lanes, undefined, scale ? HOUR_GUTTER_EM : EDGE_GUTTER_EM)}
				{@const point = !!b.task && !b.task.end}
				{@const comparison = b.sched && scheduleComparison(b.sched)}
				{#if b.ext}
				{@const ev = b.ext}
				<!-- 外部日历的日程：只读。单击选中，右键只看来源；不能改名、拖动、拉长或删除 -->
				<div class="lp-tl2-b lp-sbar lp-pc-{ev.color} {strokeOf(b.title)} is-sched is-ext" class:is-sublane={b.lane > 0} class:is-picked={!readonly && picked === b.key}
					class:lp-visible-ink={ink} role="button" tabindex="-1" title={readonly ? undefined : externalTip(ev)}
					style:top={top} style:height={pct(pos(sp.to) - pos(sp.from))}
					style:left={box.left} style:width={box.width}
					onclick={readonly ? undefined : () => { picked = b.key; }}
					onkeydown={readonly ? undefined : () => {}}
					oncontextmenu={readonly ? undefined : (e) => { picked = b.key; externalMenu(ev, e); }}
					use:longpress={readonly ? null : (pos) => { picked = b.key; externalMenu(ev, pos); }}>
					<div class="lp-tl2-in">
						<div class="lp-sb-head"><i class="lp-sb-dot"></i><b class="lp-sb-time">{fromMinutes(sp.from)} – {fromMinutes(sp.to)}</b></div>
						<span class="t"><span class="lp-ext-ic" use:icon={'calendar'} aria-hidden="true"></span>{ev.title}</span>
					</div>
				</div>
				{:else}
				<!-- 只写了一个钟点的待办：块至少一小时高，名字折到两行时往下长，不截字 -->
				<div class="lp-tl2-b {b.schedule ? `${schedTone(plugin, b.title, b.schedule.path)} ${strokeOf(b.title)}` : `lp-tl2-task ${b.task ? taskTone(plugin, b.task) : ''}`}" class:is-done={b.done && !cancel} class:is-cancel={cancel} class:is-sched={!!b.schedule} class:has-span={!!b.task?.end} class:is-point={point} class:is-sublane={b.lane > 0}
					class:lp-plan={b.layer === 'plan'} class:lp-actual={b.layer === 'actual'} class:lp-visible-ink={ink}
					title={readonly ? undefined : comparison && b.sched ? scheduleParts(b.sched, plugin.projects, plugin.settings.categories).text + ' · ' + comparison : comparison}
					class:is-editing={!readonly && editBlock?.key === b.key}
					class:is-picked={!readonly && picked === b.key} class:is-resizing={!readonly && rz?.key === b.key} role="button" tabindex="-1"
					style:top={top}
					style:height={point ? undefined : pct(pos(sp.to) - pos(sp.from))} style:min-height={point ? pct(pos(sp.to) - pos(sp.from)) : undefined}
					style:left={box.left} style:width={box.width}
					draggable={!readonly && (!!b.task || (!!b.sched && b.resizable)) && !rz && editBlock?.key !== b.key}
					ondragstart={readonly ? undefined : (e) => { if (rz || editBlock?.key === b.key) { e.preventDefault(); return; } if (b.task) startDrag(e, b.task); else if (b.sched) startDragSchedule(e, plugin, b.sched); }} ondragend={readonly ? undefined : endDrag}
					onclick={readonly ? undefined : () => onBlockClick(b)}
					ondblclick={readonly ? undefined : (e) => openBlock(b, e)}
					onkeydown={readonly ? undefined : (e) => { if (e.key === 'Enter' && editBlock?.key !== b.key) { e.preventDefault(); startBlockEdit(b); } }}
					oncontextmenu={readonly ? undefined : (e) => { picked = b.key; if (b.task) taskMenu(plugin, b.task, e); else if (b.sched) scheduleMenu(plugin, b.sched, e, { onEdit: () => startBlockEdit(b) }); }}
					use:longpress={readonly ? null : (pos) => { picked = b.key; if (b.task) taskMenu(plugin, b.task, pos); else if (b.sched) scheduleMenu(plugin, b.sched, pos, { onEdit: () => startBlockEdit(b) }); }}>
					{#if b.layer === 'actual' && b.sched}
						{@const plan = segmentOn(d.date, b.sched)}
						{#if plan}
							{#each [plan.from, plan.to] as edge (edge)}
								{#if edge > sp.from && edge < sp.to && pos(sp.to) > pos(sp.from)}
									<span class="lp-plan-edge" style:top={pct((pos(edge) - pos(sp.from)) / (pos(sp.to) - pos(sp.from)))}></span>
								{/if}
							{/each}
						{/if}
					{/if}
					{#if !b.schedule}
						<!-- 圆圈收在块的左沿（只有每页第一栏有钟点数字，圆圈不再借数字那一栏）；双击不往上传，免得连点两下把笔记打开 -->
						<input type="checkbox" class="task-list-item-checkbox" checked={b.done} data-task={cancel ? '-' : undefined}
							disabled={readonly}
							aria-label={b.done ? t('标为没做完') : t('做完')}
							onclick={readonly ? undefined : (e) => { e.preventDefault(); e.stopPropagation(); if (b.task) void plugin.actions.toggle(b.task); }}
							ondblclick={readonly ? undefined : (e) => e.stopPropagation()} />
					{/if}
					<div class="lp-tl2-in">
						{#if b.schedule}
							{@const source = { title: b.title, path: b.schedule.path }}
							{@const lbl = scheduleParts(source, plugin.projects, plugin.settings.categories)}
							{#if b.layer !== 'plan'}
								<div class="lp-sb-head"><i class="lp-sb-dot"></i><b class="lp-sb-time">{b.layer === 'actual' ? t('实 {time}', { time: b.time }) : fromMinutes(sp.from) + ' – ' + fromMinutes(sp.to)}</b></div>
							{/if}
							{#if !readonly && editBlock?.key === b.key}
								<input class="lp-pending" type="text" bind:value={editBlock.value} use:focusEl
									use:projectSuggest={{ plugin, sourcePath: b.schedule?.path, onApply: (next, created) => { if (editBlock) editBlock.value = next; if (created) editBlockNew.add(created); } }}
									onpointerdown={(e) => e.stopPropagation()} onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitBlockEdit(); } if (e.key === 'Escape') { e.preventDefault(); editBlock = null; } }}
									onblur={() => void commitBlockEdit()} />
							{:else if b.layer === 'plan'}
								{#if b.shifted}
									<span class="lp-plan-hint"><span class="lp-plan-name"><span class="lp-plan-start">{b.time + ' '}</span>{lbl.text}</span><span class="lp-plan-target">· {t('实 {time}', { time: b.shifted })}</span></span>
								{/if}
							{:else}
								<!-- 所属项目：块够高时底部一行写完整的项目名，矮了收成右上角的圆点（两个都渲染，由块的高度决定露哪个） -->
								{@const pm = lbl.project ? projectMark(plugin, source) : null}
								{#if pm}<ProjectDot {plugin} {source} name={lbl.project} {readonly} />{/if}
								<span class="t" title={readonly ? undefined : comparison ?? lbl.text}><SchedTitle {plugin} text={lbl.text} link={lbl.link} sourcePath={b.schedule.path ?? ''} {readonly} />{#if b.sched?.series}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}</span>
								{#if pm || lbl.tags.length}
									<div class="lp-sb-meta">
										{#if pm}<span class="lp-sb-proj {pm.tone}" role="button" tabindex="-1"
											onclick={readonly ? undefined : (e) => openProjectOf(plugin, source, e)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && openProjectOf(plugin, source, e)}><span>{lbl.project}</span></span>{/if}
										<TagPills {plugin} tags={lbl.tags} />
									</div>
								{/if}
							{/if}
						{:else}
							{#if !readonly && editBlock?.key === b.key}
								<input class="lp-pending lp-ink" type="text" bind:value={editBlock.value} use:blockInput.track use:focusEl
									use:projectSuggest={{ plugin, sourcePath: b.task?.path, onApply: (next, created, caret, range) => { blockInput.replace(next, caret, range); if (editBlock) editBlock.value = next; if (created) editBlockNew.add(created); } }}
									onpointerdown={(e) => e.stopPropagation()} onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitBlockEdit(); } if (e.key === 'Escape') { e.preventDefault(); editBlock = null; } }}
									onblur={() => void commitBlockEdit()} />
							{:else}
								<span class="lp-tl2-tt" title={readonly ? undefined : b.title}>
								{#if b.task?.milestone}
									<span class="lp-pj-flag" class:is-clickable={!readonly} role="button" tabindex="-1" aria-label={t('里程碑')} use:icon={'flag'}
										onclick={readonly ? undefined : (e) => b.task && openProjectOf(plugin, b.task, e)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && b.task && openProjectOf(plugin, b.task, e)}></span>
								{/if}
								<span class="lp-ink"><TaskTitle {plugin} text={b.title} sourcePath={b.task?.path ?? ''} {readonly} /></span>{#if b.task?.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}{#if b.task}<SubBadge task={b.task} />{/if}
								</span>
							{/if}
							{#if b.task && (readonly || editBlock?.key !== b.key)}<ProjectDot {plugin} source={b.task} {readonly} />{/if}
							{#if b.time}<b class="lp-ink lp-tl2-at">{!readonly && rz?.key === b.key ? `${fromMinutes(sp.from)} – ${fromMinutes(sp.to)}` : b.time}</b>{/if}
							{#if b.task && (readonly || editBlock?.key !== b.key)}
								{@const pm = projectMark(plugin, b.task)}
								{#if pm || b.tags.length}
									<div class="lp-sb-meta">
										{#if pm}<span class="lp-sb-proj {pm.tone}" role="button" tabindex="-1"
											onclick={readonly ? undefined : (e) => b.task && openProjectOf(plugin, b.task, e)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && b.task && openProjectOf(plugin, b.task, e)}><span>{pm.name}</span></span>{/if}
										<TagPills {plugin} tags={b.tags} />
									</div>
								{/if}
							{/if}
						{/if}
					</div>
					{#if !readonly && b.resizable && (picked === b.key || rz?.key === b.key) && editBlock?.key !== b.key}
						<span class="lp-rz is-top" draggable="false" role="separator" aria-label={t('开始')} onpointerdown={(e) => startResize(e, b, 'top')}></span>
						<span class="lp-rz is-bottom" draggable="false" role="separator" aria-label={t('结束')} onpointerdown={(e) => startResize(e, b, 'bottom')}></span>
					{/if}
				</div>
				{/if}
			{/each}
			{#if !readonly && ghost?.date === d.date}
				{@const gStart = toMinutes(ghost.time)}
				{@const gEnd = Math.min(gStart + ghost.duration, DAY_END * 60)}
				<div class="lp-tl2-ghost" style:top={pct(pos(gStart))} style:height={pct(pos(gEnd) - pos(gStart))}><b>{ghost.time}</b></div>
				<div class="lp-drop-tip" style:top={pct(pos(gEnd))}>{t('改到 {d}', { d: `${monthDay(d.date)} ${words.weekday(d.wd)} ${ghost.time}` })}</div>
			{/if}
			{#if !readonly && sel?.date === d.date}
				{@const a = sel.a <= sel.b ? sel.a : sel.b}
				{@const z = sel.a <= sel.b ? sel.b : sel.a}
				<div class="lp-tl2-ghost" role="group" onfocusout={(e) => {
					if (!settled && !choosingRepeat && document.hasFocus() && !e.currentTarget.contains(e.relatedTarget as Node)) saveSel();
				}} class:is-editing={sel.editing} style:top={pct(pos(toMinutes(a)))} style:height={pct(pos(toMinutes(z)) - pos(toMinutes(a)))}><b>{a} – {z}</b>
					{#if sel.editing}<input class="lp-pending" type="text" bind:value={sel.value} placeholder={t('名称')} use:focusEl
						use:projectSuggest={{ plugin, sourcePath: d.dailyPath, onApply: (next, created) => { if (sel) sel.value = next; if (created) selNew.add(created); } }}
						onkeydown={selKey} onpointerdown={(e) => e.stopPropagation()} />
						<RepeatButton {plugin} bind:rule={sel.rule} bind:choosing={choosingRepeat} />{/if}
				</div>
			{/if}
			{#if !readonly && d.today && nowMin >= DAY_START * 60 && nowMin <= DAY_END * 60}
				<div class="lp-tl2-now" style:top={pct(pos(nowMin))}><b class="lp-tl2-now-t">{nowText}</b></div>
			{/if}
		</div>
	</div>
{/snippet}

<svelte:window onkeydown={readonly ? undefined : keyWindow} />

<div class="lp-spread lp-tl2" use:syncAllday={narrow}>
	<div class="lp-page is-left">
		<div class="lp-tl2-page">
			{#if narrow && !readonly}
				<!-- 窄栏的刻度列：栏头、全天区和其它天一样高，钉在横滑区最左边 -->
				<div class="lp-tl2-day lp-tl2-scale has-scale" aria-hidden="true">
					<div class="lp-tl2-head lp-dh"></div>
					<div class="lp-tl2-allday" class:is-open={adOpen && adLines > AD_CAP} style:--lp-ad-n={adShown}>
						{#if adOpen && adLines > AD_CAP}<button type="button" class="lp-tl2-more is-less" onclick={() => { adOpen = false; }}>{t('收起')}</button>{/if}
					</div>
					<div class="lp-tl2-body">
						{#each HOURS as h (h)}
							<div class="lp-tl2-hour" style:top={pct(pos(h * 60))} style:height={pct(pos((h + 1) * 60) - pos(h * 60))}>{#if h > DAY_START}<span>{String(h).padStart(2, '0')}</span>{/if}</div>
						{/each}
						<!-- 现在几点写在刻度列里，不压在日程名字上（审查 B11） -->
						{#if days.some((x) => x.today) && nowMin >= DAY_START * 60 && nowMin <= DAY_END * 60}
							<div class="lp-tl2-now" style:top={pct(pos(nowMin))}><b class="lp-tl2-now-t">{nowText}</b></div>
						{/if}
					</div>
				</div>
			{/if}
			{#each view.slice(0, timelineFold) as item, i (item.d.date)}{@render dayCol(item, i)}{/each}
		</div>
	</div>
	<div class="lp-page is-right">
		<div class="lp-tl2-page">
			{#each view.slice(timelineFold) as item, i (item.d.date)}{@render dayCol(item, i + timelineFold)}{/each}
			<div class="lp-tl2-day lp-tl2-week">
				<div class="lp-tl2-head">
					<span class="w">{t('本周重点')}</span>
					{#if !readonly}
					<span class="lp-act" role="button" tabindex="0"
						onclick={() => void plugin.actions.openWeekly(weeklyDate)}
						onkeydown={(e) => e.key === 'Enter' && void plugin.actions.openWeekly(weeklyDate)}>{t('打开周记')}</span>
					{/if}
				</div>
				<WeekFocus {plugin} {weekly} {weeklyDate} onReload={() => onReloadWeekly?.()} timeline {readonly} />
				<WeekSummary {plugin} {weekly} {weeklyDate} {readonly} />
				{#if !readonly && stalled.length > 0}
					<div class="lp-pj-stalled" role="list">
						{#each stalled.slice(0, 2) as item (item.project.path)}
							<div class="lp-pj-stalled-row lp-pc-{categoryTone(item.category)}" class:is-over={item.overdue > 0} role="button" tabindex="0"
								onclick={() => void plugin.openProject(item.project.path)}
								onkeydown={(e) => e.key === 'Enter' && void plugin.openProject(item.project.path)}>
								<span class="lp-pj-dot"></span>
								<span class="lp-pj-stalled-name">{item.project.shortName}</span>
								<span class="lp-pj-stalled-meta">{item.overdue > 0 ? t('已超期 {n} 天', { n: item.overdue }) : t('{n} 天没动', { n: item.days })}</span>
							</div>
						{/each}
						{#if stalled.length > 2}
							<div class="lp-pj-stalled-more" role="button" tabindex="0"
								onclick={() => void plugin.openProject(null)}
								onkeydown={(e) => e.key === 'Enter' && void plugin.openProject(null)}>{t('还有 {n} 个', { n: stalled.length - 2 })}</div>
						{/if}
					</div>
				{/if}
				{#if habits.length}
					<div class="lp-tl2-habs">
						<div class="lp-tl2-hab is-head"><span></span>{#each days as d (d.date)}<i>{words.weekdayNarrow(d.wd)}</i>{/each}</div>
						{#each habits as h (h.name)}
							<div class="lp-tl2-hab {habitTone(plugin, h)}" role="listitem"
								oncontextmenu={readonly ? undefined : (e) => habitMenu(plugin, h, e)}
								use:longpress={readonly ? null : (pos) => habitMenu(plugin, h, pos)}>
								<span>{h.name}</span>{#each h.cells as c, i (i)}<i class={c}></i>{/each}
							</div>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	</div>
</div>

{#if readonly}
	<!-- 导出时字体和分栏可能改变截断位置。按日期完整列出每条日程，跨天只列一次。 -->
	{#each days as day (day.date)}
		{#each day.schedules.filter((s) => s.date === day.date || day === days[0]) as s (scheduleKey(s))}
			{@const label = scheduleParts(s, plugin.projects, plugin.settings.categories)}
			{@const endDate = s.endDate && s.endDate !== s.date ? monthDay(s.endDate) + ' ' : ''}
			<div class="lp-focus-detail">
				<span>{monthDay(s.date)}</span>
				<span>{label.text}{#if label.project} · {label.project}{/if}{#each label.tags as tag} #{tag}{/each}</span>
				<span>{scheduleComparison(s) ?? s.start + (s.end ? '–' + endDate + s.end : '')}</span>
			</div>
		{/each}
	{/each}
{/if}
