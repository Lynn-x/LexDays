// 待办行、快速笔记行的解析和写回规则（纯函数，不依赖 Obsidian，Vitest 覆盖）。
// Tasks 插件写法：📅 截止、✅ 完成、❌ 取消、[-]；Thino：- HH:mm 内容。

import { calendarClock, calendarDate, calendarFields } from './calendarFields';
import { parseRepeat } from './repeat';

export const TASK_RE = /^(\s*)([-*+]|\d+[.)])\s\[(.)\](?:\s(.*))?$/;

/** Tasks 插件和 LexVoice 放在描述后面的字段标记；描述到第一个标记为止 */
const FIELD_MARKS = ['📅', '⏳', '🛫', '✅', '❌', '➕', '🔁', '⏫', '🔼', '🔽', '🔺', '⏬', '🆔', '⛔', '🏁', '👤', '(来源', '（来源', '<!--'];
const BLOCK_ID_RE = /\s\^[A-Za-z0-9-]+\s*$/;
const TRAILING_COMMENT_RE = /(?:\s*<!--[^>]*-->)+\s*$/;
const FOCUS_ID = /<!-- lexdays-focus:([0-9a-f]{32})(:plan)? -->/;

/** 旧标识在日程里代表实测。异日排期另标 plan，删完实测后可恢复原计划。 */
export function focusId(text: string, role?: 'plan' | 'actual'): string | undefined {
	const match = FOCUS_ID.exec(text);
	if (!match || (role && role !== (match[2] ? 'plan' : 'actual'))) return;
	return match[1];
}

export function focusMarker(id: string, role: 'plan' | 'actual' = 'actual'): string {
	return `<!-- lexdays-focus:${id}${role === 'plan' ? ':plan' : ''} -->`;
}

/** 行尾可以有多条注释。兼容早期写法，把落在注释前的块引用放回末尾。 */
export function splitSuffix(line: string) {
	const match = /(?:[ \t]*<!--(?:(?!-->).)*-->|[ \t]+\^[A-Za-z0-9-]+)+[ \t]*$/.exec(line);
	if (!match) return { base: line, suffix: undefined };
	const suffix = match[0].replace(/([ \t]+\^[A-Za-z0-9-]+)([ \t]*<!--.*-->)([ \t]*)$/, '$2$1$3');
	return { base: line.slice(0, match.index), suffix };
}

