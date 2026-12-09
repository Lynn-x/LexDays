import { ExportError, type ExportFailureReason } from '../../domain/exportPages';

/** Chromium may suspend animation frames in minimized/occluded windows. */
export function waitForExportFrame(win: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame' | 'setTimeout' | 'clearTimeout'>): Promise<void> {
	return new Promise((resolve) => {
		const finish = () => { win.clearTimeout(timer); win.cancelAnimationFrame(frame); resolve(); };
		const timer = win.setTimeout(finish, 32);
		const frame = win.requestAnimationFrame(finish);
	});
}

/** Bound browser callbacks as well as promises; always clear the watchdog. */
export async function exportDeadline<T>(work: Promise<T>, reason: ExportFailureReason, ms = 5000, cancel?: () => void): Promise<T> {
	let timer: number | undefined;
	try {
		return await Promise.race([work, new Promise<never>((_, reject) => {
			timer = window.setTimeout(() => { cancel?.(); reject(new ExportError('RASTER_FAILED', reason)); }, ms);
		})]);
	} finally { window.clearTimeout(timer); }
}
