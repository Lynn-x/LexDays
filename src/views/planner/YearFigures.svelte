<script lang="ts">
	import type LexDaysPlugin from '../../main';
	import { t, getLang, yearHours } from '../../i18n';
	import { yearModel } from '../../stores/year';

	let { plugin, anchor, tick }: { plugin: LexDaysPlugin; anchor: string; tick: number } = $props();
	const figures = $derived.by(() => {
		void tick;
		const { noteDays, doneTasks, minutes, spans } = yearModel(plugin, anchor).figures;
		const number = new Intl.NumberFormat(getLang());
		return [
			[t('日记天数'), number.format(noteDays)],
			[t('完成待办'), number.format(doneTasks)],
			[t('日程小时'), yearHours(minutes)],
			[t('期间段数'), number.format(spans)],
		];
	});
</script>

<dl class="lp-yr-figs">
	{#each figures as [label, value] (label)}
		<div><dt>{label}</dt><dd class="lp-yr-num">{value}</dd></div>
	{/each}
</dl>
