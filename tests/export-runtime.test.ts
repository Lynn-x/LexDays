import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportDeadline, waitForExportFrame } from '../src/data/export/runtime';
import { canvasBytes, exportSvgText } from '../src/data/export/raster';
import { exportErrorMessage } from '../src/data/export/service';
import { setLang } from '../src/i18n';
vi.mock('obsidian', () => ({ Platform: { isDesktopApp: false } }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setLang('zh'); });
const timers = () => ({ setTimeout: (cb: TimerHandler, ms?: number) => Number(setTimeout(cb as () => void, ms)), clearTimeout: (id?: number) => clearTimeout(id) });
describe('export layout in an occluded window', () => {
	it('continues after 32 ms when Chromium suspends animation frames and cancels the pending frame', async () => {
		vi.useFakeTimers();
		const win = { ...timers(), requestAnimationFrame: vi.fn(() => 42), cancelAnimationFrame: vi.fn() };
		const done = vi.fn();
		const task = waitForExportFrame(win).then(done);
		await vi.advanceTimersByTimeAsync(32);
		await task;
		expect(done).toHaveBeenCalledOnce();
		expect(win.cancelAnimationFrame).toHaveBeenCalledWith(42);
		expect(vi.getTimerCount()).toBe(0);
	});
	it('clears the fallback when the foreground frame arrives first', async () => {
		vi.useFakeTimers();
		let frame!: FrameRequestCallback;
		const task = waitForExportFrame({ ...timers(), requestAnimationFrame: (cb) => { frame = cb; return 7; }, cancelAnimationFrame: vi.fn() });
		frame(1);
		await task;
		expect(vi.getTimerCount()).toBe(0);
	});
	it('times out a suspended browser callback, cancels its resource and retains the reason', async () => {
		vi.useFakeTimers(); vi.stubGlobal('window', timers());
		const cancel = vi.fn();
		const task = exportDeadline(new Promise(() => {}), 'IMAGE_TIMEOUT', 5000, cancel);
		const assertion = expect(task).rejects.toMatchObject({ reason: 'IMAGE_TIMEOUT' });
		await vi.advanceTimersByTimeAsync(5000);
		await assertion;
		expect(cancel).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});
	it('preserves tainted canvas errors as the cause and gives a readable bilingual reason', async () => {
		vi.stubGlobal('window', timers());
		const cause = new Error('SecurityError: Tainted canvas');
		const error = await canvasBytes({ toBlob: () => { throw cause; } } as unknown as HTMLCanvasElement, 'image/png').catch((e: unknown) => e);
		expect(error).toMatchObject({ cause, reason: 'IMAGE_SAVE' });
		expect(exportErrorMessage(error)).toBe('无法导出此页面：图片无法保存');
		setLang('en');
		expect(exportErrorMessage(error)).toBe('Cannot export this page: the image cannot be saved');
	});
	it('removes illegal XML controls and lone surrogates while preserving Chinese and emoji', () => {
		const serializer = { serializeToString: () => '导出\u0000\u000b\ud800 😀\udc00\n\t' } as unknown as XMLSerializer;
		expect(exportSvgText({} as Element, serializer)).toBe('导出 😀\n\t');
	});
});
