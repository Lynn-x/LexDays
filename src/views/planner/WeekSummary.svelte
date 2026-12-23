<script lang="ts">
	// 周八格（第 1 格）与周时间轴（第 8 栏）共用的「本周总结」（细线分隔样式）：
	// 无总结时不占空间；有总结时以细线与上方「本周重点」隔开，用 SummaryLines 完整渲染 Markdown，
	// 超过约 6 行无滚动条静默滚动；点击正文或小标题打开周记（保留行内链接本身的点击）。
	import type { HoverParent } from 'obsidian';
	import type LexDaysPlugin from '../../main';
	import type { WeeklyNoteState } from '../../data/periodicNotes';
	import { t } from '../../i18n';
	import SummaryLines from '../SummaryLines.svelte';

	let { plugin, weekly, weeklyDate, hoverParent, readonly = false }: {
		plugin: LexDaysPlugin;
		weekly: WeeklyNoteState;
		weeklyDate: string;
		hoverParent?: HoverParent;
		readonly?: boolean;
	} = $props();

	const summary = $derived((weekly.summary ?? '').trim());

	function openWeekly(e: MouseEvent) {
		if (readonly) return;
		const el = e.target as HTMLElement | null;
		if (el?.closest('a, .lp-tag, [role="link"]')) return;
		void plugin.actions.openWeekly(weeklyDate);
	}
</script>

{#if summary}
	<div class="lp-wsum">
		<div class="lp-wsum-head">{t('本周总结')}</div>
		{#if readonly}
			<div class="lp-wsum-body is-ro">
				<SummaryLines {plugin} text={summary} sourcePath={weekly.expectedWeeklyPath} source="weekly-summary" {hoverParent} readonly />
			</div>
		{:else}
			<div class="lp-wsum-body" role="button" tabindex="0"
				onclick={openWeekly}
				onkeydown={(e) => { if (e.key === 'Enter') void plugin.actions.openWeekly(weeklyDate); }}>
				<SummaryLines {plugin} text={summary} sourcePath={weekly.expectedWeeklyPath} source="weekly-summary" {hoverParent} />
			</div>
		{/if}
	</div>
{/if}
