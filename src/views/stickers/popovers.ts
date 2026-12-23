import { Menu } from 'obsidian';
import { mount, unmount } from 'svelte';
import type { PhotoInput } from '../../data/stickers/ingest';
import { showToast } from '../../data/toast';
import type { StickerEdgeStyle, StickerItem } from '../../domain/stickers';
import { t } from '../../i18n';
import type LexDaysPlugin from '../../main';
import { openLine, type MenuTrigger } from '../shared';
import DayStickerPicker from './DayStickerPicker.svelte';
import { StickerEditModal } from './StickerEditModal';
import { StickerDateModal, UndatedPhotoModal } from './UndatedPhotoModal';
import { chooseStickerFiles, clampPopover, copyZoomFromHost } from './shared';

let activeCleanup: (() => void) | null = null;

export function closeActiveStickerPopover(): void {
	if (!activeCleanup) return;
	const fn = activeCleanup;
	activeCleanup = null;
	fn();
}

type PopoverAnchor = MenuTrigger | HTMLElement | DOMRect;

function resolveAnchor(anchor: PopoverAnchor): { rect: { x: number; y: number; width?: number; height?: number }; hostEl?: Element | null; doc?: Document } {
	if ('getBoundingClientRect' in anchor) {
		const r = anchor.getBoundingClientRect();
		return { rect: { x: r.left, y: r.top, width: r.width, height: r.height }, hostEl: anchor, doc: anchor.ownerDocument };
	}
	if ('left' in anchor && 'top' in anchor && 'width' in anchor && 'height' in anchor) {
		return { rect: { x: anchor.left, y: anchor.top, width: anchor.width, height: anchor.height } };
	}
	if ('clientX' in anchor && typeof anchor.clientX === 'number') {
		const target = anchor.target as Element | null;
		return { rect: { x: anchor.clientX, y: anchor.clientY }, hostEl: target, doc: anchor.view?.document ?? target?.ownerDocument };
	}
	return { rect: { x: (anchor as { x: number }).x, y: (anchor as { y: number }).y } };
}

function mountFloatingPopover(
	doc: Document,
	cls: string,
	anchor: PopoverAnchor,
	render: (box: HTMLElement, close: () => void, hostEl: Element | null) => Record<string, unknown>,
): void {
	closeActiveStickerPopover();
	const info = resolveAnchor(anchor);
	const targetDoc = info.doc ?? doc;
	const win = targetDoc.defaultView ?? window;
	const box = targetDoc.body.createDiv({ cls: `lp-stk-pop ${cls}` });
	box.setAttr('role', 'dialog');
	copyZoomFromHost(box, targetDoc, info.hostEl, { x: info.rect.x, y: info.rect.y });

	let closed = false;
	let instance: Record<string, unknown> | null = null;
	const onPointerDown = (e: Event) => {
		const node = e.target as Node | null;
		if (node && box.contains(node)) return;
		if (info.hostEl && node && info.hostEl.contains(node)) return;
		close();
	};
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			close();
		}
	};
	// 有的手机升键盘时把屏幕压短（发 resize）：浮层里正在输入就不关（第九轮）
	const onResize = () => { if (!box.contains(targetDoc.activeElement)) close(); };

	function close() {
		if (closed) return;
		closed = true;
		if (activeCleanup === close) activeCleanup = null;
		targetDoc.removeEventListener('pointerdown', onPointerDown, true);
		targetDoc.removeEventListener('keydown', onKeyDown, true);
		win.removeEventListener('resize', onResize);
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		box.remove();
	}

	activeCleanup = close;
	instance = render(box, close, info.hostEl ?? null);
	clampPopover(box, info.rect, targetDoc);
	win.setTimeout(() => {
		if (closed) return;
		clampPopover(box, info.rect, targetDoc);
		targetDoc.addEventListener('pointerdown', onPointerDown, true);
		targetDoc.addEventListener('keydown', onKeyDown, true);
		win.addEventListener('resize', onResize);
	}, 0);
}

