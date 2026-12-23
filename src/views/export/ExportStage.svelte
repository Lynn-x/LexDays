<script lang="ts">
	// 离屏只读导出舞台：按单页描述符复用现有周（八格 / 时间轴）、月、项目总览与项目详情排版，不挂交互动作、不截断长内容。
	import { travelEnabled } from '../../domain/travel';
	import { untrack } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import type { ExportPage } from '../../domain/exportPages';
	import { todayYmd } from '../../domain/dates';
	import type { SectionEntry } from '../../domain/note';
	import type { WeeklyNoteState } from '../../data/periodicNotes';
	import { t, words, yearMonth } from '../../i18n';
	import { loadWeeklyNote, weekModel } from '../../stores/week';
	import { projectDetail } from '../../stores/projects';
	import type { YearMonthNote } from '../../stores/year';
	import Word from '../Word.svelte';
	import DayCell from '../planner/DayCell.svelte';
	import WeekTimeline from '../planner/WeekTimeline.svelte';
	import WeekFocus from '../planner/WeekFocus.svelte';
	import WeekSummary from '../planner/WeekSummary.svelte';
	import Month from '../planner/Month.svelte';
	import type { loadWishes } from '../../data/my100';
	import Wishes from '../planner/Wishes.svelte';
	import YearFigures from '../planner/YearFigures.svelte';
	import Year from '../planner/Year.svelte';
	import Projects from '../planner/Projects.svelte';
	import ProjectDetail from '../planner/ProjectDetail.svelte';
	import TravelView from '../planner/TravelView.svelte';
	import type { Trip } from '../../domain/travel';
	import MediaView from '../MediaView.svelte';
	import { bindExportStickerContainer, provideExportStickerTracker } from '../stickers/exportWait';

	const stickerTracker = provideExportStickerTracker();
	let stageEl = $state<HTMLElement | null>(null);
	$effect(() => {
		bindExportStickerContainer(stageEl, stickerTracker);
	});

	let {
		plugin,
		page,
		readonly = true,
		initialWeekly,
		initialGoals,
		initialNotes,
		initialWishes,
		initialTrips,
	}: {
		plugin: LexDaysPlugin;
		page: ExportPage;
		readonly?: boolean;
		initialWeekly?: WeeklyNoteState;
		initialGoals?: SectionEntry[];
		initialNotes?: YearMonthNote[];
		initialWishes?: Awaited<ReturnType<typeof loadWishes>>;
		initialTrips?: Trip[];
	} = $props();

	const today = $derived(todayYmd());
	const week = $derived(page.kind === 'week' ? weekModel(plugin, page.date, { weekStart: page.weekStart ?? plugin.settings.weekStart }) : null);
	const detail = $derived(page.kind === 'project' && !page.projectOverview && page.projectPath ? projectDetail(plugin, page.projectPath, today) : null);

	const emptyWeekly = (): WeeklyNoteState => ({ expectedWeeklyPath: week?.expectedWeeklyPath ?? '', weeklyNoteExists: week?.weeklyNoteExists ?? false, focusEntries: [] });
	let weekly = $state<WeeklyNoteState>(untrack(() => initialWeekly ?? emptyWeekly()));
	$effect(() => {
		if (page.kind !== 'week' || !week) { weekly = emptyWeekly(); return; }
		if (initialWeekly !== undefined) { weekly = initialWeekly; return; }
		weekly = emptyWeekly();
		let active = true;
		void loadWeeklyNote(plugin, page.date, { weekStart: page.weekStart ?? plugin.settings.weekStart }).then((state) => {
			if (active) weekly = state;
		});
		return () => { active = false; };
	});
</script>

