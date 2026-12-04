import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import type LexDaysPlugin from '../src/main';
import { TaskIndex } from '../src/data/index';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { fiveModel } from '../src/stores/five';
import { monthModel } from '../src/stores/month';
import { todayModel } from '../src/stores/today';
import { weekModel } from '../src/stores/week';
import { vaultHarness } from './support/obsidian';

function setup() {
	const h = vaultHarness();
	const settings = initialSettings('zh', false);
	const index = new TaskIndex(h.app, () => settings);
	const plugin = { app: h.app, settings, index, showLunar: () => false } as LexDaysPlugin;
	return { ...h, settings, index, plugin };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 30, 12)); setLang('zh'); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('今日总结跨视图数据', () => {
	it.each([
		['普通正文\n\n下一段\n', ''],
		['## 今日总结\n写下的总结\n', '写下的总结'],
		['## 五年日记\n旧的一句\n', '旧的一句'],
		['## 今日总结\n\n- 交了方案\n- 下午去江边\n\n## 待办\n', '- 交了方案\n- 下午去江边'],
	])('侧栏与周视图只带出总结节：%s', async (content, summary) => {
		const h = setup();
		h.add('日记/2026-11-30.md', content);
		await h.index.build();
		const reads = h.cachedRead.mock.calls.length;
		expect(h.index.dayInfo('2026-11-30')?.ownSummary).toBe(summary);
		expect(todayModel(h.plugin).summary).toBe(summary);
		const days = weekModel(h.plugin, '2026-11-30').days;
		expect(days[0]?.summary).toBe(summary);
		expect(days[1]?.summary).toBe('');
		expect(fiveModel(h.plugin, '2026-11-30').days[0]?.years.at(-1)?.text).toBe(summary);
		expect(h.cachedRead.mock.calls).toHaveLength(reads);
	});
	it('五年视图往年保留正文回退，今年不复制普通正文', async () => {
		const h = setup();
		h.add('日记/2025-11-30.md', '往年正文\n');
		h.add('日记/2026-11-30.md', '今年正文\n');
		await h.index.build();
		expect(h.index.dayInfo('2026-11-30')).toMatchObject({ summary: '今年正文', ownSummary: '' });
		const years = fiveModel(h.plugin, '2026-11-30').days[0]!.years;
		expect(years.find((y) => y.year === 2025)?.text).toBe('往年正文');
		expect(years.at(-1)).toMatchObject({ now: true, text: '' });
	});
	it('修改总结标题后重新解析，正文事件更新也同步两个字段', async () => {
		const h = setup();
		const file = h.add('日记/2026-11-30.md', '普通正文\n\n## 回顾\n写下的总结\n');
		await h.index.build();
		expect(h.index.dayInfo('2026-11-30')).toMatchObject({ summary: '普通正文', ownSummary: '' });
		h.settings.summaryHeading = '## 回顾';
		await h.index.refreshStorageSettings();
		expect(h.index.dayInfo('2026-11-30')).toMatchObject({ summary: '写下的总结', ownSummary: '写下的总结' });
		const content = '更新后的正文\n';
		h.contents.set(file.path, content);
		await h.index.onChanged(file as never, content, h.cache(file));
		expect(h.index.dayInfo('2026-11-30')).toMatchObject({ summary: '更新后的正文', ownSummary: '' });
		expect(todayModel(h.plugin).summary).toBe('');
		expect(weekModel(h.plugin, '2026-11-30').days[0]?.summary).toBe('');
	});
});

describe('月视图期间跨周延续标记', () => {
	it('跨周折行时前一周尾标 contR，后一周首标 contL，单周内两端均为 false', async () => {
		const h = setup();
		for (const d of ['2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17']) {
			h.add(`日记/${d}.md`, '---\ntags: ["期间/跨周出差"]\n---\n');
		}
		h.add('日记/2026-11-18.md', '---\ntags: ["期间/单天"]\n---\n');
		await h.index.build();
		const m = monthModel(h.plugin, '2026-11-15');
		const row1 = m.rows.find((r) => r.days.some((d) => d.date === '2026-11-15'))!;
		const row2 = m.rows.find((r) => r.days.some((d) => d.date === '2026-11-16'))!;
		expect(row1.spans.find((s) => s.name === '跨周出差')).toMatchObject({ start: 5, end: 6, contL: false, contR: true });
		expect(row2.spans.find((s) => s.name === '跨周出差')).toMatchObject({ start: 0, end: 1, contL: true, contR: false });
		expect(row2.spans.find((s) => s.name === '单天')).toMatchObject({ start: 2, end: 2, contL: false, contR: false });
	});
});
