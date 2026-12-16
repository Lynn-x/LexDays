import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { applyAppearance, clearAppearance, scheduleStyleClass } from '../src/appearance';
import { cleanScheduleStyle, DEFAULT_SETTINGS, migrateSettings } from '../src/settings/defaults';

function documentFixture() {
	const attrs = new Map<string, string>();
	const body = {
		setAttribute: (key: string, value: string) => attrs.set(key, value),
		removeAttribute: (key: string) => attrs.delete(key),
		removeClasses: vi.fn(), addClasses: vi.fn(),
		style: { setProperty: vi.fn(), removeProperty: vi.fn() },
		setCssProps: vi.fn(),
	};
	const doc = { body, getElementById: () => ({ remove: vi.fn() }) } as unknown as Document;
	return { doc, attrs };
}

describe('色板窗口生命周期', () => {
	it('主窗和弹出窗共用属性，切换立即替换，卸载清理', () => {
		const settings = structuredClone(DEFAULT_SETTINGS);
		const windows = [documentFixture(), documentFixture()];
		for (const w of windows) {
			applyAppearance(w.doc, settings, false);
			expect(w.attrs.get('data-lp-palette')).toBe('theme');
		}
		settings.colorPalette = 'chinese';
		for (const w of windows) {
			applyAppearance(w.doc, settings, false);
			expect(w.attrs.get('data-lp-palette')).toBe('chinese');
			clearAppearance(w.doc);
			expect(w.attrs.has('data-lp-palette')).toBe(false);
		}
	});
});

describe('日程块样式', () => {
	it('默认荧光笔；旧设置没有这一项或值不认识时落回默认', () => {
		expect(DEFAULT_SETTINGS.scheduleStyle).toBe('highlighter');
		expect(cleanScheduleStyle(undefined)).toBe('highlighter');
		expect(cleanScheduleStyle('bogus')).toBe('highlighter');
		expect(cleanScheduleStyle('frame')).toBe('frame');
		expect(cleanScheduleStyle('sticky')).toBe('sticky');
		const migrated = migrateSettings({ version: 1 } as Record<string, unknown>, 'zh');
		expect(migrated.scheduleStyle).toBe('highlighter');
		expect(migrateSettings({ scheduleStyle: 'sticky' } as Record<string, unknown>, 'zh').scheduleStyle).toBe('sticky');
	});

	it('切换时先摘掉三种类再挂上当前那一种，卸载时一起摘掉', () => {
		const settings = structuredClone(DEFAULT_SETTINGS);
		const w = documentFixture();
		const body = (w.doc as unknown as { body: { removeClasses: ReturnType<typeof vi.fn>; addClasses: ReturnType<typeof vi.fn> } }).body;
		applyAppearance(w.doc, settings, false);
		expect(body.removeClasses.mock.lastCall![0]).toEqual(expect.arrayContaining(['lp-bs-highlighter', 'lp-bs-frame', 'lp-bs-sticky']));
		expect(body.addClasses.mock.lastCall![0]).toContain('lp-bs-highlighter');
		for (const style of ['frame', 'sticky'] as const) {
			settings.scheduleStyle = style;
			applyAppearance(w.doc, settings, false);
			const on = body.addClasses.mock.lastCall![0] as string[];
			expect(on.filter((c) => c.startsWith('lp-bs-'))).toEqual([`lp-bs-${style}`]);
		}
		clearAppearance(w.doc);
		expect(body.removeClasses.mock.lastCall![0]).toEqual(expect.arrayContaining(['lp-bs-highlighter', 'lp-bs-frame', 'lp-bs-sticky']));
		expect(scheduleStyleClass('nope')).toBe('lp-bs-highlighter');
	});

	it('三套样式都在样式表里，且不写左侧竖条、不写颜色值', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		const start = css.indexOf('---------- 日程块样式');
		const block = css.slice(start, css.indexOf('/* 月历的期间', start));
		for (const cls of ['.lp-bs-highlighter', '.lp-bs-frame', '.lp-bs-sticky']) {
			expect(block).toContain(`${cls} .lp-tl2-b.lp-sbar::before`);
			expect(block).toContain(`${cls} .lp-tl2-b.lp-tl2-task.has-span::before`);
		}
		expect(block).not.toMatch(/border-left\s*:/);
		expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/);
	});
});
