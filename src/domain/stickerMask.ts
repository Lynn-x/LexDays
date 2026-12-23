export interface AlphaImage { width: number; height: number; alpha: Float32Array }
export interface RgbaImage { width: number; height: number; data: Uint8ClampedArray }
/** 8-connected subject islands and 4-connected holes share a bounded flood-fill queue. */
function filterRegions(mask: AlphaImage, foreground: boolean, minArea: number) {
	const { width: w, height: h, alpha } = mask;
	const seen = new Uint8Array(w * h), pixels = new Int32Array(w * h);
	for (let start = 0; start < alpha.length; start++) {
		if (seen[start] || (alpha[start]! >= .5) !== foreground) continue;
		pixels[0] = start; seen[start] = 1;
		let count = 1, exterior = false;
		for (let q = 0; q < count; q++) {
			const i = pixels[q]!, x = i % w, y = Math.floor(i / w);
			if (!x || !y || x === w - 1 || y === h - 1) exterior = true;
			for (let dy = y ? -1 : 0; dy <= (y < h - 1 ? 1 : 0); dy++) {
				const side = !dy || foreground;
				for (let dx = x && side ? -1 : 0; dx <= (x < w - 1 && side ? 1 : 0); dx++) {
					const j = i + dy * w + dx;
					if (seen[j] || (alpha[j]! >= .5) !== foreground) continue;
					seen[j] = 1; pixels[count++] = j;
				}
			}
		}
		if (count < minArea && (foreground || !exterior)) {
			for (let i = 0; i < count; i++) alpha[pixels[i]!] = foreground ? 0 : 1;
		}
	}
}
/** Exact squared Euclidean distance transform, separable lower envelopes, O(w*h). */
export function distanceField(mask: AlphaImage, foreground = true, threshold = .5): { distance: Float32Array; nearest: Int32Array } {
	const { width: w, height: h, alpha } = mask, size = w * h;
	const distance = new Float32Array(size), nearest = new Int32Array(size);
	// First pass needs only the nearest seed above/below. Reuse one row's envelope buffers.
	const vertical = new Int32Array(size), v = new Int32Array(w), z = new Float64Array(w + 1), f = new Float64Array(w);
	for (let x = 0; x < w; x++) {
		let last = -2 * h;
		for (let y = 0; y < h; y++) {
			const i = y * w + x;
			if ((alpha[i]! >= threshold) === foreground) last = y;
			vertical[i] = last;
		}
		last = 3 * h;
		for (let y = h - 1; y >= 0; y--) {
			const i = y * w + x;
			if (vertical[i] === y) last = y;
			if (last - y < y - vertical[i]!) vertical[i] = last;
		}
	}
	for (let y = 0; y < h; y++) {
		const start = y * w;
		let k = -1;
		for (let q = 0; q < w; q++) {
			const owner = vertical[start + q]!;
			if (owner < 0 || owner >= h) continue;
			f[q] = (owner - y) ** 2;
			let cross = -Infinity;
			while (k >= 0) {
				const prev = v[k]!;
				cross = (f[q]! + q * q - f[prev]! - prev * prev) / (2 * (q - prev));
				if (cross > z[k]!) break;
				k--;
			}
			k++; v[k] = q; z[k] = k ? cross : -Infinity; z[k + 1] = Infinity;
		}
		if (k < 0) { distance.fill(1e6, start, start + w); continue; }
		k = 0;
		for (let x = 0; x < w; x++) {
			while (z[k + 1]! < x) k++;
			const q = v[k]!;
			distance[start + x] = Math.sqrt((x - q) ** 2 + f[q]!);
			nearest[start + x] = vertical[start + q]! * w + q;
		}
	}
	return { distance, nearest };
}
export function sampleAlpha(image: AlphaImage, x: number, y: number): number {
	const x0 = Math.max(0, Math.min(image.width - 1, Math.floor(x))), y0 = Math.max(0, Math.min(image.height - 1, Math.floor(y)));
	const x1 = Math.min(image.width - 1, x0 + 1), y1 = Math.min(image.height - 1, y0 + 1);
	const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
	const a = image.alpha[y0 * image.width + x0]! * (1 - fx) + image.alpha[y0 * image.width + x1]! * fx;
	const b = image.alpha[y1 * image.width + x0]! * (1 - fx) + image.alpha[y1 * image.width + x1]! * fx;
	return a * (1 - fy) + b * fy;
}
export function resizeAlpha(image: AlphaImage, width: number, height: number): AlphaImage {
	const alpha = new Float32Array(width * height);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) alpha[y * width + x] = sampleAlpha(image, (x + .5) * image.width / width - .5, (y + .5) * image.height / height - .5);
	return { width, height, alpha };
}
export function maskBounds(mask: AlphaImage, threshold = .01): { x: number; y: number; width: number; height: number } | null {
	let left = mask.width, right = -1, top = mask.height, bottom = -1;
	for (let y = 0; y < mask.height; y++) for (let x = 0; x < mask.width; x++) if (mask.alpha[y * mask.width + x]! > threshold) {
		left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
	}
	return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
export function roundedMask(width: number, height: number): AlphaImage {
	const alpha = new Float32Array(width * height), r = Math.min(width, height) * .04;
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const dx = Math.max(r - x - .5, x + .5 - (width - r), 0), dy = Math.max(r - y - .5, y + .5 - (height - r), 0);
		alpha[y * width + x] = Math.max(0, Math.min(1, r - Math.hypot(dx, dy) + .5));
	}
	return { width, height, alpha };
}
/** Manual mask is final alpha, so erasing and restoring survive subsequent styles. */
export function applyManualMask(base: AlphaImage, manual?: AlphaImage): AlphaImage {
	return manual ? resizeAlpha(manual, base.width, base.height) : base;
}
export function paintMask(mask: AlphaImage, points: { x: number; y: number }[], radius: number, mode: 'erase' | 'restore'): AlphaImage {
	const out = { ...mask, alpha: mask.alpha.slice() }; if (!(radius > 0)) return out;
	const paint = (cx: number, cy: number) => {
		for (let y = Math.max(0, Math.floor(cy - radius)); y < Math.min(mask.height, cy + radius + 1); y++) for (let x = Math.max(0, Math.floor(cx - radius)); x < Math.min(mask.width, cx + radius + 1); x++) {
			const strength = Math.max(0, Math.min(1, radius + .5 - Math.hypot(x - cx, y - cy))), i = y * mask.width + x;
			out.alpha[i] = out.alpha[i]! * (1 - strength) + (mode === 'restore' ? strength : 0);
		}
	};
	for (const [i, point] of points.entries()) {
		const previous = points[i - 1] ?? point, steps = Math.max(1, Math.ceil(Math.hypot(point.x - previous.x, point.y - previous.y) / Math.max(.5, radius / 2)));
		for (let step = 0; step <= steps; step++) paint(previous.x + (point.x - previous.x) * step / steps, previous.y + (point.y - previous.y) * step / steps);
	}
	return out;
}

