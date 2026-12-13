// 输入框 `[[` / `【【` 项目联想：支持 <input> 和 <textarea>（侧栏 Composer、周八格、月历、时间轴）。
// 仅选已有项目或记录待新建项目名（提交保存时才同事务建笔记，取消不落盘）。
import { TFile } from 'obsidian';
import { projectCategory, type Category } from '../../domain/category';
import { cleanProjectName } from '../../domain/project';
import { linkTargets } from '../../domain/task';
import type { Project } from '../../data/projects';
import { t } from '../../i18n';
import type LexDaysPlugin from '../../main';

export interface LinkTrigger {
	/** 触发符号 `[[` 或 `【【` 的起始偏移 */
	start: number;
	/** 当前光标偏移 */
	end: number;
	/** 触发符号到光标之间的查询字 */
	query: string;
}

export type LinkSuggestion =
	| { kind: 'project'; project: Project; color: Category['color'] | 'gray' }
	| { kind: 'create'; name: string };

const TRIGGER_RE = /(\[\[|【【)([^\]】\r\n]*)$/;

/** 识别光标前未闭合的 `[[` 或中文输入法打出的 `【【` */
export function findLinkTrigger(value: string, caret: number): LinkTrigger | null {
	const pos = Math.max(0, Math.min(caret, value.length));
	const m = TRIGGER_RE.exec(value.slice(0, pos));
	if (!m) return null;
	return { start: m.index, end: pos, query: m[2] ?? '' };
}

/** 联想候选项：进行中在前、暂停在后、已完成不列；打了字且无同名项目时末尾加「新建项目「xxx」」 */
export function projectLinkSuggestions(
	projects: readonly Project[],
	categories: readonly Category[],
	query: string,
): LinkSuggestion[] {
	const q = query.trim().toLowerCase();
	const rank = { active: 0, paused: 1 } as const;
	const visible = projects
		.filter((p) => p.status !== 'done')
		.sort((a, b) => rank[a.status as 'active' | 'paused'] - rank[b.status as 'active' | 'paused'] || a.name.localeCompare(b.name));
	const hits: LinkSuggestion[] = visible
		.filter((p) => !q || p.name.toLowerCase().includes(q) || p.shortName.toLowerCase().includes(q) || p.aliases.some((a) => a.toLowerCase().includes(q)))
		.slice(0, 12)
		.map((project) => ({ kind: 'project', project, color: projectCategory(project, categories)?.color ?? 'gray' }));
	const clean = cleanProjectName(query);
	if (clean) {
		const exact = projects.some((p) => p.name.toLowerCase() === clean.toLowerCase() || p.shortName.toLowerCase() === clean.toLowerCase());
		if (!exact) hits.push({ kind: 'create', name: clean });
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
	const afterRaw = value.slice(trigger.end);
	const after = afterRaw.replace(/^(?:\]\]|】】)/, '');
	const before = value.slice(0, trigger.start);
	let inserted: string;
	let createdName: string | undefined;
	if (choice.kind === 'create') {
		inserted = `[[${choice.name}]]`;
		createdName = choice.name;
	} else {
		const shown = choice.project.shortName || choice.project.name;
		const target = linktext || shown;
		inserted = target === shown ? `[[${shown}]]` : `[[${target}|${shown}]]`;
	}
	const next = before + inserted + after;
	return { value: next, caret: before.length + inserted.length, ...(createdName ? { createdName } : {}) };
}

/** 提交前筛出仍留在正文里的待建项目名（用户在保存前删掉链接就不建） */
export function extractPendingNewProjects(text: string, pendingNames: Iterable<string>): string[] {
	const wanted = [...new Set(pendingNames)];
	if (!wanted.length) return [];
	const linked = new Set(linkTargets(text).map((x) => x.toLowerCase()));
	return wanted.filter((name) => linked.has(name.toLowerCase()));
}

export interface ProjectSuggestOptions {
	plugin: LexDaysPlugin;
	/** 是否启用（例如今日总结模式可关闭） */
	enabled?: boolean;
	/** 链接相对来源路径（如当天日记路径），用于 fileToLinktext */
	sourcePath?: string;
	/** 选中后写回 Svelte 状态与光标，若有新建项目名一并回传 */
	onApply: (nextValue: string, createdName?: string) => void;
}

/** Svelte action：把 `[[` / `【【` 项目联想挂到任意 <input> 或 <textarea> */
export function projectSuggest(node: HTMLInputElement | HTMLTextAreaElement, initial: ProjectSuggestOptions) {
	let opts = initial;
	let container: HTMLDivElement | null = null;
	let trigger: LinkTrigger | null = null;
	let items: LinkSuggestion[] = [];
	let active = 0;

	function close() {
		trigger = null;
		items = [];
		active = 0;
		container?.remove();
		container = null;
	}

	function place() {
		if (!container) return;
		const rect = node.getBoundingClientRect();
		const win = node.ownerDocument.defaultView ?? window;
		const maxW = Math.min(280, Math.max(200, Math.round(rect.width)));
		container.setCssStyles({ width: `${maxW}px` });
		const left = Math.max(8, Math.min(rect.left, win.innerWidth - maxW - 8));
		container.setCssStyles({ left: `${Math.round(left)}px` });
		const popH = Math.min(240, container.offsetHeight || 160);
		const spaceBelow = win.innerHeight - rect.bottom - 8;
		if (spaceBelow < popH && rect.top > spaceBelow + 24) {
			container.setCssStyles({ top: `${Math.max(8, Math.round(rect.top - popH - 4))}px` });
		} else {
			container.setCssStyles({ top: `${Math.round(rect.bottom + 4)}px` });
		}
	}

	function pick(index: number) {
		const choice = items[index];
		const curTrigger = trigger;
		if (!choice || !curTrigger) return;
		let linktext: string | undefined;
		if (choice.kind === 'project') {
			const file = opts.plugin.app.vault.getAbstractFileByPath(choice.project.path);
			if (file instanceof TFile) {
				linktext = opts.plugin.app.metadataCache.fileToLinktext(file, opts.sourcePath ?? '', true);
			}
		}
		const res = applyLinkSuggestion(node.value, curTrigger, choice, linktext);
		close();
		node.value = res.value;
		opts.onApply(res.value, res.createdName);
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
			if (item.kind === 'create') {
				row.createSpan({ cls: 'lp-pj-pick-create', text: t('新建项目「{n}」', { n: item.name }) });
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
		const nextItems = projectLinkSuggestions(opts.plugin.projects.list(), opts.plugin.settings.categories, nextTrigger.query);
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
