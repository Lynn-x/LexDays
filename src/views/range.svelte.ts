// 周视图、月视图里按住拖过几天的选区与原地新建期间（Svelte 5 的 $state 放在 .svelte.ts 里才能跨组件共享）。
import { addDays } from '../domain/dates';
import { categoryOf, parseSpanName } from '../domain/category';
import type { ColorKey } from '../domain/colors';
import type LexDaysPlugin from '../main';

export const range = $state<{ start: string | null; end: string | null }>({ start: null, end: null });

export function inRange(d: string): boolean {
	if (!range.start || !range.end) return false;
	const [a, b] = range.start <= range.end ? [range.start, range.end] : [range.end, range.start];
	return d >= a && d <= b;
}

/** 松手：返回选中的几天（至少两天才算拖选，只点一下返回 null），并清掉选区 */
export function finishRange(at: string): string[] | null {
	if (!range.start) return null;
	const [a, b] = range.start <= at ? [range.start, at] : [at, range.start];
	range.start = null;
	range.end = null;
	if (a === b) return null;
	const out: string[] = [];
	for (let x = a; x <= b; x = addDays(x, 1)) out.push(x);
	return out;
}

export function clearRange(): void {
	range.start = null;
	range.end = null;
}

/**
 * 拖过几天松手后（或空白处菜单「新建期间」），直接在荧光笔预览条内原地写名字保存为期间；
 * 回车或点别处保存，Esc 或空着失焦放弃。
 */
export interface PendingSpan {
	dates: string[] | null;
	value: string;
	categoryId: string | null;
	/** 随选中分类或名称更新的预览色；前端绑定 lp-pc-${pending.color} 即可。 */
	readonly color: ColorKey;
}

let pendingPlugin: LexDaysPlugin | null = null;

export const pending: PendingSpan = $state<PendingSpan>({
	dates: null, value: '', categoryId: null,
	get color(): ColorKey {
		if (!pendingPlugin) return 'gray';
		const categories = pendingPlugin.settings.categories;
		if (pending.categoryId) {
			const picked = categoryOf([pending.categoryId], categories);
			if (picked) return picked.color;
		}
		const span = parseSpanName(pending.value.trim());
		return categoryOf(span.categoryId ? [span.categoryId] : [], categories,
			pendingPlugin.projects.tagsOfText(span.name))?.color ?? 'gray';
	},
});

/** 单天或多天的原地期间输入，默认无分类灰，可随时点选内联分类色点切换。 */
export function startPending(dates: string[], plugin: LexDaysPlugin): void {
	pendingPlugin = plugin;
	pending.dates = dates;
	pending.value = '';
	pending.categoryId = null;
}

export function setPendingCategory(id: string | null): void {
	pending.categoryId = id;
}

export function togglePendingCategory(id: string): void {
	pending.categoryId = pending.categoryId?.toLowerCase() === id.toLowerCase() ? null : id;
}

export function inPending(d: string): boolean {
	return !!pending.dates && pending.dates.includes(d);
}

export function cancelPending(): void {
	pending.dates = null;
	pending.value = '';
	pending.categoryId = null;
	pendingPlugin = null;
}

export async function commitPending(plugin: LexDaysPlugin): Promise<void> {
	const dates = pending.dates;
	const v = pending.value.trim();
	const categoryId = pending.categoryId;
	cancelPending();
	if (!dates || !dates.length || !v) return;
	if (categoryId) await plugin.actions.addSpan(v, dates, categoryId);
	else await plugin.actions.addSpan(v, dates);
}
