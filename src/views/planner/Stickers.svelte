<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { StickerItem } from '../../domain/stickers';
	import { monthDay, t, yearMonth } from '../../i18n';
	import type LexDaysPlugin from '../../main';
	import { icon } from '../shared';
	import StickerStamp from '../stickers/StickerStamp.svelte';
	import { importStickerFiles, openStickerViewer, stickerMenu } from '../stickers/popovers';
	import { chooseStickerFiles, hasFileTransfer, isEditableTarget, readStickersByDate } from '../stickers/shared';

	let { plugin, tick }: { plugin: LexDaysPlugin; tick: number } = $props();

	let search = $state('');
	let selecting = $state(false);
	let pickedIds = $state<Set<string>>(new Set());
	let dropOver = $state(false);
	let busy = $state(false);
	let rootEl = $state<HTMLElement | null>(null);

	const groups = $derived.by(() => {
		void tick;
		void readStickersByDate(plugin);
		return plugin.stickers?.months(search) ?? [];
	});

	const allVisible = $derived(groups.flatMap((g) => g.items));
	const pickedCount = $derived(pickedIds.size);

	function toggleSelectMode() {
		selecting = !selecting;
		if (!selecting) pickedIds = new Set();
	}

	function togglePick(id: string) {
		const next = new Set(pickedIds);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		pickedIds = next;
	}

	function openPicker() {
		const doc = rootEl?.ownerDocument ?? activeDocument;
		chooseStickerFiles(doc, (files) => {
			void importStickerFiles(plugin, files, {}, rootEl);
		});
	}

	async function removePicked() {
		if (!pickedIds.size || busy || !plugin.stickers) return;
		const targets = allVisible.filter((item) => pickedIds.has(item.id));
		if (!targets.length) return;
		busy = true;
		try {
			const ok = await plugin.stickers.removeSticker(targets);
			if (ok) {
				pickedIds = new Set();
				selecting = false;
			}
		} finally {
			busy = false;
		}
	}

	function handleCardClick(e: MouseEvent | KeyboardEvent, item: StickerItem, items: StickerItem[]) {
		if (selecting) {
			togglePick(item.id);
			return;
		}
		openStickerViewer(plugin, items, item, e.currentTarget as HTMLElement);
	}

	function handlePaste(e: ClipboardEvent) {
		if (!plugin.stickers || isEditableTarget(e.target) || !e.clipboardData) return;
		const files = plugin.stickers.transferredPhotos(e.clipboardData, 'clipboard');
		if (!files.length) return;
		e.preventDefault();
		void importStickerFiles(plugin, files, {}, rootEl);
	}

	$effect(() => {
		const doc = rootEl?.ownerDocument;
		if (!doc) return;
		doc.addEventListener('paste', handlePaste);
		return () => doc.removeEventListener('paste', handlePaste);
	});

	onDestroy(() => {
		pickedIds = new Set();
	});
</script>

<div
	class="lp-stk-page"
	class:is-drop={dropOver}
	bind:this={rootEl}
	role="region"
	aria-label={t('贴纸')}
	ondragover={(e) => {
		if (hasFileTransfer(e.dataTransfer)) {
			e.preventDefault();
			dropOver = true;
		}
	}}
	ondragleave={(e) => {
		if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) dropOver = false;
	}}
	ondrop={(e) => {
		if (!hasFileTransfer(e.dataTransfer) || !plugin.stickers) return;
		e.preventDefault();
		dropOver = false;
		const files = plugin.stickers.transferredPhotos(e.dataTransfer!, 'file');
		if (files.length) void importStickerFiles(plugin, files, {}, rootEl);
	}}
>
	<div class="lp-stk-page-bar">
		<div class="lp-stk-search">
			<span class="lp-stk-search-ic" use:icon={'search'} aria-hidden="true"></span>
			<input type="search" bind:value={search} placeholder={t('搜索贴纸')} aria-label={t('搜索贴纸')} />
		</div>
		<div class="lp-stk-page-actions">
			{#if selecting}
				<span class="lp-stk-sel-count">{t('已选 {n} 张', { n: pickedCount })}</span>
				<button type="button" class="lp-stk-link-danger" disabled={!pickedCount || busy} onclick={() => void removePicked()}>
					{t('移出贴纸')}
				</button>
				<button type="button" onclick={toggleSelectMode}>{t('取消')}</button>
			{:else if allVisible.length > 0}
				<button type="button" onclick={toggleSelectMode}>{t('选择')}</button>
			{/if}
			<button type="button" class="mod-cta lp-stk-add-btn" onclick={openPicker}>
				<span use:icon={'image-plus'} aria-hidden="true"></span>
				<span class="lp-stk-add-label">{t('添加照片')}</span>
			</button>
		</div>
	</div>

	{#if groups.length === 0}
		<div class="lp-stk-page-empty">
			<div class="lp-empty">{t('没有贴纸')}</div>
			<button type="button" class="mod-cta" onclick={openPicker}>{t('添加照片')}</button>
		</div>
	{:else}
		<div class="lp-stk-page-list">
			{#each groups as group (group.month)}
				<section class="lp-stk-month">
					<div class="lp-sec">
						<span>{yearMonth(group.month)}</span>
						<span class="lp-stk-month-cnt">{group.items.length}</span>
					</div>
					<div class="lp-stk-grid">
						{#each group.items as item (item.id)}
							{@const checked = pickedIds.has(item.id)}
							<div
								class="lp-stk-card"
								class:is-selecting={selecting}
								class:is-picked={checked}
								role="button"
								tabindex="0"
								aria-pressed={selecting ? checked : undefined}
								onclick={(e) => handleCardClick(e, item, group.items)}
								onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleCardClick(e, item, group.items); } }}
								oncontextmenu={(e) => {
									if (selecting) return;
									stickerMenu(plugin, item, e, rootEl?.ownerDocument);
								}}
							>
								{#if selecting}
									<span class="lp-stk-card-check" class:is-on={checked} aria-hidden="true">
										{#if checked}<span use:icon={'check'}></span>{/if}
									</span>
								{/if}
								<div class="lp-stk-card-stage">
									<StickerStamp {plugin} {item} size={256} tier="md" showLabel={true} tilt={true} />
								</div>
								<div class="lp-stk-card-meta">
									{#if item.label}<span class="lp-stk-card-label">{item.label}</span>{/if}
									<span class="lp-stk-card-date">{monthDay(item.date)}</span>
								</div>
							</div>
						{/each}
					</div>
				</section>
			{/each}
		</div>
	{/if}
</div>
