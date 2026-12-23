<script lang="ts">
	import { onMount } from 'svelte';
	import type { DownloadState } from '../../data/stickers/downloads';
	import { DOWNLOADS } from '../../data/stickers/manifest';
	import type { StickerItem } from '../../domain/stickers';
	import { t } from '../../i18n';
	import type LexDaysPlugin from '../../main';
	import { icon } from '../shared';
	import { formatDownloadSizeMb, photoResourceUrl } from './shared';

	const MODEL_ID = 'cutout-u2netp-fp16';

	let {
		plugin,
		date,
		onUpload,
		onEdit,
	}: {
		plugin: LexDaysPlugin;
		date: string;
		onUpload: (label: string) => void;
		onEdit: (item: StickerItem, label: string) => void;
	} = $props();

	let rev = $state(0);
	let label = $state('');
	let busyPath = $state<string | null>(null);
	let modelState = $state<DownloadState>('not_downloaded');

	const diaryImages = $derived.by(() => {
		void rev;
		return plugin.stickers?.diaryImagesOn(date) ?? [];
	});

	async function toggleImage(img: StickerItem) {
		if (busyPath || !plugin.stickers) return;
		busyPath = img.photoPath;
		try {
			const next = !img.selected;
			const ok = await plugin.stickers.toggleDiaryImage(date, img.photoPath, next, next && label.trim() ? label : undefined);
			if (ok) {
				rev++;
				if (next) label = '';
			}
		} finally {
			busyPath = null;
		}
	}

	function downloadModel() {
		void plugin.stickers?.downloads.download(MODEL_ID).catch(() => {});
	}

	onMount(() => {
		const service = plugin.stickers;
		if (!service) return;
		modelState = service.downloads.state(MODEL_ID);
		void service.downloads.verify(MODEL_ID);
		const stopDl = service.downloads.states.subscribe((states) => {
			modelState = states[MODEL_ID] ?? 'not_downloaded';
		});
		const stopDate = service.byDate.subscribe(() => { rev++; });
		return () => {
			stopDl();
			stopDate();
		};
	});

	const showModelHint = $derived(modelState !== 'downloaded');
	const modelBusy = $derived(modelState === 'waiting' || modelState === 'downloading');
	const modelSize = $derived.by(() => {
		const manifest = plugin.stickers?.downloads.manifest ?? DOWNLOADS;
		const entry = manifest.find((item) => item.id === MODEL_ID) ?? DOWNLOADS.find((item) => item.id === MODEL_ID);
		return entry ? formatDownloadSizeMb(entry.files) : '';
	});
</script>

<div class="lp-stk-picker-body" class:is-empty={diaryImages.length === 0}>
	<div class="lp-stk-picker-head">
		<span class:lp-stk-picker-empty={diaryImages.length === 0}>
			{diaryImages.length > 0 ? t('从当天日记选图') : t('当天没有图片')}
		</span>
		<button type="button" class="lp-stk-picker-add" onclick={() => onUpload(label)}>
			<span use:icon={'upload'} aria-hidden="true"></span>
			<span>{t('添加照片')}</span>
		</button>
	</div>

	{#if diaryImages.length > 0}
		<div class="lp-stk-picker-grid">
			{#each diaryImages as img (img.id)}
				{@const src = photoResourceUrl(plugin, img.photoPath)}
				<div class="lp-stk-pick">
					<button
						type="button"
						class="lp-stk-thumb"
						class:is-picked={img.selected}
						aria-pressed={img.selected}
						aria-label={img.label || img.photoPath.split('/').pop() || ''}
						disabled={!!busyPath}
						onclick={() => void toggleImage(img)}
					>
						{#if src}
							<img {src} alt="" draggable="false" />
						{/if}
						{#if img.selected}
							<span class="lp-stk-thumb-mark" use:icon={'check'} aria-hidden="true"></span>
						{/if}
					</button>
					<button type="button" class="lp-stk-pick-edit" aria-label={t('编辑贴纸')} disabled={!!busyPath}
						onclick={() => onEdit(img, label.trim() || img.label)}>
						<span use:icon={'pencil'} aria-hidden="true"></span>
					</button>
				</div>
			{/each}
		</div>
		<div class="lp-stk-picker-note">
			<input type="text" bind:value={label} placeholder={t('边缘文字（选填）')} aria-label={t('边缘文字')} />
		</div>
	{/if}

	{#if showModelHint}
		<div class="lp-stk-picker-sep"></div>
		<button type="button" class="lp-stk-picker-model" disabled={modelBusy} onclick={downloadModel}>
			<span use:icon={'download'} aria-hidden="true"></span>
			<span>
				{#if modelState === 'downloading'}
					{t('下载中')}
				{:else if modelState === 'waiting'}
					{t('等待中')}
				{:else if modelState === 'failed'}
					{t('下载失败')} · {t('下载')}
				{:else if modelState === 'files_incomplete'}
					{t('文件不完整')} · {t('下载')}
				{:else}
					{t('下载本地抠图模型（{size} MB）', { size: modelSize })}
				{/if}
			</span>
		</button>
	{/if}
</div>
