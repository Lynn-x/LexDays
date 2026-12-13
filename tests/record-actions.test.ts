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

describe('重复待办事务', () => {
	it.each(['every day', 'every weekday', 'every week', 'every 2 weeks', 'every month'])('日记无日期 %s 写下一篇，子待办不复制，一次撤销两篇逐字还原', async (rule) => {
		const path = '日记/2026-11-30.md';
		const before = `## 待办\n- [ ] 09:00 练琴 🔁 ${rule} 🆔 taskid ^blockid\n  - [ ] 子待办\n\n## 快速笔记\n`;
		const f = fixture({ [path]: before }); await f.index.build();
		expect(await f.actions.toggle(f.index.tasksOn('2026-11-30')[0]!)).toBe(true);
		const date = rule === 'every 2 weeks' ? '2026-12-14' : rule === 'every week' ? '2026-12-07' : rule === 'every month' ? '2026-12-30' : '2026-12-01';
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
