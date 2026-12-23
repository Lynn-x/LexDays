import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createExportContainer } from '../src/data/export/stage';
import { exportThemeCss, fontWeightsMatch, stripExternalCssUrls } from '../src/data/export/styles';

describe('third-party styles in isolated exports', () => {
	it('does not copy body --lp-export-* layout dimensions inline so portrait year CSS overrides apply', async () => {
		const inline = new Map<string, string>();
		const styleObj = (seed: Record<string, string> = {}) => {
			const map = new Map(Object.entries(seed));
			return Object.assign([...map.keys()], {
				getPropertyValue: (k: string) => map.get(k) ?? '',
				setProperty: (k: string, v: string) => { map.set(k, v); },
			});
		};
		const childComputed = styleObj({
			'--color-base-00': '#ffffff',
			'--text-normal': '#222222',
			'--lp-export-width': '1600px',
			'--lp-export-height': '1131px',
			'--lp-export-print-scale': '.7015748031',
		});
		const childDoc = {
			defaultView: { getComputedStyle: () => childComputed },
			body: { className: '', classList: { remove: () => {}, add: () => {} }, setAttribute: () => {}, style: styleObj() },
			head: { appendChild: () => {} },
			createElement: () => ({ textContent: '' }),
		};
		const doc = {
			body: {
				className: 'theme-dark',
				classList: { contains: (c: string) => c === 'theme-dark' },
				dataset: { lpPalette: 'watercolor' },
				attributes: [],
				style: styleObj(),
				appendChild: () => {},
			},
			styleSheets: [],
			createElement: (tag: string) => tag === 'iframe'
				? { className: '', setAttribute: () => {}, remove: () => {}, contentDocument: childDoc }
				: {
					className: '',
					dataset: {} as Record<string, string>,
					setAttribute: () => {},
					remove: () => {},
					style: {
						setProperty: (k: string, v: string) => { inline.set(k, v); },
						getPropertyValue: (k: string) => inline.get(k) ?? '',
					},
				},
		} as unknown as Document;
		const host = await createExportContainer(doc, 'light');
		expect(inline.get('--color-base-00')).toBe('#ffffff');
		expect(inline.has('--lp-export-width')).toBe(false);
		expect(inline.has('--lp-export-height')).toBe(false);
		expect(inline.has('--lp-export-print-scale')).toBe(false);
		host.dispose();
	});
	it('assigns named landscape and portrait pages per sheet with the proven print scale', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).toMatch(/@page lp-export-portrait\s*\{\s*size: A4 portrait; margin: 0;/);
		expect(css).toMatch(/\.lp-export-sheet\s*\{\s*page: lp-export;/);
		expect(css).toContain('.lp-export-sheet.is-portrait { page: lp-export-portrait; }');
		expect(css.match(/\.lp-export-print\.print\s*\{([^}]+)\}/)![1]).not.toMatch(/\bpage:/);
		expect(Number(/--lp-export-print-scale:\s*([\d.]+)/.exec(css)![1]) * 1600).toBeLessThanOrEqual(297 / 25.4 * 96);
		expect(css).toContain('--lp-export-print-scale: .7015748031;');
		expect(css.match(/\.lp-export\[data-lp-export-kind="year"\]\s*\{([^}]+)\}/)![1]).toMatch(/--lp-export-width: 1131px;[\s\S]*--lp-export-height: 1600px;/);
	});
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

describe('日程块样式跟着导出走', () => {
	it.each([['current', 'theme-dark lp-bs-frame planner-fold', 'lp-export theme-dark lp-bs-frame'], ['current', 'theme-light lp-bs-sticky', 'lp-export theme-light lp-bs-sticky'], ['current', 'theme-dark', 'lp-export theme-dark']] as const)(
		'%s 导出：body「%s」→ 导出容器「%s」', async (theme, bodyClass, expected) => {
			let made: { className: string } | null = null;
			const doc = {
				body: {
					className: bodyClass,
					classList: { contains: (c: string) => bodyClass.split(' ').includes(c) },
					dataset: { lpPalette: 'mist' },
					appendChild: () => {},
				},
				createElement: () => (made = { className: '', dataset: {} as Record<string, string>, setAttribute: () => {}, remove: () => {} } as unknown as { className: string }),
			} as unknown as Document;
			const host = await createExportContainer(doc, theme);
			expect(made!.className).toBe(expected);
			host.dispose();
		});
});

