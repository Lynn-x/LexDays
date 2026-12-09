import { describe, expect, it } from 'vitest';
import { exportThemeCss, fontWeightsMatch, stripExternalCssUrls } from '../src/data/export/styles';

describe('third-party styles in isolated exports', () => {
	it.each([
		['normal', '400', true], ['700', 'bold', true], ['', 'normal', true],
		['100 900', '100   900', true], ['normal bold', '400 700', true],
		['400', '700', false], ['100 900', '100 700', false], ['700', '100 900', false],
	])('matches loaded weight %s to stylesheet descriptor %s: %s', (loaded, declared, matches) => {
		expect(fontWeightsMatch(loaded, declared)).toBe(matches);
	});
	it('drops external imports and font faces rather than reloading installed theme resources', () => {
		const rules = ['@import url("https://example.invalid/theme.css");', '@font-face { font-family: Raveo; src: url(public/fonts/missing.woff2); }', '.theme-light { --background-primary: white; background: url("app://obsidian.md/missing.png"); }'].map((cssText) => ({ cssText }));
		const css = exportThemeCss(rules as unknown as CSSRuleList);
		expect(css).toBe('.theme-light { --background-primary: white; background: none; }');
	});
	it('keeps embedded fonts/images and local watercolor defs, strips all other protocols', () => {
		expect(stripExternalCssUrls('url("data:image/svg+xml,<svg>(a)</svg>") url(#marker) url(app://x) url(https://x) url(blob:x) url(./x)')).toBe('url("data:image/svg+xml,<svg>(a)</svg>") url("#marker") none none none none');
	});
});
