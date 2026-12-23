<script lang="ts">
	// 周八格、月历格、年总览里「读完 / 看完 / 听完」那天的直角迷你封面章：
	// 直角、细边，和不规则白边的照片贴纸区分开；点一下进这部作品的详情。设置 → 外观可关。
	import type LexDaysPlugin from '../../main';
	import { t } from '../../i18n';
	import type { MediaItem } from '../../domain/media';

	let { plugin, items, max = 2, variant = 'week', readonly = false }:
		{ plugin: LexDaysPlugin; items: MediaItem[]; max?: number; variant?: 'week' | 'month' | 'year'; readonly?: boolean } = $props();
	const shown = $derived(items.slice(0, max));
	let failed = $state<Record<string, boolean>>({});

	function open(e: MouseEvent, item: MediaItem) {
		e.stopPropagation();
		void plugin.openPlanner(undefined, { mode: 'media', media: item.path, todo: false });
	}
</script>

{#if shown.length}
	<span class="lp-md-posters is-{variant}">
		{#each shown as item (item.path)}
			{@const src = plugin.media.coverSrc(item)}
			{#if readonly}
				<span class="lp-md-poster lp-md-k-{item.kind}" title={item.title}>
					{#if src && !failed[item.path]}<img src={src} alt={item.title} draggable="false" />{:else}<span class="lp-md-poster-text">{item.title}</span>{/if}
				</span>
			{:else}
				<button type="button" class="lp-md-poster lp-md-k-{item.kind}" aria-label={t('《{title}》', { title: item.title })} title={item.title}
					onclick={(e) => open(e, item)} onpointerdown={(e) => e.stopPropagation()}>
					{#if src && !failed[item.path]}<img src={src} alt="" draggable="false" onerror={() => { failed = { ...failed, [item.path]: true }; }} />{:else}<span class="lp-md-poster-text">{item.title}</span>{/if}
				</button>
			{/if}
		{/each}
		{#if items.length > max}<span class="lp-md-poster-more">+{items.length - max}</span>{/if}
	</span>
{/if}
