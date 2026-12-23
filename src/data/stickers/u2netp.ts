import type { AlphaImage, RgbaImage } from '../../domain/stickerMask';
import { webglBackend } from './webgl';

interface GraphNode {
	name: string; op: string; input?: string[];
	attr: { _output_shapes: { list: { shape: { dim: { size: string }[] }[] } } };
}
interface Weight { name: string; dtype: string; shape: number[]; quantization?: { dtype: string } }
interface Graph { modelTopology: { node: GraphNode[] }; weightsManifest: { weights: Weight[] }[] }
export interface ModelFiles { json: ArrayBuffer; weights: ArrayBuffer }
export interface Layer {
	op: 'Conv2D' | 'MaxPool' | 'ResizeBilinear' | 'ConcatV2' | 'AddV2' | 'Sigmoid' | 'Placeholder';
	n: number; c: number; inputs: Layer[];
	kernel?: Float32Array; bias?: Float32Array; dilation?: number; relu?: boolean;
}

// This reader is only used with the pinned downloads-v1 graph, never executable model code.
function unpack(graph: Graph, bytes: ArrayBuffer) {
	const view = new DataView(bytes), weights = new Map<string, Float32Array>();
	let p = 0;
	for (const spec of graph.weightsManifest.flatMap(g => g.weights)) {
		const data = new Float32Array(spec.shape.reduce((n, v) => n * v, 1));
		for (let i = 0; i < data.length; i++) {
			if (spec.dtype === 'int32') { data[i] = view.getInt32(p, true); p += 4; continue; }
			if (spec.quantization?.dtype !== 'float16') throw new Error('Unsupported weights');
			const bits = view.getUint16(p, true), exp = bits >> 10 & 31, fraction = bits & 1023;
			p += 2;
			data[i] = (bits & 32768 ? -1 : 1) * (exp ? 1024 + fraction : fraction) * 2 ** ((exp || 1) - 25);
		}
		weights.set(spec.name, data);
	}
	if (p !== bytes.byteLength) throw new Error('Weight size mismatch');
	return weights;
}

function compile(files: ModelFiles): Layer[] {
	const graph = JSON.parse(new TextDecoder().decode(files.json)) as Graph;
	const constants = unpack(graph, files.weights), nodes = new Map<string, Layer>(), layers: Layer[] = [];
	const spacing = new Map<string, number>();
	for (const node of graph.modelTopology.node) {
		const { op, name, input = [] } = node;
		if (op === 'Const') continue;
		const [a = '', b = ''] = input, source = nodes.get(a)!;
		if (op === 'Identity' && constants.has(a)) { constants.set(name, constants.get(a)!); continue; }
		// SpaceToBatch → VALID convolution → BatchToSpace is SAME dilated convolution.
		if (op === 'SpaceToBatchND') spacing.set(name, constants.get(b)![0]!);
		else if (op === 'AddV2' && constants.has(b)) source.bias = constants.get(b);
		else if (op === 'Relu') source.relu = true;
		else if (op !== 'Identity' && op !== 'BatchToSpaceND') {
			const shape = node.attr._output_shapes.list.shape[0]!.dim;
			const layer: Layer = {
				op: op as Layer['op'], n: Number(shape[1]!.size), c: Number(shape[3]!.size),
				inputs: input.filter(i => !constants.has(i)).map(i => nodes.get(i)!),
			};
			if (op === 'Conv2D') {
				layer.kernel = constants.get(b)!;
				layer.dilation = spacing.get(a) ?? 1;
				layer.n = source.n;
			}
			layers.push(layer); nodes.set(name, layer); continue;
		}
		nodes.set(name, source);
	}
	return layers;
}

export interface Backend<T> {
	compute(layer: Layer, args: T[], input: Float32Array): T;
	output(t: T): Float32Array;
	free(t: T): void;
	dispose(): void;
}

function run<T>(layers: Layer[], input: Float32Array, backend: Backend<T>) {
	const tensors = new Map<Layer, T>(), uses = new Map<Layer, number>();
	for (const l of layers) for (const a of l.inputs) uses.set(a, (uses.get(a) ?? 0) + 1);
	try {
		for (const l of layers) {
			tensors.set(l, backend.compute(l, l.inputs.map(a => tensors.get(a)!), input));
			for (const a of l.inputs) {
				uses.set(a, uses.get(a)! - 1);
				if (!uses.get(a)) { backend.free(tensors.get(a)!); tensors.delete(a); }
			}
		}
		return backend.output(tensors.get(layers[layers.length - 1]!)!);
	} finally { backend.dispose(); }
}

