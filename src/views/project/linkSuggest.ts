// 输入框 `[[` / `【【` 项目联想：支持 <input> 和 <textarea>（侧栏 Composer、周八格、月历、时间轴）。
// 仅选已有项目或记录待新建项目名（提交保存时才同事务建笔记，取消不落盘）。
import { TFile } from 'obsidian';
import type { Tone } from '../../domain/colors';
import { projectCategory, type Category, categoryTone } from '../../domain/category';
import { cleanProjectName, isDateProjectName } from '../../domain/project';
import { linkDate, linkTargets } from '../../domain/task';
import { matchesProjectName, projectCreationError, projectNamed, projectNames, type Project } from '../../data/projects';
import { showToast } from '../../data/toast';
import { t } from '../../i18n';
import type LexDaysPlugin from '../../main';
import { findLinkTrigger, placeSuggestPopup, type LinkTrigger } from '../suggestPopup';
import { mediaStatusLabel, suggestOrder, type MediaItem } from '../../domain/media';

export type LinkSuggestion =
	| { kind: 'project'; project: Project; color: Tone }
	| { kind: 'blocked'; name: string; message: string }
	| { kind: 'create'; name: string };
/** 输入框里 `[[` 联想到的书影音作品（只在联想弹层里用，不进项目候选的纯函数） */
type SuggestItem = LinkSuggestion | { kind: 'media'; item: MediaItem };

/** 联想候选项：进行中在前、暂停在后、已完成不列；打了字且无同名项目时末尾加「新建项目「xxx」」 */
export function projectLinkSuggestions(
	projects: readonly Project[],
	categories: readonly Category[],
	query: string,
): LinkSuggestion[] {
	const q = query.trim().toLowerCase();
	if (isDateProjectName(q)) return [];
	const rank = { active: 0, paused: 1 } as const;
	const visible = projects
		.filter((p) => p.status !== 'done' && !p.location?.archived && !linkDate(p.path) && !isDateProjectName(p.name))
		.sort((a, b) => rank[a.status as 'active' | 'paused'] - rank[b.status as 'active' | 'paused'] || a.name.localeCompare(b.name));
	const hits: LinkSuggestion[] = visible
		.filter((p) => !q || projectNames(p).some((n) => n.toLowerCase().includes(q)))
		.slice(0, 12)
		.map((project) => ({ kind: 'project', project, color: categoryTone(projectCategory(project, categories)) }));
	const clean = cleanProjectName(query);
	if (clean) {
		// 日期文件不在可选列表里，但原输入或清理后的名字仍可能通过别名指向它。
		const dated = projects.some((p) => linkDate(p.path) && (matchesProjectName(p, query) || matchesProjectName(p, clean)));
		const known = dated ? undefined : projectNamed(projects, clean);
		const message = dated ? undefined : projectCreationError(clean, known);
		if (message) hits.unshift({ kind: 'blocked', name: clean, message });
		else if (!known && !dated) hits.push({ kind: 'create', name: clean });
	}
	return hits;
}

/** 选中一项后把 `[[query` / `【【query` 替换成合法的 `[[链接]]`（若光标后已有自动补全的 `]]` / `】】` 则一并收口） */
export function applyLinkSuggestion(
	value: string,
	trigger: LinkTrigger,
	choice: LinkSuggestion,
	linktext?: string,
): { value: string; caret: number; createdName?: string } {
	if (choice.kind === 'blocked') return { value, caret: trigger.end };
	const afterRaw = value.slice(trigger.end);
	const after = afterRaw.replace(/^(?:\]\]|】】)/, '');
	const before = value.slice(0, trigger.start);
	let inserted: string;
	let createdName: string | undefined;
	if (choice.kind === 'create') {
		if (isDateProjectName(choice.name)) return { value, caret: trigger.end };
		inserted = `[[${choice.name}]]`;
		createdName = choice.name;
	} else {
		const shown = choice.project.shortName || choice.project.name;
		const target = linktext || shown;
		if (linkDate(choice.project.path) || isDateProjectName(target)) return { value, caret: trigger.end };
		inserted = target === shown ? `[[${shown}]]` : `[[${target}|${shown}]]`;
	}
	const next = before + inserted + after;
	return { value: next, caret: before.length + inserted.length, ...(createdName ? { createdName } : {}) };
}

