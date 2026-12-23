import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { Tx, Writer } from '../src/data/writer';
import { initialSettings } from '../src/settings/defaults';
import { showToast } from '../src/data/toast';
import { parseFileTasks, parseMemos } from '../src/domain/note';
import { parseScheduleLine } from '../src/domain/schedule';
import { listHabits } from '../src/data/habits';
import { setLang } from '../src/i18n';

function fixture(initial: Record<string, string> = {}) {
	const h = vaultHarness();
	for (const [path, text] of Object.entries(initial)) h.add(path, text);
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat'; // 保留本组重复待办目标路径的既有契约。
	const index = new TaskIndex(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings);
	return { ...h, settings, index, actions };
}
async function undo() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function');
	await callback!();
}
beforeEach(() => {
	vi.clearAllMocks(); setLang('zh');
	vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-30T12:00:00'));
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('跨篇读写故障', () => {
	const dates = ['2026-11-30', '2026-12-01', '2026-12-02'];
	const [from, to, third] = dates.map(d => '日记/' + d + '.md') as [string, string, string];
	const head = '## 待办\n', a = head + '- [ ] 买票\n', b = head + '- [ ] 取件\n';
	async function open(create = false) {
		const f = fixture({ [from]: a, [third]: b, ...(!create && { [to]: head }) });
		await f.index.build();
		return f;
	}

	for (const type of ['跨日', '批量', '期间']) it.each(['写后', '撤销后'])(type + ' %s重读失败只等待补读，不影响已写内容', async phase => {
		const f = await open(), before = new Map(f.contents);
		const reads: Map<string, string>[] = [];
		const interrupt = () => f.cachedRead.mockImplementationOnce(async () => {
			reads.push(new Map(f.contents));
			throw new Error('offline');
		});
		if (phase === '写后') interrupt();
		const tasks = dates.flatMap(d => f.index.tasksOn(d));
		const done = type === '期间' ? await f.actions.addSpan('假期', dates)
			: type === '批量' ? await f.actions.rescheduleAll(tasks, dates[1]!) : await f.actions.reschedule(tasks[0]!, dates[1]!);
		expect(done).toBe(true);
		if (phase === '撤销后') { interrupt(); await undo(); expect(f.contents).toEqual(before); }
		else expect(f.contents).not.toEqual(before);
		expect(reads).toEqual([f.contents]);
		expect(f.index.failedPaths).toHaveLength(1);
		await f.index.retryFailed();
		expect(f.index.ready).toBe(true);
		if (phase === '写后') await undo();
		expect(f.contents).toEqual(before);
		f.index.dispose();
	});

	it('撤销时原日记一直写不了，不能先删掉目标里的唯一一份', async () => {
		const f = await open();
		expect(await f.actions.reschedule(f.index.tasksOn(dates[0]!)[0]!, dates[1]!)).toBe(true);
		const moved = new Map(f.contents);
		let blocked = false;
		const process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			if (file.path === from) blocked = true;
			if (blocked) throw new Error('disk full');
			await process(file, fn);
		});
		await undo();
		expect(f.contents).toEqual(moved);
		f.index.dispose();
	});
	it.each(['已有目标', '新建目标', '目标移入回收站失败', '目标写失败', '第一篇写失败', '外部改动'])('撤销中途失败保留整组移动后的状态，%s', async kind => {
		const f = await open(kind === '新建目标' || kind.includes('回收站'));
		expect(await f.actions.rescheduleAll(dates.flatMap(d => f.index.tasksOn(d)), dates[1]!)).toBe(true);
		const moved = new Map(f.contents);
		const process = f.rawApp.vault.process;
		if (kind.includes('回收站')) vi.spyOn(f.rawApp.fileManager, 'trashFile').mockRejectedValueOnce(new Error('disk'));
		else vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			if (file.path === (kind === '第一篇写失败' ? from : kind === '目标写失败' ? to : third)) {
				if (kind !== '外部改动') throw new Error('disk');
				moved.set(file.path, '别人写的');
				f.contents.set(file.path, '别人写的');
			}
			await process(file, fn);
		});
		await undo();
		expect(f.contents).toEqual(moved);
		expect(f.index.tasksOn(dates[1]!)).toHaveLength(2);
		f.index.dispose();
	});

	it.each([from, to])('拖到另一天时 %s 已经落盘才报错，待办不能丢或重复', async path => {
		const f = await open();
		const process = f.rawApp.vault.process;
		let once = true;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			await process(file, fn);
			if (once && file.path === path) { once = false; throw new Error('late error'); }
		});
		const moved = await f.actions.reschedule(f.index.tasksOn(dates[0]!)[0]!, dates[1]!);
		expect([...f.contents.values()].join('').split('买票')).toHaveLength(2);
		expect(f.contents.get(moved ? to : from)).toContain('买票');
		expect(dates.flatMap(d => f.index.tasksOn(d))).toHaveLength(2);
		f.index.dispose();
	});
	it.each(['原日记', '目标日记', '新建目标'])('撤销时%s已经落盘才报错，待办不能丢或重复', async which => {
		const f = await open(which === '新建目标');
		expect(await f.actions.reschedule(f.index.tasksOn(dates[0]!)[0]!, dates[1]!)).toBe(true);
		const vault = f.rawApp.vault, manager = f.rawApp.fileManager;
		const process = vault.process, trash = manager.trashFile;
		let once = true;
		if (which === '新建目标') vi.spyOn(manager, 'trashFile').mockImplementationOnce(async file => {
			await trash(file);
			throw new Error('late error');
		});
		else vi.spyOn(vault, 'process').mockImplementation(async (file, fn) => {
			await process(file, fn);
			if (once && file.path === (which === '原日记' ? from : to)) { once = false; throw new Error('late error'); }
		});
		await undo();
		expect([...f.contents.values()].join('').split('买票')).toHaveLength(2);
		expect(dates.flatMap(d => f.index.tasksOn(d))).toHaveLength(2);
		f.index.dispose();
	});
	it('期间写完第一天后读属性偶发失败，不能留下半段', async () => {
		const f = await open(), before = new Map(f.contents);
		const read = f.rawApp.vault.read;
		vi.spyOn(f.rawApp.vault, 'read').mockImplementationOnce(read).mockRejectedValueOnce(new Error('offline'));
		if (await f.actions.addSpan('假期', dates)) await undo();
		expect(f.contents).toEqual(before);
		f.index.dispose();
	});

	it('固定种子随机连做 2000 轮，间歇失读时每次操作和撤销后各条待办都恰好有一份', async () => {
		const f = await open();
		let seed = 1193, faults = 0;
		const next = (size: number) => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return (seed >>> 8) % size; };
		const verify = (i: number) => {
			const all = [...f.contents.values()].join('\n');
			for (const item of ['买票', '取件']) expect(all.split(item).length, '轮次 ' + i + ' ' + item).toBe(2);
		};
		const read = f.rawApp.vault.read;
		let fail = false;
		f.cachedRead.mockImplementation(async file => {
			if (fail && !next(3)) { faults++; throw new Error('offline'); }
			return read(file);
		});
		for (let i = 1; i <= 2000; ++i) {
			const tasks = dates.flatMap(d => f.index.tasksOn(d));
			const task = tasks[next(tasks.length)]!;
			const target = dates[(dates.indexOf(task.noteDate!) + 1 + next(2)) % 3]!;
			fail = !!next(2);
			vi.mocked(showToast).mockClear();
			if (!next(4)) await f.actions.toggle(task);
			else if (!next(3)) await f.actions.rescheduleAll(tasks, target);
			else await f.actions.reschedule(task, target);
			verify(i);
			const reverse = vi.mocked(showToast).mock.calls.at(-1)?.[1];
			if (reverse && next(3)) {
				fail = true;
				if (!next(9)) vi.spyOn(f.rawApp.vault, 'read').mockRejectedValueOnce(new Error('offline'));
				await reverse();
				verify(i);
			}
			fail = false;
			await f.index.retryFailed();
			expect(dates.flatMap(d => f.index.tasksOn(d))).toHaveLength(2);
		}
		expect(faults).toBeGreaterThan(250);
		f.index.dispose();
	}, 90_000);
});

