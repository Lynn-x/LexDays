import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./obsidian-mock'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import type LexDaysPlugin from '../src/main';
import { memoryApp } from './obsidian-mock';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { Projects } from '../src/data/projects';
import { TaskIndex } from '../src/data/index';
import { openProjectOf, projectMark, scheduleParts } from '../src/views/shared';
import { placeTip, projectTip, tipElement } from '../src/views/projectTip';
import { setLang } from '../src/i18n';

function fixture(initial: Record<string, string>) {
	const { app } = memoryApp(initial);
	const settings = structuredClone(DEFAULT_SETTINGS);
	const index = new TaskIndex(app, () => settings);
	const projects = new Projects(app);
	const openProject = vi.fn(() => Promise.resolve());
	const plugin = { app, settings, index, projects, openProject } as unknown as LexDaysPlugin;
	return { plugin, index, openProject };
}
beforeEach(() => { setLang('zh'); });

describe('项目圆点：谁有圆点、什么颜色', () => {
	const vault = {
		'2026-12-07.md': '- [ ] 圈出今晚能看到的星座 [[河湾观星小组]]\n- [ ] 给书架上层留一格放画册\n- [ ] 自己标了生活 #生活 [[河湾观星小组]]\n',
		'河湾观星小组.md': '---\ntype: 项目\ntags: ["工作"]\n---\n',
		'没分类的项目.md': '---\ntype: 项目\n---\n',
	};
	it('有所属项目的待办出圆点，颜色取项目自己的分类；没有项目的不出', async () => {
		const f = fixture(vault);
		await f.index.build();
		const [withProject, plain, tagged] = f.index.tasksOn('2026-12-07');
		expect(projectMark(f.plugin, withProject!)).toEqual({ name: '河湾观星小组', tone: 'lp-pc-blue' });
		expect(projectMark(f.plugin, plain!)).toBeNull();
		// 待办自己标了别的分类，圆点仍是项目的颜色
		expect(projectMark(f.plugin, tagged!)).toEqual({ name: '河湾观星小组', tone: 'lp-pc-blue' });
	});
	it('日程按标题里的项目链接出圆点；没分类的项目是灰色；普通日程不出', async () => {
		const f = fixture(vault);
		await f.index.build();
		expect(projectMark(f.plugin, '调好望远镜的焦距 [[河湾观星小组]]')).toEqual({ name: '河湾观星小组', tone: 'lp-pc-blue' });
		expect(projectMark(f.plugin, '周会 [[没分类的项目]]')).toEqual({ name: '没分类的项目', tone: 'lp-pc-gray' });
		expect(projectMark(f.plugin, '在家试做南瓜蘑菇烩饭')).toBeNull();
		const lbl = scheduleParts('调好望远镜的焦距 [[河湾观星小组|观星]]', f.plugin.projects, f.plugin.settings.categories);
		expect(lbl).toMatchObject({ text: '调好望远镜的焦距', project: '观星' });
	});
	it('点圆点进项目详情页，不往整行传；认不到项目时不拦点击', async () => {
		const f = fixture(vault);
		await f.index.build();
		const [withProject, plain] = f.index.tasksOn('2026-12-07');
		const hit = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
		openProjectOf(f.plugin, withProject!, hit as unknown as Event);
		expect(f.openProject).toHaveBeenCalledWith('河湾观星小组.md');
		expect(hit.stopPropagation).toHaveBeenCalledTimes(1);
		const miss = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
		openProjectOf(f.plugin, plain!, miss as unknown as Event);
		expect(f.openProject).toHaveBeenCalledTimes(1);
		expect(miss.stopPropagation).not.toHaveBeenCalled();
	});
});

describe('项目圆点的气泡位置', () => {
	const viewport = { width: 1000, height: 800 };
	const size = { width: 120, height: 22 };
	it('默认在圆点正上方、水平对中，尖角指着圆点中心', () => {
		expect(placeTip({ left: 500, top: 300, right: 514, bottom: 314 }, size, viewport)).toEqual({ left: 447, top: 274, up: true, arrow: 60 });
	});
	it('下面空得再多也还是往上', () => {
		expect(placeTip({ left: 500, top: 40, right: 514, bottom: 54 }, size, viewport).up).toBe(true);
	});
	it('圆点贴着视口顶、上面放不下：翻到圆点下面', () => {
		expect(placeTip({ left: 500, top: 20, right: 514, bottom: 34 }, size, viewport)).toEqual({ left: 447, top: 38, up: false, arrow: 60 });
	});
	it('靠右边的圆点：气泡收进视口，尖角跟着圆点走', () => {
		const p = placeTip({ left: 980, top: 300, right: 994, bottom: 314 }, size, viewport);
		expect(p.left + size.width).toBe(996);
		expect(p.left + p.arrow).toBe(987);
		expect(p.up).toBe(true);
	});
	it('靠左边的圆点：左边留 4 像素，尖角不压圆角', () => {
		const p = placeTip({ left: 2, top: 300, right: 16, bottom: 314 }, size, viewport);
		expect(p.left).toBe(4);
		expect(p.arrow).toBe(8);
	});
});

