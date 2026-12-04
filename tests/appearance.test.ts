import { describe, expect, it, vi } from 'vitest';
import { applyAppearance, clearAppearance } from '../src/appearance';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';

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
