import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/views/TodayView', () => ({ TODAY_VIEW: 'lexdays-today', TodayView: class {} }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'lexdays-planner', PlannerView: class {} }));
import type LexDaysPlugin from '../src/main';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { fiveModel } from '../src/stores/five';
import { monthModel } from '../src/stores/month';
import { todayModel } from '../src/stores/today';
import { weekModel } from '../src/stores/week';
import { vaultHarness } from './support/obsidian';
import { render } from 'svelte/server';
import SummaryLines from '../src/views/SummaryLines.svelte';
import type { Component } from 'svelte';
vi.stubGlobal('$state', <T>(value: T) => value);
const DayCell = (await import('../src/views/planner/DayCell.svelte')).default as unknown as Component<Record<string, unknown>>;
const Five = (await import('../src/views/planner/Five.svelte')).default as unknown as Component<Record<string, unknown>>;
const Today = (await import('../src/views/today/Today.svelte')).default as unknown as Component<Record<string, unknown>>;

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

describe('总结按 Markdown 渲染（各视图共用 SummaryLines）', () => {
	const viewSetup = () => {
		const h = setup();
		Object.assign(h.app.metadataCache, { getFirstLinkpathDest: () => null });
		Object.assign(h.plugin, { projects: new Projects(h.app) });
		return h;
	};
	const BOLD_SUMMARY = '**周末去河边散步，买了一束花。 **';
	const LIST = [`- ${BOLD_SUMMARY}`, '  - 子点 ==高亮== 和 `code`', '1. 有序 [[周会|结论]] #工作', '> 引一句 ~~划掉~~ *斜*', '', '另起一段 \\*星号\\*'].join('\n');
	const tags = (html: string) => html.replace(/<!--[^>]*-->/g, '');
	const html = (text: string, readonly: boolean) => tags(render(SummaryLines, { props: { plugin: viewSetup().plugin, text, sourcePath: '日记/2026-11-30.md', source: 'lexdays-planner', readonly } }).body);

	it('句末空格不影响单行总结渲染为 <strong>，不露 **', () => {
		const out = html(BOLD_SUMMARY, false);
		expect(out).toContain('<strong class="lp-md-strong">周末去河边散步，买了一束花。</strong>');
		expect(out).not.toContain('*');
		expect(out).not.toContain('lp-sum-li');
	});
	it.each([false, true])('分点、子点、有序、引用、多段、行内格式都画出来（readonly=%s）', (readonly) => {
		const out = html(LIST, readonly);
		expect(out).toContain('<strong class="lp-md-strong">周末去河边散步，买了一束花。</strong>');
		expect(out).toContain('<mark class="lp-md-mark">高亮</mark>');
		expect(out).toContain('<code class="lp-md-code">code</code>');
		expect(out).toContain('<del class="lp-md-del">划掉</del>');
		expect(out).toContain('<em class="lp-md-em">斜</em>');
		expect(out).toContain('<span class="lp-sum-no">1.</span>');
		expect(out).toMatch(/class="lp-sum-li[^"]*is-quote/);
		expect(out).toMatch(/class="lp-sum-li[^"]*is-gap/);
		expect(out).toMatch(/class="lp-sum-li[^"]*is-bullet[^"]*is-sub/);
		expect(out).toContain('另起一段 *星号*');
		expect(out).not.toContain('**');
		expect(out).not.toContain('==');
		// 导出不挂交互：内链不是可点的 role=link，也没有 <a>
		if (readonly) { expect(out).not.toContain('role="link"'); expect(out).not.toContain('<a '); }
		else expect(out).toContain('role="link"');
	});
	it('周八格（导出 readonly）、侧栏「今天」、五年视图都走同一套渲染', async () => {
		const h = viewSetup();
		h.add('日记/2026-11-30.md', `## 今日总结\n${BOLD_SUMMARY}\n`);
		await h.index.build();
		const day = weekModel(h.plugin, '2026-11-30').days[0]!;
		const cell = tags(render(DayCell, { props: { plugin: h.plugin, day, readonly: true } }).body);
		expect(cell).toContain('<strong class="lp-md-strong">周末去河边散步，买了一束花。</strong>');
		const today = tags(render(Today, { props: { plugin: h.plugin } }).body);
		expect(today).toContain('<strong class="lp-md-strong">周末去河边散步，买了一束花。</strong>');
		const five = tags(render(Five, { props: { plugin: h.plugin, anchor: '2026-11-30', tick: 0 } }).body);
		expect(five).toContain('<strong class="lp-md-strong">周末去河边散步，买了一束花。</strong>');
		expect(five).not.toContain(BOLD_SUMMARY);
	});
});
