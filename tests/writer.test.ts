// 写回闸门：属性区只写了开头的 --- 还没闭合时，任何属性写回都不动笔记（processFrontMatter 会在文首再插一块）。
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type { TFile } from 'obsidian';
import { TaskIndex } from '../src/data/index';
import { showToast } from '../src/data/toast';
import { Writer } from '../src/data/writer';
import { initialSettings } from '../src/settings/defaults';
import { vaultHarness } from './support/obsidian';

beforeEach(() => vi.mocked(showToast).mockClear());

async function fixture(content: string) {
	const h = vaultHarness();
	const file = h.add('笔记/a.md', content) as unknown as TFile;
	const settings = initialSettings('zh', false);
	const index = new TaskIndex(h.app, () => settings);
	await index.build();
	const writer = new Writer(h.app, index);
	const processFrontMatter = vi.spyOn(h.rawApp.fileManager, 'processFrontMatter');
	return { ...h, file, writer, processFrontMatter, index };
}

describe('自己写入的刷新', () => {
	it('跨篇移动、撤销和快速连续写入各刷新一次，随后相同正文不再刷，外部修改仍等 120 毫秒', async () => {
		const f = await fixture('- [ ] 一');
		const b = f.add('笔记/b.md', '') as unknown as TFile;
		const updated = vi.fn();
		f.index.on('updated', updated);
		vi.useFakeTimers();
		try {
			await f.writer.run('移动', async tx => {
				await tx.modify(f.file, () => '');
				await tx.modify(b, () => '- [ ] 一');
			});
			expect(updated).toHaveBeenCalledTimes(1);
			expect(f.index.hasIndexedTasks(b.path)).toBe(true);
			await vi.mocked(showToast).mock.calls.at(-1)![1]!();
			expect(updated).toHaveBeenCalledTimes(2);
			expect(f.index.hasIndexedTasks(b.path)).toBe(false);
			expect(f.index.hasIndexedTasks(f.file.path)).toBe(true);
			await Promise.all(['x', ' ', 'x'].map(state => f.writer.run(null, tx => tx.modify(f.file, () => '- [' + state + '] 一'))));
			expect(updated).toHaveBeenCalledTimes(5);
			await f.index.onChanged(f.file, '- [x] 一', {});
			vi.advanceTimersByTime(125);
			expect(updated).toHaveBeenCalledTimes(5);
			await f.index.onChanged(f.file, '- [x] 新', {});
			vi.advanceTimersByTime(119);
			expect(updated).toHaveBeenCalledTimes(5);
			vi.advanceTimersByTime(1);
			expect(updated).toHaveBeenCalledTimes(6);
		} finally { vi.useRealTimers(); }
	});
});

describe('Tx.frontmatter：未闭合的属性区拒写', () => {
	it('只有开头的 ---、没有结尾：不调用 processFrontMatter，笔记原样，提示检查属性格式', async () => {
		const content = '---\ntags: [a]\n正文第一行\n';
		const f = await fixture(content);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await f.writer.run('已改好', (tx) => tx.frontmatter(f.file, (fm) => { fm['心情'] = 4; }))).toBe(false);
		expect(f.processFrontMatter).not.toHaveBeenCalled();
		expect(f.contents.get('笔记/a.md')).toBe(content);
		expect(vi.mocked(showToast)).toHaveBeenCalledExactlyOnceWith('笔记开头的属性格式有误，请检查后重试');
	});

	it('带 BOM 的未闭合属性区同样拒写', async () => {
		const content = '\uFEFF---\ntags: [a]\n';
		const f = await fixture(content);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await f.writer.run('已改好', (tx) => tx.frontmatter(f.file, (fm) => { fm['心情'] = 4; }))).toBe(false);
		expect(f.contents.get('笔记/a.md')).toBe(content);
	});

	it('多文件事务里一篇未闭合：整组回滚，前面写好的那篇也还原', async () => {
		const f = await fixture('---\ntags: []\n---\n正文');
		const broken = f.add('笔记/b.md', '---\ntags: []\n') as unknown as TFile;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const ok = await f.writer.run('已改好', async (tx) => {
			await tx.frontmatter(f.file, (fm) => { fm['tags'] = ['x']; });
			await tx.frontmatter(broken, (fm) => { fm['tags'] = ['x']; });
		});
		expect(ok).toBe(false);
		expect(f.contents.get('笔记/a.md')).toBe('---\ntags: []\n---\n正文');
		expect(f.contents.get('笔记/b.md')).toBe('---\ntags: []\n');
	});

	it.each([
		['正常闭合的属性区', '---\ntags: []\n---\n正文'],
		['没有属性区', '正文\n'],
		['带 BOM 的闭合属性区', '\uFEFF---\ntags: []\n---\n正文'],
		['空文件', ''],
	])('%s照常写，并能撤销', async (_name, content) => {
		const f = await fixture(content);
		expect(await f.writer.run('已改好', (tx) => tx.frontmatter(f.file, (fm) => { fm['心情'] = 4; }))).toBe(true);
		expect(f.processFrontMatter).toHaveBeenCalledTimes(1);
		expect(f.contents.get('笔记/a.md')).toMatch(/心情: 4/);
		await vi.mocked(showToast).mock.calls.at(-1)![1]!();
		expect(f.contents.get('笔记/a.md')).toBe(content);
	});
});
