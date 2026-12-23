import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { attachZoomWheel, clampZoom, stepZoom } from '../src/views/zoomWheel';

type Listener = (e: WheelEvent) => void;

function fakeEl() {
	const listeners = new Map<string, { fn: Listener; opts: unknown }>();
	const win = { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) };
	const el = {
		ownerDocument: { defaultView: win },
		addEventListener: (type: string, fn: Listener, opts: unknown) => listeners.set(type, { fn, opts }),
		removeEventListener: (type: string, fn: Listener) => { if (listeners.get(type)?.fn === fn) listeners.delete(type); },
	} as unknown as HTMLElement;
	const wheel = (init: Partial<WheelEvent>) => {
		const e = { ctrlKey: false, metaKey: false, deltaY: 0, deltaMode: 0, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...init } as unknown as WheelEvent;
		listeners.get('wheel')?.fn(e);
		return e;
	};
	return { el, listeners, wheel };
}

function setup(start = 100) {
	const state = { zoom: start };
	const apply = vi.fn();
	const save = vi.fn();
	const f = fakeEl();
	const detach = attachZoomWheel(f.el, { get: () => state.zoom, set: (v) => { state.zoom = v; }, apply, save });
	return { ...f, state, apply, save, detach };
}

describe('Ctrl + 滚轮调大小', () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.useRealTimers(); });

	it('步进与钳制：上滚 +5，下滚 -5，停在 80–140', () => {
		expect(stepZoom(100, -100)).toBe(105);
		expect(stepZoom(100, 100)).toBe(95);
		expect(stepZoom(140, -100)).toBe(140);
		expect(stepZoom(80, 100)).toBe(80);
		expect(clampZoom(NaN)).toBe(100);
		expect(clampZoom(200)).toBe(140);
	});

	it('监听不是被动的，才能拦住整窗缩放', () => {
		const t = setup();
		expect(t.listeners.get('wheel')?.opts).toEqual({ passive: false });
	});

	it('Ctrl 上滚放大、下滚缩小，立即生效并拦下默认缩放', () => {
		const t = setup();
		const up = t.wheel({ ctrlKey: true, deltaY: -100 });
		expect(t.state.zoom).toBe(105);
		expect(up.preventDefault).toHaveBeenCalled();
		expect(t.apply).toHaveBeenCalledTimes(1);
		t.wheel({ metaKey: true, deltaY: 100 });
		t.wheel({ ctrlKey: true, deltaY: 100 });
		expect(t.state.zoom).toBe(95);
		expect(t.apply).toHaveBeenCalledTimes(3);
	});

	it('到 80 / 140 不再变，也不存盘', () => {
		const top = setup(140);
		top.wheel({ ctrlKey: true, deltaY: -100 });
		expect(top.state.zoom).toBe(140);
		const bottom = setup(80);
		for (let i = 0; i < 5; i++) bottom.wheel({ ctrlKey: true, deltaY: 100 });
		expect(bottom.state.zoom).toBe(80);
		vi.runAllTimers();
		expect(top.apply).not.toHaveBeenCalled();
		expect(bottom.save).not.toHaveBeenCalled();
		const many = setup(130);
		for (let i = 0; i < 10; i++) many.wheel({ ctrlKey: true, deltaY: -100 });
		expect(many.state.zoom).toBe(140);
	});

	it('不按 Ctrl 的滚轮不拦、不改', () => {
		const t = setup();
		const e = t.wheel({ deltaY: -100 });
		expect(e.preventDefault).not.toHaveBeenCalled();
		expect(e.stopPropagation).not.toHaveBeenCalled();
		expect(t.state.zoom).toBe(100);
		const sideways = t.wheel({ ctrlKey: true, deltaY: 0 });
		expect(sideways.preventDefault).not.toHaveBeenCalled();
	});

	it('触控板捏合的小步长攒够一档才变', () => {
		const t = setup();
		for (let i = 0; i < 4; i++) t.wheel({ ctrlKey: true, deltaY: -10 });
		expect(t.state.zoom).toBe(100);
		t.wheel({ ctrlKey: true, deltaY: -10 });
		expect(t.state.zoom).toBe(105);
		// 按行滚（deltaMode 1）一格就是一档
		t.wheel({ ctrlKey: true, deltaY: 3, deltaMode: 1 });
		expect(t.state.zoom).toBe(100);
	});

	it('连续滚只在停手 300ms 后存一次', () => {
		const t = setup();
		for (let i = 0; i < 6; i++) { t.wheel({ ctrlKey: true, deltaY: -100 }); vi.advanceTimersByTime(100); }
		expect(t.save).not.toHaveBeenCalled();
		vi.advanceTimersByTime(300);
		expect(t.save).toHaveBeenCalledTimes(1);
		expect(t.state.zoom).toBe(130);
	});

	it('卸载时移除监听，没存的那次立即存掉，不再留定时器', () => {
		const t = setup();
		t.wheel({ ctrlKey: true, deltaY: -100 });
		t.detach();
		expect(t.listeners.has('wheel')).toBe(false);
		expect(t.save).toHaveBeenCalledTimes(1);
		vi.runAllTimers();
		expect(t.save).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
		const idle = setup();
		idle.detach();
		expect(idle.save).not.toHaveBeenCalled();
	});
});

describe('大小变量覆盖全部主视图和侧栏', () => {
	const css = readFileSync('src/styles.src.css', 'utf8');
	const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim(), body: m[2]! }));

	it('.lp-view 取手账大小，.lp-today 取侧栏大小，字号阶梯在两处按倍数重算', () => {
		expect(css).toMatch(/\.lp-today \{ --lp-k: var\(--lp-side-zoom, 1\); \}/);
		expect(css).toMatch(/\.lp-view \{ --lp-k: var\(--lp-main-zoom, 1\); \}/);
		expect(css).toMatch(/\.lp-today, \.lp-view, \.lp-ptip, \.lp-pj-suggest(?:, \.lp-sub-pop)?, \.lp-stk-pop, \.lp-stk-modal, \.lp-stk-calendar(?:, \.lp-hstat-modal)? \{\s*--lp-fs-1: calc\(var\(--font-ui-medium\) \* var\(--lp-k\)\);/);
	});

	it('Todo 周/月/项目和 My100 都画在 .lp-view 里', () => {
		const planner = readFileSync('src/views/planner/Planner.svelte', 'utf8');
		const root = planner.indexOf('<div class="lp-view"');
		expect(root).toBeGreaterThan(-1);
		expect(planner.indexOf('<TodoList', root)).toBeGreaterThan(root);
		expect(planner.indexOf('<Wishes', root)).toBeGreaterThan(root);
	});

	it('Todo 和 My100 的样式不写死字号，不直接取 Obsidian 字号', () => {
		const todo = rules.filter((r) => /lp-tdo|lp-w100/.test(r.sel));
		expect(todo.length).toBeGreaterThan(10);
		for (const r of todo) {
			const size = r.body.match(/font-size:\s*([^;]+)/)?.[1]?.trim();
			if (!size) continue;
			expect(size, r.sel).toMatch(/^(var\(--lp-t-[\w-]+\)|inherit|[\d.]+em)$/);
		}
	});
});
