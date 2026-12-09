<script lang="ts">
	// 年视图（A4 竖版手账海报，屏幕互动与离屏只读导出共用）：
	// 自上而下四段回答四个问题：① 今年留下了多少与时间去向 → ② 365 天心情与记录点阵（12×31）→ ③ 习惯全年坚持 → ④ 期间与月度总结。
	// 数据只读自 stores/year，不逐天扫库，点击绝不隐式新建日记或月记。
	import { Keymap } from 'obsidian';
	import { untrack } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import { spanDisplayName } from '../../domain/category';
	import { weekday, type Ymd } from '../../domain/dates';
	import { MOODS } from '../../domain/mood';
	import { capSpans, monthFillLevel, type YearCell, type YearSpan } from '../../domain/year';
	import { dateRange, getLang, monthDay, t, words } from '../../i18n';
	import {
		loadYearNotes,
		YEAR_EXPORT_MAX_HABITS,
		YEAR_EXPORT_MAX_SPANS,
		yearModel,
		type YearMonthNote,
	} from '../../stores/year';
	import { habitMenu, habitTone, longpress, openPath, toneOf } from '../shared';
	import { HabitModal } from '../today/HabitModal';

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

	const DAYS_31 = Array.from({ length: 31 }, (_, i) => i + 1);
	const TOKEN = '\uE000';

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

	const fmtInt = (n: number): string =>
		new Intl.NumberFormat(getLang(), { maximumFractionDigits: 0 }).format(n);

	function fmtHours(minutes: number): string {
		const raw = minutes / 60;
		const rounded = raw < 9.95 ? Math.round(raw * 10) / 10 : Math.round(raw);
		return new Intl.NumberFormat(getLang(), { maximumFractionDigits: 1 }).format(rounded);
	}

	function splitNum(phrase: string, num: string): { before: string; num: string; after: string } {
		const [before = '', after = ''] = phrase.split(TOKEN);
		return { before, num, after };
	}

	const figureItems = $derived([
		splitNum(t('日记 {n} 天', { n: TOKEN }), fmtInt(model.figures.noteDays)),
		splitNum(t('完成待办 {n} 条', { n: TOKEN }), fmtInt(model.figures.doneTasks)),
		splitNum(t('日程 {n} 小时', { n: TOKEN }), fmtHours(model.figures.minutes)),
		splitNum(t('期间 {n} 段', { n: TOKEN }), fmtInt(model.figures.spans)),
	]);

	function shareLabel(seg: { name: string; minutes: number; percent: number }): string {
		return t('{name} {hours} 小时（{p}%）', {
			name: seg.name,
			hours: fmtHours(seg.minutes),
			p: seg.percent,
		});
	}

	const moodLegend = $derived([
		{ cls: 'is-none', label: t('没有记录') },
		{ cls: 'is-note', label: t('没记心情') },
		...MOODS.map((m) => ({ cls: `is-m${m.n}`, label: t(m.label) })),
	]);

	function dotClass(cell: YearCell): string {
		const state = cell.mark === 'mood' && cell.level
			? `is-m${cell.level}`
			: cell.mark === 'word'
				? 'is-note'
				: `is-${cell.mark}`;
		return [
			'lp-yr-dot',
			state,
			cell.today ? 'is-today' : '',
			!readonly && cell.mark !== 'future' ? 'is-hit' : '',
		].filter(Boolean).join(' ');
	}

	function cellTip(cell: YearCell): string {
		const head = `${monthDay(cell.date)} ${words.weekday(weekday(cell.date))}`;
		const moodText = cell.word ?? (cell.level ? t(MOODS[cell.level - 1]!.label) : '');
		return [head, moodText, cell.summaryFirst].filter(Boolean).join('\n');
	}

	function openDay(date: Ymd, e: MouseEvent | KeyboardEvent) {
		if (readonly) return;
		const path = model.dailyPath(date);
		if (path) {
			if (!plugin.index.sandboxed) void openPath(plugin.app, path, Keymap.isModEvent(e));
		} else {
			onWeek?.(date);
		}
	}

	function monthAnchor(month: number): Ymd {
		return `${model.year}-${String(month).padStart(2, '0')}-01`;
	}

	const shownHabits = $derived(readonly ? model.habits.slice(0, YEAR_EXPORT_MAX_HABITS) : model.habits);
	const moreHabits = $derived(readonly ? Math.max(0, model.habits.length - shownHabits.length) : 0);

	const spanCap = $derived(
		readonly ? capSpans(model.spans, YEAR_EXPORT_MAX_SPANS) : { shown: model.spans, more: 0 },
	);

	function spanDateLabel(span: YearSpan): string {
		const prefix = `${model.year}-`;
		if (span.start.startsWith(prefix) && span.end.startsWith(prefix)) {
			return span.start === span.end ? monthDay(span.start) : `${monthDay(span.start)} – ${monthDay(span.end)}`;
		}
		return dateRange(span.start, span.end);
	}

	const hasAnySummary = $derived(notes.some((n) => Boolean(n.sentence)));
	const showSpans = $derived(spanCap.shown.length > 0);
	const showNotes = $derived(!readonly || hasAnySummary);
