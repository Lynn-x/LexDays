// 按标题找段落、往标题下插行、待办块、整篇的待办和快速笔记（纯函数）。
import { moodOf } from './mood';
import { calendarFields } from './calendarFields';
import { parseScheduleLine, type Schedule } from './schedule';
import { MEMO_RE, joinInline, linkDate, locateLine, parseTaskLine, wikiLinks, type ParsedTask } from './task';

export function splitLines(content: string): { lines: string[]; eol: string } {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	return { lines: content.split(/\r?\n/), eol };
}

export function joinLines(lines: string[], eol: string): string {
	return lines.join(eol);
}

/** 写入时保留每一行自己的分隔符。切片包含末行的换行，文件末尾没有换行时不补。 */
export function noteLines(content: string) {
	const { lines } = splitLines(content);
	const endings = content.match(/\r?\n/g) ?? [];
	const offset = (line: number) => line >= lines.length ? content.length : entryLineOffset(content, line);
	const slice = (start: number, end = lines.length) => content.slice(offset(start), offset(end));
	const eolAt = (line: number) => endings[line] ?? endings[line - 1] ?? '\n';
	function splice(at: number, count: number, next: string[] = [], eol = eolAt(Math.max(0, at + count - 1))) {
		const end = at + count;
		// 插在没有换行的最后一行之后，需要在两行之间补一个分隔符。
		if (at === lines.length) return content + (next.length ? eol + next.join(eol) : '');
		const replacement = next.map((row, i) => {
			const own = i < count ? endings[at + i] : undefined;
			return row + (own ?? (end >= lines.length && i === next.length - 1 ? '' : eol));
		});
		// 删除首行或首块只剪正文，文件头留在原文件，包括剪空的情形。
		const prefix = at === 0 && count > 0 && !next.length ? splitBom(lines[0]!).bom : slice(0, at);
		return prefix + replacement.join('') + slice(end);
	}
	return { lines, slice, splice, eolAt };
}

/** BOM 属于文件，不属于第一行的 Markdown。行号与写回快照仍以原文为准。 */
export function splitBom(content: string) {
	const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
	return { bom, body: content.slice(bom.length) };
}

export function syntaxLine(lines: readonly string[], i: number): string {
	const line = lines[i] ?? '';
	return i === 0 ? splitBom(line).body : line;
}

export function startsFrontmatter(lines: string[]): boolean {
	return /^---[ \t]*\r?$/.test(syntaxLine(lines, 0));
}

/** 正文起点。0 表示没有属性区，正数表示闭合，null 表示未闭合，不能写入。 */
export function bodyStart(lines: string[]): number | null {
	if (!startsFrontmatter(lines)) return 0;
	for (let i = 1; i < lines.length; i++) {
		if (/^(?:---|\.\.\.)[ \t]*\r?$/.test(lines[i]!)) return i + 1;
	}
	return null;
}

/** 只读取完整的属性区。缩进的分隔符属于块标量。 */
export function frontmatterEnd(lines: string[]): number {
	return bodyStart(lines) ?? 0;
}

function locateBodyLine(lines: string[], line: number, expected: string): number {
	const from = bodyStart(lines);
	if (from === null) return -1;
	const at = locateLine(lines, line, expected);
	return at < from ? -1 : at;
}

