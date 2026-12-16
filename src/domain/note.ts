// 按标题找段落、往标题下插行、待办块、整篇的待办和快速笔记（纯函数）。
import { moodOf } from './mood';
import { calendarFields } from './calendarFields';
import { parseScheduleLine } from './schedule';
import { MEMO_RE, locateLine, parseTaskLine, type ParsedTask } from './task';

export function splitLines(content: string): { lines: string[]; eol: string } {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	return { lines: content.split(/\r?\n/), eol };
}

export function joinLines(lines: string[], eol: string): string {
	return lines.join(eol);
}

/** 属性区（YAML）占到哪一行为止（不含）；没有属性区返回 0 */
export function frontmatterEnd(lines: string[]): number {
	if (lines[0]?.trim() !== '---') return 0;
	for (let i = 1; i < lines.length; i++) {
		if (lines[i]?.trim() === '---' || lines[i]?.trim() === '...') return i + 1;
	}
	return 0;
}

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

export function parseHeading(line: string): { level: number; text: string } | null {
	const m = HEADING_RE.exec(line);
	return m ? { level: m[1]!.length, text: m[2]!.trim() } : null;
}

/** 设置里写的是「## 待办」；也接受只写「待办」（按二级标题算） */
export function normalizeHeading(h: string): { level: number; text: string } {
	return parseHeading(h.trim()) ?? { level: 2, text: h.trim() };
}

/** 仅新建且无模板的日记使用；已有笔记的结构不动。 */
export function dailySkeleton(headings: string[]): string {
	const lines = headings.filter((h) => h.trim()).map((h) => {
		const { level, text } = normalizeHeading(h);
		return `${'#'.repeat(level)} ${text}`;
	});
	return [...new Set(lines)].map((h) => `${h}\n\n`).join('');
}

