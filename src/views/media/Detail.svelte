<script lang="ts">
	// 单部作品：和项目详情同一副骨架（.lp-pj-detail，56em 居中单栏）。
	// 抬头：封面 + 作品名、类别和状态胶囊、作者 · 年份、一句话短评、旗标日期和星级；
	// 有记录时下面是统计条和全年记录热力图；再往下是「记一句…」和按月分组的日记记录，最后收起划线和简介。
	// 状态、评分、日期、短评只改这部作品笔记的属性；记一句写进今天日记的快速笔记。都经 Writer，可撤销。
	import { untrack } from 'svelte';
	import { Menu } from 'obsidian';
	import { monthDay, one, t, words, yearMonth } from '../../i18n';
	import { icon, openLine } from '../shared';
	import { todayYmd, weekday } from '../../domain/dates';
	import { groupEntries, mediaStatusLabel, plainMention, yearHeat, MEDIA_STATUSES, type HeatCell, type MediaEntry, type MediaItem } from '../../domain/media';
	import type LexDaysPlugin from '../../main';
	import DatePicker from '../DatePicker.svelte';
	import Cover, { MEDIA_PIGMENT } from './Cover.svelte';
	import Stars from './Stars.svelte';
	import QuickLine from './QuickLine.svelte';

	let { plugin, item, tick = 0, readonly = false }: { plugin: LexDaysPlugin; item: MediaItem; tick?: number; readonly?: boolean } = $props();

	// 按作品类别取词，渲染时再翻译
	const KIND_LABELS = { book: '书', screen: '影视', music: '音乐' } as const;
	const START_LABELS = { book: '开始读', screen: '开始看', music: '开始听' } as const;
	const FINISH_LABELS = { book: '读完', screen: '看完', music: '听完' } as const;
	const START_ON = { book: '{d} 开始读', screen: '{d} 开始看', music: '{d} 开始听' } as const;
	const FINISH_ON = { book: '{d} 读完', screen: '{d} 看完', music: '{d} 听完' } as const;

	const today = todayYmd();
	const firstDay = $derived.by(() => { void tick; return plugin.settings.weekStart; });
	const entries = $derived.by(() => { void tick; return plugin.media.entries(item); });
	const dates = $derived([...new Set(entries.map((e) => e.date))].sort());

	// ---- 年度记录热力图：最近一次记录所在的那一年，53 周 × 7 天；完成那天点到最深 ----
	const HEAT = { cell: 10, step: 13 };
	const year = $derived(Number((dates[dates.length - 1] ?? today).slice(0, 4)));
	const cells = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const e of entries) counts.set(e.date, (counts.get(e.date) ?? 0) + 1);
		const finishes = new Set(item.status === 'done' && item.finish ? [item.finish] : []);
		return yearHeat(year, counts, finishes, today, firstDay);
	});
	const columns = $derived(Math.max(1, ...cells.map((c) => c.x + 1)));
	const heatW = $derived(columns * HEAT.step - (HEAT.step - HEAT.cell));
	const heatH = 7 * HEAT.step - (HEAT.step - HEAT.cell);
	const months = $derived(cells.filter((c) => c.date.endsWith('-01')).map((c) => ({ date: c.date, label: words.monthShort(Number(c.date.slice(5, 7))), left: (c.x / columns) * 100 })));
	const heatDays = $derived(Array.from({ length: 7 }, (_, i) => (i % 2 === 1 ? words.weekdayNarrow((firstDay + i) % 7) : '')));
	const level = (c: HeatCell) => (c.finish ? 4 : c.level);
	const heatText = (c: HeatCell) => [monthDay(c.date), t('{n} 条记录', { n: c.count }, one(c.count)), c.finish ? t(FINISH_LABELS[item.kind]) : ''].filter(Boolean).join(' · ');

	// ---- 记录流：日记里的记录 + 开始、完成两个旗标节点，按月倒序 ----
	const START = -2, FINISH = -3;
	const feed = $derived.by(() => {
		const nodes: MediaEntry[] = [];
		if (entries.length && item.start) nodes.push({ date: item.start, kind: 'memo', time: '', text: '', path: '', line: START });
		if (entries.length && item.finish && item.status === 'done') nodes.push({ date: item.finish, kind: 'memo', time: '', text: '', path: '', line: FINISH });
		const out: { ym: string; days: { date: string; entries: MediaEntry[] }[] }[] = [];
		for (const day of groupEntries([...entries, ...nodes])) {
			const rank = (e: MediaEntry) => (e.line === FINISH ? 0 : e.line === START ? 2 : 1);
			day.entries.sort((a, b) => rank(a) - rank(b));
			const ym = day.date.slice(0, 7);
			if (out[out.length - 1]?.ym !== ym) out.push({ ym, days: [] });
			out[out.length - 1]!.days.push(day);
		}
		return out;
	});
	const dayLabel = (date: string) => `${date.slice(5)} ${words.weekday(weekday(date))}`;

	// ---- 抬头 ----
	const byline = $derived([item.creator, item.year].filter(Boolean).join(' · '));
	let reviewDraft = $state<string | null>(null);

	function statusMenu(e: MouseEvent) {
		const menu = new Menu();
		for (const s of MEDIA_STATUSES) {
			menu.addItem((i) => i.setTitle(t(mediaStatusLabel(item.kind, s))).setChecked(item.status === s)
				.onClick(() => { if (s !== item.status) void plugin.media.setStatus(item, s, today); }));
		}
		menu.showAtMouseEvent(e);
	}

	function saveReview() {
		const next = reviewDraft;
		reviewDraft = null;
		if (next !== null && next.trim() !== item.review.trim()) void plugin.media.setReview(item, next);
	}

	let marks = $state(false);
	// 还没有记录时简介默认展开，页面不至于空着（父组件按作品重挂载，这里只取一次）
	let intro = $state(untrack(() => !plugin.media.entries(item).length));
