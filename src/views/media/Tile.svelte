<script lang="ts">
	// 总览里的一格：封面 + 自己那一段托架 + 下方书名和状态。格与格无缝，一排托架由各格自己那段接成，
	// 折行交给 CSS，不量宽、不翻页、不影响邻格。点封面直接进单页。托架外观由 .lp-md 上的 is-shelf-* 决定。
	import { t } from '../../i18n';
	import { mediaStatusLabel, type MediaItem } from '../../domain/media';
	import type LexDaysPlugin from '../../main';
	import Cover, { MEDIA_PIGMENT } from './Cover.svelte';

	let { plugin, item, tick = 0, readonly = false, onOpen }:
		{ plugin: LexDaysPlugin; item: MediaItem; tick?: number; readonly?: boolean; onOpen: (item: MediaItem) => void } = $props();
	const rated = $derived(item.status === 'done' && item.rating > 0);
</script>

<div class="lp-md-item lp-md-k-{item.kind} lp-pc-{MEDIA_PIGMENT[item.kind]}" role="link" tabindex={readonly ? -1 : 0}
	aria-label={readonly ? undefined : item.title}
	onclick={readonly ? undefined : () => onOpen(item)}
	onkeydown={readonly ? undefined : (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(item); } }}>
	<div class="lp-md-slot">
		<span class="lp-md-rail lp-md-back" aria-hidden="true"></span>
		<Cover {plugin} {item} {tick} />
		<span class="lp-md-rail lp-md-front" aria-hidden="true"></span>
	</div>
	<div class="lp-md-cap">
		<span class="lp-md-name">{item.title}</span>
		{#if rated}
			<span class="lp-md-st lp-md-star" role="img" aria-label={t('评分 {n} 星', { n: item.rating })}>{'★'.repeat(item.rating)}<span>{'☆'.repeat(5 - item.rating)}</span></span>
		{:else}
			<span class="lp-md-st"><i class="is-{item.status}" aria-hidden="true"></i>{t(mediaStatusLabel(item.kind, item.status))}</span>
		{/if}
	</div>
</div>
