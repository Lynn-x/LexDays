import { type Modal, TFile } from 'obsidian';
import { createSubscriber } from 'svelte/reactivity';
import type { StickerItem, StickerScale } from '../../domain/stickers';
import type { Stickers } from '../../data/stickers/service';
import type LexDaysPlugin from '../../main';
import { isDragging } from '../drag';

const EMPTY_MAP = new Map<string, StickerItem[]>();

interface StickerSub {
	track: () => void;
	get: () => Map<string, StickerItem[]>;
}

const subscriptions = new WeakMap<Stickers, StickerSub>();

function subscriptionFor(service: Stickers): StickerSub {
	let sub = subscriptions.get(service);
	if (sub) return sub;
	let current = EMPTY_MAP;
	const track = createSubscriber((update) => {
		let initial = true;
		const unsub = service.byDate.subscribe((next) => {
			current = next;
			if (!initial) update();
		});
		initial = false;
		return unsub;
	});
	sub = {
		track,
		get: () => {
			// SSR 下 createSubscriber 不执行 start：同步读取一次当前值，避免空渲染。
			let snap = current;
			if (snap === EMPTY_MAP) {
				const unsub = service.byDate.subscribe((v) => { snap = v; });
				unsub();
			}
			return snap;
		},
	};
	subscriptions.set(service, sub);
	return sub;
}

/** 响应式读取按日期分组的贴纸；兼容 SSR 与未挂载 stickers 服务的测试桩。 */
export function readStickersByDate(plugin: LexDaysPlugin): Map<string, StickerItem[]> {
	const service = plugin.stickers;
	if (!service?.byDate) return EMPTY_MAP;
	const sub = subscriptionFor(service);
	sub.track();
	return sub.get();
}

