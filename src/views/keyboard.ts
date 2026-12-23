// 手机软键盘弹起时，让正在输入的框和它的主按钮露在键盘上面（12-22 审查：今天输入框、新建习惯、新建项目的主按钮在键盘下面，五年编辑框只剩 7px）。
// 不和宿主重复避让：Obsidian 手机版有时缩小视口、有时只给 --keyboard-height，这里只在「真的被挡住了」时才挪，挪的量就是被挡住的那一截。
// 复审（12-22 第四轮）：
//  · 手指按下主按钮时输入框先失焦，原来立刻还原位置，按钮从手指下跑开，要点两次。现在焦点移到同一容器里时不还原，
//    移到别处也等这次点按结束（RESTORE_MS）再还原。
//  · 第五轮：焦点从输入框移到同一容器里的「↑」或心情后一直不还原，键盘收起了输入框还停在半空。
//    现在键盘一收起（宿主的 keyboardWillHide / keyboardDidHide，或视口长回去）就还原，不管焦点在哪；
//    焦点移到容器里不是文字框的元素，也在这次点按结束后还原。
//  · 新建习惯整个弹窗上抬 269px，名称框跑出屏幕上方。弹窗改为「限高到键盘上沿、里面滚」，抬升量不超过让它顶到状态栏下面。
import { Platform } from 'obsidian';

const GAP = 8;
/** 失焦到还原位置的等待：盖过 touchend → mousedown → mouseup → click 这一串，点按落在原来的位置 */
const RESTORE_MS = 600;
const TEXT = 'input, textarea, [contenteditable="true"]';

/** 视口里键盘上沿的位置：visualViewport 和宿主的 --keyboard-height 取更靠上的那个 */
export function keyboardTop(win: Window): number {
	// 没有文档的窗口（单测里的替身）当作没有键盘
	const root = win.document?.documentElement;
	const kb = root ? parseFloat(win.getComputedStyle(root).getPropertyValue('--keyboard-height')) || 0 : 0;
	const vv = win.visualViewport;
	return Math.min(vv ? vv.offsetTop + vv.height : win.innerHeight, win.innerHeight - kb);
}

/** 状态栏下沿：宿主的 --safe-area-inset-top */
function safeTop(win: Window): number {
	return parseFloat(win.getComputedStyle(win.document.body).getPropertyValue('--safe-area-inset-top')) || 0;
}

/** 被挡住多少：目标们最下沿超过键盘上沿的距离（没挡住是 0） */
export function hiddenBy(rects: { bottom: number }[], top: number): number {
	const bottom = Math.max(...rects.map((r) => r.bottom));
	return Math.max(0, Math.ceil(bottom - (top - GAP)));
}

/**
 * 弹窗放进「状态栏下沿 ~ 键盘上沿」这一条里：高了就限高、里面滚；往上挪的量不超过让它顶到状态栏下沿。
 * 返回要往上挪多少（负数）和限高（null＝不用限）。纯计算，便于单测。
 */
export function fitBand(box: { top: number; height: number }, band: { top: number; bottom: number }): { shift: number; maxHeight: number | null } {
	const room = band.bottom - band.top;
	const height = Math.min(box.height, room);
	let shift = Math.min(0, band.bottom - (box.top + height));
	shift = Math.max(shift, band.top - box.top);
	return { shift, maxHeight: box.height > room ? room : null };
}

/** LexDays 弹窗的键盘避让：整个弹窗放进状态栏和键盘之间，主按钮那一行贴在弹窗底（样式见 styles.src.css「弹窗主按钮行」） */
export function modalKeyboard(modalEl: HTMLElement): () => void {
	return keepAboveKeyboard(modalEl, { fit: () => modalEl, extra: () => modalEl.querySelector<HTMLElement>('button.mod-cta, .lp-send') });
}

function scroller(el: HTMLElement): HTMLElement | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		const s = p.ownerDocument.defaultView?.getComputedStyle(p);
		if (s && /(auto|scroll)/.test(s.overflowY) && p.scrollHeight > p.clientHeight + 1) return p;
	}
	return null;
}