describe('连续编辑的 120 毫秒窗口', () => {
	beforeEach(() => {
		vi.useRealTimers();
		vi.useFakeTimers({ now: new Date('2026-11-30T12:00:00') });
	});
	const path = '会议.md', text = '- [ ] 09:00 A [[项目]]\n';
	async function open() {
		const f = fixture({ [path]: text });
		await f.index.build();
		const task = () => f.index.inbox({ since: '', exclude: [], hidden: [] }).items[0]!;
		return { ...f, task };
	}

	it.each([119, 121])('改字后隔 %i 毫秒再改时间，过期快照须重新取', async delay => {
		const f = await open(), old = f.task();
		expect(await f.actions.editTaskText(old, 'B')).toBe(true);
		await vi.advanceTimersByTimeAsync(delay);
		expect(await f.actions.setTaskTime(old, '10:00')).toBe(delay < 120);
		if (delay > 120) expect(await f.actions.setTaskTime(f.task(), '10:00')).toBe(true);
		expect(f.contents.get(path)).toBe('- [ ] 10:00 B [[项目]]\n');
	});

	it('窗口内用户改了同一行，拒绝覆盖用户正文', async () => {
		const f = await open(), task = f.task();
		await f.actions.editTaskText(task, 'B');
		await vi.advanceTimersByTimeAsync(55);
		const external = '- [ ] 新内容\n- [ ] 第 2 行\n';
		f.contents.set(path, external);
		const file = f.rawApp.vault.getAbstractFileByPath(path)!;
		await f.index.onChanged(file as never, external, {});
		expect(await f.actions.setRepeat(task, 'every week')).toBe(false);
		expect(f.contents.get(path)).toBe(external);
	});

	it('改字、时间、重复、排期全部写入，再逐步撤销到原文', async () => {
		const f = await open(), task = f.task();
		const before: string[] = [], reversals: (() => void | Promise<void>)[] = [];
		for (const write of [() => f.actions.editTaskText(task, 'B'), () => f.actions.setTaskTime(task, '10:00', '11:00'),
			() => f.actions.setRepeat(task, 'every week'), () => f.actions.reschedule(task, '2026-12-02')]) {
			before.push(f.contents.get(path)!);
			expect(await write()).toBe(true);
			reversals.push(vi.mocked(showToast).mock.calls.at(-1)![1]!);
			await vi.advanceTimersByTimeAsync(55);
		}
		expect(f.contents.get(path)).toMatch(/10:00 - 11:00 B .*every week.*2026-12-02/);
		for (const revert of reversals.reverse()) {
			await revert();
			expect(f.contents.get(path)).toBe(before.pop());
		}
	});

	it('勾选后马上改字保留完成状态', async () => {
		const f = await open(), task = f.task();
		expect(await f.actions.toggle(task)).toBe(true);
		expect(await f.actions.editTaskText(task, 'B')).toBe(true);
		expect(f.contents.get(path)).toContain('- [x] 09:00 B [[项目]]');
	});

	it('拖到另一天后马上编辑新行，旧日记不动，撤销两步恢复原文', async () => {
		const a = '日记/2026-11-30.md', b = '日记/2026-12-01.md';
		const f = fixture({ [a]: text, [b]: '## 待办\n' });
		await f.index.build();
		const task = f.index.tasksOn('2026-11-30')[0]!;
		expect(await f.actions.rescheduleAt(task, '2026-12-01', '11:00')).toBe(true);
		const back = vi.mocked(showToast).mock.calls.at(-1)![1]!;
		const moved = f.index.tasksOn('2026-12-01')[0]!;
		expect(await f.actions.editTaskText(moved, 'B')).toBe(true);
		expect(f.contents.get(a)).not.toContain('B');
		expect(f.contents.get(b)).toContain('11:00 B');
		await undo();
		await back();
		expect(f.contents.get(a)).toBe(text);
		expect(f.contents.get(b)).toBe('## 待办\n');
	});
});

