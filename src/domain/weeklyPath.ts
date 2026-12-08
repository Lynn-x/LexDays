import { isoWeek } from './dates';

/** 仅比文件路径，不读正文。明确命中 ISO 年+周号才提示；结果用稳定优先级消除遍历顺序影响。 */
export function mismatchWeeklyPath(paths: readonly string[], expected: string, date: string): string | null {
	const { year, week } = isoWeek(date), number = week < 10 ? `0?${week}` : String(week);
	const token = new RegExp(`(?<![0-9A-Za-z])${year}(?:-[wW]${number}|-${number}|年第${number}周)(?![0-9A-Za-z])`);
	const expectedName = expected.split('/').pop()!.slice(0, -3).toLowerCase();
	const folder = expected.split('/').slice(0, -1);
	const candidates = paths.flatMap((path) => {
		if (path === expected || !path.endsWith('.md')) return [];
		const name = path.split('/').pop()!.slice(0, -3);
		// 2026-12-09、2026-50-01 等日期形文件名不能被 year-week 的前半截误命中。
		if (/(?:^|\D)\d{4}-\d{1,2}-\d{1,2}(?:\D|$)/.test(name)) return [];
		const match = token.exec(name);
		if (!match) return [];
		const parts = path.split('/').slice(0, -1);
		let common = 0;
		while (common < folder.length && common < parts.length && folder[common] === parts[common]) common++;
		const rank = name.toLowerCase() === expectedName ? 0 : name === match[0] ? 1 : 2;
		return [{ path, rank, common, depth: parts.length }];
	});
	candidates.sort((a, b) => a.rank - b.rank || b.common - a.common || a.depth - b.depth || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return candidates[0]?.path ?? null;
}
