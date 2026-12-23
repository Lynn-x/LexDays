import { describe, expect, it, vi } from 'vitest';
import { cleanMask, distanceField, makeSticker, maskQuality, paintMask, type AlphaImage } from '../src/domain/stickerMask';
import { appendPhoto, cleanStickers, diaryItems, editPhoto, parseDiaryImages } from '../src/domain/stickers';
import { contourText, largestContour } from '../src/domain/contourText';
import { renderPhoto } from '../src/data/stickers/cutout';

const image = (width = 100, height = 100): AlphaImage => {
	const alpha = new Float32Array(width * height);
	for (let y = 20; y < height - 20; y++) for (let x = 20; x < width - 20; x++) alpha[y * width + x] = 1;
	return { width, height, alpha };
};
const source = image();
const data = new Uint8ClampedArray(40000);
for (let i = 0; i < 10000; i++) data.set([32, 48, 64, 255 * source.alpha[i]!], i * 4);
const photo = { width: 100, height: 100, data };

describe('sticker layers', () => {
	it('accepts only the 3–92% prediction range and cleans islands, holes and halos', () => {
		for (const n of [2, 3, 92, 93]) expect(maskQuality({ width: 10, height: 10, alpha: new Float32Array(100).fill(1, 0, n) })).toBe(n === 3 || n === 92);
		const m = image(); m.alpha[101] = 1; m.alpha[5050] = 0;
		const result = cleanMask(m);
		expect(result.alpha[101]).toBe(0); expect(result.alpha[5050]).toBe(1);
		expect(result.alpha[2020]).toBeLessThan(.5);
		expect(distanceField(source).distance[1617]).toBe(5);
	});
	it.each([160, 256, 512] as const)('uses a size-specific rounded white rim at %i', size => {
		const { cutout, contourMask } = makeSticker(photo, source, size, 'diecut');
		const offset = Math.floor(cutout.height / 2) * cutout.width;
		const row = contourMask.alpha.slice(offset, offset + cutout.width);
		const border = row.findIndex(a => a >= .5);
		const start = row.findIndex((_, x) => cutout.data[(offset + x) * 4 + 3]! > 240 && cutout.data[(offset + x) * 4]! < 100);
		const ratio = size === 512 ? .04 : size === 256 ? .048 : .056;
		expect(Math.abs(start - border - size * ratio)).toBeLessThan(2);
		expect(row.some(a => a > 0 && a < 1)).toBe(true);
		expect([...cutout.data.slice((offset + border + 2) * 4, (offset + border + 3) * 4)]).toEqual([255, 255, 255, 255]);
	});
	it('keeps the B gap transparent, a filled contour and a separate deterministic ivory stroke', () => {
		const { cutout, pencilStroke: stroke, contourMask } = makeSticker(photo, source, 512, 'pencil', 1512);
		expect(stroke!.width).toBe(cutout.width); expect(stroke!.height).toBe(cutout.height);
		const mid = Math.floor(cutout.height / 2) * cutout.width;
		const alpha = (x: number) => stroke!.data[4 * (mid + x) + 3]!;
		const start = Array.from({ length: cutout.width }, (_, x) => x).find(x => cutout.data[4 * (mid + x) + 3]! > 127)!;
		expect(alpha(start - 4)).toBe(0); expect(contourMask.alpha[mid + start - 4]).toBe(1);
		expect(Array.from({ length: 10 }, (_, i) => alpha(start - 9 - i)).some(a => a > 120)).toBe(true);
		const pigments = new Set<number>(), levels = new Set<number>();
		for (let i = 0; i < stroke!.data.length; i += 4) if (stroke!.data[i + 3]! > 20) {
			pigments.add(stroke!.data[i]!); levels.add(stroke!.data[i + 3]!);
		}
		expect(levels.size).toBeGreaterThan(120); expect(pigments.size).toBeGreaterThan(6);
		expect(Math.min(...pigments)).toBeGreaterThanOrEqual(240);
		const again = makeSticker(photo, source, 512, 'pencil', 1512);
		expect(Buffer.from(stroke!.data).equals(Buffer.from(again.pencilStroke!.data))).toBe(true);
	});
	it('bypasses the model for alpha and original photos and respects erase/restore masks', () => {
		const infer = vi.fn(() => source);
		const job = { photo, size: 160 as const, seed: 3, model: { json: new ArrayBuffer(0), weights: new ArrayBuffer(0) } };
		expect(renderPhoto({ ...job, style: 'diecut' }, infer).fallback).toBe(false);
		const opaque = { ...photo, data: data.slice().fill(255) };
		const original = renderPhoto({ ...job, photo: opaque, style: 'original' }, infer);
		expect(original.cutout.data[3]).toBe(0); expect(original.contourMask.alpha[80]).toBe(1);
		expect(infer).not.toHaveBeenCalled();
		const mask = paintMask(source, [{ x: 35, y: 50 }, { x: 65, y: 50 }], 3, 'erase');
		expect(mask.alpha[5050]).toBe(0); expect(source.alpha[5050]).toBe(1);
		expect(paintMask(mask, [{ x: 50, y: 50 }], 2, 'restore').alpha[5050]).toBe(1);
		expect(renderPhoto({ ...job, photo: opaque, style: 'diecut', model: undefined }).edgeStyle).toBe('original');
	});
});

