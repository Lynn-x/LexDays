<script lang="ts">
	// 星级：点第 n 颗打 n 分，再点同一颗清掉；只读时只显示。
	import { t } from '../../i18n';

	let { value, readonly = false, onRate }: { value: number; readonly?: boolean; onRate?: (n: number) => void } = $props();
</script>

<span class="lp-md-stars" role={readonly ? 'img' : 'group'} aria-label={t('评分 {n} 星', { n: value })}>
	{#each [1, 2, 3, 4, 5] as n (n)}
		{#if readonly}
			<span class:is-on={n <= value} aria-hidden="true">{n <= value ? '★' : '☆'}</span>
		{:else}
			<button type="button" class:is-on={n <= value} aria-label={t('{n} 星', { n })} aria-pressed={n <= value}
				onclick={(e) => { e.stopPropagation(); onRate?.(n === value ? 0 : n); }}>{n <= value ? '★' : '☆'}</button>
		{/if}
	{/each}
</span>