/** 选中作品：和项目一样换成 `[[链接]]`，光标后自动补的 `]]` / `】】` 一并收口 */
function applyMedia(value: string, trigger: LinkTrigger, item: MediaItem, linktext?: string): { value: string; caret: number; createdName?: string } {
	const after = value.slice(trigger.end).replace(/^(?:\]\]|】】)/, '');
	const before = value.slice(0, trigger.start);
	const target = linktext || item.basename;
	const inserted = target === item.title ? `[[${target}]]` : `[[${target}|${item.title}]]`;
	return { value: before + inserted + after, caret: before.length + inserted.length };
}

/** 提交前筛出仍留在正文里的待建项目名（用户在保存前删掉链接就不建） */
export function extractPendingNewProjects(text: string, pendingNames: Iterable<string>): string[] {
	const wanted = [...new Set(pendingNames)];
	if (!wanted.length) return [];
	const linked = new Set(linkTargets(text).map((x) => x.toLowerCase()));
	return wanted.filter((name) => !isDateProjectName(name) && linked.has(name.toLowerCase()));
}

/** 书影音作品排在项目后、「新建项目」前；和项目同名的作品不重复列 */
export function withMedia(plugin: LexDaysPlugin, items: LinkSuggestion[], query: string): SuggestItem[] {
	const media = plugin.media;
	if (!media || plugin.settings.mediaEnabled === false || !query.trim()) return items;
	const taken = new Set(items.flatMap((i) => (i.kind === 'project' ? [i.project.name.toLowerCase(), i.project.shortName.toLowerCase()] : [])));
	const works: SuggestItem[] = suggestOrder(media.list(), query, (i) => media.lastMention(i))
		.filter((i) => !taken.has(i.basename.toLowerCase()) && !taken.has(i.title.toLowerCase()))
		.slice(0, 6).map((item) => ({ kind: 'media', item }));
	if (!works.length) return items;
	const clean = query.trim().toLowerCase();
	const rest = items.filter((i) => !(i.kind === 'create' && works.some((w) => w.kind === 'media' && (w.item.title.toLowerCase() === clean || w.item.basename.toLowerCase() === clean))));
	const at = rest.findIndex((i) => i.kind === 'create');
	return at < 0 ? [...rest, ...works] : [...rest.slice(0, at), ...works, ...rest.slice(at)];
}

export interface ProjectSuggestOptions {
	plugin: LexDaysPlugin;
	/** 是否启用（例如今日总结模式可关闭） */
	enabled?: boolean;
	/** 链接相对来源路径（如当天日记路径），用于 fileToLinktext */
	sourcePath?: string;
	/** 选中后写回 Svelte 状态与光标，若有新建项目名一并回传 */
	onApply: (nextValue: string, createdName: string | undefined, caret: number,
		range: { value: string; start: number; end: number }) => void;
	/** 弹层对齐的祖先框选择器，见 ../suggestPopup 的 placeSuggestPopup */
	anchor?: string;
}

