// 「常规」页签：启动时是否打开手账、从周几开始、打开先看什么、右侧「今天」留哪几块。
// 顺序照 Obsidian 原生设置：最常用的放最上面、不加标题；其余按用户要回答的问题分组。
import { TRAVEL_AVAILABLE } from '../domain/features';
import type { SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import { showLunarDates, t } from '../i18n';
import type LexDaysPlugin from '../main';

/** 顶部无标题的一组：启动、每周从哪天开始、农历（只在中文界面出现） */
export function basicItems(): SettingGroupItem[] {
	return [
		{
			name: t('启动时自动打开手账'),
			desc: t('启动 Obsidian 时，如果还没有手账标签页，就在主窗口自动打开。'),
			control: { type: 'toggle', key: 'openOnStartup' },
		},
		{
			name: t('每周从哪天开始'),
			control: { type: 'dropdown', key: 'weekStart', options: { '1': t('周一'), '0': t('周日') } },
		},
		{
			name: t('显示农历'),
			visible: () => showLunarDates(null),
			control: { type: 'toggle', key: 'showLunar' },
		},
	];
}

export function viewsGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('默认视图'),
		items: [
			{ name: t('打开手账时先看'), control: { type: 'dropdown', key: 'defaultView', options: { week: t('周'), month: t('月'), five: t('五年') } } },
			{ name: t('周视图样式'), control: { type: 'dropdown', key: 'weekStyle', options: { grid: t('八格'), timeline: t('时间轴') } } },
		],
	};
}

/** 可以整个关掉的二级模块；关掉只收起入口，不动笔记 */
export function modulesGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('功能模块'),
		items: [
			...(TRAVEL_AVAILABLE ? [{ name: t('旅行手账'), desc: t('在手账右侧显示「旅行」书口签，并支持把跨天期间关联到旅行笔记'), control: { type: 'toggle', key: 'travelEnabled' } }] satisfies SettingGroupItem[] : []),
			{ name: t('书影音手账'), desc: t('汇总日记里提到的书、影视和音乐'), control: { type: 'toggle', key: 'mediaEnabled' } },
		],
	};
}

/** 侧栏「今天」显示哪几块（右键侧栏标签也能改） */
export function sidebarGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('今日侧栏'),
		items: [
			{ name: t('待办'), control: { type: 'toggle', key: 'blocks.todo' } },
			{ name: t('习惯'), control: { type: 'toggle', key: 'blocks.habit' } },
			{ name: t('快速笔记'), control: { type: 'toggle', key: 'blocks.notes' } },
			{ name: t('收集箱'), control: { type: 'toggle', key: 'blocks.inbox' } },
			{ name: t('贴纸'), control: { type: 'toggle', key: 'blocks.stickers' } },
			{ name: t('收集箱排除的文件夹'), desc: t('每行一个'), control: { type: 'textarea', key: 'inboxExclude' } },
		],
	};
}

/** 新手引导：先关掉设置窗口，再指认界面上的位置 */
export function tourGroup(plugin: LexDaysPlugin): SettingDefinitionItem {
	return {
		type: 'group',
		items: [{ name: t('新手引导'), render: (setting) => {
			setting.addButton((button) => button.setButtonText(t('开始')).onClick(() => {
				plugin.closeSettings();
				void plugin.startTour();
			}));
		} }],
	};
}

export function aboutGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('关于'),
		items: [{
			name: t('开源致谢'),
			desc: t('U²-Net（Apache-2.0）、霞鹜文楷（SIL OFL 1.1）'),
		}],
	};
}
