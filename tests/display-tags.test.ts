import { describe, expect, it } from 'vitest';
import { defaultCategories, displayTags } from '../src/domain/category';

const cats = defaultCategories('zh'); // 工作、生活、个人

describe('displayTags：标签只在显示时拿出来', () => {
	it('没有标签：原样', () => {
		expect(displayTags('录制提示词实验', cats)).toEqual({ text: '录制提示词实验', tags: [] });
		expect(displayTags('', cats)).toEqual({ text: '', tags: [] });
	});

	it('定颜色的分类标签不再显示', () => {
		expect(displayTags('录制提示词实验 #工作', cats)).toEqual({ text: '录制提示词实验', tags: [] });
		expect(displayTags('#生活 完成拉伸与恢复', cats)).toEqual({ text: '完成拉伸与恢复', tags: [] });
		expect(displayTags('试走 #个人 一次流程', cats)).toEqual({ text: '试走 一次流程', tags: [] });
	});

	it('分类标签不分大小写，重复写的也一起去掉', () => {
		const en = defaultCategories('en');
		expect(displayTags('Record demo #work #Work', en)).toEqual({ text: 'Record demo', tags: [] });
	});

	it('其余标签按出现顺序留作胶囊，正文里去掉', () => {
		expect(displayTags('整理脚本 #工作 #紧急 #选题', cats)).toEqual({ text: '整理脚本', tags: ['紧急', '选题'] });
		expect(displayTags('#紧急 整理脚本', cats)).toEqual({ text: '整理脚本', tags: ['紧急'] });
		expect(displayTags('整理 #a 脚本 #b', cats)).toEqual({ text: '整理 脚本', tags: ['a', 'b'] });
	});

	it('同一个标签写两次只留一枚', () => {
		expect(displayTags('复盘 #紧急 #紧急 #URGENT #urgent', cats)).toEqual({ text: '复盘', tags: ['紧急', 'URGENT'] });
	});

	it('只有第一枚分类标签定颜色，后面的别的分类照样留作胶囊', () => {
		expect(displayTags('周末加班 #生活 #工作', cats)).toEqual({ text: '周末加班', tags: ['工作'] });
	});

	it('嵌套标签：分类带下一级时留着，别的嵌套标签整枚保留', () => {
		expect(displayTags('写周报 #工作/周报', cats)).toEqual({ text: '写周报', tags: ['工作/周报'] });
		expect(displayTags('写周报 #工作/周报 #工作', cats)).toEqual({ text: '写周报', tags: ['工作/周报'] });
		expect(displayTags('读书 #a/b #a/b/c', cats)).toEqual({ text: '读书', tags: ['a/b', 'a/b/c'] });
	});

	it('行内的 # 不是标签：紧贴文字、纯数字、链接、代码、转义都不动', () => {
		expect(displayTags('C#入门和 issue#12', cats)).toEqual({ text: 'C#入门和 issue#12', tags: [] });
		expect(displayTags('修 #123 和 # 号', cats)).toEqual({ text: '修 #123 和 # 号', tags: [] });
		expect(displayTags('看 [[笔记#工作]] 和 `#工作`', cats)).toEqual({ text: '看 [[笔记#工作]] 和 `#工作`', tags: [] });
		expect(displayTags('[文档](https://a.b/#工作) \\#工作', cats)).toEqual({ text: '[文档](https://a.b/#工作) \\#工作', tags: [] });
	});

	it('括号里的标签也认', () => {
		expect(displayTags('开会（#紧急）', cats)).toEqual({ text: '开会（）', tags: ['紧急'] });
	});

	it('整句只有分类标签：原样返回，不显示成空白', () => {
		expect(displayTags('#工作', cats)).toEqual({ text: '#工作', tags: [] });
	});

	it('整句只有别的标签：正文为空，只剩胶囊', () => {
		expect(displayTags('#紧急', cats)).toEqual({ text: '', tags: ['紧急'] });
	});

	it('没配分类时所有标签都是胶囊', () => {
		expect(displayTags('整理脚本 #工作', [])).toEqual({ text: '整理脚本', tags: ['工作'] });
	});

	it('不动传进来的原文', () => {
		const raw = '整理脚本 #工作 #紧急';
		displayTags(raw, cats);
		expect(raw).toBe('整理脚本 #工作 #紧急');
	});
});
