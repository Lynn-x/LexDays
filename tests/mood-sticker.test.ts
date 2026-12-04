import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import type LexDaysPlugin from '../src/main';
import { TaskIndex } from '../src/data/index';
import { MOODS, moodSticker, stickerTilt } from '../src/domain/mood';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { fiveModel } from '../src/stores/five';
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
	const css = readFileSync('src/styles.src.css', 'utf8').split('/* ---------- 心情简笔画')[1] ?? '';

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
