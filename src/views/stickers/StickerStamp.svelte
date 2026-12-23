<script lang="ts">
	import type { StickerImages } from '../../data/stickers/cache';
	import type { Stickers } from '../../data/stickers/service';
	import type { ContourTextResult } from '../../domain/contourText';
	import type { StickerItem, StickerScale } from '../../domain/stickers';
	import type { StickerSize } from '../../domain/stickerMask';
	import type LexDaysPlugin from '../../main';
	import { getExportStickerTracker } from './exportWait';
	import {
		makeTextMeasurer,
		photoResourceUrl,
		resolveStickerFontFamily,
		stickerBaseFontSize,
		stickerFontFamily,
		stickerTilt,
	} from './shared';

	type ResolvedAsset = Awaited<ReturnType<Stickers['resolveAssets']>>;

	let {
		plugin,
		item,
		size = 256,
		tier = 'md',
		scale,
		showLabel = false,
		tilt = true,
		overrideLabel,
		overrideOffset,
		draftPreview,
		readonly = false,
		interactive = false,
		onclick,
		oncontextmenu,
	}: {
		plugin: LexDaysPlugin;
		item: StickerItem;
		size?: StickerSize;
		scale?: StickerScale;
		tier?: 'lg' | 'md' | 'sm' | 'xs';
		showLabel?: boolean;
		tilt?: number | boolean;
		overrideLabel?: string;
		overrideOffset?: number;
		draftPreview?: StickerImages;
		readonly?: boolean;
		interactive?: boolean;
		onclick?: (e: MouseEvent) => void;
		oncontextmenu?: (e: MouseEvent) => void;
	} = $props();

	const arcId = $props.id();
	const tracker = getExportStickerTracker();
	let wrapEl = $state<HTMLElement | null>(null);
	let resolved = $state<ResolvedAsset | null>(null);
	let failed = $state(false);
	let fontRev = $state(0);

	const effectiveLabel = $derived((overrideLabel ?? item.label).trim());
	const effectiveOffset = $derived(overrideOffset ?? item.nameOffset);
	const allowLabel = $derived(showLabel && size >= 256 && tier !== 'sm' && tier !== 'xs' && effectiveLabel.length > 0);
	const fallbackSrc = $derived(photoResourceUrl(plugin, item.photoPath));
	// The renderer can return the original photo when no mask is available.
	// Never mount that fallback on an export stage that requested a cutout.
	const activeImages = $derived<StickerImages | null>(draftPreview ??
		(tracker && resolved?.edgeStyle !== item.edgeStyle ? null : resolved));
	const effectiveStyle = $derived(activeImages?.edgeStyle ?? item.edgeStyle);
	const ready = $derived(!!activeImages || (!tracker && failed));
	const angle = $derived(typeof tilt === 'number' ? tilt : tilt ? stickerTilt(item.id) : 0);

	$effect(() => {
		if (draftPreview) {
			resolved = null;
			failed = false;
			return;
		}
		const service = plugin.stickers;
		if (tracker) resolved = null;
		if (!service) {
			failed = true;
			return;
		}
		let cancelled = false;
		failed = false;
		const req = service.resolveAssets(item, size).then(
			(asset) => {
				if (!cancelled) resolved = asset;
			},
			() => {
				if (!cancelled) {
					resolved = null;
					failed = true;
				}
			},
		);
		tracker?.track(req);
		return () => { cancelled = true; };
	});

	$effect(() => {
		if (!allowLabel) return;
		const service = plugin.stickers;
		const doc = wrapEl?.ownerDocument ?? (typeof activeDocument !== 'undefined' ? activeDocument : undefined);
		if (!service || !doc) return;
		let cancelled = false;
		const req = service.font.load(doc).then((loaded) => {
			if (!cancelled && loaded) fontRev++;
		}, () => {});
		tracker?.track(req);
		return () => { cancelled = true; };
	});

	const arc = $derived.by((): { layout: ContourTextResult; fontSize: number; family: string } | null => {
		void fontRev;
		if (!allowLabel || !activeImages || !activeImages.contourMask) return null;
		const service = plugin.stickers;
		if (!service) return null;
		const maxSide = Math.max(activeImages.width, activeImages.height, 1);
		const baseSize = stickerBaseFontSize(effectiveLabel, maxSide, tier);
		const doc = wrapEl?.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined);
		const measure = makeTextMeasurer(doc, resolveStickerFontFamily(effectiveLabel, doc, wrapEl));
		const layout = draftPreview
			? service.nameLayout({ ...item, label: effectiveLabel, nameOffset: effectiveOffset }, activeImages.contourMask, baseSize, measure)
			: resolved?.nameLayout(baseSize, measure);
		if (!layout || (!layout.positions.length && !layout.script)) return null;
		return {
			layout,
			fontSize: baseSize * layout.fontScale,
			family: stickerFontFamily(effectiveLabel),
		};
	});

	const clickable = $derived(!readonly && interactive);
	const altText = $derived(effectiveLabel || item.photoPath.split('/').pop() || '');