describe('跨中缝期间与日程层级防遮挡（Item 220）', () => {
	const css = readFileSync('src/styles.src.css', 'utf8');
	const ruleBody = (selector: RegExp) => {
		const m = css.match(new RegExp(`${selector.source}\\s*\\{([^}]+)\\}`));
		expect(m, `missing rule for ${selector}`).not.toBeNull();
		return m![1]!;
	};

	it('周时间轴全天区背景保持透明混合，不得使用不透明纸色遮挡右半页跨中缝色带', () => {
		const body = ruleBody(/\.lp-tl2-day:where\(:not\(\.lp-tl2-week\)\)\s*>\s*\.lp-tl2-allday/);
		expect(body).toMatch(/color-mix\(in oklab,\s*var\(--text-normal\)\s*2%,\s*transparent\)/);
		expect(body).not.toMatch(/--lp-page|--background-primary/);
	});

	it('跨中缝期间、折痕积墨、文字、内联输入与跨天日程保持严格递增的 z-index 层级', () => {
		const band = ruleBody(/\.lp-wspan:not\(\.is-blank\)::before,\s*\.lp-span\.lp-hl::before/);
		const foldInk = ruleBody(/\.lp-wspan\.has-fold::after/);
		const spanText = ruleBody(/\.lp-wspan span/);
		const hlText = ruleBody(/\.lp-span\.lp-hl\s*>\s*span/);
		const pendingInput = ruleBody(/\.lp-wspan\s*>\s*input\[type='text'\]\.lp-pending/);
		const hlPendingInput = ruleBody(/\.lp-span\.lp-hl\s*>\s*input\[type='text'\]\.lp-pending/);
		const pendingWrap = ruleBody(/\.lp-pending-wrap/);
		const pendingBar = ruleBody(/\.lp-pending-bar/);
		const wideSched = ruleBody(/\.lp-sched\.lp-sbar\.lp-sbar-wide/);

		const zOf = (body: string) => Number(/\bz-index:\s*(\d+)/.exec(body)?.[1]);
		expect(zOf(band)).toBe(1);
		expect(zOf(foldInk)).toBe(1);
		expect(zOf(wideSched)).toBe(1);
		expect(zOf(spanText)).toBe(2);
		expect(zOf(hlText)).toBe(2);
		expect(zOf(pendingInput)).toBe(3);
		expect(zOf(hlPendingInput)).toBe(3);
		expect(zOf(pendingWrap)).toBe(3);
		expect(zOf(pendingBar)).toBe(3);
	});

	it('过去日期 .is-past 不对 .lp-tl2-day / .lp-tl2-allday / .lp-wspan 施加 opacity 或 filter', () => {
		const pastRules = [...css.matchAll(/([^{}]*\.lp-tl2-day\.is-past[^{}]*)\{([^}]+)\}/g)];
		expect(pastRules.length).toBeGreaterThan(0);
		for (const [, sel, body] of pastRules) {
			if (!/\b(opacity|filter)\s*:/.test(body!)) continue;
			const trimmed = sel!.trim();
			expect(trimmed).not.toMatch(/\.lp-tl2-day\.is-past(?::hover)?$/);
			expect(trimmed).not.toMatch(/\.lp-tl2-allday|\.lp-wspan/);
		}
	});

	it('跨天期间的 ::before / ::after / 宽标题 span 透传指针事件，让右键命中当天自己的列', () => {
		expect(ruleBody(/\.lp-wspan:not\(\.is-blank\)::before,\s*\.lp-span\.lp-hl::before/)).toMatch(/pointer-events:\s*none/);
		expect(ruleBody(/\.lp-wspan\.has-fold::after/)).toMatch(/pointer-events:\s*none/);
		expect(ruleBody(/\.lp-wspan\.is-wide\s*>\s*span/)).toMatch(/pointer-events:\s*none/);
	});

	it('周八格跨天日程 .lp-sbar-wide 直接取跨格总宽并沿用内部省略，不再 overflow: visible 飞出', () => {
		const wide = ruleBody(/\.lp-sched\.lp-sbar\.lp-sbar-wide/);
		expect(wide).toMatch(/box-sizing:\s*border-box/);
		expect(wide).toMatch(/width:\s*calc\(100%\s*\+\s*var\(--lp-ext\)\)/);
		expect(wide).not.toMatch(/overflow:\s*visible/);
		expect(css).not.toMatch(/\.lp-sched\.lp-sbar\.lp-sbar-wide::before\s*\{/);
		expect(css).not.toMatch(/\.lp-sched\.lp-sbar\.lp-sbar-wide\s+\.t\s*\{[^}]*overflow:\s*visible/);
	});

	it('导出舞台保留月视图荧光笔外层 overflow: visible，仅裁内层文字，并锁住跨天日程 .lp-mbar / .lp-sbar-wide 防溢出', () => {
		const hlSpan = ruleBody(/\.lp-span\.lp-hl\s*>\s*span/);
		expect(hlSpan).toMatch(/display:\s*inline-block/);
		expect(hlSpan).toMatch(/max-width:\s*100%/);
		expect(hlSpan).toMatch(/overflow:\s*hidden/);
		expect(hlSpan).toMatch(/text-overflow:\s*ellipsis/);

		expect(css).not.toMatch(/\.lp-export-stage\s+\.lp-span,/);
		const guard = ruleBody(/\.lp-export-stage\s+\.lp-tl2-in,\s*[\s\S]*?\.lp-export-stage\s+\.lp-sbar-wide\s+\.t/);
		expect(guard).toMatch(/overflow:\s*hidden\s*!important/);
		expect(css).toContain('.lp-export-stage .lp-span:not(.lp-hl),');
		expect(css).toContain('.lp-export-stage .lp-span.lp-hl > span,');
		expect(css).toContain('.lp-export-stage .lp-mbar,');
		expect(css).toContain('.lp-export-stage .lp-mbar .t,');
		expect(css).toContain('.lp-export-stage .lp-sbar-wide,');
	});

	it('拖选新建期间跨中缝延伸类按 --lp-fold 对接，且 DayCell 仅在首格放输入框、跨排新排起点放只读预览、同排后续格不重复文字', () => {
		expect(ruleBody(/\.lp-wspan\.is-new\.is-fold-l/)).toMatch(/--lp-x0:\s*calc\(var\(--lp-fold\)\s*\/\s*-2\)/);
		expect(ruleBody(/\.lp-wspan\.is-new\.is-fold-r/)).toMatch(/--lp-x1:\s*calc\(var\(--lp-fold\)\s*\/\s*-2\)/);
		const previewWrap = ruleBody(/\.lp-pending-wrap\.is-preview/);
		expect(previewWrap).toMatch(/width:\s*100%/);
		expect(previewWrap).toMatch(/overflow:\s*hidden/);
		const previewSpan = ruleBody(/\.lp-pending-wrap\.is-preview\s*>\s*span/);
		expect(previewSpan).toMatch(/white-space:\s*nowrap/);
		expect(previewSpan).toMatch(/overflow:\s*hidden/);
		expect(previewSpan).toMatch(/text-overflow:\s*ellipsis/);
		expect(previewSpan).toMatch(/pointer-events:\s*none/);

		const dayCell = readFileSync('src/views/planner/DayCell.svelte', 'utf8');
		const pendingBranch = dayCell.match(/\{#if day\.date === ds\[0\]\}([\s\S]*?)\{\/if\}/);
		expect(pendingBranch, 'missing pending day branch in DayCell.svelte').not.toBeNull();
		const [firstBranch, previewBranch, extraBranch] = pendingBranch![1]!.split(/\{:else\b/);
		expect(firstBranch).toContain('<PendingInput');
		expect(firstBranch).toContain('pendingSpanWidth');
		expect(previewBranch).toMatch(/^\s*if pendingSeg\?\.isSegStart\}/);
		expect(previewBranch).toContain('lp-pending-wrap is-preview');
		expect(previewBranch).toContain('style:width={pendingSpanWidth(pendingSeg)}');
		expect(previewBranch).toContain('pending.value');
		expect(extraBranch).toBeUndefined();
		expect(dayCell.match(/pending\.value/g)).toHaveLength(1);
		expect(dayCell).toContain('class:is-fold-l=');
		expect(dayCell).toContain('class:is-fold-r=');
		expect(dayCell).toContain('WEEK_GRID_LAYOUT');

		const timeline = readFileSync('src/views/planner/WeekTimeline.svelte', 'utf8');
		expect(timeline).toContain('WEEK_TIMELINE_LAYOUT');
		const planner = readFileSync('src/views/planner/Planner.svelte', 'utf8');
		expect(planner).toContain('WEEK_GRID_LAYOUT');
	});
});
