// 「Full Calendar 导入」子页面：Obsidian 原生声明式子页面，扫描结果和确认按钮都在这一页里。
// 不用 Modal：Obsidian 1.15 的设置可以开在独立窗口里，Modal 会开到主窗口、被设置窗口挡住（Item 141 真机实拍）。
import type { Setting, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import type { CalendarImportPlan } from '../data/importers/fullCalendar';
import { t } from '../i18n';

export interface FullCalendarHost {
	folder: () => string;
	scan: (folder: string) => Promise<CalendarImportPlan>;
	/** 写进日记；成功返回 true（带撤销） */
	importPlan: (plan: CalendarImportPlan) => Promise<boolean>;
	update: () => void;
	state: FullCalendarState;
}

export interface FullCalendarState {
	plan?: CalendarImportPlan;
	/** 扫描或导入的结果，原地显示 */
	result?: string;
	busy?: boolean;
}

function countRow(name: string, value: () => number, desc?: string): SettingGroupItem {
	return { name, desc, render: (setting: Setting) => { setting.controlEl.createSpan({ cls: 'lp-setting-value', text: String(value()) }); } };
}

export function fullCalendarPage(host: FullCalendarHost): SettingDefinitionItem {
	const st = host.state;
	const plan = () => st.plan;
	const n = (key: 'scanned' | 'schedules' | 'spans' | 'tasks' | 'existing' | 'skipped') => () => plan()?.[key] ?? 0;
	const busyButton = (setting: Setting, label: string, cta: boolean, disabled: boolean, run: () => Promise<void>) => {
		setting.addButton((button) => {
			button.setButtonText(label).setDisabled(disabled || !!st.busy);
			if (cta) button.setCta();
			button.onClick(async () => {
				st.busy = true;
				button.setDisabled(true);
				try { await run(); } finally { st.busy = false; host.update(); }
			});
		});
	};
	return {
		type: 'page',
		name: t('Full Calendar 导入'),
		items: [
			{ type: 'group', items: [
				{ name: t('事件文件夹'), control: { type: 'folder', key: 'fullCalendarFolder' } },
				{ name: t('扫描并预览'), desc: !plan() ? st.result ?? '' : '', render: (setting) => busyButton(setting, t('扫描并预览'), !plan(), false, async () => {
					try {
						st.plan = await host.scan(host.folder());
						st.result = undefined;
					} catch (e) {
						st.plan = undefined;
						st.result = t('扫描失败：{e}', { e: e instanceof Error ? e.message : String(e) });
					}
				}) },
			] },
			{ type: 'group', heading: t('预览'), visible: () => !!plan(), items: [
				countRow(t('扫描文件'), n('scanned')),
				countRow(t('待写入日程'), n('schedules')),
				countRow(t('跨天期间'), n('spans'), t('全天事件的结束日不含当天')),
				countRow(t('待办'), n('tasks')),
				countRow(t('已存在跳过'), n('existing')),
				countRow(t('不匹配跳过'), n('skipped')),
				...(plan()?.notes ?? []).map((note): SettingGroupItem => ({ name: note })),
				{ name: t('确认导入'), desc: st.result ?? t('只往对应日期的日记里加，原文件夹不动'), render: (setting) => {
					const current = plan();
					busyButton(setting, t('确认导入'), true, !current?.writes.length, async () => {
						if (!current) return;
						if (await host.importPlan(current)) {
							st.plan = undefined;
							st.result = t('已导入 {n} 条', { n: current.writes.length });
						}
					});
				} },
			] },
		],
	};
}
