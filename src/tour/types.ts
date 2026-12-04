export interface Rect { x: number; y: number; width: number; height: number }
export interface Size { width: number; height: number }
export type Side = 'left' | 'right' | 'top' | 'bottom';
export type TourDemo = 'none' | 'drag-span' | 'drag-schedule';
/** 手势演示里的字：只画在引导浮层上，不进笔记。 */
export interface TourDemoLabels {
	spanExample: string;
	untimedTask: string;
	timedBlock: string;
	draggedHint: string;
}
/** One bulleted block of short lines; heading names the area it is about. */
export interface TourGroup { heading?: string; items: string[] }
export interface PopoverPosition extends Rect { side: Side }

/** Coordinates are CSS pixels in targetDoc's viewport. stepIndex is zero based. */
export interface TourRenderState {
	phase: 'idle' | 'welcome' | 'step' | 'done';
	stepIndex: number;
	totalSteps: number;
	title: string;
	/** Optional single sentence; steps normally use groups instead. */
	body: string;
	groups: TourGroup[];
	/** 所有洞合起来的外框：气泡靠它定位，手势演示铺在它上面 */
	holeRect: Rect | null;
	/** 实际开的洞：一步里「动作」和「结果」不挨着时是两个 */
	holeRects: Rect[];
	/** SVG path; render with fill-rule="evenodd". */
	holePath: string;
	popoverPos: PopoverPosition | null;
	demo: TourDemo;
	demoLabels?: TourDemoLabels;
	/** 要点亮的落点：刚新增的那一条（侧栏和周视图各一处），或依次扫过的色段、年份格 */
	spots: Rect[];
	/** pulse 一起亮一圈再收；sweep 只亮 spotActive 那一个，轮流；still 不动，全部静静亮着 */
	spotMode: 'none' | 'pulse' | 'sweep' | 'still';
	spotActive: number;
	isMobile: boolean;
	targetDoc: Document;
	/** Hide the popover and disable navigation while a target settles. */
	transitioning: boolean;
}

export interface TourCallbacks {
	onStart: () => void;
	onDismiss: () => void;
	onNext: () => void;
	onPrev: () => void;
	onSkip: () => void;
	/** Last step -> done card; done card -> idle. */
	onDone: () => void;
	/** Report the actual rendered popover size; causes a frame-coalesced layout. */
	onPopoverResize: (size: Size) => void;
}

/** The renderer owns only DOM and animation; the runner owns all behavior. */
export interface TourRenderer {
	render: (state: TourRenderState) => void;
	destroy: () => void;
}
export type TourRendererFactory = (callbacks: TourCallbacks) => TourRenderer;
