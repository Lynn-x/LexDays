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
