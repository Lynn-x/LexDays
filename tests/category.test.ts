import { describe, expect, it } from 'vitest';
import { categoryOf, cleanCategories, defaultCategories, extractTags, parseSpanName, parseSpanTag, projectCategory, spanDisplayName, splitTags, tagsOf, withCategoryTag, withCategoryTags, withSpanCategory, withSpanName } from '../src/domain/category';
import { COLORS, colorKey, colorLabel } from '../src/domain/colors';

const categories = defaultCategories('zh');

describe('分类数据与视觉色槽', () => {
	it.each(['zh', 'en'] as const)('%s 默认三类独立、顺序与色槽固定', (lang) => {
		const names = lang === 'zh' ? ['工作', '生活', '个人'] : ['Work', 'Life', 'Personal'];
		expect(defaultCategories(lang)).toEqual(names.map((name, i) => ({ id: name, name, color: ['blue', 'green', 'orange'][i] })));
		expect(defaultCategories(lang)[0]).not.toBe(defaultCategories(lang)[0]);
	});
	it.each([undefined, null, {}, 3, '工作'])('坏配置 %j 清为空列表', (raw) => expect(cleanCategories(raw)).toEqual([]));
	it.each(['', 'two words', '工作/会议', '123', '工作!', '#', '/work'])('无效一级标签 %s 被过滤', (id) => {
		expect(cleanCategories([{ id, name: '名字', color: 'blue' }])).toEqual([]);
	});
	it.each(['工作', 'Work', 'work_2', 'work-life', '项目2026', 'équipe', '__proto__'])('合法 id %s 可保存', (id) => {
		expect(cleanCategories([{ id, name: '名字', color: 'gray' }])).toEqual([{ id, name: '名字', color: 'gray' }]);
	});
	it('清洗空白、重复 id、非法颜色，不改输入，允许共用色槽', () => {
		const raw = [{ id: ' #Work ', name: ' 办公 ', color: 'blue' }, { id: 'work', name: '重复', color: 'red' },
			{ id: 'Life', name: '', color: 'blue' }, { id: '坏值', name: 'x', color: 'pink' }, null];
		const before = structuredClone(raw);
		expect(cleanCategories(raw)).toEqual([{ id: 'Work', name: '办公', color: 'blue' }, { id: 'Life', name: 'Life', color: 'blue' }]);
		expect(raw).toEqual(before);
	});
	it.each(COLORS)('视觉色槽 %s / %s 双语名称', (key, label) => {
		expect(colorKey(key.toUpperCase())).toBe(key);
		expect(colorKey(label)).toBe(key);
		expect(colorLabel(key)).toBe(label);
	});
	it.each([null, {}, [], 1, '', 'pink'])('非法视觉色值 %j 无结果', (value) => expect(colorKey(value)).toBeUndefined());
});

describe('只有三条分类规则', () => {
	it.each([
		[['工作'], '工作'], [['#生活/运动'], '生活'], [['忽略', '个人/阅读', '工作'], '个人'],
		[['工作', '生活'], '工作'], [['生活', '工作'], '生活'], [['不认识/工作'], null], [[], null],
	] as [string[], string | null][])('%j 由第一个有效一级标签决定', (tags, id) => {
		expect(categoryOf(tags, categories)?.id ?? null).toBe(id);
	});
	it('匹配 id 不匹配显示名；大小写不敏感；设置列表顺序不改变标签优先级', () => {
		const cs = [{ id: 'Work', name: '办公', color: 'blue' as const }, { id: 'Life', name: '生活', color: 'green' as const }];
		expect(categoryOf(['#wOrK/meeting'], cs)?.id).toBe('Work');
		expect(categoryOf(['办公'], cs)).toBeNull();
		expect(categoryOf(['life', 'work'], cs)?.id).toBe('Life');
	});
	it.each([['工作', '生活', '工作'], ['未知', '生活', '生活'], ['未知', '未知', null]])('自身 %s、项目 %s → %s', (own, project, id) => {
		expect(categoryOf([own!], categories, [project!])?.id ?? null).toBe(id);
	});
	it('专用属性只认完整 ID，已删除的分类不被旧标签覆盖', () => {
		const project = { tags: ['生活'], categoryId: '工作' };
		expect(projectCategory(project, categories)?.id).toBe('工作');
		expect(projectCategory(project, categories.slice(1))).toBeNull();
		expect(projectCategory({ ...project, categoryId: '工作/会议' }, categories)).toBeNull();
	});
	it('删除配置不改标签，重建后恢复；不因颜色相同合并分类', () => {
		const tags = ['#工作/会议'];
		expect(categoryOf(tags, [])).toBeNull();
		expect(categoryOf(tags, categories)?.id).toBe('工作');
		expect(tags).toEqual(['#工作/会议']);
	});
});