const DATE_FIELD = (mark: string) => new RegExp(`\\s*${mark}\\uFE0F?\\s*(\\d{4}-\\d{2}-\\d{2})`);
const DUE_TOKEN = /(📅\uFE0F?\s*|@)(\d{4}-\d{2}-\d{2})(?!\d)/y;
/** 行首钟点：「14:00 内容」，或带结束「14:00 - 15:30 内容」（照 Day Planner 插件的写法） */
const TIME_RE = /^(\d{1,2}:\d{2})(?:\s*[-–]\s*(\d{1,2}:\d{2}))?\s+/;
// y 只在扫描位置匹配，不能跳过前面的起始符。
const WIKILINK_RE = /!?\[\[([^[\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/y;
const SOURCE_RE = /[（(]来源[:：][^)）]*[)）]/;
const SOURCE_AT = new RegExp(SOURCE_RE.source, 'y');
const ANGLE_URL = /<[a-z][a-z\d+.-]*:\/\/[^>\s]+>/iy;
const SCHEME_START = /[a-z][a-z\d+.-]*:\/\//iy;
const WWW_START = /www\./iy;
// 只有数字开头的邮箱域名会和 @ 日期混淆。@web.app:// 等协议仍交给下一轮扫描。
const NUMERIC_EMAIL_DOMAIN = /@\d[\w-]*(?:\.[\w-]+)+/y;
const URL_FIELD = /(?:(?:📅|⏳|🛫|✅|❌|➕)\uFE0F?\s*|@)(\d{4}-\d{2}-\d{2})(?!\d)|(?:⏫|🔼|🔽|🔺|⏬)\uFE0F?/y;
const URL_NAMED_FIELD = /(?:🔁\uFE0F?\s+every\s+|🏁\uFE0F?\s+(?:delete|keep)\b|(?:🆔|⛔|👤)\uFE0F?\s+[^\s/?&=#])/iy;
const URL_STOP = /[\s<>`，。；：！？、“”‘’【】《》]/;

/** 下标和选区沿用 UTF-16，判断词界及推进扫描时取完整码点。 */
function pointAt(text: string, start: number) {
	const point = text.codePointAt(start);
	return point === undefined ? '' : String.fromCodePoint(point);
}

function splitsPair(text: string, index: number) {
	const low = text.charCodeAt(index);
	if (!(low >= 0xdc00 && low <= 0xdfff)) return false;
	const high = text.charCodeAt(index - 1);
	return high >= 0xd800 && high <= 0xdbff;
}

function pointBefore(text: string, end: number) {
	return splitsPair(text, end - 1) ? pointAt(text, end - 2) : text.charAt(end - 1);
}

function matchAt(pattern: RegExp, text: string, start: number) {
	pattern.lastIndex = start;
	return pattern.exec(text);
}

/** 反引号只和等长的一整串配对。没有闭合时跳过起始串，后文仍按正文读。 */
function codeSpan(text: string, start: number) {
	const ticks = /`+/g;
	ticks.lastIndex = start;
	const open = ticks.exec(text)![0];
	for (let close; (close = ticks.exec(text));) {
		if (close[0] === open) return { end: ticks.lastIndex, closed: true };
	}
	return { end: start + open.length, closed: false };
}

/** 一次记下目标内所有圆括号的终点。转义、尖括号和标题里的括号不参与配对。 */
function destinationEnd(text: string, open: number, ends: Map<number, number>): number {
	const known = ends.get(open);
	if (known !== undefined) return known;
	const opens = [open];
	let quote = '';
	for (let i = open + 1; i < text.length;) {
		const c = pointAt(text, i);
		if (c === '\\') { i += 1 + pointAt(text, i + 1).length; continue; }
		if (quote) {
			if (c === quote) quote = '';
		} else if (c === '<') quote = '>';
		else if ((c === '"' || c === "'") && /\s/.test(pointBefore(text, i))) quote = c;
		else if (c === '(') opens.push(i);
		else if (c === ')') {
			ends.set(opens.pop()!, i + 1);
			if (!opens.length) return i + 1;
		}
		i += c.length;
	}
	for (const start of opens) ends.set(start, -1);
	return -1;
}

/** 一次配对整段嵌套方括号，记下最早的完整 Markdown 链接和已检查的范围。 */
function scanBrackets(text: string, start: number, ends: Map<number, number>) {
	const opens = [start];
	let firstLink = text.length, firstLinkEnd = -1, i = start + 1;
	while (i < text.length && opens.length) {
		const c = pointAt(text, i);
		if (c === '\\') { i += 1 + pointAt(text, i + 1).length; continue; }
		if (c === '`') { i = codeSpan(text, i).end; continue; }
		if (c === '[') opens.push(i);
		if (c === ']') {
			const open = opens.pop()!;
			if (open < firstLink && pointAt(text, i + 1) === '(') {
				const end = destinationEnd(text, i + 1, ends);
				if (end >= 0) { firstLink = open; firstLinkEnd = end; }
			}
		}
		i += c.length;
	}
	return { until: i, firstLink, firstLinkEnd };
}

/** 裸网址和参数键共用同一配对顺序，保留下标以便回退到未闭合的全角左括号。 */
function urlBracket(text: string, i: number, c: string, opens: number[]): boolean {
	if (c === '[' || c === '(' || c === '（') opens.push(i);
	else if (c === ']' || c === ')' || c === '）') {
		const open = opens.at(-1);
		if (open === undefined || pointAt(text, open) !== (c === ']' ? '[' : c === ')' ? '(' : '（')) return false;
		opens.pop();
	}
	return true;
}

/** 从当前参数已有的括号深度继续，只有顶层等号才能确认看似链接的部分仍属于网址。 */
function urlKeyEnd(text: string, start: number, linkEnd: number, opens: number[]): number {
	for (let i = start; i < text.length;) {
		const c = pointAt(text, i);
		if (!opens.length) {
			if (URL_STOP.test(c) || c === '&' || c === '#') break;
			if (c === '=') return i >= linkEnd ? i : -1;
		} else if (/\s/.test(c)) break;
		if (!urlBracket(text, i, c, opens)) break;
		i += c.length;
	}
	return -1;
}

/** 只在地址内部配对括号，遇到外层右括号立即结束。 */
function bareUrlEnd(text: string, start: number, from: number, ends: Map<number, number>): number {
	let end = from, keyDepth = 0;
	let brackets: ReturnType<typeof scanBrackets> | undefined;
	let firstPendingDate: number | undefined, priorityStart: number | undefined;
	let query: 'path' | 'fragment' | 'key' | 'value' | 'empty' = 'path', keyStart = 0;
	const opens: number[] = [];
	for (let width = 1; end < text.length; end += width) {
		const c = pointAt(text, end);
		width = c.length;
		const nested = (query === 'key' || query === 'fragment') && opens.length > keyDepth;
		if (nested) {
			if (/\s/.test(c)) break;
		} else {
			if (URL_STOP.test(c) || matchAt(URL_NAMED_FIELD, text, end) || matchAt(SOURCE_AT, text, end)) break;
			// 查询串里的第二个 ? 属于键或值。片段还允许 #/route?key=，但 #key?= 的问号属于键。
			const startsQuery = c === '?' && (query === 'path' || (query === 'fragment' && pointAt(text, end + 1) !== '='));
			if (c === '#' || c === '&' || startsQuery) {
				query = c === '#' ? 'fragment' : 'key';
				keyStart = end + 1;
				keyDepth = opens.length;
			} else if (c === '=' && (query === 'key' || query === 'fragment')) {
				query = end > keyStart ? 'value' : 'empty';
			}
		}
		// /@日期 本身是地址，@ 也可续接已经开始的字段串。图标和日期之间的空白明确终止网址。
		const field = (c !== '@' || firstPendingDate !== undefined || priorityStart !== undefined) && matchAt(URL_FIELD, text, end);
		if (field && (!field[1] || calendarDate(field[1]))) {
			if (/\s/.test(field[0])) break;
			if (!field[1]) priorityStart ??= end;
			else if (query === 'value') priorityStart = undefined;
			else firstPendingDate ??= priorityStart ?? end;
			width = field[0].length;
			continue;
		}
		// 连续日期和中间的句点一起等右边界，标点也可能是句尾或相邻图片的开头。
		if (firstPendingDate !== undefined && '.,;:!?'.includes(c)) continue;
		if (c === '[') {
			const wiki = pointAt(text, end + 1) === '[' && matchAt(WIKILINK_RE, text, end);
			if (!brackets || end >= brackets.until) brackets = scanBrackets(text, end, ends);
			const linkEnd = wiki ? end + wiki[0].length : end === brackets.firstLink ? brackets.firstLinkEnd : -1;
			if (linkEnd >= 0) {
				if (query !== 'key' && query !== 'fragment') break;
				const equals = urlKeyEnd(text, end, linkEnd, opens.slice(keyDepth));
				if (equals < 0) break;
				// 一次消费整个复合键，值末尾紧贴的链接仍在下一轮单独判定。
				end = equals;
				opens.length = keyDepth;
				query = 'value';
				firstPendingDate = priorityStart = undefined;
				continue;
			}
		}
		if (!urlBracket(text, end, c, opens)) break;
		if (opens.length < keyDepth) keyDepth = opens.length;
		// 读到扩展名、路径、查询等网址内容，整串候选都属于网址。
		firstPendingDate = priorityStart = undefined;
	}
	// 网址边界内未闭合的全角左括号是后文的起点。
	end = opens.find((i) => pointAt(text, i) === '（') ?? firstPendingDate ?? priorityStart ?? end;
	let opener = start;
	while (end > from) {
		const c = pointBefore(text, end);
		if ((c === '_' || c === '*') && pointBefore(text, opener) === c) opener -= c.length;
		else if (!'.,;:!?'.includes(c)) break;
		end -= c.length;
	}
	return end;
}

interface WikiLink {
	start: number;
	end: number;
	raw: string;
	target: string;
	alias?: string;
	embed: boolean;
}

type InlineKind = 'code' | 'comment' | 'wikilink' | 'embed' | 'link' | 'url' | 'email' | 'source';
const mask = (s: string) => '\0'.repeat(s.length);

/** 在原文上从左往右消费完整区间。字段视图保留 UTF-16 下标，双链目标不再交给网址规则。 */
function scanInline(text: string) {
	const wiki: WikiLink[] = [], dates: DueField[] = [];
	const ends = new Map<number, number>();
	let i = 0, last = 0, brackets = 0, previousDateEnd = -1;
	let prose = '', endsWithUrl = false, fromMinutes = false;
	function consume(kind: InlineKind, end: number) {
		// 来源与注释的前缀仍是描述结束标记，保留 --> 用于行尾插入字段。
		const left = kind === 'comment' || kind === 'source' ? i + 4 : i;
		const right = kind === 'comment' ? end - 3 : end;
		prose += text.slice(last, left) + '\0'.repeat(right - left);
		last = right;
		if (kind === 'source') fromMinutes = true;
		if (kind === 'url' && pointAt(text, i) !== '<' && end === text.length) endsWithUrl = true;
		i = end;
	}
	while (i < text.length) {
		const c = pointAt(text, i);
		if (c === '\\') {
			const escaped = pointAt(text, i + 1);
			if (/\W/.test(escaped)) { i += 1 + escaped.length; continue; }
		}
		if (c === '`') {
			const span = codeSpan(text, i);
			if (span.closed) consume('code', span.end);
			else i = span.end;
			continue;
		}
		if (text.startsWith('<!--', i)) {
			const close = text.indexOf('-->', i + 4);
			if (close >= 0) { consume('comment', close + 3); continue; }
		}
		if (c === '（' || c === '(') {
			const source = matchAt(SOURCE_AT, text, i);
			if (source) { consume('source', i + source[0].length); continue; }
		}
		if (c === '[' || c === '!') {
			const link = matchAt(WIKILINK_RE, text, i);
			if (link) {
				const raw = link[0], target = link[1]!, alias = link[2]?.trim(), embed = c === '!';
				const end = i + raw.length;
				// [[https://…]] 是字面网址，www. 则是可用的文件名或目录。
				if (!target.includes('://')) {
					wiki.push({ start: i, end, raw, target, alias, embed });
					const date = !embed && linkDate(target);
					if (date) dates.push({ kind: 'wiki', date, start: i, end, dateStart: i + 2 + target.lastIndexOf(date), alias });
				}
				consume(embed ? 'embed' : 'wikilink', end);
				continue;
			}
			if (c === '[') brackets++;
		}
		// Markdown 链接和图片的显示文字走同一遍扫描，遇到配对的 ]( 后一次消费整个目标。
		if (c === ']' && brackets) {
			brackets--;
			if (pointAt(text, i + 1) === '(') {
				const end = destinationEnd(text, i + 1, ends);
				if (end >= 0) { i++; consume('link', end); continue; }
			}
		}
		if (c === '<') {
			const url = matchAt(ANGLE_URL, text, i);
			if (url) { consume('url', i + url[0].length); continue; }
		}
		if (/[a-z]/i.test(c)) {
			// 冒号可引出完整协议，但不能把 :www. 之类的片段认成网址。
			const prev = pointBefore(text, i);
			const start = (!/[a-z\d+.-]/i.test(prev) && matchAt(SCHEME_START, text, i))
				|| (!/[a-z\d/.:@]/i.test(prev) && matchAt(WWW_START, text, i));
			if (start) { consume('url', bareUrlEnd(text, i, i + start[0].length, ends)); continue; }
		}
		if (c === '@' && i !== previousDateEnd && /[\w.%+-]/.test(pointBefore(text, i))) {
			const domain = matchAt(NUMERIC_EMAIL_DOMAIN, text, i);
			if (domain) { consume('email', i + domain[0].length); continue; }
		}
		if (c === '@' || text.startsWith('📅', i)) {
			// 数字后的 @ 只有紧接已识别的日期才可续接。
			const allowed = c !== '@' || i === previousDateEnd || !/[\w@]/.test(pointBefore(text, i));
			const token = allowed && matchAt(DUE_TOKEN, text, i);
			const date = token && calendarDate(token[2]);
			if (token && date) {
				previousDateEnd = i + token[0].length;
				dates.push({ kind: c === '@' ? 'at' : 'calendar', date, start: i, end: previousDateEnd, dateStart: i + token[1]!.length });
				i = previousDateEnd;
				continue;
			}
		}
		i += c.length;
	}
	return { text: prose + text.slice(last), wiki, dates, endsWithUrl, fromMinutes };
}

function fieldText(body: string): string {
	return scanInline(body).text;
}

/** 保留原文和下标，嵌入的 ! 也是语法的一部分。 */
export function wikiLinks(text: string) {
	return scanInline(text).wiki;
}

/** 一段文字里全部 [[链接]] 的目标；不含嵌入、来源、行内代码和注释。 */
export function linkTargets(text: string): string[] {
	return wikiLinks(text).filter((m) => !m.embed).map((m) => m.target.trim()).filter(Boolean);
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
	/** 生效的排期来自日期链接，单独计算升级后的过期范围。 */
	dueFromLink?: boolean;
	done?: string;
	cancelled?: string;
	repeat?: string;
	/** 项目：首个非日期链接的显示名，索引时可继承所在项目。 */
	project?: string;
	/** 可关联项目的链接目标，不含日期双链。 */
	links: string[];
	/** 带 LexVoice 的「(来源: [[纪要]])」 */
	fromMinutes: boolean;
	/** 给人看的文字：去掉钟点，链接换成显示名，去掉末尾的项目链接 */
	display: string;
}

function linkName(target: string, alias?: string): string {
	if (alias) return alias.trim();
	const base = target.split('/').pop() ?? target;
	return base.replace(/\.md$/i, '').trim();
}

/** 只按链接目标的文件名判定，别名和文件夹名都不参与。 */
export function linkDate(target: string): string | undefined {
	return calendarDate(linkName(target.trim()));
}

interface DueField {
	kind: 'wiki' | 'at' | 'calendar';
	date: string;
	start: number;
	end: number;
	dateStart: number;
	alias?: string;
}

/** 复用扫描出的完整区间。只有列明的行尾字段可以跟在排期链接后面。 */
function onlyTrailingFields(body: string, start: number, { dates, wiki }: ReturnType<typeof scanInline>): boolean {
	const ends = new Map<number, number>();
	for (const d of dates) if (d.kind !== 'wiki') ends.set(d.start, d.end);
	for (const w of wiki) if (!w.embed && w.target.trim() && !linkDate(w.target)) ends.set(w.start, w.end);
	const field = /\s+|\^[A-Za-z0-9-]+|<!--.*?-->|#([\p{L}\p{N}_/-]+)|[✅❌]\uFE0F?\s*(\d{4}-\d{2}-\d{2})|🔁\uFE0F?([a-z0-9 \t-]+)/iuy;
	for (let i = start; i < body.length;) {
		const end = ends.get(i);
		if (end !== undefined) { i = end; continue; }
		const part = matchAt(field, body, i) ?? matchAt(SOURCE_AT, body, i);
		if (!part) return false;
		const [, tag, date, repeat] = part;
		if ((tag && !/[^\d/]/.test(tag)) || (date && !calendarDate(date)) || (repeat && !parseRepeat(repeat))) return false;
		i += part[0].length;
	}
	return true;
}

/** 日记中的链接只作引用。其它笔记里，正文开头（可带钟点）或末尾的链接才排期。 */
function scheduledDates(body: string, inline: ReturnType<typeof scanInline>, isDaily: boolean) {
	const links = inline.dates.filter((d) => d.kind === 'wiki');
	const mentions: DueField[] = [];
	if (!links.length) return { dates: inline.dates, mentions };
	// 其它日期链接不属于允许的尾部字段，只需检查首尾各一次。
	const dates = inline.dates.filter((d) => {
		if (d.kind !== 'wiki') return true;
		if (!isDaily && d === links[0] && !body.slice(0, d.start).replace(TIME_RE, '').trim()) return true;
		if (!isDaily && d === links.at(-1) && onlyTrailingFields(body, d.end, inline)) return true;
		mentions.push(d);
		return false;
	});
	return { dates, mentions };
}

/** 读取、展示、改期和清除共用同一处定位。📅 优先于 @，再取排期链接。 */
function taskFields(body: string, isDaily = false) {
	const links: string[] = [];
	let project: string | undefined;
	const inline = scanInline(body);
	const { text, wiki, fromMinutes } = inline;
	const { dates, mentions } = scheduledDates(body, inline, isDaily);
	for (const { target, alias, embed } of wiki) {
		if (!embed && target.trim() && !linkDate(target)) {
			project ??= linkName(target, alias);
			links.push(target.trim());
		}
	}
	const due = dates.find((d) => d.kind === 'calendar') ?? dates.find((d) => d.kind === 'at') ?? dates[0];
	return { project, links, dates, mentions, allDates: inline.dates, due, text, fromMinutes };
}

/** 只在新接缝处分隔标记，保留两边原有的 Markdown。 */
export function joinInline(left: string, right: string): string {
	const a = pointBefore(left, left.length), b = pointAt(right, 0);
	if (!a || !b) return left + right;
	const separate = (a === b && '`*_~=$%#|[]-'.includes(a))
		|| (/\S/.test(b) && /:\/\/|www\./i.test(left) && scanInline(left).endsWithUrl)
		|| (a === '!' && b === '[')
		|| (a === ']' && (b === '(' || (b === '[' && !left.endsWith(']]'))))
		|| (a === '\\' && /\S/.test(b))
		|| (/[\d-]/.test(b) && /(?:@|📅\uFE0F?\s*)[\d-]{0,9}$/.test(left));
	return separate ? left + ' ' + right : left + right;
}

function withoutDue(body: string, field: Pick<DueField, 'start' | 'end' | 'alias'>): string {
	const before = body.slice(0, field.start), after = body.slice(field.end);
	if (field.alias) return joinInline(joinInline(before, field.alias), after);
	if (!before) return after.trimStart();
	if (!after || /^\s/.test(after)) return before.trimEnd() + after;
	return joinInline(before, after);
}

export function splitBody(body: string, text = fieldText(body)): { description: string; tail: string } {
	let cut = body.length;
	for (const m of FIELD_MARKS) {
		const i = text.indexOf(m);
		if (i >= 0 && i < cut) cut = i;
	}
	const bid = BLOCK_ID_RE.exec(text);
	if (bid && bid.index < cut) cut = bid.index;
	const description = body.slice(0, cut).replace(/\s+$/, '');
	const tail = body.slice(description.length);
	return { description, tail };
}

/** 编辑框与保存共用原文区间。📅 已在 tail 中，描述中还会有双链和 @日期。 */
function editFields(text: string) {
	const { wiki, dates, text: masked } = scanInline(text);
	const at = dates.filter((d) => d.kind === 'at').map(({ start, end }) => ({
		start, end, raw: text.slice(start, end), embed: false,
	}));
	const fields = [...wiki, ...at].sort((a, b) => a.start - b.start);
	let title = text.trimEnd();
	for (let i = fields.length - 1; i >= 0; i--) {
		const field = fields[i]!;
		if (field.embed || field.end !== title.length) break;
		title = title.slice(0, field.start).trimEnd();
	}
	return { fields, title, masked };
}

/** 行尾的普通双链和排期由写回保留，嵌入留在正文中。 */
export function taskTitle(text: string, editing = false): string {
	if (editing) return editFields(text).title;
	let title = text.trimEnd();
	const links = wikiLinks(title);
	for (let i = links.length - 1; i >= 0; i--) {
		const link = links[i]!;
		if (link.embed || linkDate(link.target)) continue;
		if (link.end === title.length) title = title.slice(0, link.start).trimEnd();
		else title = joinInline(joinInline(title.slice(0, link.start), linkName(link.target, link.alias)), title.slice(link.end));
	}
	return title;
}

/** 写回只需原行和字段位置，不构造去掉所有日期后的显示文字。 */
function taskSource(line: string, isDaily = false) {
	const plain = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
	const m = TASK_RE.exec(line) ?? (plain && calendarFields(plain[3]!).allDay ? [line, plain[1], plain[2], ' ', plain[3]] : null);
	if (!m) return null;
	const [, indent = '', bullet = '-', status = ' ', rawBody = ''] = m;
	const body = rawBody;
	const fields = taskFields(body, isDaily);
	return { indent, bullet, status, body, fields, ...splitBody(body, fields.text) };
}

export function parseTaskLine(line: string, isDaily = false): ParsedTask | null {
	const source = taskSource(line, isDaily);
	if (!source) return null;
	const { indent, bullet, status, body, fields, description, tail } = source;
	const { project, links, dates, due, text, fromMinutes } = fields;
	const pick = (mark: string) => DATE_FIELD(mark).exec(text)?.[1];
	const timeM = TIME_RE.exec(description);
	const calendar = calendarFields(body);
	const title = dates.reduceRight((text, field) => field.end <= description.length ? withoutDue(text, field) : text, description);
	let shown = calendarFields(timeM ? title.slice(timeM[0].length) : title).clean;
	// 描述末尾的链接就是项目，右边灰字已经显示，正文里去掉
	shown = taskTitle(shown);
	// 排期、重复等字段之后的引用也要显示，来源和注释里的链接已由扫描器排除。
	for (const d of fields.mentions) {
		if (d.start >= description.length) shown += ' ' + body.slice(d.start, d.end);
	}
	// IPv6 地址里的 :: 不是 Dataview 字段。
	if (shown.includes('::')) {
		for (const field of [...fieldText(shown).matchAll(INLINE_FIELD_RE)].reverse()) {
			shown = shown.slice(0, field.index) + shown.slice(field.index + field[0].length);
		}
	}
	return {
		indent, bullet, status, body, description, tail,
		time: calendar.allDay ? undefined : calendar.start ?? timeM?.[1],
		end: calendar.allDay ? undefined : calendar.end ?? timeM?.[2],
		eventDate: calendar.date,
		eventEndDate: calendar.allDay ? calendar.endDate : undefined,
		due: due?.date,
		...(due?.kind === 'wiki' ? { dueFromLink: true } : {}),
		done: pick('✅'),
		cancelled: pick('❌'),
		repeat: repeatField(body, fields)?.rule,
		project,
		links,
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
	const c = main.includes('<!--') && TRAILING_COMMENT_RE.exec(fieldText(main));
	if (c) { end = main.slice(c.index); main = main.slice(0, c.index); }
	const b = BLOCK_ID_RE.exec(main);
	if (b) { end = b[0] + end; main = main.slice(0, b.index); }
	main = main.replace(/\s+$/, '');
	return `${main}${main ? ' ' : ''}${field}${end}`;
}

export function removeField(body: string, mark: string): string {
	if (!body.includes(mark)) return body;
	const field = DATE_FIELD(mark).exec(fieldText(body));
	return field ? joinInline(body.slice(0, field.index), body.slice(field.index + field[0].length)) : body;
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

/** 原位替换日期，保留双链路径、别名和其它字段；没有显式日期才追加 📅。 */
export function setDue(line: string, date: string, isDaily = false): string | null {
	const p = taskSource(line, isDaily);
	if (!p) return null;
	const field = p.fields.due;
	const body = field ? p.body.slice(0, field.dateStart) + date + p.body.slice(field.dateStart + field.date.length)
		: appendField(p.body, `📅 ${date}`);
	return rebuild(p, p.status, body);
}

/** 改描述：只换描述那一段，后面的日期、链接、来源原样保留 */
export function setDescription(line: string, description: string): string | null {
	const p = taskSource(line);
	return p && replaceDescription(p, description);
}

function replaceDescription(p: NonNullable<ReturnType<typeof taskSource>>, description: string): string {
	const input = description.replace(/[\r\n]+/g, ' ').trim();
	const fields = calendarFields(p.description).fields.filter((f) => !input.includes(f));
	const d = [input, ...fields].filter(Boolean).join(' ');
	// 保留描述与行尾字段原来的间隔，只在给空描述补字时加分隔。
	const tail = !p.description && d && p.tail && !/^\s/.test(p.tail) ? ' ' + p.tail : p.tail;
	return rebuild(p, p.status, (d + tail).replace(/^\s+/, ''));
}

function repeatEnd(text: string, from: number): number {
	const rest = text.slice(from);
	const id = /\s\^[A-Za-z0-9-]+(?=\s|$)/.exec(rest);
	return from + Math.min(splitBody(rest, rest).description.length, id?.index ?? rest.length);
}

/** 🔁 的规则止于下一个字段、行尾注释或块 ID，未知规则也原样读写。 */
function repeatField(body: string, { allDates, text } = taskFields(body)): { start: number; end: number; rule: string } | null {
	const start = text.indexOf('🔁');
	if (start < 0) return null;
	const from = start + '🔁'.length;
	const next = allDates.find((d) => d.start >= from);
	const end = Math.min(repeatEnd(text, from), next?.start ?? body.length);
	return { start, end, rule: body.slice(from, end).replace(/^\uFE0F/, '').trim() };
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

/** 别名里的日期作为纯文本留下，例如 @2026-12-26 只保留 2026-12-26。 */
function plainDates(text: string): string {
	return taskFields(text).dates.reduceRight((s, d) => withoutDue(s, { ...d, alias: d.date }), text);
}

function clearedAlias(alias: string): string {
	const value = plainDates(alias);
	// 别名自身带有 🔁 等字段时，保持字面含义，不让它覆盖原规则。
	const text = fieldText(value);
	if (!FIELD_MARKS.some((mark) => text.includes(mark)) && !/(?:^|\s)\^[A-Za-z0-9-]+$/.test(text)) return value;
	let fence = '`';
	while (value.includes(fence)) fence += '`';
	const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : '';
	return fence + pad + value + pad + fence;
}

/** 只移除原文中定位的日期区间，沿用原有的 Markdown 分隔和重复规则保护。 */
function clearDueFields(body: string, fields: ReturnType<typeof taskFields>): string {
	// 📅 后面也可能写的是日期双链。一起去掉紧挨的日期标记，避免别名变成新排期。
	const dates = fields.dates.map((field) => {
		const prefix = /(?:📅\uFE0F?\s*)+$/.exec(fields.text.slice(0, field.start));
		return prefix ? { ...field, start: prefix.index } : field;
	});
	const clear = (from: number, to: number) => {
		let part = body.slice(from, to);
		for (let i = dates.length - 1; i >= 0; i--) {
			const { start, end, alias } = dates[i]!;
			if (start >= from && end <= to) {
				part = withoutDue(part, { start: start - from, end: end - from, alias: alias && clearedAlias(alias) });
			}
		}
		return part;
	};
	const repeat = repeatField(body, fields);
	if (repeat) {
		// 在原文上遮住日期，找出下一个保留字段。中间的正文和别名移到规则前。
		const masked = dates.reduceRight((s, d) => s.slice(0, d.start) + mask(s.slice(d.start, d.end)) + s.slice(d.end), fields.text);
		const end = repeatEnd(masked, repeat.end);
		const extra = clear(repeat.end, end).trim();
		if (extra) {
			const raw = body.slice(repeat.start, repeat.end).trimEnd();
			const before = clear(0, repeat.start).trimEnd();
			return [before, extra, raw].filter(Boolean).join(' ') + clear(end, body.length).trimEnd();
		}
	}
	return clear(0, body.length).trimEnd();
}

export function removeDue(line: string, isDaily = false): string | null {
	const p = taskSource(line, isDaily);
	if (!p) return null;
	if (!p.fields.due) return line;
	const body = clearDueFields(p.body, p.fields);
	// 只复核结果，绝不在拼接后的文字上继续删改。
	return taskFields(body, isDaily).due ? null : rebuild(p, p.status, body);
}

export function nextInstanceLine(line: string, nextDue?: string, isDaily = false): string | null {
	// 去掉标识前按原行定位日期，避免把原先的引用误认成句尾排期。
	const source = line.replace(/^\uFEFF/, '');
	const dated = nextDue ? setDue(source, nextDue, isDaily) : source;
	const open = dated === null ? null : markOpen(dated);
	const p = open === null ? null : taskSource(open, isDaily);
	if (!p) return null;
	let body = p.body.replace(FOCUS_ID, '');
	const ids = fieldText(body).matchAll(/\s*(?:\^[A-Za-z0-9-]+(?=\s|$)|🆔\uFE0F?\s*\S+)/g);
	for (const id of [...ids].reverse()) {
		if (!id[0].includes('\0')) body = joinInline(body.slice(0, id.index), body.slice(id.index + id[0].length));
	}
	return rebuild(p, ' ', body.trimEnd());
}

/** 只在完整码点之间切分，避免把两个标点共有的高或低代理项留在改动之外。 */
function commonLength(a: string, b: string, fromEnd: boolean) {
	const length = Math.min(a.length, b.length);
	let matched = 0;
	while (matched < length) {
		const c = fromEnd ? pointBefore(a, a.length - matched) : pointAt(a, matched);
		if (c !== (fromEnd ? pointBefore(b, b.length - matched) : pointAt(b, matched))) break;
		matched += c.length;
	}
	return matched;
}

/** 比较紧邻日期的正文，标题结尾的重合部分只算一次。 */
function sharedContext(a: string, b: string, side: 'left' | 'right' | 'end'): number {
	const left = side === 'left' ? 0 : commonLength(a, b, false);
	const right = side === 'right' ? 0 : commonLength(a, b, true);
	return Math.min(a.length, b.length, left + right);
}

/** 只取未遮住的 @ 日期。上下文止于相邻候选，且每侧最多看 32 个字符。 */
function dateTokens(text: string, scheduled: Set<number>) {
	const pattern = /(?:\b(\w+))?(@\d{4}-\d{2}-\d{2}(?!\d))/g;
	const tokens: { start: number; end: number; raw: string; prefix: string; due: boolean }[] = [];
	for (const match of text.matchAll(pattern)) {
		const prefix = match[1] ?? '', raw = match[2]!;
		const start = match.index + prefix.length;
		const due = scheduled.has(start);
		// 转义的 @ 等字面文字既不是排期，也不能靠分隔英文前缀恢复。
		if (due || /[\w@]/.test(pointBefore(text, start))) tokens.push({ start, end: start + raw.length, raw, prefix, due });
	}
	return tokens.map((token, index) => {
		const { start, end } = token, prev = tokens[index - 1], next = tokens[index + 1];
		let from = Math.max(prev?.end ?? 0, start - 32), to = Math.min(next?.start ?? text.length, end + 32);
		if (splitsPair(text, from)) from++;
		if (splitsPair(text, to)) to--;
		const left = text.slice(from, start).trimEnd();
		const right = text.slice(end, to).trimStart();
		const word = token.due && left ? /\S+$/.exec(left)?.[0] ?? '' : '';
		return { ...token, index, prev, next, left, right, word, numbered: /\d/.test(token.prefix) };
	});
}

type DateToken = ReturnType<typeof dateTokens>[number];

/** 同日候选有多余项时，优先保留排期串和原编号，再比较相邻正文及标题末尾。 */
function matchScore(old: DateToken, next: DateToken) {
	// 合法排期先在整行内按前导词和日期定位。前导词相同也能认出原位改期。
	if (next.due) {
		const sameWord = old.word && old.word === next.word;
		return (sameWord ? 128 : 0) + (old.raw === next.raw ? 64 : 0)
			+ Number(old.prev?.raw === next.prev?.raw) + Number(old.next?.raw === next.next?.raw)
			+ sharedContext(old.left, next.left, 'left') + sharedContext(old.right, next.right, 'right');
	}
	const following = old.due && old.next?.due && old.next.raw === next.next?.raw;
	const preceding = old.due && old.prev?.due && old.prev.raw === next.prev?.raw;
	const joined = (following && next.end === next.next?.start) || (preceding && next.prev?.end === next.start);
	const atEnd = !old.next && !next.next;
	const context = sharedContext(old.left, next.left, 'left')
		+ sharedContext(old.right, next.right, atEnd ? 'end' : 'right');
	// 相邻排期都改成英文且多出候选时，带数字的词更可能是新编号。尾部只用于同分取舍。
	const numbered = old.due && (old.prev?.due || old.next?.due) && !next.due
		&& !next.prev?.due && !next.next?.due && next.numbered;
	return (joined ? 128 : 0) + (!old.due && old.prefix === next.prefix ? 64 : 0)
		+ context + Number(atEnd) - (numbered ? 6 : 0);
}

/** 短序列全部配对，长序列只能跳过多出的项。恢复空格时，原排期一项也不能跳过。 */
function pairDates(original: DateToken[], candidates: DateToken[], phase: 'valid' | 'glued',
	pair: (old: DateToken, next: DateToken) => void) {
	const added = original.length <= candidates.length;
	const short = added ? original : candidates, long = added ? candidates : original;
	const extra = long.length - short.length;
	if (!extra) {
		for (let i = 0; i < short.length; i++) pair(original[i]!, candidates[i]!);
		return;
	}
	if (!short.length) return;
	const preserveDues = phase === 'glued' && !added;
	const required = (j: number) => preserveDues && long[j]!.due;
	const score = (i: number, j: number) => added ? matchScore(short[i]!, long[j]!) : matchScore(long[j]!, short[i]!);
	const take = (i: number, j: number) => added ? pair(short[i]!, long[j]!) : pair(long[j]!, short[i]!);
	// 只计算可能配对的窄带。增删一项时，即使有几千个同日编号也只需两列。
	const width = extra + 1;
	if (short.length * width > 65536) {
		// 极宽窗口从两端按同一得分收缩。相等时优先保留结尾，并为所有剩余排期留足位置。
		let remaining = preserveDues ? original.filter((d) => d.due).length : 0;
		let a = 0, b = short.length - 1, left = 0, right = long.length - 1;
		while (a <= b) {
			const head = score(a, left), tail = score(b, right);
			if (right - left > b - a) {
				const full = b - a + 1 === remaining;
				if (!required(left) && (full || head < score(a, left + 1))) { left++; continue; }
				if (!required(right) && (full || tail < score(b, right - 1))) { right--; continue; }
			}
			const fromEnd = tail >= head;
			const j = fromEnd ? right-- : left++;
			if (required(j)) remaining--;
			take(fromEnd ? b-- : a++, j);
		}
		return;
	}
	// best[k] 是多跳过 k 项时的最高得分。记录每格是否配对，以便逆序取回原位置。
	const best = new Float64Array(width);
	const paired = new Uint8Array(short.length * width);
	for (let k = 1; k < width; k++) best[k] = required(k - 1) ? -Infinity : best[k - 1]!;
	for (let i = 0; i < short.length; i++) {
		for (let k = 0; k < width; k++) {
			const j = i + k;
			const match = best[k]! + score(i, j);
			const skip = k && !required(j) ? best[k - 1]! : -Infinity;
			if (match >= skip) paired[i * width + k] = 1;
			best[k] = Math.max(match, skip);
		}
	}
	let k = extra;
	for (let i = short.length - 1; i >= 0; i--) {
		while (k && !paired[i * width + k]) k--;
		take(i, i + k);
	}
}

interface TitleEdit { prefix: number; suffix: number; title: string; input: string }

function titleEdit(title: string, input: string): TitleEdit {
	const prefix = commonLength(title, input, false), suffix = commonLength(title, input, true);
	return { prefix, suffix, title, input };
}

/** 只跨过真排期之间的空白和标点。返回排期串之后的下标，首尾分隔符不算在串内。 */
function dueRunEnd(tokens: DateToken[], first: number, limit: number, title: string) {
	let end = first;
	while (end < limit && tokens[end]!.due) {
		if (end > first && /[^\s\p{P}]/u.test(title.slice(tokens[end - 1]!.end, tokens[end]!.start))) break;
		end++;
	}
	return end;
}

/** 单段删除的起点只能在 [新长度 - 公共后缀, 公共前缀] 内。编号也参与判重。 */
function deletionOrigins(original: DateToken[], { prefix, suffix, title, input }: TitleEdit) {
	const delta = title.length - input.length;
	const lower = input.length - suffix;
	if (delta <= 0 || lower > prefix || !original.length) return;
	// 首尾随起点一起向右移动。仅当跨度完全吻合时检查一次串内的分隔。
	let cut: number | undefined;
	let last = 0;
	for (const token of original) {
		if (token.start > prefix) break;
		if (token.start < lower) continue;
		const end = token.start + delta;
		while (last < original.length && original[last]!.end < end) last++;
		if (original[last]?.end !== end) continue;
		if (cut !== undefined || dueRunEnd(original, token.index, last + 1, title) !== last + 1) return;
		cut = token.start;
	}
	if (cut === undefined) return;
	return Array.from({ length: input.length }, (_, i) => i < cut ? i : i + delta);
}

/** 两个存活日期之间最多改一个词或替换一处分隔。undefined 表示原文未变，false 表示无法这样对齐。 */
type SegmentEdit = { start: number; end: number; shift: number; span: number } | undefined | false;

function segmentEdit(before: string, after: string, offset: number, protectedEnd: number): SegmentEdit {
	if (before === after) return;
	const { prefix, suffix } = titleEdit(before, after);
	const kept = Math.min(suffix, Math.min(before.length, after.length) - prefix);
	if (kept < protectedEnd) return false;
	const removed = before.slice(prefix, before.length - kept), added = after.slice(prefix, after.length - kept);
	// 改词不能跨过分隔。改分隔时两边都必须非空，不能把删词、增词或日期变化解释为改标点。
	if (/[\s\p{P}]/u.test(removed) || /[\s\p{P}]/u.test(added)) {
		if (!/^[\s\p{P}]+$/u.test(removed) || !/^[\s\p{P}]+$/u.test(added)) return false;
	}
	return {
		start: offset + prefix, end: offset + after.length - kept, shift: before.length - after.length,
		span: Math.max(before.length, after.length) - prefix - kept,
	};
}

function combineEdits(a: SegmentEdit, b: SegmentEdit): SegmentEdit {
	return a === undefined ? b : b === undefined ? a : false;
}

/** 切除一串排期，另改一个词或一处分隔。以存活日期分段，所有切口共用左右的比对结果。 */
function editedDeletionOrigins(original: DateToken[], candidates: DateToken[], { title, input, prefix, suffix }: TitleEdit) {
	const n = candidates.length, removed = original.length - n;
	if (removed <= 0 || prefix + suffix >= input.length) return;
	// 首个日期之前和末个日期之后都改过，已不止一处。
	if (prefix < original[0]!.start && suffix < title.length - original.at(-1)!.end) return;
	const gap = (i: number) => title.slice(original[i - 1]?.end ?? 0, original[i]?.start);
	const start = (i: number) => candidates[i - 1]?.end ?? 0;
	const text = (i: number) => input.slice(start(i), candidates[i]?.start);
	const compare = (i: number, j: number, before = gap(j)) =>
		segmentEdit(before, text(i), start(i), Math.max(original[j]?.prefix.length ?? 0, candidates[i]?.prefix.length ?? 0));
	// 切口 i 左边的日期按原序核对，右边的日期在原文中要跳过 removed 项。
	const right: SegmentEdit[] = [];
	let earliest = n;
	while (earliest > 0) {
		const i = earliest - 1;
		if (original[i + removed]!.raw !== candidates[i]!.raw) break;
		const suffixEdit = combineEdits(right[i + 1], compare(i + 1, i + 1 + removed));
		if (suffixEdit === false) break;
		right[i] = suffixEdit;
		earliest = i;
	}
	let left: SegmentEdit, change: SegmentEdit, cut = -1, length = 0, runEnd = 0;
	let nextCode = 0, competition = Infinity;
	for (let i = 0; i <= n; i++) {
		if (i) {
			if (original[i - 1]!.raw !== candidates[i - 1]!.raw) break;
			left = combineEdits(left, compare(i - 1, i - 1));
			if (left === false) break;
		}
		if (i < earliest) continue;
		const outside = combineEdits(left, right[i]);
		if (outside === false) continue;
		const end = i + removed;
		if (runEnd <= i) runEnd = dueRunEnd(original, i, original.length, title);
		if (runEnd < end) {
			nextCode = Math.max(nextCode, i);
			while (nextCode < end && original[nextCode]!.due) nextCode++;
			if (nextCode === end) continue;
			// 竞争切口在纯排期串的左侧或右侧，接缝处原本只保留其中一边。
			// 外侧完全吻合时，连同间隔删到该侧就能沿用原方案的改词，跨度不会更大。
			if (!outside) return;
			// 改字已用在外侧，接缝只能由左边的前缀和右边的后缀直接拼出。
			const target = text(i);
			if (sharedContext(gap(i), target, 'right') + sharedContext(gap(end), target, 'left') >= target.length) {
				competition = Math.min(competition, outside.span);
			}
			continue;
		}
		const diff = combineEdits(outside, compare(i, end, gap(i) + gap(end)));
		if (!diff) continue;
		if (cut >= 0) return;
		cut = original[i]!.start;
		length = original[end - 1]!.end - cut;
		change = diff;
	}
	if (!change || competition <= change.span) return;
	const { start: from, end: to, shift } = change;
	return Array.from({ length: input.length }, (_, i) => {
		if (i >= from && i < to) return -1;
		const j = i < from ? i : i + shift;
		return j < cut ? j : j + length;
	});
}

/** 合法排期之间，只恢复本段本日缺失的分隔。 */
function alignDay(window: DateToken[], glued: DateToken[], splits: Set<number>,
	{ prefix, suffix, title, input }: TitleEdit) {
	const needed = window.filter((d) => d.due).length;
	if (!needed) return;
	if (needed >= glued.length) {
		for (const d of glued) splits.add(d.start);
		return;
	}
	// 只锁定严格落在未改动正文内的完整编号。余下候选必须足够承接所有缺失的排期。
	// 少了几个编号，编辑缝两侧就各有几个位置可能重合，留给上下文判断。
	const overlap = Math.max(0, window.length - glued.length);
	let first = 0, m = window.length, n = glued.length;
	while (first < m && n - first > needed) {
		const old = window[first]!, next = glued[first]!;
		if (old.due || old.end >= prefix || old.start !== next.start || /[\w@]/.test(pointAt(title, old.end))) break;
		first++;
	}
	first = Math.max(0, first - overlap);
	while (m > first && n - first > needed) {
		const old = window[m - 1]!, next = glued[n - 1]!;
		if (old.due || old.start - old.prefix.length <= title.length - suffix
			|| next.start - next.prefix.length <= input.length - suffix || title.length - old.end !== input.length - next.end) break;
		m--;
		n--;
	}
	const unlocked = Math.min(overlap, glued.length - n);
	m += unlocked;
	n += unlocked;
	pairDates(window.slice(first, m), glued.slice(first, n), 'glued', (old, next) => {
		if (old.due) splits.add(next.start);
	});
}

/** 在两边都只出现一次的「前导词 + 日期」先固定，避免一边删排期、另一边又加排期时错位。 */
function uniqueDues(dues: DateToken[]) {
	const unique = new Map<string, number>();
	for (const [i, due] of dues.entries()) {
		const key = due.word + due.raw;
		unique.set(key, unique.has(key) ? -1 : i);
	}
	return unique;
}

function dateAnchors(dues: DateToken[], valid: DateToken[]) {
	const anchors = new Map<DateToken, DateToken>();
	const oldByKey = uniqueDues(dues);
	const add = (old: DateToken, next: DateToken) => anchors.set(old, next);
	let left = 0, right = 0;
	for (const [key, next] of uniqueDues(valid)) {
		const old = oldByKey.get(key);
		if (old === undefined || old < left || next < right) continue;
		pairDates(dues.slice(left, old), valid.slice(right, next), 'valid', add);
		add(dues[old]!, valid[next]!);
		left = old + 1;
		right = next + 1;
	}
	pairDates(dues.slice(left), valid.slice(right), 'valid', add);
	return anchors;
}

/** 间隔必须整词对齐。「整理完」不能当作「整理」，「初稿」和「交稿」也不能只对齐「稿」。 */
function startsWithGap(text: string, gap: string, offset = 0) {
	const end = offset + gap.length;
	return text.startsWith(gap, offset)
		&& (text.length === end || /[\s\p{P}]/u.test(pointAt(text, end)) || /[\s\p{P}]$/u.test(gap));
}

/** 删去排期后两侧原文直接相接。所有同日候选共用原后文的匹配结果。 */
function deletionMatcher(gap: string, after: string) {
	if (!gap) return () => false;
	const firstWord = () => /^[\s\p{P}]*[^\s\p{P}]+/u.exec(after)?.[0] ?? '';
	if (!startsWithGap(after, gap)) {
		// 右侧可以紧贴左词，例如「交稿」接「前复核」。
		let lead: string | undefined;
		return (remaining: string) => {
			if (!remaining.startsWith(gap)) return false;
			const right = remaining.slice(gap.length);
			if (right === after) return true;
			lead ??= firstWord();
			return !!lead && startsWithGap(right, lead);
		};
	}
	// 两份相接时没有词界（如「交稿交稿」），只能凭完整原文确认，不能按份数判断。
	if (!/^[\s\p{P}]|[\s\p{P}]$/u.test(gap)) {
		const joined = gap + after;
		return (remaining: string) => remaining === joined;
	}
	const runEnd = (text: string) => {
		let end = gap.length;
		while (startsWithGap(text, gap, end)) end += gap.length;
		return end;
	};
	const words = (text: string) => text.match(/[^\s\p{P}]+/gu)?.length ?? 0;
	let afterEnd: number | undefined, afterWords: number | undefined, lead: string | undefined;
	return (remaining: string) => {
		// 首份都不完整的候选不触发后文扫描。
		if (!startsWithGap(remaining, gap)) return false;
		const right = remaining.slice(gap.length);
		if (right === after) return true;
		// 扣除相同份数的完整间隔。「交稿 送审」改成「交稿，送审」时，尾段仍多一个完整的「交稿」。
		afterEnd ??= runEnd(after);
		const end = runEnd(remaining);
		if (end < afterEnd) return false;
		if (end === afterEnd) {
			if (lead === undefined) {
				lead = firstWord();
				if (lead && startsWithGap(after, lead, afterEnd)) lead = '';
			}
			if (!lead || !startsWithGap(remaining, lead, end)) return false;
		}
		// 同词虽多一份，正文却少了一个词，仍可能是删左后把后词改成了前词。
		afterWords ??= words(after);
		return words(right) >= afterWords;
	};
}

function sameDate(a: DateToken, b: DateToken) {
	return a.raw === b.raw && a.due === b.due && (a.due || a.prefix === b.prefix);
}

/** 改了前文并删去排期串。只有整段后文未动，且每个留下的日期连同编号都能原位核对，才跳过补分隔。 */
function changedBeforeDeletion(original: DateToken[], candidates: DateToken[], { title, input, prefix, suffix }: TitleEdit) {
	const right = input.length - suffix;
	if (prefix >= right || prefix >= title.length - suffix) return false;
	const end = original.findIndex((d) => d.end === title.length - suffix) + 1;
	const removed = original.length - candidates.length;
	const first = end - removed;
	if (first < 0 || original[first]!.start < prefix || dueRunEnd(original, first, end, title) !== end) return false;
	// 改字和删除之间也可能隔着一个保留的排期，从删除位置向左核对这段原文。
	const left = original[first]!.start;
	const between = sharedContext(title.slice(prefix, left), input.slice(prefix, right), 'left');
	return candidates.every((d, j) => {
		const old = original[j < first ? j : j + removed]!;
		if (!sameDate(old, d)) return false;
		const start = d.start - d.prefix.length;
		if (j >= first) return start >= right && title.length - old.end === input.length - d.end;
		if (d.end <= prefix) return old.start === d.start;
		return start >= right - between && left - old.end === right - d.end;
	});
}

/** 先按日期原序定位唯一少掉的一串。后词可能改成前词，不能先用这个词把下一排期配到上一处。 */
function alignDeletion(original: DateToken[], candidates: DateToken[], edit: TitleEdit) {
	const removed = original.length - candidates.length;
	if (removed <= 0) return;
	if (changedBeforeDeletion(original, candidates, edit)) return new Set<number>();
	const { title, input, prefix, suffix } = edit;
	const right = input.length - suffix;
	// 前段排期和它后面的间隔都还在，不能从右边拿同日排期替换它。行首改字时从上一日期后核对。
	let anchor = -1;
	for (let j = 0; j < candidates.length; j++) {
		const old = original[j]!, next = candidates[j]!;
		// 公共前后缀重叠时，重复段里的日期可能来自右侧，不能锁在左侧。
		if (next.end > right || !sameDate(old, next)) break;
		if (!old.due || !old.next || old.next.start === old.end) continue;
		if (old.start === next.start && old.next.start <= prefix) anchor = j;
		else if (old.prev && next.prev && input.startsWith(title.slice(old.prev.end, old.next.start), next.prev.end)) anchor = j;
	}
	let i = candidates.length - 1;
	while (i > anchor && sameDate(original[i + removed]!, candidates[i]!)) i--;
	if (i < 0 || candidates[i]!.due) return;
	for (let j = 0; j <= i; j++) if (!sameDate(original[j]!, candidates[j]!)) return;
	const code = original[i]!, kept = candidates[i]!, due = original[i + 1]!, last = original[i + removed]!;
	if (due.raw !== code.raw || dueRunEnd(original, i + 1, last.index + 1, title) !== last.index + 1) return;
	const gap = title.slice(code.end, due.start);
	const after = title.slice(last.end, last.next?.start);
	const remaining = input.slice(kept.end, kept.next?.start);
	const keepsBothSides = deletionMatcher(gap, after);
	if (keepsBothSides(remaining)) return new Set<number>();
	if (!gap.trim()) return;
	// 保留了编号后的完整间隔，且排期后不是同词，才能排除删左。歧义时优先保留真排期。
	if (startsWithGap(remaining, gap)) {
		return startsWithGap(after, gap) ? new Set([kept.start]) : new Set<number>();
	}
	const word = /^\s*[^\s\p{P}]+/u.exec(after)?.[0];
	return word && startsWithGap(remaining, word) ? new Set([kept.start]) : undefined;
}

/** 多处增删或改期时，在下一排期之前局部核对保留的编号和正文。 */
function keptPrefix(original: DateToken[], first: number, candidates: DateToken[], { prefix, title, input }: TitleEdit) {
	const due = original[first]!, code = due.prev;
	if (!code || code.due) return;
	const gap = title.slice(code.end, due.start);
	if (!gap) return;
	const hasWord = !!gap.trim();
	const last = dueRunEnd(original, first, original.length, title) - 1;
	const after = title.slice(original[last]!.end, original[last]!.next?.start);
	const keepsBothSides = deletionMatcher(gap, after);
	for (const [i, d] of candidates.entries()) {
		if (d.due || d.raw !== code.raw || d.prefix !== code.prefix) continue;
		if (prefix >= due.start && d.start !== code.start) continue;
		const remaining = input.slice(d.end, d.next?.start);
		if (original.length > candidates.length && keepsBothSides(remaining)) {
			return { oldEnd: last + 1, newEnd: i + 1 };
		}
		if (hasWord && startsWithGap(remaining, gap)) return { oldEnd: first + 1, newEnd: i + 1 };
	}
	return undefined;
}

/** 段首只删一串排期时，右侧原编号不能用来补足缺少的同日排期。 */
function keptRightCode(original: DateToken[], candidates: DateToken[], { title, input }: TitleEdit) {
	const removed = original.length - candidates.length;
	const first = original[0], code = original[removed], kept = candidates[0];
	if (removed <= 0 || !first?.due || !code || code.due || !kept || kept.due
		|| code.raw !== kept.raw || code.prefix !== kept.prefix) return false;
	if (dueRunEnd(original, 0, removed, title) !== removed) return false;
	const before = title.slice(first.prev?.end ?? 0, first.start);
	const after = title.slice(original[removed - 1]!.end, code.start);
	const remaining = input.slice(kept.prev?.end ?? 0, kept.start);
	if (remaining === before + after) return true;
	// 同时改字时，至少一侧的原文完整保留，编号前的分隔也必须还在。
	const { prefix, suffix } = titleEdit(before + after, remaining);
	return suffix > code.prefix.length && (prefix >= before.length || suffix >= after.length);
}

function alignSegment(original: DateToken[], candidates: DateToken[], splits: Set<number>, edit: TitleEdit) {
	if (keptRightCode(original, candidates, edit)) {
		original = original.slice(original.length - candidates.length + 1);
		candidates = candidates.slice(1);
	}
	const first = original.findIndex((d) => d.due);
	if (!candidates.length || first < 0) return;
	const kept = keptPrefix(original, first, candidates, edit);
	if (kept) {
		if (kept.newEnd === candidates.length) return;
		candidates = candidates.slice(kept.newEnd);
		// 排期串以后的日期和编号仍逐一对应，就不能再向右找编号补足。
		const rest = original.slice(kept.oldEnd);
		const removed = rest.length === candidates.length && rest.every((old, i) =>
			old.raw === candidates[i]!.raw && (old.due || old.prefix === candidates[i]!.prefix));
		original = removed ? rest : original.slice(first);
	}
	const days = new Map<string, { old: DateToken[]; next: DateToken[] }>();
	for (const d of original) {
		const day = days.get(d.raw);
		if (day) day.old.push(d);
		else days.set(d.raw, { old: [d], next: [] });
	}
	for (const d of candidates) if (!d.due) days.get(d.raw)?.next.push(d);
	for (const { old, next } of days.values()) {
		if (next.length) alignDay(old, next, splits, edit);
	}
}

function alignDates(original: DateToken[], candidates: DateToken[], edit: TitleEdit) {
	const { prefix, suffix } = edit;
	const splits = new Set<number>();
	const deletion = alignDeletion(original, candidates, edit);
	if (deletion) return deletion;
	// 所有排期连同尾文一起删掉，只留下公共前缀中的原编号。由 setText 在行尾补回生效日期。
	if (!suffix && candidates.every((d, i) => d.end < prefix && !original[i]?.due && original[i]?.start === d.start)) return splits;
	const valid = candidates.filter((d) => d.due);
	if (!valid.length) {
		alignSegment(original, candidates, splits, edit);
		return splits;
	}
	// 所有日期一起保序配对。两处合法排期之间缺失的分隔，不能从另一段的编号借用。
	const dues = original.filter((d) => d.due);
	const anchors = dateAnchors(dues, valid);
	let left = 0, right = 0;
	for (const old of dues) {
		const next = anchors.get(old);
		if (!next) continue;
		alignSegment(original.slice(left, old.index), candidates.slice(right, next.index), splits, edit);
		left = old.index + 1;
		right = next.index + 1;
	}
	alignSegment(original.slice(left), candidates.slice(right), splits, edit);
	return splits;
}

/** 输入框下标按 UTF-16 计。允许传入裁剪前或裁剪后的映射，错位时退回纯文本匹配。 */
function inputOrigins(text: string, input: string, title: string, origins?: readonly number[]) {
	if (!origins) return;
	if (origins.length !== input.length) {
		if (origins.length !== text.length) return;
		const offset = text.length - text.trimStart().length;
		origins = origins.slice(offset, offset + input.length);
	}
	let last = -1;
	for (let i = 0; i < input.length; i++) {
		const from = origins[i]!;
		if (from === -1) continue;
		if (!Number.isInteger(from) || from <= last || title[from] !== input[i]) return;
		last = from;
	}
	return origins;
}

/** 连续日期在首项恢复后整串生效，按输入原序只在串首插入一次空格。 */
function separateEditedDates(input: string, { fields, title, masked }: ReturnType<typeof editFields>, origins?: readonly number[]): string {
	if (!input.includes('@') || title === input) return input;
	const visible = new Set(fields.filter((f) => f.end <= title.length && f.raw.startsWith('@')).map((f) => f.start));
	if (!visible.size) return input;
	const { text, dates } = scanInline(input);
	const candidates = dateTokens(text, new Set(dates.map((d) => d.start)));
	if (candidates.every((d) => d.due)) return input;
	let splits = new Set<number>();
	if (!origins) {
		const original = dateTokens(masked.slice(0, title.length), visible);
		const edit = titleEdit(title, input);
		origins = deletionOrigins(original, edit);
		origins ??= editedDeletionOrigins(original, candidates, edit);
		if (!origins) splits = alignDates(original, candidates, edit);
	}
	if (origins) {
		// 只分隔逐字保留的原排期。原编号、新输入或改过数字的日期均按输入本身解析。
		for (const { start, end, due } of candidates) {
			const from = origins[start]!;
			if (due || !visible.has(from)) continue;
			let i = start + 1;
			while (i < end && origins[i] === from + i - start) i++;
			if (i === end) splits.add(start);
		}
	}
	let lastEnd = -1, from = 0, result = '';
	for (const { start, end } of candidates) {
		if (!splits.has(start)) continue;
		if (start !== lastEnd) {
			result += input.slice(from, start) + ' ';
			from = start;
		}
		lastEnd = end;
	}
	return result + input.slice(from);
}

/** 可见的日期链接按输入保存。钟点、项目和没进编辑框的字段沿用原文。 */
export function setText(line: string, text: string, origins?: readonly number[], isDaily = false): string | null {
	const p = taskSource(line, isDaily);
	if (!p) return null;
	const clock = TIME_RE.exec(p.description)?.[0] ?? '';
	const description = p.description.slice(clock.length).trimStart();
	const original = editFields(description);
	// 没有标题和显示名时，editableTaskText 会把原描述交给编辑框。
	if (!original.title) {
		const shown = parseTaskLine(line, isDaily)?.display;
		if (!shown || shown === description) original.title = description;
	}
	const trimmed = text.replace(/[\r\n]+/g, ' ').trim();
	const input = separateEditedDates(trimmed, original, inputOrigins(text, trimmed, original.title, origins));
	const edited = scanInline(input);
	const inputDates = scheduledDates(input, edited, isDaily).dates;
	let hidden = description.slice(original.title.length);
	const visibleEnd = p.description.length - hidden.length;
	const offset = p.description.length - description.length;
	const restoreAt = p.fields.due?.kind === 'at' && !inputDates.length
		&& p.fields.dates.every((d) => d.kind === 'at' && d.end <= visibleEnd)
		? p.fields.due.start - offset : -1;
	const kept = new Map<string, number>();
	for (const { raw } of edited.wiki) kept.set(raw, (kept.get(raw) ?? 0) + 1);
	for (const d of inputDates) {
		if (d.kind === 'wiki') continue;
		const raw = input.slice(d.start, d.end);
		kept.set(raw, (kept.get(raw) ?? 0) + 1);
	}
	const dateLinks = new Set(p.fields.allDates.filter((d) => d.kind === 'wiki').map((d) => d.start - offset));
	const missing: string[] = [];
	let last = -1;
	for (const { start, end, raw } of original.fields) {
		if (end > original.title.length) break;
		const count = kept.get(raw) ?? 0;
		if (count) { kept.set(raw, count - 1); continue; }
		if (dateLinks.has(start)) continue;
		if (raw.startsWith('@') && start !== restoreAt) continue;
		if (start === last) missing[missing.length - 1] += raw;
		else missing.push(raw);
		last = end;
	}
	// 扣掉编辑框原有字段后才判断是否新增排期。原引用因删字移到句尾时，仍须补回隐藏日期。
	if (p.fields.due && p.fields.due.start >= visibleEnd && inputDates.some((d) => kept.get(input.slice(d.start, d.end)))) {
		const body = p.fields.dates.reduceRight((s, { start, end }) =>
			start >= visibleEnd ? withoutDue(s, { start, end }) : s, p.body);
		const rest = splitBody(body);
		hidden = rest.description.slice(visibleEnd);
		p.tail = rest.tail;
	}
	const title = [input, ...missing].filter(Boolean).join(' ');
	// 兼容直接传入带原项目链接的完整标题，日期字段不参与这个去重。
	const lastLink = edited.wiki.at(-1);
	if (!origins && hidden && lastLink && !linkDate(lastLink.target)
		&& lastLink.end === title.length && lastLink.raw === hidden.trimStart()) return replaceDescription(p, clock + title);
	const gap = hidden.startsWith('@') && /[\w@]$/.test(title) ? ' ' : '';
	return replaceDescription(p, clock + joinInline(title, gap + hidden));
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

/** 改钟点：描述开头的 HH:mm（或 HH:mm - HH:mm）换掉、加上或去掉（拖到时间轴某个钟点就在内容前写钟点；拖到「全天」去掉钟点）。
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