</script>

<div class="lp-pj lp-md-page">
<div class="lp-pj-detail lp-md-detail lp-pc-{MEDIA_PIGMENT[item.kind]}">
	<header class="lp-pj-head">
		<div class="lp-md-head">
			<div class="lp-md-headcover"><Cover {plugin} {item} {tick} /></div>
			<div class="lp-md-headmain">
				<div class="lp-pj-head-top">
					<div class="lp-pj-title"><h2 class="lp-pj-name lp-ink">{item.title}</h2></div>
					<div class="lp-pj-head-controls">
						<span class="lp-pj-chip"><span class="lp-pj-dot"></span><span>{t(KIND_LABELS[item.kind])}</span></span>
						{#if readonly}
							<span class="lp-pj-status"><span>{t(mediaStatusLabel(item.kind, item.status))}</span></span>
						{:else}
							<button type="button" class="lp-pj-status" onclick={statusMenu}
								aria-label={t('状态，{s}', { s: t(mediaStatusLabel(item.kind, item.status)) })}>
								<span>{t(mediaStatusLabel(item.kind, item.status))}</span>
								<span class="lp-pj-chev" use:icon={'chevron-down'} aria-hidden="true"></span>
							</button>
						{/if}
					</div>
				</div>
				{#if byline}<div class="lp-md-by">{byline}</div>{/if}
				{#if !readonly}
					<textarea class="lp-pj-goal-input lp-ink" rows="1" placeholder={t('写一句短评')} aria-label={t('短评')}
						value={reviewDraft ?? item.review}
						oninput={(e) => { reviewDraft = e.currentTarget.value; }}
						onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape') { reviewDraft = null; e.currentTarget.value = item.review; e.currentTarget.blur(); } }}
						onblur={saveReview}></textarea>
				{:else if item.review}
					<div class="lp-pj-goal-ro lp-ink">{item.review}</div>
				{/if}
				<div class="lp-pj-due">
					{#if item.status !== 'want'}
						{@const done = item.status === 'done'}
						{@const date = done ? item.finish : item.start}
						<span class="lp-pj-due-ic" use:icon={'flag'} aria-hidden="true"></span>
						{#if readonly}
							{#if date}<span>{t((done ? FINISH_ON : START_ON)[item.kind], { d: monthDay(date) })}</span>{/if}
						{:else}
							<DatePicker value={date ?? ''} {today} {firstDay} label={done ? t('完成日期') : t('开始日期')} variant="lp-pj-due-pick"
								text={date ? t((done ? FINISH_ON : START_ON)[item.kind], { d: monthDay(date) }) : done ? t('完成日期') : t('开始日期')}
								onPick={(d) => void (done ? plugin.media.setFinish(item, d) : plugin.media.setStart(item, d))} />
						{/if}
					{/if}
					<Stars value={item.rating} {readonly} onRate={(n) => void plugin.media.setRating(item, n)} />
				</div>
			</div>
		</div>
	</header>

	{#if entries.length}
		<div class="lp-pj-stats">
			<div class="lp-pj-stat">
				<span class="lp-pj-stat-k">{t('记录')}</span>
				<span>{dates.length} {t('天', undefined, one(dates.length))}</span>
				<span class="lp-pj-stat-sep">·</span>
				<span>{entries.length} {t('条', undefined, one(entries.length))}</span>
			</div>
			<div class="lp-pj-stat lp-pj-stat-dates"><span>{dates[0]} → {dates[dates.length - 1]}</span></div>
		</div>

		<section class="lp-pj-viz-block lp-pj-heat lp-md-year" aria-label={t('年度记录热力图')}>
			<div class="lp-pj-viz-head lp-pj-head-top">
				<span class="lp-pj-viz-title">{t('年度记录热力图')}</span>
				<span class="lp-pj-heat-scale" aria-hidden="true">
					<span>{t('少')}</span>
					{#each [0, 1, 2, 3, 4] as lv (lv)}<i class="lp-pj-lv{lv}"></i>{/each}
					<span>{t('多')}</span>
				</span>
			</div>
			<div class="lp-pj-heat-body">
				<div class="lp-pj-heat-days" aria-hidden="true">{#each heatDays as d, i (i)}<span>{d}</span>{/each}</div>
				<div class="lp-pj-heat-main">
					<div class="lp-pj-heat-months" aria-hidden="true">
						{#each months as m (m.date)}<span style:left="{m.left}%">{m.label}</span>{/each}
					</div>
					<svg class="lp-pj-heat-svg" viewBox="0 0 {heatW} {heatH}" role="img" aria-label={t('年度记录热力图')}>
						{#each cells as c (c.date)}
							{#if !readonly && c.count > 0}
								<rect class="lp-pj-lv{level(c)} is-link" class:is-today={c.date === today}
									x={c.x * HEAT.step} y={c.y * HEAT.step} width={HEAT.cell} height={HEAT.cell} rx="2"
									role="button" tabindex="-1" aria-label={heatText(c)}
									onclick={(e) => void plugin.actions.openDaily(c.date, e.ctrlKey || e.metaKey)}
									onkeydown={(e) => { if (e.key === 'Enter') void plugin.actions.openDaily(c.date); }}><title>{heatText(c)}</title></rect>
							{:else}
								<rect class="lp-pj-lv{level(c)}" class:is-today={c.date === today} class:is-future={c.future} role="presentation"
									x={c.x * HEAT.step} y={c.y * HEAT.step} width={HEAT.cell} height={HEAT.cell} rx="2" />
							{/if}
						{/each}
					</svg>
				</div>
			</div>
		</section>
	{/if}

	<section class="lp-md-log">
		{#if !readonly}<QuickLine {plugin} {item} />{/if}
		{#each feed as month (month.ym)}
			<div class="lp-pj-month-group">
				<div class="lp-pj-month">{yearMonth(month.ym)}</div>
				{#each month.days as day (day.date)}
					<div class="lp-pj-day">
						{#if readonly}
							<div class="lp-pj-date">{dayLabel(day.date)}</div>
						{:else}
							<button type="button" class="lp-pj-date" onclick={(e) => void plugin.actions.openDaily(day.date, e.ctrlKey || e.metaKey)}>{dayLabel(day.date)}</button>
						{/if}
						<div class="lp-pj-rows" role="list">
							{#each day.entries as e, i (i)}
								{#if e.line < -1}
									<div class="lp-row lp-pj-item lp-md-node" role="listitem">
										<span class="lp-pj-flag" use:icon={'flag'} aria-hidden="true"></span>
										<span class="lp-t"><span class="lp-ink">{t(e.line === FINISH ? FINISH_LABELS[item.kind] : START_LABELS[item.kind])}</span></span>
									</div>
								{:else}
									<div class="lp-row lp-pj-item" class:is-done={e.done} role="listitem">
										{#if e.kind === 'task'}<input type="checkbox" class="task-list-item-checkbox" checked={e.done} disabled />{/if}
										<span class="lp-t" role="link" tabindex={readonly ? -1 : 0}
											onclick={readonly ? undefined : (ev) => void openLine(plugin.app, e.path, e.line, ev.ctrlKey || ev.metaKey)}
											onkeydown={readonly ? undefined : (ev) => ev.key === 'Enter' && void openLine(plugin.app, e.path, e.line)}
										>{#if e.time}<span class="lp-pj-stime">{e.time}</span>{/if}<span class="lp-ink">{plainMention(e.text)}</span></span>
									</div>
								{/if}
							{/each}
						</div>
					</div>
				{/each}
			</div>
		{:else}
			<div class="lp-md-none">{t('还没有记录')}</div>
		{/each}
	</section>

	{#if item.excerpt.length || item.intro}
		<div class="lp-md-folds">
			{#if item.excerpt.length}
				<button type="button" class="lp-md-fold" aria-expanded={marks} onclick={() => { marks = !marks; }}>
					<span>{t('划线')}</span><span class="lp-md-num">{item.excerpt.length}</span>
					<span class="lp-md-ic" use:icon={marks ? 'chevron-down' : 'chevron-right'} aria-hidden="true"></span>
				</button>
				{#if marks || readonly}
					<div class="lp-md-text">{#each item.excerpt as line, i (i)}<p class="lp-ink">{line}</p>{/each}</div>
				{/if}
			{/if}
			{#if item.intro}
				<button type="button" class="lp-md-fold" aria-expanded={intro} onclick={() => { intro = !intro; }}>
					<span>{t('简介')}</span>
					<span class="lp-md-ic" use:icon={intro ? 'chevron-down' : 'chevron-right'} aria-hidden="true"></span>
				</button>
				{#if intro || readonly}
					<div class="lp-md-text"><p>{item.intro}</p></div>
				{/if}
			{/if}
		</div>
	{/if}
</div>
</div>
