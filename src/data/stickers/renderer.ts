import { hasAlpha, renderPhoto, type RenderJob, type RenderResult } from './cutout';
import type { OptionalDownloads } from './downloads';

declare const STICKER_WORKER: string;
declare const LEXDAYS_WORKER_BUILD: boolean;

/** Exactly one render at a time, also for previews. No borrowed photo buffers are detached. */
export class StickerRenderer {
	private queue = Promise.resolve();
	private worker?: Worker;
	private reject?: (e: Error) => void;
	private disposed = false;
	constructor(private downloads: OptionalDownloads) {}

	run(job: RenderJob, allowModel: boolean) {
		const pending = this.queue.then(async () => {
			if (this.disposed) throw new Error('Cancelled');
			if (allowModel && !job.manualMask && job.style !== 'original' && !hasAlpha(job.photo)) {
				const json = await this.downloads.read('cutout-u2netp-fp16', 'model.json');
				const weights = json && await this.downloads.read('cutout-u2netp-fp16', 'weights.bin');
				if (json && weights) job.model = { json, weights };
			}
			if (this.disposed) throw new Error('Cancelled');
			// Direct execution is for unbundled environments. Production keeps one copy of the engine in the worker.
			if (typeof LEXDAYS_WORKER_BUILD === 'undefined') return renderPhoto(job);
			if (typeof Worker === 'undefined') throw new Error('Worker unavailable');
			if (!this.worker) {
				const url = URL.createObjectURL(new Blob([STICKER_WORKER], { type: 'text/javascript' }));
				try { this.worker = new Worker(url); }
				finally { URL.revokeObjectURL(url); }
			}
			const worker = this.worker;
			return new Promise<RenderResult>((resolve, reject) => {
				this.reject = reject;
				worker.onmessage = (event: MessageEvent<RenderResult | null>) => {
					this.reject = undefined;
					if (event.data) resolve(event.data); else reject(new Error('Image unavailable'));
				};
				worker.onerror = () => {
					worker.terminate(); this.worker = undefined; this.reject = undefined;
					reject(new Error('Worker unavailable'));
				};
				worker.postMessage(job);
			});
		});
		this.queue = pending.then(() => {}, () => {});
		return pending;
	}
	dispose() {
		this.disposed = true;
		this.worker?.terminate(); this.reject?.(new Error('Cancelled'));
	}
}