/** 不在代码块里的标题行 */
function headingAt(lines: string[], from: number): Map<number, { level: number; text: string }> {
	const out = new Map<number, { level: number; text: string }>();
	let fence = false;
	for (let i = from; i < lines.length; i++) {
		const l = lines[i] ?? '';
		if (/^\s*(```|~~~)/.test(l)) fence = !fence;
		if (fence) continue;
		const h = parseHeading(l);
		if (h) out.set(i, h);
	}
	return out;
}

export function findHeading(lines: string[], heading: string): number {
	const want = normalizeHeading(heading);
	for (const [i, h] of headingAt(lines, frontmatterEnd(lines))) {
		if (h.level === want.level && h.text === want.text) return i;
	}
	return -1;
}

/** 段落结束在哪一行（不含）：下一个同级或更高级标题，或文件末尾 */
export function sectionEnd(lines: string[], headingLine: number): number {
	const level = parseHeading(lines[headingLine] ?? '')?.level ?? 6;
	for (const [i, h] of headingAt(lines, headingLine + 1)) {
		if (h.level <= level) return i;
	}
	return lines.length;
}

/** 往某个标题下面的最后追加几行；没有这个标题就在文件末尾补上标题 */
export function insertUnderHeading(content: string, heading: string, add: string[]): string {
	const { lines, eol } = splitLines(content);
	const h = findHeading(lines, heading);
	if (h < 0) {
		const out = [...lines];
		while (out.length > 0 && out[out.length - 1] === '') out.pop();
		if (out.length > 0) out.push('');
		const { level, text } = normalizeHeading(heading);
		out.push(`${'#'.repeat(level)} ${text}`, '', ...add, '');
		return joinLines(out, eol);
	}
	const end = sectionEnd(lines, h);
	let last = -1;
	for (let i = end - 1; i > h; i--) {
		if ((lines[i] ?? '').trim() !== '') { last = i; break; }
	}
	const out = [...lines];
	if (last >= 0) {
		out.splice(last + 1, 0, ...add);
		return joinLines(out, eol);
	}
	// 标题下还是空的（模板刚建好那样）：标题、空行、新行、空行、下一个标题
	if (out[h + 1] === '' && h + 1 < out.length) {
		const needBlankAfter = h + 2 < out.length && out[h + 2] !== '';
		out.splice(h + 2, 0, ...add, ...(needBlankAfter ? [''] : []));
	} else {
		const needBlankAfter = h + 1 < out.length;
		out.splice(h + 1, 0, '', ...add, ...(needBlankAfter ? [''] : []));
	}
	return joinLines(out, eol);
}

function indentWidth(s: string): number {
	let w = 0;
	for (const ch of s) {
		if (ch === ' ') w += 1;
		else if (ch === '\t') w += 4;
		else break;
	}
	return w;
}

/** 一条待办连同它下面缩进更深的子行（子待办、续行），返回 [起, 止) */
export function blockRange(lines: string[], line: number): [number, number] {
	const base = indentWidth(lines[line] ?? '');
	let end = line + 1;
	while (end < lines.length) {
		const l = lines[end] ?? '';
		if (l.trim() === '' || indentWidth(l) <= base) break;
		end++;
	}
	return [line, end];
}

/** 待办下面缩进的子待办（标准 Markdown 缩进的「- [ ] 」），depth 是相对父待办多缩进几层（0＝直属） */
export interface SubTask { line: number; checked: boolean; text: string; raw: string; depth: number }

export interface FileTask extends ParsedTask {
	line: number;
	raw: string;
	/** 只在有子行时才有，没有子行的老待办对象不变 */
	subtasks?: SubTask[];
}

const SUB_TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s\[)(.)(\](?:\s|$))(.*)$/;
const SUB_ITEM_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/;

/** 父待办块里的子待办（Tab 或空格缩进都认）；别的缩进行只算层次、不列出，围栏代码块里的不算 */
export function subItems(lines: string[], line: number): SubTask[] {
	const [, end] = blockRange(lines, line);
	const subtasks: SubTask[] = [];
	const levels: number[] = [];
	let fence = false;
	for (let i = line + 1; i < end; i++) {
		const raw = lines[i] ?? '';
		if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
		if (fence || !raw.trim()) continue;
		const w = indentWidth(raw);
		const item = SUB_ITEM_RE.exec(raw);
		if (item) {
			while (levels.length && levels[levels.length - 1]! >= w) levels.pop();
			levels.push(w);
		}
		const depth = Math.max(0, (item ? levels.length : levels.length + 1) - 1);
		const task = SUB_TASK_RE.exec(raw);
		if (task) subtasks.push({ line: i, checked: task[2]!.toLowerCase() === 'x', text: task[4]!.trim(), raw, depth });
	}
	return subtasks;
}

/** 子行缩进：已有子行沿用第一条直属子行的缩进；没有子行就父缩进加一个 Tab */
function childIndent(lines: string[], at: number, end: number): string {
	for (let i = at + 1; i < end; i++) {
		const l = lines[i] ?? '';
		if (l.trim()) return /^\s*/.exec(l)![0];
	}
	return /^\s*/.exec(lines[at] ?? '')![0] + '\t';
}

/** 核对父待办和子行都还是读到时那样；子行挪了位置时只在父块里找唯一一行 */
function locateSub(lines: string[], parentLine: number, parentRaw: string, line: number, raw: string): { at: number; sub: number; end: number } | null {
	const at = locateLine(lines, parentLine, parentRaw);
	if (at < 0) return null;
	const [, end] = blockRange(lines, at);
	if (line > at && line < end && lines[line] === raw) return { at, sub: line, end };
	const hits: number[] = [];
	for (let i = at + 1; i < end; i++) if (lines[i] === raw) hits.push(i);
	return hits.length === 1 ? { at, sub: hits[0]!, end } : null;
}

/** 子待办 [ ] ↔ [x]，只动那一个字 */
export function toggleSubLine(content: string, parentLine: number, parentRaw: string, line: number, raw: string): string | null {
	const { lines, eol } = splitLines(content);
	const hit = locateSub(lines, parentLine, parentRaw, line, raw);
	const m = hit ? SUB_TASK_RE.exec(lines[hit.sub]!) : null;
	if (!hit || !m) return null;
	lines[hit.sub] = `${m[1]}${m[2]!.toLowerCase() === 'x' ? ' ' : 'x'}${m[3]}${m[4]}`;
	return joinLines(lines, eol);
}

/** 在父待办块末尾加一条子待办 */
export function addSubLine(content: string, parentLine: number, parentRaw: string, text: string): string | null {
	text = text.trim();
	if (!text || /[\r\n]/.test(text)) return null;
	const { lines, eol } = splitLines(content);
	const at = locateLine(lines, parentLine, parentRaw);
	if (at < 0) return null;
	const [, end] = blockRange(lines, at);
	const bullet = /^\s*([-*+])\s/.exec(lines[at]!)?.[1] ?? '-';
	lines.splice(end, 0, `${childIndent(lines, at, end)}${bullet} [ ] ${text}`);
	return joinLines(lines, eol);
}

/** 改子行的文字：缩进、列表符号和 [ ]/[x] 原样保留 */
export function editSubLine(content: string, parentLine: number, parentRaw: string, line: number, raw: string, text: string): string | null {
	text = text.trim();
	if (!text || /[\r\n]/.test(text)) return null;
	const { lines, eol } = splitLines(content);
	const hit = locateSub(lines, parentLine, parentRaw, line, raw);
	if (!hit) return null;
	const cur = lines[hit.sub]!;
	const task = SUB_TASK_RE.exec(cur);
	const prefix = task ? `${task[1]}${task[2]}${task[3]!.endsWith(' ') ? task[3] : task[3] + ' '}` : SUB_ITEM_RE.exec(cur)?.[1] ?? /^\s*/.exec(cur)![0];
	lines[hit.sub] = prefix + text;
	return joinLines(lines, eol);
}

/** 删一条子行，连同挂在它下面更深的行 */
export function removeSubLine(content: string, parentLine: number, parentRaw: string, line: number, raw: string): string | null {
	const { lines, eol } = splitLines(content);
	const hit = locateSub(lines, parentLine, parentRaw, line, raw);
	if (!hit) return null;
	const [s, e] = blockRange(lines, hit.sub);
	lines.splice(s, Math.min(e, hit.end) - s);
	return joinLines(lines, eol);
}

/** 快速笔记可以是多段列表项：空行后仍有缩进的续行时，一起算进块。 */
function memoEnd(lines: string[], line: number): number {
	let end = line + 1;
	while (end < lines.length) {
		let at = end;
		while (at < lines.length && !lines[at]!.trim()) at++;
		if (at === lines.length || indentWidth(lines[at]!) === 0) break;
		end = at + 1;
	}
	return end;
}

export interface FileMemo {
	line: number;
	/** 结束行号，不含；与 raw 一起用来核对整块。 */
	end: number;
	raw: string[];
	timed: boolean;
	time: string;
	text: string;
	/** 时间后面带的心情（1–5），没有就空 */
	mood?: number;
}

/** 要跳过的段落：设置里列的标题（如「## 今日会议概要」），以及 LexVoice 的会议概要注释块 */
export function skippedLines(lines: string[], skipHeadings: string[]): Set<number> {
	const skip = new Set<number>();
	for (const [h, heading] of headingAt(lines, frontmatterEnd(lines))) {
		if (!skipHeadings.some((sh) => { const n = normalizeHeading(sh); return n.text === heading.text && n.level === heading.level; })) continue;
		for (let i = h; i < sectionEnd(lines, h); i++) skip.add(i);
	}
	let inBlock = false;
	lines.forEach((l, i) => {
		if (/<!--\s*lexvoice-daily-overview(?!-end)/.test(l)) inBlock = true;
		if (inBlock) skip.add(i);
		if (/<!--\s*lexvoice-daily-overview-end/.test(l)) inBlock = false;
	});
	return skip;
}

/** 整篇里的待办：只取不挂在别的待办下面的（子待办跟着父待办走） */
export function parseFileTasks(content: string, skipHeadings: string[] = []): FileTask[] {
	const { lines } = splitLines(content);
	const skip = skippedLines(lines, skipHeadings);
	const out: FileTask[] = [];
	const stack: { w: number; task: boolean }[] = [];
	let fence = false;
	for (let i = frontmatterEnd(lines); i < lines.length; i++) {
		const l = lines[i] ?? '';
		if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
		if (fence || l.trim() === '') continue;
		const isList = /^\s*([-*+]|\d+[.)])\s/.test(l);
		if (!isList) { if (indentWidth(l) === 0) stack.length = 0; continue; }
		const w = indentWidth(l);
		while (stack.length > 0 && stack[stack.length - 1]!.w >= w) stack.pop();
		const p = parseTaskLine(l);
		const underTask = stack.some((s) => s.task);
		stack.push({ w, task: !!p });
		if (!p || underTask || skip.has(i)) continue;
		const subtasks = subItems(lines, i);
		out.push({ ...p, line: i, raw: l, ...(subtasks.length ? { subtasks } : {}) });
	}
	return out;
}

/** 整篇里的快速笔记：顶格的「- HH:mm 内容」，下面缩进的续行算同一条 */
export function parseMemos(content: string, skipHeadings: string[] = [], notesHeading = '## 快速笔记', excludeHeadings: string[] = ['## 日程', '## 待办']): FileMemo[] {
	const { lines } = splitLines(content);
	const skip = skippedLines(lines, [...skipHeadings, ...excludeHeadings]);
	const out: FileMemo[] = [];
	const noteLines = new Set<number>();
	const want = normalizeHeading(notesHeading);
	for (const [h, heading] of headingAt(lines, frontmatterEnd(lines))) {
		if (heading.text === want.text && heading.level === want.level) for (let i = h + 1; i < sectionEnd(lines, h); i++) noteLines.add(i);
	}
	let fence = false;
	for (let i = frontmatterEnd(lines); i < lines.length; i++) {
		const line = lines[i] ?? '';
		if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
		if (fence || skip.has(i) || parseTaskLine(line) || calendarFields(line).start) continue;
		const item = noteLines.has(i) ? /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line) : null;
		const m = MEMO_RE.exec(line) ?? (item ? /^(\d{1,2}:\d{2})(?:\s+(.*))?$/.exec(item[1]!) : null);
		if (!m && !item) continue;
		const end = memoEnd(lines, i);
		const more = lines.slice(i + 1, end).map((s) => s.trim());
		const { mood, text } = moodOf([m ? m[2] ?? '' : item![1]!, ...more].join('\n').trim());
		out.push({ line: i, end, raw: lines.slice(i, end), timed: !!m, time: m?.[1]?.padStart(5, '0') ?? '', text, mood });
		i = end - 1;
	}
	return out;
}

/** 整块核对；首行搬过位置时也必须唯一匹配，续行增删或变化都不覆盖。 */
export function replaceBlock(content: string, line: number, expected: string[], next: string[]): string | null {
	if (!expected.length) return null;
	const { lines, eol } = splitLines(content);
	const at = locateLine(lines, line, expected[0]!);
	if (at < 0 || memoEnd(lines, at) !== at + expected.length
		|| expected.some((raw, i) => lines[at + i] !== raw)) return null;
	lines.splice(at, expected.length, ...next);
	return joinLines(lines, eol);
}

export interface SectionEntry {
	/** 整篇笔记里的零基行号与未经清洗的原文，供 CAS 写回。 */
	line: number; raw: string; text: string; checked: boolean; checkbox: boolean;
}

/** 周/月重点独立章节：任何下一标题都结束；注释、围栏中的伪标题不参与定位。 */
function entrySection(content: string, heading: string): { heading: number; end: number; rows: number[] } {
	const { lines } = splitLines(content), want = normalizeHeading(heading);
	let at = -1, fence = '', comment = false;
	const rows: number[] = [];
	const from = lines[0]?.trim() === '---' ? frontmatterEnd(lines) || lines.length : 0;
	for (let i = from; i < lines.length; i++) {
		const raw = lines[i]!, text = raw.trim();
		const f = /^\s*(`{3,}|~{3,})(.*)$/.exec(raw);
		if (f && !comment) {
			if (!fence) fence = f[1]!;
			else if (f[1]![0] === fence[0] && f[1]!.length >= fence.length && !f[2]!.trim()) fence = '';
			continue;
		}
		if (fence) continue;
		let hasComment = comment, pos = 0;
		while (pos < raw.length) {
			const next = raw.indexOf(comment ? '-->' : '<!--', pos);
			if (next < 0) break;
			hasComment = true; pos = next + (comment ? 3 : 4); comment = !comment;
		}
		if (hasComment) continue;
		const h = parseHeading(text);
		if (h) {
			if (at >= 0) return { heading: at, end: i, rows };
			if (h.level === want.level && h.text === want.text) at = i;
			continue;
		}
		if (at < 0 || !text || /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(text)) continue;
		rows.push(i);
	}
	return { heading: at, end: lines.length, rows };
}

/** 宽读：每个普通文本行或列表项都是一条，保留原行；段落默认未勾选。 */
export function sectionEntries(content: string, heading: string): SectionEntry[] {
	const { lines } = splitLines(content);
	return entrySection(content, heading).rows.flatMap((line) => {
		const raw = lines[line]!, m = /^(\s*(?:[-*+]|\d+[.)])\s+)(?:\[([ xX-])\]\s*)?(.*)$/.exec(raw);
		const text = (m ? m[3]! : raw).replace(/^\s*[①②③④⑤⑥⑦⑧⑨⑩]\s*/, '').trim();
		return text ? [{ line, raw, text, checked: m?.[2]?.toLowerCase() === 'x', checkbox: m?.[2] !== undefined }] : [];
	});
}

