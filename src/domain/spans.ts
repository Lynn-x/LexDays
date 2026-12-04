// 期间（日记模板设计第九节、期间与日程.md）：每天日记属性 tags 里带「期间/」前缀的同一个标签，连着几天就连成一条。
// 纯函数：给一周（或一行）的日期和每天的标签，算出每条长条从第几格到第几格、放在第几道。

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
export function spanCells(days: string[], tagsOf: (date: string) => string[], prefix: string, prevDay: string, nextDay: string, breaks: number[] = [], folds: number[] = []): { cells: (SpanCell | null)[][]; lanes: number } {
	const before = new Set(spanNames(tagsOf(prevDay), prefix));
	const after = new Set(spanNames(tagsOf(nextDay), prefix));
	return cellsOf(days, spansInRow(days, tagsOf, prefix), before, after, breaks, folds);
}

/** 跨天日程在周视图里：和期间一样按道对齐，同一排连着的几天画成一条（11-27 用户：「连起来」） */
export function rangeCells(days: string[], items: RangeItem[], breaks: number[] = [], folds: number[] = []): { cells: (SpanCell | null)[][]; lanes: number } {
	const first = days[0]!, last = days[days.length - 1]!;
	const before = new Set(items.filter((i) => i.start < first).map((i) => i.id));
	const after = new Set(items.filter((i) => i.end > last).map((i) => i.id));
	return cellsOf(days, rangesInRow(days, items), before, after, breaks, folds);
}

function cellsOf(days: string[], segs: SpanSeg[], before: Set<string>, after: Set<string>, breaks: number[], folds: number[]): { cells: (SpanCell | null)[][]; lanes: number } {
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
