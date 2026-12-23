import { avoidRects, clampRect, holePath, mergeHoles, paddedHole, placePopover, sameRect, unionRects } from './geometry';
import { landed, liveScript, livePress, STILL, SWEEP_MS, type LiveFrame } from './live';
import { mountTourRenderer } from './renderer';
import { stepCopy, TOUR_DONE, TOUR_STEPS, TOUR_VERSION, TOUR_WELCOME, type TourStep } from './steps';
import type { PopoverPosition, Rect, Size, TourCallbacks, TourGroup, TourRenderer, TourRendererFactory, TourRenderState } from './types';

/** 目标滚出遮挡后和遮挡物之间留的缝（px） */
const UNCOVER_GAP = 8;
const NO_SPOTS: Pick<TourRenderState, 'spots' | 'spotMode' | 'spotActive'> = { spots: [], spotMode: 'none', spotActive: -1 };

export interface TourClock {
	now: () => number;
	frame: (callback: () => void) => number;
	cancelFrame: (id: number) => void;
	timeout: (callback: () => void, ms: number) => number;
	cancelTimeout: (id: number) => void;
}
export interface TourHost {
	document: () => Document;
	isMobile: boolean;
	isTouch: (doc: Document) => boolean;
	clock: TourClock;
	translate: (key: string) => string;
	enter: (step: TourStep, current: () => boolean) => Promise<void>;
	find: (step: TourStep) => HTMLElement[];
	/** 另外照亮、但不参与气泡定位的块：侧栏那几步里周视图今天那格。没显示就返回空。 */
	extras: (step: TourStep) => HTMLElement[];
	/** 要点亮的落点：侧栏那几步是刚新增的那一条（侧栏、周视图各一处），色带和五年是依次扫过的几格。 */
	spots: (step: TourStep) => HTMLElement[];
	/** 侧栏那几步的演示走到这一拍：只换内存里的示例和输入框的样子，不写笔记。 */
	live: (step: TourStep, frame: LiveFrame) => void;
	/** 系统设了「减少动态效果」：不循环播放，直接摆出结果。 */
	reducedMotion: (doc: Document) => boolean;
	markSeen: (version: number) => Promise<void>;
	/** 示例沙盒：开着时视图读内存里的示例、任何写回都不执行；关掉即回到用户自己的笔记。 */
	sandbox: (on: boolean) => void;
	onLayout: (callback: () => void) => () => void;
	/** Restore only existing views; never open a new leaf during unload. */
	restore: () => void;
}

export class TourRunner {
	readonly callbacks: TourCallbacks;
	private renderer: TourRenderer;
	private generation = 0;
	private destroyed = false;
	private failures = 0;
	private targets: HTMLElement[] = [];
	private cleanups: (() => void)[] = [];
	private keyCleanup: (() => void) | null = null;
	private frameWaits = new Map<number, () => void>();
	private layoutFrame: number | null = null;
	private timers = new Set<number>();
	/** 侧栏那几步演示到哪一拍；null＝这一步没有或还没开始 */
	private liveFrame: LiveFrame | null = null;
	private still = false;
	private sweep = -1;
	private popoverKey = '';
	private sandboxed = false;
	private popoverSize: Size = { width: 320, height: 200 };
	private state: TourRenderState;

	constructor(private host: TourHost, renderer: TourRendererFactory = mountTourRenderer) {
		this.state = { phase: 'idle', stepIndex: -1, totalSteps: TOUR_STEPS.length, title: '', body: '', groups: [], holeRect: null, holeRects: [], holePath: '', popoverPos: null, demo: 'none', spots: [], spotMode: 'none', spotActive: -1, isMobile: host.isMobile, targetDoc: host.document(), transitioning: false };
		this.callbacks = {
			onStart: () => { void this.start(true); }, onDismiss: () => { void this.dismiss(); },
			onNext: () => { void this.next(); }, onPrev: () => { void this.prev(); },
			onSkip: () => this.stop(),
			onDone: () => { if (this.state.phase === 'step' && this.state.stepIndex === TOUR_STEPS.length - 1) this.finish(); else this.stop(); },
			onPopoverResize: (size) => {
				if (size.width > 0 && size.height > 0 && (size.width !== this.popoverSize.width || size.height !== this.popoverSize.height)) {
					this.popoverSize = { ...size }; this.requestLayout();
				}
			},
		};
		this.renderer = renderer(this.callbacks);
	}

	get renderState(): Readonly<TourRenderState> { return this.state; }