export type StickerSize = 512 | 256 | 160;
export interface StickerLayers { cutout: RgbaImage; pencilStroke?: RgbaImage; contourMask: AlphaImage }

const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
function smooth(lo: number, hi: number, x: number) {
	const t = clamp((x - lo) / (hi - lo));
	return t * t * (3 - 2 * t);
}

function blur(a: Float32Array, w: number, radius: number, sigma: number) {
	const h = a.length / w, tmp = new Float32Array(a.length), out = new Float32Array(a.length);
	const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-.5 * ((i - radius) / sigma) ** 2));
	const sum = kernel.reduce((s, v) => s + v);
	for (let pass = 0; pass < 2; pass++) {
		const src = pass ? tmp : a, dst = pass ? out : tmp;
		for (let i = 0; i < src.length; i++) {
			let total = 0;
			const x = i % w, y = Math.floor(i / w);
			for (let d = -radius; d <= radius; d++) {
				const j = pass ? clamp(y + d, 0, h - 1) * w + x : y * w + clamp(x + d, 0, w - 1);
				total += src[j]! * kernel[radius + d]!;
			}
			dst[i] = total / sum;
		}
	}
	return out;
}

export function maskQuality(mask: AlphaImage) {
	let count = 0;
	for (const v of mask.alpha) if (v >= .5) count++;
	const ratio = count / mask.alpha.length;
	return ratio >= .03 && ratio <= .92;
}