describe('项目圆点的气泡：只有一个、只写项目名、和圆点同色', () => {
	const read = (path: string) => readFileSync(path, 'utf8');
	/** 够用的假节点：没有 DOM 环境，只记属性、子节点和监听 */
	function baseEl(attrs: Record<string, string> = {}, parent: unknown = null) {
		const map = new Map(Object.entries(attrs));
		const on = new Map<string, (e: unknown) => void>();
		return {
			className: '', textContent: '', children: [] as unknown[], parentElement: parent, isConnected: true, on,
			getAttribute: (k: string) => map.get(k) ?? null,
			hasAttribute: (k: string) => map.has(k),
			setAttribute: (k: string, v: string) => { map.set(k, v); },
			removeAttribute: (k: string) => { map.delete(k); },
			appendChild(c: unknown) { this.children.push(c); },
			addEventListener: (name: string, fn: (e: unknown) => void) => { on.set(name, fn); },
			removeEventListener: (name: string) => { on.delete(name); },
		};
	}
	function fakeEl(attrs: Record<string, string> = {}, parent: unknown = null) {
		return withDomHelpers(baseEl(attrs, parent), () => withDomHelpers(baseEl(), () => baseEl()));
	}

	it('显示期间跟随上级缩放、字号、配色和窗口宽度，失焦后清理监听', () => {
		const row = fakeEl(), node = fakeEl({}, row), observe = vi.fn(), disconnect = vi.fn();
		let notify!: () => void;
		const vars: Record<string, string> = { '--lp-k': '0.8', '--font-ui-medium': '15px', '--lp-pc': 'first' };
		const styles: Record<string, string> = {};
		const classes = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
		const win = { ...baseEl(), requestAnimationFrame: (f: () => void) => f(), setTimeout: () => 1,
			MutationObserver: class { constructor(cb: () => void) { notify = cb; } observe = observe; disconnect = disconnect; },
			getComputedStyle: () => ({ getPropertyValue: (k: string) => vars[k] ?? '' }) };
		const doc = { ...baseEl(), body: fakeEl(), defaultView: win, documentElement: { clientWidth: 820, clientHeight: 760 } };
		const tip = Object.assign(fakeEl(), { classList: classes, ownerDocument: doc, offsetWidth: 90, offsetHeight: 20,
			querySelector: (): unknown => tip.children[0],
			setCssProps: (v: object) => Object.assign(styles, v), setCssStyles: (v: object) => Object.assign(styles, v) });
		doc.body.createDiv = () => tip;
		Object.assign(node, { classList: classes, ownerDocument: doc, getBoundingClientRect: () => ({ left: 280, right: 300, top: 100, bottom: 110 }) });
		const action = projectTip(node as unknown as HTMLElement, { project: 'X', tone: 'lp-pc-blue' });
		node.on.get('focus')!({});
		expect(observe).toHaveBeenCalledWith(row, expect.objectContaining({ attributes: true }));
		Object.assign(vars, { '--lp-k': '1.4', '--font-ui-medium': '18px', '--lp-pc': 'second' });
		notify();
		expect(styles).toMatchObject({ ...vars, top: '74px', left: '245px' });
		doc.documentElement.clientWidth = 320; win.on.get('resize')!({});
		expect(styles.left).toBe('226px');
		tip.offsetWidth = 120;
		vars['--lp-pc'] = 'third';
		action.update({ project: 'Y', tone: 'lp-pc-green' });
		expect(tip.children[0]).toMatchObject({ textContent: 'Y' });
		expect(classes.remove).toHaveBeenCalledWith('lp-pc-blue');
		expect(classes.add).toHaveBeenCalledWith('lp-pc-green');
		expect(styles).toMatchObject({ ...vars, left: '196px' });
		action.update({ project: '', tone: 'lp-pc-gray' });
		expect(disconnect).toHaveBeenCalledOnce();
		node.on.get('blur')!({});
		expect(disconnect).toHaveBeenCalledOnce();
		expect(win.on.has('resize')).toBe(false);
		action.destroy();
	});

	it('热力图图例和悬停说明同时占位，月标按所占周数分列并保留字宽', () => {
		const source = read('src/views/planner/ProjectDetail.svelte');
		const heat = source.slice(source.indexOf('<section class="lp-pj-viz-block lp-pj-heat"'), source.indexOf('<svg class="lp-pj-heat-svg"'));
		expect(heat).not.toContain('{#if heatHover}');
		expect(heat).toContain('lp-pj-viz-head lp-pj-head-top');
		expect(heat).toMatch(/class="lp-pj-viz-head">\s*<span class="lp-pj-viz-note"/);
		expect(heat).toContain('monthWeeks.map');
		expect(heat).toContain('minmax(max-content,');
		expect(heat).toContain("i === labels.length - 1 ? 'end' : 'start'");
		expect(source).not.toContain('setCssStyles');
	});

	it.each([[8, 44.8], [6, 65.6]])('趋势的 %i 根柱保留首尾刻度，窄宽放大时显示的日期不相交', async (count, glyph) => {
		const { trendTicks } = await vi.importActual<{ trendTicks(count: number, width: number, glyph: number): string[] }>(
			'../src/views/planner/ProjectDetail.svelte');
		for (const width of [239.36, 279.36, 309.36, 739.36]) {
			const ticks = trendTicks(count, width, glyph);
			if (width >= count * Math.ceil(glyph)) { expect(ticks).toEqual([]); continue; }
			expect(ticks).toHaveLength(count);
			expect(ticks[0]).toBe('start');
			expect(ticks.at(-1)).toBe('end');
			let right = 0;
			ticks.forEach((align, i) => {
				if (!align) return;
				const left = align === 'start' ? 0 : align === 'end' ? width - glyph : width / count * (i + 0.5) - glyph / 2;
				expect(left).toBeGreaterThanOrEqual(right);
				right = left + glyph;
				expect(right).toBeLessThanOrEqual(width);
			});
		}
	});

	it('圆点上没有 aria-label、title：不招来 Obsidian 自己的提示', () => {
		const markup = read('src/views/ProjectDot.svelte').split('</script>')[1]!.replace(/<!--[\s\S]*?-->/g, '');
		expect(markup).toContain('lp-pdot');
		expect(markup).not.toMatch(/aria-label|title/);
	});
	it('气泡里只有项目名，不带待办或日程的正文', () => {
		const doc = { body: fakeEl() } as unknown as Document;
		const el = tipElement(doc, { project: '河口芦苇观察计划', tone: 'lp-pc-green' }) as unknown as ReturnType<typeof fakeEl>;
		expect(el.className).toBe('lp-ptip lp-pc-green');
		expect(el.getAttribute('aria-label')).toBeNull();
		expect(el.getAttribute('title')).toBeNull();
		expect(el.children).toHaveLength(1);
		expect(el.children[0]).toMatchObject({ className: 'lp-ptip-n', textContent: '河口芦苇观察计划' });
		// 用圆点的地方也不再往里传正文
		for (const f of ['planner/DayCell', 'planner/Month', 'planner/WeekTimeline', 'today/TaskLine']) {
			const uses = read(`src/views/${f}.svelte`).match(/<ProjectDot [^>]*>/g) ?? [];
			expect(uses.length).toBeGreaterThan(0);
			for (const u of uses) expect(u).not.toMatch(/\stext=/);
		}
	});
	it('所在的行自己带 title：鼠标在圆点上时收起来，移开还回去', () => {
		const row = fakeEl({ title: '18:10 数一数河边的白鹭 [[河口芦苇观察计划]]' });
		const dot = fakeEl({}, row);
		const view = { setTimeout: () => 1, clearTimeout: () => {} };
		Object.assign(dot, { ownerDocument: { defaultView: view } });
		const tip = projectTip(dot as unknown as HTMLElement, { project: '河口芦苇观察计划', tone: 'lp-pc-green' });
		dot.on.get('pointerenter')!({ pointerType: 'mouse' });
		expect(row.hasAttribute('title')).toBe(false);
		dot.on.get('pointerleave')!({});
		expect(row.getAttribute('title')).toBe('18:10 数一数河边的白鹭 [[河口芦苇观察计划]]');
		dot.on.get('pointerenter')!({ pointerType: 'mouse' });
		tip.destroy();
		expect(row.hasAttribute('title')).toBe(true);
	});
	it('底色和尖角用圆点的分类色压深，白字、正文字号、半粗，单行', () => {
		const css = read('src/styles.src.css');
		const rule = (sel: string) => {
			const at = css.indexOf(`\n${sel} {`);
			expect(at, sel).toBeGreaterThan(-1);
			return css.slice(at, css.indexOf('}', at));
		};
		const tip = rule('.lp-ptip');
		expect(tip).toContain('--lp-ptip-pc: var(--lp-pc,');
		expect(tip).toContain('background: var(--lp-ptip-bg)');
		expect(tip).toContain('font-size: var(--lp-t-body)');
		expect(tip).toContain('font-weight: var(--lp-fw-strong)');
		expect(tip).toContain('color: var(--text-on-accent)');
		// 12-05 用户：橙色底上的黑字看不清——字色不再跟着底色切深浅，改成把底色的明度压下来
		expect(css).not.toMatch(/\.lp-ptip \{ color: oklch/);
		expect(css).toContain('--lp-ptip-bg: oklch(from var(--lp-ptip-pc) min(l, .54) c h)');
		expect(tip).not.toMatch(/--lp-page|border:|background-modifier/);
		expect(rule('.lp-ptip::after')).toContain('background: var(--lp-ptip-bg)');
		expect(rule('.lp-ptip-n')).toContain('white-space: nowrap');
		// 气泡带着圆点自己算出来的颜色，不靠 body 上的配色
		expect(read('src/views/projectTip.ts')).toContain("'--lp-pc'");
	});
});
import { withDomHelpers } from './dom-helpers';