	showWelcome(): void {
		if (this.destroyed || this.state.phase !== 'idle') return;
		this.publish({ phase: 'welcome', targetDoc: this.host.document(), title: this.host.translate(TOUR_WELCOME.title), body: this.host.translate(TOUR_WELCOME.body), groups: [] });
		this.listenDocument(this.state.targetDoc);
	}

	async start(fromWelcome = false): Promise<void> {
		if (this.destroyed) return;
		const token = this.invalidate();
		if (fromWelcome || this.state.phase === 'welcome') {
			// Persist immediately on response, before any asynchronous view navigation.
			await this.host.markSeen(TOUR_VERSION);
			if (!this.current(token)) return;
		}
		this.failures = 0;
		this.sandbox(true);
		await this.go(0);
	}

	private async dismiss(): Promise<void> {
		if (this.state.phase !== 'welcome') { this.stop(); return; }
		const token = this.invalidate();
		await this.host.markSeen(TOUR_VERSION);
		if (this.current(token)) this.stop();
	}

	async next(): Promise<void> {
		if (this.state.phase !== 'step') return;
		if (this.state.stepIndex === TOUR_STEPS.length - 1) { this.finish(); return; }
		await this.go(this.state.stepIndex + 1);
	}
	async prev(): Promise<void> {
		if (this.state.phase === 'step' && this.state.stepIndex > 0) await this.go(this.state.stepIndex - 1);
	}

	stop(): void {
		const restore = this.state.phase === 'step';
		this.invalidate();
		this.sandbox(false);
		if (restore) this.host.restore();
		this.publish({ phase: 'idle', stepIndex: -1, title: '', body: '', groups: [], holeRect: null, holeRects: [], holePath: '', popoverPos: null, transitioning: false, demo: 'none', demoLabels: undefined, ...NO_SPOTS });
	}
	/** Plugin unload: release resources without navigating the workspace. */
	destroy(): void {
		this.invalidate(); this.sandbox(false); this.destroyed = true; this.renderer.destroy();
	}

	private finish(): void {
		this.invalidate(); this.sandbox(false); this.host.restore();
		const done = stepCopy(TOUR_DONE, this.host.isTouch(this.host.document()));
		this.publish({ phase: 'done', targetDoc: this.host.document(), title: this.host.translate(done.title), body: '', groups: this.groups(done.groups), holeRect: null, holeRects: [], holePath: '', popoverPos: null, demo: 'none', demoLabels: undefined, transitioning: false, ...NO_SPOTS });
		this.listenDocument(this.state.targetDoc);
	}

	/** 进出示例沙盒各只通知宿主一次；结束、跳过、卸载都从这里退出。 */
	private sandbox(on: boolean): void {
		if (this.sandboxed === on) return;
		this.sandboxed = on;
		this.host.sandbox(on);
	}
	private groups(groups: readonly TourGroup[]): TourGroup[] {
		return groups.map((group) => ({ ...(group.heading === undefined ? {} : { heading: this.host.translate(group.heading) }), items: group.items.map((item) => this.host.translate(item)) }));
	}
	private current(token: number): boolean { return !this.destroyed && token === this.generation; }
	private publish(patch: Partial<TourRenderState>): void {
		this.state = { ...this.state, ...patch };
		if (!this.destroyed) this.renderer.render(this.state);
	}
	private invalidate(): number {
		this.generation++;
		this.keyCleanup?.(); this.keyCleanup = null;
		for (const cleanup of this.cleanups.splice(0)) cleanup();
		for (const [id, resolve] of this.frameWaits) { this.host.clock.cancelFrame(id); resolve(); }
		this.frameWaits.clear();
		if (this.layoutFrame !== null) this.host.clock.cancelFrame(this.layoutFrame);
		this.layoutFrame = null; this.targets = [];
		// 演示的定时器跟着这一步走：换步、跳过、结束、卸载都从这里清掉
		for (const id of this.timers) this.host.clock.cancelTimeout(id);
		this.timers.clear(); this.liveFrame = null; this.still = false; this.sweep = -1; this.popoverKey = '';
		return this.generation;
	}
	private later(ms: number, run: () => void): void {
		const id = this.host.clock.timeout(() => { this.timers.delete(id); run(); }, ms);
		this.timers.add(id);
	}
	/** 这一拍换了示例或视图刚翻过来：下一帧重算一次，等界面排完再补一次。 */
	private settle(): void {
		this.requestLayout();
		this.later(180, () => this.requestLayout());
		this.later(480, () => this.requestLayout());
	}

