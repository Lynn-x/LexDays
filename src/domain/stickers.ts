import { frontmatterEnd, parseHeading } from './note';

export type StickerDiaryMode = 'manual' | 'auto';
export type StickerEdgeStyle = 'diecut' | 'pencil' | 'original';
export type StickerScale = 'sm' | 'md' | 'lg';
export function stickerScale(value: unknown): StickerScale | undefined {
	return value === 'sm' || value === 'md' || value === 'lg' ? value : undefined;
}
export interface StickerRecord {
	size?: StickerScale;
	selected?: boolean;
	ignored?: boolean;
	edgeStyle?: StickerEdgeStyle;
	label?: string;
	nameOffset?: number;
	screenshot?: boolean;
}
export interface StickerSettings {
	diaryMode: StickerDiaryMode;
	defaultEdgeStyle: StickerEdgeStyle;
	defaultSize: StickerScale;
	records: Record<string, StickerRecord>;
}
export function validPhotoDate(value: string): boolean {
	const date = new Date(value + 'T12:00:00Z');
	return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export const imagePath = (s: string) => /\.(png|jpe?g|webp)$/i.test(s) && !/^(?:[a-z]+:|\/\/)/i.test(s);
export const cleanLabel = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
export const recordId = (date: string, path: string) => date + '/' + path;
export function cleanStickers(value: unknown): StickerSettings {
	const v = (value ?? {}) as Partial<StickerSettings>, records: StickerSettings['records'] = {};
	for (const [key, r] of Object.entries(v.records ?? {})) {
		if (!imagePath(key) || !r || typeof r !== 'object') continue;
		const next: StickerRecord = {};
		for (const prop of ['selected', 'ignored', 'screenshot'] as const) if (typeof r[prop] === 'boolean') next[prop] = r[prop];
		if (r.edgeStyle === 'diecut' || r.edgeStyle === 'pencil' || r.edgeStyle === 'original') next.edgeStyle = r.edgeStyle;
		if (stickerScale(r.size)) next.size = r.size;
		if (typeof r.label === 'string') next.label = cleanLabel(r.label);
		if (Number.isFinite(r.nameOffset)) next.nameOffset = Math.max(-.5, Math.min(.5, r.nameOffset!));
		records[key] = next;
	}
	return {
		diaryMode: v.diaryMode === 'auto' ? 'auto' : 'manual',
		defaultEdgeStyle: v.defaultEdgeStyle === 'pencil' || v.defaultEdgeStyle === 'original' ? v.defaultEdgeStyle : 'diecut',
		defaultSize: stickerScale(v.defaultSize) ?? 'md',
		records,
	};
}

export interface Embed { link: string; original: string; position: { start: { line: number; col: number } } }
export interface DiaryImage {
	date: string; path: string; line: number; raw: string; link: string;
	inPhotos: boolean; dedicated: boolean; prefix: string; label: string;
}
export interface StickerItem extends DiaryImage {
	size?: StickerScale;
	id: string; photoPath: string; selected: boolean; nameOffset: number; screenshot: boolean; edgeStyle: StickerEdgeStyle;
}

/** 正文里的一处图片嵌入。line/col 按原文计；alt 是 ![alt](…) 的说明或 ![[图|说明]] 里不是尺寸的那段 */
export interface ImageEmbed { line: number; col: number; raw: string; text: string; link: string; alt: string }
export interface ImageEmbedScan {
	embeds: ImageEmbed[];
	/** 一、二级标题（跳过注释和代码后认出的） */
	headings: { line: number; level: number; text: string }[];
	lines: string[];
	/** 文末还有没闭合的代码块或注释 */
	unclosed: boolean;
}

/** 扫正文里的图片嵌入：跳过属性区、代码块、缩进代码、行内代码和 %% / <!-- --> 注释；
 *  有元数据缓存的 embeds 时以它解析出的链接为准（兼容括号文件名），只留 imagePath 认得的本地图片。 */
export function scanImageEmbeds(content: string, embeds: readonly Embed[] = []): ImageEmbedScan {
	const lines = content.split(/\r?\n/), out: ImageEmbed[] = [], headings: ImageEmbedScan['headings'] = [];
	const cached = new Map(embeds.map(e => [e.position.start.line + ':' + e.position.start.col, e]));
	let fence = '', comment = '';
	for (let line = frontmatterEnd(lines); line < lines.length; line++) {
		const raw = lines[line]!;
		const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
		if (fence) { if (marker?.startsWith(fence) && marker === raw.trim()) fence = ''; continue; }
		if (!comment && marker) { fence = marker; continue; }
		if (!comment && /^(?: {4}|\t)/.test(raw) && !embeds.some(e => e.position.start.line === line)) continue;
		// Mask comments/code without shifting the metadata cache's UTF-16 positions.
		let visible = '', col = 0;
		while (col < raw.length) {
			if (comment) {
				const end = raw.indexOf(comment, col);
				const stop = end < 0 ? raw.length : end + comment.length;
				visible += ' '.repeat(stop - col); col = stop;
				if (end >= 0) comment = '';
			} else if (raw.startsWith('<!--', col)) comment = '-->';
			else if (raw.startsWith('%%', col)) { comment = '%%'; col += 2; visible += '  '; }
			else if (raw[col] === '`') {
				const code = /^`+/.exec(raw.slice(col))![0], end = raw.indexOf(code, col + code.length);
				const stop = end < 0 ? col + code.length : end + code.length;
				visible += ' '.repeat(stop - col); col = stop;
			} else visible += raw[col++]!;
		}
		const heading = parseHeading(visible);
		if (heading && heading.level <= 2) headings.push({ line, level: heading.level, text: heading.text });
		const pattern = /!\[\[([^\]]+)\]\]|!\[([^\]]*)\]\((<[^>]+>|(?:[^()]|\([^()]*\))+)\)/g;
		for (const match of visible.matchAll(pattern)) {
			const start = match.index;
			if (visible[start - 1] === '\\') continue;
			const cache = cached.get(line + ':' + start);
			let link = cache?.original === match[0] ? cache.link : match[1]?.split('|')[0] ?? match[3]!.replace(/\s+["'].*["']$/, '').replace(/^<|>$/g, '');
			link = link.split('#')[0]!.trim();
			if (match[3] && !cache) { try { link = decodeURIComponent(link); } catch { continue; } }
			if (!imagePath(link)) continue;
			const alt = match[1] ? (match[1].split('|').slice(1).find(x => !/^\d+(x\d+)?$/.test(x.trim())) ?? '').trim() : match[2]!.trim();
			out.push({ line, col: start, raw, text: match[0], link, alt });
		}
	}
	return { embeds: out, headings, lines, unclosed: !!(comment || fence) };
}

function scan(content: string, path: string, date: string, embeds: readonly Embed[]) {
	const { embeds: found, headings, lines, unclosed } = scanImageEmbeds(content, embeds);
	const refs: DiaryImage[] = [];
	const photos = (h: { level: number; text: string }) => h.level === 2 && /^(照片|Photos)$/i.test(h.text);
	const first = headings.find(photos)?.line ?? -1;
	const inPhotosAt = (line: number) => {
		let last: { level: number; text: string } | undefined;
		for (const h of headings) { if (h.line > line) break; last = h; }
		return !!last && photos(last);
	};
	for (const e of found) {
		const inPhotos = inPhotosAt(e.line), start = e.col, raw = e.raw;
		const prefix = raw.slice(0, start + e.text.length), tail = raw.slice(prefix.length);
		const dedicated = inPhotos && /^(?:[-*+]\s+)?$/.test(raw.slice(0, start))
			&& (!tail || /^\s/.test(tail)) && !/\[\[|!\[|\]\(|<!--|%%|\^[\w-]+$/.test(tail);
		refs.push({ date, path, line: e.line, raw, link: e.link, inPhotos, dedicated, prefix, label: dedicated ? tail.trim() : '' });
	}
	return { refs, first, lines, unclosed };
}
export function parseDiaryImages(content: string, path: string, date: string, embeds: readonly Embed[] = []) {
	if (!content.includes('![')) return [];
	return scan(content, path, date, embeds).refs;
}
export function diaryItems(refs: readonly DiaryImage[], settings: StickerSettings, resolve: (ref: DiaryImage) => string | undefined) {
	const items = new Map<string, StickerItem>();
	for (const ref of refs) {
		const photoPath = resolve(ref);
		if (!photoPath || !imagePath(photoPath)) continue;
		const id = recordId(ref.date, photoPath), previous = items.get(id);
		if (previous && (previous.dedicated || !ref.inPhotos)) continue;
		const record = settings.records[id] ?? settings.records[photoPath];
		const selected = !record?.ignored && (settings.diaryMode === 'auto' || ref.inPhotos || !!record?.selected);
		items.set(id, { ...ref, id, photoPath, selected, size: record?.size, label: ref.dedicated ? ref.label : record?.label ?? '',
			edgeStyle: record?.edgeStyle ?? settings.defaultEdgeStyle, nameOffset: record?.nameOffset ?? 0, screenshot: !!record?.screenshot });
	}
	return [...items.values()];
}

function offsetOf(content: string, line: number) {
	let start = 0;
	for (let i = 0; i < line; i++) start = content.indexOf('\n', start) + 1;
	return start;
}
export function appendPhoto(content: string, heading: string, link: string, text = '') {
	if (!imagePath(link) || /[\r\n[\]|#]/.test(link)) throw new Error('Invalid image link');
	const { first, lines, unclosed } = scan(content, '', '', []);
	if (first < 0 && unclosed) throw new Error('Unclosed Markdown block');
	const eol = content.includes('\r\n') ? '\r\n' : '\n', label = cleanLabel(text);
	const row = '- ![[' + link + ']]' + (label ? ' ' + label : '') + eol;
	if (first < 0) return content + (!content || content.endsWith(eol + eol) ? '' : content.endsWith(eol) ? eol : eol + eol) + '## ' + heading + eol + row;
	if (first === lines.length - 1) return content + eol + row;
	const at = offsetOf(content, first + 1);
	return content.slice(0, at) + row + content.slice(at);
}
export function editPhoto(content: string, ref: DiaryImage, label: string | null) {
	if (!ref.dedicated || !parseDiaryImages(content, ref.path, ref.date).some(r => r.line === ref.line && r.raw === ref.raw && r.dedicated)) return null;
	const start = offsetOf(content, ref.line), end = start + ref.raw.length;
	if (label === null) return content.slice(0, start) + content.slice(end).replace(/^\r?\n/, '');
	const name = cleanLabel(label);
	return content.slice(0, start) + ref.prefix + (name ? ' ' + name : '') + content.slice(end);
}