/** 「## 本周重点」与「## 本月目标」的显示兼容入口。 */
export function sectionItems(content: string, heading: string): string[] {
	return sectionEntries(content, heading).map((entry) => entry.text);
}

/** 定位到章节第一行；缺章节时返回文末，供编辑器使用。 */
export function sectionEntryLine(content: string, heading: string): number {
	const section = entrySection(content, heading);
	return section.heading < 0 ? splitLines(content).lines.length - 1 : Math.min(section.heading + 1, section.end - 1);
}

/** 只在末尾补缺失标题，已有正文和换行逐字保留。 */
export function ensureEntryHeading(content: string, heading: string): string | null {
	const section = entrySection(content, heading), { lines, eol } = splitLines(content);
	if (section.heading >= 0) {
		if (section.end !== section.heading + 1) return content;
		// 标题紧挨下一标题或文件末尾：补一个可放光标的空行，不改原来的任何字。
		const offset = entryLineOffset(content, section.heading) + lines[section.heading]!.length;
		const separator = content.startsWith('\r\n', offset) ? 2 : content[offset] === '\n' ? 1 : 0;
		const position = offset + separator;
		return content.slice(0, position) + eol + content.slice(position);
	}
	const h = normalizeHeading(heading);
	const next = content + (content ? (content.endsWith(eol) ? eol : eol + eol) : '') + `${'#'.repeat(h.level)} ${h.text}${eol}${eol}`;
	// 不把标题写进未闭合的 YAML、代码或注释。
	return entrySection(next, heading).heading >= 0 ? next : null;
}

