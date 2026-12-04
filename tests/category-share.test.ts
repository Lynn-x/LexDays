import { describe, expect, it } from 'vitest';
import { defaultCategories } from '../src/domain/category';
import { weekShare } from '../src/domain/share';
const categories = defaultCategories('zh');
const [work, life, personal] = categories;

describe('周分类时间占比', () => {
	it('按分类配置顺序、独立 id 聚合，共用色槽也不合并；缺结束按一小时', () => {
		const cs = categories.map((c) => ({ ...c, color: 'blue' as const }));
		const items = [{ startMin: 0, endMin: 120, category: work! }, { startMin: 120, category: life! }, { startMin: 180, category: null }];
		const before = structuredClone(items);
		expect(weekShare(items, cs)).toEqual([
			{ id: '工作', name: '工作', color: 'blue', minutes: 120, percent: 50 },
			{ id: '生活', name: '生活', color: 'blue', minutes: 60, percent: 25 },
			{ id: null, name: '其他', color: 'gray', minutes: 60, percent: 25 },
		]); expect(items).toEqual(before);
	});
	it('无分类事项、无时长、无配置均隐藏', () => {
		expect(weekShare([{ startMin: 0, category: null }], categories)).toEqual([]);
		expect(weekShare([], categories)).toEqual([]);
		expect(weekShare([{ startMin: 0, category: work! }], [])).toEqual([]);
	});
	it.each([NaN, Infinity, -1, 0])('无效或非正时长 %s 不参与', (endMin) => {
		expect(weekShare([{ startMin: 0, endMin, category: work! }, { startMin: 10, endMin: 70, category: life! }], categories))
			.toMatchObject([{ id: '生活', minutes: 60, percent: 100 }]);
	});
	it('三等份最大余数法补齐 100%，重叠分别累计', () => {
		const share = weekShare([work!, life!, personal!].map((category) => ({ startMin: 0, endMin: 60, category })), categories);
		expect(share.map((s) => s.percent)).toEqual([33.4, 33.3, 33.3]);
		expect(share.reduce((n, s) => n + Math.round(s.percent * 10), 0)).toBe(1000);
	});
	it('重命名、更换色槽读取当前配置，删去配置的事项归其他', () => {
		const cs = [{ ...work!, name: '办公', color: 'gray' as const }];
		expect(weekShare([{ startMin: 0, category: work! }, { startMin: 0, category: life! }], cs)).toMatchObject([
			{ id: '工作', name: '办公', color: 'gray', minutes: 60, percent: 50 }, { id: null, minutes: 60, percent: 50 },
		]);
	});
});