export function cleanMask(input: AlphaImage, width = input.width, height = input.height): AlphaImage {
	const mask = input.width === width && input.height === height ? { width, height, alpha: input.alpha.slice() } : resizeAlpha(input, width, height);
	const kept = mask.alpha;
	let total = 0;
	for (let i = 0; i < kept.length; i++) {
		const a = smooth(.38, .65, kept[i]!);
		if (a >= .5) total++;
		kept[i] = a >= .5 ? a : 0;
	}
	filterRegions(mask, true, total * .02);
	filterRegions(mask, false, total * .008);
	const bounds = maskBounds(mask);
	if (!bounds) return mask;
	const shrink = Math.max(.8, .0025 * Math.max(bounds.width, bounds.height));
	const inside = distanceField(mask, false).distance;
	for (let i = 0; i < kept.length; i++) kept[i]! *= clamp(inside[i]! - shrink);
	return { width, height, alpha: blur(kept, width, 1, .7) };
}

// Disk closing (dilation then erosion) via exact Euclidean distances, independent of kernel area.
function closedDistance(mask: AlphaImage, threshold: number, radius: number) {
	const original = distanceField(mask, true, threshold).distance;
	const alpha = new Float32Array(original.length), sil = { ...mask, alpha };
	for (let i = 0; i < alpha.length; i++) alpha[i] = +(original[i]! <= radius);
	const inside = distanceField(sil, false).distance;
	for (let i = 0; i < alpha.length; i++) alpha[i] = +(inside[i]! > radius);
	return { original, distance: distanceField(sil).distance };
}

/** Remove detached specks smaller than `ratio` of the subject (8-connected, halo included). */
export function dropDebris(mask: AlphaImage, ratio = .02, threshold = .05): number {
	const { width: w, height: h, alpha } = mask, seen = new Uint8Array(w * h), queue = new Int32Array(w * h);
	let total = 0, removed = 0;
	for (const v of alpha) if (v >= .5) total++;
	const limit = total * ratio;
	for (let start = 0; start < alpha.length; start++) {
		if (seen[start] || alpha[start]! < threshold) continue;
		queue[0] = start; seen[start] = 1;
		let count = 1, solid = 0;
		for (let k = 0; k < count; k++) {
			const i = queue[k]!, x = i % w, y = (i - x) / w;
			if (alpha[i]! >= .5) solid++;
			for (let dy = y ? -1 : 0; dy <= (y < h - 1 ? 1 : 0); dy++) for (let dx = x ? -1 : 0; dx <= (x < w - 1 ? 1 : 0); dx++) {
				const j = i + dy * w + dx;
				if (!seen[j] && alpha[j]! >= threshold) { seen[j] = 1; queue[count++] = j; }
			}
		}
		if (solid < limit) { for (let k = 0; k < count; k++) alpha[queue[k]!] = 0; removed += count; }
	}
	return removed;
}

function countParts(alpha: Float32Array, w: number, h: number): number {
	const seen = new Uint8Array(alpha.length), queue = new Int32Array(alpha.length);
	let parts = 0;
	for (let start = 0; start < alpha.length; start++) {
		if (seen[start] || alpha[start]! < .5) continue;
		if (++parts > 1) return parts;
		queue[0] = start; seen[start] = 1;
		for (let k = 0, count = 1; k < count; k++) {
			const i = queue[k]!, x = i % w, y = (i - x) / w;
			for (let dy = y ? -1 : 0; dy <= (y < h - 1 ? 1 : 0); dy++) for (let dx = x ? -1 : 0; dx <= (x < w - 1 ? 1 : 0); dx++) {
				const j = i + dy * w + dx;
				if (!seen[j] && alpha[j]! >= .5) { seen[j] = 1; queue[count++] = j; }
			}
		}
	}
	return parts;
}

/**
 * Paper silhouette for a die-cut sticker: morphological closing fuses nearby parts of one subject
 * (retrying with a wider disk while it is still in pieces), then enclosed holes are filled as paper.
 * Work on a padded copy so a wide disk never touches the canvas edge.
 */
