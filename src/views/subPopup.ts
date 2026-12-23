// 月视图、时间轴这类紧凑格子里右键「添加子任务」：在点的位置浮出一个单行输入气泡，不弹对话框。
// 回车写入并清空，可接着写下一条；Esc 或点到别处收起（点别处时还没回车的字照样写进去）。
import type LexDaysPlugin from '../main';
import type { Task } from '../data/index';
import { t } from '../i18n';
import { keyboardTop } from './keyboard';

const margin = 6;

/** 先试紧邻原行的位置，放不下时继续向外找。只在视口内比较可见控件的中心。 */
function placePopup(anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, pop: DOMRect, win: Window, container: Element, editors: DOMRect[]) {
	const { width, height } = pop;
	const controls = [];
	for (const control of container.querySelectorAll('button:not(.lp-sub-pop *), input:not(.lp-sub-pop *)')) {
		const r = control.getBoundingClientRect();
		const x = r.left + r.width / 2, y = r.top + r.height / 2;
		if (r.width && r.height && r.right > 0 && r.left < win.innerWidth && r.bottom > 0 && r.top < win.innerHeight) controls.push({ x, y, rect: r });
	}
	const centers: { x: number; y: number }[] = [...controls];
	centers.push({ x: (anchor.left + anchor.right) / 2, y: (anchor.top + anchor.bottom) / 2 });
	const clamp = (v: number, max: number) => Math.max(margin, Math.min(v, max - margin));
	let best = { left: margin, top: margin, overlap: Infinity, covered: Infinity, distance: Infinity };
	const positions = [4, height + 4, height * 2 + 4].flatMap((gap) => [anchor.top - height - gap, anchor.bottom + gap]);
	for (const r of editors) positions.push(r.top - height - margin, r.bottom + margin);
	const xs = [anchor.left, anchor.right - width, anchor.left + 32, anchor.right + 4, anchor.left - width - 4];
	for (const left of new Set(xs.map((x) => clamp(x, win.innerWidth - width)))) {
		// 放大后原行可能已滚出视口。此时从控件两侧找空隙，避免所有锚点候选都挤在底边。
		const ys = [...positions];
		for (const { rect } of controls) {
			if (rect.right > left && rect.left < left + width) ys.push(rect.top - height - margin, rect.bottom + margin);
		}
		// 上下只在键盘上沿以上找位置（第九轮：浮层直接挂在屏幕上，外面没有能滚的页面，键盘一升就盖住输入框）
		for (const top of new Set(ys.map((y) => clamp(y, keyboardTop(win) - height)))) {
			const overlap = editors.filter((r) => r.right > left && r.left < left + width && r.bottom > top && r.top < top + height).length;
			const covered = centers.filter((p) => p.x >= left && p.x <= left + width && p.y >= top && p.y <= top + height).length;
			const distance = Math.abs(left - anchor.left) + Math.min(Math.abs(top + height - anchor.top), Math.abs(top - anchor.bottom));
			if (overlap < best.overlap || (overlap === best.overlap && (covered < best.covered || (covered === best.covered && distance < best.distance)))) {
				best = { left, top, overlap, covered, distance };
			}
		}
	}
	return best;
}

