<script lang="ts" module>
	import type { MediaKind } from '../domain/media';
	/** 书影音两层：path 空＝总览（kind 是选中的分类分段，空＝全部）；有 path＝单部作品 */
	export interface MediaNav { kind: MediaKind | null; path: string | null }
	export const MEDIA_LABELS: Record<MediaKind, string> = { book: '书', screen: '影视', music: '音乐' };
</script>

<script lang="ts">
	// 书影音（Item 189 V5）：总览是一面自然折行的封面墙，顶行左边分类分段、右边状态筛选；点封面进单页。
	// 书架外观（设置 → 外观 → 书影音书架样式）只是 .lp-md 上的一个 is-shelf-* 类，四套皮肤共用同一套结构和交互。
	import { t } from '../i18n';
	import { icon } from './shared';
	import { MEDIA_KINDS, MEDIA_STATUSES, mediaStatusLabel, type MediaItem, type MediaStatus } from '../domain/media';
	import { cleanMediaShelfStyle } from '../settings/defaults';
	import type LexDaysPlugin from '../main';
	import Tile from './media/Tile.svelte';
	import Detail from './media/Detail.svelte';
	import { MediaCaptureModal } from './media/MediaCaptureModal';

	let { plugin, tick = 0, nav, readonly = false, onNav = () => {} }:
		{ plugin: LexDaysPlugin; tick?: number; nav: MediaNav; readonly?: boolean; onNav?: (next: MediaNav) => void } = $props();

	type Filter = 'all' | MediaStatus;
	let filter = $state<Filter>('all');
	let filterKind: MediaKind | null = null;
	$effect.pre(() => { if (nav.kind !== filterKind) { filterKind = nav.kind; filter = 'all'; } });

	const shelf = $derived.by(() => { void tick; return cleanMediaShelfStyle(plugin.settings.mediaShelfStyle); });
	const lists = $derived.by(() => {
		void tick;
		return Object.fromEntries(MEDIA_KINDS.map((k) => [k, plugin.media.list(k)])) as Record<MediaKind, MediaItem[]>;
	});
	const item = $derived.by(() => { void tick; return nav.path ? plugin.media.byPath(nav.path) ?? null : null; });
	const empty = $derived(MEDIA_KINDS.every((k) => !lists[k].length));
	const pool = $derived(nav.kind ? lists[nav.kind] : MEDIA_KINDS.flatMap((k) => lists[k]));
	const count = (s: Filter) => (s === 'all' ? pool.length : pool.filter((i) => i.status === s).length);
	const filterLabel = (s: Filter) => {
		if (s === 'all') return t('全部');
		if (nav.kind) return t(mediaStatusLabel(nav.kind, s));
		return s === 'doing' ? t('进行中') : s === 'done' ? t('已完成') : t('未开始');
	};

	/** 全部：书 → 影视 → 音乐各起一段；选了某一类：按 在读 / 读过 / 想读 分段 */
	const groups = $derived.by(() => {
		const pass = (i: MediaItem) => filter === 'all' || i.status === filter;
		const kind = nav.kind;
		if (!kind) return MEDIA_KINDS.map((k) => ({ key: k, label: t(MEDIA_LABELS[k]), items: lists[k].filter(pass) })).filter((g) => g.items.length);
		return MEDIA_STATUSES.map((s) => ({ key: s, label: t(mediaStatusLabel(kind, s)), items: lists[kind].filter((i) => i.status === s && pass(i)) }))
			.filter((g) => g.items.length);
	});

	function open(target: MediaItem) {
		onNav({ kind: nav.kind, path: target.path });
	}

	function pickKind(k: MediaKind | null) {
		if (k !== nav.kind) onNav({ kind: k, path: null });
	}

	/** 打开采集弹窗；顶栏的「采集书影音」也走这里 */
	export function capture() {
		new MediaCaptureModal(plugin.app, plugin, { kind: nav.kind, onAdded: (path) => onNav({ kind: nav.kind, path }) }).open();
	}
</script>

<div class="lp-md is-shelf-{shelf}" data-shelf-style={shelf}>
	{#if nav.path}
		{#if item}
			{#key item.path}<Detail {plugin} {item} {tick} {readonly} />{/key}
		{:else}
			<div class="lp-empty is-page">{t('这篇笔记已经不在了')}</div>
		{/if}
	{:else if empty}
		<div class="lp-pj-empty">
			<div class="lp-pj-empty-card">
				<span class="lp-pj-empty-ic" use:icon={'library'} aria-hidden="true"></span>
				<span class="lp-pj-empty-title">{t('还没有书影音笔记')}</span>
				{#if !readonly}
					<button type="button" class="mod-cta" onclick={capture}>
						<span class="lp-md-ic" use:icon={'plus'} aria-hidden="true"></span>
						<span>{t('采集书影音')}</span>
					</button>
				{/if}
			</div>
		</div>
	{:else}
		<div class="lp-md-wall">
			{#if !readonly}
				<div class="lp-md-bar">
					<div class="lp-seg" role="tablist" aria-label={t('分类')}>
						{#each [null, ...MEDIA_KINDS] as k (k ?? 'all')}
							<span class:is-active={nav.kind === k} role="tab" tabindex="0" aria-selected={nav.kind === k}
								onclick={() => pickKind(k)} onkeydown={(e) => e.key === 'Enter' && pickKind(k)}>{k ? t(MEDIA_LABELS[k]) : t('全部')}</span>
						{/each}
					</div>
					<div class="lp-md-filter" role="tablist" aria-label={t('状态')}>
						{#each ['all', ...MEDIA_STATUSES] as Filter[] as s (s)}
							<span class:is-active={filter === s} role="tab" tabindex="0" aria-selected={filter === s}
								onclick={() => { filter = s; }} onkeydown={(e) => { if (e.key === 'Enter') filter = s; }}>{filterLabel(s)}<small>{count(s)}</small></span>
						{/each}
					</div>
				</div>
			{/if}
			{#each groups as g (g.key)}
				<section class="lp-md-group">
					<h3 class="lp-md-grouphead">{g.label}<small>{g.items.length}</small></h3>
					<div class="lp-md-rows">
						{#each g.items as it (it.path)}<Tile {plugin} item={it} {tick} {readonly} onOpen={open} />{/each}
					</div>
				</section>
			{:else}
				<div class="lp-empty is-page">{t('还没有书影音笔记')}</div>
			{/each}
		</div>
	{/if}
</div>
