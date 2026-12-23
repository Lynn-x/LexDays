<script lang="ts">
	// 日程标题：标题本身是一条内链（会议纪要 `[[纪要路径|会议标题]]`）时，点标题打开那篇笔记；别的照常显示文字。
	import { Keymap } from 'obsidian';
	import type LexDaysPlugin from '../main';

	let { plugin, text, link, sourcePath = '', readonly = false }: {
		plugin: LexDaysPlugin; text: string; link?: string; sourcePath?: string; readonly?: boolean;
	} = $props();

	function open(e: MouseEvent | KeyboardEvent) {
		if (!link) return;
		e.preventDefault();
		e.stopPropagation();
		void plugin.app.workspace.openLinkText(link, sourcePath, Keymap.isModEvent(e));
	}
</script>

{#if link && !readonly}<span class="lp-sched-note" role="link" tabindex="0" data-href={link}
	onclick={open} ondblclick={(e) => e.stopPropagation()} onkeydown={(e) => { if (e.key === 'Enter') open(e); }}>{text}</span>{:else}{text}{/if}
