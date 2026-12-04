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
