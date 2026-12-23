import { readFileSync } from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import type LexDaysPlugin from '../src/main';
import type { PlannerView } from '../src/views/PlannerView';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { MOODS, moodSticker, stickerTilt } from '../src/domain/mood';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { fiveModel } from '../src/stores/five';
import { monthModel } from '../src/stores/month';
import { vaultHarness } from './support/obsidian';

describe('心情 → 贴纸', () => {
	it.each([
		[1, 'upset', '很差'], [2, 'sad', '不太好'], [3, 'flat', '一般'], [4, 'calm', '不错'], [5, 'happy', '很好'], ['4', 'calm', '不错'],
	])('插件写的五档 %s', (value, kind, label) => {
		expect(moodSticker(value)).toEqual({ kind, label });
	});
	it.each([
		['开心', 'happy'], ['高兴', 'happy'], ['幸福', 'happy'], ['满足', 'happy'],
		['平静', 'calm'], ['松弛', 'calm'], ['惬意', 'calm'],
		['充实', 'bright'], ['成就感', 'bright'], ['开心推进', 'bright'],
		['期待', 'love'], ['小确幸', 'love'],
		['疲惫', 'tired'], ['累', 'tired'], ['放空', 'tired'],
		['难过', 'sad'], ['委屈', 'sad'], ['不开心', 'sad'],
		['烦躁', 'upset'], ['焦虑', 'upset'], ['压力', 'upset'],
		['很开心', 'happy'], ['有点累', 'tired'], [' 开心 ', 'happy'],
	])('中文词 %s', (value, kind) => {
		expect(moodSticker(value)).toEqual({ kind, label: value.trim() });
	});
	it.each([
		['happy', 'happy'], ['Happy', 'happy'], ['calm', 'calm'], ['Productive', 'bright'], ['excited', 'bright'],
		['love', 'love'], ['tired', 'tired'], ['SAD', 'sad'], ['stressed', 'upset'], ['a bit tired', 'tired'],
	])('英文词 %s（不分大小写、按整词）', (value, kind) => {
		expect(moodSticker(value)?.kind).toBe(kind);
	});
	it.each([
		['😊', 'happy'], ['😄', 'happy'], ['😌', 'calm'], ['🙂', 'calm'], ['🤩', 'bright'], ['✨', 'bright'], ['🥰', 'love'],
		['😪', 'tired'], ['😴', 'tired'], ['😢', 'sad'], ['😔', 'sad'], ['😤', 'upset'], ['😣', 'upset'], ['☺️', 'calm'], ['😊 今天', 'happy'],
	])('表情字符 %s', (value, kind) => {
		expect(moodSticker(value)?.kind).toBe(kind);
	});
	it('快速笔记用的五个表情和五档对到同一张脸', () => {
		for (const m of MOODS) expect(moodSticker(m.emoji)?.kind).toBe(moodSticker(m.n)?.kind);
	});
	it.each(['微妙', 'downtown', '🦄', '7'])('认不出的 %s 画淡淡笑着的脸，保留原词', (value) => {
		expect(moodSticker(value)).toEqual({ kind: 'plain', label: value });
	});
	it.each([undefined, null, '', '   ', [], {}, true])('没写心情 %s 不贴', (value) => {
		expect(moodSticker(value)).toBeUndefined();
	});
	it('列表写法取第一项', () => {
		expect(moodSticker(['开心', '累'])).toEqual({ kind: 'happy', label: '开心' });
	});
	it('歪的角度按日期固定，在 -5 到 5 度之间，不同日期不全一样', () => {
		const tilts = Array.from({ length: 60 }, (_, i) => stickerTilt(`2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`));
		for (const d of tilts) { expect(d).toBeGreaterThanOrEqual(-5); expect(d).toBeLessThanOrEqual(5); }
		expect(new Set(tilts).size).toBeGreaterThan(4);
		expect(stickerTilt('2026-12-04')).toBe(stickerTilt('2026-12-04'));
	});
});

