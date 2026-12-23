import { getFrontMatterInfo, parseYaml } from 'obsidian';
import { noteTagError, noteTagNames, tagName } from '../domain/category';
import { t } from '../i18n';

export class PropertyFormatError extends Error {
	constructor() { super(t('笔记开头的属性格式有误，请检查后重试')); }
}

/** 只读时允许缺属性，不能让一处格式错误挡住正文。 */
export function noteProperties(text: string): Record<string, unknown> {
	try { return propertiesForEdit(text); }
	catch { return {}; }
}

/** 改属性前先核实原文。坏掉的属性区不能当成空白再交给宿主改写。 */
export function propertiesForEdit(text: string): Record<string, unknown> {
	const body = text.replace(/^\uFEFF/, '');
	const block = getFrontMatterInfo(body);
	if (!block.exists && /^---[ \t]*\r?(?:\n|$)/.test(body)) throw new PropertyFormatError();
	if (!block.frontmatter.trim()) return {};
	let value: unknown;
	try { value = parseYaml(block.frontmatter); }
	catch { throw new PropertyFormatError(); }
	if (value === undefined) return {};
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PropertyFormatError();
	return value as Record<string, unknown>;
}

/** 对新文件的初稿合并标签。只拼接标签所在的文本，保留模板的正文、其他属性和换行。 */
export function withNoteTags(content: string, input = ''): string {
	const extra = noteTagNames(input);
	if (!extra.length) return content;
	const invalid = noteTagError(input);
	if (invalid) throw new Error(invalid);
	const fail = () => new Error(t('请检查模板开头的标签后重试'));
	const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
	const text = content.slice(bom.length);
	const open = /^---[ \t]*(\r?\n)/.exec(text);
	const eol = open?.[1] ?? (text.includes('\r\n') ? '\r\n' : '\n');
	if (!open) {
		return bom + ['---', 'tags: ' + JSON.stringify(uniqueTags(extra)), '---', text].join(eol);
	}
	const tail = text.slice(open[0].length);
	const close = /^(?:---|\.\.\.)[ \t]*\r?$/m.exec(tail);
	if (!close) throw fail();
	const yaml = tail.slice(0, close.index);
	try {
		const properties: unknown = parseYaml(yaml) ?? {};
		if (typeof properties !== 'object' || Array.isArray(properties)) throw fail();
		const prev: unknown = (properties as Record<string, unknown>).tags;
		const list = typeof prev === 'string' ? noteTagNames(prev) : prev ?? [];
		if (!Array.isArray(list) || !list.every((tag): tag is string => typeof tag === 'string')) throw fail();
		const tags = uniqueTags([...list.map(tagName).filter(Boolean), ...extra]);
		if (JSON.stringify(prev) === JSON.stringify(tags)) return content;

		const lines: string[] = yaml.match(/[^\n]*\n/g) ?? [];
		const indent = /^[ \t]*(?=[^\s#])/m.exec(yaml)?.[0] ?? '';
		const tagged = /^(?:tags|'tags'|"tags")[ \t]*:(?=\s|$)/;
		const at = lines.findIndex((line) => line.startsWith(indent) && tagged.test(line.slice(indent.length)));
		const field = indent + 'tags: ' + JSON.stringify(tags);
		if (at < 0) {
			lines.push(field + eol);
		} else {
			// 列表可顶格，行内列表也可跨行。相邻属性和它们前面的空行、注释留在原处。
			let end = at + 1;
			while (end < lines.length) {
				const row = lines[end]!.slice(indent.length);
				if (!/^(?:\s|#|-(?:\s|$)|\])/.test(row)) break;
				end++;
			}
			const block = lines.slice(at + 1, end);
			const firstItem = block.find((line) => /^\s*-\s/.test(line));
			const canonicalList = Array.isArray(prev) && prev.every((tag, i) => tags[i] === tag);
			if (firstItem && canonicalList && /:\s*(?:#.*)?$/.test(lines[at]!.trimEnd())) {
				const bullet = /^([ \t]*-[ \t]+)/.exec(firstItem)?.[1] ?? indent + '- ';
				let after = end;
				while (after > at + 1 && /^\s*(?:#|$)/.test(lines[after - 1]!)) after--;
				lines.splice(after, 0, ...tags.slice(prev.length).map((tag) => bullet + JSON.stringify(tag) + eol));
			} else {
				const comments = block.flatMap((line) => {
					if (/^\s*(?:#|$)/.test(line)) return [line];
					const comment = yamlComment(line);
					return comment ? [indent + comment.trimStart() + eol] : [];
				});
				lines.splice(at, end - at, field + yamlComment(lines[at]!) + eol, ...comments);
			}
		}
		const result = lines.join('');
		// 非常规写法（例如被别的属性引用的锚点）不能靠猜。整份初稿核对通过才交给 Vault.create。
		if (JSON.stringify(parseYaml(result)) !== JSON.stringify({ ...properties, tags })) throw fail();
		return bom + open[0] + result + tail.slice(close.index);
	} catch {
		throw fail();
	}
}

/** 跳过引号内的 #，保留标签列表旁的 YAML 注释。 */
function yamlComment(line: string): string {
	for (const match of line.matchAll(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|([ \t]+#[^\r\n]*)/g)) {
		if (match[1]) return match[1];
	}
	return '';
}

function uniqueTags(tags: string[]): string[] {
	const seen = new Set<string>();
	return tags.filter((tag) => {
		const key = tag.toLowerCase();
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}
