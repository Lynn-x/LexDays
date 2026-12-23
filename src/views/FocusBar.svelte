<script lang="ts">
	import { tick as flush } from 'svelte';
	import type LexDaysPlugin from '../main';
	import type { FocusTarget } from '../data/actions';
	import { todayYmd } from '../domain/dates';
	import { isOpen } from '../domain/task';
	import { scheduleKey } from '../domain/schedule';
	import { t } from '../i18n';
	import { focusDisplayTitle, timerText } from '../stores/focus';
	import { focusTitle, icon, startFocus } from './shared';

	let { plugin, tick, placement = 'top' }: { plugin: LexDaysPlugin; tick: number; placement?: 'top' | 'icon' | 'strip' } = $props();
	const timer = $derived(plugin.focus);
	const active = $derived($timer?.status === 'running' || $timer?.status === 'paused');
	const paused = $derived($timer?.status === 'paused');
	const title = $derived.by(() => { void tick; return focusDisplayTitle($timer?.title ?? ''); });
	const presets = [15, 25, 45] as const;
	const panelId = $props.id();
	let panel: HTMLElement = $state()!;
	let anchor: HTMLButtonElement = $state()!;
	let opened = $state(false);
	const choices = $derived.by(() => {
		void tick;
		if (!opened || active) return;
		const today = todayYmd();
		return { tasks: plugin.index.tasksOn(today).filter((task) => isOpen(task.status)), schedules: plugin.index.schedulesOn(today) };
	});

	function begin(target: FocusTarget) {
		panel.hidePopover();
		startFocus(plugin, target);
	}

	// 原生 popover 留在视图 DOM 里继承字号，顶层显示不受侧栏滚动容器裁切。
	function position() {
		const root = anchor.closest('.lp-today, .lp-view')!;
		const host = root.getBoundingClientRect();
		const rect = anchor.getBoundingClientRect();
		const win = anchor.ownerDocument.defaultView!;
		const left = Math.max(host.left, 0) + 4;
		const right = Math.min(host.right, win.innerWidth) - 4;
		const bottom = Math.min(host.bottom, win.innerHeight) - 4;
		const top = Math.max(host.top, 0) + 4;
		const below = bottom - rect.bottom - 4;
		const above = rect.top - top - 4;
		panel.setCssProps({ '--lp-room': (right - left) + 'px', '--lp-space': Math.max(above, below) + 'px' });
		panel.setCssProps({
			'--lp-x': Math.max(left, Math.min(rect.right, right) - panel.offsetWidth) + 'px',
			'--lp-y': (below >= above ? rect.bottom + 4 : rect.top - panel.offsetHeight - 4) + 'px',
		});
	}

	async function togglePanel(event: ToggleEvent) {
		opened = event.newState === 'open';
		if (!opened) return;
		await flush();
		if (!panel?.isConnected || !opened) return;
		position();
		panel.querySelector('button')?.focus({ preventScroll: true });
	}

	$effect(() => {
		if (!opened || !anchor || !panel) return;
		const observer = new ResizeObserver(position);
		observer.observe(anchor.closest('.lp-today, .lp-view')!);
		observer.observe(panel);
		return () => observer.disconnect();
	});
</script>

{#snippet modes()}
	<div class="lp-focus-modes">
		{#each presets as n (n)}
			<button type="button" class="clickable-icon" aria-label={t('{n} 分钟', { n })}
				aria-pressed={$timer.mode === 'pomodoro' && $timer.targetMinutes === n}
				disabled={$timer.saving || $timer.elapsedMs >= n * 60000}
				onclick={() => timer.select(n)}>{n}m</button>
		{/each}
		<button type="button" class="clickable-icon" aria-pressed={$timer.mode === 'stopwatch'} disabled={$timer.saving}
			onclick={() => timer.select(null)}>{t('正计时')}</button>
	</div>
{/snippet}

{#snippet controls(side: boolean)}
	<div class="lp-focus-controls">
		<button type="button" class="clickable-icon" aria-label={paused ? t('继续计时') : t('暂停计时')}
			disabled={$timer.saving} onclick={() => timer.toggle()}>
			<span use:icon={paused ? 'play' : 'pause'}></span>{#if side}<span class="lp-focus-verb">{paused ? t('继续') : t('暂停', undefined, 'command')}</span>{/if}
		</button>
		<button type="button" class="clickable-icon" aria-label={t('完成')} disabled={$timer.saving} onclick={() => void timer.finish()}>
			<span use:icon={'check'}></span>{#if side}<span class="lp-focus-verb">{t('完成')}</span>{/if}
		</button>
		{#if side}
			<button type="button" class="clickable-icon" aria-label={t('放弃专注')} disabled={$timer.saving} onclick={() => timer.discard()}><span use:icon={'x'}></span></button>
		{/if}
	</div>
{/snippet}

{#snippet reading()}
	<span class="lp-focus-symbol" use:icon={'timer'}></span>
	{#if paused || $timer.target}<span class="lp-focus-state">{paused ? t('已暂停') : t('正在专注')}</span>{/if}
	<span class="lp-focus-title" {title}>{title}</span>
	<b>{timerText($timer)}</b>
{/snippet}

{#if timer && !plugin.index.sandboxed}
	{#if placement === 'strip'}
		{#if active}
			<div class="lp-timer lp-focus-strip">
				<div class="lp-focus-reading">{@render reading()}</div>
				<div class="lp-focus-options">{@render modes()}{@render controls(true)}</div>
			</div>
		{/if}
	{:else if placement === 'top' || !active}
		<div class="lp-timer" class:lp-focus-active={active}>
			<button type="button" class="clickable-icon lp-focus-reading" bind:this={anchor} aria-expanded={opened}
				aria-label={active ? title + ' · ' + timerText($timer) : t('开始专注')} popovertarget={panelId}>
				{#if active}{@render reading()}{:else}<span use:icon={'timer'}></span>{/if}
			</button>
			{#if active}{@render controls(false)}{/if}
			<div class="lp-focus-panel" id={panelId} popover="auto" bind:this={panel} onbeforetoggle={togglePanel}>
				{#if opened}
					{#if active}<div class="lp-focus-reading">{@render reading()}</div>{/if}
					{@render modes()}
					{#if active}
						<button type="button" class="clickable-icon lp-focus-choice" disabled={$timer.saving}
							onclick={() => { panel.hidePopover(); timer.discard(); }}>{t('放弃')}</button>
					{:else if choices}
						<button type="button" class="clickable-icon lp-focus-choice" onclick={() => begin(null)}>
							<span use:icon={'play'}></span>{t('自由专注')}
						</button>
						{#if choices.tasks.length}
							<div class="lp-focus-sub">{t('今日待办')}</div>
							{#each choices.tasks as task (task.path + ':' + task.line)}
								{@const target = { kind: 'task', task } as const}
								<button type="button" class="clickable-icon lp-focus-choice" onclick={() => begin(target)}>
									<span use:icon={'circle'}></span><span>{focusTitle(plugin, target)}</span>
								</button>
							{/each}
						{/if}
						{#if choices.schedules.length}
							<div class="lp-focus-sub">{t('今日日程')}</div>
							{#each choices.schedules as schedule (scheduleKey(schedule))}
								{@const target = { kind: 'schedule', schedule } as const}
								<button type="button" class="clickable-icon lp-focus-choice" onclick={() => begin(target)}>
									<span>{schedule.start}</span><span>{focusTitle(plugin, target)}</span>
								</button>
							{/each}
						{/if}
					{/if}
				{/if}
			</div>
		</div>
	{/if}
{/if}