describe('简笔画只有笔触（12-05 用户：一个圆圈加眼睛和嘴，纯色，直接用主题色）', () => {
	const view = readFileSync('src/views/MoodSticker.svelte', 'utf8');
	const css = (readFileSync('src/styles.src.css', 'utf8').split('/* ---------- 心情简笔画')[1] ?? '').split('/* ---------- Item 217')[0] ?? '';

	it('九张脸都有，每张只有两只眼睛一张嘴', () => {
		const faces = view.slice(view.indexOf('const FACES'), view.indexOf('</script>'));
		for (const kind of ['happy', 'calm', 'flat', 'bright', 'love', 'tired', 'sad', 'upset', 'plain']) {
			const row = new RegExp(`\\b${kind}: \\[(.*)\\],`).exec(faces)?.[1] ?? '';
			const strokes = (row.match(/'M/g) ?? []).length + (row.includes('...') ? 2 : 0);
			expect(strokes, kind).toBe(3);
		}
	});
	it('只画线：没有填色的形状，没有底、边、腮红', () => {
		expect(view).not.toMatch(/<(circle|ellipse|rect|polygon|filter)[ >]/);
		expect(view).not.toMatch(/lp-stk-(paper|wash|blush|mark|dot)/);
		expect(css).toContain('.lp-sticker path { fill: none;');
	});
	it('九张脸同一个主题色，不分颜色、不带影子', () => {
		expect(css).toContain('color: var(--lp-accent)');
		expect(css).not.toMatch(/--color-(yellow|green|orange|pink|purple|blue|red)|drop-shadow|--lp-stk-hue/);
	});
	it('外圈路径保持原样，五档主表情内部五官舒展放大且留有圈内呼吸边距', () => {
		expect(view).toContain("const RING = 'M19.4 4.3C12 2.2 4.6 7.4 3.8 15.2 3 23 8.6 28.9 16 28.6 23.6 28.3 29 23 28.4 15.4 27.9 8.6 22 3.2 13.2 5.6';");
		// Extract start X and end X of each mouth stroke for the 5 primary moods (upset, sad, flat, calm, happy)
		const mouths: Record<string, [number, number]> = {
			upset: [10.6, 21.2],
			sad: [11.3, 20.8],
			flat: [11.1, 20.9],
			calm: [11.9, 20.2],
			happy: [8.7, 23.5],
		};
		for (const [kind, [x1, x2]] of Object.entries(mouths)) {
			expect(view, kind).toContain(`M${x1} `);
			const span = x2 - x1;
			expect(span, `${kind} mouth span`).toBeGreaterThanOrEqual(8.2);
			expect(x1, `${kind} left safe margin`).toBeGreaterThanOrEqual(8.0);
			expect(x2, `${kind} right safe margin`).toBeLessThanOrEqual(24.0);
		}
	});
});

describe('五年视图带出心情贴纸', () => {
	beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 30, 12)); setLang('zh'); });
	afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); setLang('zh'); });

	async function setup() {
		const h = vaultHarness();
		const settings = initialSettings('zh', false);
		const index = new TaskIndex(h.app, () => settings);
		const plugin = { app: h.app, settings, index, showLunar: () => false } as LexDaysPlugin;
		h.add('日记/2023-11-30.md', '---\nmood: tired\n---\n## 今日总结\n加班\n');
		h.add('日记/2024-11-30.md', '---\n心情: 开心\n---\n## 今日总结\n去了江边\n');
		h.add('日记/2025-11-30.md', '## 今日总结\n没记心情\n');
		h.add('日记/2026-11-30.md', '---\n心情: 4\n---\n## 今日总结\n交了方案\n');
		await index.build();
		return { ...h, index, plugin };
	}

	it('数字、中文词、英文键都带到那一年；没记的留空；不额外读盘', async () => {
		const h = await setup();
		expect(h.index.dayInfo('2026-11-30')).toMatchObject({ mood: 4, moodWord: undefined });
		expect(h.index.dayInfo('2024-11-30')).toMatchObject({ mood: undefined, moodWord: '开心' });
		const reads = h.cachedRead.mock.calls.length;
		const years = fiveModel(h.plugin, '2026-11-30').days[0]!.years;
		expect(years.map((y) => y.mood)).toEqual([
			undefined,
			{ kind: 'tired', label: 'tired' },
			{ kind: 'happy', label: '开心' },
			undefined,
			{ kind: 'calm', label: '不错' },
		]);
		expect(h.cachedRead.mock.calls).toHaveLength(reads);
	});
	it('五档的名字跟界面语言走，手写的词不翻译', async () => {
		const h = await setup();
		setLang('en');
		const years = fiveModel(h.plugin, '2026-11-30').days[0]!.years;
		expect(years.at(-1)?.mood).toEqual({ kind: 'calm', label: 'Good' });
		expect(years[2]?.mood?.label).toBe('开心');
	});
});

