interface Snapshot {
	text: string;
	origins: number[] | undefined;
}

interface Replacement {
	value: string;
	start: number | null;
	end: number | null;
}

interface Composition {
	base: Snapshot;
	range: Replacement;
	current: Snapshot;
}

/** 只在替换范围两侧逐字吻合时沿用来源。下标与浏览器一致，按 UTF-16 计。 */
function editedOrigins(previous: Snapshot, value: string, caret: number | null, before?: Replacement) {
	const { text, origins } = previous;
	if (!origins) return;
	let left = 0, right: number;
	if (before) {
		const { start, end } = before;
		if (before.value !== text || start === null || end === null) return;
		left = start;
		right = end;
		if (start === end && value.length < text.length) {
			// 折叠选区退格或向前删除，原光标在删除区间的一端。
			if (caret === null) return;
			right = caret + text.length - value.length;
			if (caret !== start && right !== start) return;
			left = caret;
		}
	} else {
		// 部分输入法不发 beforeinput，仍需核对光标右侧全文。
		if (caret === null || caret < 0 || caret > value.length) return;
		right = caret + text.length - value.length;
		while (left < Math.min(right, caret) && text[left] === value[left]) left++;
	}
	// 输入法和替换建议的光标可停在新词中间。只有旧选区两侧的原文界定了新词的长度。
	const inserted = value.length - left - (text.length - right);
	if (left < 0 || left > right || right > text.length || inserted < 0
		|| !value.startsWith(text.slice(0, left)) || !value.endsWith(text.slice(right))) return;
	return origins.slice(0, left).concat(Array<number>(inserted).fill(-1), origins.slice(right));
}

/** 每个编辑框独立保存快照。输入框撤销可以合并多次输入，也可以恢复一整段选区。 */
export function taskInput() {
	const history: Snapshot[] = [];
	let historyIndex = 0;
	let pending: (Replacement & { inputType: string }) | undefined;
	let composition: Composition | undefined;

	function push(snapshot: Snapshot) {
		historyIndex++;
		history.length = historyIndex;
		history.push(snapshot);
	}

	function replace(value: string, caret: number | null, range?: Replacement) {
		pending = undefined;
		const previous = history[historyIndex];
		if (!previous) return;
		push({ text: value, origins: editedOrigins(previous, value, caret, range) });
	}

	function restore(value: string, step: -1 | 1) {
		for (let i = historyIndex + step; i >= 0 && i < history.length; i += step) {
			if (history[i]!.text === value) {
				historyIndex = i;
				return;
			}
		}
		// 程序化联想后浏览器可能只派发撤销事件，文本没有变化。
		if (value === history[historyIndex]!.text) return;
		if (value === history[0]!.text) {
			historyIndex = 0;
			return;
		}
		// 未记录的历史步没有可靠选区。保留两侧快照，后续撤销或重做仍可恢复。
		historyIndex = Math.max(1, historyIndex + (step === 1 ? 1 : 0));
		history.splice(historyIndex, 0, { text: value, origins: undefined });
	}

	function track(node: HTMLInputElement) {
		historyIndex = 0;
		history.length = 0;
		history.push({ text: node.value, origins: Array.from({ length: node.value.length }, (_, i) => i) });
		pending = undefined;
		composition = undefined;
		const selection = () => ({ value: node.value, start: node.selectionStart, end: node.selectionEnd });
		// 合成期间保留历史栈顶作为起点，临时拼音只更新预览，取消时可直接复用原快照。
		function startComposition() {
			const base = history[historyIndex]!;
			composition ??= { base, range: selection(), current: base };
		}
		function composed({ base, range }: Composition): Snapshot {
			const text = node.value;
			if (text === base.text && range.value === text) return base;
			return { text, origins: editedOrigins(base, text, null, range) };
		}
		function endComposition() {
			if (!composition) return;
			const final = composed(composition);
			if (final !== composition.base) push(final);
			composition = pending = undefined;
		}
		function beforeInput(event: InputEvent) {
			if (event.isComposing || event.inputType === 'insertCompositionText') startComposition();
			pending = { ...selection(), inputType: event.inputType };
		}
		function input(event: Event) {
			const before = pending;
			pending = undefined;
			const type = (event as InputEvent).inputType || before?.inputType;
			if (type === 'historyUndo' || type === 'historyRedo') {
				composition = undefined;
				restore(node.value, type === 'historyUndo' ? -1 : 1);
			} else if (composition) {
				composition.current = composed(composition);
			} else {
				replace(node.value, before ? node.selectionEnd : node.selectionStart, before);
			}
		}
		node.addEventListener('compositionstart', startComposition);
		node.addEventListener('compositionend', endComposition);
		node.addEventListener('beforeinput', beforeInput);
		node.addEventListener('input', input);
		return {
			destroy() {
				node.removeEventListener('compositionstart', startComposition);
				node.removeEventListener('compositionend', endComposition);
				node.removeEventListener('beforeinput', beforeInput);
				node.removeEventListener('input', input);
				history.length = 0;
				composition = pending = undefined;
			},
		};
	}

	function read(value: string) {
		const current = composition?.current ?? history[historyIndex];
		if (!current?.origins) return;
		if (value === current.text) return current.origins.slice();
		if (value !== current.text.trim()) return;
		const offset = current.text.length - current.text.trimStart().length;
		return current.origins.slice(offset, offset + value.length);
	}

	return { track, replace, read };
}
