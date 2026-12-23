<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { StickerDraft } from '../../data/stickers/service';
	import type { StickerEdgeStyle, StickerItem, StickerScale } from '../../domain/stickers';
	import type { AlphaImage } from '../../domain/stickerMask';
	import { t } from '../../i18n';
	import type LexDaysPlugin from '../../main';
	import { icon } from '../shared';
	import StickerStamp from './StickerStamp.svelte';

	let { plugin, item, initialLabel, onClose }: {
		plugin: LexDaysPlugin;
		item: StickerItem;
		initialLabel?: string;
		onClose: () => void;
	} = $props();

	const styles: [StickerEdgeStyle, string][] = [
		['diecut', t('刀模白边')], ['pencil', t('细白铅笔')], ['original', t('原图照片')],
	];
	const sizes: [StickerScale | undefined, string][] = [
		[undefined, t('默认')], ['sm', t('小')], ['md', t('中')], ['lg', t('大')],
	];

	let draft = $state.raw<StickerDraft | null>(null);
	let loading = $state(true);
	let saving = $state(false);
	let failed = $state(false);
	let edgeStyle = $state(untrack(() => item.edgeStyle));
	let size = $state(untrack(() => item.size));
	let label = $state(untrack(() => initialLabel ?? item.label));
	let nameOffset = $state(untrack(() => item.nameOffset));
	let refining = $state(false);
	let brushMode = $state<'erase' | 'restore'>('erase');
	let brushSize = $state(22);
	let mask = $state.raw<AlphaImage | undefined>();
	let undoStack = $state.raw<AlphaImage[]>([]);
	let cursor = $state<{ x: number; y: number } | null>(null);
	let surface = $state<HTMLCanvasElement>();
	let stroke: { id: number; points: { x: number; y: number }[]; radius: number } | null = null;
	let alive = true;
	let request = 0;

	async function loadDraft(style: StickerEdgeStyle, manualMask = draft?.manualMask, forceCutout = draft?.forceCutout) {
		const seq = ++request;
		edgeStyle = style;
		loading = true;
		failed = false;
		try {
			const next = await plugin.stickers.prepareEdit(item, { edgeStyle: style, manualMask, forceCutout });
			if (alive && seq === request) draft = next;
		} catch {
			if (alive && seq === request) failed = true;
		} finally {
			if (alive && seq === request) loading = false;
		}
	}

	function refine() {
		if (!draft || loading || saving) return;
		mask = draft.mask;
		refining = true;
	}

	function finishRefining() {
		if (!draft || !mask || stroke) return;
		refining = false;
		cursor = null;
		if (mask !== draft.mask) void loadDraft(edgeStyle, mask);
	}

	// The finished sticker is cropped and padded. Paint against the entire source at its own ratio.
	$effect(() => {
		if (!surface || !draft || !mask) return;
		const ctx = surface.getContext('2d');
		if (!ctx) return;
		const { width, height, data } = draft.source;
		surface.width = width;
		surface.height = height;
		const pixels = ctx.createImageData(width, height);
		pixels.data.set(data);
		for (let i = 0; i < mask.alpha.length; i++) pixels.data[i * 4 + 3] = data[i * 4 + 3]! * (.14 + .86 * mask.alpha[i]!);
		ctx.putImageData(pixels, 0, 0);
	});

	function point(e: PointerEvent) {
		if (!surface) return;
		const rect = surface.getBoundingClientRect();
		const scale = surface.width / rect.width;
		const x = e.clientX - rect.left, y = e.clientY - rect.top;
		cursor = { x, y };
		return { x: x * scale, y: y * scale, radius: brushSize * scale / 2 };
	}

	function startStroke(e: PointerEvent) {
		if (!surface || !mask || e.button !== 0 || !e.isPrimary || stroke) return;
		const p = point(e);
		if (!p) return;
		surface.setPointerCapture(e.pointerId);
		stroke = { id: e.pointerId, points: [p], radius: p.radius };
	}

	function draw(e: PointerEvent) {
		const p = point(e);
		if (!p || !stroke || stroke.id !== e.pointerId || !surface) return;
		const prev = stroke.points.at(-1)!;
		stroke.points.push(p);
		const ctx = surface.getContext('2d');
		if (!ctx) return;
		ctx.save();
		ctx.lineCap = 'round';
		ctx.lineWidth = stroke.radius * 2;
		ctx.globalAlpha = .45;
		ctx.strokeStyle = surface.ownerDocument.defaultView!.getComputedStyle(surface).color;
		ctx.beginPath();
		ctx.moveTo(prev.x, prev.y);
		ctx.lineTo(p.x, p.y);
		ctx.stroke();
		ctx.restore();
	}

	function endStroke(e: PointerEvent) {
		if (!stroke || stroke.id !== e.pointerId || !mask) return;
		if (e.type === 'pointerup') {
			const last = point(e);
			if (last) stroke.points.push(last);
			// paintMask returns a fresh buffer. Limit history for large phone photos.
			const capacity = Math.max(1, Math.min(20, Math.floor(48_000_000 / mask.alpha.byteLength)));
			const next = plugin.stickers.paintMask(mask, stroke.points, stroke.radius, brushMode);
			if (next.alpha.some((v) => v > .1)) {
				undoStack = [...undoStack, mask].slice(-capacity);
				mask = next;
			} else mask = { ...mask };
		} else mask = { ...mask };
		stroke = null;
	}

	function undoStroke() {
		if (stroke || !undoStack.length) return;
		mask = undoStack.at(-1);
		undoStack = undoStack.slice(0, -1);
	}

	async function submit(remove = false) {
		if (saving || (!remove && (!draft || loading || failed))) return;
		saving = true;
		try {
			const ok = remove
				? await plugin.stickers.removeSticker([item])
				: await plugin.stickers.saveEdit(item, { ...draft!, size, label, nameOffset });
			if (ok && alive) onClose();
		} finally {
			if (alive) saving = false;
		}
	}

	onMount(() => {
		void loadDraft(edgeStyle);
		return () => { alive = false; };
	});

	$effect(() => {
		const doc = surface?.ownerDocument;
		if (!doc) return;
		function undo(e: KeyboardEvent) {
			if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
				e.preventDefault();
				e.stopPropagation();
				undoStroke();
			}
		}
		doc.addEventListener('keydown', undo, true);
		return () => doc.removeEventListener('keydown', undo, true);
	});
