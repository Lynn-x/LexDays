<script lang="ts">
	// 全年计划本的一页：顶栏（年份、My 100、所属月份、前后翻页）+ 右侧 1–12 月签 + 正文。
	// 正文「包含已有记录」时复用导出舞台；「空白」时画干净的模板，不读笔记。
	// 带 data-lp-yb-to 的元素在 PDF 里是页内跳转热区，值是目标页序号（从 0 起）。
	import type LexDaysPlugin from '../../main';
	import type { ExportPage } from '../../domain/exportPages';
	import { addDays, lunarShort, monthGrid, weekday } from '../../domain/dates';
	import {
		monthPageIndex, solarTerms, weekMonth, weekPageIndex,
		YEARBOOK_MY100_PAGE, YEARBOOK_YEAR_PAGE, type YearbookContent, type YearbookPlan,
	} from '../../domain/yearbook';
	import { dateRange, t, words } from '../../i18n';
	import type { PreloadedPage } from './preload';
	import ExportStage from './ExportStage.svelte';

	let { plugin, plan, index, content, stagePage, preloaded = {} }: {
		plugin: LexDaysPlugin;
		plan: YearbookPlan;
		index: number;
		content: YearbookContent;
		stagePage?: ExportPage;
		preloaded?: PreloadedPage;
	} = $props();

	const page = $derived(plan.pages[index]!);
	const year = $derived(plan.year);
	const firstDay = $derived(plan.firstDay);
	const lunar = $derived(plugin.showLunar());
	const terms = $derived(lunar ? solarTerms(plan.year) : new Map<string, string>());
	const head = $derived(Array.from({ length: 7 }, (_, i) => words.weekdayNarrow((firstDay + i) % 7)));
	const currentMonth = $derived(page.kind === 'month' ? page.month : page.kind === 'week' ? weekMonth(page) : 0);
	const prev = $derived(page.kind === 'month' ? (page.month > 1 ? index - 1 : null) : page.kind === 'week' ? (page.week > 0 ? index - 1 : null) : null);
	const next = $derived(page.kind === 'month' ? (page.month < 12 ? index + 1 : null) : page.kind === 'week' ? (index + 1 < plan.pages.length ? index + 1 : null) : null);
	const pad = (n: number) => String(n).padStart(2, '0');

	function rows(month: number): string[][] {
		const ym = `${year}-${pad(month)}`;
		return monthGrid(ym, firstDay).filter((row) => row.some((d) => d.startsWith(ym)));
	}
	function weekTo(date: string): number | undefined {
		return weekPageIndex(plan, date) ?? undefined;
	}
	function weekNum(date: string): number | string {
		const target = weekPageIndex(plan, date);
		const found = target === null ? undefined : plan.pages[target];
		return found?.kind === 'week' ? found.num : '';
	}
	function sub(date: string): string {
		if (!lunar) return '';
		return terms.get(date) ?? lunarShort(date);
	}
	function isWeekend(date: string): boolean {
		const d = weekday(date);
		return d === 0 || d === 6;
	}
	const WISH_ROWS = Array.from({ length: 100 }, (_, i) => i + 1);
</script>