function entryLineOffset(content: string, line: number): number {
	let offset = 0;
	for (let i = 0; i < line; i++) offset = content.indexOf('\n', offset) + 1;
	return offset;
}

/** 严写：新增一律用标准列表；同一章节重复提交同文不插第二条。 */
export function addSectionEntry(content: string, heading: string, text: string, checkbox: boolean): string | null {
	if (!text.trim() || /[\r\n]/.test(text)) return null;
	text = text.trim();
	if (sectionEntries(content, heading).some((entry) => entry.text === text)) return content;
	const next = ensureEntryHeading(content, heading);
	if (next === null) return null;
	const { lines, eol } = splitLines(next);
	const { heading: at } = entrySection(next, heading);
	const offset = entryLineOffset(next, at) + lines[at]!.length;
	const separator = next.startsWith('\r\n', offset) ? '\r\n' : next[offset] === '\n' ? '\n' : '';
	const position = offset + separator.length;
	return next.slice(0, position) + (separator ? '' : eol) + eol + `${checkbox ? '- [ ]' : '-'} ${text}` + eol + next.slice(position);
}

export type SectionEntryChange = { text: string } | { checked: boolean } | { remove: true };

/** 只改该章节的原行；行号/原文或所属章节变了均拒绝，不搜索相同文本以免改错条目。 */
export function changeSectionEntry(content: string, heading: string, entry: SectionEntry, change: SectionEntryChange): string | null {
	const current = sectionEntries(content, heading).find((row) => row.line === entry.line && row.raw === entry.raw);
	if (!current) return null;
	const offset = entryLineOffset(content, entry.line), end = offset + entry.raw.length;
	if ('remove' in change) {
		const separator = content.startsWith('\r\n', end) ? 2 : content[end] === '\n' ? 1 : 0;
		return content.slice(0, offset) + content.slice(end + separator);
	}
	let next: string;
	if ('text' in change) {
		if (!change.text.trim() || /[\r\n]/.test(change.text)) return null;
		const prefix = /^(\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX-]\]\s*)?(?:[①②③④⑤⑥⑦⑧⑨⑩]\s*)?)/.exec(entry.raw)?.[1]
			?? /^\s*/.exec(entry.raw)![0];
		next = prefix + change.text.trim();
	} else {
		if (current.checkbox && current.checked === change.checked) return content;
		const m = /^(\s*(?:[-*+]|\d+[.)])\s+)(?:\[[ xX-]\]\s*)?(.*)$/.exec(entry.raw);
		const indent = /^\s*/.exec(entry.raw)![0];
		next = `${m?.[1] ?? indent + '- '}[${change.checked ? 'x' : ' '}] ${m?.[2] ?? entry.raw.trim()}`;
	}
	return content.slice(0, offset) + next + content.slice(end);
}

