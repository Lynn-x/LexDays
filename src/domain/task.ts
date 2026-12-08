// 待办行、快速笔记行的解析和写回规则（纯函数，不依赖 Obsidian，Vitest 覆盖）。
// 写法依据：日记模板设计第三节（Tasks 插件写法：📅 截止、✅ 完成、❌ 取消、[-]；Thino：- HH:mm 内容）。

import { calendarClock, calendarFields } from './calendarFields';

export const TASK_RE = /^(\s*)([-*+]|\d+[.)])\s\[(.)\](?:\s(.*))?$/;

/** Tasks 插件和 LexVoice 放在描述后面的字段标记；描述到第一个标记为止 */
const FIELD_MARKS = ['📅', '⏳', '🛫', '✅', '❌', '➕', '🔁', '⏫', '🔼', '🔽', '🔺', '⏬', '🆔', '⛔', '🏁', '👤', '(来源', '（来源', '<!--'];
const BLOCK_ID_RE = /\s\^[A-Za-z0-9-]+\s*$/;
const TRAILING_COMMENT_RE = /\s*<!--[\s\S]*?-->\s*$/;
const DATE_FIELD = (mark: string) => new RegExp(`\\s*${mark}\\uFE0F?\\s*(\\d{4}-\\d{2}-\\d{2})`);
/** 行首钟点：「14:00 内容」，或带结束「14:00 - 15:30 内容」（照 Day Planner 插件的写法） */
const TIME_RE = /^(\d{1,2}:\d{2})(?:\s*[-–]\s*(\d{1,2}:\d{2}))?\s+/;
const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;
const SOURCE_RE = /[（(]来源[:：][^)）]*[)）]/;

