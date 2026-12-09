import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { showToast } from '../src/data/toast';
import { sectionEntries } from '../src/domain/note';
import { setLang } from '../src/i18n';
import { initialSettings } from '../src/settings/defaults';
import { vaultHarness } from './support/obsidian';

const path = '周记/2026-W50.md';
const heading = '## 本周重点';
const formats = ['  普通段落 **原文**  ', '- 列表项', '1. 编号项', '- [ ] 复选框项'];

async function fixture(before: string) {
	const h = vaultHarness(), settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	const file = h.add(path, before);
	const index = new TaskIndex(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings);
	await index.build();
	return { ...h, file, index, actions };
}

function undoAction() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function');
	return callback!;
}

beforeEach(() => { vi.clearAllMocks(); setLang('zh'); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe.each(['\n', '\r\n'])('本周重点原行删除与撤销 eol=%j', (eol) => {
	it.each(formats.flatMap((raw) => [0, 1, 2].map((position) => ({ raw, position }))))('删除 $raw，位置 $position，不留空白占位、不改相邻行或其他章节', async ({ raw, position }) => {
		const rows = ['前言', heading, '第一行', '中间行', '末行', '', '## 回顾', raw, '保留正文', ''];
		rows[position + 2] = raw;
		const before = rows.join(eol);
		const h = await fixture(before);
		const entry = sectionEntries(before, heading)[position]!;
		expect(await h.actions.changePeriodicEntry('weekly', path, entry, { remove: true })).toBe(true);
		const remaining = ['第一行', '中间行', '末行'].filter((_, i) => i !== position);
		expect(h.contents.get(path)).toBe(['前言', heading, ...remaining, '', '## 回顾', raw, '保留正文', ''].join(eol));
		expect(h.contents.size).toBe(1);
		await undoAction()();
		expect(h.contents.get(path)).toBe(before);
		expect(showToast).toHaveBeenLastCalledWith('已撤销');
	});
	it.each(formats)('删空章节 %s，保留原有章节间距；撤销逐字恢复', async (raw) => {
		const before = ['前言', heading, '', raw, '', '## 回顾', '正文', ''].join(eol);
		const h = await fixture(before);
		expect(await h.actions.changePeriodicEntry('weekly', path, sectionEntries(before, heading)[0]!, { remove: true })).toBe(true);
		const after = ['前言', heading, '', '', '## 回顾', '正文', ''].join(eol);
		expect(h.contents.get(path)).toBe(after);
		expect(sectionEntries(after, heading)).toEqual([]);
		await undoAction()();
		expect(h.contents.get(path)).toBe(before);
	});
	it.each([false, true])('连续删去首/中/末项，文件末尾换行=%s，回到干净空章节且每步均可撤销', async (trailingEol) => {
		const before = `${heading}${eol}普通段落${eol}- 列表项${eol}1. 编号项${trailingEol ? eol : ''}`;
		const h = await fixture(before);
		const snapshots: string[] = [], undos: (() => void | Promise<void>)[] = [];
		for (let i = 0; i < 3; i++) {
			const current = h.contents.get(path)!;
			snapshots.push(current);
			expect(await h.actions.changePeriodicEntry('weekly', path, sectionEntries(current, heading)[0]!, { remove: true })).toBe(true);
			undos.push(undoAction());
		}
		expect(h.contents.get(path)).toBe(heading + eol);
		for (let i = undos.length - 1; i >= 0; i--) {
			await undos[i]!();
			expect(h.contents.get(path)).toBe(snapshots[i]);
		}
	});
});

describe('删除反馈、CAS 与沙盒保护', () => {
	it.each(['zh', 'en'] as const)('%s 删除使用统一轻提示和撤销回调', async (lang) => {
		const before = `${heading}\n普通段落\n`, h = await fixture(before);
		setLang(lang);
		expect(await h.actions.changePeriodicEntry('weekly', path, sectionEntries(before, heading)[0]!, { remove: true })).toBe(true);
		expect(showToast).toHaveBeenCalledExactlyOnceWith(lang === 'zh' ? '已删除' : 'Deleted', expect.any(Function));
		await undoAction()();
		expect(h.contents.get(path)).toBe(before);
	});
	it.each([
		`${heading}\n用户已改\n## 回顾\n同文\n`,
		`前言\n${heading}\n同文\n## 回顾\n同文\n`,
		'## 其他\n同文\n## 回顾\n同文\n',
	])('原行改写、移位或换章节时拒绝删除，绝不寻找其他同文', async (external) => {
		const before = `${heading}\n同文\n## 回顾\n同文\n`, h = await fixture(before);
		h.contents.set(path, external);
		expect(await h.actions.changePeriodicEntry('weekly', path, sectionEntries(before, heading)[0]!, { remove: true })).toBe(false);
		expect(h.contents.get(path)).toBe(external);
		expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
	});
	it('删除时保留其他章节已有外部编辑；撤销也回到该版本', async () => {
		const before = `${heading}\n同文\n## 回顾\n旧文\n`, h = await fixture(before);
		const external = before.replace('旧文', '用户修改');
		h.contents.set(path, external);
		expect(await h.actions.changePeriodicEntry('weekly', path, sectionEntries(before, heading)[0]!, { remove: true })).toBe(true);
		expect(h.contents.get(path)).toBe(`${heading}\n## 回顾\n用户修改\n`);
		await undoAction()();
		expect(h.contents.get(path)).toBe(external);
	});
	it('删除后外部编辑使撤销 CAS 拒绝，保留用户正文', async () => {
		const before = `${heading}\n普通段落\n`, h = await fixture(before);
		await h.actions.changePeriodicEntry('weekly', path, sectionEntries(before, heading)[0]!, { remove: true });
		const undo = undoAction(), external = `${heading}\n用户后来添加\n`;
		h.contents.set(path, external);
		await undo();
		expect(h.contents.get(path)).toBe(external);
		expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
	});
	it('撤销预读后、process 回调前的外部改写也不能被覆盖', async () => {
		const before = `${heading}\n普通段落\n`, h = await fixture(before);
		await h.actions.changePeriodicEntry('weekly', path, sectionEntries(before, heading)[0]!, { remove: true });
		const undo = undoAction(), external = `${heading}\n用户在撤销前改写\n`;
		const original = h.rawApp.vault.process;
		vi.spyOn(h.rawApp.vault, 'process').mockImplementationOnce(async (file, fn) => {
			h.contents.set(path, external);
			await original(file, fn);
		});
		await undo();
		expect(h.contents.get(path)).toBe(external);
		expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
	});
	it('引导沙盒拦截直接删除，真实文件零写入', async () => {
		const before = `${heading}\n普通段落\n`, h = await fixture(before);
		h.index.enterSandbox([]);
		const process = vi.spyOn(h.rawApp.vault, 'process');
		expect(await h.actions.changePeriodicEntry('weekly', path, sectionEntries(before, heading)[0]!, { remove: true })).toBe(false);
		expect(h.contents.get(path)).toBe(before);
		expect(process).not.toHaveBeenCalled();
		expect(showToast).not.toHaveBeenCalled();
	});
	it('真实删除后进入引导沙盒，旧轻提示的撤销回调也不能写真实文件', async () => {
		const before = `${heading}\n普通段落\n`, h = await fixture(before);
		await h.actions.changePeriodicEntry('weekly', path, sectionEntries(before, heading)[0]!, { remove: true });
		const undo = undoAction(), after = h.contents.get(path);
		h.index.enterSandbox([]);
		const process = vi.spyOn(h.rawApp.vault, 'process');
		vi.mocked(showToast).mockClear();
		await undo();
		expect(h.contents.get(path)).toBe(after);
		expect(process).not.toHaveBeenCalled();
		expect(showToast).not.toHaveBeenCalled();
	});
});
