// 命令「记一条快速笔记」弹窗：复用 Composer，回车保存成功后自动关闭。
import { modalKeyboard } from '../keyboard';
import { type App, Modal } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LexDaysPlugin from '../../main';
import { t } from '../../i18n';
import Composer from './Composer.svelte';

export class QuickNoteModal extends Modal {
	private component: Record<string, unknown> | null = null;
	constructor(app: App, private plugin: LexDaysPlugin) { super(app); this.modalEl?.addClass('lp-modal'); }
	private offKeyboard: (() => void) | null = null;
	onOpen(): void {
		this.setTitle(t('记一条快速笔记'));
		this.offKeyboard = modalKeyboard(this.modalEl);
		this.component = mount(Composer, {
			target: this.contentEl,
			props: { plugin: this.plugin, onSaved: () => this.close() },
		});
		window.setTimeout(() => this.contentEl.querySelector('textarea')?.focus(), 0);
	}
	onClose(): void {
		this.offKeyboard?.();
		this.offKeyboard = null;
		if (this.component) void unmount(this.component);
		this.component = null;
		this.contentEl.empty();
	}
}
