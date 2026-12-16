// Ctrl（macOS 也认 Cmd）+ 滚轮：直接调手账、侧栏的「大小」，和设置页的滑块是同一个值（80%–140%，每档 5%）。
// 滚的时候只改内存里的值、马上重设 CSS 变量；停手 300ms 后才存一次盘。普通滚轮不拦。
export const ZOOM_MIN = 80;
export const ZOOM_MAX = 140;
export const ZOOM_STEP = 5;
/** 触控板捏合一次只给几个像素：攒够这么多才算一档；鼠标滚轮一格通常 100，直接一档 */
const PIXELS_PER_STEP = 50;

export function clampZoom(v: number): number {
	const n = Number.isFinite(v) ? Math.round(v / ZOOM_STEP) * ZOOM_STEP : 100;
	return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n));
}

/** 往上滚（deltaY < 0）放大一档，往下缩小一档 */
export function stepZoom(current: number, deltaY: number): number {
	if (!deltaY) return clampZoom(current);
	return clampZoom(clampZoom(current) + (deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
}

export interface ZoomWheelOptions {
	get(): number;
	set(value: number): void;
	/** 立即生效（重设 CSS 变量），不存盘 */
	apply(): void;
	save(): void | Promise<void>;
	delay?: number;
}

/** 挂到视图的内容区上；返回的函数卸载监听、并把还没存的那次立即存掉 */
export function attachZoomWheel(el: HTMLElement, opts: ZoomWheelOptions): () => void {
	const win = el.ownerDocument.defaultView ?? window;
	const delay = opts.delay ?? 300;
	let timer: number | null = null;
	let pending = 0;
	const flush = () => {
		if (timer !== null) win.clearTimeout(timer);
		timer = null;
		void opts.save();
	};
	const onWheel = (e: WheelEvent) => {
		if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.deltaMode === 0 && Math.abs(e.deltaY) < PIXELS_PER_STEP) {
			if (Math.sign(pending) !== Math.sign(e.deltaY)) pending = 0;
			pending += e.deltaY;
			if (Math.abs(pending) < PIXELS_PER_STEP) return;
		}
		pending = 0;
		const next = stepZoom(opts.get(), e.deltaY);
		if (next === opts.get()) return;
		opts.set(next);
		opts.apply();
		if (timer !== null) win.clearTimeout(timer);
		timer = win.setTimeout(flush, delay);
	};
	el.addEventListener('wheel', onWheel, { passive: false });
	return () => {
		el.removeEventListener('wheel', onWheel);
		if (timer !== null) flush();
	};
}
