import type { Tone } from './colors';
import { categoryTone, type Category } from './category';

export interface WeekShareSegment {
	id: string | null;
	color: Tone;
	/** id 为 null 的中性项由 store 本地化为「其他」；分类名原样显示。 */
	name: string;
	minutes: number;
	percent: number;
}

export interface TimedCategoryItem {
	startMin: number;
	endMin?: number;
	category: Category | null;
}

/** 只传本周占钟点的事项；重叠事项分别累计，缺结束默认 60 分钟。 */
export function weekShare(items: TimedCategoryItem[], categories: readonly Category[]): WeekShareSegment[] {
	const totals = new Map<string | null, number>();
	for (const item of items) {
		const minutes = (item.endMin ?? item.startMin + 60) - item.startMin;
		if (!Number.isFinite(item.startMin) || !Number.isFinite(minutes) || minutes <= 0) continue;
		const id = categories.find((c) => c.id === item.category?.id)?.id ?? null;
		totals.set(id, (totals.get(id) ?? 0) + minutes);
	}
	return categoryShare(totals, categories);
}

export function categoryShare(totals: ReadonlyMap<string | null, number>, categories: readonly Category[]): WeekShareSegment[] {
	const total = [...totals.values()].reduce((sum, minutes) => sum + minutes, 0);
	if (!total || !categories.some((c) => totals.has(c.id))) return [];
	const segments: WeekShareSegment[] = [...categories, null].flatMap((category) => {
		const minutes = totals.get(category?.id ?? null) ?? 0;
		return minutes ? [{ id: category?.id ?? null, color: categoryTone(category), name: category?.name ?? '其他', minutes, percent: 0 }] : [];
	});
	// 最大余数法：以 0.1% 为单位分完 1000 份，避免三等份等情形显示 99.9%。
	const shares = segments.map((seg) => seg.minutes / total * 1000);
	const tenths = shares.map(Math.floor);
	const order = shares.map((share, i) => ({ i, remainder: share - tenths[i]! }))
		.sort((a, b) => b.remainder - a.remainder || a.i - b.i);
	const left = 1000 - tenths.reduce((sum, n) => sum + n, 0);
	for (let i = 0; i < left; i++) tenths[order[i]!.i]!++;
	return segments.map((seg, i) => ({ ...seg, percent: tenths[i]! / 10 }));
}
