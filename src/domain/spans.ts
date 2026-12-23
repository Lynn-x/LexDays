// 期间：每天日记属性 tags 里带「期间/」前缀的同一个标签，连着几天就连成一条。
// 纯函数：给一周（或一行）的日期和每天的标签，算出每条长条从第几格到第几格、放在第几道。
import { tagName, tagsOf } from './category';

export interface SpanSeg {
	name: string;
	/** 这一行里的起止格（含） */
	start: number;
	end: number;
	/** 第几道（从 0 开始），同一道里的长条不重叠 */
	lane: number;
}

export function renameSpanTag(list: string[], prefix: string, oldName: string, nextName: string): string[] {
	const old = spanTag(prefix, oldName).toLowerCase();
	const next = spanTag(prefix, nextName);
	const seen = new Set<string>();
	return list.flatMap((tag) => {
		const value = tag.replace(/^#/, '').toLowerCase() === old ? next : tag;
		const key = value.replace(/^#/, '').toLowerCase();
		if (seen.has(key)) return [];
		seen.add(key);
		return [value];
	});
}

export function spanNames(tags: string[], prefix: string): string[] {
	const p = prefix.toLowerCase();
	return tags.filter((t) => t.toLowerCase().startsWith(p) && t.length > prefix.length).map((t) => t.slice(prefix.length));
}

export function spansInRow(days: string[], tagsOf: (date: string) => string[], prefix: string): SpanSeg[] {
	const names = days.map((d) => new Set(spanNames(tagsOf(d), prefix)));
	const runs: Omit<SpanSeg, 'lane'>[] = [];
	const all = new Set<string>();
	names.forEach((s) => s.forEach((n) => all.add(n)));
	for (const name of all) {
		let i = 0;
		while (i < days.length) {
			if (!names[i]!.has(name)) { i++; continue; }
			let j = i;
			while (j + 1 < days.length && names[j + 1]!.has(name)) j++;
			runs.push({ name, start: i, end: j });
			i = j + 1;
		}
	}
	return placeLanes(runs);
}

/** 跨天的一件事（日程）：从哪天到哪天（含） */
export interface RangeItem { id: string; start: string; end: string }

/** 一行几天里，每件跨天的事从第几格到第几格、放第几道（name 就是 id） */
export function rangesInRow(days: string[], items: RangeItem[]): SpanSeg[] {
	const first = days[0]!, last = days[days.length - 1]!;
	const runs: Omit<SpanSeg, 'lane'>[] = [];
	for (const it of items) {
		if (it.end < first || it.start > last) continue;
		const a = it.start <= first ? 0 : days.indexOf(it.start);
		const b = it.end >= last ? days.length - 1 : days.indexOf(it.end);
		if (a >= 0 && b >= a) runs.push({ name: it.id, start: a, end: b });
	}
	return placeLanes(runs);
}

function placeLanes(runs: Omit<SpanSeg, 'lane'>[]): SpanSeg[] {
	runs.sort((a, b) => a.start - b.start || b.end - a.end || a.name.localeCompare(b.name));
	const laneEnds: number[] = [];
	return runs.map((r) => {
		let lane = laneEnds.findIndex((e) => e < r.start);
		if (lane < 0) { lane = laneEnds.length; laneEnds.push(r.end); } else laneEnds[lane] = r.end;
		return { ...r, lane };
	});
}

/** 一天里某一道上的那一段期间（周视图一栏一天，要按道对齐，连着的几天画成一笔） */
export interface SpanCell {
	name: string;
	/** 真正从这天开始（起笔有笔触）；不是的话这头平切，接着上一周 */
	start: boolean;
	/** 真正到这天结束 */
	end: boolean;
	/** 这天是这周最后一天、期间延续到下一周 */
	more: boolean;
	/** 连着的这一截从这格开始画：cols＝横跨几栏（整截一笔，名字写在整笔正中）；不是开头的格子是 0，自己不画 */
	cols: number;
	/** 这一截里跨过几道中缝（中缝比栏缝宽，算宽度要分开算） */
	folds: number;
	/** 中缝在这一笔的第几栏之后（从这格数，1＝紧挨着这格右边）；没跨中缝是 0。画中缝处积墨那一道用 */
	foldCol: number;
	/** 这一截的末尾就是期间的真正结尾（收笔有笔触）；否则那头平切，接到下一排或下一周 */
	tail: boolean;
}

/**
 * 周视图的期间：连着的几天画成一笔，名字只写一次、写在整笔正中。
 * breaks：在这些下标前断开（八格换排：周三在上排、周四在下排）。
 * folds：这些下标前是中缝（11-27 用户：「中缝也可以连起来啊」）——不断开，只是宽度按中缝算。
 * 返回每天一列、每道一格（没有就是 null），lanes 是这周一共几道。
 */
/** 周八格：上排 周一 | 周二 周三（0 | 1 2），下排 周四 周五 | 周六 周日（3 4 | 5 6） */
export const WEEK_GRID_LAYOUT = { length: 7, rowBreaks: [3], foldCols: [1, 5] } as const;
/** 周时间轴：周一~周四 | 周五~周日（0 1 2 3 | 4 5 6） */
export const WEEK_TIMELINE_LAYOUT = { length: 7, rowBreaks: [], foldCols: [4] } as const;

export function spanCells(days: string[], tagsOf: (date: string) => string[], prefix: string, prevDay: string, nextDay: string, breaks: readonly number[] = [], folds: readonly number[] = []): { cells: (SpanCell | null)[][]; lanes: number } {
	const before = new Set(spanNames(tagsOf(prevDay), prefix));
	const after = new Set(spanNames(tagsOf(nextDay), prefix));
	return cellsOf(days, spansInRow(days, tagsOf, prefix), before, after, breaks, folds);
}

/** 跨天日程在周视图里：和期间一样按道对齐，同一排连着的几天画成一条（11-27 用户：「连起来」） */
export function rangeCells(days: string[], items: RangeItem[], breaks: readonly number[] = [], folds: readonly number[] = []): { cells: (SpanCell | null)[][]; lanes: number } {
	const first = days[0]!, last = days[days.length - 1]!;
	const before = new Set(items.filter((i) => i.start < first).map((i) => i.id));
	const after = new Set(items.filter((i) => i.end > last).map((i) => i.id));
	return cellsOf(days, rangesInRow(days, items), before, after, breaks, folds);
}

function cellsOf(days: string[], segs: SpanSeg[], before: Set<string>, after: Set<string>, breaks: readonly number[], folds: readonly number[]): { cells: (SpanCell | null)[][]; lanes: number } {
	const lanes = segs.reduce((m, x) => Math.max(m, x.lane + 1), 0);
	const cells: (SpanCell | null)[][] = days.map(() => Array.from({ length: lanes }, () => null));
	for (const s of segs) {
		// 在换排处切成几截，每截一笔
		const pieces: [number, number][] = [];
		let a = s.start;
		for (const b of breaks) if (b > a && b <= s.end) { pieces.push([a, b - 1]); a = b; }
		pieces.push([a, s.end]);
		const heads = new Map(pieces.map(([x, y]) => [x, y]));
		const realEnd = (y: number) => y === s.end && !(y === days.length - 1 && after.has(s.name));
		for (let i = s.start; i <= s.end; i++) {
			const pieceEnd = heads.get(i);
			cells[i]![s.lane] = {
				name: s.name,
				start: i === s.start && !(i === 0 && before.has(s.name)),
				end: realEnd(i),
				more: i === days.length - 1 && after.has(s.name),
				cols: pieceEnd === undefined ? 0 : pieceEnd - i + 1,
				folds: pieceEnd === undefined ? 0 : folds.filter((f) => f > i && f <= pieceEnd).length,
				foldCol: pieceEnd === undefined ? 0 : (folds.find((f) => f > i && f <= pieceEnd) ?? i) - i,
				tail: pieceEnd !== undefined && realEnd(pieceEnd),
			};
		}
	}
	return { cells, lanes };
}

/** 新建期间时写进每天的标签：期间/名字（标签不能有空格，空格换成短横） */
export function spanTag(prefix: string, name: string): string {
	return prefix + name.trim().replace(/\s+/g, '-').replace(/^#/, '');
}

const sameTag = (a: string, b: string) => tagName(a).toLowerCase() === tagName(b).toLowerCase();
/** 列表写法保留每一项原样；字符串写法按逗号、空白拆开 */
const tagList = (raw: unknown): string[] => Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && !!tagName(v)) : tagsOf(raw);

/** 属性 tags 里加一个期间标签。tags 写成「a, b」字符串或列表都认；已有（不分大小写、带不带 #）就原样返回，
 *  否则返回列表写法。 */
export function withSpanTag(raw: unknown, tag: string): unknown {
	const list = tagList(raw);
	if (list.some((x) => sameTag(x, tag))) return raw;
	return [...list, tagName(tag)];
}

/** 属性 tags 里去掉一个期间标签（字符串和列表写法都认）；没有这个标签就原样返回 */
export function withoutSpanTag(raw: unknown, tag: string): unknown {
	const list = tagList(raw);
	if (!list.some((x) => sameTag(x, tag))) return raw;
	return list.filter((x) => !sameTag(x, tag));
}

/** 拖选新建期间在当前格（下标 col）的分段与跨中缝延伸信息 */
export interface PendingSeg {
	/** 是否是这一排连续选中段的第一格 */
	isSegStart: boolean;
	/** 从当前格起这一排连续选中的列数（仅 isSegStart 为 true 时 > 0） */
	cols: number;
	/** 这一段跨过的中缝数 */
	folds: number;
	/** 左侧紧贴中缝且同行前一格也被选中 */
	foldL: boolean;
	/** 右侧紧贴中缝且同行后一格也被选中 */
	foldR: boolean;
}

/** 按同行断点 breaks 与中缝位置 folds 计算新建期间在 col 格的延伸状态与跨列数 */
export function pendingSegment(col: number, selectedCols: readonly boolean[], breaks: readonly number[] = [], folds: readonly number[] = []): PendingSeg {
	if (!selectedCols[col]) return { isSegStart: false, cols: 0, folds: 0, foldL: false, foldR: false };
	const prevSameRow = col > 0 && !breaks.includes(col) && !!selectedCols[col - 1];
	const nextSameRow = col + 1 < selectedCols.length && !breaks.includes(col + 1) && !!selectedCols[col + 1];
	const foldL = prevSameRow && folds.includes(col);
	const foldR = nextSameRow && folds.includes(col + 1);
	if (prevSameRow) return { isSegStart: false, cols: 0, folds: 0, foldL, foldR };
	let cols = 1;
	let foldCount = 0;
	for (let k = col + 1; k < selectedCols.length; k++) {
		if (breaks.includes(k) || !selectedCols[k]) break;
		cols++;
		if (folds.includes(k)) foldCount++;
	}
	return { isSegStart: true, cols, folds: foldCount, foldL, foldR };
}

/** 把同排连续选中的新建期间段换算为输入框外层宽度（含栏缝与中缝） */
export function pendingSpanWidth(seg: PendingSeg): string | undefined {
	if (!seg.isSegStart || seg.cols <= 1) return undefined;
	const gaps = seg.cols - 1 - seg.folds;
	const parts = [`${seg.cols * 100}%`];
	if (gaps > 0) parts.push(`${gaps} * var(--lp-gap)`);
	if (seg.folds > 0) parts.push(`${seg.folds} * var(--lp-fold)`);
	return `calc(${parts.join(' + ')})`;
}
