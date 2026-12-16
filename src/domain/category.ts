import { cleanHex, colorKey, type ColorKey, type Tone } from './colors';
import { parseTaskLine } from './task';
import { categoryNames, t } from '../i18n';

export const PROJECT_CATEGORY = 'lexdays-category';

export interface Category {
	id: string;
	name: string;
	color: ColorKey;
	/** 自定义色（#rrggbb 小写）；有它就不用色槽 color，色槽仍保留，清掉自定义色就回到色板。 */
	customColor?: string;
}

/** 分类在界面上的颜色：有自定义色用自定义色，否则用色槽；无分类是铅笔灰。 */
export function categoryTone(category: Pick<Category, 'color' | 'customColor'> | null | undefined): Tone {
	return (category?.customColor ? cleanHex(category.customColor) : undefined) ?? category?.color ?? 'gray';
}

export type CategoryIdError = 'digits' | 'duplicate' | 'invalid';

/** 新分类 id 能不能用：Obsidian 标签不能全是数字，只能含文字、数字、下划线、短横线；不区分大小写不能重名。 */
export function categoryIdError(raw: string, existing: readonly Pick<Category, 'id'>[]): CategoryIdError | undefined {
	const id = raw.trim().replace(/^#/, '');
	if (/^\p{N}+$/u.test(id)) return 'digits';
	if (!/^[\p{L}\p{N}_-]+$/u.test(id)) return 'invalid';
	if (existing.some((c) => c.id.toLowerCase() === id.toLowerCase())) return 'duplicate';
	return undefined;
}

export function defaultCategories(lang: 'zh' | 'en'): Category[] {
	const names = categoryNames(lang);
	return names.map((name, i) => ({ id: name, name, color: (['blue', 'green', 'orange'] as const)[i]! }));
}

/** 分类 id 是不可变的一级 Obsidian 标签；显示名可以独立修改。 */
export function cleanCategories(raw: unknown): Category[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	return raw.flatMap((entry: unknown) => {
		if (!entry || typeof entry !== 'object') return [];
		const v = entry as Record<string, unknown>;
		const id = typeof v.id === 'string' ? v.id.trim().replace(/^#/, '') : '';
		const color = colorKey(v.color);
		if (!/^[\p{L}\p{N}_-]+$/u.test(id) || !/[^\d]/u.test(id) || !color || seen.has(id.toLowerCase())) return [];
		seen.add(id.toLowerCase());
		const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : id;
		const customColor = cleanHex(v.customColor);
		return [customColor ? { id, name, color, customColor } : { id, name, color }];
	});
}

export function tagName(tag: string): string {
	return tag.trim().replace(/^#/, '');
}

export function noteTagNames(value: string): string[] {
	return value.split(/[\s,，、]+/u).map(tagName).filter(Boolean);
}

export function noteTagError(value: string): string | undefined {
	const tag = noteTagNames(value).find((name) => /^\p{N}+$/u.test(name)
		|| !/^[\p{L}\p{N}\p{M}\p{S}\u200d_/-]+$/u.test(name));
	return tag ? t('标签「{tag}」无效，可用 #手账 或 #手账/周记', { tag }) : undefined;
}

/** Obsidian 的 tags 属性既可能是列表，也可能是逗号或空格分隔的字符串。 */
export function tagsOf(raw: unknown): string[] {
	return (Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string')
		: typeof raw === 'string' ? raw.split(/[,\s]+/) : []).map(tagName).filter(Boolean);
}

/** 只按标签出现顺序匹配一级 id；没有自己的分类才继承项目，无归属返回 null。 */
export function categoryOf(tags: readonly string[], categories: readonly Category[], projectTags: readonly string[] = []): Category | null {
	for (const list of [tags, projectTags]) {
		for (const tag of list) {
			const id = tagName(tag).split('/')[0]!.toLowerCase();
			const category = categories.find((c) => c.id.toLowerCase() === id);
			if (category) return category;
		}
	}
	return null;
}

/** 显式 ID 从配置移除后保持未分类，恢复同一 ID 即可重新取色。 */
export function projectCategory(project: { categoryId?: string; tags: readonly string[] } | undefined, categories: readonly Category[]): Category | null {
	if (!project) return null;
	const id = project.categoryId?.trim().toLowerCase();
	return id ? categories.find((category) => category.id.toLowerCase() === id) ?? null : categoryOf(project.tags, categories);
}

export interface TextSegment { text: string; tag?: string }

/** 跳过链接、行内代码和转义字符；数字标签不是 Obsidian 标签。 */
export function splitTags(text: string): TextSegment[] {
	const out: TextSegment[] = [];
	const pushText = (s: string) => {
		if (!s) return;
		const prev = out[out.length - 1];
		if (prev && !prev.tag) prev.text += s;
		else out.push({ text: s });
	};
	const re = /(\[\[[^\]]*\]\]|(`+)[\s\S]*?\2|\[[^\]]*\]\([^)]*\)|<!--[\s\S]*?-->|\\.)|((?:^|[\s(（]))(#([\p{L}\p{N}_/-]+))/gu;
	let last = 0;
	for (const m of text.matchAll(re)) {
		const idx = m.index;
		pushText(text.slice(last, idx));
		if (m[1]) pushText(m[1]);
		else {
			pushText(m[3] ?? '');
			const name = m[5]!;
			if (/[^\d/]/u.test(name)) out.push({ text: m[4]!, tag: name });
			else pushText(m[4]!);
		}
		last = idx + m[0].length;
	}
	pushText(text.slice(last));
	return out;
}

export function extractTags(text: string): string[] {
	return splitTags(text).flatMap((seg) => seg.tag ? [seg.tag] : []);
}

export interface DisplayTags { text: string; tags: string[] }

/**
 * 只管显示，不改笔记：把 #标签 从文字里拿出来，交给界面画成小胶囊。
 * 定颜色的那枚分类标签（categoryOf 的规则：按出现顺序第一枚一级 id 是分类的）不再显示，颜色已经说明了；
 * 它带下一级（#工作/周报）时多出的信息还在，照样留作胶囊。其余标签按出现顺序去重。
 * 整句只有那一枚分类标签时原样返回，免得显示成空白。
 */
export function displayTags(text: string, categories: readonly Category[]): DisplayTags {
	const ids = new Set(categories.map((c) => c.id.toLowerCase()));
	const seen = new Set<string>();
	const tags: string[] = [];
	let hit: string | null = null;
	let out = '';
	for (const seg of splitTags(text)) {
		if (!seg.tag) {
			// 标签拿走后两边的空格只留一格
			out += out === '' || /\s$/.test(out) ? seg.text.replace(/^\s+/, '') : seg.text;
			continue;
		}
		const key = seg.tag.toLowerCase();
		const top = key.split('/')[0]!;
		if (hit === null && ids.has(top)) hit = top;
		if (key === hit || seen.has(key)) continue;
		seen.add(key);
		tags.push(seg.tag);
	}
	out = out.trim();
	return out || tags.length ? { text: out, tags } : { text: text.trim(), tags };
}

/** frontmatter 只调整分类成员，保留其它标签的顺序。 */
export function withCategoryTags(tags: readonly string[], nextCategoryId: string | null, categories: readonly Category[]): string[] {
	const next = nextCategoryId === null ? null : categories.find((c) => c.id.toLowerCase() === nextCategoryId.toLowerCase());
	if (nextCategoryId !== null && !next) throw new Error('Unknown category');
	let placed = false;
	const out = tags.flatMap((tag) => {
		if (!categoryOf([tag], categories)) return [tag];
		if (next && !placed) { placed = true; return [next.id]; }
		return [];
	});
	if (next && !placed) out.push(next.id);
	return out;
}

/** 只替换独立分类。若首个分类是嵌套标签，在它前面放置选择，保留原标签和次序。 */
export function withCategoryTag(text: string, nextCategoryId: string | null, categories: readonly Category[]): string {
	const next = nextCategoryId === null ? null : categories.find((c) => c.id.toLowerCase() === nextCategoryId.toLowerCase());
	if (nextCategoryId !== null && !next) throw new Error('Unknown category');
	let placed = false;
	const segments = splitTags(text);
	const out = segments.map((seg, i) => {
		if (!seg.tag || !categoryOf([seg.tag], categories)) return seg.text;
		if (seg.tag.includes('/')) {
			if (!next || placed) return seg.text;
			placed = true;
			return `#${next.id} ${seg.text}`;
		}
		if (next && !placed) { placed = true; return `#${next.id}`; }
		// 只去掉被删标签前面的一格分隔空格，不重排原行其它空白。
		const prev = segments[i - 1];
		if (prev && !prev.tag && prev.text.endsWith(' ')) prev.text = prev.text.slice(0, -1);
		else if (!prev && segments[i + 1]?.text.startsWith(' ')) segments[i + 1]!.text = segments[i + 1]!.text.slice(1);
		return '';
	});
	// 前一段可能被去标签动作修改，重新采用该段原文。
	let result = out.map((s, i) => !segments[i]!.tag ? segments[i]!.text : s).join('');
	if (next && !placed) {
		// 待办放在字段之前，避免标签被重复规则吞掉；块 ID 和行尾注释仍留在末尾。
		const task = parseTaskLine(result);
		const suffix = /(?:\s+\^[A-Za-z0-9-]+)?(?:\s*<!--[\s\S]*?-->)?\s*$/.exec(result)!;
		const at = task ? result.length - task.body.length + task.description.length : suffix.index;
		const main = result.slice(0, at);
		result = main + `${main && !/\s$/.test(main) ? ' ' : ''}#${next.id}` + result.slice(at);
	}
	return result;
}

/** 期间内部标识不含前缀：旧格式 name，新格式 id/name；显示永远剥离分类段。 */
export function parseSpanName(value: string): { name: string; categoryId: string | null } {
	const at = value.indexOf('/');
	return at > 0 && at < value.length - 1 ? { categoryId: value.slice(0, at), name: value.slice(at + 1) } : { categoryId: null, name: value };
}

export function spanDisplayName(value: string): string { return parseSpanName(value).name; }

export function withSpanCategory(value: string, categoryId: string | null): string {
	const name = spanDisplayName(value);
	return categoryId ? `${categoryId}/${name}` : name;
}

/** 原地改显示名称时保留期间已有分类 id。 */
export function withSpanName(value: string, name: string): string {
	const { categoryId } = parseSpanName(value);
	return categoryId ? `${categoryId}/${name}` : name;
}

export function parseSpanTag(tag: string, prefix = '期间/'): ReturnType<typeof parseSpanName> | null {
	const value = tagName(tag);
	return value.toLowerCase().startsWith(prefix.toLowerCase()) && value.length > prefix.length ? parseSpanName(value.slice(prefix.length)) : null;
}