const LIST_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** 总结占哪几行 [起, 止)：第一段；这一段里有分点时，隔着空行接着写的分点也算进来。没有返回 null */
function paragraphRange(lines: string[], from: number, end: number, skipHeadings: boolean): [number, number] | null {
	let s = -1;
	let e = -1;
	let list = false;
	for (let i = from; i < end; i++) {
		const l = (lines[i] ?? '').trim();
		if (!l) {
			if (s < 0) continue;
			if (!list) break;
			let next = i + 1;
			while (next < end && !(lines[next] ?? '').trim()) next++;
			if (next >= end || !LIST_RE.test(lines[next]!)) break;
			i = next - 1;
			continue;
		}
		if (parseHeading(l)) { if (s >= 0 || !skipHeadings) break; continue; }
		if (s < 0) s = i;
		e = i;
		if (LIST_RE.test(lines[i]!)) list = true;
	}
	return s < 0 ? null : [s, e + 1];
}

/** 「## 今日总结」下第一段（没有这一节取正文第一段）：普通段落并成一行；分点写的一条一行，保留缩进 */
export function firstParagraph(content: string, heading: string): string {
	const { lines } = splitLines(content);
	const h = findHeading(lines, heading);
	const range = paragraphRange(lines, h >= 0 ? h + 1 : frontmatterEnd(lines), h >= 0 ? sectionEnd(lines, h) : lines.length, true);
	if (!range) return '';
	const para = lines.slice(range[0], range[1]).filter((l) => l.trim());
	if (!para.some((l) => LIST_RE.test(l))) return para.map((l) => l.trim()).join(' ');
	const base = Math.min(...para.map(indentWidth));
	return para.map((l) => (base ? ' '.repeat(indentWidth(l) - base) + l.trim() : l.trimEnd())).join('\n');
}

