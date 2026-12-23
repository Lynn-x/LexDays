// 一行文字拆成能直接画的 token 树：普通文字、#标签、[[内链]]、[文字](网址)、`代码`，
// 以及 **粗体** / *斜体* / ***粗斜体*** / ~~删除线~~ / ==高亮==（可以嵌套）。
// 只产出纯数据，界面按文本节点画，不经 innerHTML。注释（<!-- --> / %% %%）不显示，\* 这类转义还原成字面字符。
import { splitTags } from './category';

export type InlineToken =
	| { kind: 'text'; text: string }
	| { kind: 'tag'; text: string; tag: string }
	| { kind: 'wikilink'; text: string; target: string }
	| { kind: 'mdlink'; text: string; href: string }
	| { kind: 'code'; text: string }
	| { kind: 'strong'; children: InlineToken[] }
	| { kind: 'em'; children: InlineToken[] }
	| { kind: 'del'; children: InlineToken[] }
	| { kind: 'mark'; children: InlineToken[] };

/** [[目标#小标题]] 没写显示名时显示什么：「笔记 > 小标题」；指向某一段（#^id）只显示笔记名 */
export function wikilinkLabel(target: string): string {
	const [note = '', ...rest] = target.split('#').map((s) => s.trim());
	const subs = rest.filter(Boolean);
	if (subs[0]?.startsWith('^')) return note || subs[0];
	return [note, ...subs].filter(Boolean).join(' > ');
}

// 不参与格式解析的整块：行内代码、注释、转义、[[内链]]、[文字](网址)。顺序即优先级：代码最先。
const ATOM_RE = /(`+)([\s\S]*?[^`])\1(?!`)|<!--[\s\S]*?-->|%%[\s\S]*?%%|\\([!-/:-@[-`{-~])|(!?)\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]|(!?)\[([^[\]\n]*)\]\((https?:\/\/[^\s()]+)\)/g;

/** 一个字符，或一整块已经定好的内容（literal：转义出来的字面字符，不再当标签或格式符号） */
type Unit = { ch: string } | { atom: InlineToken | null; literal?: boolean };

function atomOf(m: RegExpMatchArray): Unit {
	if (m[1]) {
		const raw = m[2]!;
		// 和 CommonMark 一样：两头各有一个空格且不全是空格时去掉一对
		const code = /^ [\s\S]*[^ ][\s\S]* $/.test(raw) ? raw.slice(1, -1) : raw;
		return { atom: { kind: 'code', text: code } };
	}
	if (m[0].startsWith('<!--') || m[0].startsWith('%%')) return { atom: null };
	if (m[3]) return { atom: { kind: 'text', text: m[3] }, literal: true };
	const target = m[5]?.trim();
	if (target) return { atom: { kind: 'wikilink', text: m[6]?.trim() || wikilinkLabel(target) || target, target } };
	if (m[9] && !m[7]) return { atom: { kind: 'mdlink', text: m[8]?.trim() || m[9], href: m[9] } };
	// 图片 ![](…)、空的 [[ ]] 等：整段原样当文字，里面的符号也不当格式
	return { atom: { kind: 'text', text: m[0] }, literal: true };
}

function toUnits(text: string): Unit[] {
	const out: Unit[] = [];
	let last = 0;
	const pushChars = (s: string) => { for (const ch of s) out.push({ ch }); };
	for (const m of text.matchAll(ATOM_RE)) {
		// [[…]] 没认出目标时回退：交给字符逐个处理，免得吞掉后面的真链接
		if (m[0].startsWith('[[') || m[0].startsWith('![[')) {
			if (!m[5]?.trim()) continue;
		}
		pushChars(text.slice(last, m.index));
		out.push(atomOf(m));
		last = m.index + m[0].length;
	}
	pushChars(text.slice(last));
	return out;
}

const DELIMS = '*_~=';
const isSpace = (u: Unit | undefined) => !u || ('ch' in u && /\s/.test(u.ch));
const isWord = (u: Unit | undefined) => !!u && 'ch' in u && /[\p{L}\p{N}]/u.test(u.ch);
const charAt = (units: Unit[], i: number) => { const u = units[i]; return u && 'ch' in u ? u.ch : ''; };

function runLength(units: Unit[], i: number, end: number): number {
	const c = charAt(units, i);
	let j = i;
	while (j < end && charAt(units, j) === c) j++;
	return j - i;
}

/** 这一串符号能不能开一段格式：后面紧跟非空白；_ 不能在单词中间（foo_bar_baz） */
function canOpen(units: Unit[], i: number, n: number, end: number): boolean {
	const c = charAt(units, i);
	if ((c === '~' || c === '=') && n !== 2) return false;
	if (i + n >= end || isSpace(units[i + n])) return false;
	if (c === '_' && isWord(units[i - 1])) return false;
	return true;
}