/**
 * 在 root 里获得焦点的输入框（以及 extra 给的主按钮）被键盘挡住时：
 *  · fit：弹窗这类整块，放进状态栏和键盘之间的那一条，高了里面滚，再把输入框滚进来；
 *  · 否则先在能滚的祖先里滚上来，滚到底还挡着，把 lift 元素整体往上抬（抬升量不超过输入框顶到状态栏下沿）。
 * 失去焦点后等这次点按结束再还原（焦点已回到 root 里的文字框就不还原）；键盘收起时一律还原。返回解除监听的函数。只在手机上生效。
 */
export function keepAboveKeyboard(root: HTMLElement, opts: {
	lift?: (target: HTMLElement) => HTMLElement | null;
	fit?: (target: HTMLElement) => HTMLElement | null;
	extra?: (target: HTMLElement) => HTMLElement | null;
	delay?: number;
} = {}): () => void {
	if (!Platform.isMobile) return () => {};
	const win = root.ownerDocument.defaultView ?? window;
	let timer: number | null = null;
	let restore: number | null = null;
	let moved: HTMLElement | null = null;
	const clearTimers = () => {
		if (timer !== null) { win.clearTimeout(timer); timer = null; }
		if (restore !== null) { win.clearTimeout(restore); restore = null; }
	};
	const undo = () => {
		if (moved) { moved.setCssStyles({ translate: '', maxHeight: '', overflowY: '' }); moved = null; }
	};
	const reset = () => { clearTimers(); undo(); };
	const check = (target: HTMLElement) => {
		if (!target.isConnected) return;
		const extra = opts.extra?.(target);
		const keyTop = keyboardTop(win);
		const hidden = () => hiddenBy([target, ...(extra ? [extra] : [])].map((el) => el.getBoundingClientRect()), keyboardTop(win));
		const fit = opts.fit?.(target) ?? null;
		// 再量一次之前先回到原样：在已经限高、上挪过的样子上再算，会把限高去掉、反向挪（第九轮：编辑贴纸弹窗比键盘上面那截高，
		// 键盘升起时限好了，聚焦后 350ms 的那次补量又把它推回键盘底下）
		if (fit && moved === fit) undo();
		if (fit) {
			if (!hidden() && target.getBoundingClientRect().top >= safeTop(win)) return;
			const band = { top: safeTop(win) + GAP, bottom: keyTop - GAP };
			// 先限高（限了高宿主会把弹窗重新居中），再按限高后的位置算往上挪多少
			const first = fitBand({ top: 0, height: fit.getBoundingClientRect().height }, { top: 0, bottom: band.bottom - band.top });
			fit.setCssStyles({ maxHeight: first.maxHeight === null ? '' : `${first.maxHeight}px`, overflowY: first.maxHeight === null ? '' : 'auto' });
			moved = fit;
			const r = fit.getBoundingClientRect();
			const { shift } = fitBand({ top: r.top, height: r.height }, band);
			fit.setCssStyles({ translate: shift ? `0 ${shift}px` : '' });
			// 限了高以后输入框可能在可滚区外：只在弹窗里面滚，不带动外面
			const tr = target.getBoundingClientRect(), fr = fit.getBoundingClientRect();
			const actions = fit.querySelector<HTMLElement>('.setting-item:has(button.mod-cta), .modal-button-container');
			const floor = fr.bottom - (actions ? actions.getBoundingClientRect().height : 0);
			// 弹窗里面还有一层能滚的（编辑贴纸）就滚那一层，没有才滚弹窗自己（第九轮）
			const inner = scroller(target) ?? fit;
			if (tr.bottom > floor) inner.scrollTop += tr.bottom - floor + GAP;
			else if (tr.top < fr.top) inner.scrollTop -= fr.top - tr.top + GAP;
			return;
		}
		let delta = hidden();
		if (!delta) return;
		const box = scroller(target);
		if (box) {
			box.scrollTop += delta;
			// 贴底（sticky）的输入框滚了也不动：滚完重新量，还挡着的那截再整体抬
			delta = hidden();
		}
		const lift = opts.lift?.(target) ?? null;
		if (delta > 0 && lift) {
			// 抬升量不超过让输入框顶到状态栏下沿：放不下时优先保证正在输入的框看得见
			const room = target.getBoundingClientRect().top - (safeTop(win) + GAP);
			const up = Math.max(0, Math.min(delta, room));
			if (up) { lift.setCssStyles({ translate: `0 ${-up}px` }); moved = lift; }
		}
	};
	const onIn = (e: FocusEvent) => {
		const target = e.target as HTMLElement | null;
		// 焦点落到按钮、心情这类不是文字框的元素：不取消还原，等这次点按结束照样还原
		if (!target?.matches?.(TEXT)) return;
		// 回到文字框（比如存上之后焦点又回到输入框）：键盘还在，保持现状
		if (restore !== null) { win.clearTimeout(restore); restore = null; }
		if (moved && moved.contains(target)) return;
		reset();
		// 等键盘升完（iOS 和安卓都在 300ms 上下）再量
		timer = win.setTimeout(() => { timer = null; check(target); }, opts.delay ?? 350);
	};
	const onOut = () => {
		if (timer !== null) { win.clearTimeout(timer); timer = null; }
		// 手指按下按钮时输入框先失焦；等这次点按落下再还原，按钮不会从手指下跑开。
		// 到时焦点已经回到容器里的文字框（存上后又聚焦输入框）就不还原，键盘收起时由 onHide 还原
		if (restore !== null) win.clearTimeout(restore);
		restore = win.setTimeout(() => {
			restore = null;
			const active = root.ownerDocument.activeElement;
			if (!active || !root.contains(active) || !active.matches(TEXT)) undo();
		}, RESTORE_MS);
	};
	// 键盘收起：不管焦点在不在容器里，都回到原位
	const onHide = () => reset();
	root.addEventListener('focusin', onIn);
	root.addEventListener('focusout', onOut);
	win.visualViewport?.addEventListener('resize', onViewport);
	// Obsidian 手机版（Capacitor）键盘升起后发 keyboardDidShow：焦点先到、键盘后到时在这里补量一次
	win.addEventListener('keyboardDidShow', onResize);
	win.addEventListener('keyboardWillHide', onHide);
	win.addEventListener('keyboardDidHide', onHide);
	// 视口变了：长回整屏、宿主的 --keyboard-height 也归零，说明键盘已经收起；否则按新的键盘位置重量
	function onViewport() {
		if (moved && keyboardTop(win) >= win.innerHeight - 1) { reset(); return; }
		onResize();
	}
	function onResize() {
		const active = root.ownerDocument.activeElement as HTMLElement | null;
		if (active && root.contains(active) && active.matches(TEXT)) { undo(); check(active); }
	}
	return () => {
		reset();
		root.removeEventListener('focusin', onIn);
		root.removeEventListener('focusout', onOut);
		win.visualViewport?.removeEventListener('resize', onViewport);
		win.removeEventListener('keyboardDidShow', onResize);
		win.removeEventListener('keyboardWillHide', onHide);
		win.removeEventListener('keyboardDidHide', onHide);
	};
}