export function subPopup(plugin: LexDaysPlugin, task: Task, pos: { x: number; y: number }): void {
	const doc = activeDocument;
	const win = doc.defaultView ?? window;
	const hit = doc.elementFromPoint(pos.x, pos.y);
	const anchor = hit?.closest('.lp-pc-task, .lp-row, .lp-task') ?? hit;
	const host = hit?.closest('.lp-view, .lp-today');
	const container = hit?.closest('.lp-pj, .lp-view, .lp-today, .workspace-leaf-content') ?? doc.body;
	const box = doc.body.createDiv({ cls: 'lp-sub-pop' });
	const input = box.createEl('input', { type: 'text', cls: 'lp-sub-pop-in', attr: {
		placeholder: t('子任务'),
		'aria-label': t('添加子任务'),
	} });
	const bounds = { boxSizing: 'border-box', maxWidth: '100%' };
	input.setCssStyles(bounds);
	// 浏览器会先缩小视口、后派发 resize，事件送达之前也要让输入框留在界内。
	const popupBounds = { ...bounds, width: 'max-content', maxWidth: `calc(100vw - ${2 * margin}px)` };
	box.setCssStyles(popupBounds);
	const observer = new win.MutationObserver(update);
	function otherEditor() {
		const active = doc.activeElement as HTMLElement | null;
		return active && active !== input && (active.isContentEditable
			|| active.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"])')) ? active : null;
	}
	function update() {
		if (host) {
			const css = win.getComputedStyle(anchor?.isConnected ? anchor : host);
			box.setCssProps({ '--lp-k': css.getPropertyValue('--lp-k').trim(), '--font-ui-medium': css.getPropertyValue('--font-ui-medium').trim() });
		}
		const rect = anchor?.isConnected ? anchor.getBoundingClientRect() : { left: pos.x, right: pos.x, top: pos.y, bottom: pos.y };
		const size = box.getBoundingClientRect();
		const editors = new Set<Element>(doc.querySelectorAll('.lp-sub-pop-in'));
		editors.delete(input);
		const active = otherEditor();
		if (active) editors.add(active);
		const { left, top } = placePopup(rect, size, win, container, [...editors].map((el) => el.getBoundingClientRect()));
		box.setCssStyles({
			left: `clamp(${margin}px, ${left}px, 100vw - ${size.width + margin}px)`,
			// 键盘升起时宿主改 --keyboard-height，这里的上限跟着变，不用等 resize
			top: `clamp(${margin}px, ${top}px, 100vh - ${size.height + margin}px - var(--keyboard-height, 0px))`,
		});
	}
	function watch() {
		win.addEventListener('resize', update);
		win.addEventListener('scroll', update, true);
		const ancestors = new Set([doc.documentElement, doc.body, host]);
		for (let el = anchor; el; el = el.parentElement) ancestors.add(el);
		for (const el of ancestors) {
			if (el) observer.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
		}
		update();
	}
	watch();

	const add = (text: string): boolean | void | Promise<boolean | void> => plugin.actions.addSubtask(task, text);
	const queue: string[] = [];
	let busy = false, closing = false, dismissed = false;
	let submitted: string | undefined;
	let draft = '';
	function close() {
		dismissed = true;
		win.removeEventListener('resize', update);
		win.removeEventListener('scroll', update, true);
		observer.disconnect();
		box.remove();
	}
	async function submit(blur: boolean) {
		if (dismissed) return;
		closing = blur;
		const value = input.value;
		if (value.trim() && value !== submitted) {
			// 文字留到保存成功。选中后可直接键入下一条，连续回车或随后失焦不重复提交。
			if (busy) queue.push(value);
			else queue.unshift(value);
			submitted = value;
			if (!blur) input.select();
		}
		if (busy) return;
		busy = true;
		// Esc 只收起输入框。已经回车确认的条目仍须逐条保存。
		while (queue.length) {
			const next = queue.shift()!;
			let saved = false;
			try { saved = await add(next.trim()) !== false; }
			catch (error) { console.error('LexDays:', error); }
			if (!saved) {
				// 失败的这一条留在原处重试，后续已提交的条目及尚未回车的草稿也都保留。
				if (submitted === undefined && input.value) draft = input.value;
				submitted = undefined;
				input.value = next;
				busy = false;
				if (dismissed && container.isConnected) {
					dismissed = false;
					doc.body.appendChild(box);
					watch();
				}
				// 恢复旧稿不能让另一个编辑器失焦，失焦可能直接提交用户尚未写完的内容。
				if (!dismissed && !closing && !otherEditor()) {
					input.focus();
					input.select();
				}
				return;
			}
		}
		busy = false;
		if (dismissed) return;
		if (submitted === input.value) {
			input.value = draft;
			draft = '';
			submitted = undefined;
		}
		if (closing && !input.value.trim()) close();
	}
	input.addEventListener('input', () => { submitted = undefined; });
	input.addEventListener('keydown', (e) => {
		if (e.isComposing) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			void submit(false);
		}
		if (e.key === 'Escape') { e.preventDefault(); draft = input.value = ''; close(); }
	});
	// 菜单收起时会把焦点还回去：等它收完再聚焦，再开始听失焦
	win.setTimeout(() => {
		if (dismissed) return;
		input.focus();
		input.addEventListener('blur', () => { void submit(true); });
	}, 0);
}
