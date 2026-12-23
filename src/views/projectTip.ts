// 项目圆点的气泡：鼠标停在圆点上，在圆点正上方浮出所属项目的名字；移开就收。
// 气泡挂在 body 上、按视口定位，所以不挤周围的字，也不会被格子的 overflow 裁掉。
// 没用引导的 placePopover：它上下都放不下居中的浮层时会改放到左右，盖住这一行自己的字；这里只上下翻、左右收进视口。
// 圆点上不放 aria-label、title：Obsidian 会给带 aria-label 的元素再出一层自己的提示，和这个气泡叠成两个。

export interface TipAnchor { left: number; top: number; right: number; bottom: number }
export interface TipSize { width: number; height: number }
export interface TipPlace { left: number; top: number; up: boolean; arrow: number }

/** 气泡放在圆点正上方、水平对中；只有上面放不下（圆点贴着视口顶）才翻到下面；左右收进视口留 margin。
 *  arrow 是尖角中心离气泡左边的距离：气泡被收进视口时，尖角仍指着圆点中心（至少离圆角 inset 远）。 */
export function placeTip(anchor: TipAnchor, size: TipSize, viewport: TipSize, gap = 4, margin = 4, inset = 8): TipPlace {
	const above = anchor.top - gap - size.height;
	const up = above >= margin;
	const center = (anchor.left + anchor.right) / 2;
	const left = Math.round(Math.max(margin, Math.min(viewport.width - margin - size.width, center - size.width / 2)));
	const top = up ? above : Math.max(margin, Math.min(viewport.height - margin - size.height, anchor.bottom + gap));
	const arrow = Math.max(Math.min(inset, size.width / 2), Math.min(size.width - inset, center - left));
	return { left, top: Math.round(top), up, arrow: Math.round(arrow) };
}

/** 气泡里只有项目名一行字；正文就在圆点旁边，不再重复。 */
export function tipElement(doc: Document, info: ProjectTipInfo): HTMLElement {
	const el = doc.body.createDiv();
	el.className = `lp-ptip ${info.tone}`;
	el.setAttribute('role', 'tooltip');
	const name = el.createSpan();
	name.className = 'lp-ptip-n';
	name.textContent = info.project;
	return el;
}

export interface ProjectTipInfo {
	/** 所属项目的名字 */
	project: string;
	/** 项目的分类色类名（lp-pc-*） */
	tone: string;
}

const SHOW_DELAY = 90;
const FADE = 130;
/** 气泡离圆点落点的距离：尖角跟着正文字号变大了，多留两像素，尖角不压到圆点上 */
const TIP_GAP = 6;

/** Svelte action：挂在项目圆点上。鼠标停住或键盘聚焦时出气泡，移开、按下、滚动、Esc 时收。触屏不出（点一下直接进项目）。 */
export function projectTip(node: HTMLElement, info: ProjectTipInfo) {
	let cur = info;
	let tip: HTMLElement | null = null;
	let observer: MutationObserver | undefined;
	let timer: number | null = null;
	const win = () => node.ownerDocument.defaultView ?? window;

	const clearTimer = () => { if (timer !== null) { win().clearTimeout(timer); timer = null; } };

	function update() {
		const el = tip;
		if (!el) return;
		if (!node.isConnected || !el.isConnected) { hide(); return; }
		const doc = el.ownerDocument;
		// 气泡在 body 上，拿不到圆点所在处的缩放倍数和配色，照圆点自己算出来的带过去：底色就是圆点那个颜色
		const cs = win().getComputedStyle(node);
		for (const v of ['--lp-k', '--font-ui-medium', '--lp-pc']) {
			el.setCssProps({ [v]: cs.getPropertyValue(v).trim() });
		}
		const place = placeTip(node.getBoundingClientRect(), { width: el.offsetWidth, height: el.offsetHeight },
			{ width: doc.documentElement.clientWidth, height: doc.documentElement.clientHeight }, TIP_GAP);
		el.setCssStyles({ left: `${place.left}px`, top: `${place.top}px` });
		el.setCssProps({ '--lp-ptip-ax': `${place.arrow}px` });
		el.classList.toggle('is-down', !place.up);
	}

	function show() {
		clearTimer();
		if (tip || !cur.project || !node.isConnected) return;
		const doc = node.ownerDocument;
		const el = tipElement(doc, cur);
		doc.body.appendChild(el);
		tip = el;
		node.classList.add('is-open');
		const view = win();
		observer = new view.MutationObserver(update);
		for (let parent: Element | null = node; parent; parent = parent.parentElement) {
			observer.observe(parent, { attributes: true, attributeFilter: ['class', 'style'], childList: true });
		}
		view.addEventListener('resize', update);
		update();
		win().requestAnimationFrame(() => el.classList.add('is-on'));
		doc.addEventListener('scroll', hide, true);
		doc.addEventListener('keydown', onKey, true);
	}

	function hide() {
		clearTimer();
		const el = tip;
		if (!el) return;
		tip = null;
		observer?.disconnect();
		observer = undefined;
		win().removeEventListener('resize', update);
		node.classList.remove('is-open');
		const doc = el.ownerDocument;
		doc.removeEventListener('scroll', hide, true);
		doc.removeEventListener('keydown', onKey, true);
		el.classList.remove('is-on');
		win().setTimeout(() => el.remove(), FADE);
	}

	// 所在的行自己带 title（日程行是整行原文）：鼠标在圆点上时先收起来，免得浏览器再出一个提示；离开就还回去
	let muted: [Element, string][] = [];
	function muteTitles() {
		if (muted.length) return;
		for (let p = node.parentElement; p; p = p.parentElement) {
			const v = p.getAttribute('title');
			if (v) { muted.push([p, v]); p.removeAttribute('title'); }
		}
	}
	function restoreTitles() {
		for (const [p, v] of muted) if (!p.hasAttribute('title')) p.setAttribute('title', v);
		muted = [];
	}

	function onKey(e: KeyboardEvent) { if (e.key === 'Escape') hide(); }
	function onEnter(e: PointerEvent) {
		if (e.pointerType === 'touch') return;
		muteTitles();
		clearTimer();
		timer = win().setTimeout(show, SHOW_DELAY);
	}

	function onLeave() { restoreTitles(); hide(); }

	node.addEventListener('pointerenter', onEnter);
	node.addEventListener('pointerleave', onLeave);
	node.addEventListener('pointerdown', hide);
	node.addEventListener('focus', show);
	node.addEventListener('blur', hide);

	return {
		update(next: ProjectTipInfo) {
			const previous = cur;
			cur = next;
			if (!cur.project) { onLeave(); return; }
			if (!tip) return;
			if (previous.tone !== cur.tone) {
				tip.classList.remove(previous.tone);
				tip.classList.add(cur.tone);
			}
			const name = tip.querySelector('.lp-ptip-n');
			if (name && name.textContent !== cur.project) name.textContent = cur.project;
			update();
		},
		destroy() {
			node.removeEventListener('pointerenter', onEnter);
			node.removeEventListener('pointerleave', onLeave);
			node.removeEventListener('pointerdown', hide);
			node.removeEventListener('focus', show);
			node.removeEventListener('blur', hide);
			restoreTitles();
			const el = tip;
			hide();
			el?.remove();
		},
	};
}