describe('重复待办事务', () => {
	it.each(['', '  ', '\t'])('首行 BOM 不进入下期，缩进 %j 的原有下期和相邻项在反勾后逐字不变', async (pad) => {
		const path = '会议.md', line = pad + '- [ ] First 🔁 every day 📅 2026-11-30';
		const next = line.replace('2026-11-30', '2026-12-01') + '\r\n';
		for (const known of [false, true]) {
			const tail = pad + '- [ ] Other\nTail\n';
			const before = '\uFEFF' + line + '\r\n' + (known ? next : '') + tail;
			const f = fixture({ [path]: before });
			await f.index.build();
			const first = () => f.index.tasksOn('2026-11-30')[0]!;
			expect(await f.actions.toggle(first())).toBe(true);
			expect(f.contents.get(path)).toBe('\uFEFF' + line.replace('[ ]', '[x]') + ' ✅ 2026-11-30\r\n' + next + tail);
			expect(f.index.tasksOn('2026-12-01')).toHaveLength(1);
			expect(await f.actions.toggle(first())).toBe(true);
			expect(f.contents.get(path)).toBe(before);
		}
	});

	it('跨日去重识别目标文件首行 BOM，取消勾选不删已有待办', async () => {
		const path = '日记/2026-11-30.md', target = '日记/2026-12-01.md';
		const line = '\uFEFF  - [ ] A 🔁 every day\n';
		const f = fixture({ [path]: line.slice(1), [target]: line });
		await f.index.build();
		expect(await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!)).toBe(true);
		expect(f.contents.get(target)).toBe(line);
		expect(await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!)).toBe(true);
		expect(f.contents.get(target)).toBe(line);
	});

	it.each(['\uFEFF', '---\ntext: |\n', '~~~md\n', '\n'])('反勾只撤回仍独立可见的原样下期，目标前缀 %j', async (prefix) => {
		const path = '日记/2026-11-30.md', target = '日记/2026-12-01.md';
		const line = '  - [ ] A 🔁 every day\n';
		const f = fixture({ [path]: '\uFEFF' + line });
		await f.index.build();
		expect(await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!)).toBe(true);
		expect(f.contents.get(target)).toContain('\n' + line);
		const content = prefix + line + (prefix === '\n' ? '\n    续行\n' : prefix === '~~~md\n' ? '~~~\n' : prefix === '\uFEFF' ? '' : '---\n');
		f.contents.set(target, content);
		expect(await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!)).toBe(true);
		expect(f.contents.get(target)).toBe(prefix === '\uFEFF' ? prefix : content);
	});

	it.each([
		['every day', '2026-12-01'], ['every weekday', '2026-12-01'], ['every week', '2026-12-07'],
		['every 2 weeks', '2026-12-14'], ['every month', '2026-12-30'], ['every year', '2027-11-30'],
	] as const)('日记无日期 %s 写下一篇，子待办不复制，一次撤销两篇逐字还原', async (rule, date) => {
		const path = '日记/2026-11-30.md';
		const before = `## 待办\n- [ ] 09:00 练琴 🔁 ${rule} 🆔 taskid ^blockid\n  - [ ] 子待办\n\n## 快速笔记\n`;
		const f = fixture({ [path]: before }); await f.index.build();
		expect(await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!)).toBe(true);
		const target = `日记/${date}.md`;
		expect(f.contents.get(path)).toContain('✅ 2026-11-30');
		expect(f.contents.get(target)).toContain(`- [ ] 09:00 练琴 🔁 ${rule}`);
		expect(f.contents.get(target)).not.toMatch(/🆔|\^blockid|子待办|📅/);
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toContain('下一条在');
		await undo(); expect(f.contents.get(path)).toBe(before); expect(f.contents.has(target)).toBe(false);
	});
	it.each([true, false])('有日期（在日记 %s）在原块后生成并保留子块归属，撤销还原', async (daily) => {
		const path = daily ? '日记/2026-11-30.md' : '纪要/会议.md';
		const before = '## 待办\n- [ ] 事项 🔁 every day 📅 2026-11-27\n  - [ ] 子项\n- [ ] 别的\n';
		const f = fixture({ [path]: before }); await f.index.build();
		expect(await f.actions.toggle(f.index.tasksOn('2026-11-27')[0]!)).toBe(true);
		expect(f.contents.get(path)).toContain('  - [ ] 子项\n- [ ] 事项 🔁 every day 📅 2026-11-30\n- [ ] 别的');
		expect(f.contents.size).toBe(1); await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('非日记无日期从今天算并加日期，不做也续期；取消勾删除原样的下一条', async () => {
		const path = '会议.md'; const before = '- [ ] 跟进 🔁 every day\n';
		const f = fixture({ [path]: before }); await f.index.build();
		const task = f.index.inbox({ since: '', exclude: [], hidden: [] }).items[0]!;
		expect(await f.actions.cancel(task)).toBe(true);
		expect(f.contents.get(path)).toBe('- [-] 跟进 🔁 every day ❌ 2026-11-30\n- [ ] 跟进 🔁 every day 📅 2026-12-01\n');
		const current = { ...task, ...parseFileTasks(f.contents.get(path)!)[0]! };
		expect(await f.actions.toggle(current)).toBe(true);
		expect(f.contents.get(path)).toBe(before);
	});
	it('when done 用完成日，过期日记不产生已过去的期', async () => {
		const f = fixture({ '日记/2026-11-25.md': '## 待办\n- [ ] A 🔁 every day when done\n- [ ] B 🔁 every day\n' });
		await f.index.build(); const tasks = f.index.tasksOn('2026-11-25');
		await f.actions.toggle(tasks[0]!); await f.actions.toggle(tasks[1]!);
		expect(f.contents.get('日记/2026-12-01.md')).toContain('A 🔁 every day when done');
		expect(f.contents.get('日记/2026-11-30.md')).toContain('B 🔁 every day');
	});
	it('目标已有相同未勾待办不重复，也不在取消勾时删掉原有那条', async () => {
		const path = '日记/2026-11-30.md'; const target = '日记/2026-12-01.md';
		const f = fixture({ [path]: '## 待办\n- [ ] A 🔁 every day\n', [target]: '## 待办\n- [ ] A 🔁 every day\n' });
		await f.index.build(); const task = f.index.tasksOn('2026-11-30')[0]!;
		await f.actions.toggle(task); expect(vi.mocked(showToast)).not.toHaveBeenCalled();
		await f.actions.toggle(task); expect(f.contents.get(target)).toBe('## 待办\n- [ ] A 🔁 every day\n');
	});
	it('下一条被改过就留着；后续给它添子项也不整块删掉', async () => {
		for (const suffix of [' 改过', '\n  续行']) {
			const f = fixture({ '日记/2026-11-30.md': '## 待办\n- [ ] A 🔁 every day\n' });
			await f.index.build(); const task = f.index.tasksOn('2026-11-30')[0]!;
			await f.actions.toggle(task);
			const target = '日记/2026-12-01.md'; const generated = f.contents.get(target)!;
			f.contents.set(target, generated.replace('A 🔁 every day', 'A 🔁 every day' + suffix));
			await f.actions.toggle(task); expect(f.contents.get(target)).toContain(suffix);
		}
	});
	it('未知规则只勾当前行并提示，一次撤销还原', async () => {
		const path = '日记/2026-11-30.md'; const before = '## 待办\n- [ ] A 🔁 every week on Tuesday\n';
		const f = fixture({ [path]: before }); await f.index.build();
		await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!);
		expect(f.contents.size).toBe(1); expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('已做完，重复规则不支持');
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('完成后原笔记前面增加属性导致行号变化，取消勾仍删除本次生成的原样下一条', async () => {
		const path = '日记/2026-11-30.md'; const f = fixture({ [path]: '## 待办\n- [ ] A 🔁 every day\n' }); await f.index.build();
		await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!);
		f.contents.set(path, '---\n心情: 4\n---\n' + f.contents.get(path)!);
		await f.index.onChanged(f.rawApp.vault.getAbstractFileByPath(path)! as never, f.contents.get(path)!, f.cache(f.rawApp.vault.getAbstractFileByPath(path)! as never));
		f.index.trigger('updated');
		expect(await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!)).toBe(true);
		expect(f.contents.get('日记/2026-12-01.md')).not.toContain('A 🔁 every day');
	});
	it('目标写失败时回滚源行和新建日记；队列继续可用', async () => {
		const path = '日记/2026-11-30.md'; const before = '## 待办\n- [ ] A 🔁 every day\n';
		const f = fixture({ [path]: before }); await f.index.build(); const task = f.index.tasksOn('2026-11-30')[0]!;
		const original = f.rawApp.vault.process;
		let fail = true;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			if (file.path.endsWith('12-01.md') && fail) { fail = false; throw new Error('disk full'); }
			await original(file, fn);
		});
		expect(await f.actions.toggle(task)).toBe(false);
		expect(f.contents.get(path)).toBe(before); expect(f.contents.size).toBe(1);
		expect(await f.actions.toggle(task)).toBe(true); expect(f.contents.size).toBe(2);
	});
});

