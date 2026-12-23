// 「查看打卡记录」弹窗：收集各习惯的打卡日期（每天日记属性「习惯」），交给 HabitStatsModal.svelte 画。
import { Modal } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LexDaysPlugin from '../main';
import type { Habit } from '../domain/habit';
import { addDays, todayYmd } from '../domain/dates';
import { listHabits } from '../data/habits';
import { t } from '../i18n';
import HabitStatsModal from './HabitStatsModal.svelte';

/** 每个习惯打过卡的日期：从最早的开始日期（至少往回 5 年）扫到今天，只查内存索引 */
export function collectCheckins(plugin: LexDaysPlugin, habits: Habit[], today = todayYmd()): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>(habits.map((h) => [h.name, new Set<string>()]));
	let from = `${Number(today.slice(0, 4)) - 5}-01-01`;
	for (const h of habits) if (h.start && h.start < from) from = h.start;
	for (let d = from; d <= today; d = addDays(d, 1)) {
		const names = plugin.index.dayInfo(d)?.habits;
		if (!names?.length) continue;
		for (const name of names) out.get(name)?.add(d);
	}
	return out;
}

export class HabitStatsDialog extends Modal {
	private component: Record<string, unknown> | null = null;

	constructor(private plugin: LexDaysPlugin, private initial?: string) {
		super(plugin.app);
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
	}

	onOpen(): void {
		this.setTitle(t('打卡记录'));
		this.modalEl.addClass('lp-hstat-modal');
		const habits = this.plugin.index.sandboxed ? [] : listHabits(this.plugin.app, this.plugin.settings);
		this.component = mount(HabitStatsModal, {
			target: this.contentEl,
			props: {
				plugin: this.plugin,
				habits,
				checkins: collectCheckins(this.plugin, habits),
				initial: this.initial,
				onOpenDate: (date: string) => {
					this.close();
					void this.plugin.actions.openDaily(date);
				},
			},
		});
	}

	onClose(): void {
		if (this.component) void unmount(this.component);
		this.component = null;
		this.contentEl.empty();
	}
}
