import type { Side, TourDemo, TourGroup } from './types';
import type { ComposerPreview } from '../views/TodayView';

export const TOUR_VERSION = 1;
/** 这一步在哪看：侧栏「今天」，或手账的八格、时间轴、月、五年 */
export type TourEntry = 'side' | 'grid' | 'timeline' | 'month' | 'five';
export type TourTarget = 'composer' | 'notes' | 'today-tasks' | 'today-summary' | 'share' | 'week-focus' | 'day-cell' | 'week-style' | 'timeline-body' | 'view-mode' | 'five-day';
/** Copy is short lines in groups, never one long paragraph. */
export interface TourCopy { title: string; groups: TourGroup[] }
export interface TourStep extends TourCopy {
	/** 侧栏那几步：target 是做动作的地方（输入框），also 是结果落在哪，各开一个洞。 */
	target: TourTarget;
	/** 结果那一块没显示（比如关掉了快速笔记）就只照 target。 */
	also?: TourTarget;
	entry: TourEntry;
	selection?: 'today' | 'first-three';
	/** 输入框摆成什么样：按了哪个按钮、打了什么字。只是给人看，不保存。 */
	compose?: ComposerPreview;
	touch?: TourCopy;
	preferred: Side;
	/** 洞里叠的手势演示；触屏上不放。 */
	demo: TourDemo;
}

const list = (...items: string[]): TourGroup[] => [{ items }];
const UNTIMED = '未定时间的待办可拖入下方时段排定时间。';
const RESIZE = '选中后拖动上下边缘，调整起止时间。';
const TODAY_CELL = '展示当天的期间、日程、待办、快速笔记与总结。';
const SPAN_USE = '用于出差、假期、考试周等跨天安排。';
/** 输入框里摆的字就是示例里的那几条（见 demo.ts），照亮的结果才对得上。 */
export const DEMO_MEMO = '晚上回家记得顺路拿快递';
export const DEMO_MOOD_MEMO = '早上顺路买了热拿铁，今天天气真好';
export const DEMO_TASK = '整理本周计划';
export const DEMO_SUMMARY = '上午把方案初稿写完了';
export const DEMO_MOOD = 5;

