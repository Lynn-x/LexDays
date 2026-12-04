// 一行文字拆成能直接画的小段：普通文字、#标签、[[内链]]、[文字](网址)。
// 只拆不改：行内代码、注释、转义字符、图片和没写完的 [[ 都原样留在文字里。
import { splitTags } from './category';

export type InlineToken =
	| { kind: 'text'; text: string }
	| { kind: 'tag'; text: string; tag: string }
	| { kind: 'wikilink'; text: string; target: string }
	| { kind: 'mdlink'; text: string; href: string };

/** [[目标#小标题]] 没写显示名时显示什么：「笔记 > 小标题」；指向某一段（#^id）只显示笔记名 */
export function wikilinkLabel(target: string): string {
	const [note = '', ...rest] = target.split('#').map((s) => s.trim());
	const subs = rest.filter(Boolean);
	if (subs[0]?.startsWith('^')) return note || subs[0];
	return [note, ...subs].filter(Boolean).join(' > ');
}

// 顺序和 splitTags 一致：行内代码、注释、转义先占位，里面的 [[ ]] 不算链接
const LINK_RE = /(`+)[\s\S]*?\1|<!--[\s\S]*?-->|\\.|(!?)\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]|(!?)\[([^[\]\n]*)\]\((https?:\/\/[^\s()]+)\)/g;

function splitLinks(text: string, out: InlineToken[]): void {
	const pushText = (s: string) => {
		if (!s) return;
		const prev = out[out.length - 1];
		if (prev?.kind === 'text') prev.text += s;
		else out.push({ kind: 'text', text: s });
	};
	let last = 0;
	for (const m of text.matchAll(LINK_RE)) {
		pushText(text.slice(last, m.index));
		last = m.index + m[0].length;
		const target = m[3]?.trim();
		const href = m[7];
		if (target) {
			// ![[嵌入]] 在这里也只当一个链接
			out.push({ kind: 'wikilink', text: m[4]?.trim() || wikilinkLabel(target) || target, target });
		} else if (href && !m[5]) {
			out.push({ kind: 'mdlink', text: m[6]?.trim() || href, href });
		} else {
			pushText(m[0]);
		}
	}
	pushText(text.slice(last));
}

export function splitInline(text: string): InlineToken[] {
	const out: InlineToken[] = [];
	for (const seg of splitTags(text)) {
		if (seg.tag) out.push({ kind: 'tag', text: seg.text, tag: seg.tag });
		else splitLinks(seg.text, out);
	}
	return out;
}
