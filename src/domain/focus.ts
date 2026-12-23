import { indentWidth, listContentColumn, scanBody, splitLines, subItemEnd } from './note';
import { parseTaskLine } from './task';

type SourceRow = { line: number; raw: string; lastSkipLine?: number };
type Occurrence = { line: number; prose: boolean };

export interface SourceSnapshot {
	startLines: string[];
	startLineNo: number;
	startRawLine: string;
	startSectionPath: string | undefined;
	startChildLines: string[];
	startRawOccurrences: Occurrence[];
	startNonProseRawCount: number;
	startValidLines: number[];
	startCandidates: number[];
}

/** 同一文件、同一类来源共用不可变字符串和有效行号。只在选中时展开，
 * 不把整篇笔记作为可序列化字段挂到每一条索引记录和重复实例上。 */
export type ReadSource = (target: SourceRow) => SourceSnapshot | null;

function sourceLines(rows: SourceRow[]) {
	return new Map(rows.map((r) => [r.line, r.lastSkipLine ?? r.line]));
}

export function indexSource(content: string, rows: SourceRow[]): ReadSource {
	const valid = sourceLines(rows);
	return (target) => {
		const { lines } = splitLines(content);
		const { line, raw } = target;
		if (lines[line] !== raw || !valid.has(line)) return null;
		const body = sourceSections(lines, raw, valid);
		const snapshot: SourceSnapshot = {
			startLines: lines, startLineNo: line, startRawLine: raw, startSectionPath: body.sections.get(line),
			startChildLines: lines.slice(line + 1, body.sourceEnd(line)),
			startRawOccurrences: body.occurrences, startNonProseRawCount: body.nonProseCount,
			startValidLines: [...valid.keys()].filter((i) => lines[i] === raw), startCandidates: [],
		};
		snapshot.startCandidates = snapshot.startValidLines.filter((i) => sameBlock(snapshot, lines, i, body));
		return snapshot;
	};
}

function sourceSections(lines: string[], raw: string, valid: ReadonlyMap<number, number>) {
	const { headings, headingStarts, rows, listItemEnds } = scanBody(lines);
	const setextStarts = new Set(headingStarts.values());
	const sections = new Map<number, string>();
	const path: string[] = [];
	const occurrences: Occurrence[] = [];
	let nonProseCount = 0;
	for (let i = 0; i < lines.length; i++) {
		const heading = headings.get(i);
		if (heading) {
			// 下标表示级别，跳级时留下空位。同级或更高级标题清掉下级路径。
			path.length = heading.level - 1;
			path.push(heading.text);
		}
		if (lines[i] !== raw) continue;
		const prose = rows[i] !== undefined;
		if (!prose) nonProseCount++;
		occurrences.push({ line: i, prose });
		if (path.length) sections.set(i, JSON.stringify(path));
	}
	// end 是块后的第一行。每个新纳入的子行都可能开启自己的列表容器，
	// 一次向前扫描即可逐层纳入其懒续行，再从容器外继续认领缩进子行。
	const indent = indentWidth(raw);
	const task = parseTaskLine(raw);
	function sourceEnd(line: number) {
		let end = line + 1;
		for (let i = line; i < lines.length; i++) {
			if (i >= end) {
				const child = lines[i]!;
				if (!child.trim()) continue;
				if (headings.has(i) || setextStarts.has(i) || indentWidth(child) <= indent) break;
			}
			end = Math.max(end, listItemEnds.get(i) ?? i + 1);
		}
		while (end > line + 1 && !lines[end - 1]!.trim()) end--;
		// 缩进标题能截断 Markdown 块，却未必截断父待办的子列表或规则的跳过日。
		// 只补到最后一条已认领的子项，不从该处继续吞入后节的说明。
		return Math.max(end, (valid.get(line) ?? line) + 1, task ? subItemEnd(lines, line, rows) : line + 1);
	}
	return { sections, occurrences, nonProseCount, rows, sourceEnd };
}

