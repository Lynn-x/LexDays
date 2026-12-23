import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: {} }));
import { TourRunner, type TourHost } from '../src/tour/runner';
import { TOUR_DONE, TOUR_STEPS, TOUR_WELCOME } from '../src/tour/steps';
import { liveScript, SWEEP_MS } from '../src/tour/live';
import type { Rect, TourRenderState } from '../src/tour/types';
import { setLang, t } from '../src/i18n';

/** Small DOM boundary, without another browser/runtime dependency. */
function documentHarness() {
	const win = new EventTarget() as EventTarget & Record<string, unknown>;
	const doc = new EventTarget() as EventTarget & Record<string, unknown>;
	const observers: { callback: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
	win.innerWidth = 1000; win.innerHeight = 800;
	win.getComputedStyle = () => ({ getPropertyValue: () => '6px' });
	win.ResizeObserver = class {
		observe = vi.fn(); disconnect = vi.fn();
		constructor(public callback: () => void) { observers.push(this); }
	};
	doc.defaultView = win; doc.activeElement = null; doc.body = {};
	doc.modal = false;
	doc.querySelector = () => doc.modal ? {} : null;
	return { doc: doc as unknown as Document, win, observers, raw: doc };
}

function harness({ touch = false, mobile = false, still = false } = {}) {
	const d = documentHarness();
	let time = 0, serial = 0;
	const frames = new Map<number, () => void>();
	const timers = new Map<number, { due: number; run: () => void }>();
	const layout = new Set<() => void>();
	const listen = (set: Set<() => void>, fn: () => void) => { set.add(fn); return () => set.delete(fn); };
	let bounds: Rect = { x: 400, y: 200, width: 100, height: 100 };
	const target = {
		ownerDocument: d.doc, isConnected: true,
		getBoundingClientRect: vi.fn(() => ({ left: bounds.x, top: bounds.y, ...bounds })),
		scrollIntoView: vi.fn(),
	} as unknown as HTMLElement;
	const states: TourRenderState[] = [];
	const render = vi.fn((state: TourRenderState) => states.push(state));
	const destroy = vi.fn();
	const host: TourHost = {
		document: () => d.doc, isMobile: mobile, isTouch: () => touch || mobile, translate: (s) => s,
		clock: {
			now: () => time,
			frame: (callback) => { frames.set(++serial, callback); return serial; },
			cancelFrame: (id) => { frames.delete(id); },
			timeout: (run, ms) => { timers.set(++serial, { due: time + ms, run }); return serial; },
			cancelTimeout: (id) => { timers.delete(id); },
		},
		enter: vi.fn(async () => {}), find: vi.fn(() => [target]),
		extras: vi.fn(() => []), spots: vi.fn(() => []), live: vi.fn(), reducedMotion: vi.fn(() => still),
		markSeen: vi.fn(async () => {}), restore: vi.fn(), sandbox: vi.fn(),
		onLayout: (fn) => listen(layout, fn),
	};
	const runner = new TourRunner(host, () => ({ render, destroy }));
	async function advance(count = 12) {
		for (let i = 0; i < count; i++) {
			await Promise.resolve(); await Promise.resolve();
			time += 16;
			for (const [id, timer] of [...timers].sort((a, b) => a[1].due - b[1].due)) if (timer.due <= time && timers.delete(id)) timer.run();
			const next = [...frames.values()]; frames.clear(); next.forEach((fn) => fn());
			await Promise.resolve(); await Promise.resolve();
		}
	}
	async function arrive(promise: Promise<void>) { await advance(); await promise; }
	function key(key: string, options: Record<string, unknown> = {}) {
		const e = new Event('keydown', { cancelable: true });
		Object.assign(e, { key, isComposing: false, ...options });
		const stop = vi.spyOn(e, 'stopPropagation');
		d.win.dispatchEvent(e);
		return { e, stop };
	}
	/** 往后走这么多毫秒（按 16ms 一帧） */
	const wait = (ms: number) => advance(Math.ceil(ms / 16));
	const element = (r: Rect) => ({ ownerDocument: d.doc, isConnected: true, getBoundingClientRect: () => ({ left: r.x, top: r.y, ...r }), scrollIntoView: vi.fn() }) as unknown as HTMLElement;
	return { ...d, runner, host, target, states, render, destroy, advance, arrive, frames, timers, wait, element, layout, key,
		setBounds: (r: Rect) => { bounds = r; },
	};
}

/** Start the tour and walk to a zero-based step. */
async function goto(h: ReturnType<typeof harness>, index: number) {
	await h.arrive(h.runner.start());
	for (let i = 0; i < index; i++) await h.arrive(h.runner.next());
}
const flat = (state: Readonly<TourRenderState>) => state.groups.flatMap((group) => [group.heading ?? '', ...group.items]).join('\n');

const running: TourRunner[] = [];
function setup(options?: Parameters<typeof harness>[0]) { const h = harness(options); running.push(h.runner); return h; }
afterEach(() => { running.splice(0).forEach((runner) => runner.destroy()); setLang('zh'); });

describe('新手引导状态机', () => {
	it('idle → welcome → 十二步 → done → idle，回应欢迎卡立刻存版本', async () => {
		const h = setup();
		expect(h.runner.renderState.phase).toBe('idle'); h.runner.showWelcome();
		expect(h.runner.renderState.phase).toBe('welcome');
		const started = h.runner.start(true);
		expect(h.host.markSeen).toHaveBeenCalledWith(1);
		await h.arrive(started);
		expect(TOUR_STEPS).toHaveLength(12);
		expect(h.runner.renderState).toMatchObject({ phase: 'step', stepIndex: 0, totalSteps: 12, transitioning: false });
		for (let i = 1; i < 12; i++) { await h.arrive(h.runner.next()); expect(h.runner.renderState.stepIndex).toBe(i); }
		await h.runner.next(); expect(h.runner.renderState.phase).toBe('done'); expect(h.host.restore).toHaveBeenCalledOnce();
		h.runner.callbacks.onDone(); expect(h.runner.renderState.phase).toBe('idle'); expect(h.host.restore).toHaveBeenCalledOnce();
	});
	it('以后再说 / 欢迎卡 Escape 记住版本，手动重看不必经过欢迎卡', async () => {
		const h = setup(); h.runner.showWelcome();
		const { e, stop } = h.key('Escape'); await h.advance(1);
		expect(e.defaultPrevented).toBe(true); expect(stop).toHaveBeenCalledOnce();
		expect(h.host.markSeen).toHaveBeenCalledWith(1); expect(h.runner.renderState.phase).toBe('idle');
		await h.arrive(h.runner.start()); expect(h.runner.renderState.phase).toBe('step'); expect(h.host.markSeen).toHaveBeenCalledOnce();
	});
	it('上一页边界、跳过还原视图、再次开始从第一步', async () => {
		const h = setup(); await h.arrive(h.runner.start());
		await h.runner.prev(); expect(h.runner.renderState.stepIndex).toBe(0);
		await h.arrive(h.runner.next()); await h.arrive(h.runner.next());
		await h.arrive(h.runner.prev()); expect(h.runner.renderState.stepIndex).toBe(1);
		h.runner.callbacks.onSkip(); expect(h.host.restore).toHaveBeenCalledOnce();
		await h.arrive(h.runner.start()); expect(h.runner.renderState.stepIndex).toBe(0);
	});
	it('末步完成按钮先展示结束卡，结束卡完成再关闭', async () => {
		const h = setup(); await goto(h, 11);
		h.runner.callbacks.onDone(); expect(h.runner.renderState.phase).toBe('done');
		expect(h.runner.renderState).toMatchObject({ title: '可以开始用了', body: '' }); expect(h.runner.renderState.groups[0]!.items).toHaveLength(4);
		h.runner.callbacks.onDone(); expect(h.runner.renderState.phase).toBe('idle'); expect(h.host.restore).toHaveBeenCalledOnce();
	});
	it('连点下一步使旧进入动作和旧定位结果失效', async () => {
		const h = setup(); let release!: () => void;
		vi.mocked(h.host.enter).mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
		const old = h.runner.start(); await h.advance(1);
		await h.arrive(h.runner.next()); expect(h.runner.renderState.stepIndex).toBe(1);
		release(); await old; expect(h.runner.renderState.stepIndex).toBe(1);
		const a = h.runner.next(); const b = h.runner.next(); await h.advance(); await Promise.all([a, b]);
		expect(h.runner.renderState.stepIndex).toBe(3); expect(h.runner.renderState.title).toBe(TOUR_STEPS[3]!.title);
	});
	it('停止时取消等帧并丢弃旧结果，卸载清理资源不导航', async () => {
		const h = setup(); const pending = h.runner.start(); await h.advance(1);
		h.runner.stop(); await pending; expect(h.frames.size).toBe(0); expect(h.timers.size).toBe(0); expect(h.runner.renderState.phase).toBe('idle');
		await h.arrive(h.runner.start()); expect(h.timers.size).toBeGreaterThan(0); h.runner.destroy();
		expect(h.frames.size).toBe(0); expect(h.timers.size).toBe(0); expect(h.layout.size).toBe(0);
		expect(h.observers.every((o) => o.disconnect.mock.calls.length > 0)).toBe(true);
		expect(h.host.restore).toHaveBeenCalledOnce(); expect(h.destroy).toHaveBeenCalledOnce();
	});
	it('2 秒找不到跳到下一步，恢复成功后失败次数清零', async () => {
		const h = setup(); vi.mocked(h.host.find).mockImplementation((step) => step === TOUR_STEPS[0] || step === TOUR_STEPS[2] ? [] : [h.target]);
		const start = h.runner.start(); await h.advance(145); await start;
		expect(h.runner.renderState.stepIndex).toBe(1);
		const next = h.runner.next(); await h.advance(145); await next;
		expect(h.runner.renderState).toMatchObject({ phase: 'step', stepIndex: 3 });
	});
	it('连续两次找不到自动结束；零尺寸最多等 1.5 秒；一直在动但看得见就照现状摆卡片，不跳步', async () => {
		const h = setup(); vi.mocked(h.host.find).mockReturnValue([]);
		const start = h.runner.start(); await h.advance(270); await start;
		expect(h.runner.renderState.phase).toBe('done'); expect(h.host.restore).toHaveBeenCalledOnce();
		const h2 = setup(); h2.setBounds({ x: 0, y: 0, width: 0, height: 0 });
		const zero = h2.runner.start(); await h2.advance(220); await zero; expect(h2.runner.renderState.phase).toBe('done');
		// 慢机器上排版没停稳（12-22 审查：电脑很忙时引导跳过了一步）：仍停在第 1 步，卡片和洞都在
		const h3 = setup(); let x = 0;
		vi.mocked(h3.target.getBoundingClientRect).mockImplementation(() => ({ left: x++, top: 0, width: 100, height: 100 }) as DOMRect);
		const moving = h3.runner.start(); await h3.advance(220); await moving;
		expect(h3.runner.renderState).toMatchObject({ phase: 'step', stepIndex: 0 });
		expect(h3.runner.renderState.holeRect).not.toBeNull();
	});
	it('连续三帧稳定才落洞，滚入视口后重新等待；每个矩形均需稳定', async () => {
		const h = setup(); h.setBounds({ x: -100, y: 100, width: 100, height: 100 });
		vi.mocked(h.target.scrollIntoView).mockImplementation(() => h.setBounds({ x: 8, y: 100, width: 100, height: 100 }));
		const start = h.runner.start(); await h.advance(2); expect(h.runner.renderState.holeRect).toBeNull();
		await h.advance(12); await start; expect(h.target.scrollIntoView).toHaveBeenCalledOnce();
		expect(h.runner.renderState.holeRect).toMatchObject({ x: 8, y: 94 });
	});
});

describe('示例沙盒的开关', () => {
	const calls = (h: ReturnType<typeof setup>) => vi.mocked(h.host.sandbox).mock.calls.map(([on]) => on);
	it('欢迎卡阶段不进沙盒，「以后再说」也不进', async () => {
		const h = setup(); h.runner.showWelcome(); expect(calls(h)).toEqual([]);
		h.runner.callbacks.onDismiss(); await h.advance(1); expect(calls(h)).toEqual([]);
	});
	it('开始时先存版本、再进沙盒、再进第一步；换步不重复进出', async () => {
		const h = setup(); h.runner.showWelcome(); await h.arrive(h.runner.start(true));
		const order = (mock: unknown) => (mock as { mock: { invocationCallOrder: number[] } }).mock.invocationCallOrder[0]!;
		expect(order(h.host.markSeen)).toBeLessThan(order(h.host.sandbox));
		expect(order(h.host.sandbox)).toBeLessThan(order(h.host.enter));
		await h.arrive(h.runner.next()); await h.arrive(h.runner.prev()); await h.arrive(h.runner.next());
		expect(calls(h)).toEqual([true]);
	});
	it('走完最后一步：先退出沙盒，再还原视图、出结束卡；结束卡关掉不再动沙盒', async () => {
		const h = setup(); await goto(h, 11);
		h.runner.callbacks.onDone();
		expect(calls(h)).toEqual([true, false]);
		expect(vi.mocked(h.host.sandbox).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(h.host.restore).mock.invocationCallOrder[0]!);
		h.runner.callbacks.onDone(); expect(calls(h)).toEqual([true, false]);
	});
	it.each(['skip', 'escape', 'stop'] as const)('%s 中途离开立刻退出沙盒', async (exit) => {
		const h = setup(); await goto(h, 2);
		if (exit === 'skip') h.runner.callbacks.onSkip(); else if (exit === 'escape') h.key('Escape'); else h.runner.stop();
		expect(h.runner.renderState.phase).toBe('idle'); expect(calls(h)).toEqual([true, false]);
	});
	it('目标连续找不到而自动结束时也退出沙盒', async () => {
		const h = setup(); vi.mocked(h.host.find).mockReturnValue([]);
		const start = h.runner.start(); await h.advance(270); await start;
		expect(h.runner.renderState.phase).toBe('done'); expect(calls(h)).toEqual([true, false]);
	});
	it('进入第一步还没落定就停止，也退出沙盒', async () => {
		const h = setup(); const pending = h.runner.start(); await h.advance(1);
		h.runner.stop(); await pending; expect(calls(h)).toEqual([true, false]);
	});
	it('引导中卸载插件退出沙盒；没在引导时卸载不碰沙盒', async () => {
		const h = setup(); await goto(h, 1); h.runner.destroy(); expect(calls(h)).toEqual([true, false]);
		const idle = setup(); idle.runner.destroy(); expect(calls(idle)).toEqual([]);
	});
	it('重看：每一轮各进出一次；引导中再点一次开始不重复进入', async () => {
		const h = setup(); await goto(h, 1); await h.arrive(h.runner.start());
		expect(h.runner.renderState.stepIndex).toBe(0); expect(calls(h)).toEqual([true]);
		h.runner.stop(); await h.arrive(h.runner.start()); h.runner.stop();
		expect(calls(h)).toEqual([true, false, true, false]);
	});
});

describe('十二步：侧栏四种记法各一步，既有步骤和拖动演示完整保留，加上顶部色带与本周重点', () => {
	const copies = TOUR_STEPS.flatMap((step) => [step, step.touch].filter((copy) => !!copy));
	it('依次是快速笔记、待办、今日总结、心情、分类占比、本周重点、周视图、期间、八格与时间轴、时间轴、月视图、五年', () => {
		expect(TOUR_STEPS.map((step) => [step.target, step.entry, step.title])).toEqual([
			['composer', 'side', '快速笔记'], ['composer', 'side', '待办'], ['composer', 'side', '今日总结'], ['composer', 'side', '心情'],
			['share', 'grid', '分类占比'], ['week-focus', 'grid', '本周重点'], ['day-cell', 'grid', '周视图'], ['day-cell', 'grid', '期间'], ['week-style', 'grid', '八格与时间轴'],
			['timeline-body', 'timeline', '时间轴'], ['view-mode', 'month', '月视图'], ['five-day', 'five', '五年'],
		]);
		expect(TOUR_STEPS.map((step) => step.selection)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, 'today', 'first-three', undefined, 'today', undefined, undefined]);
	});
	it('侧栏四步：输入框摆出这一步的动作，另一个洞照结果落在哪', () => {
		expect(TOUR_STEPS.slice(0, 4).map((step) => [step.compose, step.also])).toEqual([
			[{ mode: 'memo', text: '晚上回家记得顺路拿快递' }, 'notes'],
			[{ mode: 'task', text: '整理本周计划' }, 'today-tasks'],
			[{ mode: 'summary', text: '上午把方案初稿写完了' }, 'today-summary'],
			[{ mode: 'memo', text: '早上顺路买了热拿铁，今天天气真好', mood: 5 }, 'notes'],
		]);
		for (const step of TOUR_STEPS.slice(4)) { expect(step.compose).toBeUndefined(); expect(step.also).toBeUndefined(); }
	});
	it('动作和结果不挨着时开两个洞，挨着时并成一个；气泡按合起来的外框定位', async () => {
		const h = setup(); const result = { ownerDocument: h.doc, isConnected: true, getBoundingClientRect: () => ({ left: 400, top: 20, x: 400, y: 20, width: 100, height: 60 }), scrollIntoView: vi.fn() } as unknown as HTMLElement;
		vi.mocked(h.host.find).mockImplementation((step) => step.also ? [result, h.target] : [h.target]);
		await h.arrive(h.runner.start());
		expect(h.runner.renderState.holeRects).toEqual([{ x: 394, y: 14, width: 112, height: 72 }, { x: 394, y: 194, width: 112, height: 112 }]);
		expect(h.runner.renderState.holeRect).toEqual({ x: 394, y: 14, width: 112, height: 292 });
		expect(h.runner.renderState.holePath.match(/M/g)).toHaveLength(3);
		h.setBounds({ x: 400, y: 86, width: 100, height: 100 }); h.layout.forEach((fn) => fn()); await h.advance(2);
		expect(h.runner.renderState.holeRects).toEqual([{ x: 394, y: 14, width: 112, height: 178 }]);
		await goto(h, 4);
		expect(h.runner.renderState.holeRects).toEqual([h.runner.renderState.holeRect]);
		h.runner.stop(); expect(h.runner.renderState.holeRects).toEqual([]);
	});
	it('两段拖动演示都在：期间那步横拖，时间轴那步竖拖；其余各步不叠演示', () => {
		expect(TOUR_STEPS.map((step) => step.demo)).toEqual(['none', 'none', 'none', 'none', 'none', 'none', 'none', 'drag-span', 'none', 'drag-schedule', 'none', 'none']);
	});
	it('演示和它的示例字随步骤发给浮层，离开那一步就收回', async () => {
		const h = setup(); await goto(h, 6); expect(h.runner.renderState).toMatchObject({ demo: 'none', demoLabels: undefined });
		await h.arrive(h.runner.next());
		expect(h.runner.renderState).toMatchObject({ demo: 'drag-span', demoLabels: { spanExample: '杭州出差' } });
		const moving = h.runner.next(); await h.advance(1);
		expect(h.runner.renderState).toMatchObject({ transitioning: true, demo: 'none', demoLabels: undefined });
		await h.arrive(moving); expect(h.runner.renderState.demo).toBe('none');
		await h.arrive(h.runner.next());
		expect(h.runner.renderState).toMatchObject({ demo: 'drag-schedule', demoLabels: { untimedTask: '整理本周计划', timedBlock: '14:00 写方案', draggedHint: '拖进钟点区，变成带时间的待办' } });
		h.runner.stop(); expect(h.runner.renderState).toMatchObject({ phase: 'idle', demo: 'none', demoLabels: undefined });
	});
	it('走完出结束卡时不留演示', async () => {
		const h = setup(); await goto(h, 11); h.runner.callbacks.onDone();
		expect(h.runner.renderState).toMatchObject({ phase: 'done', demo: 'none', demoLabels: undefined });
	});
	it.each([7, 9])('触屏上第 %i 步不放拖动演示', async (index) => {
		const h = setup({ touch: true }); await goto(h, index); expect(h.runner.renderState.demo).toBe('none');
	});
	it('每一步都是分点短句：不写成段落，每条一句、不超过 24 个字', () => {
		for (const copy of copies) {
			expect(copy.groups.length).toBeGreaterThan(0);
			for (const group of copy.groups) {
				expect(group.items.length).toBeGreaterThanOrEqual(2); expect(group.items.length).toBeLessThanOrEqual(4);
				for (const item of group.items) { expect(item.length).toBeLessThanOrEqual(24); expect(item.slice(0, -1)).not.toMatch(/[。；]/); }
			}
		}
	});
	it('严守固定语义与术语表：无营销空话、不自造形状外号、不重述标准控件、不用禁用词', () => {
		const all = [...copies, TOUR_WELCOME, TOUR_DONE].flatMap((copy) => [copy.title, 'body' in copy ? copy.body : '', ...copy.groups.flatMap((group) => [group.heading ?? '', ...group.items])]).join('\n');
		for (const banned of [
			'随手记一条', '沉淀', '无压力', '像发微信', '轻松', '赋能', '一站式', '一眼看见', '开启高效',
			'方框按钮', '待办方框', '引号按钮', '前面的圆圈', '前面的方框', '点这两个按钮', '点顶部标签',
			'五年日记', '心情简笔画', '已收起', '月视图底色',
		]) expect(all).not.toContain(banned);
	});
	it('侧栏四步每步都用固定术语说明切换入口与显示落点', async () => {
		const h = setup(); await h.arrive(h.runner.start());
		const wants = [
			['记入「快速笔记」', '周视图', '示例数据'],
			['「记成待办」', '侧栏「今天」与周视图'],
			['「记成今日总结」', '输入框上方、周视图与「五年」视图'],
			['选定心情', '快速笔记前', '「五年」与月视图的表情贴纸'],
		];
		for (let i = 0; i < wants.length; i++) {
			if (i) await h.arrive(h.runner.next());
			expect(h.runner.renderState.title).toBe(TOUR_STEPS[i]!.title);
			for (const part of wants[i]!) expect(flat(h.runner.renderState)).toContain(part);
		}
	});
	it('手账八步只讲特有语义与手势：分类占比、本周重点、周视图、期间、八格与时间轴、时间轴两区、月视图、五年', async () => {
		const h = setup(); await goto(h, 4);
		const wants = [
			['时长比例', '设置中修改'],
			['写进本周周记', '用列表或直接写字都会显示'],
			['期间、日程、待办、快速笔记与总结', '原地编辑', '新建待办或日程'],
			['横向拖选多天', '出差、假期、考试周'],
			['八格按天', '时间轴按小时'],
			['全天', '日程', '排定时间', '竖向拖动', '调整起止时间'],
			['连成整条色带', '跳回所在周', '双击新建待办'],
			['同一天的今日总结与心情', '点击格子直接补写', '打开原日记'],
		];
		expect(wants).toHaveLength(TOUR_STEPS.length - 4);
		for (let i = 0; i < wants.length; i++) {
			if (i) await h.arrive(h.runner.next());
			expect(h.runner.renderState).toMatchObject({ title: TOUR_STEPS[i + 4]!.title, body: '' });
			for (const part of wants[i]!) expect(flat(h.runner.renderState)).toContain(part);
		}
	});
	it.each([[6, '空白处右键新建待办或日程。', '长按空白处新建待办或日程。'], [7, '在空白处横向拖选多天，输入名称新建期间。', '长按某天空白处，选择「新建期间」。'], [9, '在空白时段竖向拖动，新建日程。', '长按空白时段，选择「新建日程」。']] as const)('第 %i 步触屏换成长按的说法', async (index, mouse, finger) => {
		const desktop = setup(); await goto(desktop, index);
		expect(flat(desktop.runner.renderState)).toContain(mouse); expect(flat(desktop.runner.renderState)).not.toContain(finger);
		const touch = setup({ touch: true }); await goto(touch, index);
		expect(flat(touch.runner.renderState)).toContain(finger); expect(flat(touch.runner.renderState)).not.toContain(mouse);
	});
	it('英文界面下欢迎卡、每一步、结束卡、演示里的字、输入框里摆的字都翻译', async () => {
		setLang('en'); const h = setup(); h.host.translate = t; await goto(h, 7);
		expect(h.runner.renderState.title).toBe('Span'); expect(flat(h.runner.renderState)).toContain('For multi-day plans such as trips, vacations, or exam weeks.');
		expect(h.runner.renderState.demoLabels).toEqual({ spanExample: 'Business trip', untimedTask: 'Plan the week', timedBlock: '14:00 Write a proposal', draggedHint: 'Drag a task into a time slot to set its time' });
		for (const copy of [...copies, TOUR_DONE, TOUR_WELCOME]) for (const text of [copy.title, ...copy.groups.flatMap((group) => [group.heading ?? copy.title, ...group.items])]) expect(t(text)).not.toBe(text);
		for (const step of TOUR_STEPS) if (step.compose) expect(t(step.compose.text)).not.toBe(step.compose.text);
		expect(t(TOUR_WELCOME.body)).not.toBe(TOUR_WELCOME.body);
	});
	it('欢迎卡说的步数和实际步数一致；停止和重新开始都清空分点', async () => {
		expect(TOUR_WELCOME.body).toContain(`共 ${TOUR_STEPS.length} 步`);
		const h = setup(); await goto(h, 6); expect(h.runner.renderState.groups).toHaveLength(1);
		h.runner.stop(); expect(h.runner.renderState.groups).toEqual([]);
		h.runner.showWelcome(); expect(h.runner.renderState).toMatchObject({ title: TOUR_WELCOME.title, body: TOUR_WELCOME.body, groups: [] });
	});
});