describe('diary photo policy', () => {
	it('filters metadata, fenced code, comments, escaped embeds and remote links while resolving aliases', () => {
		const rows = ['---', 'tags: ![[x.png]]', '---', '~~~md', '## Photos', '![[x.png]]', '~~~',
			'%% ![[x.png]] %% `![[x.png]]` \\![[x.png]] ![[a.JPG|100]]', '<!--', '![[x.png]]', '-->',
			'![remote](https://example.org/x.png) ![b](one%20two.webp) ![[movie.mp4]]', '## 照片', '- ![[a.JPG]] A', '## Other', '![[bad.png]]'];
		const refs = parseDiaryImages(rows.join('\n'), 'd.md', '2026-12-18');
		expect(refs.map(r => r.link)).toEqual(['a.JPG', 'one two.webp', 'a.JPG', 'bad.png']);
		const items = diaryItems(refs, cleanStickers(undefined), r => r.link === 'bad.png' ? undefined : r.link);
		expect(items.map(i => [i.photoPath, i.selected, i.label])).toEqual([['a.JPG', true, 'A'], ['one two.webp', false, '']]);
	});
	it('preserves CRLF and neighboring prose, rejects changed source rows or sections', () => {
		const raw = '## Photos\r\nKeep this\n## Notes\r\nOther';
		const next = appendPhoto(raw, '照片', 'one.png', 'Tea\nCup');
		expect(next).toBe('## Photos\r\n- ![[one.png]] Tea Cup\r\nKeep this\n## Notes\r\nOther');
		const ref = parseDiaryImages(next, 'd.md', '2026-12-18')[0]!;
		expect(editPhoto(next, ref, null)).toBe(raw);
		expect(editPhoto(next.replace('Tea', 'Milk'), ref, 'other')).toBeNull();
		expect(editPhoto(next.replace('Photos', 'Other'), ref, null)).toBeNull();
	});
	it('sanitizes records without sharing defaults or interpreting arbitrary keys as file paths', () => {
		expect(cleanStickers({ diaryMode: 3, defaultEdgeStyle: 'other', records: { junk: true, 'a.png': { selected: true, nameOffset: 99, edgeStyle: 'old', ignored: 1 } } }))
			.toEqual({ diaryMode: 'manual', defaultEdgeStyle: 'diecut', defaultSize: 'md', records: { 'a.png': { selected: true, nameOffset: .5 } } });
		const settings = cleanStickers({ defaultSize: 'lg', records: { 'a.png': { size: 'sm' }, 'b.png': { size: 'invalid' } } });
		expect(settings.defaultSize).toBe('lg');
		expect(settings.records).toEqual({ 'a.png': { size: 'sm' }, 'b.png': {} });
		expect(cleanStickers({ defaultSize: 'xl' }).defaultSize).toBe('md');
		expect(cleanStickers({ defaultEdgeStyle: 'original' }).defaultEdgeStyle).toBe('original');
	});
});

