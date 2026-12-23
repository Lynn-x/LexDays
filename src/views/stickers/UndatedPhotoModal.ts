import { Modal, Setting } from 'obsidian';
import type { PreparedPhoto } from '../../data/stickers/ingest';
import type { StickerEdgeStyle } from '../../domain/stickers';
import { todayYmd } from '../../domain/dates';
import { t } from '../../i18n';
import type LexDaysPlugin from '../../main';
import { prepareStickerModal } from './shared';
import { DateFieldGroup } from '../dateField';

/** 非定日导入且无拍摄日期的照片：使用自有 DatePicker 选择日期。 */
export class UndatedPhotoModal extends Modal {
	private dates = new DateFieldGroup();
	private date = todayYmd();

	constructor(
		private plugin: LexDaysPlugin,
		private photos: readonly PreparedPhoto[],
		private opts: { label?: string; edgeStyle?: StickerEdgeStyle } = {},
		private host?: Element | null,
	) {
		super(plugin.app);
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
	}

	onOpen(): void {
		this.dates.destroy();
		this.contentEl.empty();
		prepareStickerModal(this, this.host);
		this.setTitle(t('请选择拍摄日期'));
		const row = new Setting(this.contentEl).setName(t('选择日期'));
		const trigger = this.dates.mount(row.controlEl, {
			value: this.date,
			firstDay: this.plugin.settings.weekStart,
			label: t('选择日期'),
			clearable: false,
			onChange: (next) => { this.date = next; },
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(t('取消')).onClick(() => this.close()))
			.addButton((b) => b.setButtonText(t('添加')).setCta().onClick(() => {
				if (!/^\d{4}-\d{2}-\d{2}$/.test(this.date)) return;
				const chosen = this.date;
				this.close();
				void this.plugin.stickers.confirmUndated(this.photos, chosen, this.opts);
			}));
		this.contentEl.ownerDocument?.defaultView?.setTimeout(() => trigger.focus(), 0);
	}

	onClose(): void {
		this.dates.destroy();
		this.contentEl.empty();
	}
}

/** 贴纸改期弹窗：使用自有 DatePicker。 */
export class StickerDateModal extends Modal {
	private dates = new DateFieldGroup();
	private date: string;

	constructor(
		private plugin: LexDaysPlugin,
		initialDate: string,
		private onConfirm: (date: string) => void,
		private host?: Element | null,
	) {
		super(plugin.app);
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
		this.date = initialDate;
	}

	onOpen(): void {
		this.dates.destroy();
		this.contentEl.empty();
		prepareStickerModal(this, this.host);
		this.setTitle(t('改日期'));
		const row = new Setting(this.contentEl).setName(t('选择日期'));
		const trigger = this.dates.mount(row.controlEl, {
			value: this.date,
			firstDay: this.plugin.settings.weekStart,
			label: t('选择日期'),
			clearable: false,
			onChange: (next) => { this.date = next; },
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(t('取消')).onClick(() => this.close()))
			.addButton((b) => b.setButtonText(t('保存')).setCta().onClick(() => {
				if (!/^\d{4}-\d{2}-\d{2}$/.test(this.date)) return;
				const chosen = this.date;
				this.close();
				this.onConfirm(chosen);
			}));
		this.contentEl.ownerDocument?.defaultView?.setTimeout(() => trigger.focus(), 0);
	}

	onClose(): void {
		this.dates.destroy();
		this.contentEl.empty();
	}
}
