<script lang="ts">
	import { untrack } from 'svelte';
	import { Menu } from 'obsidian';
	import type LexDaysPlugin from '../../main';
	import type { Task } from '../../data/index';
	import { isDone, isOpen } from '../../domain/task';
	import { todayYmd } from '../../domain/dates';
	import { taskDateLabel } from '../../stores/labels';
	import { filterTodo, shortcutDate, todoModel } from '../../stores/todo';
	import { t } from '../../i18n';
	import { dropOn, isDraggingInboxTask } from '../drag';
	import TaskLine from '../today/TaskLine.svelte';
	import TodoComposer from './TodoComposer.svelte';
	import TodoProgress from './TodoProgress.svelte';
	import { cleanTodoSplit, TODO_SPLIT } from '../../settings/defaults';
	import { splitter } from './splitDrag';

	let { plugin, mode, anchor, tick }: { plugin: LexDaysPlugin; mode: 'week' | 'month' | 'projects'; anchor: string; tick: number } = $props();
	const today = $derived.by(() => { void tick; return todayYmd(); });
	let previous: ReadonlyMap<string, number> | undefined;
	const model = $derived.by(() => { void tick; return todoModel(plugin, mode, anchor, today, previous); });
	$effect(() => { previous = model.positions; });
	let expanded = $state<Record<string, boolean>>({});
	let inboxLimit = $state(untrack(() => mode === 'month' ? 12 : 20));
	let openOnly = $state(false);
	let project = $state<string | null>(null);
	let moving = $state(false);
	let split = $state(untrack(() => cleanTodoSplit(plugin.settings.todoSplit)));
	function commitSplit(value: number) {
		split = value;
		if (plugin.settings.todoSplit === value) return;
		plugin.settings.todoSplit = value;
		void plugin.saveSettings();
	}
	const filtered = $derived(filterTodo(model, project, openOnly));
	const activeProject = $derived(model.projects.find((p) => p.key === project));
	const scheduleTo = $derived.by(() => {
		const period = mode === 'week' ? 'week' : 'month';
		const last = { label: mode === 'week' ? t('本周') : t('本月'), date: shortcutDate(period, anchor, plugin.settings.weekStart, today) };
		const now = { label: t('今天'), date: today };
		return mode === 'week' ? [now, last] : [last, now];
	});

	function selectProject(key: string | null) {
		project = key === project ? null : key;
		openOnly = false;
	}
	function chooseProject(event: MouseEvent) {
		const menu = new Menu();
		for (const p of model.projects) menu.addItem((item) => item.setTitle(p.title).setChecked(p.key === project).onClick(() => selectProject(p.key)));
		menu.showAtMouseEvent(event);
	}
	async function moveOverdue(rows: Task[]) {
		if (moving) return;
		moving = true;
		try { await plugin.actions.rescheduleAll(rows, today); } finally { moving = false; }
	}
</script>

