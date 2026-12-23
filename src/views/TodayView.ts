// 右侧栏「今天」（界面稿：日记体系-今天的日记和侧栏.png、侧栏-右键选显示哪几块.png）。
import { ItemView, type HoverParent, type HoverPopover, type Menu, type WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import Today from './today/Today.svelte';
import { t } from '../i18n';
import type LexDaysPlugin from '../main';
import type { BlockKey } from '../settings/tab';

export const TODAY_VIEW = 'lexdays-today';
/** 新手引导里摆给人看的输入框：按了哪个按钮、打了什么字、点了哪个表情；press 是此刻正在点的那个（模式按钮、表情、保存）。只是显示，不保存。 */
export interface ComposerPreview { mode: 'memo' | 'task' | 'summary'; text: string; mood?: number; press?: 'mode' | 'mood' | 'send' }

// 和界面稿 MODULES 同序，收集箱排在习惯下方
const BLOCKS: [BlockKey, string, string][] = [
	['todo', '待办', 'list-checks'],
	['habit', '习惯', 'repeat'],
	['inbox', '收集箱', 'inbox'],
	['stickers', '贴纸', 'sticker'],
	['notes', '快速笔记', 'pencil'],
];

export class TodayView extends ItemView implements HoverParent {
	/** 快速笔记里的链接悬停预览挂在这里 */
	hoverPopover: HoverPopover | null = null;
	private component: (Record<string, unknown> & { previewComposer: (next: ComposerPreview | null) => void }) | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: LexDaysPlugin) {
		super(leaf);
	}

	getViewType(): string { return TODAY_VIEW; }
	getDisplayText(): string { return t('今天'); }
	getIcon(): string { return 'calendar-days'; }

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass('lp-today-host');
		this.component = mount(Today, { target: this.contentEl, props: { plugin: this.plugin, view: this } }) as Record<string, unknown> & { previewComposer: (next: ComposerPreview | null) => void };
		this.register(this.plugin.attachZoomWheel(this.contentEl, 'sideZoom'));
	}

	/** 新手引导：输入框摆成某个样子给人看；null＝恢复。只换显示，不写笔记。 */
	previewComposer(next: ComposerPreview | null): void { this.component?.previewComposer(next); }

	async onClose(): Promise<void> {
		if (this.component) await unmount(this.component);
		this.component = null;
	}

	/** 右键侧栏标签：勾选显示哪几块（和文件列表「排序」菜单的勾一样） */
	onPaneMenu(menu: Menu, source: string): void {
		const s = this.plugin.settings;
		for (const [k, name, ic] of BLOCKS) {
			menu.addItem((i) => i.setSection('lexdays').setTitle(t(name)).setIcon(ic).setChecked(s.blocks[k])
				.onClick(async () => { s.blocks[k] = !s.blocks[k]; await this.plugin.saveSettings(); }));
		}
		menu.addItem((i) => i.setSection('lexdays-settings').setTitle(t('随便翻一天')).setIcon('shuffle')
			.onClick(() => void this.plugin.randomPastDay()));
		menu.addItem((i) => i.setSection('lexdays-settings').setTitle(t('手账设置')).setIcon('settings-2')
			.onClick(() => this.plugin.openSettings()));
		super.onPaneMenu(menu, source);
	}
}
