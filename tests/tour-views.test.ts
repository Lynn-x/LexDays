import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceLeaf, ViewStateResult } from 'obsidian';
vi.mock('obsidian', async () => ({
	...await import('./support/obsidian'),
	ItemView: class {
		async setState() {}
		constructor(public leaf: WorkspaceLeaf) {}
	},
}));
vi.mock('svelte', () => ({ mount: vi.fn(), unmount: vi.fn() }));
vi.mock('../src/views/planner/Planner.svelte', () => ({ default: {} }));
vi.mock('../src/views/today/Today.svelte', () => ({ default: {} }));

import { PlannerView } from '../src/views/PlannerView';
import { TodayView } from '../src/views/TodayView';
import type LexDaysPlugin from '../src/main';

describe('引导公开视图入口', () => {
	it('setState 只传 mode 也切换，日期保留；非法 mode/date 不覆盖已有值', async () => {
		const view = new PlannerView({} as WorkspaceLeaf, { settings: { defaultView: 'week' } } as LexDaysPlugin);
		const show = vi.fn(); Object.assign(view, { date: '2026-12-04', component: { show } });
		await view.setState({ mode: 'month' }, {} as ViewStateResult);
		expect(view.getState()).toEqual({ date: '2026-12-04', mode: 'month' });
		expect(show).toHaveBeenLastCalledWith({ date: '2026-12-04', mode: 'month' });
		await view.setState({ date: 'bad', mode: 'bad' }, {} as ViewStateResult);
		expect(view.getState()).toEqual({ date: '2026-12-04', mode: 'month' });
	});
	it('临时样式传给组件，既不进 getState 也不改设置，null 清除覆盖', () => {
		const settings = { defaultView: 'week', weekStyle: 'grid' };
		const view = new PlannerView({} as WorkspaceLeaf, { settings } as LexDaysPlugin);
		const show = vi.fn(); Object.assign(view, { component: { show } });
		view.show({ date: '2026-12-04', mode: 'week', weekStyle: 'timeline' });
		expect(show).toHaveBeenLastCalledWith({ date: '2026-12-04', mode: 'week', weekStyle: 'timeline' });
		expect(view.getState()).toEqual({ date: '2026-12-04', mode: 'week' }); expect(settings.weekStyle).toBe('grid');
		view.show({ weekStyle: null }); expect(show).toHaveBeenLastCalledWith({ date: '2026-12-04', mode: 'week', weekStyle: null });
	});
	it('TodayView.previewComposer 把引导要摆的样子交给侧栏组件，null 是恢复；没挂载时也安全', () => {
		const view = new TodayView({} as WorkspaceLeaf, {} as LexDaysPlugin);
		expect(() => view.previewComposer({ mode: 'task', text: '整理本周计划' })).not.toThrow();
		const previewComposer = vi.fn(); Object.assign(view, { component: { previewComposer } });
		view.previewComposer({ mode: 'memo', text: '泡了杯手冲', mood: 5 }); expect(previewComposer).toHaveBeenLastCalledWith({ mode: 'memo', text: '泡了杯手冲', mood: 5 });
		view.previewComposer(null); expect(previewComposer).toHaveBeenLastCalledWith(null);
	});
});
