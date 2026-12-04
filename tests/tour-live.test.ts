import { describe, expect, it } from 'vitest';
import { composerPose, landed, liveItem, livePress, liveScript, LIVE_HOLD, STILL } from '../src/tour/live';
import { TOUR_STEPS } from '../src/tour/steps';

describe('动态演示的时间表', () => {
	it('一轮：空输入框 → （选按钮）→ 逐字输入 → 提交 → 结果落下并停留，时间只增不减', () => {
		for (const press of [false, true]) for (const length of [1, 6, 11, 16, 40, 120]) {
			const { cues, total } = liveScript(length, press);
			expect(cues[0]).toEqual({ at: 0, frame: { stage: 'ready', typed: 0 } });
			const order = cues.map((cue) => cue.frame.stage).filter((stage, i, all) => stage !== all[i - 1]);
			expect(order).toEqual(press ? ['ready', 'press', 'type', 'enter', 'landed'] : ['ready', 'type', 'enter', 'landed']);
			expect(cues.filter((cue) => cue.frame.stage === 'type').map((cue) => cue.frame.typed)).toEqual(Array.from({ length }, (_, i) => i + 1));
			for (let i = 1; i < cues.length; i++) expect(cues[i]!.at).toBeGreaterThanOrEqual(cues[i - 1]!.at);
			expect(total).toBe(cues.at(-1)!.at + LIVE_HOLD);
			// 字再多一轮也不拖长
			expect(total).toBeLessThanOrEqual(4800);
		}
	});
	it('四步各自一轮 3.7–4.7 秒', () => {
		for (const step of TOUR_STEPS.slice(0, 4)) {
			const { total } = liveScript(Array.from(step.compose!.text).length, livePress(step.compose!) !== null);
			expect(total).toBeGreaterThanOrEqual(3700); expect(total).toBeLessThanOrEqual(4700);
		}
	});
	it('四步新增的各是哪一条、先点哪个', () => {
		expect(TOUR_STEPS.slice(0, 4).map((step) => [liveItem(step.compose!), livePress(step.compose!)])).toEqual([['memo', null], ['task', 'mode'], ['summary', 'mode'], ['mood', 'mood']]);
	});
	it('输入框每一拍的样子：保存后清空，今日总结存完回到快速笔记，待办和心情保持选中', () => {
		const task = { mode: 'task', text: '整理本周计划' } as const, mood = { mode: 'memo', text: '今天😀好', mood: 5 } as const, summary = { mode: 'summary', text: '写完了' } as const;
		expect(composerPose(task, { stage: 'ready', typed: 0 })).toEqual({ mode: 'memo', text: '' });
		expect(composerPose(task, { stage: 'press', typed: 0 })).toEqual({ mode: 'task', text: '', press: 'mode' });
		expect(composerPose(task, { stage: 'type', typed: 2 })).toEqual({ mode: 'task', text: '整理' });
		expect(composerPose(task, { stage: 'enter', typed: 6 })).toEqual({ mode: 'task', text: '整理本周计划', press: 'send' });
		expect(composerPose(task, { stage: 'landed', typed: 0 })).toEqual({ mode: 'task', text: '' });
		expect(composerPose(summary, { stage: 'landed', typed: 0 })).toEqual({ mode: 'memo', text: '' });
		expect(composerPose(mood, { stage: 'ready', typed: 0 })).toEqual({ mode: 'memo', text: '' });
		expect(composerPose(mood, { stage: 'press', typed: 0 })).toEqual({ mode: 'memo', text: '', mood: 5, press: 'mood' });
		// 按字算，不把一个表情拆成两半
		expect(composerPose(mood, { stage: 'type', typed: 3 })).toEqual({ mode: 'memo', text: '今天😀', mood: 5 });
		expect(composerPose(mood, { stage: 'landed', typed: 0 })).toEqual({ mode: 'memo', text: '', mood: 5 });
		expect(composerPose(mood, STILL)).toEqual({ mode: 'memo', text: '今天😀好', mood: 5, press: 'mood' });
		expect(composerPose({ mode: 'memo', text: '记一条' }, STILL)).toEqual({ mode: 'memo', text: '记一条', press: 'send' });
	});
	it('只有落下和定格两拍算结果已经在', () => {
		expect((['ready', 'press', 'type', 'enter', 'landed', 'still'] as const).map((stage) => landed({ stage, typed: 0 }))).toEqual([false, false, false, false, true, true]);
		expect(landed(null)).toBe(false);
	});
});