	/** 到位之后开始这一步的动态演示。 */
	private play(step: TourStep): void {
		this.still = this.host.reducedMotion(this.state.targetDoc);
		if (step.compose) {
			if (this.still) { this.liveFrame = STILL; this.settle(); return; }
			const script = liveScript(Array.from(this.host.translate(step.compose.text)).length, livePress(step.compose) !== null);
			const show = (frame: LiveFrame) => {
				const staged = frame.stage !== this.liveFrame?.stage;
				this.liveFrame = frame;
				this.host.live(step, frame);
				if (staged) this.settle();
			};
			const round = () => {
				for (const cue of script.cues) { if (cue.at === 0) show(cue.frame); else this.later(cue.at, () => show(cue.frame)); }
				this.later(script.total, round);
			};
			round();
			return;
		}
		this.settle();
		if (this.still) return;
		// 色带、五年：一格一格轮流亮，转完一圈空一拍
		const tick = () => {
			const count = this.state.spots.length;
			if (count) { this.sweep = this.sweep + 1 >= count ? -1 : this.sweep + 1; this.publish({ spotActive: this.sweep }); }
			this.later(SWEEP_MS, tick);
		};
		this.later(SWEEP_MS / 2, tick);
	}

	private frame(): Promise<void> {
		return new Promise((resolve) => {
			const id = this.host.clock.frame(() => { this.frameWaits.delete(id); resolve(); });
			this.frameWaits.set(id, resolve);
		});
	}

