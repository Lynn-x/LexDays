import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import { addSectionEntry, changeSectionEntry, ensureEntryHeading, sectionEntries, sectionItems } from '../src/domain/note';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { showToast } from '../src/data/toast';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { vaultHarness } from './support/obsidian';

beforeEach(() => { vi.clearAllMocks(); setLang('zh'); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

const headings = ['## 本周重点', '## 本月目标'];

describe.each(headings)('%s 宽读与严格章节边界', (heading) => {
	it('纯段落每个非空文本行一条，精确保留 CRLF 行号/原文，默认未勾选', () => {
		const raw = '  手写重点 **保留格式**  ';
		const content = `---\r\nname: 示例\r\n---\r\n${heading}\r\n\r\n${raw}\r\n第二行\r\n\r\n第三段\r\n`;
		expect(sectionEntries(content, heading)).toEqual([
			{ line: 5, raw, text: '手写重点 **保留格式**', checked: false, checkbox: false },
			{ line: 6, raw: '第二行', text: '第二行', checked: false, checkbox: false },
			{ line: 8, raw: '第三段', text: '第三段', checked: false, checkbox: false },
		]);
	});
	it('混合普通段落、无序/有序列表、已勾未勾，显示去序号但不丢原文', () => {
		const rows = ['段落', '- ① 第一项', '* 第二项', '+ 第三项', '1. 第四项', '2) 第五项', '- [ ] 第六项', '- [x] 第七项', '* [X] 第八项', '3. [ ] 第九项'];
		const entries = sectionEntries(`${heading}\n${rows.join('\n')}\n`, heading);
		expect(entries.map((entry) => entry.text)).toEqual(['段落', '第一项', '第二项', '第三项', '第四项', '第五项', '第六项', '第七项', '第八项', '第九项']);
		expect(entries.map((entry) => entry.checked)).toEqual([false, false, false, false, false, false, false, true, true, false]);
		expect(entries.map((entry) => entry.raw)).toEqual(rows);
		expect(sectionItems(`${heading}\n${rows.join('\n')}`, heading)).toEqual(entries.map((entry) => entry.text));
	});
	it('空行、三种分割线、混合围栏及内部伪标题、HTML 注释均不混入', () => {
		const content = `${heading}\n保留一\n\n---\n* * *\n___\n\`\`\`\`md\n代码文字\n\`\`\`\n# 围栏内标题\n~~~\n\`\`\`\`\n~~~js\n另一种代码\n\`\`\`\n~~~\n<!-- 单行注释 -->\n<!--\n注释正文\n## 注释内标题\n-->\n保留二\n`;
		expect(sectionItems(content, heading)).toEqual(['保留一', '保留二']);
	});
	it.each([1, 2, 3, 4, 5, 6])('下一个 %s 级标题立即截断，子章节也不能混入', (level) => {
		expect(sectionItems(`${heading}\n属于重点\n${'#'.repeat(level)} 别的章节\n别的内容\n- 别的列表`, heading)).toEqual(['属于重点']);
	});
	it('YAML、代码、HTML 注释中的同名标题不能被当成真实章节', () => {
		const content = `---\n${heading}\nYAML 文字\n---\n<!--\n${heading}\n注释\n-->\n~~~\n${heading}\n代码\n~~~\n${heading}\n手写\n`;
		expect(sectionItems(content, heading)).toEqual(['手写']);
		expect(sectionItems(`---\n${heading}\n未闭合 YAML`, heading)).toEqual([]);
	});
});

describe.each(headings)('%s 原行编辑与幂等写回', (heading) => {
	it('改普通段落/删除只动一行，保留旁边缩进文本、其余段落与 CRLF', () => {
		const before = `前言\r\n${heading}\r\n原始段落\r\n  旁边手写\r\n\r\n## 其他\r\n原始段落\r\n`;
		const entry = sectionEntries(before, heading)[0]!;
		expect(changeSectionEntry(before, heading, entry, { text: '改后的段落' })).toBe(before.replace('原始段落', '改后的段落'));
		expect(changeSectionEntry(before, heading, entry, { remove: true })).toBe(before.replace('原始段落\r\n', ''));
	});
	it('勾选普通段落原地变成标准复选列表，再勾相同状态幂等，不追加重复项', () => {
		const before = `${heading}\n手写 **目标**\n别的内容\n`;
		const checked = changeSectionEntry(before, heading, sectionEntries(before, heading)[0]!, { checked: true })!;
		expect(checked).toBe(`${heading}\n- [x] 手写 **目标**\n别的内容\n`);
		const entry = sectionEntries(checked, heading)[0]!;
		expect(changeSectionEntry(checked, heading, entry, { checked: true })).toBe(checked);
		const unchecked = changeSectionEntry(checked, heading, entry, { checked: false })!;
		expect(unchecked).toBe(`${heading}\n- [ ] 手写 **目标**\n别的内容\n`);
	});
	it.each(['- [ ] 原文', '* [X] 原文', '1. 原文', '+ 原文', '普通段落'])('编辑/勾选 %s 的原位置，不影响下一行', (raw) => {
		const before = `${heading}\n${raw}\n保留\n`, entry = sectionEntries(before, heading)[0]!;
		const updated = changeSectionEntry(before, heading, entry, { text: '新文' })!;
		expect(updated).toBe(before.replace('原文', '新文').replace('普通段落', '新文'));
		expect(sectionEntries(changeSectionEntry(before, heading, entry, { checked: true })!, heading)[0]).toMatchObject({ text: entry.text, checked: true, line: 1 });
	});
	it('CAS 拒绝原行变化、行号移位和换章节，不在别处寻找同文', () => {
		const before = `${heading}\n手写\n## 别处\n手写\n`, entry = sectionEntries(before, heading)[0]!;
		expect(changeSectionEntry(before.replace('手写', '已改'), heading, entry, { text: '覆盖' })).toBeNull();
		expect(changeSectionEntry('前言\n' + before, heading, entry, { remove: true })).toBeNull();
		expect(changeSectionEntry(before.replace(heading, '## 换了标题'), heading, entry, { checked: true })).toBeNull();
	});
	it.each([false, true])('新增 checkbox=%s 标准列表且重复提交幂等，不写到注释或子章节中', (checkbox) => {
		const before = `${heading}\n原段落\n<!--\n注释内容\n-->\n### 子章节\n别的内容\n`;
		const next = addSectionEntry(before, heading, '新增', checkbox)!;
		expect(next).toContain(`${checkbox ? '- [ ]' : '-'} 新增`);
		expect(next).toContain(before.slice(heading.length));
		expect(sectionItems(next, heading)).toEqual(['新增', '原段落']);
		expect(addSectionEntry(next, heading, '新增', checkbox)).toBe(next);
		expect(addSectionEntry(next, heading, '原段落', checkbox)).toBe(next);
	});
	it('缺标题只在文末追加且重复调用不变，空文本或多行输入拒绝', () => {
		const before = '既有内容\r\n';
		const next = ensureEntryHeading(before, heading)!;
		expect(next.startsWith(before)).toBe(true);
		expect(ensureEntryHeading(next, heading)).toBe(next);
		expect(addSectionEntry(before, heading, '', false)).toBeNull();
		expect(addSectionEntry(before, heading, '一行\n第二行', false)).toBeNull();
	});
	it('混用 LF/CRLF 时只改原行字节；新建条目不规范化已有正文', () => {
		const before = `前言\r\n${heading}\n手写\r\n旁边\n## 别处\r\n保留\n`;
		const entry = sectionEntries(before, heading)[0]!;
		expect(changeSectionEntry(before, heading, entry, { text: '改写' })).toBe(before.replace('手写', '改写'));
		expect(changeSectionEntry(before, heading, entry, { remove: true })).toBe(before.replace('手写\r\n', ''));
		expect(addSectionEntry(before, heading, '新增', false)).toBe(before.replace(`${heading}\n`, `${heading}\n\r\n- 新增\r\n`));
	});
	it.each(['---\n未闭合 YAML', '```\n未闭合代码', '<!--\n未闭合注释'])('不向未闭合结构追加不可见标题：%s', (content) => {
		expect(ensureEntryHeading(content, heading)).toBeNull();
		expect(addSectionEntry(content, heading, '条目', false)).toBeNull();
	});
});

describe.each(['weekly', 'monthly'] as const)('%s Writer 集成：普通段落原行操作可撤销', (kind) => {
	function fixture(content?: string) {
		const h = vaultHarness(), settings = initialSettings('zh', false);
		settings.folderLayout = 'flat';
		const index = new TaskIndex(h.app, () => settings), actions = new Actions(h.app, index, () => settings);
		const heading = settings[kind === 'weekly' ? 'focusHeading' : 'goalsHeading'];
		const path = index.periodicPath(kind, '2026-12-10');
		if (content !== undefined) h.add(path, content);
		return { ...h, index, actions, heading, path };
	}
	async function undo() {
		const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		expect(callback).toBeTypeOf('function');
		await callback!();
	}
	it.each([{ text: '改写' }, { checked: true }, { remove: true }] as const)('修改 %j 精准写回且一次撤销逐字还原', async (change) => {
		const h = fixture(), before = `前言\r\n${h.heading}\r\n手写一\r\n  手写二\r\n\r\n## 总结\r\n手写一\r\n`;
		h.add(h.path, before); await h.index.build();
		const entry = sectionEntries(before, h.heading)[0]!;
		expect(await h.actions.changePeriodicEntry(kind, h.path, entry, change)).toBe(true);
		expect(h.contents.get(h.path)).toBe(changeSectionEntry(before, h.heading, entry, change));
		await undo(); expect(h.contents.get(h.path)).toBe(before);
	});
	it('新增标准列表重复调用不重复，复用手写同文，支持新建与撤销', async () => {
		const h = fixture(); await h.index.build();
		expect(await h.actions.addPeriodicEntry(kind, '2026-12-10', '新增')).toBe(true);
		const next = h.contents.get(h.path)!;
		expect(next).toContain(kind === 'weekly' ? '- 新增' : '- [ ] 新增');
		expect(await h.actions.addPeriodicEntry(kind, '2026-12-10', '新增')).toBe(true);
		expect(h.contents.get(h.path)).toBe(next);
		await undo(); expect(h.contents.has(h.path)).toBe(false);
	});
	it('外部编辑后拒绝旧快照；重复勾选旧快照不生成第二条', async () => {
		const h = fixture(), before = `${h.heading}\n手写\n后文\n`;
		h.add(h.path, before); await h.index.build(); const entry = sectionEntries(before, h.heading)[0]!;
		expect(await h.actions.changePeriodicEntry(kind, h.path, entry, { checked: true })).toBe(true);
		const checked = h.contents.get(h.path)!;
		expect(await h.actions.changePeriodicEntry(kind, h.path, entry, { checked: true })).toBe(false);
		expect(h.contents.get(h.path)).toBe(checked);
		h.contents.set(h.path, before.replace('手写', '用户已改'));
		expect(await h.actions.changePeriodicEntry(kind, h.path, entry, { text: '覆盖' })).toBe(false);
		expect(h.contents.get(h.path)).toContain('用户已改');
	});
	it('其他章节外部变化仍保留；并发新增同文只写一次', async () => {
		const h = fixture(), before = `${h.heading}\n手写\n## 别处\n旧文\n`;
		h.add(h.path, before); await h.index.build(); const entry = sectionEntries(before, h.heading)[0]!;
		h.contents.set(h.path, before.replace('旧文', '外部编辑'));
		expect(await h.actions.changePeriodicEntry(kind, h.path, entry, { text: '改写' })).toBe(true);
		expect(h.contents.get(h.path)).toBe(before.replace('旧文', '外部编辑').replace('手写', '改写'));
		expect(await Promise.all([h.actions.addPeriodicEntry(kind, '2026-12-10', '新增'), h.actions.addPeriodicEntry(kind, '2026-12-10', '新增')])).toEqual([true, true]);
		expect(sectionItems(h.contents.get(h.path)!, h.heading)).toEqual(['新增', '改写']);
	});
	it('引导沙盒阻止新增、改写、勾选和删除', async () => {
		const h = fixture(), before = `${h.heading}\n手写\n`;
		h.add(h.path, before); await h.index.build(); h.index.enterSandbox([]);
		const entry = sectionEntries(before, h.heading)[0]!;
		expect(await h.actions.addPeriodicEntry(kind, '2026-12-10', '新增')).toBe(false);
		for (const change of [{ text: '改' }, { checked: true }, { remove: true }] as const) expect(await h.actions.changePeriodicEntry(kind, h.path, entry, change)).toBe(false);
		expect(h.contents.get(h.path)).toBe(before);
	});
});