</script>

<div class="lp-yr">
	<div class="lp-yr-head">
		<div class="lp-yr-figs">
			{#each figureItems as item, idx (idx)}
				<span class="lp-yr-fig">{item.before}<b class="lp-yr-num">{item.num}</b>{item.after}</span>
			{/each}
		</div>
		{#if model.share.mode !== 'none' && model.share.segments.length > 0}
			<div
				class="lp-wshare"
				role="img"
				aria-label={model.share.mode === 'project' ? t('跨项目投入占比') : t('分类占比')}
			>
				{#each model.share.segments as seg (seg.id)}
					<span
						class="lp-wshare-seg lp-pc-{seg.color}"
						style:flex-grow={seg.minutes}
						title={readonly ? undefined : shareLabel(seg)}
					></span>
				{/each}
			</div>
			<div class="lp-yr-legend">
				{#each model.share.segments as seg (seg.id)}
					<span class="lp-yr-litem">
						<i class="lp-yr-ldot lp-pc-{seg.color}" aria-hidden="true"></i>
						<span>{shareLabel(seg)}</span>
					</span>
				{/each}
			</div>
		{/if}
	</div>

	<section class="lp-yr-sec is-mood">
		<div class="lp-sec lp-yr-mhead">
			<span>{t('心情')}</span>
			<div class="lp-yr-legend">
				{#each moodLegend as item (item.cls)}
					<span class="lp-yr-litem">
						<i class="lp-yr-dot {item.cls}" aria-hidden="true"></i>
						<span>{item.label}</span>
					</span>
				{/each}
			</div>
		</div>
		<div class="lp-yr-mood" role="grid" aria-label={t('心情')}>
			<div class="lp-yr-mrow is-head" role="row">
				<span class="lp-yr-mlabel" aria-hidden="true"></span>
				{#each DAYS_31 as d (d)}
					<span
						class="lp-yr-dhead"
						class:is-key={d === 1 || d === 10 || d === 20 || d === 30}
						role="columnheader"
					>{d}</span>
				{/each}
			</div>
			{#each model.months as row (row.month)}
				<div class="lp-yr-mrow" role="row">
					{#if readonly}
						<span class="lp-yr-mlabel" role="rowheader">{words.monthShort(row.month)}</span>
					{:else}
						<button
							type="button"
							class="lp-yr-mlabel"
							onclick={() => onMonth?.(monthAnchor(row.month))}
						>{words.monthShort(row.month)}</button>
					{/if}
					{#each row.cells as cell (cell.date)}
						{#if !readonly && cell.mark !== 'future'}
							<span
								class={dotClass(cell)}
								role="gridcell"
								tabindex="-1"
								data-date={cell.date}
								aria-label={cellTip(cell)}
								data-tooltip-position="top"
								onclick={(e) => openDay(cell.date, e)}
								onkeydown={(e) => {
									if (e.key === 'Enter' || e.key === ' ') {
										e.preventDefault();
										openDay(cell.date, e);
									}
								}}
							></span>
						{:else}
							<span
								class={dotClass(cell)}
								role="gridcell"
								data-date={cell.date}
							></span>
						{/if}
					{/each}
				</div>
			{/each}
		</div>
	</section>

	{#if shownHabits.length > 0 || !readonly}
		<section class="lp-yr-sec lp-yr-habits">
			<div class="lp-sec">
				<span>{t('习惯')}</span>
				{#if shownHabits.length === 0 && !readonly}
					<button
						type="button"
						class="lp-yr-empty-act lp-act"
						onclick={() => new HabitModal(plugin).open()}
					>{t('还没有习惯')}</button>
				{/if}
			</div>
			{#if shownHabits.length > 0}
				<div class="lp-yr-hlist" role="list">
					{#each shownHabits as habit (habit.path || habit.name)}
						<div
							class="lp-yr-hab {habitTone(plugin, habit)}"
							role="listitem"
							oncontextmenu={readonly ? undefined : (e) => habitMenu(plugin, habit, e)}
							use:longpress={readonly ? null : (pos) => habitMenu(plugin, habit, pos)}
						>
							{#if readonly}
								<span class="lp-yr-hab-name">{habit.name}</span>
							{:else}
								<button
									type="button"
									class="lp-yr-hab-name"
									onclick={(e) => {
										if (!plugin.index.sandboxed) void openPath(plugin.app, habit.path, Keymap.isModEvent(e));
									}}
								>{habit.name}</button>
							{/if}
							<div class="lp-yr-strip is-wide" aria-hidden="true">
								{#each habit.months as m, mi (mi)}
									<div class="lp-yr-seg" style:flex-grow={m.days.length}>
										{#each m.days as st, di (di)}
											<i
												class="lp-yr-tick"
												class:is-on={st === 'on'}
												class:is-off={st === 'off'}
											></i>
										{/each}
									</div>
								{/each}
							</div>
							{#if !readonly}
								<div class="lp-yr-strip is-narrow" aria-hidden="true">
									{#each habit.months as m, mi (mi)}
										<i class="lp-yr-mcell is-lv{monthFillLevel(m.on, m.active)}"></i>
									{/each}
								</div>
							{/if}
							<span class="lp-yr-hab-cnt">{t('{n} 天', { n: fmtInt(habit.count) })}</span>
						</div>
					{/each}
				</div>
				{#if moreHabits > 0}
					<div class="lp-yr-more">{t('还有 {n} 个', { n: fmtInt(moreHabits) })}</div>
				{/if}
			{/if}
		</section>
	{/if}

	{#if showSpans || showNotes}
		<section class="lp-yr-sec">
			{#if showSpans}
				<div class="lp-sec"><span>{t('期间')}</span></div>
				<div class="lp-yr-spans" role="list">
					{#each spanCap.shown as span (`${span.start}:${span.end}:${span.name}`)}
						{#if readonly}
							<div class="lp-yr-span" role="listitem">
								<span class="lp-lead"><i class="lp-yr-sdot {toneOf(plugin, span.name)}" aria-hidden="true"></i></span>
								<span class="lp-yr-sdate">{spanDateLabel(span)}</span>
								<span class="lp-ink">{spanDisplayName(span.name)}</span>
							</div>
						{:else}
							<button
								type="button"
								class="lp-yr-span"
								onclick={() => onWeek?.(span.start)}
							>
								<span class="lp-lead"><i class="lp-yr-sdot {toneOf(plugin, span.name)}" aria-hidden="true"></i></span>
								<span class="lp-yr-sdate">{spanDateLabel(span)}</span>
								<span class="lp-ink">{spanDisplayName(span.name)}</span>
							</button>
						{/if}
					{/each}
				</div>
				{#if spanCap.more > 0}
					<div class="lp-yr-more">{t('还有 {n} 段', { n: fmtInt(spanCap.more) })}</div>
				{/if}
			{/if}

			{#if showNotes}
				<div class="lp-sec"><span>{t('月度总结')}</span></div>
				<div class="lp-yr-notes" role="list">
					{#each notes as note (note.month)}
						<div class="lp-yr-note" role="listitem">
							{#if !readonly && note.exists}
								<button
									type="button"
									class="lp-yr-mname is-link"
									onclick={(e) => {
										if (!plugin.index.sandboxed) void openPath(plugin.app, note.path, Keymap.isModEvent(e));
									}}
								>{words.month(note.month)}</button>
							{:else}
								<span class="lp-yr-mname">{words.month(note.month)}</span>
							{/if}
							{#if note.sentence}
								<span class="lp-yr-sent lp-ink">{note.sentence}</span>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		</section>
	{/if}
</div>
