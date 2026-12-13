<script lang="ts">
	import { Keymap } from 'obsidian';
	import type LexDaysPlugin from '../../main';
	import { t, words } from '../../i18n';
	import { YEAR_EXPORT_MAX_HABITS, type YearHabit } from '../../stores/year';
	import { habitMenu, longpress, openPath } from '../shared';
	import { HabitModal } from '../today/HabitModal';

	let { plugin, habits, readonly }: { plugin: LexDaysPlugin; habits: YearHabit[]; readonly: boolean } = $props();
	const shownHabits = $derived(readonly ? habits.slice(0, YEAR_EXPORT_MAX_HABITS) : habits);
	const moreHabits = $derived(habits.length - shownHabits.length);
</script>

{#if shownHabits.length || !readonly}
	<section class="lp-yr-habits">
		<div class="lp-yr-caption">{t('习惯')}</div>
		{#if !shownHabits.length}
			<button type="button" class="lp-yr-empty-act" onclick={() => new HabitModal(plugin).open()}>{t('还没有习惯')}</button>
		{/if}
		{#each shownHabits as habit (habit.path || habit.name)}
			<div class="lp-yr-hab" role="group" aria-label={habit.name}
				oncontextmenu={readonly ? undefined : (e) => habitMenu(plugin, habit, e)}
				use:longpress={readonly ? null : (pos) => habitMenu(plugin, habit, pos)}>
				{#if readonly}<span class="lp-yr-hab-name">{habit.name}</span>
				{:else}<button type="button" class="lp-yr-hab-name" onclick={(e) => !plugin.index.sandboxed && openPath(plugin.app, habit.path, Keymap.isModEvent(e))}>{habit.name}</button>{/if}
				<div class="lp-yr-strip">
					{#each habit.months as m, mi (mi)}
						<i class="lp-yr-mcell" style:--lp-rate={`${m.percent}%`} title={`${words.month(mi + 1)} · ${m.on}/${m.active}`}></i>
					{/each}
				</div>
				<span class="lp-yr-hab-cnt">{t('{n} 天', { n: habit.count })}</span>
			</div>
		{/each}
		{#if moreHabits}<span class="lp-yr-more">{t('还有 {n} 个', { n: moreHabits })}</span>{/if}
	</section>
{/if}
