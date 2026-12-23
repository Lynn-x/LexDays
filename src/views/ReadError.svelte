<script lang="ts">
	import type { TaskIndex } from '../data/index';
	import { t } from '../i18n';

	let { index, tick = 0, missing = [], retry, openSettings }: {
		index?: TaskIndex;
		openSettings?: () => void;
		tick?: number;
		missing?: string[];
		retry?: () => void | Promise<void>;
	} = $props();
	const readOnly = $derived.by(() => { void tick; return index?.notesReadOnly; });
	const message = $derived.by(() => {
		void tick;
		if (index?.sandboxed) return '';
		const paths = index?.failedPaths ?? missing;
		if (paths.length > 1) return t('有 {n} 篇笔记无法读取', { n: paths.length });
		if (paths.length) return t('无法读取「{path}」', { path: paths[0]! });
		return index?.error ? t('无法读取笔记') : '';
	});
	let busy = $state(false);
	async function again() {
		if (busy) return;
		busy = true;
		try { await (index ? index.retryFailed() : retry?.()); }
		finally { busy = false; }
	}
	// 主索引自行退避重试。其余页面只在显示时重试，页面销毁就取消。
	$effect(() => {
		if (index || !missing.length || busy) return;
		const timer = setTimeout(() => void again(), 5000);
		return () => clearTimeout(timer);
	});
</script>

{#if readOnly && openSettings}
	<div class="lp-empty is-error lp-read-error is-readonly" role="status">
		<span>{t('设置有误，笔记暂时只读')}</span>
		<button type="button" class="lp-act" onclick={openSettings}>{t('打开设置')}</button>
	</div>
{/if}
{#if message}
	<div class="lp-empty is-error lp-read-error" role="status">
		<span title={message}>{message}</span>
		<button type="button" class="lp-act" disabled={busy} onclick={again}>{t('重试')}</button>
	</div>
{/if}