export function paperSilhouette(mask: AlphaImage, threshold: number, radius: number, maxRadius = radius): AlphaImage {
	const P = Math.ceil(maxRadius) + 2, w = mask.width + 2 * P, h = mask.height + 2 * P;
	const padded = new Float32Array(w * h);
	for (let y = 0; y < mask.height; y++) padded.set(mask.alpha.subarray(y * mask.width, (y + 1) * mask.width), (y + P) * w + P);
	const grown = distanceField({ width: w, height: h, alpha: padded }, true, threshold).distance;
	let sil = new Float32Array(w * h);
	for (let r = radius; ; r = Math.min(maxRadius, r * 2)) {
		const dil = { width: w, height: h, alpha: new Float32Array(w * h) };
		for (let i = 0; i < grown.length; i++) dil.alpha[i] = +(grown[i]! <= r);
		const inside = distanceField(dil, false).distance;
		for (let i = 0; i < inside.length; i++) sil[i] = +(inside[i]! > r);
		if (r >= maxRadius || countParts(sil, w, h) <= 1) break;
	}
	filterRegions({ width: w, height: h, alpha: sil }, false, Infinity);
	const out = new Float32Array(mask.width * mask.height);
	for (let y = 0; y < mask.height; y++) out.set(sil.subarray((y + P) * w + P, (y + P) * w + P + mask.width), y * mask.width);
	sil = out;
	return { width: mask.width, height: mask.height, alpha: sil };
}

function diecut(mask: AlphaImage, outline: number, pad: number) {
	const original = distanceField(mask, true, .45).distance;
	const radius = Math.max(2, Math.round(outline * .9) >> 1);
	const sil = paperSilhouette(mask, .45, radius, Math.max(radius, Math.min(radius * 4, pad + outline)));
	const distance = distanceField(sil).distance;
	const r = Math.max(1, Math.round(outline * .35) >> 1);
	for (let i = 0; i < distance.length; i++) distance[i] = clamp(outline + .5 - distance[i]!);
	const edge = blur(distance, mask.width, r, .3 * (r - 1) + .8);
	for (let i = 0; i < edge.length; i++) edge[i] = Math.max(clamp((edge[i]! - .35) / .30), clamp(outline * .85 + .5 - original[i]!), sil.alpha[i]!);
	return blur(edge, mask.width, 1, .55);
}

// Seeded normal variates, interpolated with the OpenCV cubic coefficient (-.75).
function noiseFields(w: number, h: number, scale: number, seed: number) {
	let state = seed | 0;
	function random() {
		state = Math.imul(1664525, state) + 1013904223 | 0;
		return ((state >>> 0) + .5) / 4294967296;
	}
	const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
	function normalize(a: Float32Array, center = false) {
		let sum = 0, sq = 0;
		for (const v of a) { sum += v; sq += v * v; }
		const mean = sum / a.length, sd = Math.sqrt(Math.max(0, sq / a.length - mean ** 2)) || 1;
		for (let i = 0; i < a.length; i++) a[i] = (a[i]! - (center ? mean : 0)) / sd;
		return a;
	}
	function cubic(src: Float32Array, start: number, step: number, n: number, pos: number) {
		const i = Math.floor(pos), t = pos - i;
		const a = src[start + clamp(i - 1, 0, n - 1) * step]!, b = src[start + clamp(i, 0, n - 1) * step]!;
		const c = src[start + clamp(i + 1, 0, n - 1) * step]!, d = src[start + clamp(i + 2, 0, n - 1) * step]!;
		return b + t * (.75 * (c - a) + t * (1.5 * a - 2.25 * b + 1.5 * c - .75 * d + t * (-.75 * a + 1.25 * b - 1.25 * c + .75 * d)));
	}
	function noise(cell: number) {
		const cols = Math.max(4, Math.round(w / (cell * scale)) + 2), rows = Math.max(4, Math.round(h / (cell * scale)) + 2);
		const grid = Float32Array.from({ length: cols * rows }, normal), tmp = new Float32Array(w * rows), out = new Float32Array(w * h);
		for (let y = 0; y < rows; y++) for (let x = 0; x < w; x++) tmp[y * w + x] = cubic(grid, y * cols, 1, cols, (x + .5) * cols / w - .5);
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = cubic(tmp, x, w, rows, (y + .5) * rows / h - .5);
		return normalize(out);
	}
	function pair(a: number, b: number, weight = .65) {
		const p = noise(a), q = noise(b);
		return p.map((v, i) => weight * v + (1 - weight) * q[i]!);
	}
	const wobble = pair(38, 16), second = pair(32, 14), pressure = pair(54, 22, .6);
	const fine = noise(2.2), medium = noise(4.4), coarse = noise(8.5);
	const tooth = normalize(fine.map((v, i) => .22 * normal() + .42 * v + .26 * medium[i]! + .10 * coarse[i]!), true);
	return { wobble, second, pressure, tooth, pigment: noise(6) };
}

