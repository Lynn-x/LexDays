import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { inferNormalized } from '../src/data/stickers/u2netp';
import { sha256 } from '../src/data/stickers/binary';
import { DOWNLOADS } from '../src/data/stickers/manifest';

const root = process.env.LEXDAYS_U2NETP ?? resolve('../v1.3-stickers/scratch/v1.3-downloads');
function bytes(file: string) { return Uint8Array.from(readFileSync(resolve(root, file))).buffer; }

// Optional release fixtures are deliberately outside Git. Setting the variable makes missing files fatal.
it.runIf(!!process.env.LEXDAYS_U2NETP || existsSync(root))('matches the full-resolution ONNX public photo prediction on Float32 CPU', async () => {
	for (const spec of DOWNLOADS[0]!.files) expect(await sha256(bytes(spec.name))).toBe(spec.sha256);
	const sample = 'source/samples/public-sample-';
	const files = { json: bytes('model.json'), weights: bytes('weights.bin') };
	const expected = new Float32Array(bytes(sample + 'onnx.bin'));
	const { alpha } = inferNormalized(files, new Float32Array(bytes(sample + 'input.bin')));
	expect(alpha.length).toBe(320 * 320);
	let both = 0, either = 0;
	for (let i = 0; i < alpha.length; i++) {
		const a = alpha[i]! >= .5, b = expected[i]! >= .5;
		if (a || b) either++;
		if (a && b) both++;
	}
	console.log('Public sample CPU IoU', both / either);
	expect(both / either).toBeGreaterThan(.99);
}, 120000);
