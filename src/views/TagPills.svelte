<script lang="ts">
	// 待办、日程名字后面的 #标签：小胶囊，分类标签跟分类色，其余灰色。文字里的标签由 taskParts / scheduleParts 拿出来。
	import type LexDaysPlugin from '../main';
	import { tagTone } from './shared';

	let { plugin, tags }: { plugin: LexDaysPlugin; tags: string[] } = $props();
</script>

{#each tags as tag (tag)}<span class="lp-tag is-mini {tagTone(plugin, tag)}">#{tag}</span>{/each}