export async function importStickerFiles(
	plugin: LexDaysPlugin,
	files: readonly (PhotoInput | Blob)[],
	opts: { date?: string; label?: string; edgeStyle?: StickerEdgeStyle } = {},
	host?: Element | null,
): Promise<void> {
	if (!files.length || !plugin.stickers) return;
	const result = await plugin.stickers.importPhotosBatch(files, opts);
	if (result.undated.length > 0) {
		new UndatedPhotoModal(plugin, result.undated, { label: opts.label, edgeStyle: opts.edgeStyle }, host).open();
	} else if (result.added.length === 0) {
		if (result.duplicates.length > 0) showToast(t('已跳过 {n} 张重复照片', { n: result.duplicates.length }));
		else if (result.unreadable.length > 0 || result.failed.length > 0) showToast(t('无法读取图片'));
	}
}

export function openStickerEditModal(plugin: LexDaysPlugin, item: StickerItem, hostEl?: Element | null): void {
	closeActiveStickerPopover();
	new StickerEditModal(plugin, item, hostEl).open();
}

export function openDayStickerPicker(plugin: LexDaysPlugin, date: string, anchor: PopoverAnchor, doc: Document = activeDocument): void {
	mountFloatingPopover(doc, 'lp-stk-picker', anchor, (box, close) => {
		return mount(DayStickerPicker, {
			target: box,
			props: {
				plugin,
				date,
				onEdit: (item: StickerItem, label: string) => {
					// Copy the zoom before the picker's host is detached. Keep the original label for Writer.
					new StickerEditModal(plugin, item, box, undefined, label).open();
					close();
				},
				onUpload: (label: string) => {
					const targetDoc = box.ownerDocument ?? doc;
					close();
					chooseStickerFiles(targetDoc, (files) => {
						void importStickerFiles(plugin, files, { date, label: label.trim() || undefined });
					});
				},
			},
		});
	});
}

export function openStickerViewer(plugin: LexDaysPlugin, items: StickerItem[], item: StickerItem, host: HTMLElement): void {
	closeActiveStickerPopover();
	new StickerEditModal(plugin, item, host, {
		items,
		add: ({ date }, close) => chooseStickerFiles(host.ownerDocument, (files) => {
			close();
			void importStickerFiles(plugin, files, { date });
		}),
	}).open();
}

export function stickerMenu(plugin: LexDaysPlugin, item: StickerItem, at: MenuTrigger, doc?: Document, hostEl?: Element | null): void {
	const isEvt = typeof (at as MouseEvent).preventDefault === 'function';
	if (isEvt) {
		(at as MouseEvent).preventDefault();
		(at as MouseEvent).stopPropagation();
	}
	const zoomHost = hostEl ?? (isEvt ? (at as MouseEvent).target as Element | null : null);
	const menu = new Menu();
	menu.addItem((i) => i.setTitle(t('编辑贴纸')).setIcon('pencil').onClick(() => {
		openStickerEditModal(plugin, item, zoomHost);
	}));
	menu.addItem((i) => i.setTitle(t('改日期')).setIcon('calendar').onClick(() => {
		closeActiveStickerPopover();
		new StickerDateModal(plugin, item.date, (nextDate) => {
			void plugin.stickers.moveSticker(item, nextDate);
		}, zoomHost).open();
	}));
	menu.addItem((i) => i.setTitle(t('打开原笔记')).setIcon('file-text').onClick(() => {
		closeActiveStickerPopover();
		void openLine(plugin.app, item.path, item.line);
	}));
	menu.addSeparator();
	menu.addItem((i) => i.setTitle(item.dedicated ? t('移出贴纸') : t('移出贴纸（保留原图）')).setIcon('trash-2').setWarning(true).onClick(() => {
		closeActiveStickerPopover();
		void plugin.stickers.removeSticker([item]);
	}));
	if (isEvt) menu.showAtMouseEvent(at as MouseEvent);
	else menu.showAtPosition(at, doc);
}