	private async go(index: number): Promise<void> {
		const step = TOUR_STEPS[index];
		if (!step || this.destroyed) return;
		const token = this.invalidate();
		this.publish({ phase: 'step', stepIndex: index, holeRect: null, holeRects: [], holePath: holePath(this.viewport(), null), popoverPos: null, demo: 'none', demoLabels: undefined, transitioning: true, ...NO_SPOTS });
		this.listenDocument(this.state.targetDoc);
		const current = () => this.current(token);
		try {
			await this.host.enter(step, current);
			if (!current()) return;
			const started = this.host.clock.now();
			let targets: HTMLElement[] = [];
			while (current() && this.host.clock.now() - started <= 2000) {
				targets = this.host.find(step);
				if (targets.length && targets.every((el) => el.isConnected)) break;
				await this.frame();
			}
			if (!current()) return;
			if (!targets.length || !targets.every((el) => el.isConnected)) { await this.missing(index); return; }
			this.uncover(targets);
			let rect = await this.stable(targets, token) ?? this.visible(targets);
			if (!current()) return;
			if (!rect) { await this.missing(index); return; }
			const doc = targets[0]!.ownerDocument;
			const vp = this.viewport(doc);
			if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > vp.width || rect.y + rect.height > vp.height) {
				targets.forEach((el) => el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }));
				rect = await this.stable(targets, token) ?? this.visible(targets);
			}
			if (!current()) return;
			if (!rect) { await this.missing(index); return; }
			this.failures = 0; this.targets = targets;
			// Move keyboard capture and the renderer into the target's own window.
			this.publish({ targetDoc: doc, transitioning: false });
			this.listenDocument(doc); this.watchLayout(doc);
			this.layout();
			this.play(step);
		} catch (error) {
			if (current()) { console.error('LexDays tour:', error); await this.missing(index); }
		}
	}

	private async missing(index: number): Promise<void> {
		this.failures++;
		if (this.failures >= 2 || index === TOUR_STEPS.length - 1) this.finish();
		else await this.go(index + 1);
	}

	/** 目标还在动（机器忙、视图在排版）但已经看得见：照它现在的位置摆卡片，不悄悄跳过这一步（12-22 审查） */
	private visible(targets: HTMLElement[]): Rect | null {
		if (!targets.length || targets.some((el) => !el.isConnected)) return null;
		const rects = targets.map((el) => this.rect(el));
		return rects.every((r) => r.width > 0 && r.height > 0) ? unionRects(rects) : null;
	}

	private async stable(targets: HTMLElement[], token: number): Promise<Rect | null> {
		const start = this.host.clock.now();
		let previous: Rect[] = [], frames = 0;
		// 慢机器上排版要多等一会儿：等到 1.5 秒还在动，交给 visible() 照现状摆
		while (this.current(token) && this.host.clock.now() - start <= 1500) {
			await this.frame();
			if (!this.current(token) || targets.some((el) => !el.isConnected)) return null;
			const rects = targets.map((el) => this.rect(el));
			const visible = rects.every((r) => r.width > 0 && r.height > 0);
			frames = visible ? (previous.length === rects.length && rects.every((r, i) => sameRect(r, previous[i]!)) ? frames + 1 : 1) : 0;
			if (frames >= 3) return unionRects(rects);
			previous = rects;
		}
		return null;
	}
	/**
	 * 目标被同一滚动区里吸底 / 吸顶的东西压住（今天侧栏底部的输入框）：先在滚动区里把目标滚出来再画框。
	 * 12-23 复核：360×780 上引导第 1 步新记的那条被输入框压住一半，第 3 步的今日总结完全看不见。
	 */
	private uncover(targets: HTMLElement[]): void {
		const win = targets[0]?.ownerDocument.defaultView;
		if (!win) return;
		const sticky = (el: Element) => /sticky|fixed/.test(win.getComputedStyle(el).position);
		for (const el of targets) {
			if (sticky(el)) continue;
			for (let p = el.parentElement; p; p = p.parentElement) {
				if (!/(auto|scroll)/.test(win.getComputedStyle(p).overflowY) || p.scrollHeight <= p.clientHeight + 1) continue;
				const covers = Array.from(p.querySelectorAll<HTMLElement>(':scope > *, :scope > * > *')).filter((c) => !c.contains(el) && !el.contains(c) && sticky(c));
				for (const c of covers) {
					const r = el.getBoundingClientRect(), q = c.getBoundingClientRect();
					if (q.top >= r.bottom || q.bottom <= r.top || q.height <= 0) continue;
					// 吸底的（样式里定了 bottom）压在下面：往下滚到目标底边在它上沿以上；吸顶的反过来。
					// 按样式判断，不按位置：目标整个被盖住时遮挡物的上沿反而在目标上面
					if (win.getComputedStyle(c).bottom !== 'auto') p.scrollTop += Math.ceil(r.bottom - q.top) + UNCOVER_GAP;
					else p.scrollTop -= Math.ceil(q.bottom - r.top) + UNCOVER_GAP;
				}
				break;
			}
		}
	}
	/** 目标在能滚的区域里时只框看得见的那部分（复审 8：手机时间轴的钟点区比屏幕还长，高亮从顶拉到底，盖过标题和按钮） */
	private rect(el: HTMLElement): Rect {
		const r = el.getBoundingClientRect();
		let x1 = r.left, y1 = r.top, x2 = r.left + r.width, y2 = r.top + r.height;
		const win = el.ownerDocument?.defaultView;
		for (let p = el.parentElement; p && win?.getComputedStyle; p = p.parentElement) {
			const s = win.getComputedStyle(p);
			if (!/(auto|scroll)/.test(`${s.overflowX} ${s.overflowY}`)) continue;
			const q = p.getBoundingClientRect();
			x1 = Math.max(x1, q.left); y1 = Math.max(y1, q.top); x2 = Math.min(x2, q.left + q.width); y2 = Math.min(y2, q.top + q.height);
		}
		if (x2 - x1 <= 0 || y2 - y1 <= 0) return { x: r.left, y: r.top, width: r.width, height: r.height };
		return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
	}
	private viewport(doc = this.state.targetDoc): Size {
		return { width: doc.defaultView?.innerWidth ?? doc.documentElement?.clientWidth ?? 0, height: doc.defaultView?.innerHeight ?? doc.documentElement?.clientHeight ?? 0 };
	}
	private requestLayout(): void {
		if (this.state.phase !== 'step' || this.state.transitioning || this.layoutFrame !== null) return;
		this.layoutFrame = this.host.clock.frame(() => { this.layoutFrame = null; this.layout(); });
	}
	private layout(): void {
		const step = TOUR_STEPS[this.state.stepIndex];
		if (this.state.phase !== 'step' || !step || !this.targets.length) return;
		if (this.targets.some((el) => !el.isConnected)) {
			// 演示里列表从空到有，结果那一块会换一个元素：先原地重找，找不到才重进这一步
			const again = this.host.find(step);
			if (!again.length || again.some((el) => !el.isConnected)) { void this.go(this.state.stepIndex); return; }
			this.targets = again;
		}
		// 演示里结果列表变长，目标可能又被输入框压住：每次重排先滚出来
		this.uncover(this.targets);
		const doc = this.state.targetDoc;
		const shown = (el: HTMLElement) => el.isConnected && el.ownerDocument === doc;
		const sized = (r: Rect) => r.width > 0 && r.height > 0;
		const rects = this.targets.map((el) => this.rect(el));
		const rect = unionRects(rects)!;
		const viewport = this.viewport();
		const extras = this.host.extras(step).filter(shown).map((el) => this.rect(el)).filter(sized).map((r) => paddedHole(r, viewport));
		// 「动作」和「结果」是两块时各开一个洞；同一块的几个目标（这周前三天）合成一个。
		const holes = mergeHoles([...(step.also ? rects.map((r) => paddedHole(r, viewport)) : [paddedHole(rect, viewport)]), ...extras]);
		const lit = !step.compose || landed(this.liveFrame);
		const spots = lit ? this.host.spots(step).filter(shown).map((el) => this.rect(el)).filter(sized).map((r) => paddedHole(r, viewport, 3)) : [];
		const spotMode = !spots.length ? 'none' : this.still ? 'still' : step.compose ? 'pulse' : 'sweep';
		const hole = unionRects(holes) ?? paddedHole(rect, viewport);
		const touch = this.host.isTouch(this.state.targetDoc);
		const copy = stepCopy(step, touch);
		// Resolve the theme's radius in the target window; no global document access.
		const radius = parseFloat(this.state.targetDoc.defaultView?.getComputedStyle(this.targets[0]!).getPropertyValue('--radius-m') ?? '') || 6;
		// 演示里的字和示例数据是同一套说法：拖的那条待办就是示例里今天那条。
		const demoLabels = step.demo === 'none' ? undefined : {
			spanExample: this.host.translate('杭州出差'),
			untimedTask: this.host.translate('整理本周计划'),
			timedBlock: this.host.translate('14:00 写方案'),
			draggedHint: this.host.translate('拖进钟点区，变成带时间的待办'),
		};
		// 演示循环里列表一长一短，气泡不跟着上下跳：窗口、气泡大小和目标的左右位置没变就留在原位
		const key = `${this.state.stepIndex}:${viewport.width}x${viewport.height}:${this.popoverSize.width}x${this.popoverSize.height}:${Math.round(rect.x)}+${Math.round(rect.width)}`;
		let popoverPos: PopoverPosition | null = step.compose && key === this.popoverKey ? this.state.popoverPos : null;
		if (!popoverPos) {
			popoverPos = placePopover(clampRect(rect, viewport), this.popoverSize, viewport, step.preferred, this.host.isMobile);
			if (!this.host.isMobile) popoverPos = avoidRects(popoverPos, extras, viewport);
		}
		this.popoverKey = key;
		this.publish({ title: this.host.translate(copy.title), body: '', groups: this.groups(copy.groups), holeRect: hole, holeRects: holes, holePath: holePath(viewport, holes, radius), popoverPos, demo: touch ? 'none' : step.demo, demoLabels, spots, spotMode, spotActive: spotMode === 'sweep' ? this.sweep : -1 });
	}

	private listenDocument(doc: Document): void {
		this.keyCleanup?.(); this.keyCleanup = null;
		const win = doc.defaultView;
		if (!win) return;
		const key = (e: KeyboardEvent) => {
			const target = e.target as HTMLElement | null;
			const focused = doc.activeElement as HTMLElement | null;
			const editing = (el: HTMLElement | null) => !!el && (el.isContentEditable || !!el.closest?.('input, textarea, [contenteditable]:not([contenteditable="false"])'));
			if (e.isComposing || editing(target) || editing(focused) || doc.querySelector('.modal-container')) return;
			let act: (() => void) | undefined;
			if (e.key === 'Escape') act = this.state.phase === 'welcome' ? this.callbacks.onDismiss : this.callbacks.onSkip;
			else if (this.state.phase === 'step') {
				if (e.key === 'ArrowRight' || e.key === 'Enter') act = this.callbacks.onNext;
				else if (e.key === 'ArrowLeft') act = this.callbacks.onPrev;
			} else if (this.state.phase === 'done' && e.key === 'Enter') act = this.callbacks.onDone;
			if (act) { e.preventDefault(); e.stopPropagation(); act(); }
		};
		// Window capture precedes the timeline's window bubble listener.
		win.addEventListener('keydown', key, { capture: true });
		this.keyCleanup = () => win.removeEventListener('keydown', key, { capture: true });
	}
	private watchLayout(doc: Document): void {
		const win = doc.defaultView;
		if (!win) return;
		const update = () => this.requestLayout();
		win.addEventListener('resize', update);
		doc.addEventListener('scroll', update, { capture: true });
		this.cleanups.push(() => win.removeEventListener('resize', update), () => doc.removeEventListener('scroll', update, { capture: true }), this.host.onLayout(update));
		const Resize = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
		if (Resize) {
			const observer = new Resize(update);
			observer.observe(doc.body); this.targets.forEach((el) => observer.observe(el));
			this.cleanups.push(() => observer.disconnect());
		}
	}
}