const HEADING_RE = /^(#{1,6})(?=[ \t]|$)(.*)$/;
export const THEMATIC_BREAK_RE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*\r?$/;

export function parseHeading(line: string): { level: number; text: string } | null {
	const m = HEADING_RE.exec(line);
	return m ? { level: m[1]!.length, text: m[2]!.replace(/[ \t]+#+[ \t]*$/, '').trim() } : null;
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

/** CommonMark 的缩进按列计算，Tab 前进到下一个四列制表位。 */
function indentation(raw: string, offset = 0, column = 0) {
	while (raw[offset] === ' ' || raw[offset] === '\t') {
		column += raw[offset] === '\t' ? 4 - column % 4 : 1;
		offset++;
	}
	return { offset, column };
}

type Bullet = '-' | '+' | '*' | '.' | ')';
type Container = { marker: '>' } | { marker: Bullet; first: number; baseCol: number; contentCol: number; empty: boolean };
type Block = {
	first: number; end: number; kind: 'paragraph' | 'heading' | 'other'; setext?: number;
	quoted?: boolean;
	/** 引用续行中可能开启独立注释的行号与内容偏移，是否在代码内由行内扫描判定。 */
	quoteMarkers?: Map<number, number>;
	/** 首次遇到疑似独立注释时，缓存段内以跨行代码开头的行。 */
	codeLines?: Set<number>;
};
const thematic = /^(?:(?:_[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:-[ \t]*){3,})$/;
const commentBoundary = /^(?:<!--|%%|-->[ \t]*$)/;

function quoteContent(raw: string, pos: ReturnType<typeof indentation>) {
	const after = pos.column + 1;
	const next = indentation(raw, pos.offset + 1, after);
	// 引用标记最多吃掉一列空白，Tab 展开后剩下的列仍是内容缩进。
	return { pos: next, base: Math.min(after + 1, next.column) };
}

function blockListMarker(raw: string, pos: ReturnType<typeof indentation>, interrupt: boolean) {
	const marker = /^(?:[-+*]|(\d{1,9})[.)])(?=[ \t]|$)/.exec(raw.slice(pos.offset));
	if (!marker) return;
	const after = pos.column + marker[0].length;
	const next = indentation(raw, pos.offset + marker[0].length, after);
	const empty = next.offset === raw.length;
	if (interrupt && (empty || (marker[1] && Number(marker[1]) !== 1))) return;
	// 空项或五列以上的空白只吃一列。剩余四列能直接在列表项内开启缩进代码。
	return { marker: marker[0].at(-1) as Bullet, pos: next, base: empty || next.column - after > 4 ? after + 1 : next.column };
}

/** 取列表标记后的内容列。是否实际开启列表项由块扫描器判定。 */
export function listContentColumn(raw: string): number | undefined {
	return blockListMarker(raw, indentation(raw), false)?.base;
}

function fenceStart(rest: string): string | undefined {
	const match = /^(`{3,}|~{3,})(.*)$/.exec(rest);
	if (!match || (match[1]![0] === '`' && match[2]!.includes('`'))) return;
	return match[1];
}

// CommonMark §4.6 第六类标签可以打断段落；第七类要求整行是一个完整标签，且不能打断段落。
const blockTags = new Set(('address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt '
	+ 'fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem '
	+ 'nav noframes ol optgroup option p param search section summary table tbody td tfoot th thead title tr track ul').split(' '));
const completeTag = /^<(?:\/[a-z][a-z\d-]*[ \t]*|[a-z][a-z\d-]*(?:[ \t]+[a-z_:][a-z\d_.:-]*(?:[ \t]*=[ \t]*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*[ \t]*\/?)>[ \t]*$/i;

type HtmlEnd = 'raw' | '-->' | '?>' | '>' | ']]>' | 'blank';

/** HTML 块内不解释 Markdown。前五类一直跳过结束符所在行，另两类到空行结束。 */
function htmlBlockEnd(rest: string, interrupt: boolean): HtmlEnd | undefined {
	if (rest[0] !== '<') return;
	if (rest.startsWith('<!--')) return '-->';
	if (rest.startsWith('<?')) return '?>';
	if (/^<![A-Za-z]/.test(rest)) return '>';
	if (rest.startsWith('<![CDATA[')) return ']]>';
	const tag = /^<(\/?)([a-z][a-z\d-]*)(?=[ \t>]|\/>|$)/i.exec(rest);
	if (!tag) return;
	const name = tag[2]!.toLowerCase();
	if (!tag[1] && /^(pre|textarea|script|style)$/.test(name)) {
		return rest[tag[0].length] === '/' ? undefined : 'raw';
	}
	return blockTags.has(name) || (!interrupt && completeTag.test(rest)) ? 'blank' : undefined;
}

function closesHtml(end: HtmlEnd, text: string): boolean {
	if (end === 'blank') return text.length === 0;
	// CommonMark §4.6 第一类的四种结束标签可以互相闭合。
	return end === 'raw' ? /<\/(?:pre|script|style|textarea)>/i.test(text) : text.includes(end);
}

/** 预读段落时只试配前缀，不改变容器状态。 */
function matchContainers(raw: string, stack: Container[], preview = false) {
	let pos = indentation(raw), base = 0, matched = 0;
	for (const container of stack) {
		if (container.marker === '>') {
			if (pos.column - base > 3 || raw[pos.offset] !== '>') break;
			({ pos, base } = quoteContent(raw, pos));
		} else {
			const width = container.contentCol - container.baseCol;
			if (pos.offset === raw.length ? container.empty : pos.column < base + width) break;
			if (!preview) container.empty = false;
			base += width;
		}
		matched++;
	}
	return { pos, base, matched, full: matched === stack.length };
}

/** 块结构优先于行内代码。%% 是笔记注释符，本身不会打断 Markdown 段落。 */
function paragraphBreak(raw: string, stack: Container[], { pos, base, matched, full }: ReturnType<typeof matchContainers>) {
	if (pos.offset === raw.length) return 'block';
	if (pos.column - base > 3) return;
	const rest = raw.slice(pos.offset);
	if (full && /^(?:=+|-+)[ \t]*$/.test(rest)) return 'setext';
	// 退到列表项的内容列以外时可直接接同级项，包括空项和任意序号。
	const sibling = !full && stack[matched]!.marker !== '>';
	if (HEADING_RE.test(rest) || thematic.test(rest) || rest[0] === '>' || htmlBlockEnd(rest, true)
		|| fenceStart(rest) || blockListMarker(raw, pos, !sibling)) return 'block';
	return;
}

/** 与 rawEnd 一样，只在完整匹配原容器的行中找注释结束符，引用内的空行也算。 */
function quotedCommentCloses(lines: string[], at: number, stack: Container[]): boolean {
	for (let i = at; i < lines.length; i++) {
		const line = lines[i]!;
		if (i > at && !matchContainers(line, stack, true).full) break;
		if (closesHtml('-->', line)) return true;
	}
	return false;
}

function codeContinuations(lines: string[], first: number, at: number, stack: Container[], comments: Comments, stopAtLine = false) {
	const codeLines = new Set<number>();
	if (!lines.slice(first, at).some((line) => line.includes('`'))) return codeLines;
	let end = at + 1;
	while (!stopAtLine && end < lines.length && !paragraphBreak(lines[end]!, stack, matchContainers(lines[end]!, stack, true))) end++;
	// 复用行内扫描的转义、注释和配对顺序。预读不发布正文、概要或注释状态。
	scanInline(lines, { first, end, kind: 'paragraph' }, { ...comments, overviewLines: new Set() }, { codeLines });
	return codeLines;
}

/** 第一阶段只判块归属。先试匹配已有容器，确认不是段落的懒续行后才关掉失配层。
 * 每次交给第二阶段一个完整块。块末若仍在注释中，则继续读注释，不能在其中开新段或围栏。 */
function* bodyBlocks(lines: string[], from: number, comments: Comments, listItemEnds: Map<number, number>): Generator<Block> {
	const stack: Container[] = [];
	const quoted = () => stack.some((c) => c.marker === '>');
	// 列表项退栈时才知道完整范围。内层块（包括示例）都属于父项，只裁掉最后的空行。
	function closeContainers(keep: number, end: number) {
		if (keep === stack.length) return;
		while (end > from && /^[ \t]*$/.test(lines[end - 1]!)) end--;
		while (stack.length > keep) {
			const container = stack.pop()!;
			if (container.marker !== '>') listItemEnds.set(container.first, end);
		}
	}
	let paragraph: Block | undefined;
	let fence: string | undefined;
	let rawEnd: HtmlEnd | '%%' | undefined;
	let rawComment = false;
	let indentRun: 'list' | 'code' | undefined, lastIndented = -1;
	for (let i = from; i < lines.length; i++) {
		const raw = lines[i]!;
		const match = matchContainers(raw, stack);
		const { matched, full } = match;
		let { pos, base } = match;
		if (!full) {
			fence = undefined;
			// 列表项里独占一行的 <!-- 与行内注释一样延续到闭合符，退出容器也不提前结束。
			if (rawEnd && rawComment && !comments.close) comments.close = '-->';
			rawEnd = undefined;
		}
		if (rawEnd) {
			if (rawComment) comments.inside?.add(i);
			if (rawEnd === '%%' ? raw.includes(rawEnd, pos.offset) : closesHtml(rawEnd, raw.slice(pos.offset))) rawEnd = undefined;
			continue;
		}
		if (fence) {
			const end = pos.column - base <= 3 && /^(`{3,}|~{3,})[ \t]*$/.exec(raw.slice(pos.offset))?.[1];
			if (end && end[0] === fence[0] && end.length >= fence.length) fence = undefined;
			continue;
		}
		let underline = false;
		if (paragraph && pos.offset < raw.length) {
			const rest = raw.slice(pos.offset);
			const within = pos.column - base <= 3;
			const boundary = paragraphBreak(raw, stack, match);
			underline = boundary === 'setext';
			if (underline && !stack.length) paragraph.setext = rest[0] === '=' ? 1 : 2;
			const comment = within && commentBoundary.test(rest);
			const quotedMarker = full && paragraph.quoted && comment;
			// 完整 HTML 注释先分块。仅当引用内没有 --> 时，兼容把 <!-- 当作代码示例、
			// 在本行闭合反引号的写法。此前的预读止于本行之前，续段后需重新预读。
			if (quotedMarker && rest.startsWith('<!--') && rest.includes('`') && !quotedCommentCloses(lines, i, stack)
				&& codeContinuations(lines, paragraph.first, i, stack, comments, true).has(i)) {
				paragraph.codeLines = undefined;
				paragraph.end = i + 1;
				continue;
			}
			if (quotedMarker && !boundary) (paragraph.quoteMarkers ??= new Map()).set(i, pos.offset);
			// 退栈前确认省略前缀的注释符是否仍在同一段落的等长反引号内。
			if (!boundary && comment && !quotedMarker && stack.length) {
				paragraph.codeLines ??= codeContinuations(lines, paragraph.first, i, stack, comments);
			}
			if (!boundary && (!comment || quotedMarker || paragraph.codeLines?.has(i))) {
				paragraph.end = i + 1;
				continue;
			}
		}
		if (paragraph) {
			yield paragraph;
			// 独立注释块不能懒续，段内注释也不能越过没有引用标记的空行。
			if (paragraph.quoted && !full && (comments.quoteBlock || pos.offset === raw.length)) comments.close = '';
			// 跨行注释未闭合。当前行即使顶格或像块标记，也先作为续行处理，保留容器栈。
			if (stack.length && comments.close) {
				paragraph = { first: i, end: i + 1, kind: 'paragraph', quoted: paragraph.quoted };
				continue;
			}
		}
		paragraph = undefined;
		if (underline) continue;
		closeContainers(matched, i);
		if (comments.close) {
			yield { first: i, end: i + 1, kind: 'other' };
			continue;
		}
		// 无活动段落时，连续的相对缩进 >= 4 的行（及其间空行）都不会打开新块。
		// Obsidian 里按 Tab 缩进的列表仍是列表：一段顶层缩进若以 Tab 开头的列表项起头，整段按列表处理。
		if (pos.offset < raw.length && !stack.length && pos.column - base > 3) {
			if (indentRun === undefined || lines.slice(lastIndented + 1, i).some((l) => l.trim())) {
				indentRun = /^ *\t[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(raw) ? 'list' : 'code';
			}
			lastIndented = i;
			if (indentRun === 'list') comments.indented?.add(i);
		}
		while (pos.offset < raw.length && pos.column - base <= 3) {
			const rest = raw.slice(pos.offset);
			if (rest[0] === '>') {
				stack.push({ marker: '>' });
				({ pos, base } = quoteContent(raw, pos));
				continue;
			}
			if (thematic.test(rest)) break;
			const item = blockListMarker(raw, pos, false);
			if (item) {
				stack.push({ marker: item.marker, first: i, baseCol: base, contentCol: item.base, empty: item.pos.offset === raw.length });
				({ pos, base } = item);
				continue;
			}
			fence = fenceStart(rest);
			if (fence) break;
			// 引用中的独立 %% 块与 HTML 块一样只在当前容器内有效，内容不再做行内扫描。
			if (rest.startsWith('%%') && quoted()) {
				if (!rest.includes('%%', 2)) rawEnd = '%%';
				break;
			}
			const close = htmlBlockEnd(rest, false);
			if (close) {
				rawComment = close === '-->' && !quoted();
				if (rawComment) {
					trackOverview(rest, i, comments);
					comments.whole?.add(i);
				}
				if (!closesHtml(close, rest)) rawEnd = close;
				break;
			}
			const heading = HEADING_RE.test(rest);
			const kind = heading && !stack.length ? 'heading' : heading || commentBoundary.test(rest) ? 'other' : 'paragraph';
			// 顶格懒续行没有 >，沿用段首的归属。引用段落只配对行内代码与注释，不输出正文或概要。
			const block: Block = { first: i, end: i + 1, kind, quoted: quoted() };
			if (kind === 'paragraph') paragraph = block;
			else if (!block.quoted) yield block;
			break;
		}
	}
	if (paragraph) yield paragraph;
	closeContainers(0, lines.length);
	comments.open = !!rawEnd && rawComment;
}

/** 预先索引本段内每串反引号的下一个等长闭合位置，未配对时无需反复向后找。
 * 首个反引号可能被反斜杠转义；已在代码内时闭合串前的反斜杠只是普通字符。 */
function codeEnds(text: string): Map<number, number> {
	const runs = [...text.matchAll(/`+/g)];
	const next = new Map<number, number>(), ends = new Map<number, number>();
	for (let i = runs.length - 1; i >= 0; i--) {
		const { 0: run, index } = runs[i]!;
		const end = next.get(run.length);
		if (end !== undefined) ends.set(index, end);
		const shorter = next.get(run.length - 1);
		if (shorter !== undefined) ends.set(index + 1, shorter);
		next.set(run.length, index + run.length);
	}
	return ends;
}

interface Comments {
	close: '' | '-->' | '%%'; quoteBlock?: boolean; overview: boolean; overviewLines: Set<number>;
	/** 只供 scanNote 参考：行首仍在注释内的行、整行就是注释的行、文末注释是否未闭合。 */
	inside?: Set<number>; whole?: Set<number>; open?: boolean;
	/** 没有活动段落时因缩进四列以上而成为缩进代码的行。 */
	indented?: Set<number>;
}

function trackOverview(text: string, i: number, state: Comments) {
	const marker = /^<!--\s*lexvoice-daily-overview(-end)?(?=:|\s|-->)/.exec(text);
	if (marker) {
		state.overview = !marker[1];
		state.overviewLines.add(i);
	}
}

/** 第二阶段从左向右消费段内转义、代码和注释。只有注释状态可以跨段。 */
function scanInline(lines: string[], block: Block, state: Comments,
	output: { rows: (string | undefined)[]; entry: boolean } | { codeLines: Set<number> }) {
	const overview = state.overviewLines;
	const text = block.end === block.first + 1 ? lines[block.first]! : lines.slice(block.first, block.end).join('\n');
	const ends = text.includes('`') ? codeEnds(text) : undefined;
	let offset = 0, codeEnd = 0;
	for (let i = block.first; i < block.end; i++) {
		const raw = lines[i]!;
		if (codeEnd > offset && 'codeLines' in output) output.codeLines.add(i);
		const inside = !!state.close || codeEnd > offset;
		if (state.close && !block.quoted && 'rows' in output) state.inside?.add(i);
		let commented = false;
		if (!block.quoted && state.overview) overview.add(i);
		for (let j = Math.max(0, codeEnd - offset); j < raw.length;) {
			if (state.close) {
				const end = raw.indexOf(state.close, j);
				if (end < 0) break;
				j = end + state.close.length;
				state.close = '';
				continue;
			}
			if (raw[j] === '\\' && /[!-/:-@[-`{-~]/.test(raw[j + 1] ?? '')) {
				j += 2;
				continue;
			}
			if (raw[j] === '`') {
				const end = ends?.get(offset + j);
				if (end !== undefined) {
					codeEnd = end;
					j = end - offset;
				} else {
					do { j++; } while (raw[j] === '`');
				}
				continue;
			}
			const html = raw.startsWith('<!--', j);
			if (html || raw.startsWith('%%', j)) {
				if (block.quoted) state.quoteBlock = block.quoteMarkers?.get(i) === j;
				else if (html) trackOverview(raw.slice(j), i, state);
				state.close = html ? '-->' : '%%';
				commented = true;
				j += html ? 4 : 2;
			} else j++;
		}
		offset += raw.length + 1;
		if ('codeLines' in output || block.quoted || inside || state.close || overview.has(i)) continue;
		// 日程和待办可带完整行尾注释；周月重点沿用忽略注释行的规则。
		if (commented && (output.entry || commentBoundary.test(raw.trimStart()))) {
			if (commentBoundary.test(raw.trimStart())) state.whole?.add(i);
			continue;
		}
		output.rows[i] = raw;
	}
}

/** 与原文等长的行表。非正文留空位，不压缩行号，也不让重复规则跨过示例继续认领子行。 */
export function scanBody(source: string[], kind: 'note' | 'entry' = 'note') {
	// BOM 属于文件，不属于第一行的 Markdown。
	const lines = source[0]?.startsWith('\uFEFF') ? [syntaxLine(source, 0), ...source.slice(1)] : source;
	const rows = new Array<string | undefined>(lines.length);
	const headings = new Map<number, { level: number; text: string }>();
	const headingStarts = new Map<number, number>();
	const listItemEnds = new Map<number, number>();
	const from = /^---[ \t]*$/.test(lines[0] ?? '') ? frontmatterEnd(lines) || lines.length : 0;
	const overview = new Set<number>();
	const inside = new Set<number>(), whole = new Set<number>(), indented = new Set<number>();
	const state: Comments = { close: '', overview: false, overviewLines: overview, inside, whole, indented };
	for (const block of bodyBlocks(lines, from, state, listItemEnds)) {
		scanInline(lines, block, state, { rows, entry: kind === 'entry' });
		if (block.kind === 'heading' && rows[block.first] !== undefined) {
			const raw = lines[block.first]!.trimStart();
			headings.set(block.first, parseHeading(raw)!);
		} else if (block.setext && rows[block.first] !== undefined && rows[block.end - 1] !== undefined) {
			// Setext 的正文从下划线之后开始，但上一节必须在标题文字之前结束。
			headingStarts.set(block.end, block.first);
			headings.set(block.end, { level: block.setext, text: lines.slice(block.first, block.end).join('\n').trim() });
			rows.fill(undefined, block.first, block.end);
			rows[block.end] = lines[block.end];
		}
	}
	function findHeading(heading: string): number {
		const want = normalizeHeading(heading);
		for (const [i, h] of headings) {
			if (h.level === want.level && h.text === want.text) return i;
		}
		return -1;
	}
	function sectionEnd(headingLine: number): number {
		const level = headings.get(headingLine)?.level ?? 6;
		for (const [i, h] of headings) {
			if (i > headingLine && h.level <= level) return headingStarts.get(i) ?? i;
		}
		return lines.length;
	}
	const openComment = !!state.close || !!state.open || state.overview;
	return { rows, headings, headingStarts, listItemEnds, overview, comments: { inside, whole, open: openComment }, indented, findHeading, sectionEnd };
}

/** 往标题下追加；缺标题时在指定标题前或文末补上。只在插入处加换行，保留原文的混合换行。 */
export function insertUnderHeading(content: string, heading: string, add: string[], before?: string): string | null {
	const { lines, eol } = splitLines(content);
	const body = scanBody(lines);
	const h = body.findHeading(heading);
	const setextStarts = new Set(body.headingStarts.values());
	function insert(at: number, prefix: string[], blankAfter: boolean): string | null {
		const offset = at === lines.length ? content.length : entryLineOffset(content, at);
		// 紧邻的 Setext 标题首行会变成列表的懒续行，不能与前面的 HTML 共用一条空行。
		const block = [...prefix, ...add, ...(blankAfter || setextStarts.has(at) ? [''] : [])].join(eol);
		const next = at === lines.length ? content + eol + block : content.slice(0, offset) + block + eol + content.slice(offset);
		// 插入点可能位于未闭合的 YAML、围栏或注释中。只核对新行本身，不能用别处的同文行替代。
		const nextLines = splitLines(next).lines;
		const check = scanBody(nextLines);
		// 原有标题只能随插入点整体平移。缺节时仅允许多出本次补建的标题。
		if (check.headings.size !== body.headings.size + Number(h < 0)) return null;
		const shift = nextLines.length - lines.length;
		for (const [line, original] of body.headings) {
			const current = check.headings.get(line < at ? line : line + shift);
			if (current?.level !== original.level || current.text !== original.text) return null;
		}
		const first = at + prefix.length;
		const section = check.findHeading(heading);
		const expected = h >= 0 ? h : first - 2;
		// 有序列表等可能只成了上一段的续行。列表写入必须确实开启了新项。
		if (add[0] && listContentColumn(add[0]) !== undefined && !check.listItemEnds.has(first)) return null;
		return section === expected && section < first && first < check.sectionEnd(section) && check.rows[first] === add[0] ? next : null;
	}
	if (h < 0) {
		const { level, text } = normalizeHeading(heading);
		const prefix = ['#'.repeat(level) + ' ' + text, ''];
		const b = before ? body.findHeading(before) : -1;
		if (b >= 0) return insert(body.headingStarts.get(b) ?? b, prefix, true);
		const at = lines.length - (lines.at(-1) === '' ? 1 : 0);
		if (at && lines[at - 1] !== '') prefix.unshift('');
		return insert(at, prefix, at === lines.length);
	}
	const end = body.sectionEnd(h);
	for (let i = end - 1; i > h; i--) {
		if (!lines[i]!.trim()) continue;
		const at = i + 1;
		const direct = insert(at, [], false);
		if (direct !== null) return direct;
		// 第六、七类 HTML 块到空行才结束。保留第一条空行，若缺少则补一条再复扫。
		// splitLines 在末尾换行后留下的空字符串本身还不是完整的空行。
		const blank = at < end && (at < lines.length - 1 || lines[at] !== '');
		return blank ? insert(at + 1, [], false) : insert(at, [''], false);
	}
	// 标题下还是空的（模板刚建好那样）：标题、空行、新行、空行、下一个标题
	const blank = lines[h + 1] === '';
	const at = h + (blank ? 2 : 1);
	return insert(at, blank ? [] : [''], at < lines.length && lines[at] !== '');
}

interface Section {
	level: number;
	text: string;
	body: number;
	end: number;
}

export interface NoteStructure {
	lines: string[];
	from: number;
	openBlock: 'frontmatter' | 'fence' | 'comment' | null;
	/** 列表内围栏前及内部的空行、跨行注释的后续行不单独判断缩进。 */
	continuations: Set<number>;
	headingAt: Map<number, Section>;
	/** 围栏、注释、概览和标题下划线。skip 另包含设置里指定的整个章节。 */
	hidden: Set<number>;
	/** 块扫描认定不属于正文的非空行：HTML 块、引用、缩进代码等。待办、日程、快速笔记都不从这里取。 */
	outside: Set<number>;
	skip: Set<number>;
}

// 行内代码只由等长反引号配对。跳过配对区，未配对的反引号不能吞掉后面的注释。
function inlineCodeEnd(line: string, start: number, ticks: string) {
	const runs = /`+/g;
	runs.lastIndex = start;
	let run;
	while ((run = runs.exec(line))) if (run[0] === ticks) return runs.lastIndex;
	return start;
}

/** 一次记录正文中的标题、正文起点、同级边界和排除行。标题栈最多六层。 */
export function scanNote(lines: string[], skipHeadings: string[] = []): NoteStructure {
	const start = bodyStart(lines), from = start ?? lines.length;
	const headingAt = new Map<number, Section>(), hidden = new Set<number>(), skip = new Set<number>();
	// 块结构以 scanBody 为准：标题只认它也认的，它不当正文的行不参与列表和章节内容。
	const blocks = scanBody(lines);
	function hide(line: number) {
		hidden.add(line);
		skip.add(line);
	}
	const excluded = skipHeadings.map(normalizeHeading), stack: Section[] = [];
	// 只记仍包住当前行的列表内容列。列表符后的 [ ] 属于正文，不增加容器缩进。
	const listColumns: number[] = [];
	const continuations = new Set<number>();
	let fence: { marker: string; base: number } | undefined;
	let skipLevel = 0;
	const { inside, whole } = blocks.comments;
	for (let i = from; i < lines.length; i++) {
		const line = syntaxLine(lines, i);
		const column = indentWidth(line);
		const blank = !line.trim();
		// 注释范围沿用 scanBody 的行内扫描：转义、行内代码里的注释符不开启注释。
		const commentInside = inside.has(i) || (blocks.overview.has(i) && i > from && blocks.overview.has(i - 1));
		if (commentInside) {
			if (listColumns.length) continuations.add(i);
		} else if (!blank) {
			while (listColumns.length && column < listColumns[listColumns.length - 1]!) listColumns.pop();
			// 先退出围栏所属的列表。本行的同字符标记可能在外层重新开栏。
			if (fence && column < fence.base) fence = undefined;
		}
		if (fence) {
			const close = /^[ \t]*(`{3,}|~{3,})[ \t]*\r?$/.exec(line)?.[1];
			if (close && column <= fence.base + 3
				&& close[0] === fence.marker[0] && close.length >= fence.marker.length) {
				fence = undefined;
			} else if (fence.base && blank) continuations.add(i);
			hide(i);
			continue;
		}
		const commented = commentInside || whole.has(i) || blocks.overview.has(i);
		if (!commented && !blank) {
			let base = listColumns[listColumns.length - 1] ?? 0;
			let markerColumn = column, rest = line;
			// 同一行可连续开启多个列表项，Tab 仍从本行的绝对列算起。
			for (;;) {
				// 每层都先认分隔线。紧邻段落的 Setext 下划线已由上一行消费。
				if (markerColumn <= base + 3 && THEMATIC_BREAK_RE.test(rest)) break;
				const item = listMarker(rest, markerColumn);
				if (!item) break;
				markerColumn = item.next;
				rest = item.rest;
				base = item.base;
				listColumns.push(base);
				if (markerColumn > base + 3) break;
			}
			const open = markerColumn <= base + 3 && /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(rest);
			if (open && (open[1]![0] !== '`' || !open[2]!.includes('`'))) {
				fence = { marker: open[1]!, base };
				if (base && rest === line) {
					for (let j = i - 1; j >= from && !lines[j]!.trim(); j--) continuations.add(j);
				}
				hide(i);
				continue;
			}
		}
		if (commented) { hide(i); continue; }

		// 标题文字去掉同一行内的注释；行尾未闭合的注释到行末为止。
		let visible = line;
		if (line.includes('<!--') || line.includes('%%')) {
			const markers = /`+|<!--|%%/g;
			let pos = 0;
			visible = '';
			while (pos < line.length) {
				markers.lastIndex = pos;
				const token = markers.exec(line);
				if (!token) { visible += line.slice(pos); break; }
				const mark = token[0];
				if (mark[0] === '`') {
					const end = inlineCodeEnd(line, markers.lastIndex, mark);
					visible += line.slice(pos, end);
					pos = end;
					continue;
				}
				visible += line.slice(pos, token.index);
				const close = line.indexOf(mark === '%%' ? '%%' : '-->', markers.lastIndex);
				if (close < 0) break;
				pos = close + (mark === '%%' ? 2 : 3);
			}
			if (!visible.trim()) { hide(i); continue; }
		}

		let h = parseHeading(visible.replace(/^ {1,3}(?! )/, ''));
		// HTML 块、引用和代码里的井号行不是标题；列表项内的标题仍划分章节。
		if (h && !blocks.headings.has(i) && blocks.rows[i] === undefined) h = null;
		let body = i + 1;
		if (!h && visible.trim() && !/^(?: {4}|\t| {0,3}(?:>|[-*+]\s|\d+[.)]\s|(?:[-*_]\s*){3,}$))/.test(visible)) {
			const underline = /^ {0,3}(=+|-+)[ \t]*\r?$/.exec(lines[body] ?? '');
			if (underline && (blocks.headings.has(body) || blocks.rows[i] !== undefined)) {
				h = { level: underline[1]![0] === '=' ? 1 : 2, text: visible.trim() };
				hide(body++);
			}
		}
		if (h) {
			while (stack.length && stack[stack.length - 1]!.level >= h.level) stack.pop()!.end = i;
			const section = { ...h, body, end: lines.length };
			stack.push(section);
			headingAt.set(i, section);
			if (h.level <= skipLevel) skipLevel = 0;
			if (!skipLevel && excluded.some((n) => n.level === h.level && n.text === h.text)) skipLevel = h.level;
		}
		if (skipLevel) skip.add(i);
		i = body - 1;
	}
	const outside = new Set<number>();
	for (let i = from; i < lines.length; i++) {
		// 顶格用 Tab 或四个空格缩进的列表在 Obsidian 里仍是列表，不按缩进代码排除。
		if (hidden.has(i) || headingAt.has(i) || blocks.rows[i] !== undefined || blocks.headings.has(i) || blocks.indented.has(i) || !lines[i]!.trim()) continue;
		outside.add(i);
		skip.add(i);
	}
	const openBlock = start === null ? 'frontmatter' : fence ? 'fence' : blocks.comments.open ? 'comment' : null;
	return { lines, from, openBlock, continuations, headingAt, hidden, outside, skip };
}

function structureOf(content: string | NoteStructure) {
	return typeof content === 'string' ? scanNote(splitLines(content).lines) : content;
}

export function findHeading(lines: string[], heading: string, note = scanNote(lines)): number {
	const want = normalizeHeading(heading);
	for (const [i, h] of note.headingAt) {
		if (h.level === want.level && h.text === want.text) return i;
	}
	return -1;
}

/** 段落结束在哪一行（不含）：下一个同级或更高级标题，或文件末尾 */
export function sectionEnd(lines: string[], headingLine: number, note = scanNote(lines)): number {
	return note.headingAt.get(headingLine)?.end ?? lines.length;
}

/** 日记、收集箱和改期目标都可能还没有任何可供核对的待办行。 */
export function insertTaskLines(content: string, heading: string, add: string[]): string | null {
	return bodyStart(splitLines(content).lines) === null ? null : insertUnderHeading(content, heading, add);
}

/** 按已定位的节插入，返回新增内容首行，便于在新正文里精确核对（允许同名行）。 */
export function appendToSection(content: string, section: Section | undefined, heading: string, add: string[]) {
	const { lines, splice } = noteLines(content);
	if (!section) {
		const { level, text } = normalizeHeading(heading);
		const gap = content && !/\n\r?\n$/.test(content) ? [''] : [];
		const at = lines.length - (lines[lines.length - 1] === '' ? 1 : 0);
		const prefix = [...gap, `${'#'.repeat(level)} ${text}`, ''];
		return { line: at + prefix.length, content: splice(at, 0, [...prefix, ...add, ...(at === lines.length ? [''] : [])]) };
	}
	const { body, end } = section;
	let last = -1;
	for (let i = end - 1; i >= body; i--) {
		if ((lines[i] ?? '').trim() !== '') { last = i; break; }
	}
	if (last >= 0) return { line: last + 1, content: splice(last + 1, 0, add) };
	// 标题下还是空的（模板刚建好那样）：标题、空行、新行、空行、下一个标题
	const blank = lines[body] === '';
	const at = body + (blank ? 1 : 0);
	const needBlankAfter = at < lines.length && lines[at] !== '';
	return { line: body + 1, content: splice(at, 0, [...(blank ? [] : ['']), ...add, ...(needBlankAfter ? [''] : [])]) };
}

export function indentWidth(s: string, start = 0): number {
	let w = start;
	for (const ch of s) {
		if (ch === ' ') w += 1;
		else if (ch === '\t') w += 4 - w % 4;
		else break;
	}
	return w;
}

/** 列表标记后的空白从标记末列起算。空项或超过四列的空白只贡献一列。 */
function listMarker(row: string, column = indentWidth(row)) {
	const item = /^[ \t]*([-*+]|\d{1,9}[.)])([ \t]+|$)/.exec(row);
	if (!item) return null;
	const after = column + item[1]!.length;
	const next = indentWidth(item[2]!, after);
	const rest = row.slice(item[0].length);
	return { next, rest, base: next > after + 4 || !rest ? after + 1 : next };
}

function contentColumn(row: string): number {
	return listMarker(row)?.base ?? indentWidth(row) + 1;
}

/** 只剪到列表内容列以内。已扫描整篇时复用围栏和跨行注释边界。 */
export function blockRange(lines: readonly string[], line: number, continuations?: Set<number>): [number, number] {
	const first = syntaxLine(lines, line), base = contentColumn(first);
	let comment = /<!--|%%/.test(first);
	let offset = 0;
	let end = line + 1;
	while (end < lines.length) {
		const l = syntaxLine(lines, end);
		const blank = !l.trim();
		if (blank || indentWidth(l) < base) {
			if (!continuations) {
				// 独立剪块通常只需看缩进。仅在可能跨过注释或围栏空行时补查语法。
				if (!comment) {
					if (!blank) break;
					let next = end + 1;
					while (next < lines.length && !lines[next]!.trim()) next++;
					if (next === lines.length || indentWidth(lines[next]!) < base) break;
				}
				let stop = end;
				while (stop < lines.length && (!lines[stop]!.trim() || indentWidth(lines[stop]!) >= base)) stop++;
				const local = scanNote(lines.slice(line, stop));
				continuations = local.openBlock === 'comment' && stop < lines.length
					? scanNote(lines.slice(line)).continuations : local.continuations;
				offset = line;
			}
			if (!continuations.has(end - offset)) break;
		}
		if (!continuations && /<!--|%%/.test(l)) comment = true;
		end++;
	}
	return [line, end];
}

/** 与剪切待办块的边界一致。保留每一行的缩进和内容，包括不显示为子待办的续行。 */
export function blockChildren(lines: readonly string[], line: number): string {
	const [, end] = blockRange(lines, line);
	return lines.slice(line + 1, end).join('\n');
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

/** 与 subItems 相同的连续缩进范围。普通列表参与子待办的层级，末尾说明不算子项。 */
export function subItemEnd(lines: string[], line: number, rows: (string | undefined)[]): number {
	// 专注核对沿用宽口径：比父行缩进多的连续行都算块内，宁可多核对也不漏掉改动。
	const base = indentWidth(syntaxLine(lines, line));
	let end = line + 1;
	while (end < lines.length && lines[end]!.trim() && indentWidth(lines[end]!) > base) end++;
	for (let i = end - 1; i > line; i--) {
		if (SUB_ITEM_RE.test(rows[i] ?? '')) return i + 1;
	}
	return line + 1;
}

/** 各行所在的最外层列表块。与剪块共用缩进边界，属性和围栏里的示例不能充当列表项。 */
export function listContainers(lines: string[]): ([number, number] | undefined)[] {
	const blocks: ([number, number] | undefined)[] = [];
	const { from, skip, continuations } = scanNote(lines);
	for (let i = from; i < lines.length; i++) {
		if (skip.has(i) || blocks[i]) continue;
		const row = syntaxLine(lines, i);
		if (!SUB_ITEM_RE.test(row) || THEMATIC_BREAK_RE.test(row)) continue;
		const range = blockRange(lines, i, continuations);
		for (let j = i; j < range[1]; j++) blocks[j] = range;
	}
	return blocks;
}

/** 缩进落在上方标记与内容列之间的相邻项不归它所有，但回滚前仍需核对这段有歧义的列表上下文。 */
export function listContextStart(lines: string[], blocks: ReturnType<typeof listContainers>, line: number): number {
	const start = blocks[line]?.[0] ?? line;
	const column = indentWidth(syntaxLine(lines, start));
	if (!column || !blocks[line]) return start;
	let at = start;
	while (blocks[at - 1]) {
		at = blocks[at - 1]![0];
		const row = syntaxLine(lines, at);
		if (indentWidth(row) < column) return column < contentColumn(row) ? at : start;
	}
	return start;
}

/** 父待办块里的子待办（Tab 或空格缩进都认）；别的缩进行只算层次、不列出，围栏代码块里的不算 */
export function subItems(lines: string[], line: number, skip?: Set<number>): SubTask[] {
	const note = scanNote(lines);
	return childrenInBlock(note, line, blockRange(lines, line, note.continuations)[1], skip);
}

function childrenInBlock({ lines, continuations, skip: hidden }: NoteStructure, line: number, end: number, skip = hidden): SubTask[] {
	const subtasks: SubTask[] = [];
	const levels: number[] = [];
	for (let i = line + 1; i < end; i++) {
		const row = syntaxLine(lines, i);
		if (continuations.has(i) || !row.trim()) continue;
		const w = indentWidth(row);
		while (levels.length && w < levels[levels.length - 1]!) levels.pop();
		if (skip.has(i) || THEMATIC_BREAK_RE.test(row) || !SUB_ITEM_RE.test(row)) continue;
		const depth = levels.length;
		levels.push(contentColumn(row));
		const task = SUB_TASK_RE.exec(row);
		if (task) subtasks.push({ line: i, checked: task[2]!.toLowerCase() === 'x', text: task[4]!.trim(), raw: lines[i]!, depth });
	}
	return subtasks;
}

/** 子行缩进：已有子行沿用第一条直属子行的缩进；没有子行就父缩进加一个 Tab */
function childIndent(lines: string[], at: number, end: number): string {
	for (let i = at + 1; i < end; i++) {
		const l = syntaxLine(lines, i);
		if (l.trim()) return /^\s*/.exec(l)![0];
	}
	const row = syntaxLine(lines, at);
	const indent = /^\s*/.exec(row)![0] + '\t';
	return indent + ' '.repeat(Math.max(0, contentColumn(row) - indentWidth(indent)));
}

/** 索引传入整棵子树，位置须精确命中且不能有额外后代。单行调用者只在父块里找唯一一行。 */
function locateSub(lines: string[], parentLine: number, parentRaw: string, line: number, raw: string | readonly string[]): { at: number; sub: number; end: number } | null {
	const at = locateBodyLine(lines, parentLine, parentRaw);
	if (at < 0) return null;
	const { hidden, continuations } = scanNote(lines);
	if (hidden.has(at)) return null;
	const [, end] = blockRange(lines, at, continuations);
	if (typeof raw !== 'string') {
		const sub = at + line - parentLine;
		if (sub <= at || sub >= end || hidden.has(sub) || !raw.length || blockRange(lines, sub, continuations)[1] !== sub + raw.length
			|| !raw.every((row, i) => lines[sub + i] === row)) return null;
		return { at, sub, end };
	}
	const hits: number[] = [];
	for (let i = at + 1; i < end; i++) if (lines[i] === raw) hits.push(i);
	return hits.length === 1 && !hidden.has(hits[0]!) ? { at, sub: hits[0]!, end } : null;
}

/** 子待办 [ ] ↔ [x]，只动那一个字 */
export function toggleSubLine(content: string, parentLine: number, parentRaw: string, line: number, raw: string | readonly string[]): string | null {
	const { lines, splice } = noteLines(content);
	const hit = locateSub(lines, parentLine, parentRaw, line, raw);
	const m = hit ? SUB_TASK_RE.exec(lines[hit.sub]!) : null;
	if (!hit || !m) return null;
	return splice(hit.sub, 1, [`${m[1]}${m[2]!.toLowerCase() === 'x' ? ' ' : 'x'}${m[3]}${m[4]}`]);
}

/** 在父待办块末尾加一条子待办 */
export function addSubLine(content: string, parentLine: number, parentRaw: string, text: string, skipHeadings: string[] = []): string | null {
	text = text.trim();
	if (!text || /[\r\n]/.test(text)) return null;
	const { lines, splice } = noteLines(content);
	const at = locateBodyLine(lines, parentLine, parentRaw);
	if (at < 0) return null;
	const [, end] = blockRange(lines, at);
	if (scanNote(lines.slice(0, end)).openBlock) return null;
	const bullet = /^\s*([-*+])\s/.exec(syntaxLine(lines, at))?.[1] ?? '-';
	const raw = `${childIndent(lines, at, end)}${bullet} [ ] ${text}`;
	const next = splice(end, 0, [raw]);
	const parent = parseFileTasks(next, skipHeadings).find((task) => task.line === at && task.raw === parentRaw);
	return parent?.subtasks?.some((s) => s.line === end && s.raw === raw) ? next : null;
}

/** 改子行的文字：缩进、列表符号和 [ ]/[x] 原样保留 */
export function editSubLine(content: string, parentLine: number, parentRaw: string, line: number, raw: string | readonly string[], text: string): string | null {
	text = text.trim();
	if (!text || /[\r\n]/.test(text)) return null;
	const { lines, splice } = noteLines(content);
	const hit = locateSub(lines, parentLine, parentRaw, line, raw);
	if (!hit) return null;
	const cur = lines[hit.sub]!;
	const task = SUB_TASK_RE.exec(cur);
	const prefix = task ? `${task[1]}${task[2]}${task[3]!.endsWith(' ') ? task[3] : task[3] + ' '}` : SUB_ITEM_RE.exec(cur)?.[1] ?? /^\s*/.exec(cur)![0];
	return splice(hit.sub, 1, [prefix + text]);
}

/** 删一条子行，连同挂在它下面更深的行 */
export function removeSubLine(content: string, parentLine: number, parentRaw: string, line: number, raw: string | readonly string[]): string | null {
	const { lines, splice } = noteLines(content);
	const hit = locateSub(lines, parentLine, parentRaw, line, raw);
	if (!hit) return null;
	const [s, e] = blockRange(lines, hit.sub);
	return splice(s, Math.min(e, hit.end) - s);
}

/** 快速笔记可以是多段列表项：空行后仍有缩进的续行时，一起算进块。 */
function memoEnd(lines: string[], line: number): number {
	let end = line + 1;
	while (end < lines.length) {
		let at = end;
		while (at < lines.length && !lines[at]!.trim()) at++;
		if (at === lines.length || indentWidth(syntaxLine(lines, at)) === 0) break;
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

/** 属性区之后需排除的行。 */
export function skippedLines(lines: string[], skipHeadings: string[]): Set<number> {
	return scanNote(lines, skipHeadings).skip;
}

/** 整篇里的待办：只取不挂在别的待办下面的（子待办跟着父待办走） */
export function parseFileTasks(content: string | string[], skipHeadings: string[] = []): FileTask[] {
	return tasksInNote(scanNote(typeof content === 'string' ? splitLines(content).lines : content, skipHeadings));
}

export function tasksInNote(note: NoteStructure, isDaily = false): FileTask[] {
	const { lines, from, skip, continuations } = note;
	const out: FileTask[] = [];
	for (let i = from; i < lines.length; i++) {
		const l = syntaxLine(lines, i);
		if (skip.has(i) || !SUB_ITEM_RE.test(l) || THEMATIC_BREAK_RE.test(l)) continue;
		const p = parseTaskLine(l, isDaily);
		if (!p) continue;
		const [, end] = blockRange(lines, i, continuations);
		const subtasks = childrenInBlock(note, i, end);
		out.push({ ...p, line: i, raw: lines[i]!, ...(subtasks.length ? { subtasks } : {}) });
		i = end - 1;
	}
	return out;
}

/** 整篇里的快速笔记：顶格的「- HH:mm 内容」，下面缩进的续行算同一条 */
export function parseMemos(content: string | NoteStructure, skipHeadings: string[] = [], notesHeading = '## 快速笔记', excludeHeadings: string[] = ['## 日程', '## 待办']): FileMemo[] {
	const { lines, from, skip, headingAt } = structureOf(content);
	const out: FileMemo[] = [];
	const noteLines = new Set<number>();
	const excluded = [...skipHeadings, ...excludeHeadings].map(normalizeHeading);
	const want = normalizeHeading(notesHeading);
	const omit = new Set<number>();
	for (const [start, heading] of headingAt) {
		if (excluded.some((h) => h.text === heading.text && h.level === heading.level)) {
			for (let i = start; i < heading.end; i++) omit.add(i);
		}
		if (heading.text === want.text && heading.level === want.level) for (let i = heading.body; i < heading.end; i++) noteLines.add(i);
	}
	for (let i = from; i < lines.length; i++) {
		const line = lines[i] ?? '';
		if (skip.has(i) || omit.has(i) || parseTaskLine(line) || calendarFields(line).start) continue;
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
	const { lines, splice } = noteLines(content);
	const at = locateBodyLine(lines, line, expected[0]!);
	if (at < 0 || memoEnd(lines, at) !== at + expected.length
		|| expected.some((raw, i) => lines[at + i] !== raw)) return null;
	return splice(at, expected.length, next);
}

export interface SectionEntry {
	/** 整篇笔记里的零基行号与未经清洗的原文，供 CAS 写回。 */
	line: number; raw: string; text: string; checked: boolean; checkbox: boolean;
}

/** 周/月重点独立章节：任何下一标题都结束；注释、围栏中的伪标题不参与定位。 */
function entrySection(content: string, heading: string): { heading: number; end: number; rows: number[] } {
	const { lines } = splitLines(content), want = normalizeHeading(heading);
	const body = scanBody(lines, 'entry');
	let at = -1;
	const rows: number[] = [];
	for (const [i, raw] of body.rows.entries()) {
		if (!raw) continue;
		const text = raw.trim();
		const h = body.headings.get(i);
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
	const section = entrySection(content, heading), { lines, eolAt } = noteLines(content);
	if (section.heading >= 0) {
		if (section.end !== section.heading + 1) return content;
		// 标题紧挨下一标题或文件末尾：补一个可放光标的空行，不改原来的任何字。
		const offset = entryLineOffset(content, section.heading) + lines[section.heading]!.length;
		const separator = content.startsWith('\r\n', offset) ? 2 : content[offset] === '\n' ? 1 : 0;
		const position = offset + separator;
		return content.slice(0, position) + eolAt(section.heading) + content.slice(position);
	}
	const h = normalizeHeading(heading);
	const eol = eolAt(lines.length - 1);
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
	const { splice, eolAt } = noteLines(next);
	const { heading: at } = entrySection(next, heading);
	// 插在本节第一条之前，与它沿用相同的换行。
	return splice(at + 1, 0, ['', `${checkbox ? '- [ ]' : '-'} ${text}`], eolAt(at + 1));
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
/** 分点或引用行：这样写的总结一条一行保留，不并成一行 */
const LINE_RE = /^\s*(?:(?:[-*+]|\d+[.)])\s+|>)/;

/** 总结占哪几行 [起, 止)：第一段；这一段里有分点时，隔着空行接着写的分点也算进来。没有返回 null */
function paragraphRange(note: NoteStructure, from: number, end: number, skipHeadings: boolean): [number, number] | null {
	const { lines, headingAt, hidden } = note;
	let s = -1;
	let e = -1;
	let list = false;
	for (let i = from; i < end; i++) {
		if (hidden.has(i)) { if (s >= 0) break; continue; }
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
		if (headingAt.has(i)) { if (s >= 0 || !skipHeadings) break; continue; }
		if (s < 0) s = i;
		e = i;
		if (LIST_RE.test(lines[i]!)) list = true;
	}
	return s < 0 ? null : [s, e + 1];
}

/** 「## 今日总结」下第一段（没有这一节取正文第一段）：普通段落并成一行；分点写的一条一行，保留缩进 */
export function firstParagraph(content: string | NoteStructure, heading: string): string {
	const note = structureOf(content);
	const { lines } = note;
	const section = note.headingAt.get(findHeading(lines, heading, note));
	const range = paragraphRange(note, section?.body ?? note.from, section?.end ?? lines.length, true);
	if (!range) return '';
	const para = lines.slice(range[0], range[1]).filter((l) => l.trim());
	if (range[0] === 0) para[0] = syntaxLine(lines, 0);
	if (!para.some((l) => LINE_RE.test(l))) return para.map((l) => l.trim()).join(' ');
	const base = Math.min(...para.map((l) => indentWidth(l)));
	return para.map((l) => (base ? ' '.repeat(indentWidth(l) - base) + l.trim() : l.trimEnd())).join('\n');
}

/** 周记的「本周总结」：优先读配置标题与常见别名（整节，跳掉表格和代码块）；
 *  没有该标题时（如 AI 直接写的长周复盘），自动摘取开篇首个引用块或首段正文（最多 4 行），绝不抓表格、callout 头部或二级以下小节。 */
export function extractWeeklySummary(content: string, headings: string | readonly string[]): string {
	const { lines } = splitLines(content);
	const list = typeof headings === 'string' ? [headings] : headings;
	const candidates = list.filter((h, i, arr) => h.trim() && arr.indexOf(h) === i);
	for (const hName of candidates) {
		const h = findHeading(lines, hName);
		if (h < 0) continue;
		const end = sectionEnd(lines, h);
		const out: string[] = [];
		let fence = false;
		for (let i = h + 1; i < end; i++) {
			const raw = lines[i] ?? '';
			const trimmed = raw.trim();
			if (/^(```|~~~)/.test(trimmed)) { fence = !fence; continue; }
			if (fence) continue;
			if (!trimmed) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
			if (trimmed.startsWith('|')) continue;
			out.push(raw.trimEnd());
		}
		while (out.length && out[out.length - 1] === '') out.pop();
		if (out.length) return out.join('\n');
	}
	// 兜底：无显式总结标题时，在第一个二级及以上标题之前取开篇引用块或首段（最多 4 行）
	const start = frontmatterEnd(lines);
	let fence = false;
	const quote: string[] = [];
	const para: string[] = [];
	for (let i = start; i < lines.length; i++) {
		const raw = lines[i] ?? '';
		const trimmed = raw.trim();
		if (/^(```|~~~)/.test(trimmed)) { fence = !fence; continue; }
		if (fence) continue;
		const parsed = parseHeading(trimmed);
		if (parsed) {
			if (parsed.level === 1 && !quote.length && !para.length) continue;
			break;
		}
		if (!trimmed) {
			if (quote.length || para.length) break;
			continue;
		}
		if (trimmed.startsWith('|')) continue;
		if (trimmed.startsWith('>')) {
			if (para.length) break;
			const body = trimmed.replace(/^>\s?/, '').trim();
			if (!body || /^\[![\w-]+\]/.test(body)) continue;
			quote.push(body);
		} else {
			if (quote.length) break;
			para.push(raw.trimEnd());
		}
	}
	const picked = quote.length ? quote : para;
	return picked.slice(0, 4).join('\n');
}

export interface SummaryLine {
	/** 去掉行首记号后的正文（仍是 Markdown，交给 splitInline 画） */
	text: string;
	/** 「- 」「* 」「+ 」开头的分点：前面画圆点，不显示符号 */
	bullet: boolean;
	/** 「1. 」「2) 」开头的有序分点：保留序号原样显示 */
	ordered?: string;
	/** 「> 」开头的引用行 */
	quote: boolean;
	/** 缩进的下一级 */
	sub: boolean;
	/** 缩进几级：0 = 顶格，往里每多一档缩进加一级（两格、四格、Tab 都认），最多 3 级 */
	level: number;
	/** 和上一行之间隔着空行：另起一段 */
	gap: boolean;
}

/** 总结拆成显示用的几行：分点、有序分点、引用、普通段落都认；只有一行普通文字时也是一行 */
export function summaryLines(text: string): SummaryLine[] {
	const out: SummaryLine[] = [];
	const rows = text.split(/\r?\n/);
	const steps = [...new Set(rows.filter((l) => l.trim()).map((l) => indentWidth(l)))].sort((a, b) => a - b);
	let gap = false;
	for (const raw of rows) {
		if (!raw.trim()) { gap = out.length > 0; continue; }
		const indent = indentWidth(raw);
		let body = raw.trim();
		const q = /^>\s?(.*)$/.exec(body);
		if (q) body = q[1]!.trim();
		const b = /^[-*+]\s+(.*)$/.exec(body);
		const o = b ? null : /^(\d+[.)])\s+(.*)$/.exec(body);
		if (b) body = b[1]!.trim();
		if (o) body = o[2]!.trim();
		const level = indent ? Math.min(3, Math.max(1, steps.indexOf(indent) + (steps[0] ? 1 : 0))) : 0;
		out.push({ text: body, bullet: !!b, ...(o ? { ordered: o[1]! } : {}), quote: !!q, sub: indent > 0, level, gap });
		gap = false;
	}
	return out;
}

// ---------- 对某一行的改动：先核对那一行，再改；核对不上返回 null，不改 ----------

export interface DraftHistory {
	currentLine: number;
	currentLineCount?: number;
	initialCopies: number;
	initialBlockLines?: readonly number[];
	maxCopies: number;
	otherLines: ReadonlySet<number>;
}

/** 只跟随唯一可辨认的位移。若起初有多份，其他完整块必须逐一留在原位。 */
export function canShiftDraft(history: DraftHistory, at: number, count?: number, copies?: readonly number[]): boolean {
	const { currentLine, currentLineCount, initialCopies, initialBlockLines, maxCopies, otherLines } = history;
	if (maxCopies !== initialCopies || otherLines.has(at) || count === undefined || currentLineCount === undefined
		|| at - currentLine !== count - currentLineCount || (copies?.length ?? 1) !== initialCopies) return false;
	if (initialCopies === 1) return true;
	if (!copies || !initialBlockLines || copies.includes(currentLine)) return false;
	const positions = new Set(copies);
	return initialBlockLines.every((i) => i === currentLine || positions.has(i));
}

/** 项目笔记的待办写回都核对整块和副本历史。只有改字草稿允许原位已是目标值。 */
export function locateDraft(lines: string[], expected: string, children: string, history: DraftHistory, target?: string | null): number | 'unchanged' | null {
	const { currentLine: line, currentLineCount: lineCount, initialCopies, otherLines, maxCopies } = history;
	const hits: number[] = [];
	lines.forEach((raw, i) => {
		if (raw === expected && blockChildren(lines, i) === children) hits.push(i);
	});
	// 刷新或 process 才出现的副本都不能接收旧稿。初始即有多份时，允许其余副本改字后恢复。
	if (hits.length > initialCopies) return null;
	if (hits.length === initialCopies && maxCopies === initialCopies) {
		if (hits.includes(line)) {
			if (otherLines.has(line)) return null;
			// 另一份顶上来又在别处补一份，行数和份数都可能不变。
			if (maxCopies > 1) {
				const positions = new Set(hits);
				if (history.initialBlockLines?.some((i) => !positions.has(i))) return null;
				if (lineCount !== undefined && lineCount !== lines.length) {
					for (const i of otherLines) if (lines[i] !== expected) return null;
				}
			}
			return line;
		}
		// 先找平移后的原块。旧行号可能刚好插入了一条与草稿相同的新里程碑。
		const at = hits.find((i) => !otherLines.has(i));
		if (at !== undefined && canShiftDraft(history, at, lines.length, hits)) return at;
	}
	// 已知的其他同文行不能充当原行，也不影响确认原位已改成目标值。
	if (target != null && lines[line] === target && blockChildren(lines, line) === children && hits.every((i) => otherLines.has(i))) return 'unchanged';
	return null;
}

export function editLine(content: string, line: number, expected: string,
	fn: (l: string, actualLine: number, lines: readonly string[]) => string | null): string | null {
	const { lines, splice } = noteLines(content);
	const at = locateBodyLine(lines, line, expected);
	if (at < 0) return null;
	const next = fn(lines[at]!, at, lines);
	if (next === null) return null;
	return splice(at, 1, [next]);
}

/** 剪走一条待办连同子行，返回剪后的全文和剪下的几行 */
export function takeBlock(content: string, line: number, expected: string): { content: string; block: string[] } | null {
	const { lines, splice } = noteLines(content);
	const at = locateBodyLine(lines, line, expected);
	if (at < 0) return null;
	const [s, e] = blockRange(lines, at);
	const block = lines.slice(s, e);
	block[0] = syntaxLine(lines, s);
	return { content: splice(s, e - s), block };
}

/** 反勾只撤回本次生成、仍可见且没有新增子行的单条待办。文件头不参与实例比对。 */
export function removeTaskInstance(content: string, line: number, expected: string): string {
	const { bom, body } = splitBom(content);
	const { lines, splice } = noteLines(body);
	const at = locateBodyLine(lines, line, expected);
	if (at < 0 || !parseFileTasks(lines).some((task) => task.line === at)) return content;
	let next = at + 1;
	while (next < lines.length && !lines[next]!.trim()) next++;
	if (next < lines.length && indentWidth(lines[next]!) >= contentColumn(expected)) return content;
	return bom + splice(at, 1);
}

/** 在某条待办（连同子行）下面插几行，缩进和它一样 */
export function insertAfterBlock(content: string, line: number, expected: string, add: string[]): string | null {
	const { lines, splice } = noteLines(content);
	const at = locateBodyLine(lines, line, expected);
	if (at < 0) return null;
	const [, e] = blockRange(lines, at);
	return splice(e, 0, add);
}

/** 只取配置标题或旧标题「## 五年日记」下第一段（分点写的一条一行）；没有总结节就返回空串。 */
export function ownSummary(content: string | NoteStructure, heading: string, aliases = ''): string {
	const note = structureOf(content);
	for (const h of [heading, ...aliases.split(/[,\uFF0C\n]/).map((s) => s.trim()).filter(Boolean), '## 五年日记']) {
		if (findHeading(note.lines, h, note) >= 0) return firstParagraph(note, h);
	}
	return '';
}

/** 今日总结：「## 今日总结」下第一段；早先写成「## 五年日记」的也认；都没有时取正文第一段（不算列表、引用、注释） */
export function summaryOf(content: string | NoteStructure, heading: string, aliases = ''): string {
	const note = structureOf(content);
	const summary = ownSummary(note, heading, aliases);
	if (summary) return summary;
	const { lines } = note;
	// 总结节存在但为空时仍返回空串，保留旧行为，不带出别处的正文。
	if ([heading, ...aliases.split(/[,\uFF0C\n]/).filter((h) => h.trim()), '## 五年日记'].some((h) => findHeading(lines, h, note) >= 0)) return '';
	for (let i = note.from; i < lines.length; i++) {
		const l = (lines[i] ?? '').trim();
		if (!l || note.headingAt.has(i) || note.hidden.has(i)) continue;
		if (/^([-*+>|]|\d+[.)]|<!--)/.test(l)) continue;
		return l;
	}
	return '';
}

/** 写今日总结：换掉「## 今日总结」下第一段（分点写的换掉整组分点）；没有这一段就插在标题下；没有这个标题就在属性区后面补上标题。
 * 写进来的文字里有分点就一条一行原样写，否则并成一行 */
export function setFirstParagraph(content: string, heading: string, text: string): string {
	const { lines, splice } = noteLines(content);
	const rows = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
	const one = rows.some((l) => LINE_RE.test(l)) ? rows : rows.length ? [rows.map((l) => l.trim()).join(' ')] : [];
	const note = scanNote(lines);
	const section = note.headingAt.get(findHeading(lines, heading, note));
	if (!section) {
		const at = frontmatterEnd(lines);
		const { level, text: ht } = normalizeHeading(heading);
		const add = [`${'#'.repeat(level)} ${ht}`, '', ...one, ''];
		let pos = at;
		if (at > 0) {
			if (lines[at] === '') pos = at + 1;
			else add.unshift('');
		}
		return splice(pos, 0, add);
	}
	const range = paragraphRange(note, section.body, section.end, false);
	if (range) return splice(range[0], range[1] - range[0], one);
	if (!one.length) return content;
	const at = section.body;
	if (lines[at] === '') return splice(at + 1, 0, [...one, ...(lines[at + 1] ? [''] : [])]);
	return splice(at, 0, ['', ...one, '']);
}

/** 往某个标题下追加；没有这个标题时补在另一个标题前面（「## 日程」放在「## 待办」前面）；那个也没有就补在文末 */
export function insertUnderHeadingBefore(content: string, heading: string, add: string[], before: string): string | null {
	return insertUnderHeading(content, heading, add, before);
}

/** 整篇里「## 日程」下面的日程行（行号是整篇里的） */
export function parseSchedules(content: string | NoteStructure, heading: string): { line: number; raw: string }[] {
	const note = structureOf(content);
	const { lines } = note;
	const h = findHeading(lines, heading, note);
	const end = h < 0 ? -1 : sectionEnd(lines, h, note);
	const out: { line: number; raw: string }[] = [];
	for (let i = note.from; i < lines.length; i++) {
		const l = lines[i] ?? '';
		if (!note.hidden.has(i) && !note.outside.has(i) && ((i > h && i < end) || calendarFields(l).start) && parseScheduleLine(l)) out.push({ line: i, raw: l });
	}
	return out;
}

/** 索引和写前复核共用来源路径、原行和事件日期。 */
export function dailySchedules(content: string | NoteStructure, heading: string, path: string, noteDate: string): Schedule[] {
	return parseSchedules(content, heading).map(({ line, raw }) => {
		const s = parseScheduleLine(raw)!;
		return { ...s, path, date: s.eventDate ?? noteDate, line, raw };
	});
}

/** 删掉一行（日程）：先核对那一行还是读到时那样；对不上返回 null */
export function removeLine(content: string, line: number, expected: string): string | null {
	const { lines, splice } = noteLines(content);
	const at = locateBodyLine(lines, line, expected);
	if (at < 0) return null;
	return splice(at, 1);
}

/** 文字里归到项目：去掉原来指向项目的 [[链接]]，在末尾加 [[项目名]]；name 为空＝只去掉 */
export function withProjectLink(text: string, name: string | null, isProject: (target: string) => boolean, linktext = name): string {
	let cleaned = text;
	for (const { start, end, target, embed } of wikiLinks(text).reverse()) {
		if (embed || linkDate(target)) continue;
		if (isProject(target)) {
			cleaned = joinInline(cleaned.slice(0, start).trimEnd(), cleaned.slice(end));
		}
	}
	cleaned = cleaned.trim();
	return name ? `${cleaned} [[${linktext === name ? name : `${linktext}|${name}`}]]` : cleaned;
}

/** 总结是不是分点写的（有分点，或不止一行）：是就一条一行显示 */
export function isListSummary(text: string): boolean {
	const lines = summaryLines(text);
	return lines.length > 1 || lines.some((l) => l.bullet || l.ordered || l.quote);
}
