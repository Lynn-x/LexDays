import { expect, it, onTestFinished, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { vaultHarness } from './support/obsidian';
import type LexDaysPlugin from '../src/main';
import { TaskIndex } from '../src/data/index';
import { loadTrips } from '../src/data/travel';
import * as features from '../src/domain/features';
import { loadYearNotes } from '../src/stores/year';
import { loadWeeklyNote } from '../src/stores/week';
import { loadMonthlyGoals } from '../src/stores/month';
import { initialSettings } from '../src/settings/defaults';

function fixture() {
	const h = vaultHarness();
	const settings = initialSettings('zh', false);
	const index = new TaskIndex(h.app, () => settings);
	const plugin = { app: h.app, index, settings } as LexDaysPlugin;
	return { ...h, index, plugin };
}

it('一趟旅行读取失败仍显示其他旅行和上次成功的内容，重试后恢复', async () => {
	const flag = vi.spyOn(features, 'TRAVEL_AVAILABLE', 'get').mockReturnValue(true);
	onTestFinished(() => flag.mockRestore());
	const f = fixture();
	const a = f.add('旅行/A.md', '---\n开始: 2026-03-01\n---\n');
	f.add('旅行/B.md', '---\n开始: 2026-04-01\n---\n');
	const original = await loadTrips(f.plugin);
	a.stat.mtime++;
	f.cachedRead.mockRejectedValueOnce(new Error('EIO'));
	const missing: string[] = [];
	expect(await loadTrips(f.plugin, missing)).toEqual(original);
	expect(missing).toEqual([a.path]);
	f.contents.set(a.path, '---\n开始: 2026-06-01\n---\n');
	expect((await loadTrips(f.plugin, [])).map(t => t.start)).toEqual(['2026-04-01','2026-06-01']);
});

it('跨月读失败只保留出错月份，其余月份继续更新', async () => {
	const f = fixture();
	await f.index.build();
	const jan = f.add(f.index.periodicPath('monthly','2026-01-01'), '## 本月总结\n一月');
	const feb = f.add(f.index.periodicPath('monthly','2026-02-01'), '## 本月总结\n二月');
	const old = await loadYearNotes(f.plugin, 2026, []);
	f.cachedRead.mockRejectedValueOnce(new Error('EIO'));
	f.contents.set(feb.path, '## 本月总结\n更新');
	const missing: string[] = [];
	const next = await loadYearNotes(f.plugin, 2026, missing);
	expect(next[0]).toEqual(old[0]);
	expect(next[1]?.sentence).toContain('更新');
	expect(missing).toEqual([jan.path]);
});

it.each(['weekly','monthly'] as const)('%s 上次成功内容只供显示，导出不吞错，真正空白可清空', async kind => {
	const f = fixture();
	const d = '2026-12-01';
	await f.index.build();
	const file = f.add(f.index.periodicPath(kind,d), '## 本周重点\n- A\n## 本月目标\n- B');
	const load = (missing?: string[]) => kind === 'weekly'
		? loadWeeklyNote(f.plugin, d, { missing }) : loadMonthlyGoals(f.plugin, d, missing);
	const old = await load([]);
	f.cachedRead.mockRejectedValueOnce(new Error('EIO')).mockRejectedValueOnce(new Error('EIO'));
	const missing: string[] = [];
	expect(await load(missing)).toEqual(old);
	expect(missing).toEqual([file.path]);
	await expect(load()).rejects.toThrow('EIO');
	f.contents.set(file.path, '');
	expect(await load([])).not.toEqual(old);
});
