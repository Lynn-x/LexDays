// 新建 / 编辑习惯两用弹窗（界面稿：习惯-新建习惯.png）：名称、频率、开始日期、结束日期、显示在侧栏。
// 编辑时名称置灰不可改（历史打卡按名字记录），保存走 updateHabit。
import { Modal, Setting } from 'obsidian';
import type LexDaysPlugin from '../../main';
import { t } from '../../i18n';
import { todayYmd } from '../../domain/dates';
import type { Habit } from '../../domain/habit';
import { habitFrequencyKey } from '../../domain/properties';
import { listHabits } from '../../data/habits';
import { DateFieldGroup } from '../dateField';
import { addNoteTagField } from '../noteTagField';

export class HabitModal extends Modal {
	private v: { name: string; frequency: string; start: string; end: string; sidebar: boolean };
	private dates = new DateFieldGroup();

	constructor(private plugin: LexDaysPlugin, private editing?: Habit) {
		super(plugin.app);
		this.v = editing
			? {
				name: editing.name,
				frequency: habitFrequencyKey(editing.frequency),
				start: editing.start ?? '',
				end: editing.end ?? '',
				sidebar: editing.sidebar,
			}
			: { name: '', frequency: 'daily', start: todayYmd(), end: '', sidebar: true };
	}

	onOpen(): void {
		this.dates.destroy();
		const isEdit = !!this.editing;
		const firstDay = this.plugin.settings.weekStart;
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
			d.addOption('daily', t('每天')).addOption('weekdays', t('工作日'))
				.setValue(this.v.frequency).onChange((x) => { this.v.frequency = x; });
			if (isEdit) focusTarget = d.selectEl;
		});
		const startRow = new Setting(c).setName(t('开始日期'));
		this.dates.mount(startRow.controlEl, {
			value: this.v.start,
			firstDay,
			label: t('开始日期'),
			clearable: false,
			onChange: (x) => { this.v.start = x; },
		});
		const endRow = new Setting(c).setName(t('结束日期')).setDesc(t('不填就是一直坚持'));
		this.dates.mount(endRow.controlEl, {
			value: this.v.end,
			firstDay,
			label: t('结束日期'),
			clearable: true,
			onChange: (x) => { this.v.end = x; },
		});
		new Setting(c).setName(t('显示在侧栏')).setDesc(t('「今天」侧栏的习惯里出现这一项'))
			.addToggle((tg) => tg.setValue(this.v.sidebar).onChange((x) => { this.v.sidebar = x; }));
		const tags = isEdit ? undefined : addNoteTagField(c, this.plugin, this.plugin.settings.habitNoteTags);
		let creating = false;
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
				if (!name || creating) return;
				if (listHabits(this.app, this.plugin.settings).some((h) => h.name === name)) {
					err?.setText(t('已有同名习惯'));
					err?.show();
					return;
				}
				creating = true;
				try {
					if (await this.plugin.actions.createHabit({ ...this.v, name }, tags?.value)) this.close();
				} finally { creating = false; }
			}))
			.addButton((b) => b.setButtonText(t('取消')).onClick(() => this.close()));
		window.setTimeout(() => focusTarget?.focus(), 0);
	}

	onClose(): void {
		this.dates.destroy();
		this.contentEl.empty();
	}
}
