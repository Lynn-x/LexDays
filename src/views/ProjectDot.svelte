<script lang="ts">
	// 待办、日程行尾的项目标记：平时只是一枚项目色的小圆点，不占正文的宽度；
	// 鼠标停在圆点上，上方浮出项目名，点一下进这个项目的详情页。没有所属项目就什么都不画。
	import type LexDaysPlugin from '../main';
	import type { Task } from '../data/index';
	import { openProjectOf, projectMark } from './shared';
	import { projectTip } from './projectTip';

	let { plugin, source, name, readonly = false }: {
		plugin: LexDaysPlugin;
		/** 待办，或日程的标题原文 */
		source: Task | string;
		/** 链接里写了别名时，用别名当项目名 */
		name?: string;
		readonly?: boolean;
	} = $props();

	const mark = $derived(projectMark(plugin, source));
	const project = $derived(name ?? mark?.name ?? '');
</script>

{#if mark}
	{#if readonly}
		<span class="lp-pdot {mark.tone}"></span>
	{:else}
		<!-- 不放 aria-label、title：Obsidian 会给 aria-label 再出一层自己的提示，和气泡叠成两个 -->
		<span class="lp-pdot {mark.tone}" role="button" tabindex="-1"
			use:projectTip={{ project, tone: mark.tone }}
			onclick={(e) => openProjectOf(plugin, source, e)}
			onkeydown={(e) => e.key === 'Enter' && openProjectOf(plugin, source, e)}></span>
	{/if}
{/if}
