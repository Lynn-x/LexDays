<script lang="ts">
	import { weekday, type Ymd } from '../../domain/dates';
	import { MOODS } from '../../domain/mood';
	import type { YearCell } from '../../domain/year';
	import type { YearModel } from '../../stores/year';
	import { monthDay, t, words, yearHours } from '../../i18n';

	let { model, readonly, onDay }: { model: YearModel; readonly: boolean; onDay?: (date: Ymd, e: MouseEvent) => void } = $props();
	const ribbon = $derived('linear-gradient(to right, ' + model.moodStops.map(({ strength, position }) => {
		const tone = strength !== null && strength < 0 ? 'var(--lp-yr-blue)' : 'var(--lp-yr-apricot)';
		const color = strength === null ? 'var(--lp-yr-paper)' : `color-mix(in oklab, ${tone} ${Math.abs(strength)}%, var(--lp-yr-grey))`;
		return `${color} ${position.toFixed(3)}%`;
	}).join(', ') + ')');

	function shareLabel(seg: { name: string; minutes: number; percent: number }): string {
		return t('{name} {hours} 小时（{p}%）', {
			name: seg.name,
			hours: yearHours(seg.minutes),
			p: seg.percent,
		});
	}

	function cellTip(cell: YearCell): string {
		const head = `${monthDay(cell.date)} ${words.weekday(weekday(cell.date))}`;
		const moodText = cell.word ?? (cell.level ? t(MOODS[cell.level - 1]!.label) : '');
		return [head, moodText, cell.summaryFirst].filter(Boolean).join('\n');
	}
</script>

<section class="lp-yr-trends">
	<div class="lp-yr-caption">{t('心情')}
		<span class="lp-yr-key">
			{#each [MOODS[0]!, MOODS[2]!, MOODS[4]!] as mood (mood.n)}
				<span class="is-m{mood.n}">{t(mood.label)}</span>
			{/each}
		</span>
	</div>
	<div class="lp-yr-mood" style:background-image={ribbon} role="group" aria-label={t('心情')}>
		{#if !readonly}
			{#each model.days as cell (cell.date)}
				{#if cell.mark !== 'future'}
					<button type="button" class="lp-yr-day" data-date={cell.date} aria-label={cellTip(cell)} data-tooltip-position="top" tabindex="-1" onclick={(e) => onDay?.(cell.date, e)}></button>
				{:else}
					<span class="lp-yr-day" data-date={cell.date}></span>
				{/if}
			{/each}
		{/if}
	</div>
	<div class="lp-yr-ticks" aria-hidden="true">
		{#each model.months as row (row.month)}<span style:flex-grow={row.cells.length}>{row.month}</span>{/each}
	</div>
	{#if model.share.mode === 'category' && model.share.segments.length}
		<div class="lp-yr-share lp-wshare" role="img" aria-label={t('分类占比')}>
			{#each model.share.segments as seg (seg.id)}
				<span class="lp-wshare-seg lp-pc-{seg.color}" style:flex-grow={seg.minutes}></span>
			{/each}
		</div>
		<div class="lp-yr-share-key">
			{#each model.share.segments as seg (seg.id)}
				<span class="lp-pc-{seg.color}" title={shareLabel(seg)}>{seg.name} {seg.percent}%</span>
			{/each}
		</div>
	{/if}
</section>
