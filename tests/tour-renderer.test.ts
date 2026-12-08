import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import esbuild from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import type { Component } from 'svelte';
import { render } from 'svelte/server';

const { mountMock, unmountMock, OverlayStub } = vi.hoisted(() => ({
	mountMock: vi.fn(),
	unmountMock: vi.fn(),
	OverlayStub: {},
}));
vi.mock('svelte', () => ({ mount: (...args: unknown[]) => mountMock(...args), unmount: (...args: unknown[]) => unmountMock(...args) }));
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: OverlayStub }));

import { mountTourRenderer } from '../src/tour/renderer';
import type { TourCallbacks, TourRenderState } from '../src/tour/types';

function fakeDoc() {
	const children: FakeEl[] = [];
	interface FakeEl {
		className: string;
		isConnected: boolean;
		remove: ReturnType<typeof vi.fn>;
	}
	const body = withDomHelpers({
		children,
		appendChild: vi.fn((el: FakeEl) => {
			el.isConnected = true;
			children.push(el);
			return el;
		}),
	}, () => createElement());
	const createElement = vi.fn(() => {
		const el: FakeEl = {
			className: '',
			isConnected: false,
			remove: vi.fn(() => {
				el.isConnected = false;
				const idx = children.indexOf(el);
				if (idx >= 0) children.splice(idx, 1);
			}),
		};
		return el;
	});
	return { doc: { body, createElement } as unknown as Document, body, createElement, children };
}

function makeState(doc: Document, patch: Partial<TourRenderState> = {}): TourRenderState {
	return {
		phase: 'step',
		stepIndex: 0,
		totalSteps: 12,
		title: '标题',
		body: '',
		groups: [{ items: ['第一条。', '第二条。'] }],
		holeRect: { x: 10, y: 20, width: 100, height: 40 },
		holeRects: [{ x: 10, y: 20, width: 100, height: 40 }],
		holePath: 'M0 0H1000V800H0Z',
		popoverPos: { x: 120, y: 20, width: 320, height: 180, side: 'right' },
		demo: 'none',
		spots: [],
		spotMode: 'none',
		spotActive: -1,
		isMobile: false,
		targetDoc: doc,
		transitioning: false,
		...patch,
	};
}

