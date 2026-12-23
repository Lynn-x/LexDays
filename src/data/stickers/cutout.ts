import { cleanMask, makeSticker, maskQuality, resizeAlpha, roundedMask, type AlphaImage, type RgbaImage, type StickerLayers, type StickerSize } from '../../domain/stickerMask';
import type { StickerEdgeStyle } from '../../domain/stickers';
import { inferU2Net, type ModelFiles } from './u2netp';

export interface RenderJob {
	photo: RgbaImage; style: StickerEdgeStyle; size: StickerSize; seed: number;
	manualMask?: AlphaImage; model?: ModelFiles;
}
export interface RenderResult extends StickerLayers {
	mask: AlphaImage; edgeStyle: StickerEdgeStyle; fallback: boolean;
}
export function hasAlpha(photo: RgbaImage) {
	for (let i = 3; i < photo.data.length; i += 4) if (photo.data[i]! < 255) return true;
	return false;
}
function predict(model: ModelFiles, photo: RgbaImage) {
	try {
		const gl = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('webgl2');
		if (gl) {
			try { return inferU2Net(model, photo, gl); }
			finally { gl.getExtension('WEBGL_lose_context')?.loseContext(); }
		}
	} catch { /* Unsupported float textures, driver errors and context loss use Float32. */ }
	return inferU2Net(model, photo);
}

export function renderPhoto(job: RenderJob, infer = predict): RenderResult {
	const { photo, style, manualMask, model, size, seed } = job;
	const { width, height } = photo;
	let mask: AlphaImage | undefined;
	if (style !== 'original') {
		if (manualMask) mask = manualMask;
		else if (hasAlpha(photo)) {
			const alpha = new Float32Array(width * height);
			for (let i = 0; i < alpha.length; i++) alpha[i] = photo.data[4 * i + 3]! / 255;
			mask = cleanMask({ width, height, alpha });
		} else if (model) {
			const result = infer(model, photo);
			if (maskQuality(result)) mask = cleanMask(result, width, height);
		}
	}
	const edgeStyle = mask?.alpha.some(v => v > .1) ? style : 'original';
	const base = edgeStyle === 'original' ? roundedMask(width, height) : mask!;
	const layers = makeSticker(photo, base, size, edgeStyle, seed);
	return { ...layers, mask: base.width === width && base.height === height ? base : resizeAlpha(base, width, height),
		edgeStyle, fallback: edgeStyle !== style };
}
