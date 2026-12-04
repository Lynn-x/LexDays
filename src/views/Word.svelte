<script lang="ts">
	// 月份、星期：中文界面默认中文，打开「月份和星期用手写体」换成手写英文；英文界面直接是英文（native_views.word）
	import { getLang } from '../i18n';

	let { cn, en }: { cn: string; en: string } = $props();
</script>

{#if getLang() === 'zh'}<span class="lp-cnw">{cn}</span><span class="lp-sw">{en}</span>{:else}<span class="lp-w-en">{en}</span>{/if}