// NHWC / HWIO. Accumulate eight outputs per input load in the hot 16/64 channel layers.
function convolution(l: Layer, a: Float32Array, out: Float32Array) {
	const { n, c } = l, d = l.dilation!, channels = l.inputs[0]!.c, w = l.kernel!, bias = l.bias!;
	const radius = w.length === c * channels ? 0 : 1;
	for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
		const dst = (y * n + x) * c;
		for (let dy = -radius; dy <= radius; dy++) {
			const row = y + dy * d;
			if (row < 0 || row >= n) continue;
			for (let dx = -radius; dx <= radius; dx++) {
				const col = x + dx * d;
				if (col < 0 || col >= n) continue;
				const src = (row * n + col) * channels;
				let k = ((dy + radius) * 3 + dx + radius) * channels * c;
				for (let ch = 0; ch < channels; ch++, k += c) {
					const v = a[src + ch]!;
					if (!v) continue;
					if (c === 1) { out[dst]! += v * w[k]!; continue; }
					for (let j = dst, i = k; j < dst + c; j += 8, i += 8) {
						out[j]! += v * w[i]!; out[j + 1]! += v * w[i + 1]!;
						out[j + 2]! += v * w[i + 2]!; out[j + 3]! += v * w[i + 3]!;
						out[j + 4]! += v * w[i + 4]!; out[j + 5]! += v * w[i + 5]!;
						out[j + 6]! += v * w[i + 6]!; out[j + 7]! += v * w[i + 7]!;
					}
				}
			}
		}
		for (let j = 0; j < c; j++) {
			const v = out[dst + j]! + bias[j]!;
			out[dst + j] = l.relu ? Math.max(0, v) : v;
		}
	}
}

const cpu: Backend<Float32Array> = {
	compute(l, args, input) {
		if (l.op === 'Placeholder') return input;
		const { n, c } = l, a = args[0]!, m = l.inputs[0]!.n;
		const out = new Float32Array(n * n * c);
		if (l.op === 'Conv2D') convolution(l, a, out);
		else if (l.op === 'ConcatV2') {
			for (let i = 0, dst = 0; i < n * n; i++) for (let j = 0; j < args.length; j++) {
				const count = l.inputs[j]!.c;
				for (let k = 0; k < count; k++) out[dst++] = args[j]![i * count + k]!;
			}
		} else if (l.op === 'AddV2') {
			for (let i = 0; i < out.length; i++) out[i] = a[i]! + args[1]![i]!;
		} else if (l.op === 'Sigmoid') {
			for (let i = 0; i < out.length; i++) out[i] = 1 / (1 + Math.exp(-a[i]!));
		} else for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
			const pool = l.op === 'MaxPool', dst = (y * n + x) * c;
			const sx = pool ? x * 2 : Math.max(0, (x + .5) * m / n - .5);
			const sy = pool ? y * 2 : Math.max(0, (y + .5) * m / n - .5);
			const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
			const u = (iy * m + ix) * c, v = ix < m - 1 ? u + c : u, row = iy < m - 1 ? m * c : 0;
			for (let j = 0; j < c; j++) {
				const p = a[u + j]!, q = a[v + j]!, r = a[u + row + j]!, s = a[v + row + j]!;
				out[dst + j] = pool ? Math.max(p, q, r, s) : (p + (q - p) * fx) * (1 - fy) + (r + (s - r) * fx) * fy;
			}
		}
		return out;
	},
	output: t => t, free() {}, dispose() {},
};

function preprocess(photo: RgbaImage) {
	const { width, height, data } = photo, pixels = new Float32Array(320 * 320 * 3);
	let max = 1;
	for (let y = 0; y < 320; y++) for (let x = 0; x < 320; x++) {
		const sx = Math.max(0, (x + .5) * width / 320 - .5), sy = Math.max(0, (y + .5) * height / 320 - .5);
		const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
		const a = (iy * width + ix) * 4, b = ix < width - 1 ? a + 4 : a, dy = iy < height - 1 ? width * 4 : 0;
		for (let j = 0; j < 3; j++) {
			const v = Math.round((data[a + j]! * (1 - fx) + data[b + j]! * fx) * (1 - fy)
				+ (data[a + dy + j]! * (1 - fx) + data[b + dy + j]! * fx) * fy);
			pixels[(y * 320 + x) * 3 + j] = v; max = Math.max(max, v);
		}
	}
	const mean = [.485, .456, .406], std = [.229, .224, .225];
	for (let i = 0; i < pixels.length; i++) pixels[i] = (pixels[i]! / max - mean[i % 3]!) / std[i % 3]!;
	return pixels;
}

export function inferU2Net(files: ModelFiles, photo: RgbaImage, gl?: WebGL2RenderingContext | null): AlphaImage {
	return inferNormalized(files, preprocess(photo), gl);
}

export function inferNormalized(files: ModelFiles, input: Float32Array, gl?: WebGL2RenderingContext | null): AlphaImage {
	const layers = compile(files);
	const alpha = gl ? run(layers, input, webglBackend(gl)) : run(layers, input, cpu);
	let min = Infinity, max = -Infinity;
	for (const v of alpha) { min = Math.min(min, v); max = Math.max(max, v); }
	if (!Number.isFinite(max)) throw new Error('Invalid prediction');
	const span = max - min;
	for (let i = 0; i < alpha.length; i++) alpha[i] = span > 1e-6 ? (alpha[i]! - min) / span : 0;
	return { width: 320, height: 320, alpha };
}
