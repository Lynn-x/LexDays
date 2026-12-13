// 拖选新建期间的分类色点：设置「色块点选显示分类名称」关时只有色点，开时每个色点后跟分类名称。
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/views/TodayView', () => ({ TODAY_VIEW: 'today', TodayView: class {} }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));
vi.mock('../src/tour/TourOverlay.svelte', () => ({ default: {} }));
import type { PluginManifest } from 'obsidian';
import type { Component } from 'svelte';
import { render } from 'svelte/server';
import LexDaysPlugin from '../src/main';
import { DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION, type LexDaysSettings } from '../src/settings/defaults';
import { colorsGroup } from '../src/settings/groups';
import { LexDaysSettingTab } from '../src/settings/tab';
import { vaultHarness } from './support/obsidian';
import { setLang, t } from '../src/i18n';

vi.stubGlobal('$state', <T>(value: T) => value);
const { pending, startPending, togglePendingCategory, cancelPending, commitPending } = await import('../src/views/range.svelte');
const PendingInput = (await import('../src/views/planner/PendingInput.svelte')).default as unknown as Component<{ plugin: LexDaysPlugin; width?: string }>;

function fixture(patch: Partial<LexDaysSettings> = {}) {
	const settings = { ...structuredClone(DEFAULT_SETTINGS), ...patch };
	const actions = { addSpan: vi.fn(() => Promise.resolve(true)) };
	const plugin = { settings, actions, projects: { spanCategory: () => null } } as unknown as LexDaysPlugin;
	return { plugin, settings, actions, html: () => render(PendingInput, { props: { plugin } }).body };
}
const buttons = (html: string) => html.match(/<button[\s\S]*?<\/button>/g) ?? [];
beforeEach(() => { vi.clearAllMocks(); cancelPending(); setLang('zh'); });

describe('设置：色块点选显示分类名称', () => {
	it.each(['zh', 'en'] as const)('%s 首装和兼容默认都是关', (lang) => {
		expect(DEFAULT_SETTINGS.showCategoryDotLabel).toBe(false);
		expect(initialSettings(lang, false).showCategoryDotLabel).toBe(false);
	});
	it.each([undefined, null, 0, 1, 'true', 'false', [], {}])('旧设置缺这一项或值是 %j 时按关', (value) => {
		expect(migrateSettings({ version: 12, showCategoryDotLabel: value }).showCategoryDotLabel).toBe(false);
		expect(migrateSettings({ version: 6 }).showCategoryDotLabel).toBe(false);
	});
	it('明确打开或关闭的值升级后保留，迁移幂等且不改输入', () => {
		for (const value of [true, false]) {
			const saved = { version: 12, showCategoryDotLabel: value, inkScale: 125 }, before = structuredClone(saved);
			const next = migrateSettings(saved);
			expect(next).toMatchObject({ ...saved, version: SETTINGS_VERSION }); expect(saved).toEqual(before); expect(migrateSettings(next)).toEqual(next);
		}
	});
	it('开关放在「颜色与分类」组的最后，中英文都有标题和说明', () => {
		const f = fixture();
		const items = (colorsGroup(f.plugin) as unknown as { items: { name: string; desc?: string; control?: { type: string; key: string } }[] }).items;
		const row = items[items.length - 1]!;
		expect(row).toMatchObject({ name: '色块点选显示分类名称', desc: '拖选新建期间时，在每个分类色点后同时显示对应的分类名称',
			control: { type: 'toggle', key: 'showCategoryDotLabel' } });
		setLang('en');
		expect(t(row.name)).toBe('Show category names in dot picker');
		expect(t(row.desc!)).toBe('Display each category name next to its color dot when creating a span');
	});
	it('设置页读写这个开关，保存后重新加载保持', async () => {
		vi.stubGlobal('activeDocument', {});
		const h = vaultHarness(), plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
		(plugin as unknown as { data: unknown }).data = { version: 12, overdueSince: '2026-11-26' };
		await plugin.loadSettings();
		const tab = new LexDaysSettingTab(h.app, plugin);
		expect(tab.getControlValue('showCategoryDotLabel')).toBe(false);
		await tab.setControlValue('showCategoryDotLabel', true);
		expect((plugin as unknown as { data: Record<string, unknown> }).data.showCategoryDotLabel).toBe(true);
		await plugin.loadSettings();
		expect(plugin.settings.showCategoryDotLabel).toBe(true);
	});
});

