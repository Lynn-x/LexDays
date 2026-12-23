// 随便翻一天（#135）：从过去写过东西的日记里均匀抽一天。纯函数，数据由索引给。

/** 一篇日记里有没有写过东西：索引里已经数好的几样，加元数据缓存里有没有正文段落 */
export interface DayFacts {
	date: string;
	tasks: number;
	memos: number;
	schedules: number;
	images: number;
	summary: string;
	mood: boolean;
	/** 标题和属性以外还有正文（段落、列表、引用、表格、代码等） */
	prose: boolean;
}

export function hasDayContent(f: DayFacts): boolean {
	return f.tasks > 0 || f.memos > 0 || f.schedules > 0 || f.images > 0 || !!f.summary.trim() || f.mood || f.prose;
}

/**
 * 只抽今天以前、写过东西的日记；空模板不算。
 * 尽量不抽到当前已经选中的那天；只剩那一天时仍然给它。没有可抽的返回 null（不新建日记）。
 */
export function pickRandomPastDay(days: readonly DayFacts[], today: string, current?: string | null, random: () => number = Math.random): string | null {
	const pool = days.filter((d) => d.date < today && hasDayContent(d)).map((d) => d.date);
	if (!pool.length) return null;
	const others = current ? pool.filter((d) => d !== current) : pool;
	const from = others.length ? others : pool;
	const i = Math.min(from.length - 1, Math.floor(random() * from.length));
	return from[i]!;
}

/** 五年视图从哪天开始摆：抽到的年份在近五年里，就摆在今年这一页（抽到的那年在其中一段）；更早的就摆在那一年 */
export function fiveAnchorFor(picked: string, today: string): string {
	const y = Number(picked.slice(0, 4));
	const now = Number(today.slice(0, 4));
	const md = picked.slice(5);
	if (y >= now - 4 && md !== '02-29') return `${now}-${md}`;
	return picked;
}
