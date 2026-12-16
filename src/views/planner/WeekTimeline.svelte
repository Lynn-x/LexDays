<script lang="ts">
	import { spanDisplayName, withSpanName, categoryTone } from '../../domain/category';
	// 周视图·时间轴（法文格）：全天区双击新建待办、横拖建期间；
	// 块单击选中、再点一次或回车原地改名、双击打开原行、拖边改时长；空白竖拖建日程，手机长按空白出菜单。
	import { tick as nextTick } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { WeekDay } from '../../stores/week';
	import type { Task } from '../../data/index';
	import type { SpanCell } from '../../domain/spans';
	import { defaultTimes, scheduleKey, schedulePath, type Schedule } from '../../domain/schedule';
	import type { Habit } from '../../domain/habit';
	import { isCancelled, isDone } from '../../domain/task';
	import { DAY_END, DAY_START, EDGE_GUTTER_EM, HOUR_GUTTER_EM, fromMinutes, laneBox, placeLanes, pos, segmentOn, timeAt, toMinutes } from '../../domain/timeline';
	import { hhmm, todayYmd } from '../../domain/dates';
	import { monthDay, t, words } from '../../i18n';
	import { dayDeadlines, type stalledProjects as StalledFn } from '../../stores/projects';
	import { extractPendingNewProjects, projectSuggest } from '../project/linkSuggest';
	import {
		dayMenu, editableTaskText, externalMenu, externalTip, habitMenu, habitTone, icon, longpress, openPath, openTask, schedTone, strokeOf,
		scheduleMenu, scheduleParts, spanMenu, taskMenu, taskParts, taskTone, toneOf, type MenuTrigger, openProjectOf, projectMark } from '../shared';
	import ProjectDot from '../ProjectDot.svelte';
	import SubBadge from '../SubBadge.svelte';
	import TagPills from '../TagPills.svelte';
	import { dragDuration, dropAt, endDrag, isDragging, startDrag, startDragSchedule } from '../drag';
	import { finishRange, inPending, inRange, pending, range, startPending } from '../range.svelte';
	import type { WeeklyNoteState } from '../../data/periodicNotes';
	import type { ExternalEvent } from '../../data/caldav/external';
	import RepeatButton from '../RepeatButton.svelte';
	import PendingInput from './PendingInput.svelte';
	import WeekFocus from './WeekFocus.svelte';

	let { plugin, days, tick, weekly, onReloadWeekly, weeklyDate, habits, stalled = [], readonly = false }:
		{ plugin: LexDaysPlugin; days: WeekDay[]; tick: number; weekly: WeeklyNoteState; onReloadWeekly?: () => Promise<void> | void; weeklyDate: string; habits: (Habit & { cells: string[] })[]; stalled?: ReturnType<typeof StalledFn>; readonly?: boolean } = $props();

	const HOURS = Array.from({ length: DAY_END - DAY_START }, (_, i) => DAY_START + i);
	const pct = (v: number) => `${(v * 100).toFixed(3)}%`;

	interface Block { key: string; from: number; to: number; title: string; tags: string[]; time: string; src: string; done: boolean; task?: Task; schedule?: { path?: string; line: number }; sched?: Schedule; ext?: ExternalEvent; resizable: boolean; lane: number; lanes: number }

	/** 一天里要画的色块：写了钟点的待办（没写结束就画一小时）、日程；时间重叠的那一簇才并排收窄，其余占满整列 */
	function blocksOf(d: WeekDay): Block[] {
		const out: Omit<Block, 'lane' | 'lanes'>[] = [];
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
			out.push({ key: `s:${scheduleKey(s)}`, from: seg.from, to: seg.to, title: s.title, tags: [], time: s.date === d.date ? s.start : '', src: '', done: false, schedule: { path: schedulePath(s, plugin.index), line: s.line }, sched: s, resizable: !s.endDate || s.endDate === s.date });
		}
		// 外部日历的日程：只读，和本地日程一起分栏，不重叠
		for (const e of d.external) {
			if (e.allDay || !e.start) continue;
			const seg = segmentOn(d.date, { date: e.date, start: e.start, end: e.end, endDate: e.endDate });
			if (!seg) continue;
			out.push({ key: `x:${e.key}`, from: seg.from, to: seg.to, title: e.title, tags: [], time: '', src: '', done: false, ext: e, resizable: false });
		}
		return placeLanes(out);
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
	let spanRename = $state<{ name: string; dates: string[]; value: string } | null>(null);
	let draftBusy = false;

	// 「全天」一律按这周最多那天的条数留高度，七栏的钟点行才对得齐
	const adLines = $derived(Math.max(1, ...view.map((v) => v.deadlines.length + v.allDay.length + v.extAllDay.length + v.d.spans.length + (!readonly && allDayDraft?.date === v.d.date ? 1 : 0))));

	const nowText = $derived.by(() => { void tick; return hhmm(); });
	const nowMin = $derived(toMinutes(nowText));
	// 早九点、午十二点、晚六点三道节律线略实一档（照国誉自我手帐的 24 小时纸）；整点细实线、半点淡点线。
	// 每格画的是下沿那条线（h + 1 点），左上角的钟点数字是上沿（h 点），所以线和数字分开判断
	const BEATS = new Set([9, 12, 18]);

	// 拖待办或日程进来：虚线预览按自身时长（无结束时间默认 60 分钟）
	let ghost = $state<{ date: string; time: string; duration: number } | null>(null);
	const ratioOf = (e: { clientY: number }, el: HTMLElement) => { const r = el.getBoundingClientRect(); return (e.clientY - r.top) / r.height; };

	function colOver(e: DragEvent, date: string) {
		if (!isDragging()) return;
		e.preventDefault();
		ghost = { date, time: timeAt(ratioOf(e, e.currentTarget as HTMLElement)), duration: dragDuration() };
	}
	function colDrop(e: DragEvent, date: string) {
		e.preventDefault();
		const time = timeAt(ratioOf(e, e.currentTarget as HTMLElement));
		ghost = null;
		dropAt(plugin, date, time);
	}

	// 单击选中、再点一次（间隔 >300ms）或按回车原地改名、双击打开原行、拖把手改时长
	let picked = $state<string | null>(null);
	let pickedAt = 0;
	let editBlock = $state<{ key: string; b: Block; value: string } | null>(null);
	let editBlockNew = new Set<string>();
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
			if (v !== editableTaskText(cur.b.task).trim()) await plugin.actions.editTaskText(cur.b.task, v, opts);
		} else if (cur.b.sched && cur.b.schedule?.path) {
			if (v !== cur.b.sched.title.trim()) await plugin.actions.editSchedule(cur.b.sched, cur.b.schedule.path, { title: v }, opts);
		}
	}

	function onBlockClick(b: Block) {
		if (editBlock?.key === b.key) return;
		const now = Date.now();
		if (picked === b.key && now - pickedAt > 300) {
			startBlockEdit(b);
			return;
		}
		picked = b.key;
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
	function startTouchSchedule(date: string) {
		const { start, end } = defaultTimes();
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
		allDayDraft = ok && thenNew ? { date: cur.date, value: '' } : null;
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
		if (v && v !== editableTaskText(cur.task).trim()) await plugin.actions.editTaskText(cur.task, v, newProjects.length ? { newProjects } : undefined);
	}

	async function commitSpanRename() {
		const r = spanRename;
		spanRename = null;
		if (!r) return;
		const next = r.value.trim();
		if (next && next !== spanDisplayName(r.name)) await plugin.actions.renameSpan(r.name, withSpanName(r.name, next), r.dates);
	}

	function openBlankMenu(date: string, at: MenuTrigger, target: EventTarget | null) {
		if ((target as HTMLElement | null)?.closest('.lp-tl2-chip, .lp-pj-deadline, .lp-tl2-b, .lp-wspan, .lp-pending, input')) return;
		dayMenu(plugin, date, at, {
			onAddTask: () => { allDayDraft = { date, value: '' }; },
			onAddSchedule: () => startTouchSchedule(date),
			onAddSpan: () => startPending([date], plugin),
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
		allDayDraft = { date, value: '' };
	}

	// 写名字的输入框从第一天横着铺到同一页最后一天
	const pendingCols = $derived.by(() => {
		const ds = pending.dates;
		if (!ds) return 0;
		const i = days.findIndex((d) => d.date === ds[0]);
		const pageEnd = i < 4 ? 4 : 7;
		return days.slice(i, pageEnd).filter((d) => ds.includes(d.date)).length;
	});

	function openBlock(b: Block, e: MouseEvent) {
		editBlock = null;
		if (b.task) void openTask(plugin.app, b.task, e.ctrlKey || e.metaKey);
		else if (b.schedule?.path) void openPath(plugin.app, b.schedule.path, e.ctrlKey || e.metaKey);
	}
</script>

{#snippet spanSeg(c: SpanCell | null, date: string)}
	{#if c}
		<div class="lp-wspan {toneOf(plugin, c.name)}" class:is-start={c.start} class:is-end={c.tail} class:is-cont={!c.cols} class:is-one={c.cols === 1 && c.start && c.tail} class:is-wide={c.cols > 1} class:has-fold={c.foldCol > 0} class:lbl-r={c.foldCol > 0 && c.foldCol * 2 < c.cols} style:--lp-cols={c.cols || null} style:--lp-folds={c.folds || null} style:--lp-fk={c.foldCol || null} title={readonly ? undefined : spanDisplayName(c.name)}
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
			{/if}{#if c.end || c.more}<i></i>{/if}
		</div>
	{:else}
		<div class="lp-wspan is-blank"></div>
	{/if}
{/snippet}

{#snippet dayCol(item: { d: WeekDay; deadlines: ReturnType<typeof dayDeadlines>; allDay: Task[]; extAllDay: ExternalEvent[]; blocks: Block[] }, col: number)}
	{@const d = item.d}
	<!-- 每页第一栏（周一、周五）带钟点刻度；本周已过去的日子退后一档（导出时不分过去未来） -->
	{@const scale = col === 0 || col === 4}
	<div class="lp-tl2-day" class:has-scale={scale} class:is-last={col === 3 || col === 6} class:is-today={d.today} class:is-past={!readonly && d.date < today}>
		<div class="lp-tl2-head lp-dh">
			<span class="lp-dnum {d.cls}" class:is-today={d.today} role="link" tabindex="-1" aria-current={d.today ? 'date' : undefined}
				onclick={readonly ? undefined : (e) => void plugin.actions.openDaily(d.date, e.ctrlKey || e.metaKey)} onkeydown={readonly ? undefined : () => {}}>{d.n}</span>
			<div>
				<div class="lp-wd">{words.weekday(d.wd)}</div>
				{#if d.lunar}<div class="lp-lunar">{d.lunar}</div>{/if}
			</div>
		</div>
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div class="lp-tl2-allday" class:is-range={!readonly && inRange(d.date)} role="list" style:--lp-ad-n={adLines + (!readonly && pending.dates ? 1 : 0)}
			onpointerdown={readonly ? undefined : (e) => adDown(e, d.date)} onpointerenter={readonly ? undefined : () => { if (range.start) range.end = d.date; }} onpointerup={readonly ? undefined : () => adUp(d.date)}
			ondblclick={readonly ? undefined : (e) => adDblClick(e, d.date)}
			oncontextmenu={readonly ? undefined : (e) => openBlankMenu(d.date, e, e.target)}
			use:longpress={readonly ? null : (pos, e) => openBlankMenu(d.date, pos, e.target)}
			ondragover={readonly ? undefined : (e) => { if (isDragging()) e.preventDefault(); }}
			ondrop={readonly ? undefined : (e) => { e.preventDefault(); dropAt(plugin, d.date, null); }}>
			<!-- 期间放最上面，按道对齐 -->
			{#each d.spans as c, lane (lane)}{@render spanSeg(c, d.date)}{/each}
			{#if !readonly && inPending(d.date)}
				{@const ds = pending.dates!}
				{@const spanW = pendingCols > 1 ? `calc(${pendingCols * 100}% + ${pendingCols - 1} * var(--lp-sp-4))` : undefined}
				<div class="lp-wspan is-new lp-pc-{pending.color}" class:is-start={d.date === ds[0]} class:is-end={d.date === ds[ds.length - 1]} class:is-one={ds.length === 1}>
					{#if d.date === ds[0]}<PendingInput {plugin} width={spanW} />{/if}{#if d.date === ds[ds.length - 1]}<i></i>{/if}
				</div>
			{:else if !readonly && pending.dates}
				<div class="lp-wspan is-blank"></div>
			{/if}
			{#each item.deadlines as dl (dl.project.path)}
				<div class="lp-pj-deadline is-compact lp-pc-{categoryTone(dl.category)}" class:is-over={dl.overdue} role="button" tabindex={readonly ? -1 : 0}
					onclick={readonly ? undefined : (e) => { e.stopPropagation(); void plugin.openProject(dl.project.path); }}
					onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && void plugin.openProject(dl.project.path)}>
					<span class="lp-pj-flag is-solid" use:icon={'flag'} aria-hidden="true"></span>
					<span class="lp-pj-deadline-tx">{t('{p} 截止', { p: dl.project.shortName })}</span>
				</div>
			{/each}
			{#each item.allDay as task (task.path + ':' + task.line)}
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
						<input class="lp-edit lp-ink" type="text" bind:value={allDayEdit.value} use:focusEl
							use:projectSuggest={{ plugin, sourcePath: task.path, onApply: (next, created) => { if (allDayEdit) allDayEdit.value = next; if (created) allDayEditNew.add(created); } }}
							onpointerdown={(e) => e.stopPropagation()}
							onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitAllDayEdit(); } if (e.key === 'Escape') { e.preventDefault(); allDayEdit = null; } }}
							onblur={() => void commitAllDayEdit()} />
					{:else}
						{#if task.milestone}
							<span class="lp-pj-flag" class:is-clickable={!readonly} role="button" tabindex="-1" aria-label={t('里程碑')} use:icon={'flag'}
								onclick={readonly ? undefined : (e) => openProjectOf(plugin, task, e)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && openProjectOf(plugin, task, e)}></span>
						{/if}
						<span class="lp-ink" role="link" tabindex="-1" onclick={readonly ? undefined : (e) => void openTask(plugin.app, task, e.ctrlKey || e.metaKey)} onkeydown={readonly ? undefined : () => {}}>{shown.text}<TagPills {plugin} tags={shown.tags} />{#if task.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}</span>
							<SubBadge {task} />
							<ProjectDot {plugin} source={task} {readonly} />
					{/if}
				</div>
			{/each}
			{#each item.extAllDay as ev (ev.key)}
				<div class="lp-tl2-chip lp-tl2-ext lp-pc-{ev.color}" role="listitem" title={readonly ? undefined : externalTip(ev)}
					oncontextmenu={readonly ? undefined : (e) => externalMenu(ev, e)}
					use:longpress={readonly ? null : (pos) => externalMenu(ev, pos)}>
					<span class="lp-ink"><span class="lp-ext-ic" use:icon={'calendar'} aria-hidden="true"></span>{ev.title}</span>
				</div>
			{/each}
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
			oncontextmenu={readonly ? undefined : (e) => openBlankMenu(d.date, e, e.target)}
			use:longpress={readonly ? null : (pos, e) => openBlankMenu(d.date, pos, e.target)}>
			{#each HOURS as h (h)}
				<div class="lp-tl2-hour" class:is-beat={BEATS.has(h + 1)} class:is-beat-at={BEATS.has(h)} style:top={pct(pos(h * 60))} style:height={pct(pos((h + 1) * 60) - pos(h * 60))}>{#if scale && h > DAY_START}<span>{String(h).padStart(2, '0')}</span>{/if}</div>
			{/each}
			{#each item.blocks as b (b.key)}
				{@const sp = span(b)}
				{@const cancel = !!b.task && isCancelled(b.task.status)}
				{@const box = laneBox(b.lane, b.lanes, undefined, scale ? HOUR_GUTTER_EM : EDGE_GUTTER_EM)}
				{@const point = !!b.task && !b.task.end}
				{#if b.ext}
				{@const ev = b.ext}
				<!-- 外部日历的日程：只读。单击选中，右键只看来源；不能改名、拖动、拉长或删除 -->
				<div class="lp-tl2-b lp-sbar lp-pc-{ev.color} {strokeOf(b.title)} is-sched is-ext" class:is-sublane={b.lane > 0} class:is-picked={!readonly && picked === b.key}
					role="button" tabindex="-1" title={readonly ? undefined : externalTip(ev)}
					style:top={pct(pos(sp.from))} style:height={pct(pos(sp.to) - pos(sp.from))}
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
					class:is-picked={!readonly && picked === b.key} class:is-resizing={!readonly && rz?.key === b.key} role="button" tabindex="-1"
					style:top={pct(pos(sp.from))} style:height={point ? undefined : pct(pos(sp.to) - pos(sp.from))} style:min-height={point ? pct(pos(sp.to) - pos(sp.from)) : undefined}
					style:left={box.left} style:width={box.width}
					draggable={!readonly && (!!b.task || (!!b.sched && b.resizable)) && !rz && editBlock?.key !== b.key}
					ondragstart={readonly ? undefined : (e) => { if (rz || editBlock?.key === b.key) { e.preventDefault(); return; } if (b.task) startDrag(e, b.task); else if (b.sched) startDragSchedule(e, plugin, b.sched); }} ondragend={readonly ? undefined : endDrag}
					onclick={readonly ? undefined : () => onBlockClick(b)}
					ondblclick={readonly ? undefined : (e) => openBlock(b, e)}
					onkeydown={readonly ? undefined : (e) => { if (e.key === 'Enter' && editBlock?.key !== b.key) { e.preventDefault(); startBlockEdit(b); } }}
					oncontextmenu={readonly ? undefined : (e) => { picked = b.key; if (b.task) taskMenu(plugin, b.task, e); else if (b.sched) scheduleMenu(plugin, b.sched, e, { onEdit: () => startBlockEdit(b) }); }}
					use:longpress={readonly ? null : (pos) => { picked = b.key; if (b.task) taskMenu(plugin, b.task, pos); else if (b.sched) scheduleMenu(plugin, b.sched, pos, { onEdit: () => startBlockEdit(b) }); }}>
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
							{@const lbl = scheduleParts(b.title, plugin.projects, plugin.settings.categories)}
							<div class="lp-sb-head"><i class="lp-sb-dot"></i><b class="lp-sb-time">{fromMinutes(sp.from)} – {fromMinutes(sp.to)}</b></div>
							{#if !readonly && editBlock?.key === b.key}
								<input class="lp-pending" type="text" bind:value={editBlock.value} use:focusEl
									use:projectSuggest={{ plugin, sourcePath: b.schedule?.path, onApply: (next, created) => { if (editBlock) editBlock.value = next; if (created) editBlockNew.add(created); } }}
									onpointerdown={(e) => e.stopPropagation()} onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitBlockEdit(); } if (e.key === 'Escape') { e.preventDefault(); editBlock = null; } }}
									onblur={() => void commitBlockEdit()} />
							{:else}
								<!-- 所属项目：块够高时底部一行写完整的项目名，矮了收成右上角的圆点（两个都渲染，由块的高度决定露哪个） -->
								{@const pm = lbl.project ? projectMark(plugin, b.title) : null}
								{#if pm}<ProjectDot {plugin} source={b.title} name={lbl.project} {readonly} />{/if}
								<span class="t" title={readonly ? undefined : lbl.text}>{lbl.text}{#if b.sched?.series}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}</span>
								{#if pm || lbl.tags.length}
									<div class="lp-sb-meta">
										{#if pm}<span class="lp-sb-proj {pm.tone}" role="button" tabindex="-1"
											onclick={readonly ? undefined : (e) => openProjectOf(plugin, b.title, e)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && openProjectOf(plugin, b.title, e)}><span>{lbl.project}</span></span>{/if}
										<TagPills {plugin} tags={lbl.tags} />
									</div>
								{/if}
							{/if}
						{:else}
							{#if !readonly && editBlock?.key === b.key}
								<input class="lp-pending lp-ink" type="text" bind:value={editBlock.value} use:focusEl
									use:projectSuggest={{ plugin, sourcePath: b.task?.path, onApply: (next, created) => { if (editBlock) editBlock.value = next; if (created) editBlockNew.add(created); } }}
									onpointerdown={(e) => e.stopPropagation()} onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitBlockEdit(); } if (e.key === 'Escape') { e.preventDefault(); editBlock = null; } }}
									onblur={() => void commitBlockEdit()} />
							{:else}
								<span class="lp-tl2-tt" title={readonly ? undefined : b.title}>
								{#if b.task?.milestone}
									<span class="lp-pj-flag" class:is-clickable={!readonly} role="button" tabindex="-1" aria-label={t('里程碑')} use:icon={'flag'}
										onclick={readonly ? undefined : (e) => b.task && openProjectOf(plugin, b.task, e)} onkeydown={readonly ? undefined : (e) => e.key === 'Enter' && b.task && openProjectOf(plugin, b.task, e)}></span>
								{/if}
								<span class="lp-ink">{b.title}</span>{#if b.task?.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}{#if b.task}<SubBadge task={b.task} />{/if}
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

<div class="lp-spread lp-tl2">
	<div class="lp-page is-left">
		<div class="lp-tl2-page">
			{#each view.slice(0, 4) as item, i (item.d.date)}{@render dayCol(item, i)}{/each}
		</div>
	</div>
	<div class="lp-page is-right">
		<div class="lp-tl2-page">
			{#each view.slice(4) as item, i (item.d.date)}{@render dayCol(item, i + 4)}{/each}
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
