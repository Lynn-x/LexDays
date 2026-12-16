// 周视图时间轴（界面稿 视图-周-时间轴.png；用户 11-27 参考的纸质周计划：06–24 点按小时）的纯计算：
// 钟点 ↔ 位置、按 15 分钟吸附（功能规划-群聊.md 第六节）、日程跨天时每天画哪一段。

export const DAY_START = 6;
export const DAY_END = 24;

export function toMinutes(t: string): number {
	const [h, m] = t.split(':').map(Number);
	return (h ?? 0) * 60 + (m ?? 0);
}

export function fromMinutes(min: number): string {
	const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(min)));
	return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * 纯 24 小时钟点输入归一化（代替 Chromium 原生 <input type="time">，杜绝系统区域语言渲染中文「上午/下午」）：
 * 空串返回 ''；支持 '9:30'、'09:30'、'930'、'1405'、'9'、全角冒号 '09：30'；非法返回 null。
 */
export function normalizeTimeInput(raw: string, allowEnd24 = false): string | null {
	const s = raw.trim().replace(/：/g, ':');
	if (!s) return '';
	if (allowEnd24 && (s === '24:00' || s === '2400' || s === '24')) return '24:00';
	let h: number;
	let m: number;
	const colon = /^(\d{1,2}):(\d{1,2})$/.exec(s);
	if (colon) {
		h = Number(colon[1]);
		m = Number(colon[2]);
	} else if (/^\d{3,4}$/.test(s)) {
		h = Number(s.slice(0, -2));
		m = Number(s.slice(-2));
	} else if (/^\d{1,2}$/.test(s)) {
		h = Number(s);
		m = 0;
	} else {
		return null;
	}
	if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
	return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 上下方向键按分钟步进 24 小时钟点（默认 ±15 分钟） */
export function stepTimeInput(current: string, deltaMinutes: number, fallback = '09:00'): string {
	const norm = normalizeTimeInput(current, true) || fallback;
	const base = norm === '24:00' ? 24 * 60 : toMinutes(norm);
	const wrapped = ((base + deltaMinutes) % 1440 + 1440) % 1440;
	return fromMinutes(wrapped);
}

/** 在时间轴上的位置（0–1）；早于开始的压到顶，晚于结束的压到底 */
export function pos(min: number, start = DAY_START, end = DAY_END): number {
	return Math.max(0, Math.min(1, (min - start * 60) / ((end - start) * 60)));
}

/** 鼠标在时间轴上的比例 → 钟点，按 step 分钟吸附 */
export function timeAt(ratio: number, step = 15, start = DAY_START, end = DAY_END): string {
	const raw = start * 60 + ratio * (end - start) * 60;
	return fromMinutes(Math.round(raw / step) * step);
}

/** 一条日程在某天画哪一段（分钟）：当天开始、跨天的中间几天整天、最后一天到结束 */
export function segmentOn(day: string, s: { date: string; start: string; end?: string; endDate?: string }, defaultLen = 60): { from: number; to: number } | null {
	const last = s.endDate ?? s.date;
	if (day < s.date || day > last) return null;
	const from = day === s.date ? toMinutes(s.start) : DAY_START * 60;
	let to: number;
	if (day === last) to = s.end ? toMinutes(s.end) : (day === s.date ? from + defaultLen : DAY_END * 60);
	else to = DAY_END * 60;
	if (to <= from) to = from + 30;
	return { from, to };
}

/**
 * 时间轴上一天里的块怎么并排（照苹果日历、Fantastical）：按「连通重叠簇」各自分栏。
 * 时间上直接或间接（A 叠 B、B 叠 C）连在一起的块算一簇，簇里按开始先后放进第一条空出来的栏，
 * lanes 是这一簇用到的栏数；和谁都不重叠的块 lanes = 1，占满整列，不被别处的冲突劈窄。
 * 首尾相接（前一个 10:00 结束、后一个 10:00 开始）不算重叠。返回按开始先后（同开始的长的在前）排好的新数组。
 */
export function placeLanes<T extends { from: number; to: number }>(items: readonly T[]): (T & { lane: number; lanes: number })[] {
	const sorted = [...items].sort((a, b) => a.from - b.from || b.to - a.to);
	const out: (T & { lane: number; lanes: number })[] = [];
	let cluster: (T & { lane: number; lanes: number })[] = [];
	let ends: number[] = [];
	let clusterEnd = -Infinity;
	const close = () => {
		for (const b of cluster) b.lanes = Math.max(1, ends.length);
		out.push(...cluster);
		cluster = [];
		ends = [];
		clusterEnd = -Infinity;
	};
	for (const item of sorted) {
		if (item.from >= clusterEnd) close();
		let lane = ends.findIndex((e) => e <= item.from);
		if (lane < 0) { lane = ends.length; ends.push(item.to); } else ends[lane] = item.to;
		cluster.push({ ...item, lane, lanes: 1 });
		clusterEnd = Math.max(clusterEnd, item.to);
	}
	close();
	return out;
}

/** 时间轴每列左边留的宽度、右边留的缝（em，跟块的字号走）：
 * 只有每页第一栏（周一、周五）画钟点刻度，留 1.6em 的数字栏；其余几栏没有刻度，左边只留和右边一样的一道缝 */
export const HOUR_GUTTER_EM = 1.6;
export const RIGHT_GAP_EM = 0.2;
export const EDGE_GUTTER_EM = RIGHT_GAP_EM;

/**
 * 并排的块横向放在哪（CSS 的 left / width）：左栏和右缝整列只扣一次，剩下的宽度按 lanes 等分，栏与栏之间留 gap。
 * 有刻度的栏、只有一栏时就是原来的「left 1.6em、width 100% - 1.8em」；没刻度的栏传 EDGE_GUTTER_EM。
 */
export function laneBox(lane: number, lanes: number, gap = 'var(--lp-sp-0)', gutterEm = HOUR_GUTTER_EM): { left: string; width: string } {
	const n = Math.max(1, lanes);
	const reserve = `${gutterEm + RIGHT_GAP_EM}em`;
	if (n === 1) return { left: `${gutterEm}em`, width: `calc(100% - ${reserve})` };
	const col = `(100% - ${reserve} - ${n - 1} * ${gap}) / ${n}`;
	return {
		left: lane === 0 ? `${gutterEm}em` : `calc(${gutterEm}em + (${col} + ${gap}) * ${lane})`,
		width: `calc(${col})`,
	};
}
