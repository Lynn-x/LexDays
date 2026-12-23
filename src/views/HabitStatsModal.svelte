<script lang="ts">
	// 打卡记录（习惯右键「查看打卡记录」）：上面所有习惯一行一个的总览，下面选中习惯的全年 12 个月 × 31 天点阵和每月次数。
	// 数据只来自每天日记的属性「习惯」和习惯笔记本身。
	import { untrack } from 'svelte';
	import type LexDaysPlugin from '../main';
	import type { Habit } from '../domain/habit';
	import { isArchived, parseFrequency } from '../domain/habit';
	import { habitStats, habitYear, type HabitStats, type StreakUnit } from '../domain/habit-stats';
	import { todayYmd } from '../domain/dates';
	import { t, words } from '../i18n';
	import { habitTone, icon } from './shared';

	let { plugin, habits, checkins, initial, onOpenDate }: {
		plugin: LexDaysPlugin;
		habits: Habit[];
		checkins: Map<string, Set<string>>;
		initial?: string;
		onOpenDate: (date: string) => void;
	} = $props();

	const today = todayYmd();
	const thisYear = Number(today.slice(0, 4));
	const firstDay = $derived(plugin.settings.weekStart);
	// 默认选中右键的那个习惯；它不在列表里就选第一个
	let selected = $state(untrack(() => (habits.some((h) => h.path === initial) ? initial! : habits[0]?.path ?? '')));
	let year = $state(thisYear);

	const setOf = (h: Habit) => checkins.get(h.name) ?? new Set<string>();
	const rows = $derived(habits.map((h) => ({
		habit: h,
		stats: habitStats({ frequency: parseFrequency(h.frequency), start: h.start, end: h.end }, setOf(h), today, thisYear, firstDay) as HabitStats,
	})));
	const current = $derived(habits.find((h) => h.path === selected));
	const earliest = $derived.by(() => {
		if (!current) return thisYear;
		let y = current.start ? Number(current.start.slice(0, 4)) : thisYear;
		for (const d of setOf(current)) y = Math.min(y, Number(d.slice(0, 4)));
		return Math.min(y, thisYear);
	});
	const grid = $derived(current
		? habitYear({ frequency: parseFrequency(current.frequency), start: current.start, end: current.end }, setOf(current), today, year)
		: null);

	function streak(n: number, unit: StreakUnit): string {
		return unit === 'week' ? t('{n} 周', { n }) : unit === 'time' ? t('{n} 次打卡', { n }) : t('{n} 天', { n });
	}

	function frequencyLabel(value: string): string {
		const f = parseFrequency(value);
		if (f.kind === 'weekdays') return t('工作日');
		if (f.kind === 'weekly') return t('每周 {n} 次', { n: f.n });
		if (f.kind === 'interval') return t('每 {n} 天', { n: f.n });
		return t('每天');
	}

	function pick(path: string) {
		selected = path;
		year = thisYear;
	}
</script>

<div class="lp-hstat">
	<table class="lp-hstat-table">
		<thead>
			<tr>
				<th>{t('习惯')}</th><th>{t('频率')}</th><th>{t('近 30 天')}</th><th>{t('今年')}</th><th>{t('当前连续')}</th><th>{t('最长连续')}</th>
			</tr>
		</thead>
		<tbody>
			{#each rows as r (r.habit.path)}
				<tr class="{habitTone(plugin, r.habit)}" class:is-active={r.habit.path === selected} class:is-archived={isArchived(r.habit, today)}
					tabindex="0" onclick={() => pick(r.habit.path)} onkeydown={(e) => { if (e.key === 'Enter') pick(r.habit.path); }}>
					<td class="lp-hstat-name"><span class="lp-hstat-dot"></span><span>{r.habit.name}</span>{#if isArchived(r.habit, today)}<span class="lp-hstat-tag">{t('已归档')}</span>{/if}</td>
					<td>{frequencyLabel(r.habit.frequency)}</td>
					<td class="lp-hstat-num">
						{#if r.stats.rate30 === null}–{:else}
							<span class="lp-hstat-bar"><i style:width={`${r.stats.rate30}%`}></i></span>{r.stats.rate30}%
						{/if}
					</td>
					<td class="lp-hstat-num">{t('{n} 天', { n: r.stats.yearDays })}</td>
					<td class="lp-hstat-num">{streak(r.stats.current, r.stats.unit)}</td>
					<td class="lp-hstat-num">{streak(r.stats.longest, r.stats.unit)}</td>
				</tr>
			{/each}
		</tbody>
	</table>

	{#if current && grid}
		<div class="lp-hstat-detail {habitTone(plugin, current)}">
			<div class="lp-hstat-head">
				<span class="lp-hstat-title">{current.name}</span>
				<span class="lp-hstat-year">
					<button type="button" class="clickable-icon" aria-label={t('上一年')} disabled={year <= earliest} use:icon={'chevron-left'} onclick={() => { year--; }}></button>
					<span class="lp-hstat-num">{year}</span>
					<button type="button" class="clickable-icon" aria-label={t('下一年')} disabled={year >= thisYear} use:icon={'chevron-right'} onclick={() => { year++; }}></button>
				</span>
				<span class="lp-hstat-total">{t('{n} 天', { n: grid.total })}</span>
			</div>
			<div class="lp-hstat-grid" role="grid">
				<div class="lp-hstat-row is-head" role="row">
					<span></span>{#each Array.from({ length: 31 }, (_, i) => i + 1) as d (d)}<span class="lp-hstat-day">{d % 5 === 0 || d === 1 ? d : ''}</span>{/each}<span></span>
				</div>
				{#each grid.rows as row (row.month)}
					<div class="lp-hstat-row" role="row">
						<span class="lp-hstat-m">{words.monthShort(row.month)}</span>
						{#each row.cells as c (c.date)}
							{#if c.state === 'none'}<span></span>
							{:else}
								<button type="button" class="lp-hstat-cell is-{c.state}" title={c.date} aria-label={c.date}
									disabled={c.state === 'fu'} onclick={() => onOpenDate(c.date)}></button>
							{/if}
						{/each}
						<span class="lp-hstat-num lp-hstat-c">{row.count}</span>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>
