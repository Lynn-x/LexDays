import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { vi.stubGlobal('$state', <T>(value: T) => value); });
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('../src/views/PlannerView', () => ({ PLANNER_VIEW: 'planner', PlannerView: class {} }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import Planner from '../src/views/planner/Planner.svelte';
import { vaultHarness } from './support/obsidian';

const TODAY = '2026-12-09';
const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');

async function renderWeek(note: string, extra: Record<string, string> = {}): Promise<string> {
	const h = vaultHarness();
	h.add(`${TODAY}.md`, note);
	for (const [path, body] of Object.entries(extra)) h.add(path, body);
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	settings.weekStyle = 'timeline';
	settings.dailyFolder = '';
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = {
		app: h.app, settings, index, projects, actions,
		showLunar: () => false, onRefresh: () => () => {}, openProject: vi.fn(), openSettings: vi.fn(), saveSettings: vi.fn(async () => {}),
	} as unknown as LexDaysPlugin;
	return clean(render(Planner, { props: { plugin, view: {} as never, initial: TODAY, initialMode: 'week', onDate: vi.fn() } }).body);
}

/** 时间轴上每个待办块的 class 和 style，按名字取 */
function taskBlocks(html: string): Map<string, { cls: string; style: string }> {
	const out = new Map<string, { cls: string; style: string }>();
	const re = /<div class="(lp-tl2-b lp-tl2-task [^"]*)"[^>]*?style="([^"]*)"[\s\S]*?class="lp-tl2-tt" title="([^"]*)"/g;
	for (const m of html.matchAll(re)) out.set(m[3]!.trim(), { cls: m[1]!, style: m[2]! });
	return out;
}

beforeEach(() => {
	setLang('zh');
	vi.stubGlobal('activeDocument', {});
	vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), setInterval: vi.fn(() => 1), setTimeout: vi.fn(() => 1) });
});