<div class="lp-view lp-yb" class:is-portrait={page.kind === 'year' || page.kind === 'my100'}>
	<nav class="lp-yb-nav">
		<div class="lp-yb-crumbs">
			<span class="lp-yb-link lp-yb-year" class:is-current={page.kind === 'year'} data-lp-yb-to={YEARBOOK_YEAR_PAGE}>{t('{y} 年', { y: year })}</span>
			<span class="lp-yb-link" class:is-current={page.kind === 'my100'} data-lp-yb-to={YEARBOOK_MY100_PAGE}>{t('My wishes 100')}</span>
			{#if currentMonth}
				<span class="lp-yb-link" class:is-current={page.kind === 'month'} data-lp-yb-to={monthPageIndex(currentMonth)}>{words.month(currentMonth)}</span>
			{/if}
			{#if page.kind === 'week'}
				<span class="lp-yb-link is-current">{t('第 {n} 周', { n: page.num })}</span>
			{/if}
		</div>
		{#if prev !== null || next !== null}
			<div class="lp-yb-steps">
				{#if prev !== null}<span class="lp-yb-link" data-lp-yb-to={prev}>‹ {page.kind === 'week' ? t('上一周') : t('上个月')}</span>{/if}
				{#if next !== null}<span class="lp-yb-link" data-lp-yb-to={next}>{page.kind === 'week' ? t('下一周') : t('下个月')} ›</span>{/if}
			</div>
		{/if}
	</nav>
	<div class="lp-yb-main">
		<div class="lp-yb-body">
			{#if content === 'records' && stagePage}
				<ExportStage {plugin} page={stagePage} readonly {...preloaded} />
			{:else if page.kind === 'year'}
				<div class="lp-yb-title"><span class="lp-yr-year">{year}</span></div>
				<div class="lp-yb-yeargrid">
					{#each Array.from({ length: 12 }, (_, i) => i + 1) as month (month)}
						<section class="lp-yb-mini">
							<div class="lp-yb-mini-head" data-lp-yb-to={monthPageIndex(month)}>
								<span class="lp-yb-mini-num">{month}</span><span class="lp-yb-mini-name">{words.monthEn(month)}</span>
							</div>
							<div class="lp-yb-mini-grid">
								{#each head as h, i (i)}<span class="lp-yb-wd">{h}</span>{/each}
								{#each rows(month) as row (row[0])}
									{#each row as date (date)}
										{#if date.slice(5, 7) === pad(month)}
											<span class="lp-yb-mini-day" class:is-weekend={isWeekend(date)} data-lp-yb-to={weekTo(date)}>{Number(date.slice(8))}</span>
										{:else}
											<span class="lp-yb-mini-day is-out"></span>
										{/if}
									{/each}
								{/each}
							</div>
						</section>
					{/each}
				</div>
			{:else if page.kind === 'my100'}
				<div class="lp-yb-title"><span class="lp-mword2">{t('My wishes 100')}</span><span class="lp-myear">{t('of {year}', { year })}</span></div>
				<ol class="lp-yb-wishes">
					{#each WISH_ROWS as n (n)}<li class="lp-yb-wish"><span class="lp-yb-wish-num">{n}</span><span class="lp-yb-wish-box"></span></li>{/each}
				</ol>
			{:else if page.kind === 'month'}
				<div class="lp-yb-title"><span class="lp-mword2">{words.month(page.month)}</span><span class="lp-myear">{year}</span></div>
				<div class="lp-yb-month">
					<div class="lp-yb-cal">
						<div class="lp-yb-cal-row is-head"><span></span>{#each head as h, i (i)}<span class="lp-yb-wd">{h}</span>{/each}</div>
						{#each rows(page.month) as row (row[0])}
							<div class="lp-yb-cal-row">
								<span class="lp-yb-wk" data-lp-yb-to={weekTo(row[0]!)}>W{weekNum(row[0]!)}</span>
								{#each row as date (date)}
									<div class="lp-yb-cal-cell" class:is-out={date.slice(5, 7) !== pad(page.month)} data-lp-yb-to={weekTo(date)}>
										<span class="lp-yb-cal-n" class:is-weekend={isWeekend(date)}>{Number(date.slice(8))}</span>
										{#if sub(date)}<span class="lp-yb-lu" class:is-term={terms.has(date)}>{sub(date)}</span>{/if}
									</div>
								{/each}
							</div>
						{/each}
					</div>
					<aside class="lp-yb-side">
						<div class="lp-label">{t('本月目标')}</div>
						<div class="lp-yb-lines"></div>
					</aside>
				</div>
			{:else if page.kind === 'week'}
				<div class="lp-yb-title"><span class="lp-yb-week-range">{dateRange(page.start, page.end)}</span></div>
				<div class="lp-yb-week">
					<div class="lp-yb-wcell">
						<div class="lp-mhead"><span class="lp-mnum">{currentMonth}</span></div>
						<div class="lp-label">{t('本周重点')}</div>
						<div class="lp-yb-lines"></div>
					</div>
					{#each Array.from({ length: 7 }, (_, i) => addDays(page.start, i)) as date (date)}
						<div class="lp-yb-wcell" class:is-out={!date.startsWith(String(year))}>
							<div class="lp-yb-dhead">
								<span class="lp-yb-dnum" class:is-weekend={isWeekend(date)}>{Number(date.slice(8))}</span>
								<span class="lp-yb-dname">{words.weekday(weekday(date))}</span>
								{#if sub(date)}<span class="lp-yb-lu" class:is-term={terms.has(date)}>{sub(date)}</span>{/if}
							</div>
							<div class="lp-yb-lines"></div>
						</div>
					{/each}
				</div>
			{/if}
		</div>
		<ol class="lp-yb-tabs">
			{#each Array.from({ length: 12 }, (_, i) => i + 1) as month (month)}
				<li class="lp-yb-tab" class:is-current={month === currentMonth} data-lp-yb-to={monthPageIndex(month)}>{words.monthShort(month)}</li>
			{/each}
		</ol>
	</div>
</div>
