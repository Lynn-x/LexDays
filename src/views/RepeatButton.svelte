<script lang="ts">
	import type LexDaysPlugin from '../main';
	import { t } from '../i18n';
	import { icon, openRepeatMenu } from './shared';

	let { plugin, rule = $bindable(), choosing = $bindable(false) }:
		{ plugin: LexDaysPlugin; rule?: string; choosing?: boolean } = $props();
	function open(e: MouseEvent) {
		e.stopPropagation();
		const button = e.currentTarget as HTMLButtonElement;
		const rect = button.getBoundingClientRect();
		choosing = true;
		openRepeatMenu(plugin, rule, { x: rect.left, y: rect.bottom }, (next) => { rule = next ?? undefined; }, () => {
			button.parentElement?.querySelector<HTMLInputElement>('input[type=text]:not(.lp-time-input)')?.focus();
			choosing = false;
		});
	}
</script>

<button class="clickable-icon lp-repeat-button" type="button" aria-label={t('重复')} title={t('重复')}
	aria-pressed={!!rule} onclick={open}><span use:icon={'repeat'}></span></button>