describe('正文标签识别与单行增换去', () => {
	it.each([
		['内容 #工作 #生活/运动', ['工作', '生活/运动']],
		['[[笔记#工作]] `#生活` #个人', ['个人']],
		['``a `#工作` b`` #生活', ['生活']],
		['[链接](file#工作) #生活', ['生活']],
		['\\#工作 #生活', ['生活']],
		['#123 #2026/12 #项目2026', ['项目2026']],
		['（#工作） (#生活)', ['工作', '生活']],
		['foo#工作 #生活', ['生活']],
	] as [string, string[]][])('%s 只提取真实标签', (text, tags) => {
		expect(extractTags(text)).toEqual(tags);
		expect(splitTags(text).map((s) => s.text).join('')).toBe(text);
	});
	it.each([
		['- [ ] 写报告', '工作', '- [ ] 写报告 #工作'],
		['- [ ] 写报告 #生活', '工作', '- [ ] 写报告 #工作'],
		['- [ ] 写报告 #生活/运动 #个人 #保留', '工作', '- [ ] 写报告 #工作 #生活/运动 #保留'],
		['- [ ] 提交 #工作/周报 #读书', '生活', '- [ ] 提交 #生活 #工作/周报 #读书'],
		['- [ ] 提交 #生活 #工作/周报 #个人/书籍', null, '- [ ] 提交 #工作/周报 #个人/书籍'],
		['- 09:00 评审 #工作/周报 #工作/客户', null, '- 09:00 评审 #工作/周报 #工作/客户'],
		['- [ ] 写报告 #工作 #保留', null, '- [ ] 写报告 #保留'],
		['- [ ] 写报告 #工作', null, '- [ ] 写报告'],
		['- [ ] 写报告 #无关', null, '- [ ] 写报告 #无关'],
		['- 09:00 - 10:00 评审 #生活', '工作', '- 09:00 - 10:00 评审 #工作'],
		['\t- [x] 09:00 - 10:00 原文 📅 2026-12-04 🔁 every week ^abc', '个人', '\t- [x] 09:00 - 10:00 原文 #个人 📅 2026-12-04 🔁 every week ^abc'],
		['- [ ] 内容 #工作  ', null, '- [ ] 内容  '],
		['#工作 内容', null, '内容'],
		['- 09:00 内容 ^id', '生活', '- 09:00 内容 #生活 ^id'],
		['- [ ] 内容 <!-- #生活 -->', '工作', '- [ ] 内容 #工作 <!-- #生活 -->'],
		['- [ ] `#生活` [[笔记#工作]] #生活', '工作', '- [ ] `#生活` [[笔记#工作]] #工作'],
	] as [string, string | null, string][])('%s → %s 仅动分类标签', (text, id, expected) => {
		expect(withCategoryTag(text, id, categories)).toBe(expected);
		expect(withCategoryTag(expected, id, categories)).toBe(expected);
	});
	it('未知分类拒绝写，大小写规范化为既有不可变 id', () => {
		expect(() => withCategoryTag('内容', '未知', categories)).toThrow();
		expect(withCategoryTag('text #work/a', 'WORK', defaultCategories('en'))).toBe('text #Work #work/a');
	});
	it.each([undefined, null, {}, 42])('坏 tags %j 不污染分类', (raw) => expect(tagsOf(raw)).toEqual([]));
	it('tags 属性的列表与字符串规范化；去分类时其余标签不变', () => {
		expect(tagsOf('工作, #生活/运动 个人')).toEqual(['工作', '生活/运动', '个人']);
		expect(tagsOf(['#工作', null, '生活'])).toEqual(['工作', '生活']);
		expect(withCategoryTags(['项目', '工作/会议', '书籍', '个人'], '生活', categories)).toEqual(['项目', '生活', '书籍']);
		expect(withCategoryTags(['项目', '工作/会议'], null, categories)).toEqual(['项目']);
	});
});

describe('期间分类段与显示名', () => {
	it.each([['出差', null, '出差'], ['工作/出差', '工作', '出差'], ['work/travel/client', 'work', 'travel/client']])('%s 解析身份与显示名', (value, id, name) => {
		expect(parseSpanName(value!)).toEqual({ categoryId: id, name });
		expect(spanDisplayName(value!)).toBe(name);
		expect(withSpanCategory(value!, '生活')).toBe(`生活/${name}`);
		expect(withSpanCategory(value!, null)).toBe(name);
		expect(withSpanName(value!, '新名')).toBe(id ? `${id}/新名` : '新名');
	});
	it('期间前缀大小写兼容，支持自定义和英文前缀，不误读其它标签', () => {
		expect(parseSpanTag('#期间/工作/出差')).toEqual({ categoryId: '工作', name: '出差' });
		expect(parseSpanTag('SPAN/Work/Travel', 'span/')).toEqual({ categoryId: 'Work', name: 'Travel' });
		expect(parseSpanTag('业务/生活/旅行', '业务/')).toEqual({ categoryId: '生活', name: '旅行' });
		expect(parseSpanTag('工作/会议')).toBeNull();
		expect(parseSpanTag('期间/')).toBeNull();
	});
});