describe('周视图时间轴：有起止钟点的待办和单个钟点的待办', () => {
	it('有起止钟点的待办带 has-span，只写一个钟点的不带', async () => {
		const html = await renderWeek('- [ ] 14:00 - 16:00 写初稿\n- [ ] 18:00 取快递\n- [x] 20:00 - 21:00 散步\n');
		const blocks = taskBlocks(html);
		expect([...blocks.keys()].sort()).toEqual(['取快递', '写初稿', '散步'].sort());
		expect(blocks.get('写初稿')!.cls).toContain('lp-tl2-task');
		expect(blocks.get('写初稿')!.cls).toContain('has-span');
		expect(blocks.get('散步')!.cls).toContain('has-span');
		expect(blocks.get('取快递')!.cls).toContain('lp-tl2-task');
		expect(blocks.get('取快递')!.cls).not.toContain('has-span');
		// 圆圈照旧在块里（浮到钟点数字栏）
		expect(html.match(/type="checkbox" class="task-list-item-checkbox"/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
	});

	it('早上冲突的两块各占一半，同一天下午不冲突的块占满整列', async () => {
		const html = await renderWeek('- [ ] 09:00 - 10:00 晨会\n- [ ] 09:30 - 10:30 回邮件\n- [ ] 14:00 - 15:00 写初稿\n');
		const blocks = taskBlocks(html);
		// 12-09 是周三：没有钟点数字栏，左右各留 .2em 的缝，整列只扣一次，两栏等分剩下的宽度、中间一道 sp-0 的缝
		const col = '(100% - 0.4em - 1 * var(--lp-sp-0)) / 2';
		expect(blocks.get('晨会')!.style).toContain('left: 0.2em');
		expect(blocks.get('晨会')!.style).toContain(`width: calc(${col})`);
		expect(blocks.get('回邮件')!.style).toContain(`left: calc(0.2em + (${col} + var(--lp-sp-0)) * 1)`);
		expect(blocks.get('回邮件')!.style).toContain(`width: calc(${col})`);
		expect(blocks.get('写初稿')!.style).toContain('left: 0.2em');
		expect(blocks.get('写初稿')!.style).toContain('width: calc(100% - 0.4em)');
		// 第二栏起带 is-sublane（圆圈收进自己块里），第一栏和不冲突的块不带
		expect(blocks.get('回邮件')!.cls).toContain('is-sublane');
		expect(blocks.get('晨会')!.cls).not.toContain('is-sublane');
		expect(blocks.get('写初稿')!.cls).not.toContain('is-sublane');
	});

	it('第二栏的圆圈不再退到左边 1.6em（那里是第一栏的字），收进自己块的左沿；窄块里的项目圆点给字让出右边一栏', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).toContain('.lp-view .lp-tl2-b.lp-tl2-task.is-sublane > input[type="checkbox"].task-list-item-checkbox { left: var(--lp-sp-1); }');
		expect(css).toContain('.lp-tl2-b.lp-tl2-task.is-sublane { padding-left: calc(var(--lp-sp-1) * 2 + var(--lp-box)); }');
		// is-sublane 写在 has-span 之后，同优先级下覆盖它的左内边距
		expect(css.indexOf('.lp-tl2-b.lp-tl2-task.is-sublane {')).toBeGreaterThan(css.indexOf('.lp-tl2-b.lp-tl2-task.has-span {'));
		// 圆点露出的高度里一律留右边一栏，不只是一行高的块：待办 ≤ 3.87em（和 3.88em 隐藏衔接），日程块上下内边距大一档，≤ 4.21em（和 4.22em 衔接）
		expect(css).toMatch(/@container lp-blk \(max-height: 3\.87em\) \{ \.lp-tl2-b\.lp-tl2-task \.lp-tl2-in:has\(> \.lp-pdot\) \{ padding-right: calc\(var\(--lp-sp-1\) \* 2 \+ 1\.15em\);/);
		expect(css).toMatch(/@container lp-blk \(max-height: 4\.21em\) \{ \.lp-tl2-b\.lp-sbar \.lp-tl2-in:has\(> \.lp-pdot\) \{ padding-right: calc\(var\(--lp-sp-1\) \* 2 \+ 1\.15em\);/);
		expect(css).toContain('@container lp-blk (min-height: 3.88em) { .lp-tl2-b.lp-tl2-task .lp-pdot { display: none; } }');
		expect(css).toContain('@container lp-blk (min-height: 4.22em) { .lp-tl2-b.lp-sbar .lp-pdot { display: none; } }');
	});

	it('有项目标签行的块：名字行数按「4.21em 起每 1.3em 一行」放开（待办仍按 3.87em）；项目名在分到两行高时最多两行', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		// 日程块：上下内边距 .67（2 × sp-1，字不贴荧光笔框）+ 钟点 1.04 + 项目行 1.2 + N × 1.3，往上取到 0.01em
		expect(css).toContain('.lp-tl2-b.lp-sbar .lp-tl2-in { display: flex; flex-direction: column; padding: var(--lp-sp-1) var(--lp-sp-2); }');
		for (const [n, at] of [[2, '5.52'], [3, '6.82'], [4, '8.12'], [5, '9.42']] as const) {
			expect(css).toContain(`@container lp-blk (min-height: ${at}em) { .lp-tl2-b.lp-sbar .t { -webkit-line-clamp: ${n}; } }`);
		}
		// 待办：上下内边距 .33 + 钟点 1.04 + 项目行 1.2 + N × 1.3
		for (const [n, at] of [[2, '5.18'], [3, '6.48'], [4, '7.78']] as const) {
			expect(css).toContain(`@container lp-blk (min-height: ${at}em) { .lp-tl2-in:has(> .lp-sb-meta, > .lp-sb-proj) .lp-tl2-tt { -webkit-line-clamp: ${n}; } }`);
		}
		expect(css).toContain('.lp-tl2-b.lp-sbar .lp-sb-meta { flex: 0 1 calc(var(--lp-lh-body) * 2em); height: auto; min-height: calc(var(--lp-lh-body) * 1em); align-content: flex-start; container: lp-meta / size; }');
		const q = css.slice(css.indexOf('@container lp-meta (min-height: 3em)'));
		expect(q.slice(0, q.indexOf('\n}'))).toContain('-webkit-line-clamp: 2');
	});

	it('日程块和有起止的待办块都随所关联项目的分类上色（--lp-pc）', async () => {
		const html = await renderWeek('## 日程\n- 11:00 - 12:00 评审 [[P]]\n## 待办\n- [ ] 09:00 - 10:00 对稿 [[P]]\n- [ ] 14:00 - 15:00 散步\n',
			{ 'P.md': '---\ntype: 项目\nlexdays-category: 生活\n---\n' });
		const blocks = taskBlocks(html);
		expect(blocks.get('对稿')!.cls).toMatch(/lp-pc-green.*has-span|has-span.*lp-pc-green/);
		expect(blocks.get('散步')!.cls).toContain('lp-pc-gray');
		expect(html).toMatch(/class="lp-tl2-b lp-sbar lp-pc-green[^"]*is-sched/);
		const css = readFileSync('src/styles.src.css', 'utf8');
		for (const sel of ['.lp-tl2-b.lp-sbar::before', '.lp-tl2-b.lp-tl2-task.has-span::before']) {
			const at = css.indexOf(sel);
			const rule = css.slice(at, css.indexOf('}', at));
			expect(rule).toContain('border: var(--border-width) solid color-mix(in oklab, var(--lp-pc, var(--text-muted))');
			expect(rule).toContain('background: color-mix(in oklab, var(--lp-pc, var(--text-muted))');
		}
	});

	it('样式只给 has-span 加浅底细边：用主题变量调色、不写颜色值、不加左侧竖条；单个钟点的待办规则不变', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		const rules = css.split('\n').filter((line) => line.includes('.has-span'));
		expect(rules.length).toBeGreaterThan(0);
		const block = css.slice(css.indexOf('.lp-tl2-b.lp-tl2-task.has-span::before'), css.indexOf('}', css.indexOf('.lp-tl2-b.lp-tl2-task.has-span::before')) + 1);
		expect(block).toContain('color-mix(in oklab, var(--lp-pc, var(--text-muted)) var(--lp-ts-mix)');
		expect(block).toContain('border: var(--border-width) solid');
		const spanCss = rules.join('\n') + block;
		expect(spanCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
		expect(spanCss).not.toMatch(/border-left/);
		// 不带 has-span 的待办块规则里没有底色和边框
		expect(css).toContain('.lp-tl2-b.lp-tl2-task { padding: var(--lp-sp-0) var(--lp-sp-1) var(--lp-sp-0) var(--lp-sp-0); }');
	});
});

describe('周时间轴 Item 172：刻度只留两栏、已过的日子退后、当前时间胶囊、单点待办按内容长高', () => {
	beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 9, 14, 35) }); });
	afterEach(() => { vi.useRealTimers(); });

	/** 七栏的 class，按周一到周日 */
	const dayClasses = (html: string) => [...html.matchAll(/<div class="lp-tl2-day( [^"]*)?"/g)].map((m) => (m[1] ?? '').trim()).filter((c) => !c.includes('lp-tl2-week'));

	it('只有每页第一栏（周一、周五）带钟点数字，每栏 07–23；09、12、18 三道节律线；周一的块贴着 1.6em 数字栏', async () => {
		const html = await renderWeek('- [ ] 09:00 - 10:00 晨会\n', { '2026-12-07.md': '- [ ] 10:00 - 11:00 周一例会\n' });
		const cls = dayClasses(html);
		expect(cls).toHaveLength(7);
		expect(cls.map((c) => c.includes('has-scale'))).toEqual([true, false, false, false, true, false, false]);
		expect(cls.map((c) => c.includes('is-last'))).toEqual([false, false, false, true, false, false, true]);
		const labels = [...html.matchAll(/<div class="lp-tl2-hour[^"]*"[^>]*><span>(\d\d)<\/span>/g)].map((m) => m[1]);
		expect(labels).toHaveLength(34);
		expect(labels.slice(0, 17)).toEqual(Array.from({ length: 17 }, (_, i) => String(7 + i).padStart(2, '0')));
		expect(html.match(/class="lp-tl2-hour is-beat"/g)).toHaveLength(21);
// 加深的钟点数字正好是 09、12、18（数字在格子上沿，线在下沿，分开判断）
const beatLabels = [...html.matchAll(/<div class="lp-tl2-hour[^"]*is-beat-at[^"]*"[^>]*><span>(\d\d)<\/span>/g)].map((m) => m[1]);
expect(beatLabels).toEqual(['09', '12', '18', '09', '12', '18']);
		const blocks = taskBlocks(html);
		expect(blocks.get('周一例会')!.style).toContain('left: 1.6em');
		expect(blocks.get('周一例会')!.style).toContain('width: calc(100% - 1.8em)');
		expect(blocks.get('晨会')!.style).toContain('left: 0.2em');
	});

	it('本周已过去的日子带 is-past，今天和以后不带；今天的栏头不再写「今天」，数字标 aria-current', async () => {
		const html = await renderWeek('- [ ] 写周报\n');
		const cls = dayClasses(html);
		expect(cls.map((c) => c.includes('is-past'))).toEqual([true, true, false, false, false, false, false]);
		expect(cls.map((c) => c.includes('is-today'))).toEqual([false, false, true, false, false, false, false]);
		expect(html).not.toContain('lp-todaytag');
		expect(html).toMatch(/class="lp-dnum[^"]*is-today"[^>]*aria-current="date"/);
	});

	it('今天这一栏画当前时间线，左端是 HH:mm 胶囊', async () => {
		const html = await renderWeek('- [ ] 写周报\n');
		expect(html.match(/class="lp-tl2-now"/g)).toHaveLength(1);
		expect(html).toContain('<b class="lp-tl2-now-t">14:35</b>');
	});

	it('只写一个钟点的待办带 is-point，用 min-height 留一小时、按内容长高；有起止的照旧定高', async () => {
		const html = await renderWeek('- [ ] 14:00 - 16:00 写初稿\n- [ ] 18:00 取快递\n');
		const blocks = taskBlocks(html);
		expect(blocks.get('取快递')!.cls).toContain('is-point');
		expect(blocks.get('取快递')!.style).toMatch(/min-height: 5\.556%/);
		expect(blocks.get('取快递')!.style).not.toMatch(/(^|; )height:/);
		expect(blocks.get('写初稿')!.cls).not.toContain('is-point');
		expect(blocks.get('写初稿')!.style).toMatch(/(^|; )height: 11\.111%/);
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).toContain('.lp-tl2-b.lp-tl2-task.is-point { container-type: normal;');
		expect(css).toContain('.lp-tl2-b.lp-tl2-task.is-point .lp-tl2-tt { flex: 1 0 100%; -webkit-line-clamp: 2; }');
	});

	it('样式：不画刻钟线、没有左侧竖色条、颜色只用主题变量；已过的日子 .65 变淡、指上去恢复', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		const hour = css.slice(css.indexOf('.lp-tl2-hour {'), css.indexOf('}', css.indexOf('.lp-tl2-hour {')));
		expect(hour).not.toContain('25%');
		expect(hour).toContain('background-position: 0 50%');
		const block = css.slice(css.indexOf('/* 横线（Item 172'), css.indexOf('/* ---------- 五年视图二版'));
		expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
		expect(block).not.toMatch(/border-left:\s*[2-9]/);
		// 12-23 复核：只淡化栏头里的字，栏头本身不透明（手机上栏头吸顶，整块变淡会透出下面的字）
		expect(css).toContain('.lp-tl2-day.is-past :is(.lp-tl2-chip, .lp-pj-deadline), .lp-tl2-day.is-past > .lp-tl2-head > * { opacity: .65;');
		expect(css).not.toMatch(/\.lp-tl2-day\.is-past :is\([^)]*\.lp-tl2-head[^)]*\)[^{]*\{ opacity/);
		expect(css).toMatch(/\.lp-tl2-day\.is-past:hover :is\([^)]*\)[^{]*\{ opacity: 1; \}/);
		// 时间轴上的块不整块变透明（会透出格线）：块本身没有 opacity，分类色换成中性灰（底照旧不透明），里面的字去饱和
		const past = css.split('\n').filter((l) => l.includes('.is-past') && l.includes('.lp-tl2-b'));
		expect(past.length).toBeGreaterThan(0);
		for (const l of past) expect(l).not.toMatch(/opacity: \./);
		// 专注实测保留分类色，普通日程和待办仍然变淡。
		expect(css).toContain('.lp-tl2-day.is-past:not(:hover) .lp-tl2-b:not(.is-picked, .is-resizing, .lp-actual) { --lp-pc: var(--text-muted);');
		expect(css).toContain('.lp-tl2-day.is-past .lp-tl2-b:not(.lp-actual) > :is(.lp-tl2-in, input) { filter: grayscale(1) opacity(.75); }');
		// 今天的栏头不铺底色，只留实心圆
		expect(css).not.toMatch(/\.lp-tl2-day\.is-today > \.lp-tl2-head[^{]*\{ background/);
	});

	it('顶栏页签只有 周 月 年 五年 项目，Todo 在「更多」菜单里', async () => {
		const html = await renderWeek('- [ ] 写周报\n');
		const seg = html.slice(html.indexOf('class="lp-seg"'), html.indexOf('</div>', html.indexOf('class="lp-seg"')));
		expect([...seg.matchAll(/>([^<>]+)<\/span>/g)].map((m) => m[1])).toEqual(['周', '月', '年', '五年', '项目']);
	});

	it('并排错峰计划名和两种时刻可独立收起，遮住计划的实测仍有完整标题提示', async () => {
		const html = await renderWeek('## 日程\n- 09:00-09:45 阅读 (实 16:30-17:10)\n- 09:05-09:40 访谈\n- 19:00-20:00 回顾 (实 18:50-20:05)');
		expect(html).toContain('class="lp-plan-start">09:00 </span>阅读');
		expect(html).toContain('class="lp-plan-target">· 实 16:30');
		expect(html).toContain('title="回顾 · 计划 19:00–20:00');
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).toMatch(/@container lp-blk \(width < [\d.]+em\) \{ \.lp-plan-target \{ display: none;/);
		expect(css).toMatch(/@container lp-blk \(width < [\d.]+em\) \{\s*\.lp-plan-hint,[^{}]*\{ display: none;/);
		expect(css).toContain('.lp-plan:is(.is-picked, .is-resizing)');
	});

	it('1、2、3 分钟相接的三笔保留精确纵坐标和最小可见高度，横向分开', async () => {
		const html = await renderWeek('## 日程\n- 20:05-20:30 短专注 (实 20:10-20:11, 20:11-20:13, 20:13-20:16)');
		const strokes = [...html.matchAll(/<div class="lp-tl2-b lp-sbar [^"]*lp-actual[^"]*lp-visible-ink[^"]*"[^>]*?style="([^"]+)"/g)];
		expect(strokes).toHaveLength(3);
		for (const [i, value] of ['0.093%', '0.185%', '0.278%'].entries()) {
			expect(strokes[i]![1]).toContain('height: ' + value);
			expect(strokes[i]![1]).toContain('/ 3)');
		}
		expect(new Set(strokes.map((m) => /left: ([^;]+)/.exec(m[1]!)?.[1])).size).toBe(3);
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).toContain('.lp-visible-ink { min-height: var(--lp-ink-height);');
		expect(css).toContain('.lp-actual::before { inset: 0;');
	});

	it('普通短日程和单段专注保留真实时长、横向避让，午夜前一笔不越界', async () => {
		const html = await renderWeek('## 日程\n- 07:05-07:06 自由专注\n- 07:06-07:08 待办派生 <!-- lexdays-focus:0123456789abcdef0123456789abcdef -->\n- 07:08-07:11 异日单段\n- 23:59-24:00 普通日程');
		const blocks = [...html.matchAll(/<div class="lp-tl2-b lp-sbar [^"]*lp-visible-ink[^"]*"[^>]*?style="([^"]+)"/g)];
		expect(blocks).toHaveLength(4);
		for (const [i, height] of ['0.093%', '0.185%', '0.278%', '0.093%'].entries()) {
			expect(blocks[i]![1]).toContain('height: ' + height);
			if (i < 3) expect(blocks[i]![1]).toContain('/ 3)');
		}
		expect(blocks[3]![1]).toContain('100% - var(--lp-ink-height)');
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).toMatch(/\.lp-sbar\.lp-visible-ink\s*\{[^}]*--lp-ink-height: \.5em/);
		expect(css).toMatch(/\.lp-sbar\.lp-visible-ink::before\s*\{[^}]*inset-block: 0/);
	});

	it('同轨实绩不会将计划劈窄，间歇可见，错峰空档内普通日程仍满宽', async () => {
		const html = await renderWeek('## 日程\n- 09:00-09:45 阅读 (实 16:30-17:10)\n- 10:00-11:30 联调 (实 10:05-10:30, 10:40-11:05)\n- 12:00-13:00 午餐\n- 14:00-15:30 周报 (actual 14:20-16:05)\n');
		const events = [...html.matchAll(/<div class="(lp-tl2-b lp-sbar [^"]+)"[^>]*?style="([^"]+)"/g)];
		expect(events.filter((m) => m[1]!.includes('lp-plan'))).toHaveLength(3);
		expect(events.filter((m) => m[1]!.includes('lp-actual'))).toHaveLength(4);
		expect(events).toHaveLength(8);
		for (const m of events) expect(m[2]).toContain('width: calc(100% - 0.4em)');
		expect(html).toContain('09:00 </span>阅读');
		expect(html).toContain('实 16:30');
		expect(html).toContain('计划 14:00–15:30（1h30m） · 实际 14:20–16:05（1h45m）');
		expect(html).toContain('lp-plan-edge');
	});
});