const TYPING = 'input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"], [type="color"]), textarea';
/** 只管手账自己的框：手账主区、今天侧栏、自家浮层（子任务、贴纸）。第八轮复核：原来只排除了几样，搜索框、笔记属性、
 *  别的插件的框也被滚走；写成「在里面才管」，以后别处冒出新的框也不会被带上 */
const OWN = '.lp-view, .lp-today, .lp-sub-pop, .lp-stk-pop';
/** 弹窗、今天侧栏底部的输入框各有自己的避让（modalKeyboard、keepAboveKeyboard 的 lift） */
const OWN_HANDLED = '.modal, .lp-compose';
const mine = (el: HTMLElement | null): el is HTMLElement => !!el?.matches?.(TYPING) && !!el.closest(OWN) && !el.closest(OWN_HANDLED);

/** 还没执行的补量；手指、滚轮一动就全部取消（第八轮：点进框 0.3 秒后推页面，被拽回去一次） */
const pending: number[] = [];
let round = 0;
/** 这次聚焦以后用户自己滚过：键盘升起（keyboardDidShow）也不再拉回 */
let moved = false;
function schedule(el: HTMLElement, win: Window, delays: number[]): void {
	while (pending.length) win.clearTimeout(pending.pop());
	const id = ++round;
	win.requestAnimationFrame(() => { if (id === round) reveal(el, win); });
	for (const ms of delays) pending.push(win.setTimeout(() => { if (id === round) reveal(el, win); }, ms));
}

