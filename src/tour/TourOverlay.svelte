<script lang="ts">
	import { t } from '../i18n';
	import type { PopoverPosition, TourCallbacks, TourRenderState } from './types';

	let { initialState, callbacks }: { initialState: TourRenderState; callbacks: TourCallbacks } = $props();
	let tour = $state<TourRenderState>((() => initialState)());

	export function setState(next: TourRenderState): void {
		tour = next;
	}

	let popoverEl = $state<HTMLElement | null>(null);
	let primaryBtnEl = $state<HTMLButtonElement | null>(null);
	let doneBtnEl = $state<HTMLButtonElement | null>(null);
	let displayPos = $state<PopoverPosition | null>(null);
	let lastFocusedStep = -1;
	let lastPhase: TourRenderState['phase'] = 'idle';

	const isLast = $derived(tour.stepIndex >= tour.totalSteps - 1);
	const holeVisible = $derived(tour.phase === 'step' && !tour.transitioning && tour.holeRect !== null && tour.holeRect.width > 0 && tour.holeRect.height > 0);
	const holeRadius = $derived.by(() => {
		const m = tour.holePath.match(/A([\d.]+)/);
		return m ? Number(m[1]) : 6;
	});

	// Keep the last popover coordinates while fading out so transitions never jump to (0, 0).
	$effect(() => {
		if (tour.phase !== 'step') {
			displayPos = null;
			return;
		}
		if (tour.popoverPos) displayPos = tour.popoverPos;
	});

	// Measure rendered popover dimensions in targetDoc's window and report to TourRunner.
	$effect(() => {
		const el = popoverEl;
		const phase = tour.phase;
		const doc = tour.targetDoc;
		void tour.title;
		void tour.body;
		void tour.groups;
		void tour.stepIndex;
		void tour.isMobile;
		if (!el || phase !== 'step') return;
		const report = () => {
			const rect = el.getBoundingClientRect();
			const width = Math.ceil(rect.width);
			const height = Math.ceil(rect.height);
			if (width > 0 && height > 0) callbacks.onPopoverResize({ width, height });
		};
		report();
		const win = doc.defaultView as (Window & { ResizeObserver?: typeof ResizeObserver }) | null;
		const RO = win?.ResizeObserver;
		if (!RO) return;
		const observer = new RO(report);
		observer.observe(el);
		return () => observer.disconnect();
	});

	// Steps are read-only: focus the CTA on each step and on the done card.
	$effect(() => {
		const phase = tour.phase;
		const doc = tour.targetDoc;
		const hasModal = !!doc.querySelector('.modal-container');
		if (phase === 'step' && !tour.transitioning && tour.popoverPos) {
			if (tour.stepIndex !== lastFocusedStep) {
				lastFocusedStep = tour.stepIndex;
				if (!hasModal) primaryBtnEl?.focus({ preventScroll: true });
			}
		} else if (phase !== 'step') {
			lastFocusedStep = -1;
		}
		if (phase === 'done' && lastPhase !== 'done' && !hasModal) {
			doneBtnEl?.focus({ preventScroll: true });
		}
		lastPhase = phase;
	});

	// Keep Tab inside the step popover; the views under the mask show examples only.
	$effect(() => {
		if (tour.phase !== 'step') return;
		const doc = tour.targetDoc;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== 'Tab' || doc.querySelector('.modal-container')) return;
			const controls = popoverEl && !tour.transitioning ? [...popoverEl.querySelectorAll<HTMLElement>('button:not([disabled])')] : [];
			const visible = controls.filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
			if (!visible.length) return;
			const active = doc.activeElement as HTMLElement | null;
			const idx = active ? visible.indexOf(active) : -1;
			e.preventDefault();
			const nextIdx = e.shiftKey
				? (idx <= 0 ? visible.length - 1 : idx - 1)
				: (idx < 0 || idx >= visible.length - 1 ? 0 : idx + 1);
			visible[nextIdx]?.focus();
		};
		doc.addEventListener('keydown', onKeyDown, { capture: true });
		return () => doc.removeEventListener('keydown', onKeyDown, { capture: true });
	});

	function blockPointer(node: Element) {
		const stop = (e: Event) => {
			e.preventDefault();
			e.stopPropagation();
		};
		const events = ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu', 'dragstart'] as const;
		for (const type of events) node.addEventListener(type, stop);
		return {
			destroy() {
				for (const type of events) node.removeEventListener(type, stop);
			},
		};
	}
</script>