/** 看的都是内存里的示例，引导期间不往笔记里写一个字。每一步标题直接用固定术语，不造描述句、不教标准控件。 */
export const TOUR_STEPS: readonly TourStep[] = [
	{ target: 'composer', also: 'notes', entry: 'side', compose: { mode: 'memo', text: DEMO_MEMO }, title: '快速笔记', groups: list('默认直接输入回车，按当前时间记入「快速笔记」。', '输入 # 或 [[ 可直接选分类、标签和项目。', '同时显示在周视图对应日期内。', '使用示例数据，不会改动你的笔记。'), touch: { title: '快速笔记', groups: list('输入后点 ↑，按当前时间记入「快速笔记」。', '输入 # 或 [[ 可直接选分类、标签和项目。', '同时显示在周视图对应日期内。', '使用示例数据，不会改动你的笔记。') }, preferred: 'left', demo: 'none' },
	{ target: 'composer', also: 'today-tasks', entry: 'side', compose: { mode: 'task', text: DEMO_TASK }, title: '待办', groups: list('切换到「记成待办」后输入，添加今日待办。', '同时显示在侧栏「今天」与周视图中。'), preferred: 'left', demo: 'none' },
	{ target: 'composer', also: 'today-summary', entry: 'side', compose: { mode: 'summary', text: DEMO_SUMMARY }, title: '今日总结', groups: list('切换到「记成今日总结」，编写或修改当日总结。', '同时显示在输入框上方、周视图与「五年」视图。'), preferred: 'left', demo: 'none' },
	{ target: 'composer', also: 'notes', entry: 'side', compose: { mode: 'memo', text: DEMO_MOOD_MEMO, mood: DEMO_MOOD }, title: '心情', groups: list('选定心情后输入，图标会附在该条快速笔记前。', '当日心情同步显示在「五年」与月视图的表情贴纸中。'), preferred: 'left', demo: 'none' },
	{ target: 'share', entry: 'grid', title: '分类占比', groups: list('按时长比例统计本周各分类的日程与待办。', '分类与配色可在设置中修改。'), preferred: 'bottom', demo: 'none' },
	{ target: 'week-focus', entry: 'grid', title: '本周重点', groups: list('原地添加或点「打开周记」，写进本周周记。', '「本周重点」下用列表或直接写字都会显示。'), preferred: 'right', demo: 'none' },
	{ target: 'day-cell', selection: 'today', entry: 'grid', title: '周视图', groups: list(TODAY_CELL, '单击条目原地编辑，空白处右键新建待办或日程。', '在「添加待办」里按 Tab 可建子任务。'), touch: { title: '周视图', groups: list(TODAY_CELL, '单击条目原地编辑，长按空白处新建待办或日程。') }, preferred: 'right', demo: 'none' },
	{ target: 'day-cell', selection: 'first-three', entry: 'grid', title: '期间', groups: list('在空白处横向拖选多天，输入名称新建期间。', SPAN_USE), touch: { title: '期间', groups: list('长按某天空白处，选择「新建期间」。', SPAN_USE) }, preferred: 'bottom', demo: 'drag-span' },
	{ target: 'week-style', entry: 'grid', title: '八格与时间轴', groups: list('八格按天浏览全周待办、快速笔记与总结。', '时间轴按小时排列日程与带时间的待办。'), preferred: 'bottom', demo: 'none' },
	{
		target: 'timeline-body', selection: 'today', entry: 'timeline', title: '时间轴',
		groups: [{ heading: '全天', items: ['横向拖选多天可新建期间。', UNTIMED] }, { heading: '日程', items: ['在空白时段竖向拖动，新建日程。', RESIZE] }],
		// 触屏不承诺拖动：把待办拖进时段用的是浏览器拖放，手机上不可靠还和长按菜单抢手势，改成长按菜单里的「改时间…」；
		// 改起止时间的把手支持触屏，留着（12-22 审查）
		touch: { title: '时间轴', groups: [{ heading: '全天', items: ['长按空白处，选择「新建期间」。', '长按待办，选「改时间…」排进时段。'] }, { heading: '日程', items: ['长按空白时段，选择「新建日程」。', RESIZE] }] },
		preferred: 'left', demo: 'drag-schedule',
	},
	{ target: 'view-mode', entry: 'month', title: '月视图', groups: list('跨天期间在月历上连成整条色带。', '单击日期空白处跳回所在周，双击新建待办。'), touch: { title: '月视图', groups: list('跨天期间在月历上连成整条色带。', '点日期空白处跳回所在周，长按新建待办或日程。') }, preferred: 'bottom', demo: 'none' },
	{ target: 'five-day', entry: 'five', title: '五年', groups: list('按年份纵向对照五年里同一天的今日总结与心情。', '点击格子直接补写，点击年份数字打开原日记。'), preferred: 'right', demo: 'none' },
];
export const TOUR_WELCOME: TourCopy & { body: string } = { title: '新手引导', body: '共 12 步，使用示例数据，不会改动你的笔记。', groups: [] };
export const TOUR_DONE: TourCopy & { touch: TourCopy } = { title: '可以开始用了', groups: list('更多操作在右键菜单中，触屏长按唤出。', '按住 Ctrl + 滚轮可缩放手账与侧栏字号。', '设置「连接」可同步日历、安装 AI Skill。', '重新查看：右上角「更多」→「新手引导」。'),
	// 触屏没有 Ctrl + 滚轮
	touch: { title: '可以开始用了', groups: list('长按条目唤出更多操作。', '设置「连接」可同步日历、安装 AI Skill。', '重新查看：右上角「更多」→「新手引导」。') } };

export function stepCopy(step: TourCopy & { touch?: TourCopy }, touch: boolean): TourCopy {
	return touch && step.touch ? step.touch : step;
}

export function shouldWelcome(firstInstall: boolean, isMobile: boolean, seen: number): boolean {
	return firstInstall && !isMobile && seen < TOUR_VERSION;
}