function pencil(mask: AlphaImage, size: StickerSize, seed: number) {
	const { width, height, alpha } = mask, large = size === 512, small = size === 160;
	const factor = small ? .7 : 1;
	const gap = large ? 11.4 : 10.6 * factor, hw = large ? 4.2 : 4.1 * factor, amp = large ? 2 : 1.55 * factor;
	const center = gap + hw * .65, stroke = new Uint8ClampedArray(alpha.length * 4);
	const dist = blur(closedDistance(mask, .48, large ? 6 : 5).distance, width, 4, 2.2);
	const f = noiseFields(width, height, large ? 1 : .82 * factor, seed);
	for (let i = 0; i < dist.length; i++) {
		const d = dist[i]!, p = f.pressure[i]!, grain = clamp(f.tooth[i]! * .26 + .52);
		const r = Math.abs(d + f.wobble[i]! * amp - center) / (hw * clamp(1 + .24 * p, .68, 1.32));
		const threshold = .10 + .58 * Math.min(r, 1.15);
		const dry = smooth(threshold - .16, threshold + .22, grain);
		const main = (1 - smooth(.28, 1.15, r)) * (.52 + .48 * dry) * clamp(.90 + .12 * p, .72, 1);
		const r2 = Math.abs(d + f.second[i]! * amp * 1.35 + (large ? 1.1 : .9 * factor) - center) / (hw * .72);
		const t2 = .28 + .52 * Math.min(r2, 1.1);
		const trace = (1 - smooth(.15, 1.05, r2)) * smooth(t2 - .15, t2 + .25, grain) * .34;
		const pigment = f.pigment[i]! * 3;
		stroke[4 * i] = clamp(249 + pigment, 240, 255);
		stroke[4 * i + 1] = clamp(247 + pigment * .95, 238, 255);
		stroke[4 * i + 2] = clamp(242 + pigment * .85, 232, 254);
		stroke[4 * i + 3] = 255 * Math.max(main, trace) * (1 - alpha[i]!);
		dist[i] = +(d <= gap + hw * 1.45 || alpha[i]! >= .45);
	}
	return { pencilStroke: { width, height, data: stroke }, contourMask: { width, height, alpha: dist } };
}

function trim(layers: StickerLayers, pad: number): StickerLayers {
	const { cutout, pencilStroke, contourMask } = layers;
	const { width: w, height: h } = cutout;
	const box = maskBounds({ width: w, height: h, alpha: contourMask.alpha.map((_, i) =>
		Math.max(cutout.data[4 * i + 3]!, pencilStroke?.data[4 * i + 3] ?? 0)) }, pencilStroke ? 5 : 2);
	if (!box) return layers;
	const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
	const width = Math.min(w, box.x + box.width + pad) - x, height = Math.min(h, box.y + box.height + pad) - y;
	function crop(image: RgbaImage) {
		const data = new Uint8ClampedArray(width * height * 4);
		for (let i = 0; i < height; i++) {
			const from = 4 * ((y + i) * w + x);
			data.set(image.data.subarray(from, from + width * 4), i * width * 4);
		}
		return { width, height, data };
	}
	const alpha = new Float32Array(width * height);
	for (let i = 0; i < height; i++) {
		const from = (y + i) * w + x;
		alpha.set(contourMask.alpha.subarray(from, from + width), i * width);
	}
	return { cutout: crop(cutout), pencilStroke: pencilStroke && crop(pencilStroke), contourMask: { width, height, alpha } };
}