/** 一段文字里全部 [[链接]] 的目标（去掉 #小标题 和 |显示名）；「来源」括号里的和行内代码里的不算 */
export function linkTargets(text: string): string[] {
	const prose = text.replace(new RegExp(SOURCE_RE.source, 'g'), '').replace(/(`+)[\s\S]*?\1/g, '');
	return [...prose.matchAll(WIKILINK_RE)].map((m) => (m[1] ?? '').trim()).filter(Boolean);
}
/** Dataview 行内字段：[截止:: 周五]、(key:: value) */
const INLINE_FIELD_RE = /\s*[[(][^[\]()]+?::[^[\]()]*[\])]/g;

export interface ParsedTask {
	indent: string;
	bullet: string;
	status: string;
	/** 复选框后面的全部文字 */
	body: string;
	/** 描述：字段标记之前的部分（可能带行首钟点和链接） */
	description: string;
	/** 描述之后原样保留的部分（📅 ✅ 链接、来源、注释……） */
	tail: string;
	time?: string;
	/** 结束钟点（时间轴上拖下边改出来的） */
	end?: string;
	eventDate?: string;
	eventEndDate?: string;
	due?: string;
	done?: string;
	cancelled?: string;
	repeat?: string;
	/** 项目：第一个不在「来源」里的链接的显示名 */
	project?: string;
	/** 这一行里全部链接的目标（来源括号里的不算）；链到几个项目就属于几个项目 */
	links: string[];
	/** 带 LexVoice 的「(来源: [[纪要]])」 */
	fromMinutes: boolean;
	/** 给人看的文字：去掉钟点，链接换成显示名，去掉末尾的项目链接 */
	display: string;
}

function linkName(target: string, alias?: string): string {
	if (alias) return alias.trim();
	const base = target.split('/').pop() ?? target;
	return base.replace(/\.md$/, '').trim();
}

export function splitBody(body: string): { description: string; tail: string } {
	let cut = body.length;
	for (const m of FIELD_MARKS) {
		const i = body.indexOf(m);
		if (i >= 0 && i < cut) cut = i;
	}
	const bid = BLOCK_ID_RE.exec(body);
	if (bid && bid.index < cut) cut = bid.index;
	const description = body.slice(0, cut).replace(/\s+$/, '');
	const tail = body.slice(description.length);
	return { description, tail };
}

export function parseTaskLine(line: string): ParsedTask | null {
	const plain = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
	const m = TASK_RE.exec(line) ?? (plain && calendarFields(plain[3]!).allDay ? [line, plain[1], plain[2], ' ', plain[3]] : null);
	if (!m) return null;
	const [, indent = '', bullet = '-', status = ' ', rawBody = ''] = m;
	const body = rawBody;
	const { description, tail } = splitBody(body);
	const pick = (mark: string) => DATE_FIELD(mark).exec(body)?.[1];
	const timeM = TIME_RE.exec(description);
	const calendar = calendarFields(body);
	const fromMinutes = SOURCE_RE.test(body);
	const bodyNoSource = body.replace(SOURCE_RE, '');
	let project: string | undefined;
	for (const lm of bodyNoSource.matchAll(WIKILINK_RE)) {
		project = linkName(lm[1] ?? '', lm[2]);
		break;
	}
	let shown = calendarFields(timeM ? description.slice(timeM[0].length) : description).clean;
	// 描述末尾的链接就是项目，右边灰字已经显示，正文里去掉
	shown = shown.replace(/(\s*\[\[[^\]]+\]\])+\s*$/, '');
	shown = shown.replace(INLINE_FIELD_RE, '');
	shown = shown.replace(WIKILINK_RE, (_s, t: string, a?: string) => linkName(t, a));
	return {
		indent, bullet, status, body, description, tail,
		time: calendar.allDay ? undefined : calendar.start ?? timeM?.[1],
		end: calendar.allDay ? undefined : calendar.end ?? timeM?.[2],
		eventDate: calendar.date,
		eventEndDate: calendar.allDay ? calendar.endDate : undefined,
		due: pick('📅'),
		done: pick('✅'),
		cancelled: pick('❌'),
		repeat: repeatField(body)?.rule,
		project,
		links: linkTargets(body),
		fromMinutes,
		display: shown.trim(),
	};
}

export function isOpen(status: string): boolean {
	return status === ' ' || status === '/';
}

export function isDone(status: string): boolean {
	return status === 'x' || status === 'X';
}

export function isCancelled(status: string): boolean {
	return status === '-';
}

function rebuild(p: Pick<ParsedTask, 'indent' | 'bullet'>, status: string, body: string): string {
	return `${p.indent}${p.bullet} [${status}]${body ? ' ' + body : ''}`;
}

/** 往正文末尾加一个字段：放在行尾注释和块 ID 之前（Tasks 插件把完成日期加在块 ID 前） */
export function appendField(body: string, field: string): string {
	let end = '';
	let main = body;
	const c = TRAILING_COMMENT_RE.exec(main);
	if (c) { end = c[0] + end; main = main.slice(0, c.index); }
	const b = BLOCK_ID_RE.exec(main);
	if (b) { end = b[0] + end; main = main.slice(0, b.index); }
	main = main.replace(/\s+$/, '');
	return `${main}${main ? ' ' : ''}${field}${end}`;
}

export function removeField(body: string, mark: string): string {
	return body.replace(DATE_FIELD(mark), '');
}

/** 勾掉：[x] 加 ✅ 今天；原来有 ❌ 的去掉 */
export function markDone(line: string, today: string): string | null {
	const p = parseTaskLine(line);
	if (!p) return null;
	let body = removeField(removeField(p.body, '✅'), '❌');
	body = appendField(body, `✅ ${today}`);
	return rebuild(p, 'x', body);
}

/** 不做：[-] 加 ❌ 今天；原来有 ✅ 的去掉 */
export function markCancelled(line: string, today: string): string | null {
	const p = parseTaskLine(line);
	if (!p) return null;
	let body = removeField(removeField(p.body, '✅'), '❌');
	body = appendField(body, `❌ ${today}`);
	return rebuild(p, '-', body);
}

/** 取消勾：回到 [ ]，去掉 ✅、❌ 日期 */
export function markOpen(line: string): string | null {
	const p = parseTaskLine(line);
	if (!p) return null;
	return rebuild(p, ' ', removeField(removeField(p.body, '✅'), '❌'));
}

/** 改 📅：有就改日期，没有就加 */
export function setDue(line: string, date: string): string | null {
	const p = parseTaskLine(line);
	if (!p) return null;
	if (p.due) {
		return rebuild(p, p.status, p.body.replace(/📅(️?)\s*\d{4}-\d{2}-\d{2}/, `📅$1 ${date}`));
	}
	return rebuild(p, p.status, appendField(p.body, `📅 ${date}`));
}

/** 改描述：只换描述那一段，后面的日期、链接、来源原样保留（日记模板设计第十节） */
export function setDescription(line: string, description: string): string | null {
	const p = parseTaskLine(line);
	if (!p) return null;
	const input = description.replace(/[\r\n]+/g, ' ').trim();
	const fields = calendarFields(p.description).fields.filter((f) => !input.includes(f));
	const d = [input, ...fields].filter(Boolean).join(' ');
	const tail = p.tail ? (p.tail.startsWith(' ') || !d ? p.tail : ' ' + p.tail) : '';
	return rebuild(p, p.status, (d + tail).replace(/^\s+/, ''));
}

/** 🔁 的规则止于下一个字段、行尾注释或块 ID，未知规则也原样读写。 */
function repeatField(body: string): { start: number; end: number; rule: string } | null {
	const start = body.indexOf('🔁');
	if (start < 0) return null;
	const rest = body.slice(start + '🔁'.length);
	const id = /\s\^[A-Za-z0-9-]+(?=\s|$)/.exec(rest);
	const length = Math.min(splitBody(rest).description.length, id?.index ?? rest.length);
	const end = start + '🔁'.length + length;
	return { start, end, rule: body.slice(start + '🔁'.length, end).replace(/^\uFE0F/, '').trim() };
}

export function setRepeat(line: string, rule: string | null): string | null {
	const p = parseTaskLine(line);
	if (!p) return null;
	const field = repeatField(p.body);
	const value = rule?.replace(/[\r\n]+/g, ' ').trim();
	if (!field) return value ? rebuild(p, p.status, appendField(p.body, `🔁 ${value}`)) : line;
	const before = p.body.slice(0, field.start).trimEnd();
	const after = p.body.slice(field.end).trimStart();
	return rebuild(p, p.status, [before, value ? `🔁 ${value}` : '', after].filter(Boolean).join(' '));
}

export function removeDue(line: string): string | null {
	const p = parseTaskLine(line);
	return p ? rebuild(p, p.status, removeField(p.body, '📅').trimEnd()) : null;
}

export function nextInstanceLine(line: string, nextDue?: string): string | null {
	const open = markOpen(line);
	const p = open === null ? null : parseTaskLine(open);
	if (!p) return null;
	const body = p.body.replace(/\s*\^[A-Za-z0-9-]+(?=\s|$)/g, '')
		.replace(/\s*🆔\uFE0F?\s*[^\s]+/g, '').trimEnd();
	const next = rebuild(p, ' ', body);
	return nextDue ? setDue(next, nextDue) : next;
}

/** 只换纯描述；钟点、原有项目链接、日期与重复字段不动。 */
export function setText(line: string, text: string): string | null {
	const p = parseTaskLine(line);
	if (!p) return null;
	const clock = TIME_RE.exec(p.description)?.[0] ?? '';
	const links = [...p.description.matchAll(WIKILINK_RE)].map((m) => m[0]);
	const input = text.replace(/[\r\n]+/g, ' ').trim();
	const missing = links.filter((link) => !input.includes(link));
	return setDescription(line, clock + [input, ...missing].filter(Boolean).join(' '));
}

export function newTaskLine(text: string, indent = '', bullet = '-'): string {
	const t = text.replace(/[\r\n]+/g, ' ').trim();
	return `${indent}${bullet} [ ]${t ? ' ' + t : ''}`;
}

// ---------- 快速笔记（Thino 格式：- HH:mm 内容） ----------

export const MEMO_RE = /^[-*+] (\d{1,2}:\d{2})(?:\s+(.*))?$/;

/** 写成 Thino 那样的一行；多行时后面几行缩进两格，跟在同一条下面 */
export function memoLines(time: string, text: string): string[] {
	const parts = text.replace(/\r/g, '').split('\n').map((s) => s.replace(/\s+$/, ''));
	while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
	const [first = '', ...rest] = parts;
	return [`- ${time} ${first.trim()}`.replace(/\s+$/, ''), ...rest.map((r) => (r ? '  ' + r : ''))];
}

// ---------- 核对原行 ----------

/** 那一行还是不是读到时那样：是就返回行号；行号变了但原文在文件里只有一处，返回新行号；否则 -1 */
export function locateLine(lines: string[], line: number, expected: string): number {
	if (lines[line] === expected) return line;
	const hits: number[] = [];
	lines.forEach((l, i) => { if (l === expected) hits.push(i); });
	return hits.length === 1 ? hits[0]! : -1;
}

const toMin = (t: string) => { const [h = 0, m = 0] = t.split(':').map(Number); return h * 60 + m; };
const fromMin = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

/** 改钟点：描述开头的 HH:mm（或 HH:mm - HH:mm）换掉、加上或去掉（日记模板设计第八节：拖到时间轴某个钟点就在内容前写钟点；拖到「全天」去掉钟点）。
 *  end：undefined＝原来有结束钟点就照原来的时长挪过去；null＝去掉结束；字符串＝改成这个结束钟点（时间轴上拖上下边） */
export function setTime(line: string, time: string | null, end?: string | null): string | null {
	const p = parseTaskLine(line);
	if (!p) return null;
	const m = TIME_RE.exec(p.description);
	if (calendarFields(p.body).start) {
		const movedEnd = end === undefined && time && p.time && p.end ? fromMin(Math.min(24 * 60 - 1, toMin(time) + toMin(p.end) - toMin(p.time))) : end;
		const body = calendarClock(p.body, time, movedEnd);
		return rebuild(p, p.status, body);
	}
	const rest = m ? p.description.slice(m[0].length) : p.description;
	if (!time) return setDescription(line, rest);
	let e: string | null | undefined = end;
	if (e === undefined) e = p.time && p.end ? fromMin(Math.min(24 * 60 - 1, toMin(time) + toMin(p.end) - toMin(p.time))) : null;
	return setDescription(line, `${time}${e ? ` - ${e}` : ''} ${rest}`);
}
