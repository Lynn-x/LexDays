// 新建 / 编辑习惯两用弹窗（界面稿：习惯-新建习惯.png）：名称、频率、开始日期、结束日期、显示在侧栏。
// 编辑时名称置灰不可改（历史打卡按名字记录），保存走 updateHabit。
import { Modal, Setting } from 'obsidian';
import type LexDaysPlugin from '../../main';
import { t } from '../../i18n';
import { todayYmd } from '../../domain/dates';
import type { Habit } from '../../domain/habit';
import { frequencyValue } from '../../domain/properties';
import { listHabits } from '../../data/habits';

export class HabitModal extends Modal {
	private v: { name: string; frequency: string; start: string; end: string; sidebar: boolean };

	constructor(private plugin: LexDaysPlugin, private editing?: Habit) {
		super(plugin.app);
		this.v = editing
			? {
				name: editing.name,
				frequency: frequencyValue(editing.frequency) === '工作日' ? '工作日' : '每天',
				start: editing.start ?? '',
				end: editing.end ?? '',
				sidebar: editing.sidebar,
			}
			: { name: '', frequency: '每天', start: todayYmd(), end: '', sidebar: true };
	}

	onOpen(): void {
		const isEdit = !!this.editing;
		this.setTitle(isEdit ? t('编辑习惯') : t('新建习惯'));
		const c = this.contentEl;
		let err: HTMLElement | null = null;
		let focusTarget: HTMLElement | null = null;
		new Setting(c).setName(t('名称')).addText((tx) => {
			tx.setValue(this.v.name).onChange((x) => { this.v.name = x.trim(); });
			if (isEdit) tx.setDisabled(true);
			else focusTarget = tx.inputEl;
		});
		new Setting(c).setName(t('频率')).addDropdown((d) => {
			d.addOption('每天', t('每天')).addOption('工作日', t('工作日'))
				.setValue(this.v.frequency).onChange((x) => { this.v.frequency = x; });
			if (isEdit) focusTarget = d.selectEl;
		});
		new Setting(c).setName(t('开始日期')).addText((tx) => {
			tx.inputEl.type = 'date';
			tx.setValue(this.v.start).onChange((x) => { this.v.start = x; });
		});
		new Setting(c).setName(t('结束日期')).setDesc(t('不填就是一直坚持')).addText((tx) => {
			tx.inputEl.type = 'date';
			tx.setValue(this.v.end).onChange((x) => { this.v.end = x; });
		});
		new Setting(c).setName(t('显示在侧栏')).setDesc(t('「今天」侧栏的习惯里出现这一项'))
			.addToggle((tg) => tg.setValue(this.v.sidebar).onChange((x) => { this.v.sidebar = x; }));
		err = c.createDiv({ cls: 'lp-empty is-error' });
		err.hide();
		new Setting(c)
			.addButton((b) => b.setButtonText(isEdit ? t('保存') : t('建好')).setCta().onClick(async () => {
				if (this.editing) {
					const target = this.editing;
					this.close();
					await this.plugin.actions.updateHabit(target.path, {
						frequency: this.v.frequency,
						start: this.v.start,
						end: this.v.end,
						sidebar: this.v.sidebar,
					});
					return;
				}
				const name = this.v.name.replace(/[\\/:*?"<>|#^[\]]/g, '').trim();
				if (!name) return;
				if (listHabits(this.app, this.plugin.settings.habitFolder).some((h) => h.name === name)) {
					err?.setText(t('已有同名习惯'));
					err?.show();
					return;
				}
				this.close();
				await this.plugin.actions.createHabit({ ...this.v, name });
			}))
			.addButton((b) => b.setButtonText(t('取消')).onClick(() => this.close()));
		window.setTimeout(() => focusTarget?.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
