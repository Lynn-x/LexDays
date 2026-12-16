// 外观设置落成 body 上的类和 CSS 变量（styles.src.css 开头的约定；日记模板设计第十五节）。插件卸载时全部去掉。
import type { LexDaysSettings } from './settings/tab';
import { cleanScheduleStyle, SCHEDULE_STYLES } from './settings/defaults';
import { customToneCss } from './domain/colors';

const CLASSES = ['planner-fold', 'planner-weekend', 'planner-accent-red', 'planner-script', 'planner-no-lunar',
	'planner-script-herr', 'planner-script-corinthia', 'planner-script-greatvibes', 'planner-script-local', 'planner-ink-bold',
	...SCHEDULE_STYLES.map(scheduleStyleClass)];
const VARS = ['--planner-cn-font', '--planner-number-font', '--planner-script-font', '--lp-side-zoom', '--lp-main-zoom', '--planner-ink-scale'];

/** 时间轴日程块样式落成的类名（lp-bs-highlighter / lp-bs-frame / lp-bs-sticky）；导出时同一个类也挂到导出容器上 */
export function scheduleStyleClass(style: unknown): string {
	return `lp-bs-${cleanScheduleStyle(style)}`;
}

const MARKER_ID = 'lp-marker-defs';
const TONE_ID = 'lp-custom-tones';

/** 分类自定义色：每个窗口一份 <style>，规则只定 --lp-pc；视图、导出都从同一份样式取色。没有自定义色就去掉。 */
export function applyCustomTones(doc: Document, categories: readonly { customColor?: string }[]): void {
	const css = customToneCss(categories.flatMap((c) => (c.customColor ? [c.customColor] : [])));
	let el = doc.getElementById(TONE_ID);
	if (!css) { el?.remove(); return; }
	if (!el) {
		el = doc.createElement('style');
		el.id = TONE_ID;
		doc.head.appendChild(el);
	}
	if (el.textContent !== css) el.textContent = css;
}
const SVG = 'http://www.w3.org/2000/svg';

/**
 * 荧光笔的笔触（11-27 用户：「荧光笔外光太粗了，而且没有变化」）：浏览器自带的 SVG 噪声滤镜，
 * 让色带上下边整条带一点随机弧度；四种种子，按名字固定用一种，一道一个样。不含颜色。
 */
function ensureMarkerFilters(doc: Document): void {
	if (doc.getElementById(MARKER_ID)) return;
	const svg = doc.createElementNS(SVG, 'svg');
	svg.id = MARKER_ID;
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('width', '0');
	svg.setAttribute('height', '0');
	const defs = doc.createElementNS(SVG, 'defs');
	const el = (parent: Element, tag: string, attrs: Record<string, string>) => {
		const e = doc.createElementNS(SVG, tag);
		for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
		parent.appendChild(e);
		return e;
	};
	[3, 11, 27, 42].forEach((seed, i) => {
		const f = el(defs, 'filter', { id: `lp-marker-${i}`, x: '-3%', y: '-30%', width: '106%', height: '160%', 'color-interpolation-filters': 'sRGB' });
		// 上下边整条一点随机弧度：很低频的噪声推一推，不是细碎的抖（中间颜色均匀，笔触只在两头，见样式表）
		el(f, 'feTurbulence', { type: 'fractalNoise', baseFrequency: '0.0015 0.01', numOctaves: '1', seed: String(seed), result: 'bend' });
		// 只上下弯，不左右挪（x 取噪声的不透明度，恒为 1，每段都挪同样的量），跨天几段才接得严
		el(f, 'feDisplacementMap', { in: 'SourceGraphic', in2: 'bend', scale: '7', xChannelSelector: 'A', yChannelSelector: 'G', result: 'shape' });
		// 中间一点点水彩深浅（不透明度在 0.86–1 之间浮动），不是条纹
		el(f, 'feTurbulence', { type: 'fractalNoise', baseFrequency: '0.05 0.08', numOctaves: '2', seed: String(seed + 7), result: 'wash' });
		el(f, 'feColorMatrix', { in: 'wash', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.3 0 0 0 0.8', result: 'washA' });
		el(f, 'feComposite', { in: 'shape', in2: 'washA', operator: 'in' });
	});
	// 手绘的框线：比荧光笔更轻的抖动，线条微微不直（11-27 用户：「太规整了……有点随机的手绘的质感，但不要太过」）
	const sk = el(defs, 'filter', { id: 'lp-sketch', x: '-4%', y: '-10%', width: '108%', height: '120%' });
	el(sk, 'feTurbulence', { type: 'fractalNoise', baseFrequency: '0.022', numOctaves: '2', seed: '9', result: 'n' });
	el(sk, 'feDisplacementMap', { in: 'SourceGraphic', in2: 'n', scale: '1.8', xChannelSelector: 'R', yChannelSelector: 'G' });
	svg.appendChild(defs);
	doc.body.appendChild(svg);
}

function cssFontList(name: string): string {
	return name.split(',').map((s) => s.trim()).filter(Boolean).map((s) => (/^[\w-]+$/.test(s) ? s : `"${s.replace(/"/g, '')}"`)).join(', ');
}

/** 落到一个窗口上；主窗口和每个弹出窗口各调一次 */
export function applyAppearance(doc: Document, s: LexDaysSettings, showLunar: boolean): void {
	const b = doc.body;
	b.setAttribute('data-lp-palette', s.colorPalette);
	ensureMarkerFilters(doc);
	applyCustomTones(doc, s.categories);
	b.removeClasses(CLASSES);
	const on: string[] = [];
	if (s.fold) on.push('planner-fold');
	if (s.weekendColor) on.push('planner-weekend');
	if (s.accentRed) on.push('planner-accent-red');
	if (s.scriptWords) on.push('planner-script');
	if (!showLunar) on.push('planner-no-lunar');
	if (s.inkBold) on.push('planner-ink-bold');
	if (s.scriptFont !== 'mrs') on.push(`planner-script-${s.scriptFont}`);
	on.push(scheduleStyleClass(s.scheduleStyle));
	b.addClasses(on);
	const set = (k: string, v: string) => b.setCssProps({ [k]: v });
	// 整体缩放：百分比 → 倍数；100% 时不设，走样式里的默认 1
	const zoom = (v: number) => (Number.isFinite(v) && v !== 100 ? String(Math.min(140, Math.max(80, v)) / 100) : '');
	set('--lp-side-zoom', zoom(s.sideZoom));
	set('--lp-main-zoom', zoom(s.mainZoom));
	set('--planner-cn-font', s.cnFont ? cssFontList(s.cnFont) : '');
	set('--planner-ink-scale', Number.isFinite(s.inkScale) && s.inkScale !== 100 ? String(Math.min(180, Math.max(80, s.inkScale)) / 100) : '');
	set('--planner-number-font', s.numberFont ? cssFontList(s.numberFont) : '');
	set('--planner-script-font', s.scriptFont === 'local' && s.localScriptFont ? cssFontList(s.localScriptFont) : '');
}

export function clearAppearance(doc: Document): void {
	doc.body.removeAttribute('data-lp-palette');
	doc.getElementById(MARKER_ID)?.remove();
	doc.getElementById(TONE_ID)?.remove();
	doc.body.removeClasses(CLASSES);
	for (const v of VARS) doc.body.setCssProps({ [v]: '' });
}
