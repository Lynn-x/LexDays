<script lang="ts">
	// 记一句：和项目详情「添加待办」同一种纸面输入行，回车写进今天日记的快速笔记（带作品双链），可撤销。
	import { t } from '../../i18n';
	import { icon } from '../shared';
	import type LexDaysPlugin from '../../main';
	import type { MediaItem } from '../../domain/media';
	import { todayYmd } from '../../domain/dates';
	import { extractPendingNewProjects, projectSuggest } from '../project/linkSuggest';
	import { tagSuggest } from '../today/tagSuggest';

	let { plugin, item }: { plugin: LexDaysPlugin; item: MediaItem } = $props();
	let value = $state('');
	let busy = false;
	// [[ 里选「新建项目」的项目名：和侧栏输入框一样，回车时一起建项目笔记
	let pendingNewProjects = new Set<string>();

	async function keydown(e: KeyboardEvent) {
		if (e.isComposing || e.keyCode === 229) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			value = '';
			return;
		}
		if (e.key !== 'Enter') return;
		e.preventDefault();
		e.stopPropagation();
		const text = value.trim();
		if (!text || busy) return;
		busy = true;
		const newProjects = extractPendingNewProjects(text, pendingNewProjects);
		const ok = await plugin.media.addNote(item, text, { newProjects });
		busy = false;
		if (ok) { value = ''; pendingNewProjects = new Set(); }
	}
</script>

<div class="lp-pj-new lp-md-line">
	<span class="lp-pj-new-ic" use:icon={'plus'} aria-hidden="true"></span>
	<input class="lp-pj-inline-input lp-ink" type="text" autocomplete="off" bind:value
		placeholder={t('记一句…')} aria-label={t('《{title}》今日笔记', { title: item.title })} onkeydown={keydown}
		use:projectSuggest={{ plugin, sourcePath: plugin.index.dailyPath(todayYmd()), anchor: '.lp-md-line', onApply: (next, created) => { value = next; if (created) pendingNewProjects.add(created); } }}
		use:tagSuggest={{ plugin, anchor: '.lp-md-line', onApply: (next) => { value = next; } }} />
</div>