describe('写队列和旧行映射', () => {
	it('没有末尾换行的目标后面被追加正文，回滚保留新分隔符和后续行', async () => {
		const f = fixture({ 'A.md': 'Intro\n- [ ] A' });
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		expect(await f.actions.writer.run('改好', async (tx) => {
			await tx.modify(file as never, (s) => s.replace('A', 'B'));
			f.contents.set(file.path, 'Intro\n- [ ] B\r\nOutside\n');
			throw new Error('disk full');
		})).toBe(false);
		expect(f.contents.get(file.path)).toBe('Intro\n- [ ] A\r\nOutside\n');
	});

	it.each([
		['插入', '', '  - [ ] 新增\n'],
		['删除', '  - [ ] 子项\n', ''],
		['编辑', '  - [ ] 子项\n', '  - [x] 子项\n'],
	])('子行%s后父列表被改写，自动回滚保留整个现块，独立步骤仍能还原', async (_, old, next) => {
		const parent = '1. 清单\n  - [ ] 父项\n';
		const tail = '    续行\n尾行\n';
		const f = fixture({ 'A.md': 'A\n' + parent + old + tail });
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		const external = parent.replace('清单', '用户清单') + next + tail;
		expect(await f.actions.writer.run('改好', async (tx) => {
			await tx.modify(file as never, (s) => '新 ' + s);
			await tx.modify(file as never, () => '新 A\n' + parent + next + tail);
			f.contents.set(file.path, '新 A\n' + external);
			throw new Error('disk full');
		})).toBe(false);
		expect(f.contents.get(file.path)).toBe('A\n' + external);
		expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
	});

	it.each([
		['CRLF 带子行', '开头\r\n', '开头\r\n', '\t- [ ] 新子行\r\n'],
		['代码', '前言\n', '~~~\n', '~~~\n'],
		['属性', '前言\n', '---\n', '---\n'],
		['新增子行', '前言\n', '前言\n', '\t补充\n'],
	])('失败回滚不能认领进入%s的同文行', async (_, prefix, start, end) => {
		const eol = prefix.endsWith('\r\n') ? '\r\n' : '\n';
		const f = fixture({ 'A.md': prefix + '- [ ] A' + eol + '尾行\n' });
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		const current = start + '- [ ] B' + eol + end + '尾行\n';
		expect(await f.actions.writer.run('改好', async (tx) => {
			await tx.modify(file as never, (s) => s.replace('A', 'B'));
			f.contents.set(file.path, current);
			throw new Error('disk full');
		})).toBe(false);
		expect(f.contents.get(file.path)).toBe(current);
		expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
	});

	it.each(['尾行被改', '同路径文件被替换'])('撤销预演结束后%s，同一文件不落盘半截撤销', async (kind) => {
		const f = fixture({ 'A.md': 'A\nB\n正文\n' });
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		expect(await f.actions.writer.run('改好', async (tx) => {
			await tx.modify(file as never, (s) => s.replace('B', '新 B'));
			await tx.modify(file as never, (s) => s.replace('A', '新 A'));
		})).toBe(true);
		const process = f.rawApp.vault.process;
		const updated = kind === '尾行被改' ? '新 A\n新 B\n外部\n' : '新 A\n新 B\n正文\n';
		const spy = vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (note, fn) => {
			if (kind === '尾行被改') f.contents.set(file.path, updated);
			else { await f.rawApp.fileManager.trashFile(file); f.add(file.path, updated); }
			await process(note, fn);
		});
		await undo();
		expect(spy).toHaveBeenCalledOnce();
		expect(f.contents.get(file.path)).toBe(updated);
		expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
	});

	it('同一篇连续写入后两次插入外部正文，一次撤销保留全部外部段落和换行', async () => {
		const f = fixture({ 'A.md': 'A\nB\nC\nD\n' });
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		expect(await f.actions.writer.run('改好', async (tx) => {
			await tx.modify(file as never, (s) => s.replace('D', '新 D'));
			await tx.modify(file as never, (s) => s.replace('C', '新 C'));
			f.contents.set(file.path, f.contents.get(file.path)! + '第一段\n');
			await tx.modify(file as never, (s) => s.replace('B', '新 B'));
			f.contents.set(file.path, f.contents.get(file.path)! + '第二段\r\n');
			await tx.modify(file as never, (s) => s.replace('A', '新 A'));
		})).toBe(true);
		expect(f.contents.get(file.path)).toBe('新 A\n新 B\n新 C\n新 D\n第一段\n第二段\r\n');
		await undo();
		expect(f.contents.get(file.path)).toBe('A\nB\nC\nD\n第一段\n第二段\r\n');
	});

	it('撤销预读之后改到同一行，不能覆盖最新正文', async () => {
		const f = fixture({ 'A.md': 'A\nB\n' });
		const file = f.rawApp.vault.getMarkdownFiles()[0]!;
		expect(await f.actions.writer.run('改好', async (tx) => {
			await tx.modify(file as never, () => 'A\n新 B\n');
			f.contents.set(file.path, 'A\n新 B\n外部\n');
			await tx.modify(file as never, () => '新 A\n新 B\n外部\n');
		})).toBe(true);
		const process = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementationOnce(async (note, fn) => {
			f.contents.set(file.path, '用户\n新 B\n外部\n');
			await process(note, fn);
		});
		await undo();
		expect(f.contents.get(file.path)).toBe('用户\n新 B\n外部\n');
		expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
	});

	it('回滚不删除中途被用户追加过的本次新建笔记', async () => {
		const f = fixture();
		expect(await f.actions.writer.run('改好', async (tx) => {
			const file = await tx.note('A.md', '新笔记\n');
			f.contents.set(file.path, '新笔记\n用户正文\n');
			await tx.modify(file, () => null);
		})).toBe(false);
		expect(f.contents.get('A.md')).toBe('新笔记\n用户正文\n');
		expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
	});

	for (const failure of [false, true]) {
		const mode = failure ? '失败回滚' : '手动撤销';
		it.each([
			['末尾追加', '前言\r\nA\r\n新 B\r\n尾行\n追加\n', '前言\r\nA\r\nB\r\n尾行\n追加\n'],
			['上方插入', '插入\n前言\r\nA\r\n新 B\r\n尾行\n', '插入\n前言\r\nA\r\nB\r\n尾行\n'],
			['前后改字', '用户\r\nA\r\n新 B\r\n修改\n', '用户\r\nA\r\nB\r\n修改\n'],
		])(mode + '逐步还原同一文件，保留两次写回之间的%s', async (_, middle, expected) => {
			const f = fixture({ 'A.md': '前言\r\nA\r\nB\r\n尾行\n' });
			const file = f.rawApp.vault.getMarkdownFiles()[0]!;
			const ok = await f.actions.writer.run('改好', async (tx) => {
				await tx.modify(file as never, (s) => s.replace('B', '新 B'));
				f.contents.set(file.path, middle);
				await tx.modify(file as never, (s) => s.replace('A', '新 A'));
				if (failure) throw new Error('disk full');
			});
			expect(ok).toBe(!failure);
			if (!failure) {
				expect(f.contents.get(file.path)).toBe(middle.replace('A', '新 A'));
				await undo();
				expect(showToast).toHaveBeenLastCalledWith('已撤销');
			}
			expect(f.contents.get(file.path)).toBe(expected);
		});
		it(mode + '不能用旧快照覆盖被并发改写的同一行，其他位置的同文行也不能代替它', async () => {
			const f = fixture({ 'A.md': 'A\nB\n新 B\n' });
			const file = f.rawApp.vault.getMarkdownFiles()[0]!;
			const ok = await f.actions.writer.run('改好', async (tx) => {
				await tx.modify(file as never, (s) => s.replace('B', '新 B'));
				f.contents.set(file.path, 'A\n用户改写\n新 B\n');
				await tx.modify(file as never, (s) => s.replace('A', '新 A'));
				if (failure) throw new Error('disk full');
			});
			expect(ok).toBe(!failure);
			if (!failure) await undo();
			expect(f.contents.get(file.path)).toBe((failure ? 'A' : '新 A') + '\n用户改写\n新 B\n');
			expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
		});
	}

	it('同篇两个同名同原文待办独立点击，旧行映射不能串到另一条', async () => {
		const path = '日记/2026-11-30.md'; const f = fixture({ [path]: '## 待办\n- [ ] A\n- [ ] A\n' }); await f.index.build();
		const tasks = f.index.tasksOn('2026-11-30');
		expect(await Promise.all(tasks.map((task) => f.actions.toggle(task)))).toEqual([true, true]);
		expect(f.contents.get(path)).toBe('## 待办\n- [x] A ✅ 2026-11-30\n- [x] A ✅ 2026-11-30\n');
	});
	it('索引通知在慢写中到达时，排队的旧快照仍连续有效', async () => {
		const path = '日记/2026-11-30.md'; const before = '## 待办\n- [ ] A\n'; const f = fixture({ [path]: before }); await f.index.build();
		const task = f.index.tasksOn('2026-11-30')[0]!;
		const original = f.rawApp.vault.process;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => { f.index.trigger('updated'); await original(file, fn); });
		expect(await Promise.all([f.actions.toggle(task), f.actions.toggle(task)])).toEqual([true, true]);
		expect(f.contents.get(path)).toBe(before);
	});
	it('四次并发连点同一旧快照依次勾上又取消，不报 LineChangedError', async () => {
		const path = '日记/2026-11-30.md'; const before = '## 待办\n- [ ] A\n';
		const f = fixture({ [path]: before }); await f.index.build(); const task = f.index.tasksOn('2026-11-30')[0]!;
		expect(await Promise.all(Array.from({ length: 4 }, () => f.actions.toggle(task)))).toEqual([true, true, true, true]);
		expect(f.contents.get(path)).toBe(before); expect(showToast).not.toHaveBeenCalled();
	});
	it('改字、时间、重复、排期、去日期都能接旧 raw；索引刷新后外部变化仍拒绝覆盖', async () => {
		const path = '会议.md'; const f = fixture({ [path]: '- [ ] 09:00 A [[项目]]\n' }); await f.index.build();
		const task = f.index.inbox({ since: '', exclude: [], hidden: [] }).items[0]!;
		await f.actions.editTaskText(task, 'B'); await f.actions.setTaskTime(task, '10:00', '11:00');
		await f.actions.setRepeat(task, 'every week'); await f.actions.reschedule(task, '2026-12-02'); await f.actions.clearDue(task);
		expect(f.contents.get(path)).toBe('- [ ] 10:00 - 11:00 B [[项目]] 🔁 every week\n');
		f.index.trigger('updated'); f.contents.set(path, '- [ ] 手动改过\n');
		expect(await f.actions.toggle(task)).toBe(false); expect(f.contents.get(path)).toBe('- [ ] 手动改过\n');
	});
	it('不同 Tx 对同篇笔记的读改写按路径排队；多条写入和属性都不覆盖', async () => {
		const f = fixture({ 'A.md': 'start' }); const file = f.rawApp.vault.getAbstractFileByPath('A.md')!;
		const original = f.rawApp.vault.process; let active = 0, max = 0;
		vi.spyOn(f.rawApp.vault, 'process').mockImplementation(async (file, fn) => {
			active++; max = Math.max(max, active); await Promise.resolve(); await original(file, fn); active--;
		});
		const one = new Tx(f.app, f.index), two = new Tx(f.app, f.index);
		await Promise.all([one.modify(file as never, (c) => c + '1'), two.modify(file as never, (c) => c + '2')]);
		expect(max).toBe(1); expect(f.contents.get('A.md')).toBe('start12');
	});
	it('多文件事务失败整组退回，撤销时用户已改过就完全不动', async () => {
		const f = fixture({ 'A.md': 'a', 'B.md': 'b' }); const writer = new Writer(f.app, f.index);
		const a = f.rawApp.vault.getAbstractFileByPath('A.md')!, b = f.rawApp.vault.getAbstractFileByPath('B.md')!;
		expect(await writer.run('改好', async (tx) => { await tx.modify(a as never, () => 'aa'); await tx.modify(b as never, () => null); })).toBe(false);
		expect([...f.contents.values()]).toEqual(['a', 'b']);
		await writer.run('改好', async (tx) => { await tx.modify(a as never, () => 'aa'); await tx.modify(b as never, () => 'bb'); });
		f.contents.set('A.md', '用户改过'); await undo(); expect([...f.contents.values()]).toEqual(['用户改过', 'bb']);
	});
});

