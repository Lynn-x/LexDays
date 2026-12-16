// 月视图、时间轴这类紧凑格子里右键「添加子任务」：在点的位置浮出一个单行输入气泡，不弹对话框。
// 回车写入并清空，可接着写下一条；Esc 或点到别处收起（点别处时还没回车的字照样写进去）。
import type LexDaysPlugin from '../main';
import type { Task } from '../data/index';
import { t } from '../i18n';

export function subPopup(plugin: LexDaysPlugin, task: Task, pos: { x: number; y: number }): void {
	const doc = activeDocument;
	const box = doc.body.createDiv({ cls: 'lp-sub-pop' });
	// 浮层挂在 body 上：从点的地方抄手账的缩放倍数过来，字号跟所在视图一致
	const host = doc.elementFromPoint(pos.x, pos.y)?.closest('.lp-view, .lp-today');
	const k = host ? (doc.defaultView ?? window).getComputedStyle(host).getPropertyValue('--lp-k').trim() : '';
	if (k) box.setCssProps({ '--lp-k': k });
	const input = box.createEl('input', { type: 'text', cls: 'lp-sub-pop-in', attr: {
		placeholder: t('子任务'),
		'aria-label': t('添加子任务'),
	} });
	const width = doc.documentElement.clientWidth;
	const height = doc.documentElement.clientHeight;
	const left = Math.max(4, Math.min(width - box.offsetWidth - 4, pos.x));
	// 放在点的那一行下面一点，不盖住这条待办自己
	const top = Math.max(4, Math.min(height - box.offsetHeight - 4, pos.y + 14));
	box.setCssStyles({ left: `${left}px`, top: `${top}px` });

	let closed = false;
	const add = (text: string) => plugin.actions.addSubtask(task, text);
	function close() {
		if (closed) return;
		closed = true;
		const rest = input.value.trim();
		box.remove();
		if (rest) void add(rest);
	}
	input.addEventListener('keydown', (e) => {
		if (e.isComposing) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			const v = input.value.trim();
			input.value = '';
			if (v) void add(v);
		}
		if (e.key === 'Escape') { e.preventDefault(); input.value = ''; close(); }
	});
	// 菜单收起时会把焦点还回去：等它收完再聚焦，再开始听失焦
	(doc.defaultView ?? window).setTimeout(() => {
		input.focus();
		input.addEventListener('blur', close);
	}, 0);
}
