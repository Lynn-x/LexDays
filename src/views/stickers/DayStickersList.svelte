<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { weekday } from '../../domain/dates';
	import type { StickerItem } from '../../domain/stickers';
	import { monthDay, t, words } from '../../i18n';
	import type LexDaysPlugin from '../../main';
	import { icon, openLine } from '../shared';
	import { galleryIndex, galleryStep, swipeStep } from './shared';
	import StickerStamp from './StickerStamp.svelte';

	let { plugin, items, initial, onEdit, onAdd, onClose }: {
		plugin: LexDaysPlugin;
		items: StickerItem[];
		initial: StickerItem;
		onEdit: (item: StickerItem) => void;
		onAdd: (item: StickerItem) => void;
		onClose: () => void;
	} = $props();

	let index = $state(untrack(() => Math.max(0, items.findIndex((v) => v.id === initial.id))));
	const current = $derived(items[index]!);
	// 旅行笔记里的图：不是当天日记，不给「添加照片」，原笔记也不叫日记
	const external = $derived(plugin.stickers?.isExternal(current) ?? false);
	const first = $derived(Math.max(0, index - 1));
	const slides = $derived(items.slice(first, index + 2));
	let stage: HTMLElement;
	let drag = $state<{ id: number; x: number; y: number } | null>(null);
	let offset = $state(0);

	function move(step: number) {
		index = galleryIndex(index, step, items.length);
		drag = null;
		offset = 0;
	}

	function start(e: PointerEvent) {
		if (items.length < 2 || e.button !== 0 || !e.isPrimary || drag) return;
		stage.setPointerCapture(e.pointerId);
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
	}

	function slide(e: PointerEvent) {
		if (drag?.id !== e.pointerId) return;
		const dx = e.clientX - drag.x;
		if (!offset && Math.abs(dx) <= Math.abs(e.clientY - drag.y)) return;
		const edge = (index === 0 && dx > 0) || (index === items.length - 1 && dx < 0);
		offset = Math.sign(dx) * Math.min(stage.clientWidth, Math.abs(dx)) * (edge ? .18 : 1);
	}

	function end(e: PointerEvent) {
		if (drag?.id !== e.pointerId) return;
		move(e.type === 'pointerup' ? swipeStep(e.clientX - drag.x, e.clientY - drag.y, stage.clientWidth) : 0);
	}

	onMount(() => {
		const doc = stage.ownerDocument;
		function keydown(e: KeyboardEvent) {
			if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
			const step = galleryStep(e.key);
			if (!step || items.length < 2) return;
			e.preventDefault();
			e.stopPropagation();
			move(step);
		}
		doc.addEventListener('keydown', keydown, true);
		return () => doc.removeEventListener('keydown', keydown, true);
	});
</script>

<div class="lp-stk-viewer">
	<div class="lp-stk-viewer-head">
		<button type="button" class="lp-stk-date" title={external ? t('打开原笔记') : t('打开日记')} onclick={() => {
			const { path, line } = current;
			onClose();
			void openLine(plugin.app, path, line);
		}}>{monthDay(current.date)} {words.weekday(weekday(current.date))}</button>
		{#if !external}
			<button type="button" class="clickable-icon" aria-label={t('添加照片')} use:icon={'plus'} onclick={() => onAdd(current)}></button>
		{/if}
		<button type="button" class="lp-stk-action" onclick={() => onEdit(current)}>{t('编辑')}</button>
	</div>
	<div class="lp-stk-gallery">
		<div class="lp-stk-slides" class:is-draggable={items.length > 1} class:is-dragging={drag !== null}
			role="group" aria-label={t('贴纸')} bind:this={stage}
			onpointerdown={start} onpointermove={slide} onpointerup={end} onpointercancel={end} onlostpointercapture={end}>
			{#each slides as item, i (item.id)}
				<div class="lp-stk-slide" aria-hidden={index !== first + i}
					style:transform={`translateX(calc(${(first + i - index) * 100}% + ${offset}px))`}>
					<StickerStamp {plugin} {item} size={512} tier="lg" showLabel={true} tilt={false} readonly />
				</div>
			{/each}
		</div>
		{#if items.length > 1}
			<button type="button" class="clickable-icon lp-stk-prev" aria-label={t('上一张')} disabled={index === 0} use:icon={'chevron-left'} onclick={() => move(-1)}></button>
			<button type="button" class="clickable-icon lp-stk-next" aria-label={t('下一张')} disabled={index === items.length - 1} use:icon={'chevron-right'} onclick={() => move(1)}></button>
		{/if}
	</div>
	{#if items.length > 1}
		<div class="lp-stk-pages" aria-live="polite" aria-atomic="true">{index + 1} / {items.length}</div>
	{/if}
</div>
