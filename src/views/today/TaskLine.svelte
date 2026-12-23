<script lang="ts">
	// 侧栏一条待办一行（native_views.trow）：左边复选框和内容，右边灰字（项目、过期日期、来源）；
	// 单击去原行、双击原地改、右键/触屏长按出菜单；鼠标停住出三个小图标（inbox 变体为 今天/改期/不做）。
	import { onDestroy } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { Task } from '../../data/index';
	import { todayYmd } from '../../domain/dates';
	import { isCancelled, isDone } from '../../domain/task';
	import { t } from '../../i18n';
	import { editableTaskText, icon, longpress, openTask, pickTaskProject, rescheduleMenu, taskMenu, taskParts, projectMark, taskTone, openProjectOf } from '../shared';
	import DatePicker from '../DatePicker.svelte';
	import ProjectDot from '../ProjectDot.svelte';
	import TagPills from '../TagPills.svelte';
	import TaskTitle from '../TaskTitle.svelte';
	import { extractPendingNewProjects, projectSuggest } from '../project/linkSuggest';
	import { taskInput } from '../taskInput';
	import { endDrag, startDrag } from '../drag';
	import SubBadge from '../SubBadge.svelte';
	import SubItems from '../SubItems.svelte';
	import { isSubOpen, startSubAdd, toggleSubOpen, type SubScope } from '../subState';

	let { plugin, task, meta = '', warn = false, overdue = false, variant = 'default', todo = false, showProject = true, workbench = false, scheduleTo, scope = todo ? 'todo' : 'today' }: {
		plugin: LexDaysPlugin;
		task: Task;
		meta?: string;
		warn?: boolean;
		overdue?: boolean;
		variant?: 'default' | 'inbox';
		todo?: boolean;
		showProject?: boolean;
		workbench?: boolean;
		scheduleTo?: { label: string; date: string }[];
		scope?: SubScope;
	} = $props();
	const subOpen = $derived(isSubOpen(scope, task));
	const onAddSub = () => startSubAdd(scope, task);

	let hover = $state(false);
	let busy = $state(false);
	let editing = $state(false);
	let editValue = $state('');
	const editInput = taskInput();
	let editNewProjects = new Set<string>();
	let clickTimer: number | null = null;

	const done = $derived(isDone(task.status));
	const shown = $derived(taskParts(task, plugin.settings.categories));
	const cancel = $derived(isCancelled(task.status));
	const open = $derived(!done && !cancel);
	const stateCls = $derived(done ? 'is-done' : cancel ? 'is-cancel' : 'is-open');
	const owner = $derived(plugin.projects.ofTask(task));
	// 有所属项目的只在行尾留一枚圆点；灰字只剩过期日期和来源
	const displayMeta = $derived(warn || !owner ? meta : '');

	onDestroy(() => {
		if (clickTimer !== null) window.clearTimeout(clickTimer);
	});

	async function runRow(fn: () => Promise<boolean>) {
		if (busy) return;
		busy = true;
		try { await fn(); } finally { busy = false; }
	}

	function focusEl(node: HTMLInputElement) {
		node.focus();
		node.setSelectionRange(node.value.length, node.value.length);
	}

	function startEdit() {
		if (busy) return;
		if (clickTimer !== null) { window.clearTimeout(clickTimer); clickTimer = null; }
		editing = true;
		editValue = editableTaskText(task);
		editNewProjects = new Set();
	}

	async function commitEdit() {
		if (!editing) return;
		const v = editValue.trim();
		const orig = editableTaskText(task).trim();
		const newProjects = extractPendingNewProjects(v, editNewProjects);
		editing = false;
		editNewProjects = new Set();
		const origins = editInput.read(v);
		if (v && v !== orig) await runRow(() => plugin.actions.editTaskText(task, v, newProjects.length ? { newProjects, origins } : origins));
	}

	function editKeydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'Enter') { e.preventDefault(); void commitEdit(); }
		if (e.key === 'Escape') { e.preventDefault(); editing = false; }
	}

	function onTextClick(e: MouseEvent) {
		const newLeaf = e.ctrlKey || e.metaKey;
		if (newLeaf) {
			void openTask(plugin.app, task, true);
			return;
		}
		if (clickTimer !== null) window.clearTimeout(clickTimer);
		clickTimer = window.setTimeout(() => {
			clickTimer = null;
			void openTask(plugin.app, task, false);
		}, 220);
	}

	function onTextDblClick(e: MouseEvent) {
		e.preventDefault();
		startEdit();
	}
</script>

