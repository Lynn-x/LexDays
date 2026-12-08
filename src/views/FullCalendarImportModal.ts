import { type App, Modal, Setting } from 'obsidian';
import { t } from '../i18n';
import type { CalendarImportPlan, FullCalendarImporter } from '../data/importers/fullCalendar';

/** 使用宿主 Modal / Setting，与现有设置一致；确认之前 importer 只有 cachedRead。 */
export class FullCalendarImportModal extends Modal {
	constructor(app: App, private importer: FullCalendarImporter, private plan: CalendarImportPlan) { super(app); }
	onOpen(): void {
		this.setTitle(t('Full Calendar 导入预览'));
		const { contentEl, plan } = this;
		contentEl.empty();
		for (const [label, value] of [
			[t('扫描文件'), plan.scanned], [t('待写入日程'), plan.schedules], [t('跨天期间'), plan.spans],
			[t('待办'), plan.tasks], [t('已存在跳过'), plan.existing], [t('不匹配跳过'), plan.skipped],
		] as const) new Setting(contentEl).setName(label).setDesc(String(value));
		contentEl.createEl('p', { text: t('只向对应日期笔记补充记录，原文件夹保持不变。') });
		contentEl.createEl('p', { text: t('全天事件的结束日期不包含当天；15 日至 18 日表示 15–17 日。') });
		if (plan.notes.length) {
			const details = contentEl.createEl('details');
			details.createEl('summary', { text: t('导入说明') });
			const list = details.createEl('ul');
			for (const note of plan.notes) list.createEl('li', { text: note });
		}
		new Setting(contentEl).addButton((button) => button.setButtonText(t('取消')).onClick(() => this.close()))
			.addButton((button) => button.setButtonText(t('导入')).setCta().setDisabled(!plan.writes.length).onClick(async () => {
				button.setDisabled(true);
				try { if (await this.importer.import(plan)) this.close(); }
				finally { button.setDisabled(false); }
			}));
	}
	onClose(): void { this.contentEl.empty(); }
}
