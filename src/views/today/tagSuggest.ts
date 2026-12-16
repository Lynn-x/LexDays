// 快速笔记输入框 `#` 标签联想：敲 `#` 或点工具栏「#」即弹出，分类（带分类色点）在前，全库已有标签在后。
// 交互、定位、样式与 `[[` 项目联想一致（公共定位在 ../suggestPopup.ts），两者互不干扰。
import type { App } from 'obsidian';
import { categoryTone, type Category } from '../../domain/category';
import { displayCategoryName } from '../../i18n';
import type LexDaysPlugin from '../../main';
import { findLinkTrigger, placeSuggestPopup } from '../suggestPopup';

export interface TagTrigger {
	/** `#` 的偏移 */
	start: number;
	/** 当前光标偏移 */
	end: number;
	/** `#` 到光标之间的查询字 */
	query: string;
}

export type TagSuggestion =
	| { kind: 'category'; category: Category }
	| { kind: 'tag'; tag: string; count: number };

/** `#` 必须在开头或紧跟空白（`foo#bar`、网址里的 `#anchor` 不算）；中文输入法打出的 `＃` 同样识别 */
const TRIGGER_RE = /(?:^|\s)[#＃]([^\s#＃[\]【】()（）,，、。;；:："'“”‘’!！?？]*)$/u;
const MAX_TAGS = 30;
const OPEN_EVENT = 'lp-tag-suggest-open';

export function findTagTrigger(value: string, caret: number): TagTrigger | null {
	const pos = Math.max(0, Math.min(caret, value.length));
	const before = value.slice(0, pos);
	// 光标在未闭合的 `[[` 里时交给项目联想
	if (findLinkTrigger(value, pos)) return null;
	const m = TRIGGER_RE.exec(before);
	if (!m) return null;
	const query = m[1] ?? '';
	return { start: pos - query.length - 1, end: pos, query };
}

/** 全库标签及次数（键不带 `#`）；Obsidian 没提供 getTags 时返回空 */
export function vaultTagCounts(app: App): Record<string, number> {
	const cache = app.metadataCache as unknown as { getTags?: () => Record<string, number> };
	const raw = typeof cache.getTags === 'function' ? cache.getTags() : {};
	const out: Record<string, number> = {};
	for (const [key, count] of Object.entries(raw ?? {})) {
		const tag = key.replace(/^#/, '');
		if (tag) out[tag] = (out[tag] ?? 0) + (Number(count) || 0);
	}
	return out;
}

/** 0 = 前缀命中，1 = 包含，-1 = 不中 */
function matchRank(query: string, ...values: string[]): number {
	if (!query) return 0;
	const ranks = values.map((v) => {
		const i = v.toLowerCase().indexOf(query);
		return i === 0 ? 0 : i > 0 ? 1 : -1;
	}).filter((r) => r >= 0);
	return ranks.length ? Math.min(...ranks) : -1;
}

/** 分类在前（按配置顺序，前缀命中优先）；全库标签在后（去掉与分类同名的，前缀命中优先，再按次数、名称） */
export function tagSuggestions(
	categories: readonly Category[],
	tagCounts: Readonly<Record<string, number>>,
	query: string,
): TagSuggestion[] {
	const q = query.trim().replace(/^[#＃]/, '').toLowerCase();
	const cats = categories
		.map((category, i) => ({ category, i, rank: matchRank(q, category.id, displayCategoryName(category.name)) }))
		.filter((x) => x.rank >= 0)
		.sort((a, b) => a.rank - b.rank || a.i - b.i)
		.map(({ category }): TagSuggestion => ({ kind: 'category', category }));
	const ids = new Set(categories.map((c) => c.id.toLowerCase()));
	// 大小写不同的同一标签合并计数，显示用得最多的那种写法
	const merged = new Map<string, { tag: string; count: number; top: number }>();
	for (const [tag, count] of Object.entries(tagCounts)) {
		const key = tag.toLowerCase();
		if (ids.has(key)) continue;
		const cur = merged.get(key);
		if (!cur) merged.set(key, { tag, count, top: count });
		else {
			cur.count += count;
			if (count > cur.top) { cur.tag = tag; cur.top = count; }
		}
	}
	const tags = [...merged.values()]
		.map(({ tag, count }) => ({ tag, count, rank: matchRank(q, tag) }))
		.filter((x) => x.rank >= 0)
		.sort((a, b) => a.rank - b.rank || b.count - a.count || a.tag.localeCompare(b.tag))
		.slice(0, MAX_TAGS)
		.map(({ tag, count }): TagSuggestion => ({ kind: 'tag', tag, count }));
	return [...cats, ...tags];
}

/** 只把 `#` 到光标之间换成 `#标签 `，光标后的正文原样保留；光标停在空格后 */
export function applyTagSuggestion(value: string, trigger: TagTrigger, choice: TagSuggestion): { value: string; caret: number } {
	const name = choice.kind === 'category' ? choice.category.id : choice.tag;
	const before = value.slice(0, trigger.start);
	const after = value.slice(trigger.end);
	const inserted = `#${name}`;
	const next = before + inserted + (/^\s/u.test(after) ? '' : ' ') + after;
	return { value: next, caret: before.length + inserted.length + 1 };
}

/** 工具栏「#」插入 `#` 后调用：让已挂上的标签联想立刻弹出 */
export function openTagSuggest(node: HTMLElement): void {
	node.dispatchEvent(new Event(OPEN_EVENT));
}

export interface TagSuggestOptions {
	plugin: LexDaysPlugin;
	/** 是否启用（今日总结模式关闭） */
	enabled?: boolean;
	/** 选中后写回 Svelte 状态 */
	onApply: (nextValue: string) => void;
	/** 弹层对齐的祖先框选择器，见 ../suggestPopup 的 placeSuggestPopup */
	anchor?: string;
}

/** Svelte action：把 `#` 标签联想挂到 <input> 或 <textarea> */
export function tagSuggest(node: HTMLInputElement | HTMLTextAreaElement, initial: TagSuggestOptions) {
	let opts = initial;
	let container: HTMLDivElement | null = null;
	let trigger: TagTrigger | null = null;
	let items: TagSuggestion[] = [];
	let active = 0;

	function close() {
		trigger = null;
		items = [];
		active = 0;
		container?.remove();
		container = null;
	}

	function pick(index: number) {
		const choice = items[index];
		const cur = trigger;
		if (!choice || !cur) return;
		const res = applyTagSuggestion(node.value, cur, choice);
		close();
		node.value = res.value;
		opts.onApply(res.value);
		window.requestAnimationFrame(() => {
			node.focus();
			node.setSelectionRange(res.caret, res.caret);
		});
	}

	function highlight(listEl: HTMLElement) {
		listEl.querySelectorAll('.suggestion-item').forEach((el, i) => {
			el.classList.toggle('is-selected', i === active);
			el.setAttribute('aria-selected', String(i === active));
		});
		listEl.querySelectorAll('.suggestion-item')[active]?.scrollIntoView?.({ block: 'nearest' });
	}

	function render() {
		if (!items.length) { close(); return; }
		const doc = node.ownerDocument;
		if (!container) {
			container = doc.body.createDiv();
			container.className = 'suggestion-container lp-pj-suggest lp-tag-suggest';
			container.setAttribute('role', 'listbox');
		}
		container.empty();
		const listEl = container.createDiv({ cls: 'suggestion' });
		items.forEach((item, idx) => {
			const firstTag = item.kind === 'tag' && idx > 0 && items[idx - 1]!.kind === 'category';
			const row = listEl.createDiv({ cls: `suggestion-item lp-pj-suggest-item${firstTag ? ' lp-tag-suggest-first' : ''}` });
			row.setAttribute('role', 'option');
			if (item.kind === 'category') {
				const shown = displayCategoryName(item.category.name);
				row.createSpan({ cls: `lp-pj-dot lp-pc-${categoryTone(item.category)}` });
				row.createSpan({ cls: 'lp-pj-pick-name', text: shown });
				if (shown !== item.category.id) row.createSpan({ cls: 'lp-pj-pick-state', text: `#${item.category.id}` });
			} else {
				row.createSpan({ cls: 'lp-pj-pick-name', text: `#${item.tag}` });
			}
			row.addEventListener('pointerdown', (e) => {
				e.preventDefault();
				e.stopPropagation();
				pick(idx);
			});
			row.addEventListener('pointerenter', () => {
				if (active === idx) return;
				active = idx;
				highlight(listEl);
			});
		});
		highlight(listEl);
		placeSuggestPopup(container, node, opts.anchor);
	}

	function refresh() {
		if (opts.enabled === false) { close(); return; }
		const caret = node.selectionStart ?? node.value.length;
		const next = findTagTrigger(node.value, caret);
		if (!next) { close(); return; }
		const nextItems = tagSuggestions(opts.plugin.settings.categories, vaultTagCounts(opts.plugin.app), next.query);
		// 没有匹配就安静收起，照常手打新标签
		if (!nextItems.length) { close(); return; }
		if (!trigger || trigger.start !== next.start || trigger.query !== next.query) active = 0;
		trigger = next;
		items = nextItems;
		render();
	}

	function onKeydown(evt: Event) {
		const e = evt as KeyboardEvent;
		if (!container || !items.length || e.isComposing) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			e.stopImmediatePropagation();
			active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
			render();
			return;
		}
		if (e.key === 'Enter' || e.key === 'Tab') {
			e.preventDefault();
			e.stopImmediatePropagation();
			pick(active);
			return;
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopImmediatePropagation();
			close();
		}
	}

	const onBlur = () => close();
	const onWinChange = () => { if (container) placeSuggestPopup(container, node, opts.anchor); };

	// capture 阶段拦截按键：联想展开时 Enter / Esc 不被外层保存或关窗吞掉
	node.addEventListener('keydown', onKeydown, true);
	node.addEventListener('input', refresh);
	node.addEventListener('click', refresh);
	node.addEventListener(OPEN_EVENT, refresh);
	node.addEventListener('blur', onBlur);
	window.addEventListener('resize', onWinChange);
	window.addEventListener('scroll', onWinChange, true);

	return {
		update(next: TagSuggestOptions) {
			opts = next;
			if (opts.enabled === false) close();
		},
		destroy() {
			close();
			node.removeEventListener('keydown', onKeydown, true);
			node.removeEventListener('input', refresh);
			node.removeEventListener('click', refresh);
			node.removeEventListener(OPEN_EVENT, refresh);
			node.removeEventListener('blur', onBlur);
			window.removeEventListener('resize', onWinChange);
			window.removeEventListener('scroll', onWinChange, true);
		},
	};
}
