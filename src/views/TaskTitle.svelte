<script lang="ts">
	import type LexDaysPlugin from '../main';
	import { wikilinkLabel } from '../domain/inline';
	import { linkDate, wikiLinks } from '../domain/task';
	import SchedTitle from './SchedTitle.svelte';

	let { plugin, text, sourcePath, readonly = false }: {
		plugin: LexDaysPlugin; text: string; sourcePath: string; readonly?: boolean;
	} = $props();

	// 排期已从显示文字中去掉。只让保留的日记引用可点，代码、网址和嵌入仍按原文显示。
	const mentions = $derived(text.includes('[[') ? wikiLinks(text).filter((w) => !w.embed && linkDate(w.target)) : []);
</script>

{#each mentions as mention, i (mention.start)}{@const link = mention.raw.slice(2, -2).split('|')[0]!.trim()}{text.slice(mentions[i - 1]?.end ?? 0, mention.start)}<SchedTitle {plugin} {sourcePath} {readonly} {link} text={mention.alias || wikilinkLabel(link)} />{/each}{text.slice(mentions.at(-1)?.end ?? 0)}