describe('新建期间的分类色点', () => {
	it('开关关：只有色点，没有名称文字，名称留在悬停提示和读屏标签里', () => {
		const f = fixture(); startPending(['2026-12-04', '2026-12-05'], f.plugin);
		const html = f.html(), dots = buttons(html);
		expect(dots).toHaveLength(f.settings.categories.length);
		expect(html).not.toContain('has-label'); expect(html).not.toContain('lp-pending-dot-name');
		for (const [i, cat] of f.settings.categories.entries()) {
			expect(dots[i]).toContain(`lp-pending-dot lp-pc-${cat.color}`);
			expect(dots[i]).toContain(`aria-label="${cat.name}"`); expect(dots[i]).toContain(`title="${cat.name}"`);
			expect(dots[i]).toMatch(/><\/button>$/);
		}
	});
	it('开关开：每个色点后面跟着用户设置的分类名称，改了名跟着变', () => {
		const f = fixture({ showCategoryDotLabel: true }); f.settings.categories[0]!.name = '办公';
		startPending(['2026-12-04', '2026-12-05'], f.plugin);
		const html = f.html(), dots = buttons(html);
		expect(dots).toHaveLength(f.settings.categories.length);
		expect(html).toMatch(/class="lp-pending-cats has-label"/);
		for (const [i, cat] of f.settings.categories.entries()) {
			expect(dots[i]).toContain(`lp-pc-${cat.color}`); expect(dots[i]).toContain('has-label');
			expect(dots[i]).toContain(`<i class="lp-pending-dot-mark" aria-hidden="true"></i><span class="lp-pending-dot-name">${cat.name}</span>`);
			expect(dots[i]).toContain(`aria-label="${cat.name}"`); expect(dots[i]).not.toContain('title=');
		}
		expect(dots[0]).toContain('>办公</span>');
	});
	it.each([false, true])('显示名称=%s：选中态、再点取消、一次提交都一样', async (showCategoryDotLabel) => {
		const f = fixture({ showCategoryDotLabel }); startPending(['2026-12-04', '2026-12-05'], f.plugin);
		const pressed = () => buttons(f.html()).map((b) => /aria-pressed="true"/.test(b) && /is-active/.test(b));
		expect(pressed()).toEqual([false, false, false]);
		togglePendingCategory('生活');
		expect(pressed()).toEqual([false, true, false]); expect(pending.color).toBe('green');
		togglePendingCategory('生活');
		expect(pressed()).toEqual([false, false, false]); expect(pending.color).toBe('gray');
		togglePendingCategory('工作'); pending.value = '出差';
		await commitPending(f.plugin);
		expect(f.actions.addSpan).toHaveBeenCalledTimes(1);
		expect(f.actions.addSpan).toHaveBeenCalledWith('出差', ['2026-12-04', '2026-12-05'], '工作');
	});
	it('没有分类时不画色点，输入框还在', () => {
		const f = fixture({ showCategoryDotLabel: true, categories: [] }); startPending(['2026-12-04'], f.plugin);
		const html = f.html();
		expect(buttons(html)).toHaveLength(0); expect(html).not.toContain('lp-pending-cats'); expect(html).toContain('class="lp-pending lp-ink"');
	});
	it('点色点不让输入框失焦：色点和色点区都拦 mousedown；名称字号走阶梯', () => {
		const src = readFileSync('src/views/planner/PendingInput.svelte', 'utf8');
		expect(src.match(/onmousedown=\{keepFocus\}/g)).toHaveLength(2);
		expect(src).toMatch(/function keepFocus\(e: MouseEvent\) \{\s*e\.preventDefault\(\);/);
		const css = readFileSync('src/styles.src.css', 'utf8');
		const rule = css.slice(css.indexOf('button.lp-pending-dot.has-label:not(.clickable-icon),'));
		expect(rule.slice(0, rule.indexOf('}'))).toContain('font-size: var(--lp-t-meta)');
	});
});
