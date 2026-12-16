// Todo 周/月双栏中间的分割线：拖动改左栏占比，双击或 Home / Enter 复位，左右方向键每次 2%（Item 156）。
// 拖动时只改内存里的值（每帧最多一次），松手才存盘；和 Obsidian 分屏拖动条、Notion / Linear 侧栏分割线同一套交互。
import { cleanTodoSplit, TODO_SPLIT } from '../../settings/defaults';

export const SPLIT_STEP = 2;

/** 指针横坐标 → 左栏占比（%），按两栏所在区域换算并钳到范围内 */
export function splitAt(clientX: number, box: { left: number; width: number }): number {
	if (!(box.width > 0)) return TODO_SPLIT.default;
	return cleanTodoSplit(((clientX - box.left) / box.width) * 100);
}

/** 键盘：左右方向键各挪一步，Home / Enter 复位，End 到最大；别的键返回 null（不拦） */
export function splitByKey(current: number, key: string): number | null {
	switch (key) {
		case 'ArrowLeft': return cleanTodoSplit(current - SPLIT_STEP);
		case 'ArrowRight': return cleanTodoSplit(current + SPLIT_STEP);
		case 'Home': case 'Enter': return TODO_SPLIT.default;
		case 'End': return TODO_SPLIT.max;
		default: return null;
	}
}

export interface SplitDragOptions {
	/** 当前占比 */
	value(): number;
	/** 两栏所在区域的位置和宽度 */
	box(): { left: number; width: number };
	/** 拖动中：只改内存里的值，不存盘 */
	preview(value: number): void;
	/** 松手、双击、按键：存盘 */
	commit(value: number): void;
}

/** 拖动状态机：按下 → 移动（只预览）→ 松开（有变化才存一次）；不碰 DOM，单测直接驱动 */
export function createSplitDrag(opts: SplitDragOptions) {
	let start: number | null = null;
	let last = 0;
	return {
		get dragging() { return start !== null; },
		down() { start = last = cleanTodoSplit(opts.value()); },
		move(clientX: number) {
			if (start === null) return;
			const next = splitAt(clientX, opts.box());
			if (next === last) return;
			last = next;
			opts.preview(next);
		},
		up() {
			if (start === null) return;
			const changed = last !== start;
			start = null;
			if (changed) opts.commit(last);
		},
		reset() { start = null; opts.commit(TODO_SPLIT.default); },
		key(key: string): boolean {
			const next = splitByKey(cleanTodoSplit(opts.value()), key);
			if (next === null) return false;
			opts.commit(next);
			return true;
		},
	};
}

export interface SplitterParams {
	value: number;
	preview(value: number): void;
	commit(value: number): void;
}

/** Svelte action：挂在分割线上，按它的父元素（两栏容器）换算占比 */
export function splitter(node: HTMLElement, params: SplitterParams) {
	let p = params;
	const board = node.parentElement ?? node;
	const win = node.ownerDocument.defaultView ?? window;
	let frame = 0;
	let x = 0;
	const drag = createSplitDrag({
		value: () => p.value,
		box: () => { const r = board.getBoundingClientRect(); return { left: r.left, width: r.width }; },
		preview: (v) => p.preview(v),
		commit: (v) => p.commit(v),
	});
	const flush = () => { frame = 0; drag.move(x); };
	const onDown = (e: PointerEvent) => {
		if (e.button !== 0) return;
		e.preventDefault();
		node.setPointerCapture(e.pointerId);
		board.classList.add('is-resizing');
		drag.down();
	};
	const onMove = (e: PointerEvent) => {
		if (!drag.dragging) return;
		x = e.clientX;
		if (!frame) frame = win.requestAnimationFrame(flush);
	};
	const onUp = () => {
		if (!drag.dragging) return;
		if (frame) { win.cancelAnimationFrame(frame); flush(); }
		board.classList.remove('is-resizing');
		drag.up();
	};
	const onDbl = () => drag.reset();
	const onKey = (e: KeyboardEvent) => { if (drag.key(e.key)) e.preventDefault(); };
	node.addEventListener('pointerdown', onDown);
	node.addEventListener('pointermove', onMove);
	node.addEventListener('pointerup', onUp);
	node.addEventListener('pointercancel', onUp);
	node.addEventListener('lostpointercapture', onUp);
	node.addEventListener('dblclick', onDbl);
	node.addEventListener('keydown', onKey);
	return {
		update(next: SplitterParams) { p = next; },
		destroy() {
			if (frame) win.cancelAnimationFrame(frame);
			board.classList.remove('is-resizing');
			node.removeEventListener('pointerdown', onDown);
			node.removeEventListener('pointermove', onMove);
			node.removeEventListener('pointerup', onUp);
			node.removeEventListener('pointercancel', onUp);
			node.removeEventListener('lostpointercapture', onUp);
			node.removeEventListener('dblclick', onDbl);
			node.removeEventListener('keydown', onKey);
		},
	};
}
