// 输入框联想弹层的公共部分：`[[` 项目联想（project/linkSuggest.ts）与 `#` 标签联想（today/tagSuggest.ts）共用。
// 只放与具体联想内容无关的东西：`[[` 触发识别（标签联想要靠它让位）和弹层定位。

export interface LinkTrigger {
	/** 触发符号 `[[` 或 `【【` 的起始偏移 */
	start: number;
	/** 当前光标偏移 */
	end: number;
	/** 触发符号到光标之间的查询字 */
	query: string;
}

const TRIGGER_RE = /(\[\[|【【)([^\]】\r\n]*)$/;

/** 识别光标前未闭合的 `[[` 或中文输入法打出的 `【【` */
export function findLinkTrigger(value: string, caret: number): LinkTrigger | null {
	const pos = Math.max(0, Math.min(caret, value.length));
	const m = TRIGGER_RE.exec(value.slice(0, pos));
	if (!m) return null;
	return { start: m.index, end: pos, query: m[2] ?? '' };
}

const POP_GAP = 6;

/**
 * 联想弹层定位，`[[` 项目联想与 `#` 标签联想共用。
 * - 带 anchor（祖先选择器，如侧栏快速笔记的 `.lp-compose-box`）：贴在那个框顶边正上方，宽度与框对齐，上方放不下才翻到下方；
 * - 不带：贴在输入框下沿，下方放不下翻到上沿。
 * 弹层挂在 body 上，读不到侧栏 / 主区的缩放，这里把输入框所在处的 `--lp-k` 抄过去，字号、行高、间距跟着「大小」设置走。
 */
export function placeSuggestPopup(container: HTMLElement, node: HTMLElement, anchor?: string): void {
	const win = node.ownerDocument.defaultView ?? window;
	const k = win.getComputedStyle?.(node).getPropertyValue('--lp-k').trim();
	if (k) container.setCssProps({ '--lp-k': k });
	const box = (anchor ? node.closest<HTMLElement>(anchor) : null) ?? null;
	const rect = (box ?? node).getBoundingClientRect();
	const width = box ? Math.round(rect.width) : Math.min(280, Math.max(200, Math.round(rect.width)));
	const left = Math.max(8, Math.min(rect.left, win.innerWidth - width - 8));
	container.setCssStyles({ width: `${width}px`, left: `${Math.round(left)}px` });
	const popH = container.offsetHeight || 160;
	const spaceAbove = rect.top - POP_GAP - 8;
	const spaceBelow = win.innerHeight - rect.bottom - POP_GAP - 8;
	const above = box ? (spaceAbove >= popH || spaceAbove > spaceBelow) : (spaceBelow < popH && spaceAbove > spaceBelow);
	container.classList.toggle('is-above', above);
	container.setCssStyles({ top: `${Math.round(above ? Math.max(8, rect.top - POP_GAP - popH) : rect.bottom + POP_GAP)}px` });
}