function makeCallbacks(): TourCallbacks {
	return {
		onStart: vi.fn(),
		onDismiss: vi.fn(),
		onNext: vi.fn(),
		onPrev: vi.fn(),
		onSkip: vi.fn(),
		onDone: vi.fn(),
		onPopoverResize: vi.fn(),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe('新手引导渲染器挂载与跨窗口迁移', () => {
	it('挂载到 targetDoc.body，同文档更新走 setState，切换文档平滑迁移并卸载旧实例', () => {
		const instances: { setState: ReturnType<typeof vi.fn> }[] = [];
		mountMock.mockImplementation(() => {
			const inst = { setState: vi.fn() };
			instances.push(inst);
			return inst;
		});

		const main = fakeDoc();
		const popout = fakeDoc();
		const callbacks = makeCallbacks();
		const renderer = mountTourRenderer(callbacks);

		// Idle before mount does not create DOM
		renderer.render(makeState(main.doc, { phase: 'idle' }));
		expect(mountMock).not.toHaveBeenCalled();

		// First active render mounts into main document body
		const s1 = makeState(main.doc, { phase: 'welcome' });
		renderer.render(s1);
		expect(main.createElement).toHaveBeenCalledOnce();
		expect(main.children).toHaveLength(1);
		expect(main.children[0]?.className).toBe('lp-tour-mount');
		expect(mountMock).toHaveBeenCalledOnce();
		expect(mountMock).toHaveBeenLastCalledWith(OverlayStub, {
			target: main.children[0],
			props: { initialState: s1, callbacks },
		});

		// Same document update reuses mounted component via setState
		const s2 = makeState(main.doc, { phase: 'step', stepIndex: 1 });
		renderer.render(s2);
		expect(mountMock).toHaveBeenCalledOnce();
		expect(instances[0]?.setState).toHaveBeenCalledWith(s2);

		// Switching targetDoc unmounts from main and mounts in popout
		const s3 = makeState(popout.doc, { phase: 'step', stepIndex: 2 });
		renderer.render(s3);
		expect(unmountMock).toHaveBeenCalledWith(instances[0]);
		expect(main.children).toHaveLength(0);
		expect(popout.children).toHaveLength(1);
		expect(mountMock).toHaveBeenCalledTimes(2);
		expect(mountMock).toHaveBeenLastCalledWith(OverlayStub, {
			target: popout.children[0],
			props: { initialState: s3, callbacks },
		});

		// Returning to idle unmounts and removes host container
		renderer.render(makeState(popout.doc, { phase: 'idle' }));
		expect(unmountMock).toHaveBeenCalledWith(instances[1]);
		expect(popout.children).toHaveLength(0);
	});

	it('destroy 后彻底卸载且忽略后续 render；缺少 body 时安全跳过', () => {
		const inst = { setState: vi.fn() };
		mountMock.mockReturnValue(inst);
		const d = fakeDoc();
		const renderer = mountTourRenderer(makeCallbacks());

		// Incomplete document (e.g. headless stub) does not throw or mount
		renderer.render(makeState({} as Document, { phase: 'welcome' }));
		expect(mountMock).not.toHaveBeenCalled();

		renderer.render(makeState(d.doc, { phase: 'welcome' }));
		expect(d.children).toHaveLength(1);

		renderer.destroy();
		expect(unmountMock).toHaveBeenCalledWith(inst);
		expect(d.children).toHaveLength(0);

		renderer.render(makeState(d.doc, { phase: 'step' }));
		expect(mountMock).toHaveBeenCalledOnce();
		expect(d.children).toHaveLength(0);
	});
});

describe('TourOverlay 分点正文与洞内结构渲染', () => {
	async function loadOverlay() {
		const built = await esbuild.build({
			entryPoints: ['src/tour/TourOverlay.svelte'],
			bundle: true,
			write: false,
			format: 'esm',
			platform: 'node',
			conditions: ['svelte', 'node'],
			plugins: [esbuildSvelte({ compilerOptions: { generate: 'server' } })],
		});
		const code = built.outputFiles[0]!.text;
		const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
		return mod.default as Component<{ initialState: TourRenderState; callbacks: TourCallbacks }>;
	}

	it('每一步都只读：洞上盖一层挡板；没有演示的步骤洞里只有真实界面', async () => {
		const Overlay = await loadOverlay();
		const { doc } = fakeDoc();
		const step = render(Overlay, { props: { initialState: makeState(doc, { stepIndex: 1 }), callbacks: makeCallbacks() } }).body;
		expect(step).toContain('lp-tour-ring');
		expect(step).toContain('lp-tour-shield');
		expect(step).not.toContain('lp-tour-demo');
		expect(step).toContain('lp-tour-list');
		expect(step).not.toContain('lp-tour-body');
		expect(step).not.toContain('lp-tour-sub');
		expect(step.match(/<li/g)).toHaveLength(2);
		expect(step).toContain('2 / 12');
	});

	const labels = { spanExample: '杭州出差', untimedTask: '整理本周计划', timedBlock: '14:00 写方案', draggedHint: '拖进钟点区，变成带时间的待办' };
	it('期间那步：洞里叠横拖演示，一条荧光笔、名字和光标，盖在洞的位置上', async () => {
		const Overlay = await loadOverlay();
		const { doc } = fakeDoc();
		const span = render(Overlay, { props: { initialState: makeState(doc, { stepIndex: 6, demo: 'drag-span', demoLabels: labels }), callbacks: makeCallbacks() } }).body;
		expect(span).toMatch(/class="lp-tour-demo[^"]*is-span/);
		expect(span).toMatch(/lp-tour-demo[^>]*left:\s*10px[^>]*top:\s*20px[^>]*width:\s*100px[^>]*height:\s*40px/);
		for (const part of ['lp-tour-span-track', 'lp-tour-span-bar', 'lp-tour-cursor is-span', '>杭州出差<', 'lp-tour-shield']) expect(span).toContain(part);
		expect(span).not.toContain('lp-tour-sched-stage');
	});
	it('时间轴那步：洞里叠竖拖演示，先把待办拖进钟点区，再往下拖出一条日程', async () => {
		const Overlay = await loadOverlay();
		const { doc } = fakeDoc();
		const sched = render(Overlay, { props: { initialState: makeState(doc, { stepIndex: 8, demo: 'drag-schedule', demoLabels: labels }), callbacks: makeCallbacks() } }).body;
		expect(sched).toMatch(/class="lp-tour-demo[^"]*is-schedule/);
		for (const part of ['lp-tour-task-pill', 'lp-tour-task-ghost', 'lp-tour-cursor is-task', '>整理本周计划<', '>拖进钟点区，变成带时间的待办<', 'lp-tour-sched-block', 'lp-tour-cursor is-schedule', '>14:00 写方案<']) expect(sched).toContain(part);
		expect(sched.indexOf('lp-tour-task-demo')).toBeLessThan(sched.indexOf('lp-tour-sched-track'));
		expect(sched).not.toContain('lp-tour-span-track');
	});
	it('手机上和换步途中不放演示', async () => {
		const Overlay = await loadOverlay();
		const { doc } = fakeDoc();
		const mobile = render(Overlay, { props: { initialState: makeState(doc, { demo: 'drag-span', demoLabels: labels, isMobile: true }), callbacks: makeCallbacks() } }).body;
		expect(mobile).not.toContain('lp-tour-demo');
		const moving = render(Overlay, { props: { initialState: makeState(doc, { demo: 'drag-span', demoLabels: labels, transitioning: true, holeRect: null, holeRects: [] }), callbacks: makeCallbacks() } }).body;
		expect(moving).not.toContain('lp-tour-demo');
	});
	it('动作和结果各一个洞：两圈描边、两块挡板，位置各归各', async () => {
		const Overlay = await loadOverlay();
		const { doc } = fakeDoc();
		const two = render(Overlay, { props: { initialState: makeState(doc, { holeRect: { x: 10, y: 20, width: 100, height: 300 }, holeRects: [{ x: 10, y: 20, width: 100, height: 40 }, { x: 10, y: 260, width: 100, height: 60 }] }), callbacks: makeCallbacks() } }).body;
		expect(two.match(/class="lp-tour-ring"/g)).toHaveLength(2); expect(two.match(/class="lp-tour-shield"/g)).toHaveLength(2);
		expect(two).toMatch(/lp-tour-ring"[^>]*y="20"[^>]*height="40"/); expect(two).toMatch(/lp-tour-ring"[^>]*y="260"[^>]*height="60"/);
		expect(two).toMatch(/lp-tour-shield[^>]*top:\s*260px[^>]*height:\s*60px/);
	});
	it('落点高亮：一起亮时每个都带呼吸，轮流亮时只有当前那个亮，定格时全亮不动；换步途中不画', async () => {
		const Overlay = await loadOverlay();
		const { doc } = fakeDoc();
		const spots = [{ x: 30, y: 40, width: 80, height: 20 }, { x: 300, y: 400, width: 90, height: 22 }];
		const draw = (patch: Partial<TourRenderState>) => render(Overlay, { props: { initialState: makeState(doc, { spots, ...patch }), callbacks: makeCallbacks() } }).body;
		const pulse = draw({ spotMode: 'pulse' });
		expect(pulse.match(/class="lp-tour-spot is-pulse is-on"/g)).toHaveLength(2);
		expect(pulse).toMatch(/lp-tour-spot[^>]*left:\s*30px[^>]*top:\s*40px[^>]*width:\s*80px[^>]*height:\s*20px/); expect(pulse).toMatch(/lp-tour-spot[^>]*left:\s*300px[^>]*top:\s*400px/);
		const sweep = draw({ spotMode: 'sweep', spotActive: 1 });
		expect(sweep.match(/class="lp-tour-spot[^"]*"/g)).toEqual(['class="lp-tour-spot"', 'class="lp-tour-spot is-on"']);
		expect(draw({ spotMode: 'sweep', spotActive: -1 })).not.toContain('is-on');
		expect(draw({ spotMode: 'still' }).match(/class="lp-tour-spot is-on"/g)).toHaveLength(2);
		expect(draw({ spotMode: 'none' })).not.toContain('lp-tour-spot');
		expect(draw({ spotMode: 'pulse', transitioning: true, holeRect: null, holeRects: [] })).not.toContain('lp-tour-spot');
		const css = readFileSync('src/styles.src.css', 'utf8');
		const reduced = css.slice(css.indexOf('.lp-compose-box .is-tour-press,\n  .lp-tour-spot,')).split('}')[0]!;
		expect(reduced).toMatch(/transition: none;\s*animation: none;/);
		// 高亮只用主题强调色
		expect(css.slice(css.indexOf('.lp-tour-spot {')).split('@keyframes lp-tour-fade-in')[0]).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
	});
	it('三个按钮各带自己的类名，不悬停时的底色和字色由样式按这些类写死', async () => {
		const Overlay = await loadOverlay();
		const { doc } = fakeDoc();
		const step = render(Overlay, { props: { initialState: makeState(doc, { stepIndex: 1 }), callbacks: makeCallbacks() } }).body;
		expect(step).toMatch(/<button[^>]*class="lp-tour-btn lp-tour-skip"[^>]*>跳过</);
		expect(step).toMatch(/<button[^>]*class="lp-tour-btn lp-tour-prev"[^>]*>上一步</);
		expect(step).toMatch(/<button[^>]*class="lp-tour-btn lp-tour-primary"[^>]*>下一步</);
		// 主题会在 button.mod-cta 上把强调色改成透明：引导按钮不借这个类
		expect(step).not.toContain('mod-cta');
		const css = readFileSync('src/styles.src.css', 'utf8');
		const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split('}')[0]!;
		expect(rule('body .lp-tour button.lp-tour-btn.lp-tour-primary:not(.clickable-icon)')).toMatch(/--lp-tour-cta: var\(--lp-accent, var\(--interactive-accent\)\);\s*background-color: var\(--lp-tour-cta\);[\s\S]*color: var\(--lp-on-accent, var\(--text-on-accent\)\);/);
		expect(rule('body .lp-tour button.lp-tour-btn.lp-tour-prev:not(.clickable-icon)')).toMatch(/background-color: var\(--background-secondary\);[\s\S]*border-color: var\(--background-modifier-border\);[\s\S]*color: var\(--text-normal\);/);
		expect(css).toMatch(/lp-tour-dismiss:not\(\.clickable-icon\) \{\s*padding: [^;]+;\s*color: var\(--text-muted\);/);
	});

	it('正文按块渲染成圆点列表：小标题各带一个 ul，每条一个 li；欢迎卡一句话仍是段落，结束卡也分点', async () => {
		const Overlay = await loadOverlay();
		const { doc } = fakeDoc();
		const groups = [
			{ heading: '全天区（期间）', items: ['横着拖过几天，画一条期间。', '没加时间的待办也在这里，拖进钟点区就有了时间。'] },
			{ heading: '钟点区（日程）', items: ['空白处按住往下拖，建一条日程。', '选中后拖上下边，改时长。'] },
		];
		const timeline = render(Overlay, { props: { initialState: makeState(doc, { stepIndex: 9, groups }), callbacks: makeCallbacks() } }).body;
		expect(timeline.match(/<ul class="lp-tour-list/g)).toHaveLength(2);
		expect(timeline.match(/<div class="lp-tour-sub/g)).toHaveLength(2);
		expect(timeline.match(/<li/g)).toHaveLength(4);
		for (const group of groups) { expect(timeline).toContain(group.heading); for (const item of group.items) expect(timeline).toContain(`>${item}</li>`); }
		expect(timeline.indexOf('全天区（期间）')).toBeLessThan(timeline.indexOf('横着拖过几天'));
		expect(timeline.indexOf('没加时间的待办')).toBeLessThan(timeline.indexOf('钟点区（日程）'));
		expect(timeline).not.toContain('lp-tour-body');
		expect(timeline).toContain('10 / 12');

		const welcome = render(Overlay, { props: { initialState: makeState(doc, { phase: 'welcome', body: '共 12 步，使用示例数据，不会改动你的笔记。', groups: [] }), callbacks: makeCallbacks() } }).body;
		expect(welcome).toContain('lp-tour-body'); expect(welcome).toContain('共 12 步，使用示例数据，不会改动你的笔记。'); expect(welcome).not.toContain('lp-tour-list');

		const done = render(Overlay, { props: { initialState: makeState(doc, { phase: 'done', groups: [{ items: ['甲。', '乙。'] }] }), callbacks: makeCallbacks() } }).body;
		expect(done.match(/<li/g)).toHaveLength(2); expect(done).not.toContain('lp-tour-body');
	});
});
import { withDomHelpers } from './dom-helpers';
