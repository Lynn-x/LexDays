<script lang="ts">
	import { t } from '../../i18n';
	let { label, done, total }: { label?: string; done: number; total: number } = $props();
</script>

<div class="lp-tdo-head">
	{#if label}<span>{label}</span>{/if}<span>{t('已完成')} <b>{done}</b> / {total}</span>
	<progress aria-label={t('已完成')} value={done} max={total || 1}></progress>
</div>