</script>

{#snippet layers()}
	{#if activeImages && effectiveStyle === 'pencil' && activeImages.pencilStroke}
		<img class="lp-stk-pstroke" src={activeImages.pencilStroke} alt="" aria-hidden="true" draggable="false" />
		<img class="lp-stk-pcut" src={activeImages.cutout} alt={altText} draggable="false" />
	{:else if activeImages}
		<img class="lp-stk-img" class:is-original={effectiveStyle === 'original'} src={activeImages.cutout} alt={altText} draggable="false" />
	{:else if !tracker && fallbackSrc}
		<img class="lp-stk-img is-placeholder" src={fallbackSrc} alt={altText} draggable="false" />
	{:else}
		<span class="lp-stk-empty" aria-hidden="true"></span>
	{/if}
	{#if arc && activeImages}
		<svg class="lp-stk-arc" viewBox={`0 0 ${activeImages.width} ${activeImages.height}`} aria-hidden="true">
			{#if arc.layout.script}
				<defs><path id={arcId} d={arc.layout.script.path} /></defs>
				<text font-size={arc.fontSize.toFixed(2)} font-family={arc.family}><textPath
					href={'#' + arcId} startOffset={arc.layout.script.center}>{arc.layout.script.text}</textPath></text>
			{/if}
			{#each arc.layout.positions as p, i (`${i}:${p.char}`)}
				<text
					x={p.x.toFixed(2)}
					y={p.y.toFixed(2)}
					transform={`rotate(${p.rotateDeg.toFixed(2)} ${p.x.toFixed(2)} ${p.y.toFixed(2)})`}
					font-size={arc.fontSize.toFixed(2)}
					font-family={arc.family}
				>{p.char}</text>
			{/each}
		</svg>
	{/if}
{/snippet}

{#if clickable}
	<button
		type="button"
		class={`lp-stk-wrap is-${tier} is-btn`}
		class:is-pencil={effectiveStyle === 'pencil'}
		class:is-original={effectiveStyle === 'original'}
		class:has-label={allowLabel}
		data-scale={scale}
		data-sticker-id={item.id}
		data-sticker-ready={ready ? 'true' : 'false'}
		data-sticker-style={effectiveStyle}
		style:transform={angle ? `rotate(${angle.toFixed(2)}deg)` : undefined}
		style:aspect-ratio={activeImages ? `${activeImages.width} / ${activeImages.height}` : undefined}
		aria-label={altText || item.date}
		title={effectiveLabel || undefined}
		bind:this={wrapEl}
		{onclick}
		{oncontextmenu}
	>{@render layers()}</button>
{:else}
	<span
		class={`lp-stk-wrap is-${tier}`}
		class:is-pencil={effectiveStyle === 'pencil'}
		class:is-original={effectiveStyle === 'original'}
		class:has-label={allowLabel}
		data-scale={scale}
		data-sticker-id={item.id}
		data-sticker-ready={ready ? 'true' : 'false'}
		data-sticker-style={effectiveStyle}
		style:transform={angle ? `rotate(${angle.toFixed(2)}deg)` : undefined}
		style:aspect-ratio={activeImages ? `${activeImages.width} / ${activeImages.height}` : undefined}
		title={!readonly && effectiveLabel ? effectiveLabel : undefined}
		bind:this={wrapEl}
	>{@render layers()}</span>
{/if}