export function makeSticker(photo: RgbaImage, mask: AlphaImage, size: StickerSize,
	style: 'diecut' | 'pencil' | 'original', seed = 1000 + size): StickerLayers {
	const original = style === 'original', outline = size * (size === 512 ? .04 : size === 256 ? .048 : .056);
	const pad = original ? 0 : style === 'pencil' ? (size === 512 ? 32 : size === 256 ? 26 : 19) : Math.ceil(outline + 6);
	const box = original ? { x: 0, y: 0, width: mask.width, height: mask.height } : maskBounds(mask, .1);
	if (!box) throw new Error('Empty mask');
	const scale = (size - pad * 2) / Math.max(box.width, box.height);
	const nw = Math.max(1, Math.round(box.width * scale)), nh = Math.max(1, Math.round(box.height * scale));
	const width = nw + 2 * pad, height = nh + 2 * pad;
	const alpha = new Float32Array(width * height), data = new Uint8ClampedArray(width * height * 4);
	const frame = original ? roundedMask(width, height) : undefined;
	for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
		const i = (y + pad) * width + x + pad;
		const sx = box.x + (x + .5) * box.width / nw, sy = box.y + (y + .5) * box.height / nh;
		const u = sx * photo.width / mask.width, v = sy * photo.height / mask.height;
		const rx = Math.max(.5, box.width / nw * photo.width / mask.width / 2);
		const ry = Math.max(.5, box.height / nh * photo.height / mask.height / 2);
		let r = 0, g = 0, b = 0, a = 0, total = 0;
		for (let py = Math.max(0, Math.floor(v - ry)); py < Math.min(photo.height, v + ry); py++) {
			for (let px = Math.max(0, Math.floor(u - rx)); px < Math.min(photo.width, u + rx); px++) {
				const j = (py * photo.width + px) * 4;
				const wt = (Math.min(px + 1, u + rx) - Math.max(px, u - rx)) * (Math.min(py + 1, v + ry) - Math.max(py, v - ry));
				total += wt;
				r += wt * photo.data[j]!; g += wt * photo.data[j + 1]!; b += wt * photo.data[j + 2]!; a += wt * photo.data[j + 3]!;
			}
		}
		const opacity = frame ? frame.alpha[i]! * a / (255 * total) : sampleAlpha(mask, sx - .5, sy - .5);
		alpha[i] = opacity;
		data[4 * i] = r / total; data[4 * i + 1] = g / total; data[4 * i + 2] = b / total; data[4 * i + 3] = 255 * opacity;
	}
	const cutout = { width, height, data }, canvas = { width, height, alpha };
	// Stray specks (reef rubble, hair, grass tips) under 2% of the subject are dropped before the paper edge is cut.
	if (!original && dropDebris(canvas)) for (let i = 0; i < alpha.length; i++) if (!alpha[i]) data[4 * i + 3] = 0;
	if (!original && alpha.some(v => v >= .92)) {
		const { nearest } = distanceField(canvas, true, .92);
		for (let i = 0; i < alpha.length; i++) if (alpha[i]! > .01 && alpha[i]! < .92) {
			for (let j = 0; j < 3; j++) data[4 * i + j] = data[4 * nearest[i]! + j]!;
		}
	}
	if (style === 'pencil') return trim({ cutout, ...pencil(canvas, size, seed) }, 6);
	const edge = frame?.alpha ?? diecut(canvas, outline, pad);
	for (let i = 0; i < edge.length; i++) {
		const x = i % width, y = Math.floor(i / width);
		const white = original ? 0 : edge[i]! * (1 - alpha[i]!);
		const opacity = alpha[i]! + white;
		const radius = Math.min(width, height) * .04;
		const border = original && Math.hypot(Math.max(0, radius - Math.min(x + .5, width - x - .5)),
			Math.max(0, radius - Math.min(y + .5, height - y - .5))) > radius - Math.max(1, size / 160);
		for (let j = 0; j < 3; j++) data[i * 4 + j] = border ? 255 : (data[i * 4 + j]! * alpha[i]! + 255 * white) / Math.max(1e-6, opacity);
		data[i * 4 + 3] = opacity * 255;
	}
	const layers = { cutout, contourMask: { width, height, alpha: edge } };
	return original ? layers : trim(layers, 4);
}
