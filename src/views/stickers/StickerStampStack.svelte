<script module lang="ts">
	// 日历只让出贴纸和数量按钮，整行测宽的留白仍属于日期格。
	export const STICKER_BUTTON = '.lp-stk-stack > button';
</script>

<script lang="ts">
	import type { StickerItem } from '../../domain/stickers';
	import type { StickerSize } from '../../domain/stickerMask';
	import type LexDaysPlugin from '../../main';
	import { t } from '../../i18n';
	import { openStickerViewer, stickerMenu } from './popovers';
	import { stickerRowSpace } from './shared';
	import StickerStamp from './StickerStamp.svelte';

	let {
		plugin,
		items,
		shown,
		size = 256,
		variant = 'week',
		max = 3,
		fit = false,
		showLabel = false,
		readonly = false,
	}: {
		plugin: LexDaysPlugin;
		items: StickerItem[];
		shown?: StickerItem[];
		size?: StickerSize;
		variant?: 'week' | 'badge' | 'month' | 'year' | 'today';
		max?: number;
		fit?: boolean;
		showLabel?: boolean;
		readonly?: boolean;
	} = $props();

	let row = $state<HTMLDivElement>();
	// Start with the count so a narrow slot never requests hidden photos, even on the export stage.
	let widthEm = $state(0);
	$effect(() => {
		const el = row;
		const win = el?.ownerDocument.defaultView;
		if (!fit || !el || !win) return;
		const measure = () => {
			const style = win.getComputedStyle(el);
			widthEm = parseFloat(style.width) / parseFloat(style.fontSize);
		};
		measure();
		const observer = new win.ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	});
	const sides = $derived(fit ? stickerRowSpace(widthEm, items.length, variant === 'month'
		? items.slice(0, 2).map(item => item.size ?? plugin.settings.stickers.defaultSize)
		: undefined) : undefined);
	const visible = $derived(shown ?? items.slice(0, sides?.length ?? max));
	const nextHidden = $derived(items.find((item) => !visible.some((v) => v.id === item.id)));
	const extra = $derived(items.length - visible.length);
	const tier = $derived<'lg' | 'md' | 'sm' | 'xs'>(
		variant === 'today' ? 'lg'
			: variant === 'week' ? 'md'
			: variant === 'month' || variant === 'year' ? 'sm'
			: 'xs',
	);
	const singleLabel = $derived(showLabel && (variant === 'today' || (variant === 'week' && items.length === 1)));

	function handleClick(e: MouseEvent, item: StickerItem) {
		if (readonly) return;
		e.stopPropagation();
		openStickerViewer(plugin, items, item, e.currentTarget as HTMLElement);
	}

	function handleContext(e: MouseEvent, item: StickerItem) {
		if (readonly) return;
		e.stopPropagation();
		const target = e.currentTarget as HTMLElement;
		stickerMenu(plugin, item, e, target.ownerDocument);
	}
</script>

{#if items.length > 0}
	<div class={`lp-stk-stack is-${variant}`} class:is-readonly={readonly} class:is-fitted={fit} bind:this={row}
		style:--lp-stk-first={sides?.[0] ? `${sides[0]}em` : undefined}
		style:--lp-stk-second={sides?.[1] ? `${sides[1]}em` : undefined}>
		{#each visible as item (item.id)}
			<StickerStamp
				{plugin}
				{item}
				{size}
				{tier}
				scale={item.size ?? plugin.settings.stickers.defaultSize}
				showLabel={singleLabel}
				{readonly}
				interactive={!readonly}
				onclick={(e) => handleClick(e, item)}
				oncontextmenu={(e) => handleContext(e, item)}
			/>
		{/each}
		{#if extra > 0}
			{#if readonly}
				<span class="lp-stk-count">+{extra}</span>
			{:else}
				<button
					type="button"
					class="lp-stk-count"
					aria-label={`${t('打开贴纸')} +${extra}`}
					onclick={(e) => handleClick(e, nextHidden!)}
					oncontextmenu={(e) => handleContext(e, nextHidden!)}
				>+{extra}</button>
			{/if}
		{/if}
	</div>
{/if}
