import { describe, expect, it } from 'vitest';
import { defaultCategories } from '../src/domain/category';
import { DEFAULT_SETTINGS, initialSettings, migrateSettings, SETTINGS_VERSION } from '../src/settings/defaults';

describe('SSOT 设置迁移', () => {
	it.each([1, 2, 3, 4, 5, 6, 7, 8, 9])('第 %s 版补三类、清掉废弃色表、保留其它现有设置，不改输入', (version) => {
		const obsolete = Object.fromEntries([['color', 'Names'], ['tag', 'Colors'], ['span', 'Colors'], ['schedule', 'Colors']].map((parts) => [parts.join(''), { old: 'blue' }]));
		const saved = { version, ...obsolete, language: 'en', cnFont: '用户字体', blocks: { todo: false, habit: true }, tourSeen: 0,
			weeklyFolder: '', monthlyFolder: '保留', skipHeadings: [], inkScale: 140, colorPalette: 'chinese' };
		const before = structuredClone(saved);
		const out = migrateSettings(saved);
		expect(out).toMatchObject({ categories: defaultCategories('en'), version: SETTINGS_VERSION, tourSeen: 0, colorPalette: 'chinese',
			weeklyFolder: '', monthlyFolder: '保留', skipHeadings: [], inkScale: 140, cnFont: '用户字体', blocks: { todo: false, habit: true, inbox: true } });
		for (const key of Object.keys(obsolete)) expect(out).not.toHaveProperty(key);
		expect(saved).toEqual(before); expect(migrateSettings(out)).toEqual(out);
	});
	it.each(['zh', 'en'] as const)('缺省语言使用当前语言 %s，显式语言优先', (lang) => {
		expect(migrateSettings({ version: 9, language: 'auto' }, lang).categories).toEqual(defaultCategories(lang));
		expect(migrateSettings({ version: 9, language: 'zh' }, lang).categories).toEqual(defaultCategories('zh'));
	});
	it('显式空分类与自定义分类保留，不翻译显示名或改 id', () => {
		expect(migrateSettings({ categories: [] }).categories).toEqual([]);
		const categories = [{ id: 'Work', name: ' 办公 ', color: 'blue' }];
		expect(migrateSettings({ categories, language: 'zh' }).categories).toEqual([{ id: 'Work', name: '办公', color: 'blue' }]);
		expect(categories[0]?.name).toBe(' 办公 ');
	});
	it.each([null, {}, '分类', 5])('坏分类 %j 清洗为空', (categories) => expect(migrateSettings({ categories }).categories).toEqual([]));
	it.each([0, 1, 3, 99])('保留已有引导字段 %s', (tourSeen) => expect(migrateSettings({ version: 9, tourSeen }).tourSeen).toBe(tourSeen));
	it('历史版本迁移保持已有行为，输入嵌套配置不变', () => {
		const blocks = { todo: false, evening: true, mood: true };
		const out = migrateSettings({ version: 1, weekendColor: false, blocks, inkScale: 140 });
		expect(out.blocks).toEqual({ todo: false, inbox: true, stickers: true }); expect(blocks).toEqual({ todo: false, evening: true, mood: true });
		expect(out.weekendColor).toBeUndefined(); expect(out.inkScale).toBe(140);
	});
	it('新装、默认与每次迁移的对象互不共享引用', () => {
		const a = initialSettings('zh', false), b = initialSettings('zh', false);
		a.categories[0]!.name = '改名'; a.categories.push({ id: '新类', name: '新类', color: 'blue' });
		expect(b.categories).toEqual(defaultCategories('zh')); expect(DEFAULT_SETTINGS.categories).toEqual(defaultCategories('zh'));
		const first = migrateSettings({}), second = migrateSettings({});
		expect(first.categories).not.toBe(second.categories); expect(SETTINGS_VERSION).toBe(13);
	});
});