export interface SummaryLine {
	text: string;
	/** 「- 」「* 」「+ 」开头的分点：前面画圆点，不显示符号 */
	bullet: boolean;
	/** 缩进的下一级 */
	sub: boolean;
}

/** 总结拆成显示用的几行；只有一行普通文字时也是一行 */
export function summaryLines(text: string): SummaryLine[] {
	return text.split(/\r?\n/).filter((l) => l.trim()).map((l) => {
		const m = /^[-*+]\s+(.*)$/.exec(l.trim());
		return { text: m ? m[1]!.trim() : l.trim(), bullet: !!m, sub: indentWidth(l) > 0 };
	});
}

// ---------- 对某一行的改动：先核对那一行，再改；核对不上返回 null，不改 ----------

export function editLine(content: string, line: number, expected: string, fn: (l: string) => string | null): string | null {
	const { lines, eol } = splitLines(content);
	const at = locateLine(lines, line, expected);
	if (at < 0) return null;
	const next = fn(lines[at]!);
	if (next === null) return null;
	lines[at] = next;
	return joinLines(lines, eol);
}

/** 剪走一条待办连同子行，返回剪后的全文和剪下的几行 */
export function takeBlock(content: string, line: number, expected: string): { content: string; block: string[] } | null {
	const { lines, eol } = splitLines(content);
	const at = locateLine(lines, line, expected);
	if (at < 0) return null;
	const [s, e] = blockRange(lines, at);
	const block = lines.splice(s, e - s);
	return { content: joinLines(lines, eol), block };
}

