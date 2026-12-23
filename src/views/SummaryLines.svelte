<script lang="ts">
	// 今日总结的显示：分点（圆点）、有序分点（保留序号）、引用、普通段落，行内格式交给 InlineText。
	// 侧栏「今天」、周八格、五年视图、导出共用。只有一行普通文字时不加外层，直接是一段行内文字。
	import type { HoverParent } from 'obsidian';
	import type LexDaysPlugin from '../main';
	import { summaryLines } from '../domain/note';
	import InlineText from './InlineText.svelte';

	let { plugin, text, sourcePath, source, hoverParent, readonly = false }: {
		plugin: LexDaysPlugin; text: string; sourcePath: string; source: string;
		hoverParent?: HoverParent; readonly?: boolean;
	} = $props();
	const lines = $derived(summaryLines(text));
	const single = $derived(lines.length === 1 && !lines[0]!.bullet && !lines[0]!.ordered && !lines[0]!.quote);
</script>

{#if single}<InlineText {plugin} text={lines[0]!.text} {sourcePath} {source} {hoverParent} {readonly} />{:else}{#each lines as l, i (i)}<div class="lp-sum-li" class:is-lv2={l.level === 2} class:is-lv3={l.level === 3} class:is-bullet={l.bullet} class:is-quote={l.quote} class:is-sub={l.sub} class:is-gap={l.gap}>{#if l.ordered}<span class="lp-sum-no">{l.ordered}</span>{/if}<span><InlineText {plugin} text={l.text} {sourcePath} {source} {hoverParent} {readonly} /></span></div>{/each}{/if}
