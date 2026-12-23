import { expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { layoutGroup, fontsGroup } from '../src/settings/look';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';

it('三个缩放滑块只用 1.13.0 声明支持的选项', () => {
	const groups = [layoutGroup(), fontsGroup(() => DEFAULT_SETTINGS, {} as never)];
	const sliders = groups.flatMap(g => 'items' in g ? g.items : []).flatMap(item =>
		item && 'control' in item && item.control?.type === 'slider' ? [item.control] : []);
	expect(sliders.map(s => s.key)).toEqual(['mainZoom', 'sideZoom', 'inkScale']);
	for (const control of sliders) expect(control).not.toHaveProperty('displayFormat');
});