describe('月视图日期数字旁缩小版心情贴纸（Item #70：移除 lp-mood-* 整格底色，复用 MoodSticker）', () => {
	type MonthProps = { plugin: LexDaysPlugin; view: PlannerView; anchor: string; tick: number; onWeek: (d: string) => void };
	let renderMonth: ((props: MonthProps) => { body: string }) | undefined;

	async function loadMonthRenderer(): Promise<(props: MonthProps) => { body: string }> {
		if (renderMonth) return renderMonth;
		const support = JSON.stringify(path.resolve('tests/support/obsidian.ts'));
		const built = await esbuild.build({
			stdin: {
				contents: `import { render } from 'svelte/server'; import Month from './src/views/planner/Month.svelte'; export const renderMonth = (props) => render(Month, { props });`,
				resolveDir: process.cwd(),
				loader: 'ts',
			},
			bundle: true,
			write: false,
			format: 'esm',
			platform: 'node',
			conditions: ['svelte', 'node'],
			plugins: [
				{
					name: 'obsidian-stub',
					setup(b) {
						b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub' }));
						b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
							contents: `export * from ${support}; export class ItemView {} export const Keymap = { isModEvent: () => false };`,
							loader: 'ts',
							resolveDir: process.cwd(),
						}));
					},
				},
				esbuildSvelte({ compilerOptions: { generate: 'server' } }),
			],
		});
		const code = built.outputFiles[0]!.text;
		const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`) as { renderMonth: (props: MonthProps) => { body: string } };
		renderMonth = mod.renderMonth;
		return renderMonth;
	}

	beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 5, 12)); setLang('zh'); });
	afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); setLang('zh'); });

	async function setupMonth(showLunar = true) {
		const h = vaultHarness();
		const settings = initialSettings('zh', false);
		settings.folderLayout = 'flat';
		const index = new TaskIndex(h.app, () => settings);
		const projects = new Projects(h.app);
		const plugin = { app: h.app, settings, index, projects, showLunar: () => showLunar } as unknown as LexDaysPlugin;
		h.add('日记/2026-11-30.md', '---\n心情: 4\n---\n');
		h.add('日记/2026-12-01.md', '---\n心情: 4\n---\n');
		h.add('日记/2026-12-02.md', '---\n心情: 开心\n---\n');
		h.add('日记/2026-12-03.md', '---\nmood: tired\n---\n');
		h.add('日记/2026-12-04.md', '## 待办\n- [ ] 没写心情的日子\n');
		h.add('日记/2026-12-05.md', '---\n心情: 5\n---\n');
		await index.build();
		return { ...h, index, plugin };
	}

	it('monthModel 同时归一整数 1..5 与手写心情词；跨月灰格与无心情日留空；五档随语言翻译', async () => {
		const h = await setupMonth();
		const reads = h.cachedRead.mock.calls.length;
		const days = monthModel(h.plugin, '2026-12-05').rows.flatMap((r) => r.days);
		const moodOfDate = (d: string) => days.find((x) => x.date === d)?.mood;
		expect(moodOfDate('2026-11-30')).toBeUndefined();
		expect(moodOfDate('2026-12-01')).toEqual({ kind: 'calm', label: '不错' });
		expect(moodOfDate('2026-12-02')).toEqual({ kind: 'happy', label: '开心' });
		expect(moodOfDate('2026-12-03')).toEqual({ kind: 'tired', label: 'tired' });
		expect(moodOfDate('2026-12-04')).toBeUndefined();
		expect(moodOfDate('2026-12-05')).toEqual({ kind: 'happy', label: '很好' });
		expect(h.cachedRead.mock.calls).toHaveLength(reads);

		setLang('en');
		const enDays = monthModel(h.plugin, '2026-12-05').rows.flatMap((r) => r.days);
		expect(enDays.find((x) => x.date === '2026-12-01')?.mood).toEqual({ kind: 'calm', label: 'Good' });
		expect(enDays.find((x) => x.date === '2026-12-02')?.mood).toEqual({ kind: 'happy', label: '开心' });
	});

	it('Month.svelte 在顶栏 .dh 右侧渲染放大版 MoodSticker，今天红圆圈旁正常展示，全表零 lp-mood-*', async () => {
		const h = await setupMonth(true);
		const renderSSR = await loadMonthRenderer();
		const { body } = renderSSR({ plugin: h.plugin, view: {} as PlannerView, anchor: '2026-12-05', tick: 0, onWeek: vi.fn() });
		expect(body).not.toContain('lp-mood-');
		const headers = [...body.matchAll(/<div class="(dh[^"]*)"[^>]*>([\s\S]*?)<\/div>/g)];
		const headerOf = (n: number, inMonth = true) => headers.find(([, cls, hd]) => cls!.includes('is-out') !== inMonth && hd!.includes(`>${n}</span>`))?.[2];
		expect(headerOf(30, false)).not.toContain('lp-sticker');
		expect(headerOf(1)).toContain('class="lp-sticker is-calm is-compact"');
		expect(headerOf(1)).toContain('title="不错"');
		expect(headerOf(1)).toContain(`--lp-stk-tilt: ${stickerTilt('2026-12-01')}deg`);
		expect(headerOf(2)).toContain('class="lp-sticker is-happy is-compact"');
		expect(headerOf(2)).toContain('title="开心"');
		expect(headerOf(4)).not.toContain('lp-sticker');
		const todayHeader = headers.find(([, , hd]) => hd!.includes('lp-n is-today'))?.[2] ?? '';
		expect(todayHeader).toContain('>5</span>');
		expect(todayHeader).toContain('class="lp-sticker is-happy is-compact"');
		expect(todayHeader).toContain('title="很好"');
		// Bundling Month.svelte with esbuild can exceed 5s when the whole suite runs in parallel.
	}, 20000);

	it('样式与检查器彻底移除 lp-mood-*，Month.svelte 单一复用 MoodSticker，顶栏右对齐且 2.0–2.2em 尺寸不撑高日期圆', () => {
		const monthView = readFileSync('src/views/planner/Month.svelte', 'utf8');
		const fullCss = readFileSync('src/styles.src.css', 'utf8');
		const styleCheck = readFileSync('scripts/check-styles.mjs', 'utf8');
		expect(monthView).toContain('<MoodSticker');
		expect(monthView).not.toMatch(/<(svg|path)\b/);
		expect(monthView).not.toContain('lp-mood-');
		expect(fullCss).not.toContain('lp-mood-');
		expect(styleCheck).not.toContain('lp-mood-');
		const sm = /--lp-sticker-sm:\s*([\d.]+)em/.exec(fullCss);
		expect(sm).not.toBeNull();
		const em = Number(sm![1]);
		expect(em).toBeGreaterThanOrEqual(2.0);
		expect(em).toBeLessThanOrEqual(2.2);
		expect(fullCss).toContain('.lp-sticker.is-compact { width: var(--lp-sticker-sm); height: var(--lp-sticker-sm); }');
		expect(fullCss).toContain('.lp-mrow .dh > .lp-sticker { margin-left: auto; }');
	});
});