{#snippet copy()}
	{#if tour.body}<div class="lp-tour-body">{tour.body}</div>{/if}
	{#each tour.groups as group, i (i)}
		{#if group.heading}<div class="lp-tour-sub">{group.heading}</div>{/if}
		<ul class="lp-tour-list">
			{#each group.items as item, j (j)}<li>{item}</li>{/each}
		</ul>
	{/each}
{/snippet}

{#if tour.phase !== 'idle'}
	<div
		class="lp-tour"
		class:is-welcome={tour.phase === 'welcome'}
		class:is-step={tour.phase === 'step'}
		class:is-done={tour.phase === 'done'}
		class:is-mobile={tour.isMobile}
		class:is-transitioning={tour.transitioning}
	>
		{#if tour.phase === 'welcome'}
			<div class="lp-tour-card is-welcome" role="dialog" aria-modal="false" aria-labelledby="lp-tour-welcome-title">
				<div class="lp-tour-title" id="lp-tour-welcome-title">{tour.title}</div>
				{@render copy()}
				<div class="lp-tour-foot is-card">
					<div class="lp-tour-btns">
						<button type="button" class="lp-tour-btn lp-tour-dismiss" onclick={callbacks.onDismiss}>{t('以后再说')}</button>
						<button type="button" class="lp-tour-btn lp-tour-primary" onclick={callbacks.onStart}>{t('开始')}</button>
					</div>
				</div>
			</div>
		{:else if tour.phase === 'done'}
			<div class="lp-tour-card is-done" role="dialog" aria-modal="false" aria-labelledby="lp-tour-done-title">
				<div class="lp-tour-title" id="lp-tour-done-title">{tour.title}</div>
				{@render copy()}
				<div class="lp-tour-foot is-card">
					<div class="lp-tour-btns">
						<button type="button" class="lp-tour-btn lp-tour-primary" bind:this={doneBtnEl} onclick={callbacks.onDone}>{t('完成')}</button>
					</div>
				</div>
			</div>
		{:else if tour.phase === 'step'}
			<svg class="lp-tour-svg" aria-hidden="true">
				<path class="lp-tour-mask" d={tour.holePath} fill-rule="evenodd" use:blockPointer />
				{#if holeVisible}
					{#each tour.holeRects as hole, i (i)}
						<rect class="lp-tour-ring" x={hole.x} y={hole.y} width={hole.width} height={hole.height} rx={holeRadius} ry={holeRadius} />
					{/each}
				{/if}
			</svg>

			{#if holeVisible}
				{#each tour.holeRects as hole, i (i)}
					<div
						class="lp-tour-shield"
						aria-hidden="true"
						style:left="{hole.x}px"
						style:top="{hole.y}px"
						style:width="{hole.width}px"
						style:height="{hole.height}px"
						use:blockPointer
					></div>
				{/each}
			{/if}

			{#if holeVisible && tour.spotMode !== 'none'}
				{#each tour.spots as spot, i (i)}
					<div
						class="lp-tour-spot"
						class:is-pulse={tour.spotMode === 'pulse'}
						class:is-on={tour.spotMode !== 'sweep' || tour.spotActive === i}
						aria-hidden="true"
						style:left="{spot.x}px"
						style:top="{spot.y}px"
						style:width="{spot.width}px"
						style:height="{spot.height}px"
					></div>
				{/each}
			{/if}

			{#if holeVisible && tour.holeRect && !tour.isMobile && tour.demo !== 'none'}
				<div
					class="lp-tour-demo"
					class:is-span={tour.demo === 'drag-span'}
					class:is-schedule={tour.demo === 'drag-schedule'}
					aria-hidden="true"
					style:left="{tour.holeRect.x}px"
					style:top="{tour.holeRect.y}px"
					style:width="{tour.holeRect.width}px"
					style:height="{tour.holeRect.height}px"
				>
					{#if tour.demo === 'drag-span'}
						<div class="lp-tour-span-track">
							<div class="lp-tour-span-bar"></div>
							{#if tour.demoLabels?.spanExample}
								<span class="lp-tour-span-label">{tour.demoLabels.spanExample}</span>
							{/if}
							<div class="lp-tour-cursor is-span"></div>
						</div>
					{:else if tour.demo === 'drag-schedule'}
						<div class="lp-tour-sched-stage">
							<div class="lp-tour-task-demo">
								<div class="lp-tour-task-lane">
									<div class="lp-tour-task-ghost"></div>
									<div class="lp-tour-task-pill">
										<span class="lp-tour-task-check"></span>
										{#if tour.demoLabels?.untimedTask}
											<span class="lp-tour-task-text">{tour.demoLabels.untimedTask}</span>
										{/if}
									</div>
									<div class="lp-tour-cursor is-task"></div>
								</div>
								{#if tour.demoLabels?.draggedHint}
									<div class="lp-tour-drag-hint">{tour.demoLabels.draggedHint}</div>
								{/if}
							</div>
							<div class="lp-tour-sched-track">
								<div class="lp-tour-sched-block"></div>
								{#if tour.demoLabels?.timedBlock}
									<span class="lp-tour-sched-label">{tour.demoLabels.timedBlock}</span>
								{/if}
								<div class="lp-tour-cursor is-schedule"></div>
							</div>
						</div>
					{/if}
				</div>
			{/if}

			<div
				class="lp-tour-popover"
				class:is-hidden={tour.transitioning || !tour.popoverPos}
				data-side={displayPos?.side ?? 'bottom'}
				role="dialog"
				aria-modal="false"
				aria-labelledby="lp-tour-step-title"
				bind:this={popoverEl}
				style:left={!tour.isMobile && displayPos ? `${displayPos.x}px` : undefined}
				style:top={!tour.isMobile && displayPos ? `${displayPos.y}px` : undefined}
			>
				<div class="lp-tour-title" id="lp-tour-step-title">{tour.title}</div>
				{@render copy()}
				<div class="lp-tour-foot">
					<span class="lp-tour-step">{tour.stepIndex + 1} / {tour.totalSteps}</span>
					<div class="lp-tour-btns">
						{#if !isLast}
							<button type="button" class="lp-tour-btn lp-tour-skip" disabled={tour.transitioning} onclick={callbacks.onSkip}>{t('跳过')}</button>
						{/if}
						{#if tour.stepIndex > 0}
							<button type="button" class="lp-tour-btn lp-tour-prev" disabled={tour.transitioning} onclick={callbacks.onPrev}>{t('上一步')}</button>
						{/if}
						{#if isLast}
							<button type="button" class="lp-tour-btn lp-tour-primary" disabled={tour.transitioning} bind:this={primaryBtnEl} onclick={callbacks.onDone}>{t('完成')}</button>
						{:else}
							<button type="button" class="lp-tour-btn lp-tour-primary" disabled={tour.transitioning} bind:this={primaryBtnEl} onclick={callbacks.onNext}>{t('下一步')}</button>
						{/if}
					</div>
				</div>
			</div>
		{/if}
	</div>
{/if}