<div
	class="lp-task {stateCls} {taskTone(plugin, task)}"
	class:is-overdue={overdue}
	class:is-hover={hover && !editing}
	class:is-editing={editing}
	role="listitem"
	draggable={open && !editing}
	ondragstart={(e) => startDrag(e, task)}
	ondragend={endDrag}
	onpointerenter={(e) => { if (e.pointerType !== 'touch') hover = true; }}
	onpointerleave={() => (hover = false)}
	oncontextmenu={(e) => taskMenu(plugin, task, e, { inbox: variant === 'inbox', onAddSub })}
	use:longpress={(pos) => taskMenu(plugin, task, pos, { inbox: variant === 'inbox', onAddSub })}

>
	<input
		type="checkbox"
		class="task-list-item-checkbox"
		checked={done || cancel}
		data-task={cancel ? '-' : undefined}
		disabled={busy}
		aria-label={open ? t('做完') : t('标为没做完')}
		onclick={(e) => { e.preventDefault(); void runRow(() => plugin.actions.toggle(task)); }}
	/>
	{#if editing}
		<input class="lp-edit lp-ink" type="text" bind:value={editValue} use:editInput.track use:focusEl
			use:projectSuggest={{ plugin, sourcePath: task.path, onApply: (next, created, caret, range) => { editInput.replace(next, caret, range); editValue = next; if (created) editNewProjects.add(created); } }}
			onkeydown={editKeydown} onblur={() => void commitEdit()} />
	{:else}
		{#if task.milestone}
			<span class="lp-pj-flag is-clickable" role="button" tabindex="-1" aria-label={t('里程碑')} use:icon={'flag'}
				onclick={(e) => openProjectOf(plugin, task, e)} onkeydown={(e) => e.key === 'Enter' && openProjectOf(plugin, task, e)}></span>
		{/if}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<span class="lp-tx" role="link" tabindex="-1" onclick={onTextClick} ondblclick={onTextDblClick}>
			<span class="lp-ink"><TaskTitle {plugin} text={shown.text} sourcePath={task.path} /></span><TagPills {plugin} tags={shown.tags} />{#if task.repeat}<span class="lp-rep" aria-label={t('重复')} use:icon={'repeat'}></span>{/if}
		</span>
		<SubBadge {task} open={subOpen} onToggle={() => toggleSubOpen(scope, task)} />
		{#if !todo && hover && open}
			<span class="lp-acts">
				{#if variant === 'inbox'}
					<span class="clickable-icon" role="button" tabindex="0" aria-label={t('今天')} use:icon={'calendar-check'}
						onclick={() => void runRow(() => plugin.actions.reschedule(task, todayYmd()))}
						onkeydown={(e) => e.key === 'Enter' && void runRow(() => plugin.actions.reschedule(task, todayYmd()))}></span>
				{/if}
				<span class="clickable-icon" role="button" tabindex="0" aria-label={t('改期')} use:icon={'calendar'}
					onclick={(e) => rescheduleMenu(plugin, task, e)} onkeydown={() => {}}></span>
				<span class="clickable-icon" role="button" tabindex="0" aria-label={t('不做')} use:icon={'x'}
					onclick={() => void runRow(() => plugin.actions.cancel(task))}
					onkeydown={(e) => e.key === 'Enter' && void runRow(() => plugin.actions.cancel(task))}></span>
			</span>
		{:else if !todo && displayMeta}
			<span class="lp-meta" class:is-warn={warn}>{displayMeta}</span>
		{/if}
		{#if todo}
			{@const mark = projectMark(plugin, task)}
			{#if showProject && mark}
				<button type="button" class="lp-tdo-pj {mark.tone}" onclick={(e) => openProjectOf(plugin, task, e)}><span>{mark.name}</span></button>
			{/if}
			{#if open && scheduleTo}
				<div class="lp-tdo-push">
					{#each scheduleTo as option (option.label)}
						<button type="button" disabled={busy} onclick={() => void runRow(() => plugin.actions.reschedule(task, option.date))}>→ {option.label}</button>
					{/each}
				</div>
			{:else if open && workbench}
				<div class="lp-tdo-row-actions">
					<DatePicker value={task.date ?? ''} today={todayYmd()} firstDay={plugin.settings.weekStart} fixed clearable={false}
						text={t('改期')} label={t('改期')} showIcon onPick={(date) => void runRow(() => plugin.actions.reschedule(task, date))} />
					<button type="button" onclick={() => pickTaskProject(plugin, task)}><span use:icon={'folder'}></span>{t('项目')}</button>
					<button type="button" aria-label={t('更多')} onclick={(e) => taskMenu(plugin, task, e, { onAddSub })}>…</button>
				</div>
			{/if}
			{#if meta && task.date}<time class="lp-task-date" class:is-warn={warn} datetime={task.date}>{meta}</time>{/if}
		{:else}
			<ProjectDot {plugin} source={task} />
		{/if}
	{/if}
</div>
{#if subOpen}<SubItems {plugin} {task} {scope} />{/if}