describe('监听、键盘和多窗口', () => {
	it.each(['ArrowRight', 'Enter', 'ArrowLeft', 'Escape'])('%s 使用捕获监听并阻止默认行为与传播', async (key) => {
		const h = setup(); await h.arrive(h.runner.start());
		const { e, stop } = h.key(key); expect(e.defaultPrevented).toBe(true); expect(stop).toHaveBeenCalledOnce(); await h.advance();
		expect(h.runner.renderState.phase).toBe(key === 'Escape' ? 'idle' : 'step');
	});
	it.each(['input', 'textarea', 'contenteditable', 'composing', 'modal'])('%s 时不拦任何键，也不穿透触发引导', async (kind) => {
		const h = setup(); await h.arrive(h.runner.start());
		if (kind === 'modal') h.raw.modal = true;
		else if (kind !== 'composing') h.raw.activeElement = { isContentEditable: kind === 'contenteditable', closest: () => kind === 'contenteditable' ? null : {} };
		for (const key of ['ArrowRight', 'Enter', 'ArrowLeft', 'Escape']) {
			const { e, stop } = h.key(key, { isComposing: kind === 'composing' }); expect(e.defaultPrevented).toBe(false); expect(stop).not.toHaveBeenCalled();
		}
		expect(h.runner.renderState.stepIndex).toBe(0);
	});
	it('滚动、窗口 resize、workspace 事件与 ResizeObserver 一帧只重算一次', async () => {
		const h = setup(); await h.arrive(h.runner.start()); h.render.mockClear();
		h.win.dispatchEvent(new Event('resize')); h.doc.dispatchEvent(new Event('scroll'));
		h.layout.forEach((fn) => fn()); h.observers.at(-1)!.callback();
		expect(h.frames.size).toBe(1); await h.advance(1); expect(h.render).toHaveBeenCalledOnce();
		h.runner.callbacks.onPopoverResize({ width: 400, height: 250 }); await h.advance(1);
		expect(h.runner.renderState.popoverPos).toMatchObject({ width: 400, height: 250 });
	});
	it('目标切入独立窗口后 renderer、键盘和监听都跟随 ownerDocument', async () => {
		const h = setup(); const other = documentHarness(); await h.arrive(h.runner.start());
		Object.assign(h.target, { ownerDocument: other.doc }); await h.arrive(h.runner.next());
		expect(h.runner.renderState.targetDoc).toBe(other.doc);
		const old = h.key('ArrowRight'); expect(old.e.defaultPrevented).toBe(false);
		const e = Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowRight', isComposing: false });
		other.win.dispatchEvent(e); await h.advance(); expect(e.defaultPrevented).toBe(true); expect(h.runner.renderState.stepIndex).toBe(2);
		expect(other.observers.at(-1)!.observe).toHaveBeenCalledWith(other.doc.body);
	});
	it('手动在手机开始使用卡片布局；卸载后键盘不再拦截', async () => {
		const h = setup({ mobile: true }); await h.arrive(h.runner.start());
		expect(h.runner.renderState).toMatchObject({ isMobile: true, popoverPos: { x: 8, width: 984 } });
		h.runner.destroy(); const { e } = h.key('Enter'); expect(e.defaultPrevented).toBe(false);
	});
});