function sameBlock(start: SourceSnapshot, lines: string[], at: number, body: ReturnType<typeof sourceSections>): boolean {
	if (body.sections.get(at) !== start.startSectionPath) return false;
	const children = start.startChildLines;
	const first = at + 1, extra = body.sourceEnd(at) - first - children.length;
	if (extra === 0) return children.every((child, i) => lines[first + i] === child);
	// 唯一来源允许在块尾原有的顶格说明前插入普通说明。内部续行和空行、同文候选均严格核对。
	if (extra < 0 || start.startRawOccurrences.length !== 1 || body.occurrences.length !== 1) return false;
	let tail = children.length;
	while (tail && /^\S/.test(children[tail - 1]!)) tail--;
	if (tail === children.length) return false;
	for (let i = first + tail; i < first + tail + extra; i++) {
		if (!/^\S/.test(body.rows[i] ?? '')) return false;
	}
	return children.every((child, i) => lines[first + i + (i < tail ? 0 : extra)] === child);
}

/** 以目标块两端为界，分别对齐未动行。允许插入或删除无关行，但不能把原槽位
 * 被改名的条目当成插入的说明，也不能跨过原来位于另一侧的锚点去认领同文行。 */
function aligned(before: string[], after: string[], sources: Set<number>, offset: number, direction: 1 | -1): boolean {
	const inserting = after.length > before.length;
	const shorter = inserting ? before : after, longer = inserting ? after : before;
	let next = 0;
	// 从文件两端向内对齐。新条目和原位置之间有未变锚点才是无关插入。
	const at = (lines: string[], i: number) => direction === 1 ? i : lines.length - 1 - i;
	for (let i = 0; i < longer.length; i++) {
		const index = at(longer, i);
		if (longer[index] === shorter[at(shorter, next)]) next++;
		else if (inserting && next === shorter.length && sources.has(offset + index)) return false;
	}
	return next === shorter.length;
}

/** rows 必须来自 Writer 这一刻按对应业务规则解析的全文，不能使用旧索引或当日投影。 */
export function locateSourceRow(lines: string[], rows: SourceRow[], start: SourceSnapshot): number {
	const { startLineNo: line, startRawLine: raw, startLines, startCandidates } = start;
	const valid = sourceLines(rows.filter((row) => row.raw === raw));
	const body = sourceSections(lines, raw, valid);
	if (body.nonProseCount > start.startNonProseRawCount) return -1;
	const candidates = [...valid.keys()].filter((at) => sameBlock(start, lines, at, body));
	if (candidates.includes(line)) {
		// 完全相同的多个块只能按未变化的位置序列选中，不能让后一条顶替前一条。
		if (startCandidates.length > 1 && (candidates.length !== startCandidates.length
			|| candidates.some((at, i) => at !== startCandidates[i]))) return -1;
		return line;
	}
	// 同文两条即使子项可区分也不允许整体平移。
	if (start.startValidLines.length !== 1 || valid.size !== 1
		|| startCandidates.length !== 1 || candidates.length !== 1) return -1;
	const at = candidates[0]!;
	// 旧示例可以随全文平移到旧行号，但同文行不能跨过目标或从正文变成示例。
	if (body.occurrences.some((current, i) => {
		const previous = start.startRawOccurrences[i];
		return !previous || previous.prose !== current.prose
			|| Math.sign(previous.line - line) !== Math.sign(current.line - at);
	})) return -1;
	const end = body.sourceEnd(at);
	const sources = new Set(rows.map((row) => row.line));
	// 原槽位若变成同缩进普通列表，也可能是被改写的原项。锚点外的新增行仍可对齐。
	const indent = indentWidth(raw);
	for (const [i, text] of body.rows.entries()) {
		if (text && indentWidth(text) === indent && listContentColumn(text) !== undefined) sources.add(i);
	}
	const before = startLines.slice(0, line), now = lines.slice(0, at);
	return aligned(before, now, sources, 0, 1)
		&& aligned(startLines.slice(line + 1 + start.startChildLines.length), lines.slice(end), sources, end, -1) ? at : -1;
}

export function updateSourceRow(content: string, rows: SourceRow[], start: SourceSnapshot, change: (raw: string) => string): string | null {
	const line = locateSourceRow(splitLines(content).lines, rows, start);
	if (line < 0) return null;
	const parts = content.split(/(\r?\n)/);
	parts[line * 2] = change(start.startRawLine);
	return parts.join('');
}