describe('contour names, settings and bilingual contracts', () => {
	const measureText = (text: string, size: number) => [...text].reduce((n, c) => n + (/\p{Script=Han}/u.test(c) ? size : size * .55), 0);
	it.each(['小杯', '周末温暖的一杯茶', '这是一个特别特别特别特别长的二十字名字', 'Coffee', 'A warm cup of coffee'])('lays out %s upright outside the subject', (text) => {
		const m = image(200, 160), result = contourText(m, text, { fontSize: 15, measureText });
		expect(result.positions.length).toBeGreaterThan(0); expect(result.fullText).toBe(text);
		expect(result.positions.every((p) => Math.abs(p.rotateDeg) <= 60 && Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
		expect(result.positions.every((p) => p.y < 20)).toBe(true);
		for (let i = 1; i < result.positions.length; i++) {
			const a = result.positions[i - 1]!, b = result.positions[i]!, halfWidths = (measureText(a.char, 15 * result.fontScale) + measureText(b.char, 15 * result.fontScale)) / 2;
			expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThanOrEqual(halfWidths - .01);
		}
	});
	it('retains a short cursive word on the contour when individual narrow letters would collide', () => {
		const m = image(200, 160);
		const script = (offset: number) => contourText(m, 'Spring', { fontSize: 15, measureText: (s, em) => s.length * .07 * em, offset });
		const left = script(-.5), right = script(.5);
		expect(left.truncated).toBe(false);
		expect(left.fullText).toBe('Spring');
		expect(left.script?.path).toMatch(/^M/);
		expect(left.script!.center).toBeLessThan(right.script!.center);
	});

	it.each(['这是一个非常长的弯字压力测试'.repeat(4), 'W'.repeat(48)])('keeps a readable prefix at the slider endpoint for %s', text => {
		const m = image(180, 150);
		const place = (offset: number) => {
			const layout = contourText(m, text, { fontSize: 18, measureText, offset });
			expect(layout.fullText).toBe(text);
			return layout.script?.text ?? layout.positions.map(p => p.char).join('');
		};
		const near = place(.48), end = place(.5);
		expect(near.length).toBeGreaterThan(2);
		expect(end.length).toBeGreaterThanOrEqual(near.length);
		expect(end.endsWith('…')).toBe(true);
		expect(text.startsWith(end.slice(0, -1))).toBe(true);
	});

	it('returns the largest closed contour and truncates long English only at word boundaries', () => {
		expect(largestContour(image()).length).toBeGreaterThan(50);
		const text = 'Extraordinary words with a very long caption that cannot fit';
		const out = contourText(image(100, 100), text, { fontSize: 15, measureText });
		expect(out.fontScale).toBe(.7); expect(out.truncated).toBe(true); expect(out.positions.at(-1)?.char).toBe('…');
		const visible = out.positions.map((p) => p.char).join('').replace(/…$/, '').trim(); expect(text.startsWith(visible)).toBe(true); expect(visible.length === 0 || text[visible.length] === ' ').toBe(true);
	});
	it.each([
		'Morning coffee at the harbor with friends',
		'这是一个在海边与朋友一起喝咖啡留下的特别特别特别特别长的中文名字',
		'周末 Morning coffee 在海边 with friends 留下特别特别长的纪念',
	])('truncates overflowing %s by actual placement without clamping glyphs at the arc end', (text) => {
		// Tilted leaf reproduces the review's curved arc; a flat top hides the overflow.
		const m: AlphaImage = { width: 200, height: 200, alpha: new Float32Array(40000) };
		for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) {
			const dx = x - 100, dy = y - 100;
			const u = dx * Math.cos(.5) - dy * Math.sin(.5), v = dx * Math.sin(.5) + dy * Math.cos(.5);
			if ((u / 88) ** 2 + (v / 40) ** 2 < 1) m.alpha[y * 200 + x] = 1;
		}
		const out = contourText(m, text, { fontSize: 12, measureText }), em = 12 * out.fontScale;
		expect(out.fullText).toBe(text);
		expect(out.truncated).toBe(true);
		expect(out.positions.at(-1)?.char).toBe('…');
		const visible = out.positions.map((p) => p.char).join('').slice(0, -1).trimEnd();
		expect(text.startsWith(visible)).toBe(true);
		if (/[A-Za-z0-9]$/.test(visible)) expect(text[visible.length]).not.toMatch(/[A-Za-z0-9]/);
		// The usable contour is bounded by the source image plus its .6em dilation.
		for (const p of out.positions) {
			expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
			expect(p.x).toBeGreaterThanOrEqual(-em * .6);
			expect(p.x).toBeLessThanOrEqual(m.width + em * .6);
			expect(p.y).toBeGreaterThanOrEqual(-em * 3);
			expect(p.y).toBeLessThanOrEqual(m.height + em * .6);
			expect(Math.abs(p.rotateDeg)).toBeLessThanOrEqual(60);
		}
		for (let i = 0; i < out.positions.length; i++) for (let j = i + 1; j < out.positions.length; j++) {
			const a = out.positions[i]!, b = out.positions[j]!;
			expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThanOrEqual(em * .3);
		}
	});
});

describe('哪张图上日历：周、月、年视图同一口径', () => {
	it('真值表：手动 / 自动 × 忽略过 × 选中过', () => {
		const refs = parseDiaryImages('## 日记\n![[a.png]]', 'd.md', '2026-12-18');
		for (const diaryMode of ['manual', 'auto'] as const) {
			for (const ignored of [false, true]) {
				for (const selected of [false, true]) {
					const settings = cleanStickers({ diaryMode, records: { '2026-12-18/a.png': { ignored, selected } } });
					const items = diaryItems(refs, settings, (r) => r.link);
					expect(items.map((i) => i.selected), JSON.stringify({ diaryMode, ignored, selected })).toEqual([(diaryMode === 'auto' || selected) && !ignored]);
				}
			}
		}
	});
});