describe('快速笔记、日程、期间、习惯', () => {
	it.each(['- 09:01 🙂 旧正文', '* 🙂 旧正文', '- 旧正文', '- 09:00旧正文', '1. 🙂 旧正文', '2) 09:00 旧正文'])('快速笔记 %s 只改正文并保留前缀；清空整块删除都可撤销', async (first) => {
		const path = '日记/2026-11-30.md'; const before = `## 快速笔记\n${first}\n  第二行\n\n- 10:00 邻居\n`;
		const f = fixture({ [path]: before }); await f.index.build();
		const memo = f.index.memosOn('2026-11-30').find((m) => m.line === 1)!;
		expect(await f.actions.editMemo('2026-11-30', memo, '新正文\n新续行')).toBe(true);
		expect(f.contents.get(path)).toContain((first === '- 09:00旧正文' ? '- 新正文' : first.replace('旧正文', '新正文')) + '\n  新续行');
		await undo(); expect(f.contents.get(path)).toBe(before);
		expect(await f.actions.editMemo('2026-11-30', memo, '')).toBe(true);
		expect(f.contents.get(path)).toBe('## 快速笔记\n\n- 10:00 邻居\n');
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('快速笔记续行被外部改过，改删都不能覆盖', async () => {
		const path = '日记/2026-11-30.md'; const f = fixture({ [path]: '## 快速笔记\n- 原文\n  续行\n' }); await f.index.build();
		const memo = parseMemos(f.contents.get(path)!)[0]!;
		f.contents.set(path, '## 快速笔记\n- 原文\n  用户改过\n');
		expect(await f.actions.editMemo('2026-11-30', memo, '覆盖')).toBe(false);
		expect(await f.actions.deleteMemo('2026-11-30', memo)).toBe(false);
		expect(f.contents.get(path)).toContain('用户改过');
	});
	it('日程标题和时间单行修改，跨天结束日期保留，撤销逐字还原', async () => {
		const path = '日记/2026-11-30.md'; const raw = '- 09:00 - 2026-12-01 18:00 出差'; const before = `## 日程\n${raw}\n其它\n`;
		const f = fixture({ [path]: before }); const schedule = { ...parseScheduleLine(raw)!, date: '2026-11-30', line: 1, raw };
		expect(await f.actions.editSchedule(schedule, path, { title: '新名', start: '10:00', end: '19:00' })).toBe(true);
		expect(f.contents.get(path)).toBe('## 日程\n- 10:00 - 2026-12-01 19:00 新名\n其它\n');
		await undo(); expect(f.contents.get(path)).toBe(before);
	});
	it('期间改名两天标签合并，一次撤销逐字还原', async () => {
		const initial = { '日记/2026-11-30.md': '---\ntags: ["工作","期间/旧","期间/新"]\n---\n正文\n',
			'日记/2026-12-01.md': '---\ntags: ["期间/旧"]\n---\n原文\n' };
		const f = fixture(initial); await f.index.build();
		expect(await f.actions.renameSpan('旧', '新', ['2026-11-30', '2026-12-01'])).toBe(true);
		for (const text of f.contents.values()) { expect(text).not.toContain('期间/旧'); expect(text.match(/期间\/新/g)).toHaveLength(1); }
		await undo(); expect(Object.fromEntries(f.contents)).toEqual(initial);
	});
	it('期间名有空格时沿用规范化标签键', async () => {
		const f = fixture();
		await f.actions.addSpan('英语 学习', ['2026-11-30']);
		await f.actions.renameSpan('英语-学习', '每日 英语', ['2026-11-30']);
		expect(f.contents.get('日记/2026-11-30.md')).toContain('期间/每日-英语');
	});
	it('新建期间传入 categoryId 写入 期间/<id>/<name> 且单次撤销还原，未传则写入 期间/<name>', async () => {
		const initial = {
			'日记/2026-11-30.md': '---\ntags: []\n---\n正文\n',
			'日记/2026-12-01.md': '---\ntags: []\n---\n正文\n',
		};
		const f = fixture(initial);
		expect(await f.actions.addSpan('出差', ['2026-11-30', '2026-12-01'], '工作')).toBe(true);
		expect(f.contents.get('日记/2026-11-30.md')).toContain('期间/工作/出差');
		expect(f.contents.get('日记/2026-12-01.md')).toContain('期间/工作/出差');
		await undo();
		expect(Object.fromEntries(f.contents)).toEqual(initial);
		expect(await f.actions.addSpan('休假', ['2026-11-30'])).toBe(true);
		expect(f.contents.get('日记/2026-11-30.md')).toContain('期间/休假');
		expect(f.contents.get('日记/2026-11-30.md')).not.toContain('期间/工作/休假');
		expect(await f.actions.addSpan('生活/复盘', ['2026-12-01'], '工作')).toBe(true);
		expect(f.contents.get('日记/2026-12-01.md')).toContain('期间/工作/复盘');
	});
	it.each(['zh', 'en'] as const)('习惯编辑和归档沿用 %s 键，频率同语言，历史正文与颜色不动，可撤销', async (lang) => {
		const path = '习惯/阅读.md'; const before = lang === 'en' ? '---\nfrequency: daily\nstart: 2026-11-01\nshowInSidebar: true\ncolor: blue\n---\n正文\n'
			: '---\n频率: 每天\n开始: 2026-11-01\n显示在侧栏: true\n颜色: 蓝\n---\n正文\n';
		const f = fixture({ [path]: before });
		expect(await f.actions.updateHabit(path, { frequency: '工作日', start: '2026-11-02', end: '', sidebar: false })).toBe(true);
		expect(listHabits(f.app, '习惯')[0]).toMatchObject({ frequency: '工作日', start: '2026-11-02', sidebar: false, tags: [] });
		expect(f.contents.get(path)).toContain(lang === 'en' ? 'frequency: "weekdays"' : '频率: "工作日"');
		expect(f.contents.get(path)).toContain(lang === 'en' ? 'end: ""' : '结束: ""');
		await undo(); expect(f.contents.get(path)).toBe(before);
		expect(await f.actions.archiveHabit(path)).toBe(true); expect(listHabits(f.app, '习惯')[0]?.end).toBe('2026-11-29');
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('已归档'); await undo(); expect(f.contents.get(path)).toBe(before);
	});
});
