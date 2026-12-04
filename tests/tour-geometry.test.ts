import { describe, expect, it } from 'vitest';
import { avoidRects, clampRect, holePath, mergeHoles, paddedHole, placePopover, sameRect, unionRects } from '../src/tour/geometry';
import type { Side } from '../src/tour/types';

describe('新手引导几何', () => {
	const viewport = { width: 1000, height: 800 };
	it('空矩形与跨两页三天的并集', () => {
		expect(unionRects([])).toBeNull();
		expect(unionRects([{ x: 10, y: 20, width: 100, height: 90 }, { x: 130, y: 18, width: 100, height: 95 }, { x: 230, y: 20, width: 100, height: 90 }])).toEqual({ x: 10, y: 18, width: 320, height: 95 });
	});
	it('目标外扩六像素，超大钟点栏裁到视口八像素内', () => {
		expect(paddedHole({ x: 100, y: 100, width: 80, height: 60 }, viewport)).toEqual({ x: 94, y: 94, width: 92, height: 72 });
		expect(clampRect({ x: -50, y: -100, width: 2000, height: 1800 }, viewport)).toEqual({ x: 8, y: 8, width: 984, height: 784 });
		expect(clampRect({ x: 1200, y: 900, width: 10, height: 10 }, viewport)).toEqual({ x: 992, y: 792, width: 0, height: 0 });
		expect(clampRect({ x: 0, y: 0, width: 5, height: 5 }, { width: 4, height: 4 })).toEqual({ x: 2, y: 2, width: 0, height: 0 });
	});
	it('evenodd 路径有外框和闭合圆角洞，半径不超过短边一半', () => {
		expect(holePath(viewport, null)).toBe('M0 0H1000V800H0Z');
		expect(holePath(viewport, { x: 10, y: 20, width: 30, height: 20 }, 6)).toBe('M0 0H1000V800H0Z M16 20H34A6 6 0 0 1 40 26V34A6 6 0 0 1 34 40H16A6 6 0 0 1 10 34V26A6 6 0 0 1 16 20Z');
		expect(holePath(viewport, { x: 0, y: 0, width: 8, height: 2 }, 6)).toContain('A1 1');
		expect(holePath(viewport, { x: 0, y: 0, width: 0, height: 2 })).toBe(holePath(viewport, null));
	});
	it.each(['left', 'right', 'top', 'bottom'] as Side[])('四向首选 %s 有空间时保留', (side) => {
		const pos = placePopover({ x: 400, y: 350, width: 100, height: 100 }, { width: 200, height: 100 }, viewport, side);
		expect(pos.side).toBe(side);
		if (side === 'left') expect(pos.x + pos.width).toBe(388);
		if (side === 'right') expect(pos.x).toBe(512);
		if (side === 'top') expect(pos.y + pos.height).toBe(338);
		if (side === 'bottom') expect(pos.y).toBe(462);
	});
	it.each([
		['left', 'right', 10, 350], ['right', 'left', 900, 350], ['top', 'bottom', 400, 10], ['bottom', 'top', 400, 700],
	] as const)('首选 %s 放不下先回退对面 %s', (preferred, side, x, y) => {
		expect(placePopover({ x, y, width: 80, height: 80 }, { width: 200, height: 150 }, viewport, preferred).side).toBe(side);
	});
	it('左右都不足时回退上下，四面不足仍夹在边界里', () => {
		expect(placePopover({ x: 200, y: 350, width: 600, height: 80 }, { width: 300, height: 150 }, viewport, 'left').side).toBe('bottom');
		const pos = placePopover({ x: 0, y: 0, width: 1000, height: 800 }, { width: 2000, height: 1200 }, viewport, 'left');
		expect(pos).toMatchObject({ x: 8, y: 8, width: 984, height: 784 });
	});
	it('手机底部卡片与上方卡片，半像素稳定容差', () => {
		expect(placePopover({ x: 100, y: 40, width: 50, height: 100 }, { width: 320, height: 200 }, viewport, 'left', true)).toMatchObject({ x: 8, y: 592, width: 984, side: 'bottom' });
		expect(placePopover({ x: 100, y: 600, width: 50, height: 100 }, { width: 320, height: 200 }, viewport, 'right', true)).toMatchObject({ x: 8, y: 8, side: 'top' });
		expect(sameRect({ x: 1, y: 1, width: 10, height: 10 }, { x: 1.5, y: 1, width: 10, height: 10 })).toBe(true);
		expect(sameRect({ x: 1, y: 1, width: 10, height: 10 }, { x: 1.51, y: 1, width: 10, height: 10 })).toBe(false);
	});
});

describe('多个洞', () => {
	const viewport = { width: 1000, height: 800 };
	it('holePath 接受一组洞，每个洞一段路径；空洞跳过', () => {
		const path = holePath(viewport, [{ x: 10, y: 20, width: 30, height: 20 }, { x: 10, y: 200, width: 30, height: 20 }, { x: 0, y: 0, width: 0, height: 5 }], 6);
		expect(path.match(/M/g)).toHaveLength(3); expect(path.startsWith('M0 0H1000V800H0Z M16 20')).toBe(true); expect(path).toContain('M16 200');
		expect(holePath(viewport, [], 6)).toBe(holePath(viewport, null));
	});
	it('mergeHoles：隔得开的各留一个，挨着或叠着的并成一个，连环挨着的并到底', () => {
		const a = { x: 0, y: 0, width: 100, height: 50 }, far = { x: 0, y: 300, width: 100, height: 50 };
		expect(mergeHoles([a, far])).toEqual([a, far]);
		expect(mergeHoles([a, { x: 0, y: 54, width: 100, height: 50 }])).toEqual([{ x: 0, y: 0, width: 100, height: 104 }]);
		expect(mergeHoles([a, { x: 50, y: 20, width: 100, height: 50 }])).toEqual([{ x: 0, y: 0, width: 150, height: 70 }]);
		expect(mergeHoles([a, far, { x: 0, y: 56, width: 100, height: 240 }])).toEqual([{ x: 0, y: 0, width: 100, height: 350 }]);
		expect(mergeHoles([a, { x: 0, y: 0, width: 0, height: 0 }])).toEqual([a]);
	});
	it('气泡压住另一块要看的地方就上下挪开，挑离原位近的一边；两边都放不下、或本来没压住就不动', () => {
		const pos = { x: 400, y: 300, width: 300, height: 200, side: 'left' as const };
		expect(avoidRects(pos, [], viewport)).toBe(pos);
		expect(avoidRects(pos, [{ x: 0, y: 0, width: 100, height: 100 }], viewport)).toBe(pos);
		expect(avoidRects(pos, [{ x: 500, y: 100, width: 200, height: 300 }], viewport)).toEqual({ ...pos, y: 412 });
		expect(avoidRects(pos, [{ x: 500, y: 420, width: 200, height: 300 }], viewport)).toEqual({ ...pos, y: 208 });
		// 上面放不下就去下面
		expect(avoidRects({ ...pos, y: 60 }, [{ x: 500, y: 100, width: 200, height: 300 }], viewport)).toEqual({ ...pos, y: 412 });
		expect(avoidRects(pos, [{ x: 500, y: 150, width: 200, height: 500 }], viewport)).toBe(pos);
		// 挪开后不能又压住另一块
		expect(avoidRects(pos, [{ x: 500, y: 250, width: 200, height: 200 }, { x: 420, y: 20, width: 100, height: 100 }], viewport)).toEqual({ ...pos, y: 462 });
	});
});
