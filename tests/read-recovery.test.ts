import { afterEach, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';

afterEach(() => { vi.useRealTimers(); });

it('重试不重叠，重复失败不发刷新或日历同步通知，恢复后只发一次', async () => {
	vi.useFakeTimers();
	const f = fixture();
	const fail = f.files.slice(0, 2);
	let reading = 0, peak = 0, restored = false;
	f.cachedRead.mockImplementation(async file => {
		if (!restored && fail.includes(file)) {
			if (f.index.failedPaths.length >= 2) {
				peak = Math.max(peak, ++reading);
				await new Promise(r => setTimeout(r, 5000));
				reading--;
			}
			throw new Error('offline');
		}
		return f.contents.get(file.path)!;
	});
	await f.index.build();
	const publish = vi.fn();
	f.index.on('updated', publish);
	await vi.advanceTimersByTimeAsync(2100);
	const also = f.index.retryFailed();
	await vi.advanceTimersByTimeAsync(10500);
	await also;
	expect.soft(peak).toBe(1);
	expect.soft(publish).not.toHaveBeenCalled();
	restored = true;
	await f.index.retryFailed();
	expect(publish).toHaveBeenCalledTimes(1);
	f.index.dispose();
});

it('自己写完 A，重新读到 B，再收到 A 的通知不能当回声丢弃', async () => {
	const f = fixture(), file = f.files[0]!;
	await f.index.build();
	const a = f.contents.get(file.path)!;
	await f.index.onCreated(file as never, 'refresh', true);
	f.contents.set(file.path, a.replace('task0', '外部改动'));
	await f.index.onCreated(file as never, 'refresh');
	f.contents.set(file.path, a);
	await f.index.onChanged(file as never, a, f.cache(file));
	expect(f.index.tasksOn('2026-12-22').some(t => t.description === 'task0')).toBe(true);
	f.index.dispose();
});

function fixture() {
	const h = vaultHarness();
	const files = Array.from({ length: 85 }, (_, i) => h.add('task' + i + '.md', '- [ ] task' + i + ' 📅 2026-12-22'));
	const index = new TaskIndex(h.app, () => DEFAULT_SETTINGS);
	return { ...h, index, files };
}

it('一篇读不到时其他批次仍在，自动重试只补失败文件', async () => {
	vi.useFakeTimers();
	const f = fixture();
	f.cachedRead.mockRejectedValueOnce(new Error('EIO'));
	await f.index.build();
	expect(f.index.stats().tasks).toBe(84);
	expect(f.index.failedPaths).toEqual(['task0.md']);
	expect(f.index.ready).toBe(false);
	await vi.advanceTimersByTimeAsync(10_000);
	expect(f.index.stats().tasks).toBe(85);
	expect(f.cachedRead).toHaveBeenCalledTimes(86);
	expect(f.index.ready).toBe(true);
	expect(f.index.failedPaths).toEqual([]);
});

it('重建失败保留上次内容，重试成功读到空白才清空', async () => {
	const f = fixture();
	await f.index.build();
	f.cachedRead.mockRejectedValueOnce(new Error('EIO'));
	await f.index.build();
	expect(f.index.stats().tasks).toBe(85);
	expect(f.index.ready).toBe(false);
	f.contents.set('task0.md', '');
	await f.index.retryFailed();
	expect(f.index.stats().tasks).toBe(84);
	expect(f.index.ready).toBe(true);
});

it('重试晚于 changed 返回时不能覆盖新版本，失败文件删除后不再提示', async () => {
	const f = fixture();
	f.cachedRead.mockRejectedValueOnce(new Error('EIO')).mockRejectedValueOnce(new Error('EIO'));
	await f.index.build();
	const [a,b] = f.files;
	let done!: (s: string) => void;
	f.cachedRead.mockImplementationOnce(() => new Promise<string>(resolve => { done = resolve; }));
	const retry = f.index.retryFailed();
	await vi.waitFor(() => expect(done).toBeDefined());
	await f.index.onChanged(a as never, '- [ ] 更新 📅 2026-12-22', f.cache(a!));
	await f.rawApp.fileManager.trashFile(b!);
	f.index.onDeleted(b!.path, b as never);
	done('');
	await retry;
	expect(f.index.tasksOn('2026-12-22').some(t => t.body.includes('更新'))).toBe(true);
	expect(f.index.failedPaths).toEqual([]);
	expect(f.index.ready).toBe(true);
});
