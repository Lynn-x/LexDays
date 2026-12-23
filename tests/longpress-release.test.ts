// 长按唤出菜单后，这一次触摸的松手不能点中菜单项（12-22 审查：长按待办松手直接开始了 25 分钟专注）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { guardRelease, longpress } from '../src/views/shared';

const touch = (type: string, id = 1) => Object.assign(new Event(type, { cancelable: true }), { pointerType: 'touch', pointerId: id, clientX: 20, clientY: 600 });
const plain = (type: string) => new Event(type, { cancelable: true });

describe('长按松手不误选菜单项', () => {
	beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('window', globalThis); });
	afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

	it('拦下抬手前后的 pointerup / touchend / mouse* / click，抬手 350ms 后恢复', () => {
		const doc = new EventTarget();
		const picked = vi.fn();
		const lifted = vi.fn();
		guardRelease(doc as unknown as Document, 1, lifted);
		doc.addEventListener('click', picked);
		for (const type of ['pointerup', 'touchend', 'mousedown', 'mouseup', 'click']) {
			const ev = type === 'pointerup' ? touch(type) : plain(type);
			doc.dispatchEvent(ev);
			expect(ev.defaultPrevented).toBe(true);
		}
		expect(picked).not.toHaveBeenCalled();
		expect(lifted).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(349);
		doc.dispatchEvent(plain('click'));
		expect(picked).not.toHaveBeenCalled();
		vi.advanceTimersByTime(2);
		doc.dispatchEvent(plain('click'));
		expect(picked).toHaveBeenCalledTimes(1);
	});

	it('别的手指抬起不算；一直不抬手，4 秒后也会放开', () => {
		const doc = new EventTarget();
		const picked = vi.fn();
		guardRelease(doc as unknown as Document, 1);
		doc.addEventListener('click', picked);
		doc.dispatchEvent(touch('pointerup', 2));
		vi.advanceTimersByTime(500);
		doc.dispatchEvent(plain('click'));
		expect(picked).not.toHaveBeenCalled();
		vi.advanceTimersByTime(4000);
		doc.dispatchEvent(plain('click'));
		expect(picked).toHaveBeenCalledTimes(1);
	});

	it('longpress：500ms 唤出菜单，松手那一下点不中菜单项，重新点一次才选中', () => {
		const doc = new EventTarget();
		const node = Object.assign(new EventTarget(), { ownerDocument: doc });
		const choose = vi.fn();
		// 菜单从屏幕底部升起，菜单项的点击挂在文档上
		const open = vi.fn(() => { doc.addEventListener('click', choose); });
		longpress(node as unknown as HTMLElement, open);
		node.dispatchEvent(touch('pointerdown'));
		vi.advanceTimersByTime(500);
		expect(open).toHaveBeenCalledTimes(1);
		// 手指在菜单项上抬起：pointerup、touchend、兼容的 mouse 事件、click 全部落在菜单上
		for (const type of ['pointerup', 'touchend', 'mousedown', 'mouseup', 'click']) doc.dispatchEvent(type === 'pointerup' ? touch(type) : plain(type));
		expect(choose).not.toHaveBeenCalled();
		vi.advanceTimersByTime(400);
		doc.dispatchEvent(plain('click'));
		expect(choose).toHaveBeenCalledTimes(1);
	});

	it('短按（不到 500ms）不拦，普通点按照常', () => {
		const doc = new EventTarget();
		const node = Object.assign(new EventTarget(), { ownerDocument: doc });
		const open = vi.fn();
		const tap = vi.fn();
		doc.addEventListener('click', tap);
		longpress(node as unknown as HTMLElement, open);
		node.dispatchEvent(touch('pointerdown'));
		vi.advanceTimersByTime(200);
		node.dispatchEvent(touch('pointerup'));
		doc.dispatchEvent(plain('click'));
		expect(open).not.toHaveBeenCalled();
		expect(tap).toHaveBeenCalledTimes(1);
	});
});