/** 按 id 生成确定性微倾角（±2.0° ~ ±3.5°）。 */
export function stickerTilt(id: string): number {
	let h = 2166136261;
	for (let i = 0; i < id.length; i++) {
		h ^= id.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	const mag = 2 + (h % 151) / 100;
	return (h & 1) === 0 ? mag : -mag;
}

/** 取库内图片的资源路径（用于加载占位与缩略图）。 */
export function photoResourceUrl(plugin: LexDaysPlugin, photoPath: string): string {
	const file = plugin.app?.vault?.getAbstractFileByPath(photoPath);
	if (!(file instanceof TFile)) return '';
	try {
		return plugin.app.vault.getResourcePath(file);
	} catch {
		return '';
	}
}

const isLatinOnly = (text: string) => /^[\x20-\x7E]+$/.test(text.trim());

export function stickerFontFamily(label: string): string {
	return isLatinOnly(label)
		? 'var(--lp-script), "LexDays Kai", var(--font-interface)'
		: '"LexDays Kai", var(--lp-script), var(--font-interface)';
}

export function resolveStickerFontFamily(label: string, doc: Document | null | undefined, host?: Element | null): string {
	const win = doc?.defaultView;
	const target = host ?? doc?.documentElement;
	const style = win && typeof win.getComputedStyle === 'function' && target
		? win.getComputedStyle(target)
		: null;
	const script = style?.getPropertyValue('--lp-script').trim() ?? '';
	const uiFont = style?.getPropertyValue('--font-interface').trim() ?? '';
	if (isLatinOnly(label)) {
		return script ? `${script}, "LexDays Kai", sans-serif` : '"LexDays Kai", cursive, sans-serif';
	}
	return uiFont ? `"LexDays Kai", ${uiFont}, sans-serif` : '"LexDays Kai", sans-serif';
}

export function stickerBaseFontSize(label: string, maxSide: number, tier: 'lg' | 'md' | 'sm' | 'xs' = 'lg'): number {
	const latin = isLatinOnly(label);
	if (tier === 'md') return latin ? Math.max(22, maxSide * 0.205) : Math.max(16, maxSide * 0.155);
	return latin ? Math.max(18, maxSide * 0.145) : Math.max(12, maxSide * 0.095);
}

const measureCtxCache = new WeakMap<Document, CanvasRenderingContext2D | null>();

function getMeasureCtx(doc: Document | null | undefined): CanvasRenderingContext2D | null {
	if (!doc) return null;
	if (measureCtxCache.has(doc)) return measureCtxCache.get(doc) ?? null;
	try {
		const canvas = doc.createElement('canvas');
		const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
		measureCtxCache.set(doc, ctx);
		return ctx;
	} catch {
		measureCtxCache.set(doc, null);
		return null;
	}
}

export function makeTextMeasurer(doc: Document | null | undefined, fontFamily: string): (text: string, size: number) => number {
	const ctx = getMeasureCtx(doc);
	if (!ctx) return (text, size) => [...text].reduce((sum, ch) => sum + (/[\x20-\x7E]/.test(ch) ? size * 0.55 : size), 0);
	return (text, size) => {
		ctx.font = `${size}px ${fontFamily}`;
		return ctx.measureText(text).width;
	};
}

/** 从某月贴纸中挑选代表贴纸：优先有边缘文字的与不同日期的。 */
export function pickMonthStickers(byDate: Map<string, StickerItem[]>, ym: string, limit = 3): { shown: StickerItem[]; total: number; all: StickerItem[] } {
	const prefix = ym + '-';
	const all: StickerItem[] = [];
	for (const [date, list] of byDate) {
		if (date.startsWith(prefix)) all.push(...list);
	}
	if (!all.length) return { shown: [], total: 0, all };
	all.sort((a, b) => a.date.localeCompare(b.date) || a.line - b.line);
	const ranked = [...all].sort((a, b) => {
		const la = a.label.trim() ? 1 : 0;
		const lb = b.label.trim() ? 1 : 0;
		if (la !== lb) return lb - la;
		return a.date.localeCompare(b.date) || a.line - b.line;
	});
	const shown: StickerItem[] = [];
	const usedDates = new Set<string>();
	for (const item of ranked) {
		if (shown.length >= limit) break;
		if (!usedDates.has(item.date)) {
			shown.push(item);
			usedDates.add(item.date);
		}
	}
	for (const item of ranked) {
		if (shown.length >= limit) break;
		if (!shown.some((s) => s.id === item.id)) shown.push(item);
	}
	return { shown, total: all.length, all };
}

export function hasFileTransfer(dt: DataTransfer | null): boolean {
	if (!dt || isDragging()) return false;
	const types = dt.types;
	if (!types) return false;
	for (let i = 0; i < types.length; i++) {
		if (types[i] === 'Files') return true;
	}
	return false;
}

export function isEditableTarget(target: EventTarget | null): boolean {
	const el = target as HTMLElement | null;
	if (!el || typeof el.closest !== 'function') return false;
	return !!el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
}

export function chooseStickerFiles(doc: Document, onFiles: (files: File[]) => void, accept = 'image/*', multiple = true): void {
	const input = doc.createElement('input');
	input.type = 'file';
	input.accept = accept;
	input.multiple = multiple;
	input.className = 'lp-stk-file-input';
	input.addEventListener('change', () => {
		const list = input.files ? Array.from(input.files) : [];
		input.remove();
		if (list.length) onFiles(list);
	}, { once: true });
	input.addEventListener('cancel', () => input.remove(), { once: true });
	doc.body.appendChild(input);
	input.click();
}

export function copyZoomFromHost(target: HTMLElement, doc: Document, hostEl?: Element | null, fallbackPoint?: { x: number; y: number }): void {
	const win = hostEl?.ownerDocument?.defaultView ?? doc.defaultView;
	const fromEl = hostEl?.closest('.lp-view, .lp-today, .lp-stk-pop, .lp-stk-modal');
	const fromPt = !fromEl && fallbackPoint && typeof doc.elementFromPoint === 'function'
		? doc.elementFromPoint(fallbackPoint.x, fallbackPoint.y)?.closest('.lp-view, .lp-today, .lp-stk-pop, .lp-stk-modal')
		: null;
	const host = fromEl ?? fromPt;
	if (!host) return;
	const computed = win && typeof win.getComputedStyle === 'function'
		? win.getComputedStyle(host).getPropertyValue('--lp-k').trim()
		: '';
	const inline = typeof (host as HTMLElement).style?.getPropertyValue === 'function'
		? (host as HTMLElement).style.getPropertyValue('--lp-k').trim()
		: '';
	const k = computed || inline;
	if (k) target.setCssProps({ '--lp-k': k });
}

export function prepareStickerModal(modal: Modal, host?: Element | null) {
	const doc = host?.ownerDocument ?? modal.modalEl.ownerDocument ?? activeDocument;
	if (modal.containerEl && modal.containerEl.ownerDocument !== doc) doc.body.appendChild(modal.containerEl);
	modal.modalEl.addClass('lp-stk-modal');
	copyZoomFromHost(modal.modalEl, doc, host);
}

export function clampPopover(box: HTMLElement, anchor: { x: number; y: number; width?: number; height?: number }, doc: Document): void {
	const vw = doc.documentElement?.clientWidth || 1280;
	const vh = doc.documentElement?.clientHeight || 800;
	const bw = box.offsetWidth || 260;
	const bh = box.offsetHeight || 220;
	const margin = 8;
	let left = anchor.x;
	if (left + bw + margin > vw) left = Math.max(margin, anchor.x + (anchor.width ?? 0) - bw);
	left = Math.max(margin, Math.min(vw - bw - margin, left));
	let top = anchor.y + (anchor.height ?? 0) + 6;
	if (top + bh + margin > vh) {
		const above = anchor.y - bh - 6;
		top = above >= margin ? above : Math.max(margin, vh - bh - margin);
	}
	box.setCssStyles({ left: `${Math.round(left)}px`, top: `${Math.round(top)}px` });
}

export function formatDownloadSizeMb(files: readonly { bytes: number }[]): string {
	const total = files.reduce((sum, f) => sum + f.bytes, 0);
	return (total / 1_000_000).toFixed(1);
}

/** Available square for the largest stamp. Reserve the arc, tilt, bottom gap and overflow count. */
export function weekStickerSpace(width: number, height: number, em: number, count: number) {
	const max = Math.max(1, Math.min(count, width < 13 * em ? 1 : width < 19 * em ? 2 : 3));
	const inner = width - 2 * em - (count > max ? 2.5 * em : 0);
	const side = Math.floor(Math.min(
		18 * em, (height - em) / 1.28, width * .73, inner / max,
	));
	return { max, side, badge: side < 3.9 * em, label: side >= 6 * em && count === 1 };
}

/** The flex slot excludes date labels and cell padding. Budget in body em, including tilt and +N. */
export function stickerRowSpace(width: number, count: number, monthSizes?: StickerScale[]) {
	const sides = monthSizes ? monthSizes.map(size => ({ sm: 2.35, md: 2.8, lg: 3.2 })[size]) : [1.75, 1.75];
	for (let visible = Math.min(count, 2); visible > 0; visible--) {
		const hidden = count - visible;
		const badge = hidden ? 2.25 + (String(hidden).length - 1) * .6 : 0;
		const available = width - badge - .2;
		if (visible === 1 && monthSizes && available >= 1.75) sides[0] = Math.min(sides[0]!, available);
		if (sides.slice(0, visible).reduce((a, b) => a + b, 0) <= available) return sides.slice(0, visible);
	}
	return [];
}

export function galleryStep(key: string) {
	return key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
}

export function swipeStep(dx: number, dy: number, width: number) {
	if (Math.abs(dx) < Math.min(64, width * .16) || Math.abs(dx) <= Math.abs(dy)) return 0;
	return dx < 0 ? 1 : -1;
}

export function galleryIndex(index: number, step: number, count: number) {
	return Math.max(0, Math.min(count - 1, index + step));
}
