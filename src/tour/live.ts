// 侧栏那四步的动态演示：选按钮 → 打字 → 提交 → 结果落进侧栏和周视图，一轮四秒上下，循环播放。
// 这里只排时间表，是纯函数；换内存示例、摆输入框由宿主做（见 plugin.ts），定时器由 TourRunner 管。
import type { ComposerPreview } from '../views/TodayView';

/** ready 空输入框；press 选中按钮或表情；type 逐字输入；enter 提交；landed 结果已落下。still＝不放动画时的定格：动作和结果一起摆出来。 */
export type LiveStage = 'ready' | 'press' | 'type' | 'enter' | 'landed' | 'still';
export interface LiveFrame { stage: LiveStage; typed: number }
export interface LiveCue { at: number; frame: LiveFrame }
/** 这一步新增的是哪一条：示例数据在结果落下前先不带它 */
export type LiveItem = 'memo' | 'task' | 'summary' | 'mood';

export const STILL: LiveFrame = { stage: 'still', typed: 0 };
export const LIVE_READY = 300, LIVE_PRESS = 450, LIVE_PAUSE = 350, LIVE_ENTER = 300, LIVE_HOLD = 1800;
/** 依次点亮（色带、五年）每一格停多久 */
export const SWEEP_MS = 900;

export function liveItem(compose: Pick<ComposerPreview, 'mode' | 'mood'>): LiveItem {
	return compose.mode !== 'memo' ? compose.mode : compose.mood === undefined ? 'memo' : 'mood';
}
/** 这一步先点哪个：待办、今日总结点模式按钮，心情点表情，快速笔记直接输入 */
export function livePress(compose: Pick<ComposerPreview, 'mode' | 'mood'>): 'mode' | 'mood' | null {
	return compose.mode !== 'memo' ? 'mode' : compose.mood === undefined ? null : 'mood';
}
export const landed = (frame: LiveFrame | null): boolean => frame?.stage === 'landed' || frame?.stage === 'still';

/** 一轮的时间表；length 是要输入的字数，press 表示输入前先点一个按钮。 */
export function liveScript(length: number, press: boolean): { cues: LiveCue[]; total: number } {
	const chars = Math.max(1, Math.floor(length));
	const typing = Math.min(1400, Math.max(900, chars * 90));
	const cues: LiveCue[] = [{ at: 0, frame: { stage: 'ready', typed: 0 } }];
	let at = LIVE_READY;
	if (press) { cues.push({ at, frame: { stage: 'press', typed: 0 } }); at += LIVE_PRESS; }
	for (let i = 1; i <= chars; i++) cues.push({ at: Math.round(at + (typing * (i - 1)) / chars), frame: { stage: 'type', typed: i } });
	at += typing + LIVE_PAUSE;
	cues.push({ at, frame: { stage: 'enter', typed: chars } });
	at += LIVE_ENTER;
	cues.push({ at, frame: { stage: 'landed', typed: 0 } });
	return { cues, total: at + LIVE_HOLD };
}

/** 这一拍输入框的样子。保存后输入框清空；今日总结存完回到快速笔记，待办和心情保持选中（和真实行为一致）。 */
export function composerPose(compose: ComposerPreview, frame: LiveFrame): ComposerPreview {
	const press = livePress(compose);
	const picked = { mode: compose.mode, ...(compose.mood === undefined ? {} : { mood: compose.mood }) };
	switch (frame.stage) {
		case 'ready': return { mode: 'memo', text: '' };
		case 'press': return { ...picked, text: '', ...(press ? { press } : {}) };
		case 'type': return { ...picked, text: Array.from(compose.text).slice(0, frame.typed).join('') };
		case 'enter': return { ...picked, text: compose.text, press: 'send' };
		case 'landed': return { ...picked, mode: compose.mode === 'summary' ? 'memo' : compose.mode, text: '' };
		default: return { ...picked, text: compose.text, press: press ?? 'send' };
	}
}