/** 在某条待办（连同子行）下面插几行，缩进和它一样 */
export function insertAfterBlock(content: string, line: number, expected: string, add: string[]): string | null {
	const { lines, eol } = splitLines(content);
	const at = locateLine(lines, line, expected);
	if (at < 0) return null;
	const [, e] = blockRange(lines, at);
	lines.splice(e, 0, ...add);
	return joinLines(lines, eol);
}

/** 只取配置标题或旧标题「## 五年日记」下第一段（分点写的一条一行）；没有总结节就返回空串。 */
export function ownSummary(content: string, heading: string, aliases = ''): string {
	const { lines } = splitLines(content);
	for (const h of [heading, ...aliases.split(/[,\uFF0C\n]/).map((s) => s.trim()).filter(Boolean), '## 五年日记']) {
		if (findHeading(lines, h) >= 0) return firstParagraph(content, h);
	}
	return '';
}

/** 今日总结（日记模板设计第十一节）：「## 今日总结」下第一段；早先写成「## 五年日记」的也认；都没有时取正文第一段（不算列表、引用、注释） */
export function summaryOf(content: string, heading: string, aliases = ''): string {
	const summary = ownSummary(content, heading, aliases);
	if (summary) return summary;
	const { lines } = splitLines(content);
	// 总结节存在但为空时仍返回空串，保留旧行为，不带出别处的正文。
	if ([heading, ...aliases.split(/[,\uFF0C\n]/).filter((h) => h.trim()), '## 五年日记'].some((h) => findHeading(lines, h) >= 0)) return '';
	for (let i = frontmatterEnd(lines); i < lines.length; i++) {
		const l = (lines[i] ?? '').trim();
		if (!l || parseHeading(l)) continue;
		if (/^([-*+>|]|\d+[.)]|<!--)/.test(l)) continue;
		return l;
	}
	return '';
}

