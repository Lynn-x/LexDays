// 色板只定义视觉色槽，不携带分类或对象归属。
export type ColorKey = 'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'purple' | 'gray';

export const COLORS: [ColorKey, string][] = [
	['red', '红'], ['orange', '橙'], ['yellow', '黄'], ['green', '绿'],
	['cyan', '青'], ['blue', '蓝'], ['purple', '紫'], ['gray', '灰'],
];

export const CHROMATIC_COLORS: readonly ColorKey[] = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple'];
/** 视觉色槽的中英文名称转键；认不出就空。 */
export function colorKey(v: unknown): ColorKey | undefined {
	if (typeof v !== 'string') return undefined;
	const s = v.trim().toLowerCase();
	return COLORS.find(([k, label]) => k === s || label === s)?.[0];
}

export function colorLabel(k: ColorKey): string {
	return COLORS.find(([key]) => key === k)?.[1] ?? k;
}

/** 服务器给的日历色（#rrggbb）就近落到 8 色色槽；认不出就空。界面只用色槽，跟随主题变色。 */
export function colorFromHex(hex: string): ColorKey | undefined {
	const m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(hex.trim());
	if (!m) return undefined;
	const n = parseInt(m[1]!, 16);
	const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x / 255) as [number, number, number];
	const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
	if (d < 0.12 || max < 0.15) return 'gray';
	const h = (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
	if (h < 15 || h >= 330) return 'red';
	if (h < 40) return 'orange';
	if (h < 70) return 'yellow';
	if (h < 165) return 'green';
	if (h < 200) return 'cyan';
	if (h < 255) return 'blue';
	return 'purple';
}

/** 显示用的颜色：8 色色槽之一，或分类的自定义色（#rrggbb）。渲染成 lp-pc-<tone> 类，自定义色的规则由 appearance 按设置生成。 */
export type Tone = ColorKey | `#${string}`;

/** 色号规范成 #rrggbb 小写；接受 #abc、abc、#aabbcc、aabbcc，别的都返回空。 */
export function cleanHex(v: unknown): `#${string}` | undefined {
	if (typeof v !== 'string') return undefined;
	const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
	if (!m) return undefined;
	const h = m[1]!.toLowerCase();
	return `#${h.length === 3 ? h.replace(/./g, (c) => c + c) : h}`;
}

/** 自定义色各自一条规则，只定主色 --lp-pc；淡底、荧光、同色字仍走样式表里的统一派生。 */
export function customToneCss(hexes: Iterable<string>): string {
	const seen = new Set<string>();
	for (const v of hexes) {
		const hex = cleanHex(v);
		if (hex) seen.add(hex);
	}
	return [...seen].map((hex) => `[class~="lp-pc-${hex}"][class~="lp-pc-${hex}"] { --lp-pc: ${hex}; }`).join('\n');
}
