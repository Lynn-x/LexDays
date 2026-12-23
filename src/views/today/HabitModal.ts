// 新建 / 编辑习惯两用弹窗（界面稿：习惯-新建习惯.png）：名称、频率、开始日期、结束日期、显示在侧栏。
// 编辑时名称置灰不可改（历史打卡按名字记录），保存走 updateHabit。
import { modalKeyboard } from '../keyboard';
import { Modal, Setting } from 'obsidian';
import type LexDaysPlugin from '../../main';
import { t } from '../../i18n';
import { todayYmd } from '../../domain/dates';
import { frequencyText, parseFrequency, type Frequency, type Habit } from '../../domain/habit';
import { listHabits } from '../../data/habits';
import { DateFieldGroup } from '../dateField';
import { addNoteTagField } from '../noteTagField';

export class HabitModal extends Modal {
	private v: { name: string; frequency: string; start: string; end: string; sidebar: boolean };
	private dates = new DateFieldGroup();

	constructor(private plugin: LexDaysPlugin, private editing?: Habit) {
		super(plugin.app);
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
		this.v = editing
			? {
				name: editing.name,
				frequency: editing.frequency,
				start: editing.start ?? '',
				end: editing.end ?? '',
				sidebar: editing.sidebar,
			}
			: { name: '', frequency: frequencyText({ kind: 'daily' }), start: todayYmd(), end: '', sidebar: true };
	}

	onOpen(): void {
		// 手机键盘弹起：输入框和主按钮被挡住时整个弹窗往上抬
		this.offKeyboard = modalKeyboard(this.modalEl);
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
		// 频率：每天、工作日、每周 N 次、每 N 天；后两种在旁边填 N
		const parsed = parseFrequency(this.v.frequency);
		let kind: Frequency['kind'] = parsed.kind;
		const counts: Record<'weekly' | 'interval', number> = {
			weekly: parsed.kind === 'weekly' ? parsed.n : 3,
			interval: parsed.kind === 'interval' ? parsed.n : 2,
		};
		const sync = () => {
			this.v.frequency = frequencyText(kind === 'weekly' || kind === 'interval' ? { kind, n: counts[kind] } : { kind });
		};
		let countEl: HTMLInputElement | null = null;
		let unitEl: HTMLElement | null = null;
		const showCount = () => {
			const on = kind === 'weekly' || kind === 'interval';
			countEl?.toggle(on);
			unitEl?.toggle(on);
			if (on && countEl) {
				countEl.min = kind === 'weekly' ? '1' : '2';
				countEl.max = kind === 'weekly' ? '7' : '365';
				countEl.value = String(counts[kind as 'weekly' | 'interval']);
				unitEl?.setText(kind === 'weekly' ? t('次 / 周') : t('天一次'));
			}
		};
		const freqRow = new Setting(c).setName(t('频率'));
		freqRow.addDropdown((d) => {
			d.addOption('daily', t('每天')).addOption('weekdays', t('工作日'))
				.addOption('weekly', t('每周几次')).addOption('interval', t('每几天一次'))
				.setValue(kind).onChange((x) => { kind = x as Frequency['kind']; sync(); showCount(); });
			if (isEdit) focusTarget = d.selectEl;
		});
		freqRow.addText((tx) => {
			countEl = tx.inputEl;
			tx.inputEl.type = 'number';
			tx.inputEl.step = '1';
			tx.inputEl.addClass('lp-hab-count');
			tx.inputEl.setAttr('aria-label', t('次数'));
			tx.onChange((x) => {
				if (kind !== 'weekly' && kind !== 'interval') return;
				const n = Math.round(Number(x));
				if (!Number.isFinite(n)) return;
				counts[kind] = kind === 'weekly' ? Math.min(7, Math.max(1, n)) : Math.min(365, Math.max(2, n));
				sync();
			});
		});
		unitEl = freqRow.controlEl.createSpan({ cls: 'lp-hab-count-unit' });
		freqRow.controlEl.appendChild(unitEl);
		showCount();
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

	private offKeyboard: (() => void) | null = null;
	onClose(): void {
		this.offKeyboard?.();
		this.offKeyboard = null;
		this.dates.destroy();
		this.contentEl.empty();
	}
}
