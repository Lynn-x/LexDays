import { distanceField, type AlphaImage } from './stickerMask';
export interface TextPoint { char: string; x: number; y: number; rotateDeg: number }
export interface ContourTextResult {
	positions: TextPoint[]; fontScale: number; truncated: boolean; fullText: string;
	/** Cursive strokes can connect inside one word. Keep the whole run on the actual contour. */
	script?: { path: string; center: number; text: string };
}
interface Point { x: number; y: number }
interface Glyph { char: string; width: number; gap: number }

/** Marching squares at alpha=.5, retaining the largest closed exterior ring. */
export function largestContour(image: AlphaImage): Point[] {
	const segments: [Point, Point][] = [];
	const at = (x: number, y: number) => x < 0 || y < 0 || x >= image.width || y >= image.height ? 0 : image.alpha[y * image.width + x]!;
	for (let y = -1; y < image.height; y++) for (let x = -1; x < image.width; x++) {
		const corners = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)];
		const points = [{ x, y }, { x: x + 1, y }, { x: x + 1, y: y + 1 }, { x, y: y + 1 }], edges: Point[] = [];
		for (let e = 0; e < 4; e++) {
			const n = (e + 1) % 4, a = corners[e]!, b = corners[n]!;
			if ((a >= .5) !== (b >= .5)) { const f = (.5 - a) / (b - a); edges.push({ x: points[e]!.x + (points[n]!.x - points[e]!.x) * f, y: points[e]!.y + (points[n]!.y - points[e]!.y) * f }); }
		}
		if (edges.length === 2) segments.push([edges[0]!, edges[1]!]);
		else if (edges.length === 4) { segments.push([edges[0]!, edges[1]!], [edges[2]!, edges[3]!]); }
	}
	const key = (p: Point) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`, links = new Map<string, number[]>();
	segments.forEach((s, i) => s.forEach((p) => links.set(key(p), [...(links.get(key(p)) ?? []), i])));
	const used = new Set<number>(); let largest: Point[] = [], bestArea = 0;
	for (let i = 0; i < segments.length; i++) {
		if (used.has(i)) continue;
		const ring = [segments[i]![0]]; let next = i;
		while (!used.has(next)) {
			used.add(next); const s = segments[next]!, p = key(s[0]) === key(ring[ring.length - 1]!) ? s[1] : s[0]; ring.push(p);
			const candidates = links.get(key(p)) ?? [], other = candidates.find((n) => !used.has(n)); if (other === undefined) break; next = other;
		}
		const area = Math.abs(ring.reduce((sum, p, j) => { const q = ring[(j + 1) % ring.length]!; return sum + p.x * q.y - q.x * p.y; }, 0));
		if (area > bestArea) { bestArea = area; largest = ring; }
	}
	return largest;
}
// Rendered masks are immutable. A text or slider change only changes placement, not the contour.
const arcs = new WeakMap<AlphaImage, Map<number, Point[]>>();
function textArc(image: AlphaImage, em: number): Point[] {
	const saved = arcs.get(image) ?? new Map<number, Point[]>();
	const hit = saved.get(em);
	if (hit) return hit;
	const pad = Math.ceil(em * 2.5), w = image.width + pad * 2, h = image.height + pad * 2, radius = em * 1.5;
	const padded: AlphaImage = { width: w, height: h, alpha: new Float32Array(w * h) };
	for (let y = 0; y < image.height; y++) padded.alpha.set(image.alpha.subarray(y * image.width, (y + 1) * image.width), (y + pad) * w + pad);
	const dilated = distanceField(padded).distance;
	for (let i = 0; i < dilated.length; i++) padded.alpha[i] = dilated[i]! <= radius ? 1 : 0;
	const eroded = distanceField(padded, false).distance;
	for (let i = 0; i < eroded.length; i++) padded.alpha[i] = eroded[i]! > radius ? 1 : 0;
	const outer = distanceField(padded).distance;
	for (let i = 0; i < outer.length; i++) padded.alpha[i] = outer[i]! <= em * .6 ? 1 : 0;
	const ring = largestContour(padded).map((p) => ({ x: p.x - pad, y: p.y - pad }));
	if (ring.length < 4) return [];
	const smoothing = Math.max(1, Math.round(em / 2));
	const smooth = ring.map((_, i) => {
		let x = 0, y = 0;
		for (let d = -smoothing; d <= smoothing; d++) { const p = ring[(i + d + ring.length) % ring.length]!; x += p.x; y += p.y; }
		return { x: x / (smoothing * 2 + 1), y: y / (smoothing * 2 + 1) };
	});
	let top = 0; for (let i = 1; i < smooth.length; i++) if (smooth[i]!.y < smooth[top]!.y) top = i;
	const walk = (direction: number) => {
		const out = [smooth[top]!];
		for (let n = 1; n < smooth.length / 2; n++) {
			const p = smooth[(top + direction * n + smooth.length) % smooth.length]!, prev = out[Math.max(0, out.length - 4)]!;
			if (Math.abs(p.y - prev.y) > Math.abs(p.x - prev.x) * Math.sqrt(3) && n > 4) break;
			out.push(p);
		}
		return out;
	};
	const a = walk(1), b = walk(-1);
	const arc = [...a.reverse(), ...b.slice(1)];
	if (arc[0]!.x > arc[arc.length - 1]!.x) arc.reverse();
	saved.set(em, arc);
	arcs.set(image, saved);
	return arc;
}
function rotatedBox(p: TextPoint, width: number, height: number): Point[] {
	const a = p.rotateDeg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
	return [[-width / 2, -height], [width / 2, -height], [width / 2, 0], [-width / 2, 0]].map(([x, y]) => ({ x: p.x + x! * c - y! * s, y: p.y + x! * s + y! * c }));
}
function overlaps(a: Point[], b: Point[]): boolean {
	for (const polygon of [a, b]) for (let i = 0; i < polygon.length; i++) {
		const p = polygon[i]!, q = polygon[(i + 1) % polygon.length]!, axis = { x: p.y - q.y, y: q.x - p.x };
		const pa = a.map((v) => v.x * axis.x + v.y * axis.y), pb = b.map((v) => v.x * axis.x + v.y * axis.y);
		if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
	}
	return true;
}
/** A chord on a bend needs more room than its nominal advance. Move the whole run inward before dropping text. */
function fitOffset(offset: number, place: (at: number) => TextPoint[] | null) {
	const exact = place(offset);
	if (exact || !offset) return exact;
	let outside = offset;
	for (let step = .02; ; step *= 3) {
		let inside = Math.sign(offset) * Math.max(0, Math.abs(offset) - step);
		let best = place(inside);
		if (best) {
			while (Math.abs(outside - inside) > .001) {
				const mid = (outside + inside) / 2;
				const candidate = place(mid);
				if (candidate) { inside = mid; best = candidate; }
				else outside = mid;
			}
			return best;
		}
		if (!inside) return null;
		outside = inside;
	}
}

export function contourText(image: AlphaImage, fullText: string, options: { fontSize: number; measureText: (text: string, size: number) => number; offset?: number }): ContourTextResult {
	const tokens = fullText.trim().match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|\s+|[^\s]/gu) ?? [];
	if (!tokens.length) return { positions: [], fontScale: 1, truncated: false, fullText };
	for (const scale of [1, .85, .7]) {
		const em = options.fontSize * scale, arc = textArc(image, em);
		if (arc.length < 2) continue;
		const lengths = [0];
		for (let i = 1; i < arc.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(arc[i]!.x - arc[i - 1]!.x, arc[i]!.y - arc[i - 1]!.y));
		const total = lengths[lengths.length - 1]!;
		const pointAt = (s: number): Point => {
			s = Math.max(0, Math.min(total, s)); let i = lengths.findIndex((n) => n >= s); if (i <= 0) return arc[0]!;
			const f = (s - lengths[i - 1]!) / Math.max(1e-6, lengths[i]! - lengths[i - 1]!);
			return { x: arc[i - 1]!.x + (arc[i]!.x - arc[i - 1]!.x) * f, y: arc[i - 1]!.y + (arc[i]!.y - arc[i - 1]!.y) * f };
		};
		const offset = Math.max(-.5, Math.min(.5, options.offset ?? 0));
		const selected = [...tokens]; let truncated = false;
		const measure = () => {
			const glyphs: Glyph[] = [];
			let width = 0;
			for (const token of selected) {
				let previous = 0, prefix = '';
				for (const char of token) {
					prefix += char;
					const next = options.measureText(prefix, em);
					const gap = /\p{Script=Han}/u.test(char) ? em * .15 : 0;
					glyphs.push({ char, width: next - previous, gap });
					width += next - previous + gap;
					if (width > total) return glyphs;
					previous = next;
				}
			}
			return glyphs;
		};
		const place = (glyphs: Glyph[], at: number): TextPoint[] | null => {
			let result: TextPoint[] = [];
			for (let round = 0; round <= 2; round++) {
				const spacing = round * em * .1, width = glyphs.reduce((n, g) => n + g.width + g.gap + spacing, 0);
				if (width > total) return null;
				let cursor = (.5 + at) * (total - width);
				result = []; let collision = false;
				let lastCenter: Point | undefined, lastHalf = 0, lastGap = 0, lastDistance = 0;
				for (const glyph of glyphs) {
					const half = glyph.width / 2;
					let centerDistance = cursor + half;
					if (lastCenter) {
						const chord = lastHalf + half + lastGap + spacing;
						let lo = lastDistance, hi = total;
						for (let j = 0; j < 24; j++) { const mid = (lo + hi) / 2, p = pointAt(mid); if (Math.hypot(p.x - lastCenter.x, p.y - lastCenter.y) < chord) lo = mid; else hi = mid; }
						centerDistance = hi;
						const next = pointAt(centerDistance);
						// A binary search at the endpoint is not proof the chord fits.
						if (hi <= lastDistance || Math.hypot(next.x - lastCenter.x, next.y - lastCenter.y) < chord - 1e-6) return null;
					}
					// Never let pointAt clamp a glyph's center or either edge to the arc end.
					if (centerDistance - half < 0 || centerDistance + half > total) return null;
					const center = pointAt(centerDistance), before = pointAt(centerDistance - half), after = pointAt(centerDistance + half);
					lastCenter = center; lastHalf = half; lastGap = glyph.gap; lastDistance = centerDistance;
					const angle = Math.atan2(after.y - before.y, after.x - before.x), p: TextPoint = { char: glyph.char, ...center, rotateDeg: Math.max(-60, Math.min(60, angle * 180 / Math.PI)) };
					for (let push = 0; push < 12; push++) {
						const box = rotatedBox(p, glyph.width, em); let hit = false;
						for (let y = Math.floor(Math.min(...box.map((v) => v.y))); y <= Math.ceil(Math.max(...box.map((v) => v.y))) && !hit; y++) for (let x = Math.floor(Math.min(...box.map((v) => v.x))); x <= Math.ceil(Math.max(...box.map((v) => v.x))); x++) {
							if (x >= 0 && y >= 0 && x < image.width && y < image.height && image.alpha[y * image.width + x]! >= .5 && overlaps(box, [{ x, y }, { x: x + 1, y }, { x: x + 1, y: y + 1 }, { x, y: y + 1 }])) { hit = true; break; }
						}
						if (!hit) break;
						p.x += Math.sin(angle) * em * .2; p.y -= Math.cos(angle) * em * .2;
					}
					const prev = result[result.length - 1];
					if (prev && overlaps(rotatedBox(prev, glyphs[result.length - 1]!.width, em), rotatedBox(p, glyph.width, em))) collision = true;
					if (result.some((other) => Math.hypot(other.x - p.x, other.y - p.y) < em * .3)) collision = true;
					result.push(p); cursor += glyph.width + glyph.gap + spacing;
				}
				if (!collision) return result;
			}
			return null;
		};
		while (selected.length) {
			const glyphs = measure();
			const positions = glyphs.reduce((sum, g) => sum + g.width + g.gap, 0) <= total
				? fitOffset(offset, at => place(glyphs, at)) : null;
			if (positions) return { positions, fontScale: scale, truncated, fullText };
			// Per-glyph boxes reject narrow joined letters even when the shaped word fits.
			if ((!truncated || tokens.length === 1) && /^[\x20-\x7e]+$/.test(fullText)) {
				const text = selected.join('');
				const width = options.measureText(text, em);
				if (width > 0 && width <= total - em * .2) {
					const center = total / 2 + offset * (total - width - em * .2);
					const path = 'M' + arc.map(p => p.x.toFixed(2) + ' ' + p.y.toFixed(2)).join('L');
					return { positions: [], script: { path, center, text }, fontScale: scale, truncated, fullText };
				}
			}
			if (scale !== .7 || selected.length === 1 && selected[0] === '…') break;
			// Retry real placement after each whole English word / Chinese character.
			truncated = true;
			if (selected[selected.length - 1] === '…') selected.pop();
			// A single oversized word has no word boundary to fall back to.
			if (tokens.length === 1 && /^[a-z0-9]/i.test(selected[0]!) && selected[0]!.length > 1) {
				selected[0] = selected[0]!.slice(0, Math.min(selected[0]!.length, glyphs.length) - 1);
			} else selected.pop();
			while (selected.length && !selected[selected.length - 1]!.trim()) selected.pop();
			selected.push('…');
		}
	}
	return { positions: [], fontScale: .7, truncated: true, fullText };
}
