<script lang="ts">
	// 期间条末端的地图钉：这段期间关联了旅行时才出现，点它打开那趟旅行；点期间条本身的行为不变。
	import { travelEnabled } from '../domain/travel';
	import type LexDaysPlugin from '../main';
	import { tripForSpan } from '../data/travel';
	import { t } from '../i18n';
	import { icon } from './shared';
	import { openTrip } from './travelMenu';

	// tick：新建、关联、撤销旅行后手账整块刷新，钉子跟着当场出现或消失
	let { plugin, name, readonly = false, tick = 0 }: { plugin: LexDaysPlugin; name: string; readonly?: boolean; tick?: number } = $props();
	const trip = $derived.by(() => { void tick; return travelEnabled(plugin.settings) ? tripForSpan(plugin, name) : null; });
</script>

{#if trip}
	{#if readonly}
		<span class="lp-tr-jump" use:icon={'map-pin'} aria-hidden="true"></span>
	{:else}
		<button type="button" class="lp-tr-jump clickable-icon" aria-label={t('打开旅行')} use:icon={'map-pin'}
			onpointerdown={(e) => e.stopPropagation()}
			onclick={(e) => { e.stopPropagation(); openTrip(plugin, trip.path); }}></button>
	{/if}
{/if}