/**
 * 手机上「点了以后原地出现输入框」（新建待办、日程、期间，改标题、改时间，子任务，本周重点……）：
 * 框出现、键盘升起以后，把它滚到看得见的地方——在钉住的东西（吸顶的日期头和全天区、吸底的输入框）之外、键盘上面。
 * 第七轮复核：时间轴往下滚后新建日程、全天条多的那天添加待办，框都出现在看不见的地方。所有入口共用这一处
 * （main.ts 在文档上监听 focusin），以后新加的入口自动生效。
 */
export function revealFocused(e: FocusEvent): void {
	const el = e.target as HTMLElement | null;
	const win = el?.ownerDocument.defaultView;
	if (!mine(el) || !win) return;
	moved = false;
	// 框出现后先量一次（不等键盘），键盘升起后（iOS、安卓都在 300ms 上下）再量两次
	schedule(el, win, [400, 900]);
}

/** 键盘升起（宿主发 keyboardDidShow）时把正在输入的框再滚一次：键盘比 900ms 还晚的机器也照顾到；用户已经自己滚过就不管 */
export function revealActive(): void {
	const el = activeDocument.activeElement as HTMLElement | null;
	const win = el?.ownerDocument.defaultView;
	if (!moved && mine(el) && win) reveal(el, win);
}

/** 连续添加：回车存完一条，下一个框还是这一个、只是往下挪了，不会再触发聚焦——存完后再量两次（手指一动同样取消） */
export function revealAfterEnter(e: KeyboardEvent): void {
	const el = e.target as HTMLElement | null;
	const win = el?.ownerDocument.defaultView;
	if (e.key !== 'Enter' || e.isComposing || !mine(el) || !win) return;
	moved = false;
	schedule(el, win, [250, 600]);
}

/** 手指推页面、鼠标滚轮、触控板：取消还没执行的补量，这次聚焦里也不再拉回 */
export function stopReveal(): void {
	if (!pending.length && moved) return;
	moved = true;
	round++;
	while (pending.length) window.clearTimeout(pending.pop());
}

function reveal(el: HTMLElement, win: Window): void {
	if (!el.isConnected || el.ownerDocument.activeElement !== el) return;
	const sticky = (n: Element) => /sticky|fixed/.test(win.getComputedStyle(n).position);
	const scrolls = (n: HTMLElement) => /(auto|scroll)/.test(win.getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1;
	let stuck = false;
	let path: HTMLElement[] = [];
	for (let p = el.parentElement; p; p = p.parentElement) {
		if (!stuck && scrolls(p)) {
			const r = el.getBoundingClientRect(), box = p.getBoundingClientRect();
			let top = Math.max(box.top, safeTop(win) + GAP), bottom = Math.min(box.bottom, keyboardTop(win) - GAP);
			// 从框到这个滚动区之间每一层的兄弟里，钉住的（吸顶 / 吸底）、和框左右有重叠的，算遮挡
			for (const a of [el, ...path]) {
				for (const s of Array.from(a.parentElement?.children ?? [])) {
					if (s === a || !sticky(s)) continue;
					const q = s.getBoundingClientRect();
					if (q.height <= 0 || q.right <= r.left || q.left >= r.right) continue;
					if (win.getComputedStyle(s).bottom !== 'auto') bottom = Math.min(bottom, q.top);
					else top = Math.max(top, q.bottom);
				}
			}
			// 框比露出来的那一截还高：不动（第八轮：很高的多行框正看着末尾，一点进去被拉回开头）
			if (r.height > bottom - top) { path = []; if (sticky(p)) stuck = true; path.push(p); continue; }
			if (r.bottom > bottom - GAP / 2) p.scrollTop += r.bottom - bottom + GAP;
			else if (r.top < top) p.scrollTop -= top - r.top + GAP;
			path = [];
		}
		// 框在钉住的东西里面（比如钉在顶上的全天区）：外面的滚动区滚了它也不动，只能靠它自己里面滚
		if (sticky(p)) stuck = true;
		path.push(p);
	}
	// 贴纸浮层直接挂在屏幕上、外面没有能滚的：浮层下沿低于键盘上沿，就把浮层往上挪这一截，最高到状态栏下面（第九轮）
	const pop = el.closest<HTMLElement>('.lp-stk-pop');
	if (pop) {
		const r = pop.getBoundingClientRect(), over = r.bottom - (keyboardTop(win) - GAP);
		if (over > 0) pop.setCssStyles({ top: `${Math.round(Math.max(safeTop(win) + GAP, r.top - over))}px` });
	}
}