<div class="lp-view lp-export-stage" bind:this={stageEl}>
	{#if page.kind === 'week' && week}
		<div class="lp-top">
			<div class="lp-top-title">{week.title}<span class="lp-note-inline">{t('第 {n} 周', { n: week.num })}</span></div>
		</div>
		{#if week.share.length}
			<div class="lp-wshare" role="img" aria-label={t('分类占比')}>
				{#each week.share as seg (seg.id)}
					<span class="lp-wshare-seg lp-pc-{seg.color}" style:flex-grow={seg.minutes}></span>
				{/each}
			</div>
		{/if}
		{#if page.weekStyle === 'timeline'}
			<WeekTimeline {plugin} days={week.days} tick={0} {weekly} weeklyDate={week.mid} habits={week.habits} stalled={[]} {readonly} />
		{:else}
			<div class="lp-spread">
				<div class="lp-page is-left">
					<div class="lp-grid2">
						<div class="lp-cell">
							<div class="lp-mhead">
								<span class="lp-mnum">{week.month}</span>
								<div class="lp-mword"><Word cn={yearMonth(`${week.year}-${week.month}`)} en={words.monthEn(week.month)} /></div>
							</div>
							<div class="lp-label">{t('本周重点')}</div>
							<WeekFocus {plugin} {weekly} weeklyDate={week.mid} onReload={() => {}} {readonly} />
							<WeekSummary {plugin} {weekly} weeklyDate={week.mid} {readonly} />
						</div>
						<DayCell {plugin} day={week.days[0]!} {readonly} />
						<DayCell {plugin} day={week.days[3]!} {readonly} />
						<DayCell {plugin} day={week.days[4]!} {readonly} />
					</div>
				</div>
				<div class="lp-page is-right">
					<div class="lp-grid2">
						<DayCell {plugin} day={week.days[1]!} {readonly} />
						<DayCell {plugin} day={week.days[2]!} {readonly} />
						<DayCell {plugin} day={week.days[5]!} {readonly} />
						<DayCell {plugin} day={week.days[6]!} {readonly} />
					</div>
				</div>
			</div>
		{/if}
	{:else if page.kind === 'my100' && initialWishes}
		<div class="lp-top"><div class="lp-top-title is-big"><span class="lp-mword2">{t('My wishes 100')}</span><span class="lp-myear">{t('of {year}', { year: page.date.slice(0, 4) })}</span></div></div>
		<Wishes {plugin} year={page.date.slice(0, 4)} initial={initialWishes} />
	{:else if page.kind === 'year'}
		<div class="lp-top">
			<div class="lp-top-title is-big"><span class="lp-yr-year">{page.date.slice(0, 4)}</span></div>
			<YearFigures {plugin} anchor={page.date} tick={0} />
		</div>
		<Year {plugin} anchor={page.date} tick={0} {readonly} {initialNotes} />
	{:else if page.kind === 'month'}
		{@const monthNum = Number(page.date.slice(5, 7))}
		<div class="lp-top">
			<div class="lp-top-title is-big">
				<span class="lp-mword2"><Word cn={words.month(monthNum)} en={words.monthEn(monthNum)} /></span>
				<span class="lp-myear">{page.date.slice(0, 4)}</span>
			</div>
		</div>
		<Month {plugin} anchor={page.date} tick={0} {readonly} {initialGoals} />
	{:else if page.kind === 'travel'}
		{#if travelEnabled(plugin.settings)}
			<div class="lp-top"><div class="lp-top-title">{t('旅行')}{#if !page.tripPath} {page.date.slice(0, 4)}{/if}</div></div>
			<div class="lp-travel lp-export-travel">
				<TravelView {plugin} tick={0} year={page.date.slice(0, 4)} path={page.tripPath ?? null} {readonly} {initialTrips} onOpen={() => {}} />
			</div>
		{/if}
	{:else if page.kind === 'media'}
		<div class="lp-top"><div class="lp-top-title">{t('书影音')}</div></div>
		<MediaView {plugin} nav={{ kind: page.mediaKind ?? null, path: page.mediaPath ?? null }} readonly />
	{:else if page.kind === 'project' && page.projectOverview}
		<div class="lp-top">
			<div class="lp-top-title">{t('项目')}</div>
		</div>
		<Projects {plugin} tick={0} path={null} {readonly} />
	{:else if detail}
		<div class="lp-pj">
			<ProjectDetail {plugin} {detail} {today} {readonly} />
		</div>
	{:else}
		<div class="lp-empty">{t('还没有项目')}</div>
	{/if}
</div>
