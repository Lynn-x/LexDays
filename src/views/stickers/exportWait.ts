import { getContext, setContext, tick } from 'svelte';
import { exportDeadline } from '../../data/export/runtime';
import { ExportError } from '../../domain/exportPages';

const KEY = Symbol('lp-sticker-export-wait');

export interface ExportStickerTracker {
	track: (promise: Promise<unknown>) => void;
	pending: Set<Promise<unknown>>;
}

const byContainer = new WeakMap<HTMLElement, ExportStickerTracker>();

export function createExportStickerTracker(): ExportStickerTracker {
	const pending = new Set<Promise<unknown>>();
	return {
		pending,
		track(promise: Promise<unknown>) {
			const settled = promise.then(() => undefined, () => undefined);
			pending.add(settled);
			void settled.finally(() => pending.delete(settled));
		},
	};
}

export function provideExportStickerTracker(): ExportStickerTracker {
	const tracker = createExportStickerTracker();
	setContext(KEY, tracker);
	return tracker;
}

export function bindExportStickerContainer(el: HTMLElement | null, tracker: ExportStickerTracker): void {
	if (el) byContainer.set(el, tracker);
}

export function getExportStickerTracker(): ExportStickerTracker | undefined {
	try {
		return getContext<ExportStickerTracker | undefined>(KEY);
	} catch {
		return undefined;
	}
}

function pendingTasks(containers: readonly HTMLElement[]) {
	return containers.flatMap(root => {
		const stage = root.querySelector<HTMLElement>('.lp-export-stage');
		const tracker = byContainer.get(root) ?? (stage && byContainer.get(stage));
		return tracker ? [...tracker.pending] : [];
	});
}

function stickerLayers(containers: readonly HTMLElement[]) {
	const layers: HTMLImageElement[] = [];
	for (const root of containers) {
		for (const stamp of root.querySelectorAll<HTMLElement>('.lp-stk-wrap')) {
			const images = stamp.querySelectorAll('img');
			const missingLayer = stamp.dataset.stickerStyle === 'pencil'
				? !stamp.querySelector('.lp-stk-pstroke') || !stamp.querySelector('.lp-stk-pcut')
				: !stamp.querySelector('.lp-stk-img');
			if (stamp.dataset.stickerReady !== 'true' || stamp.querySelector('.is-placeholder') || missingLayer || !images.length) {
				throw new ExportError('ASSET_LOAD_FAILED', 'STICKER_LOAD');
			}
			layers.push(...images);
		}
	}
	return layers;
}

/** Settle each wave of mounts and decode the final layers under one bounded deadline. */
export async function waitForExportStickers(containers: readonly HTMLElement[], timeoutMs?: number): Promise<void> {
	await tick();
	const count = containers.reduce((sum, root) => sum + root.querySelectorAll('.lp-stk-wrap').length, 0);
	const deadline = performance.now() + (timeoutMs ?? Math.min(60000, 20000 + count * 1000));
	const remaining = () => Math.max(0, deadline - performance.now());
	try {
		for (;;) {
			const tasks = pendingTasks(containers);
			if (!tasks.length) break;
			if (!remaining()) throw new ExportError('ASSET_LOAD_FAILED', 'STICKER_LOAD');
			await exportDeadline(Promise.all(tasks), 'STICKER_LOAD', remaining());
			await tick();
		}
		const layers = stickerLayers(containers);
		if (layers.length) {
			await exportDeadline(Promise.all(layers.map(img => img.decode())), 'STICKER_LOAD', remaining());
			await tick();
		}
		const final = stickerLayers(containers);
		if (pendingTasks(containers).length || layers.length !== final.length ||
			final.some((img, i) => img !== layers[i] || !img.complete || !img.naturalWidth || !img.naturalHeight)) {
			throw new ExportError('ASSET_LOAD_FAILED', 'STICKER_LOAD');
		}
	} catch (error) {
		if (error instanceof ExportError && error.code === 'ASSET_LOAD_FAILED') throw error;
		throw new ExportError('ASSET_LOAD_FAILED', 'STICKER_LOAD', error);
	}
}