<div class="lp-tdo">
	<TodoProgress label={mode === 'week' ? t('本周') : mode === 'month' ? t('本月') : t('全部项目')} done={model.done} total={model.total} />
	{#if mode === 'projects'}
		<div class="lp-tdo-body">
			<div class="lp-tdo-main is-projects">
				{#each model.groups as group (group.key)}
					{@const done = group.rows.filter((r) => isDone(r.status)).length}
					<section class="lp-tdo-section">
						<div class="lp-tdo-sec"><span class="lp-pj-dot lp-pc-{group.tone ?? 'gray'}"></span>
							<span>{group.title}</span><span class="lp-tdo-n">{done}/{group.rows.length}</span>
						</div>
						{#each group.rows.filter((r) => expanded[group.key] || !isDone(r.status)) as task ([task.path, task.line].join('\0'))}
							<TaskLine {plugin} {task} todo showProject={false} meta={taskDateLabel(task.date, today)} warn={!!task.date && task.date < today && !isDone(task.status)} />
						{/each}
						{#if done}
							<button type="button" class="lp-tdo-more" aria-expanded={!!expanded[group.key]} onclick={() => expanded[group.key] = !expanded[group.key]}>
								{expanded[group.key] ? t('收起') : t('已完成 {n} 个，展开', { n: done })}
							</button>
						{/if}
					</section>
				{/each}
			</div>
		</div>
	{:else}
		<div class="lp-tdo-body lp-tdo-board" style:--lp-todo-split="{split}%">
			<section class="lp-tdo-main" aria-label={t('待办')}
				ondragover={(e) => { if (isDraggingInboxTask()) e.preventDefault(); }}
				ondrop={(e) => { if (isDraggingInboxTask()) { e.preventDefault(); dropOn(plugin, shortcutDate(mode === 'week' ? 'week' : 'month', anchor, plugin.settings.weekStart, today)); } }}>
				<TodoComposer {plugin} {mode} {anchor} />
				{#if mode === 'month'}
					<div class="lp-tdo-filter">
						<button type="button" aria-pressed={!openOnly && project === null} onclick={() => { openOnly = false; project = null; }}>{t('全部')}</button>
						<button type="button" aria-pressed={openOnly} onclick={() => { openOnly = true; project = null; }}>{t('未完成')}</button>
						<button type="button" aria-haspopup="menu" aria-pressed={project !== null} disabled={!model.projects.length} onclick={chooseProject}>{t('按项目')}</button>
						{#if activeProject}<button type="button" class="lp-tdo-selected" onclick={() => selectProject(null)}>{activeProject.title} ×</button>{/if}
					</div>
				{/if}
				{#each filtered.groups as group (group.key)}
					<section class="lp-tdo-group">
						<div class="lp-tdo-sec" class:is-warn={group.warn} class:is-today={group.today}>
							<span>{group.title}</span>
							{#if group.sub}<span class="lp-tdo-sub">{group.sub}</span>{/if}
							<span class="lp-tdo-n">{group.rows.length}</span>
							{#if group.warn}
								{@const overdue = group.rows.filter((r) => isOpen(r.status))}
								{#if overdue.some(task => plugin.index.canMoveTask(task))}<button type="button" class="lp-tdo-move" disabled={moving} onclick={() => void moveOverdue(overdue)}>{t('全部改到今天')}</button>{/if}
							{/if}
						</div>
						{#each group.rows as task ([task.path, task.line].join('\0'))}
							<TaskLine {plugin} {task} todo workbench warn={group.warn} meta={group.key === 'today' ? '' : taskDateLabel(task.date, today)} />
						{/each}
					</section>
				{/each}
				{#if filtered.completed.length}
					<button type="button" class="lp-tdo-fold" aria-expanded={!!expanded.done} onclick={() => expanded.done = !expanded.done}>
						<span aria-hidden="true">{expanded.done ? '⌄' : '›'}</span> {t('已完成')} {filtered.completed.length}
					</button>
					{#if expanded.done}
						{#each filtered.completed as task ([task.path, task.line].join('\0'))}
							<TaskLine {plugin} {task} todo meta={taskDateLabel(task.date, today)} />
						{/each}
					{/if}
				{/if}
			</section>
			<!-- 可聚焦的 separator 是 WAI-ARIA 规定的可操作控件（窗格分割线），svelte 的规则只认不可聚焦的那种 -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="lp-tdo-split" role="separator" tabindex="0" aria-orientation="vertical" aria-label={t('调整栏宽')}
				aria-valuenow={split} aria-valuemin={TODO_SPLIT.min} aria-valuemax={TODO_SPLIT.max}
				use:splitter={{ value: split, preview: (v) => split = v, commit: commitSplit }}></div>
			<aside class="lp-tdo-side">
				{#if mode === 'month' && model.projects.length}
					<div class="lp-tdo-sec">{t('本月项目')} <span class="lp-tdo-n">{model.done} / {model.total}</span></div>
					{#each model.projects as p (p.key)}
						{@const done = p.rows.filter((r) => isDone(r.status)).length}
						<button type="button" class="lp-tdo-project lp-pc-{p.tone ?? 'gray'}" aria-pressed={project === p.key} onclick={() => selectProject(p.key)}>
							<span class="lp-pj-dot"></span><span class="lp-tdo-project-name" title={p.title}>{p.title}</span>
							<progress value={done} max={p.rows.length} aria-label={p.title}></progress><span>{done}/{p.rows.length}</span>
						</button>
					{/each}
				{/if}
				<div class="lp-tdo-sec">{t('收集箱')} <span class="lp-tdo-sub">{t('待排期')}</span><span class="lp-tdo-n">{filtered.inbox.length}</span></div>
				<TodoComposer {plugin} {mode} {anchor} inbox />
				{#each filtered.inbox.slice(0, inboxLimit) as task ([task.path, task.line].join('\0'))}
					<TaskLine {plugin} {task} todo variant="inbox" {scheduleTo} />
				{/each}
				{#if filtered.inbox.length > inboxLimit}
					<button type="button" class="lp-tdo-more" onclick={() => inboxLimit += 20}>{t('还有 {n} 条', { n: filtered.inbox.length - inboxLimit })}</button>
				{/if}
			</aside>
		</div>
	{/if}
</div>
