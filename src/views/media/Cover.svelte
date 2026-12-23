<script lang="ts" module>
	import type { MediaKind } from '../../domain/media';
	/** 书、影视、音乐各取期间条同一套色板里的一支：珊瑚红、琥珀黄、青金蓝 */
	export const MEDIA_PIGMENT: Record<MediaKind, string> = { book: 'red', screen: 'yellow', music: 'blue' };
</script>

<script lang="ts">
	// 正面封面：0.5px 描边、1.5px 纸厚、柔和落影；书有书脊压槽，唱片右侧露出盘芯。
	// 没有封面或外链加载失败时，用书名 + 作者排一张干净的封面。
	import type LexDaysPlugin from '../../main';
	import type { MediaItem } from '../../domain/media';

	let { plugin, item, tick = 0 }: { plugin: LexDaysPlugin; item: MediaItem; tick?: number } = $props();
	let failed = $state('');
	const src = $derived.by(() => { void tick; return plugin.media.coverSrc(item); });
	const shown = $derived(src && failed !== src ? src : null);
</script>

<span class="lp-md-cover lp-md-k-{item.kind}">
	{#if item.kind === 'music'}<span class="lp-md-disc" aria-hidden="true"></span>{/if}
	<span class="lp-md-art">
		{#if shown}
			<img src={shown} alt="" draggable="false" onerror={() => { failed = shown; }} />
		{:else}
			<span class="lp-md-lettering">
				<span class="lp-md-lettering-title">{item.title}</span>
				{#if item.creator}<span class="lp-md-lettering-by">{item.creator}</span>{/if}
			</span>
		{/if}
	</span>
</span>