/** Svelte action：把 `[[` / `【【` 项目联想挂到任意 <input> 或 <textarea> */
export function projectSuggest(node: HTMLInputElement | HTMLTextAreaElement, initial: ProjectSuggestOptions) {
	let opts = initial;
	let container: HTMLDivElement | null = null;
	let trigger: LinkTrigger | null = null;
	let items: SuggestItem[] = [];
	let active = 0;

	function close() {
		trigger = null;
		items = [];
		active = 0;
		container?.remove();
		container = null;
	}

	function place() {
		if (container) placeSuggestPopup(container, node, opts.anchor);
	}

	function pick(index: number) {
		const choice = items[index];
		const curTrigger = trigger;
		if (!choice || !curTrigger) return;
		if (choice.kind === 'blocked') { showToast(choice.message); close(); return; }
		let linktext: string | undefined;
		if (choice.kind !== 'create') {
			const file = opts.plugin.app.vault.getAbstractFileByPath(choice.kind === 'project' ? choice.project.path : choice.item.path);
			if (file instanceof TFile) {
				linktext = opts.plugin.app.metadataCache.fileToLinktext(file, opts.sourcePath ?? '', true);
			}
		}
		const value = node.value;
		const res = choice.kind === 'media' ? applyMedia(value, curTrigger, choice.item, linktext) : applyLinkSuggestion(value, curTrigger, choice, linktext);
		close();
		node.value = res.value;
		// 触发词后已有的闭合括号也可能参与替换，按未动的后缀确定原右界。
		opts.onApply(res.value, res.createdName, res.caret, {
			value, start: curTrigger.start, end: value.length - (res.value.length - res.caret),
		});
		window.requestAnimationFrame(() => {
			node.focus();
			node.setSelectionRange(res.caret, res.caret);
		});
	}

	function render() {
		if (!items.length) { close(); return; }
		const doc = node.ownerDocument;
		if (!container) {
			container = doc.body.createDiv();
			container.className = 'suggestion-container lp-pj-suggest';
			container.setAttribute('role', 'listbox');
			doc.body.appendChild(container);
		}
		container.empty();
		const listEl = container.createDiv({ cls: 'suggestion' });
		items.forEach((item, idx) => {
			const row = listEl.createDiv({ cls: `suggestion-item lp-pj-suggest-item${idx === active ? ' is-selected' : ''}` });
			row.setAttribute('role', 'option');
			row.setAttribute('aria-selected', String(idx === active));
			if (item.kind === 'blocked') {
				row.createSpan({ cls: 'lp-pj-pick-none', text: item.message });
			} else if (item.kind === 'create') {
				row.createSpan({ cls: 'lp-pj-pick-create', text: t('新建项目「{n}」', { n: item.name }) });
			} else if (item.kind === 'media') {
				row.createSpan({ cls: 'lp-pj-pick-name', text: item.item.title });
				row.createSpan({ cls: 'lp-pj-pick-state', text: t(mediaStatusLabel(item.item.kind, item.item.status)) });
			} else {
				row.createSpan({ cls: `lp-pj-dot lp-pc-${item.color}` });
				row.createSpan({ cls: 'lp-pj-pick-name', text: item.project.shortName || item.project.name });
				if (item.project.shortName !== item.project.name) {
					row.createSpan({ cls: 'lp-pj-pick-state', text: item.project.name });
				}
			}
			row.addEventListener('pointerdown', (e) => {
				e.preventDefault();
				e.stopPropagation();
				pick(idx);
			});
			row.addEventListener('pointerenter', () => {
				if (active === idx) return;
				active = idx;
				listEl.querySelectorAll('.suggestion-item').forEach((el, i) => {
					el.classList.toggle('is-selected', i === active);
					el.setAttribute('aria-selected', String(i === active));
				});
			});
		});
		place();
	}

	function refresh() {
		if (opts.enabled === false) { close(); return; }
		const caret = node.selectionStart ?? node.value.length;
		const nextTrigger = findLinkTrigger(node.value, caret);
		if (!nextTrigger) { close(); return; }
		const { projects, settings } = opts.plugin;
		const nextItems = withMedia(opts.plugin, projectLinkSuggestions(projects.list(true), settings.categories, nextTrigger.query), nextTrigger.query);
		if (!nextItems.length) { close(); return; }
		trigger = nextTrigger;
		items = nextItems;
		if (active >= items.length) active = 0;
		render();
	}

	function onKeydown(evt: Event) {
		const e = evt as KeyboardEvent;
		if (!container || !items.length || e.isComposing) return;
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			e.stopImmediatePropagation();
			active = (active + 1) % items.length;
			render();
			return;
		}
		if (e.key === 'ArrowUp') {
			e.preventDefault();
			e.stopImmediatePropagation();
			active = (active - 1 + items.length) % items.length;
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

	const onInput = () => refresh();
	const onClick = () => refresh();
	const onBlur = () => close();
	const onWinChange = () => { if (container) place(); };

	// capture 阶段拦截按键，确保联想展开时 Enter / Esc 不被外层提交或关闭草稿吞掉
	node.addEventListener('keydown', onKeydown, true);
	node.addEventListener('input', onInput);
	node.addEventListener('click', onClick);
	node.addEventListener('blur', onBlur);
	window.addEventListener('resize', onWinChange);
	window.addEventListener('scroll', onWinChange, true);

	return {
		update(next: ProjectSuggestOptions) {
			opts = next;
			if (opts.enabled === false) close();
		},
		destroy() {
			close();
			node.removeEventListener('keydown', onKeydown, true);
			node.removeEventListener('input', onInput);
			node.removeEventListener('click', onClick);
			node.removeEventListener('blur', onBlur);
			window.removeEventListener('resize', onWinChange);
			window.removeEventListener('scroll', onWinChange, true);
		},
	};
}