/** 写今日总结：换掉「## 今日总结」下第一段（分点写的换掉整组分点）；没有这一段就插在标题下；没有这个标题就在属性区后面补上标题。
 * 写进来的文字里有分点就一条一行原样写，否则并成一行 */
export function setFirstParagraph(content: string, heading: string, text: string): string {
	const { lines, eol } = splitLines(content);
	const rows = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
	const one = rows.some((l) => LIST_RE.test(l)) ? rows : rows.length ? [rows.map((l) => l.trim()).join(' ')] : [];
	const h = findHeading(lines, heading);
	if (h < 0) {
		const at = frontmatterEnd(lines);
		const { level, text: ht } = normalizeHeading(heading);
		const add = [`${'#'.repeat(level)} ${ht}`, '', ...one, ''];
		let pos = at;
		if (at > 0) {
			if (lines[at] === '') pos = at + 1;
			else add.unshift('');
		}
		lines.splice(pos, 0, ...add);
		return joinLines(lines, eol);
	}
	const range = paragraphRange(lines, h + 1, sectionEnd(lines, h), false);
	if (range) {
		lines.splice(range[0], range[1] - range[0], ...one);
	} else if (one.length) {
		if (lines[h + 1] === '') lines.splice(h + 2, 0, ...one, ...(lines[h + 2] !== undefined && lines[h + 2] !== '' ? [''] : []));
		else lines.splice(h + 1, 0, '', ...one, '');
	}
	return joinLines(lines, eol);
}

/** 往某个标题下追加；没有这个标题时补在另一个标题前面（「## 日程」放在「## 待办」前面，期间与日程.md 第六节）；那个也没有就补在文末 */
export function insertUnderHeadingBefore(content: string, heading: string, add: string[], before: string): string {
	const { lines, eol } = splitLines(content);
	if (findHeading(lines, heading) >= 0) return insertUnderHeading(content, heading, add);
	const b = findHeading(lines, before);
	if (b < 0) return insertUnderHeading(content, heading, add);
	const { level, text } = normalizeHeading(heading);
	lines.splice(b, 0, `${'#'.repeat(level)} ${text}`, '', ...add, '');
	return joinLines(lines, eol);
}

/** 整篇里「## 日程」下面的日程行（行号是整篇里的） */
export function parseSchedules(content: string, heading: string): { line: number; raw: string }[] {
	const { lines } = splitLines(content);
	const h = findHeading(lines, heading);
	const end = h < 0 ? -1 : sectionEnd(lines, h);
	const out: { line: number; raw: string }[] = [];
	let fence = false;
	for (let i = frontmatterEnd(lines); i < lines.length; i++) {
		const l = lines[i] ?? '';
		if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
		if (!fence && ((i > h && i < end) || calendarFields(l).start) && parseScheduleLine(l)) out.push({ line: i, raw: l });
	}
	return out;
}

/** 删掉一行（日程）：先核对那一行还是读到时那样；对不上返回 null */
export function removeLine(content: string, line: number, expected: string): string | null {
	const { lines, eol } = splitLines(content);
	const at = locateLine(lines, line, expected);
	if (at < 0) return null;
	lines.splice(at, 1);
	return joinLines(lines, eol);
}

/** 文字里归到项目：去掉原来指向项目的 [[链接]]，在末尾加 [[项目名]]；name 为空＝只去掉 */
export function withProjectLink(text: string, name: string | null, isProject: (target: string) => boolean, linktext = name): string {
	const cleaned = text.replace(/\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/g, (m, target: string) =>
		(isProject(target) || isProject(target.split('/').pop() ?? target) ? '' : m)).trim();
	return name ? `${cleaned} [[${linktext === name ? name : `${linktext}|${name}`}]]` : cleaned;
}

/** 总结是不是分点写的（有分点，或不止一行）：是就一条一行显示 */
export function isListSummary(text: string): boolean {
	const lines = summaryLines(text);
	return lines.length > 1 || lines.some((l) => l.bullet);
}
