import type { PopoverPosition, Rect, Side, Size } from './types';

export function unionRects(rects: readonly Rect[]): Rect | null {
	if (!rects.length) return null;
	const x = Math.min(...rects.map((r) => r.x));
	const y = Math.min(...rects.map((r) => r.y));
	return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) - x, height: Math.max(...rects.map((r) => r.y + r.height)) - y };
}

/** Clip a highlight to the visible viewport, rather than moving its target. */
export function clampRect(rect: Rect, viewport: Size, margin = 8): Rect {
	const mx = Math.min(margin, viewport.width / 2), my = Math.min(margin, viewport.height / 2);
	const x = Math.max(mx, Math.min(viewport.width - mx, rect.x));
	const y = Math.max(my, Math.min(viewport.height - my, rect.y));
	return { x, y, width: Math.max(0, Math.min(viewport.width - mx, rect.x + rect.width) - x), height: Math.max(0, Math.min(viewport.height - my, rect.y + rect.height) - y) };
}

export function paddedHole(rect: Rect, viewport: Size, padding = 6): Rect {
	return clampRect({ x: rect.x - padding, y: rect.y - padding, width: rect.width + 2 * padding, height: rect.height + 2 * padding }, viewport);
}

/** Outer rectangle followed by a rounded hole, for SVG's evenodd fill rule. */
export function holePath(viewport: Size, hole: Rect | readonly Rect[] | null, radius = 6): string {
	const outer = `M0 0H${viewport.width}V${viewport.height}H0Z`;
	const holes = (hole ? ('x' in hole ? [hole] : hole) : []).filter((h) => h.width > 0 && h.height > 0);
	return [outer, ...holes.map(({ x, y, width: w, height: h }) => {
		const r = Math.max(0, Math.min(radius, w / 2, h / 2));
		return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
	})].join(' ');
}

/** 挨着或叠着的洞并成一个：evenodd 下两个洞重叠的那块会变回暗的。 */
export function mergeHoles(rects: readonly Rect[], gap = 8): Rect[] {
	const out = rects.filter((r) => r.width > 0 && r.height > 0).map((r) => ({ ...r }));
	const near = (a: Rect, b: Rect) => a.x <= b.x + b.width + gap && b.x <= a.x + a.width + gap && a.y <= b.y + b.height + gap && b.y <= a.y + a.height + gap;
	for (let i = 0; i < out.length; i++) {
		for (let j = i + 1; j < out.length; j++) {
			if (!near(out[i]!, out[j]!)) continue;
			out[i] = unionRects([out[i]!, out[j]!])!;
			out.splice(j, 1);
			j = i;
		}
	}
	return out;
}

export function placePopover(target: Rect, size: Size, viewport: Size, preferred: Side, mobile = false, gap = 12, margin = 8): PopoverPosition {
	const width = Math.min(size.width, Math.max(0, viewport.width - 2 * margin));
	const height = Math.min(size.height, Math.max(0, viewport.height - 2 * margin));
	const opposite: Record<Side, Side> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
	const candidates = [preferred, opposite[preferred], ...(['bottom', 'top', 'right', 'left'] as Side[]).filter((s) => s !== preferred && s !== opposite[preferred])];
	const at = (side: Side): PopoverPosition => ({
		side, width, height,
		x: side === 'left' ? target.x - width - gap : side === 'right' ? target.x + target.width + gap : target.x + (target.width - width) / 2,
		y: side === 'top' ? target.y - height - gap : side === 'bottom' ? target.y + target.height + gap : target.y + (target.height - height) / 2,
	});
	const fits = (p: Rect) => p.x >= margin && p.y >= margin && p.x + width <= viewport.width - margin && p.y + height <= viewport.height - margin;
	const pos = mobile ? { ...at(target.y + target.height / 2 > viewport.height / 2 ? 'top' : 'bottom'), x: margin, width: Math.max(0, viewport.width - 2 * margin), y: target.y + target.height / 2 > viewport.height / 2 ? margin : viewport.height - height - margin }
		: candidates.map(at).find(fits) ?? at(preferred);
	return { ...pos, x: Math.max(margin, Math.min(viewport.width - margin - pos.width, pos.x)), y: Math.max(margin, Math.min(viewport.height - margin - height, pos.y)) };
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** 气泡压住了另一块要给人看的地方（周视图今天那格）时，上下挪开；两边都放不下就不动。 */
export function avoidRects(pos: PopoverPosition, obstacles: readonly Rect[], viewport: Size, gap = 12, margin = 8): PopoverPosition {
	const hit = obstacles.find((o) => overlaps(pos, o));
	if (!hit) return pos;
	const fits = (y: number) => y >= margin && y + pos.height <= viewport.height - margin && !obstacles.some((o) => overlaps({ ...pos, y }, o));
	const y = [hit.y - pos.height - gap, hit.y + hit.height + gap].sort((a, b) => Math.abs(a - pos.y) - Math.abs(b - pos.y)).find(fits);
	return y === undefined ? pos : { ...pos, y };
}

export function sameRect(a: Rect, b: Rect, tolerance = 0.5): boolean {
	return (['x', 'y', 'width', 'height'] as const).every((key) => Math.abs(a[key] - b[key]) <= tolerance);
}
