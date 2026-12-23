import { Modal } from 'obsidian';
import { mount, unmount } from 'svelte';
import type { StickerItem } from '../../domain/stickers';
import { t } from '../../i18n';
import { modalKeyboard } from '../keyboard';
import type LexDaysPlugin from '../../main';
import { prepareStickerModal } from './shared';
import StickerViewer from './DayStickersList.svelte';
import StickerEditView from './StickerEditView.svelte';

export class StickerEditModal extends Modal {
	private component: Record<string, unknown> | null = null;
	private offKeyboard: (() => void) | null = null;

	constructor(
		private plugin: LexDaysPlugin,
		private item: StickerItem,
		private hostEl?: Element | null,
		private gallery?: { items: StickerItem[]; add: (item: StickerItem, close: () => void) => void },
		private initialLabel?: string,
	) {
		super(plugin.app);
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
	}

	onOpen(): void {
		prepareStickerModal(this, this.hostEl);
		// 和别的弹窗一样接上键盘避让（第九轮：「边缘文字」在键盘底下，打字后也不出来）
		this.offKeyboard = modalKeyboard(this.modalEl);
		const gallery = this.gallery;
		if (!gallery) return this.edit(this.item);
		this.setTitle(t('贴纸'));
		this.component = mount(StickerViewer, {
			target: this.contentEl,
			props: {
				plugin: this.plugin,
				items: gallery.items,
				initial: this.item,
				onEdit: (item: StickerItem) => this.edit(item),
				onAdd: (item: StickerItem) => gallery.add(item, () => this.close()),
				onClose: () => this.close(),
			},
		});
	}

	private edit(item: StickerItem): void {
		this.clearContent();
		this.setTitle(t('编辑贴纸'));
		this.component = mount(StickerEditView, {
			target: this.contentEl,
			props: {
				plugin: this.plugin,
				item,
				initialLabel: this.initialLabel,
				onClose: () => this.close(),
			},
		});
	}

	onClose(): void {
		this.offKeyboard?.();
		this.offKeyboard = null;
		this.clearContent();
	}

	private clearContent(): void {
		if (this.component) {
			void unmount(this.component);
			this.component = null;
		}
		this.contentEl.empty();
	}
}
