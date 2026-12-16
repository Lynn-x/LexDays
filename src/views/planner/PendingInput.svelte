<script lang="ts">
	// 拖选多天或空白右键「新建期间」：直接在荧光笔预览条内原地写名称，零气泡、零切换；
	// 输入框前内联分类色点快选，回车或失焦保存为期间，Esc 或空着失焦放弃。
	import type LexDaysPlugin from '../../main';
	import { cancelPending, commitPending, pending, togglePendingCategory } from '../range.svelte';
	import { displayCategoryName, t } from '../../i18n';
	import { categoryTone } from '../../domain/category';

	let { plugin, width }: { plugin: LexDaysPlugin; width?: string } = $props();

	let inputEl: HTMLInputElement | undefined;
	let settled = false;
	const categories = $derived(plugin.settings.categories);
	// 设置里打开后，每个色点后面跟着分类名称；默认只有色点
	const showLabel = $derived(plugin.settings.showCategoryDotLabel === true);

	function focusEl(node: HTMLInputElement) {
		window.setTimeout(() => node.focus(), 0);
	}
	function keydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'Enter') { e.preventDefault(); settled = true; void commitPending(plugin); }
		if (e.key === 'Escape') { e.preventDefault(); settled = true; cancelPending(); }
	}
	function blur() {
		// 切到别的窗口也会失焦：这时不算离开，回来接着写（苹果日历也是这样）
		if (!settled && document.hasFocus()) {
			settled = true;
			void commitPending(plugin);
		}
	}
	function keepFocus(e: MouseEvent) {
		e.preventDefault();
		e.stopPropagation();
	}
	function pickCategory(e: MouseEvent, id: string) {
		e.stopPropagation();
		togglePendingCategory(id);
		if (inputEl && document.activeElement !== inputEl) inputEl.focus();
	}
</script>

{#snippet field()}
	<div
		class="lp-pending-bar"
		role="group"
		aria-label={t('期间名称')}
		onpointerdown={(e) => e.stopPropagation()}
		onpointerup={(e) => e.stopPropagation()}
	>
		{#if categories.length > 0}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				class="lp-pending-cats"
				class:has-label={showLabel}
				role="group"
				aria-label={t('分类')}
				onmousedown={keepFocus}
			>
				{#each categories as cat (cat.id)}
					{@const active = pending.categoryId?.toLowerCase() === cat.id.toLowerCase()}
					{@const catLabel = displayCategoryName(cat.name)}
					<button
						type="button"
						class="lp-pending-dot lp-pc-{categoryTone(cat)}"
						class:is-active={active}
						class:has-label={showLabel}
						tabindex="-1"
						aria-label={catLabel}
						aria-pressed={active}
						title={showLabel ? undefined : catLabel}
						onmousedown={keepFocus}
						onpointerdown={(e) => e.stopPropagation()}
						onpointerup={(e) => e.stopPropagation()}
						onclick={(e) => pickCategory(e, cat.id)}
						ondblclick={(e) => e.stopPropagation()}
					>{#if showLabel}<i class="lp-pending-dot-mark" aria-hidden="true"></i><span class="lp-pending-dot-name">{catLabel}</span>{/if}</button>
				{/each}
			</div>
		{/if}
		<input
			bind:this={inputEl}
			class="lp-pending lp-ink"
			type="text"
			bind:value={pending.value}
			placeholder={t('期间名称')}
			use:focusEl
			onkeydown={keydown}
			onblur={blur}
			onpointerdown={(e) => e.stopPropagation()}
			onpointerup={(e) => e.stopPropagation()}
			onclick={(e) => e.stopPropagation()}
			ondblclick={(e) => e.stopPropagation()}
		/>
	</div>
{/snippet}

<!-- width：荧光笔横跨几栏时，输入框放在整段的正中（外层透明、不拦其余区域事件） -->
{#if width}<div class="lp-pending-wrap" style:width={width}>{@render field()}</div>{:else}{@render field()}{/if}
