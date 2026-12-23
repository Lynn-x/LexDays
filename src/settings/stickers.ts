// 「外观」页签下的「照片与贴纸」组：哪些图上日历、贴纸大小、读完的书影音封面，再往下是边缘样式和本地抠图模型、手写字体。
// 书影音封面原来在「纸本样式」里，和这里的日记图片两个开关打架，收拢到一组（Audit 3 §2）。
import type { Setting, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import type { DownloadState } from '../data/stickers/downloads';
import { DOWNLOADS, type DownloadItem } from '../data/stickers/manifest';
import { t } from '../i18n';
import type LexDaysPlugin from '../main';
import { chooseStickerFiles, formatDownloadSizeMb } from '../views/stickers/shared';

const cleanups = new Set<() => void>();

export function cleanupStickerSettings(): void {
	for (const fn of cleanups) fn();
	cleanups.clear();
}

function statusLabel(state: DownloadState): string {
	switch (state) {
		case 'downloaded': return t('已下载');
		case 'downloading': return t('下载中');
		case 'waiting': return t('等待中');
		case 'failed': return t('下载失败');
		case 'files_incomplete': return t('文件不完整');
		default: return t('未下载');
	}
}

function downloadRow(plugin: LexDaysPlugin, item: DownloadItem): SettingGroupItem {
	const size = formatDownloadSizeMb(item.files);
	const desc = item.description.replace('{size}', size);
	return {
		name: item.name,
		desc,
		render: (setting: Setting) => {
			const service = plugin.stickers;
			if (!service) return;
			const downloads = service.downloads;
			const doc = setting.settingEl?.ownerDocument ?? activeDocument;
			let active = true;
			let unsub: (() => void) | null = null;

			const draw = (state: DownloadState) => {
				if (!active) return;
				setting.controlEl.empty();
				if (state === 'downloaded') {
					setting.controlEl.createSpan({ cls: 'lp-stk-dl-status is-ready', text: statusLabel(state) });
					const removeBtn = setting.controlEl.createEl('button', { text: t('移除') });
					removeBtn.addEventListener('click', () => {
						void downloads.deleteDownload(item.id).catch(() => {});
					});
					return;
				}
				if (state === 'waiting' || state === 'downloading') {
					setting.controlEl.createSpan({ cls: 'lp-stk-dl-status', text: statusLabel(state) });
					const cancelBtn = setting.controlEl.createEl('button', { text: t('取消') });
					cancelBtn.addEventListener('click', () => downloads.cancel(item.id));
					return;
				}
				if (state === 'failed' || state === 'files_incomplete') {
					setting.controlEl.createSpan({ cls: 'lp-stk-dl-status is-warn', text: statusLabel(state) });
				}
				const localBtn = setting.controlEl.createEl('button', { text: t('从本地安装') });
				localBtn.addEventListener('click', () => {
					chooseStickerFiles(doc, (files) => {
						void downloads.installFromFiles(item.id, files).then(() => {
							if (item.id === 'font-lexdays-kai') void service.font.load(doc);
						}, () => {});
					}, '*', true);
				});
				const dlBtn = setting.controlEl.createEl('button', {
					cls: item.id === 'cutout-u2netp-fp16' ? 'mod-cta' : '',
					text: t('下载'),
				});
				dlBtn.addEventListener('click', () => {
					void downloads.download(item.id).then(() => {
						if (item.id === 'font-lexdays-kai') void service.font.load(doc);
					}, () => {});
				});
			};

			draw(downloads.state(item.id));
			void downloads.verify(item.id);
			let last = downloads.state(item.id);
			unsub = downloads.states.subscribe((states) => {
				const next = states[item.id] ?? 'not_downloaded';
				if (next !== last) {
					last = next;
					draw(next);
					if (next === 'downloaded' && item.id === 'font-lexdays-kai') void service.font.load(doc);
				}
			});
			const stop = () => {
				active = false;
				unsub?.();
				unsub = null;
			};
			cleanups.add(stop);
		},
	};
}

export function stickersGroup(plugin: LexDaysPlugin): SettingDefinitionItem {
	const items: readonly DownloadItem[] = plugin.stickers?.downloads.manifest ?? DOWNLOADS;
	return {
		type: 'group',
		heading: t('照片与贴纸'),
		items: [
			{
				name: t('日记里的图片'),
				desc: t('手动：只显示手动添加或「照片」小节里的图片；自动：每天日记的第一张图片自动显示在日历上'),
				control: {
					type: 'dropdown',
					key: 'stickers.diaryMode',
					options: { manual: t('手动'), auto: t('自动') },
				},
			},
			{
				name: t('贴纸大小'),
				control: {
					type: 'dropdown',
					key: 'stickers.defaultSize',
					options: { sm: t('小'), md: t('中'), lg: t('大') },
				},
			},
			{
				name: t('日历上显示读完的书影音'),
				visible: () => plugin.settings.mediaEnabled !== false,
				desc: t('在读完、看完、听完当天，在周、月、年视图贴一张小封面'),
				control: { type: 'toggle', key: 'mediaPosters' },
			},
			{
				name: t('默认边缘样式'),
				control: {
					type: 'dropdown',
					key: 'stickers.defaultEdgeStyle',
					options: {
						diecut: t('刀模白边'),
						pencil: t('细白铅笔'),
						original: t('原图照片'),
					},
				},
			},
			...items.map((item) => downloadRow(plugin, item)),
		],
	};
}