/** 这一串符号能不能收尾：双符号宽松（容许「一束花。 **」这种末尾多打的空格）；单符号前面要紧挨文字 */
function canClose(units: Unit[], j: number, n: number, start: number, end: number): boolean {
	const c = charAt(units, j);
	if (c === '_' && j + n < end && isWord(units[j + n])) return false;
	if (n === 1 && isSpace(units[j - 1])) return false;
	// 里面不能全是空白
	for (let k = start; k < j; k++) if (!isSpace(units[k])) return true;
	return false;
}

/** 里面有没有一串正好 n 个 c、能开头的符号（「**粗体里的 *斜体***」收尾那三个星号要分给里外两层） */
function hasOpener(units: Unit[], from: number, to: number, c: string, n: number): boolean {
	for (let k = from; k < to;) {
		if (charAt(units, k) !== c) { k++; continue; }
		const len = runLength(units, k, to);
		if (len === n && canOpen(units, k, n, to)) return true;
		k += len;
	}
	return false;
}

/** 找收尾的那串符号，返回收尾符号开始的位置；找不到返回 -1 */
function findClose(units: Unit[], from: number, end: number, c: string, n: number): number {
	for (let j = from; j < end;) {
		if (charAt(units, j) !== c) { j++; continue; }
		const len = runLength(units, j, end);
		if (len === n && canClose(units, j, n, from, end)) return j;
		if ((c === '*' || c === '_') && len > n && len - n <= 2 && hasOpener(units, from, j, c, len - n)
			&& canClose(units, j + len - n, n, from, end)) return j + len - n;
		j += len;
	}
	return -1;
}

function wrap(n: number, c: string, children: InlineToken[]): InlineToken {
	if (c === '~') return { kind: 'del', children };
	if (c === '=') return { kind: 'mark', children };
	if (n === 3) return { kind: 'strong', children: [{ kind: 'em', children }] };
	return { kind: n === 2 ? 'strong' : 'em', children };
}

class Out {
	readonly list: InlineToken[] = [];
	text(s: string) {
		if (!s) return;
		const prev = this.list[this.list.length - 1];
		if (prev?.kind === 'text') prev.text += s;
		else this.list.push({ kind: 'text', text: s });
	}
	/** 原文里的一段字：拆出 #标签。boundary＝这段前面是行首、空白或格式符号，能起一个标签 */
	raw(s: string, boundary: boolean) {
		if (!s) return;
		const lead = boundary ? '' : 'x';
		const segs = splitTags(lead + s);
		if (lead) segs[0]!.text = segs[0]!.text.slice(1);
		for (const seg of segs) {
			if (seg.tag) this.list.push({ kind: 'tag', text: seg.text, tag: seg.tag });
			else this.text(seg.text);
		}
	}
	push(tok: InlineToken) {
		if (tok.kind === 'text') this.text(tok.text);
		else this.list.push(tok);
	}
}

function parse(units: Unit[], start: number, end: number, boundary: boolean): InlineToken[] {
	const out = new Out();
	let buf = '';
	let bufBoundary = boundary;
	const flush = () => { out.raw(buf, bufBoundary); buf = ''; };
	// 某种开头符号从某处往后已经找不到收尾：后面同类开头不再重找（找不到只会更找不到），未闭合符号成串时保持线性
	const dead = new Map<string, number>();
	for (let i = start; i < end;) {
		const u = units[i]!;
		if (!('ch' in u)) {
			flush();
			if (u.atom) out.push(u.atom);
			bufBoundary = false;
			i++;
			continue;
		}
		const c = u.ch;
		if (DELIMS.includes(c)) {
			const len = runLength(units, i, end);
			const n = c === '~' || c === '=' ? len : Math.min(len, 3);
			if (n === len && canOpen(units, i, n, end)) {
				const key = c + n;
				const close = (dead.get(key) ?? Infinity) <= i + n ? -1 : findClose(units, i + n, end, c, n);
				if (close < 0 && !dead.has(key)) dead.set(key, i + n);
				if (close > 0) {
					flush();
					const inner = parse(units, i + n, close, true);
					// 末尾误打的空格不进格式里
					const last = inner[inner.length - 1];
					if (last?.kind === 'text') { last.text = last.text.trimEnd(); if (!last.text) inner.pop(); }
					out.push(wrap(n, c, inner));
					i = close + n;
					// 收尾符号后面紧贴的 #字 不算标签（Obsidian 要求标签前是空白或行首）
					bufBoundary = false;
					continue;
				}
			}
			buf += c.repeat(len);
			i += len;
			continue;
		}
		buf += c;
		i++;
	}
	flush();
	return out.list;
}

export function splitInline(text: string): InlineToken[] {
	const units = toUnits(text);
	return parse(units, 0, units.length, true);
}

/** token 树摊平成纯文字（提示框、截取第一句等不画格式的地方用） */
export function inlinePlain(tokens: readonly InlineToken[]): string {
	return tokens.map((t) => ('children' in t ? inlinePlain(t.children) : t.text)).join('');
}
