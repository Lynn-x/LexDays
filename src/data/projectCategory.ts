import { getFrontMatterInfo, parseYaml, type TFile } from 'obsidian';
import { categoryOf, PROJECT_CATEGORY, tagName, tagsOf, type Category } from '../domain/category';
import { t } from '../i18n';
import { LineChangedError, type Tx } from './writer';

type Properties = Record<string, unknown>;

function checkSnapshot(current: Properties, expected: Properties): void {
	if (current[PROJECT_CATEGORY] !== expected[PROJECT_CATEGORY]
		|| JSON.stringify(current.tags) !== JSON.stringify(expected.tags)) throw new LineChangedError();
}

/** 单枚旧一级标签沿用原位置；列表中的其他成员（包括非字符串）不参与改写。 */
function replaceLegacyTag(raw: unknown, old: string, id: string | null): unknown {
	const matches = (value: unknown): value is string => typeof value === 'string' && tagName(value) === old;
	const replacement = (value: string) => value.trim().startsWith('#') ? '#' + id : id;
	if (Array.isArray(raw)) return raw.flatMap((value: unknown) => {
		if (!matches(value)) return [value];
		return id === null ? [] : [replacement(value)];
	});
	const parts = (raw as string).split(/([,\s]+)/);
	if (id) return parts.map((part) => matches(part) ? replacement(part) : part).join('');
	return parts.filter((part) => part && !/^[,\s]+$/.test(part) && tagName(part) !== old).join(', ');
}

/** 只剪接分类所在的属性；写入前用宿主 YAML 解析器核对改动和相邻属性。 */
function editProperty(content: string, expected: Properties, id: string | null, oldTag?: string): string | null {
	const block = getFrontMatterInfo(content);
	if (!block.exists && /^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(content)) return null;
	const raw = block.frontmatter;
	const eol = content.slice(0, block.exists ? block.from : undefined).includes('\r\n') ? '\r\n' : '\n';
	const fm = (parseYaml(raw) ?? {}) as Properties;
	checkSnapshot(fm, expected);
	const key = oldTag ? 'tags' : PROJECT_CATEGORY;
	const value = oldTag ? replaceLegacyTag(fm.tags, oldTag, id) : id;
	const next = { ...fm };
	if (value === null) delete next[key];
	else next[key] = value;
	const matches = (yaml: string) => {
		try { return JSON.stringify(parseYaml(yaml) ?? {}) === JSON.stringify(next); }
		catch { return false; }
	};
	const splice = (yaml: string) => block.exists ? content.slice(0, block.from) + yaml + content.slice(block.to)
		: `---${eol}${yaml}---${eol}${eol}${content}`;
	const lines = raw.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const keyLine = new RegExp(`^(?:${key}|"${key}"|'${key}')[ \\t]*:`);
	const at = lines.findIndex((line) => keyLine.test(line));
	const start = at < 0 ? lines.length : at;
	let end = start;
	if (at >= 0) {
		end = at + 1;
		for (let i = end; i < lines.length; i++) {
			const line = lines[i]!;
			if (/^\s*(?:#|$)/.test(line)) continue;
			if (!/^(?:[ \t]+\S|-[ \t])/.test(line)) break;
			end = i + 1;
		}
	} else if (fm[key] !== undefined) return null;
	const before = lines.slice(0, start).join('');
	const field = lines.slice(start, end).join('');
	const after = lines.slice(end).join('');
	if (oldTag && id) {
		// 保留旧 tags 的流式 / 块式、引号和注释。只有替换了确切的成员才可能得到 next。
		for (let i = field.indexOf(oldTag); i >= 0; i = field.indexOf(oldTag, i + oldTag.length)) {
			const yaml = before + field.slice(0, i) + id + field.slice(i + oldTag.length) + after;
			if (matches(yaml)) return splice(yaml);
		}
	}
	if (oldTag && id === null && Array.isArray(fm.tags)) {
		// 块式列表清除一项时，保留其他项及其中的注释。单项清空则继续写空列表。
		const kept = lines.slice(start, end).filter((line) => {
			const item = /^[ \t]*-[ \t]+(["']?)#?([\p{L}\p{N}_-]+)\1[ \t]*(?:#.*)?\r?\n?$/u.exec(line);
			return item?.[2] !== oldTag;
		});
		const yaml = before + kept.join('') + after;
		if (matches(yaml)) return splice(yaml);
	}
	const scalar = typeof value === 'string' && value === id && parseYaml(value) === value ? value : JSON.stringify(value);
	const first = lines[start] ?? '';
	const comment = /^(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^"'\r\n])*?([ \t]+#[^\r\n]*)/.exec(first.slice(first.indexOf(':') + 1))?.[1] ?? '';
	const ending = first.endsWith('\r\n') ? '\r\n' : first.endsWith('\n') ? '\n' : eol;
	const replacement = value === null ? '' : `${key}: ${scalar}${comment}${ending}`;
	const yaml = before + replacement + after;
	return matches(yaml) ? splice(yaml) : null;
}

/** 单键写回；已有同名非文本属性时整次操作作废。返回是否实际改动，以便更新项目名录。 */
export async function writeProjectCategory(tx: Tx, file: TFile, expected: Properties, id: string | null, categories: readonly Category[]): Promise<boolean> {
	const saved = expected[PROJECT_CATEGORY];
	if (saved !== undefined && typeof saved !== 'string') throw new Error(t('属性格式不支持'));
	if (saved === undefined) {
		const matches = tagsOf(expected.tags).filter((tag) => categoryOf([tag], categories));
		const old = matches[0];
		if (matches.length === 1 && old && !old.includes('/')) {
			if (old === id) return false;
			await tx.modify(file, (content) => editProperty(content, expected, id, old));
			return true;
		}
	}
	if (saved === (id ?? undefined)) return false;
	await tx.modify(file, (content) => editProperty(content, expected, id));
	return true;
}
