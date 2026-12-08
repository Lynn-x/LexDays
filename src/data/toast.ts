// 底部提示带「撤销」（日记模板设计第八节；惯例：Gmail、Material Snackbar）。一次只显示一条，几秒后自己消失。
import { t } from '../i18n';

let current: { el: HTMLElement; timer: number } | null = null;

export function hideToast(): void {
	if (!current) return;
	window.clearTimeout(current.timer);
	current.el.remove();
	current = null;
}

export function showToast(message: string, undo?: () => void | Promise<void>, ms = 6000, actionLabel = t('撤销')): void {
	hideToast();
	const el = activeDocument.body.createDiv({ cls: 'lp-toast' });
	el.setAttr('role', 'status');
	el.createSpan({ cls: 'lp-toast-msg', text: message });
	if (undo) {
		const btn = el.createEl('button', { cls: 'lp-toast-undo', text: actionLabel });
		btn.addEventListener('click', () => {
			hideToast();
			void undo();
		});
	}
	current = { el, timer: window.setTimeout(hideToast, ms) };
}