</script>

<div class="lp-stk-editor">
	<div class="lp-stk-editor-canvas" aria-busy={loading}>
		{#if refining && draft}
			<div class="lp-stk-surface">
				<canvas bind:this={surface} aria-label={t('修整抠图')}
					onpointerdown={startStroke} onpointermove={draw} onpointerup={endStroke}
					onpointercancel={endStroke} onlostpointercapture={endStroke} onpointerleave={() => { cursor = null; }}></canvas>
				{#if cursor}
					<span class="lp-stk-brush-ring" style:left={`${cursor.x}px`} style:top={`${cursor.y}px`}
						style:width={`${brushSize}px`} style:height={`${brushSize}px`}></span>
				{/if}
			</div>
		{:else}
			<div class="lp-stk-editor-stage" data-scale={size ?? plugin.settings.stickers.defaultSize}>
				<StickerStamp {plugin} {item} size={512} tier="lg" tilt={false} showLabel={true}
					overrideLabel={label} overrideOffset={nameOffset} draftPreview={draft?.preview} />
			</div>
			{#if failed}
				<span class="lp-stk-error" role="alert">{t('无法读取图片')}</span>
			{:else if edgeStyle !== 'original'}
				{#if draft?.preview.edgeStyle === 'original' && !loading}
					<button type="button" class="lp-stk-action lp-stk-refine" disabled={saving}
						onclick={() => void loadDraft(edgeStyle, undefined, true)}>{t('重新抠图')}</button>
				{:else}
					<button type="button" class="lp-stk-action lp-stk-refine" disabled={loading || saving} onclick={refine}>
						<span use:icon={'paintbrush'} aria-hidden="true"></span>{t('修整抠图')}
					</button>
				{/if}
			{/if}
		{/if}
	</div>

	{#if refining}
		<div class="lp-stk-toolbar">
			<div class="lp-stk-seg">
				<button type="button" aria-pressed={brushMode === 'erase'} onclick={() => { brushMode = 'erase'; }}>{t('擦除')}</button>
				<button type="button" aria-pressed={brushMode === 'restore'} onclick={() => { brushMode = 'restore'; }}>{t('恢复')}</button>
			</div>
			<label class="lp-stk-brush-size">{t('粗细')}
				<input type="range" class="slider" min="8" max="48" step="2" bind:value={brushSize} />
			</label>
			<button type="button" class="clickable-icon" aria-label={t('撤销')} disabled={!undoStack.length} onclick={undoStroke} use:icon={'undo-2'}></button>
			<button type="button" class="mod-cta" onclick={finishRefining}>{t('完成修整')}</button>
		</div>
	{:else}
		<div class="lp-stk-editor-fields">
			<div class="lp-stk-options">
				<div class="lp-stk-choice" role="group" aria-label={t('样式')}>
					<span>{t('样式')}</span>
					<div class="lp-stk-seg">
						{#each styles as [id, text] (id)}
							<button type="button" aria-pressed={edgeStyle === id} disabled={saving}
								onclick={() => { if (failed || edgeStyle !== id) void loadDraft(id); }}>{text}</button>
						{/each}
					</div>
				</div>
				<div class="lp-stk-choice" role="group" aria-label={t('大小')}>
					<span>{t('大小')}</span>
					<div class="lp-stk-seg">
						{#each sizes as [id, text] (text)}
							<button type="button" aria-pressed={size === id} disabled={saving} onclick={() => { size = id; }}>{text}</button>
						{/each}
					</div>
				</div>
			</div>
			<label class="lp-stk-field">
				<span>{t('边缘文字')}</span>
				<input type="text" bind:value={label} placeholder={t('写几个字贴在边上（选填）')} disabled={saving} />
			</label>
			{#if label.trim()}
				<label class="lp-stk-field">
					<span>{t('文字位置')}</span>
					<input type="range" class="slider" min="-0.5" max="0.5" step="0.02" bind:value={nameOffset} disabled={saving} />
				</label>
			{/if}
		</div>
		<div class="lp-stk-editor-foot">
			{#if item.selected && !plugin.stickers?.isExternal(item)}
				<button type="button" class="lp-stk-link-danger" disabled={saving} onclick={() => void submit(true)}>{item.dedicated ? t('移出贴纸') : t('移出贴纸（保留原图）')}</button>
			{/if}
			<button type="button" disabled={saving} onclick={onClose}>{t('取消')}</button>
			<button type="button" class="mod-cta" disabled={saving || loading || failed || !draft} onclick={() => void submit()}>{t('完成')}</button>
		</div>
	{/if}
</div>
