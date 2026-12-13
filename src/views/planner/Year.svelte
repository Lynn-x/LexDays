<script lang="ts">
	import { Keymap } from 'obsidian';
	import { untrack } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import { spanDisplayName } from '../../domain/category';
	import type { Ymd } from '../../domain/dates';
	import YearTrends from './YearTrends.svelte';
	import YearHabits from './YearHabits.svelte';
	import { dateRange, getLang, shortDateRange, t, words } from '../../i18n';
	import {
		loadYearNotes,
		yearModel,
		type YearMonthNote,
	} from '../../stores/year';
	import { openPath, toneOf } from '../shared';

	let {
		plugin,
		anchor,
		tick,
		readonly = false,
		initialNotes,
		onWeek,
		onMonth,
	}: {
		plugin: LexDaysPlugin;
		anchor: Ymd;
		tick: number;
		readonly?: boolean;
		initialNotes?: YearMonthNote[];
		onWeek?: (d: Ymd) => void;
		onMonth?: (d: Ymd) => void;
	} = $props();

	const model = $derived.by(() => {
		void tick;
		return yearModel(plugin, anchor);
	});

	const emptyNotes = (): YearMonthNote[] =>
		Array.from({ length: 12 }, (_, m) => ({ month: m + 1, path: '', exists: false, sentence: '' }));

	let noteState = $state<{ year: number; notes: YearMonthNote[] }>(
		untrack(() => ({ year: model.year, notes: initialNotes ?? emptyNotes() })),
	);
	let noteSeq = 0;

	async function reloadNotes(targetYear = model.year) {
		const req = ++noteSeq;
		try {
			const next = await loadYearNotes(plugin, targetYear);
			if (req !== noteSeq || targetYear !== yearModel(plugin, anchor).year) return;
			noteState = { year: targetYear, notes: next };
		} catch (error) {
			console.error('[LexDays] Failed to load year monthly notes:', error);
		}
	}

	$effect(() => {
		void tick;
		const curYear = model.year;
		if (plugin.index.sandboxed) {
			noteSeq++;
			noteState = { year: curYear, notes: emptyNotes() };
			return;
		}
		if (readonly && initialNotes !== undefined) {
			noteSeq++;
			noteState = { year: curYear, notes: initialNotes };
			return;
		}
		void reloadNotes(curYear);
	});

	const notes = $derived.by((): YearMonthNote[] => {
		void tick;
		if (plugin.index.sandboxed) return emptyNotes();
		if (readonly && initialNotes !== undefined) return initialNotes;
		return noteState.year === model.year ? noteState.notes : emptyNotes();
	});

	function openDay(date: Ymd, e: MouseEvent | KeyboardEvent) {
		if (readonly) return;
		const path = model.dailyPath(date);
		if (path) {
			if (!plugin.index.sandboxed) void openPath(plugin.app, path, Keymap.isModEvent(e));
		} else {
			onWeek?.(date);
		}
	}

</script>

<div class="lp-yr">
	<div class="lp-yr-months">
		{#each model.months as row, i (row.month)}
			{@const note = notes[i]}
			<section class="lp-yr-month" class:is-quiet={!note?.sentence && !row.highlights.length}>
				{#snippet monthHead()}
					<span class="lp-yr-month-number" class:is-now={row.current}>{row.month}{#if getLang() === 'zh'}<small>{t('月')}</small>{/if}</span>
					<span class="lp-yr-script" lang="en">{words.monthEn(row.month)}</span>
					{#if row.noteDays || row.doneTasks}
						<span class="lp-yr-month-count"><span>{t('{n} 天', { n: row.noteDays })}</span><span>{t('完成 {n} 条', { n: row.doneTasks })}</span></span>
					{/if}
				{/snippet}
				{#if readonly}
					<div class="lp-yr-mlabel">{@render monthHead()}</div>
				{:else}
					<button type="button" class="lp-yr-mlabel" aria-label={words.month(row.month)} onclick={() => onMonth?.(row.anchor)}>{@render monthHead()}</button>
				{/if}
				{#if note?.sentence}
					{#if !readonly && note.exists}
						<button type="button" class="lp-yr-sent lp-ink" onclick={(e) => !plugin.index.sandboxed && openPath(plugin.app, note.path, Keymap.isModEvent(e))}>{note.sentence}</button>
					{:else}
						<p class="lp-yr-sent lp-ink">{note.sentence}</p>
					{/if}
				{/if}
				{#each row.highlights as span (span.start + span.name)}
					{#snippet spanLabel()}
						<span class="lp-yr-marker {toneOf(plugin, span.name)}"><span class="lp-ink">{spanDisplayName(span.name)}</span></span>
						<span class="lp-yr-sdate">{shortDateRange(span.start, span.end)}</span>
					{/snippet}
					{#if readonly}
						<div class="lp-yr-span">{@render spanLabel()}</div>
					{:else}
						<button type="button" class="lp-yr-span" title={dateRange(span.start, span.end)} onclick={() => onWeek?.(span.start < row.anchor ? row.anchor : span.start)}>{@render spanLabel()}</button>
					{/if}
				{/each}
			</section>
		{/each}
	</div>

	<footer class="lp-yr-foot">
		<YearTrends {model} {readonly} onDay={openDay} />
		<YearHabits {plugin} habits={model.habits} {readonly} />
	</footer>
</div>