describe('动态演示：侧栏四步循环播放，色带和五年轮流点亮', () => {
	const stages = (h: ReturnType<typeof setup>, step = h.runner.renderState.stepIndex) => vi.mocked(h.host.live).mock.calls.filter(([s]) => s === TOUR_STEPS[step]).map(([, frame]) => frame.stage);
	const squash = (list: string[]) => list.filter((stage, i) => stage !== list[i - 1]);
	it.each([[0, ['ready', 'type', 'enter', 'landed']], [1, ['ready', 'press', 'type', 'enter', 'landed']], [2, ['ready', 'press', 'type', 'enter', 'landed']], [3, ['ready', 'press', 'type', 'enter', 'landed']]] as const)('第 %i 步一轮依次是 %j，逐字输入，播完从头再来', async (index, order) => {
		const h = setup(); await goto(h, index);
		const step = TOUR_STEPS[index]!, length = Array.from(step.compose!.text).length;
		const script = liveScript(length, order.includes('press' as never));
		expect(script.total).toBeGreaterThanOrEqual(3700); expect(script.total).toBeLessThanOrEqual(4700);
		expect(stages(h)).toEqual(['ready']);
		await h.wait(script.total - 200);
		expect(squash(stages(h))).toEqual([...order]);
		const typed = vi.mocked(h.host.live).mock.calls.filter(([s, frame]) => s === step && frame.stage === 'type').map(([, frame]) => frame.typed);
		expect(typed).toEqual(Array.from({ length }, (_, i) => i + 1));
		await h.wait(script.total);
		expect(squash(stages(h)).slice(0, order.length * 2)).toEqual([...order, ...order]);
	});
	it('结果落下才点亮落点：侧栏和周视图各一圈，一起亮；下一轮开头收回', async () => {
		const h = setup(); const side = h.element({ x: 800, y: 300, width: 150, height: 20 }), cell = h.element({ x: 100, y: 500, width: 200, height: 20 });
		vi.mocked(h.host.spots).mockReturnValue([side, cell]);
		await goto(h, 1);
		const script = liveScript(Array.from(TOUR_STEPS[1]!.compose!.text).length, true);
		expect(h.runner.renderState).toMatchObject({ spots: [], spotMode: 'none' });
		await h.wait(script.total - 2050);
		expect(stages(h).at(-1)).toBe('enter'); expect(h.runner.renderState.spots).toEqual([]);
		await h.wait(500);
		expect(stages(h).at(-1)).toBe('landed');
		expect(h.runner.renderState).toMatchObject({ spotMode: 'pulse', spotActive: -1, spots: [{ x: 797, y: 297, width: 156, height: 26 }, { x: 97, y: 497, width: 206, height: 26 }] });
		await h.wait(1500);
		expect(stages(h).at(-1)).toBe('ready'); expect(h.runner.renderState).toMatchObject({ spots: [], spotMode: 'none' });
	});
	it('周视图今天那格另开一个洞，气泡仍按侧栏定位并躲开那格；循环里列表长短变化，气泡不跳', async () => {
		const h = setup(); let height = 60;
		const result = { ownerDocument: h.doc, isConnected: true, getBoundingClientRect: () => ({ left: 760, top: 400 - height, x: 760, y: 400 - height, width: 200, height }), scrollIntoView: vi.fn() } as unknown as HTMLElement;
		h.setBounds({ x: 760, y: 420, width: 200, height: 100 });
		vi.mocked(h.host.find).mockImplementation((step) => step.also ? [result, h.target] : [h.target]);
		vi.mocked(h.host.extras).mockImplementation((step) => step.compose ? [h.element({ x: 500, y: 300, width: 220, height: 260 })] : []);
		await h.arrive(h.runner.start());
		expect(h.runner.renderState.holeRects).toContainEqual({ x: 494, y: 294, width: 232, height: 272 });
		const pos = h.runner.renderState.popoverPos!;
		expect(pos.side).toBe('left'); expect(pos.x + pos.width).toBeLessThanOrEqual(760);
		expect(pos.y + pos.height <= 294 || pos.y >= 566).toBe(true);
		height = 30; h.layout.forEach((fn) => fn()); await h.advance(2);
		expect(h.runner.renderState.holeRects).toContainEqual({ x: 754, y: 364, width: 212, height: 162 });
		expect(h.runner.renderState.popoverPos).toEqual(pos);
		await goto(h, 4); expect(h.runner.renderState.holeRects).toHaveLength(1);
	});
	it('结果那一块从空到有换了元素：原地重找，不重进这一步；真找不到才重进', async () => {
		const h = setup(); await h.arrive(h.runner.start());
		const fresh = h.element({ x: 400, y: 100, width: 100, height: 50 });
		Object.assign(h.target, { isConnected: false }); vi.mocked(h.host.find).mockReturnValue([fresh, h.element({ x: 400, y: 200, width: 100, height: 100 })]);
		h.layout.forEach((fn) => fn()); await h.advance(2);
		expect(h.host.enter).toHaveBeenCalledOnce(); expect(h.runner.renderState).toMatchObject({ transitioning: false, holeRect: { x: 394, y: 94, width: 112, height: 212 } });
		vi.mocked(h.host.find).mockReturnValue([]); Object.assign(fresh, { isConnected: false });
		h.layout.forEach((fn) => fn()); await h.advance(2);
		expect(h.host.enter).toHaveBeenCalledTimes(2);
	});
	it.each(['next', 'prev', 'skip', 'escape', 'stop', 'destroy', 'finish'] as const)('%s 之后旧的一步不再播放，定时器清干净', async (exit) => {
		const h = setup(); await goto(h, exit === 'finish' ? 11 : 1); await h.wait(900);
		const index = h.runner.renderState.stepIndex, before = stages(h, index).length;
		if (exit !== 'finish') expect(before).toBeGreaterThan(2);
		expect(h.timers.size).toBeGreaterThan(0);
		if (exit === 'next') await h.arrive(h.runner.next()); else if (exit === 'prev') await h.arrive(h.runner.prev());
		else if (exit === 'skip') h.runner.callbacks.onSkip(); else if (exit === 'escape') h.key('Escape');
		else if (exit === 'stop') h.runner.stop(); else if (exit === 'destroy') h.runner.destroy(); else h.runner.callbacks.onDone();
		if (exit !== 'next' && exit !== 'prev') { expect(h.timers.size).toBe(0); expect(h.runner.renderState).toMatchObject({ spots: [], spotMode: 'none', spotActive: -1 }); }
		const calls = vi.mocked(h.host.live).mock.calls.length;
		await h.wait(6000);
		expect(stages(h, index)).toHaveLength(before);
		if (exit !== 'next' && exit !== 'prev') { expect(h.host.live).toHaveBeenCalledTimes(calls); expect(h.timers.size).toBe(0); }
	});
	it('换步途中（还没落定）不播放：连点下一步只有最后停下的那一步在播', async () => {
		const h = setup(); await h.arrive(h.runner.start());
		const a = h.runner.next(), b = h.runner.next(), c = h.runner.next(); await h.advance(); await Promise.all([a, b, c]);
		expect(h.runner.renderState.stepIndex).toBe(3); vi.mocked(h.host.live).mockClear();
		await h.wait(5000);
		expect(new Set(vi.mocked(h.host.live).mock.calls.map(([step]) => step))).toEqual(new Set([TOUR_STEPS[3]]));
	});
	it('色带那步：色段一格一格轮流亮，转完一圈空一拍；离开就停', async () => {
		const h = setup(); const segs = [0, 1, 2].map((i) => h.element({ x: 100 + i * 100, y: 50, width: 90, height: 4 }));
		vi.mocked(h.host.spots).mockImplementation((step) => step.target === 'share' ? segs : []);
		await goto(h, 4);
		expect(h.runner.renderState).toMatchObject({ spotMode: 'sweep', spots: [{ x: 97, y: 47, width: 96, height: 10 }, { x: 197 }, { x: 297 }] });
		const seen: number[] = [];
		for (let i = 0; i < 9; i++) { await h.wait(SWEEP_MS); seen.push(h.runner.renderState.spotActive); }
		expect(squash(seen.map(String)).join(',')).toContain('0,1,2,-1,0,1,2');
		expect(h.host.live).not.toHaveBeenCalledWith(TOUR_STEPS[4], expect.anything());
		await h.arrive(h.runner.next()); expect(h.runner.renderState).toMatchObject({ spots: [], spotMode: 'none', spotActive: -1 });
	});
	it('五年那步：有内容的年份格轮流亮', async () => {
		const h = setup(); const years = [h.element({ x: 100, y: 100, width: 200, height: 80 }), h.element({ x: 100, y: 200, width: 200, height: 80 })];
		vi.mocked(h.host.spots).mockImplementation((step) => step.target === 'five-day' ? years : []);
		await goto(h, 11); expect(h.runner.renderState).toMatchObject({ spotMode: 'sweep' }); expect(h.runner.renderState.spots).toHaveLength(2);
		const seen: number[] = [];
		for (let i = 0; i < 6; i++) { await h.wait(SWEEP_MS); seen.push(h.runner.renderState.spotActive); }
		expect(squash(seen.map(String)).join(',')).toContain('0,1,-1,0,1');
	});
	it('系统设了减少动态效果：不循环、不换示例，直接摆出结果，落点静静亮着', async () => {
		const h = setup({ still: true }); const side = h.element({ x: 800, y: 300, width: 150, height: 20 });
		vi.mocked(h.host.spots).mockReturnValue([side]);
		await goto(h, 1); await h.wait(6000);
		expect(h.host.live).not.toHaveBeenCalled(); expect(h.timers.size).toBe(0);
		expect(h.runner.renderState).toMatchObject({ spotMode: 'still', spotActive: -1, spots: [{ x: 797, y: 297, width: 156, height: 26 }] });
		await goto(h, 4); await h.wait(3000);
		expect(h.runner.renderState).toMatchObject({ spotMode: 'still', spotActive: -1 }); expect(h.timers.size).toBe(0);
	});
	it('落点在别的窗口、已经不在页面上或没有大小时不画', async () => {
		const h = setup(); const other = documentHarness();
		const gone = h.element({ x: 0, y: 0, width: 10, height: 10 }); Object.assign(gone, { isConnected: false });
		const away = h.element({ x: 0, y: 0, width: 10, height: 10 }); Object.assign(away, { ownerDocument: other.doc });
		vi.mocked(h.host.spots).mockReturnValue([gone, away, h.element({ x: 0, y: 0, width: 0, height: 0 })]);
		vi.mocked(h.host.extras).mockReturnValue([away, gone]);
		await goto(h, 4); await h.wait(1000);
		expect(h.runner.renderState).toMatchObject({ spots: [], spotMode: 'none' }); expect(h.runner.renderState.holeRects).toHaveLength(1);
	});
});
