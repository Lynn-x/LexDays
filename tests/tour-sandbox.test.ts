import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
import type LexDaysPlugin from '../src/main';
import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { Projects } from '../src/data/projects';
import { Tx, Writer } from '../src/data/writer';
import { initialSettings } from '../src/settings/defaults';
import { addDays, todayYmd, weekDays } from '../src/domain/dates';
import { isDone, isOpen } from '../src/domain/task';
import { parseSpanTag } from '../src/domain/category';
import { setLang, t } from '../src/i18n';
import { demoNotes } from '../src/tour/demo';
import { fiveModel } from '../src/stores/five';
import { todayModel } from '../src/stores/today';
import { weekModel } from '../src/stores/week';
import { vaultHarness } from './support/obsidian';

const TODAY = '2026-12-03'; // 周四

function setup(lang: 'zh' | 'en' = 'zh') {
	setLang(lang);
	const h = vaultHarness();
	const settings = initialSettings(lang, false);
	settings.overdueSince = '2026-01-01';
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	const plugin = { app: h.app, settings, index, projects, actions, showLunar: () => false } as LexDaysPlugin;
	const enter = () => index.enterSandbox(demoNotes(todayYmd(), settings, t));
	return { ...h, settings, index, projects, actions, plugin, enter };
}

/** 用户自己的库：今天、昨天、去年今天各一篇日记，外加一篇带待办的普通笔记 */
function seed(h: ReturnType<typeof setup>) {
	const folder = h.settings.dailyFolder ? `${h.settings.dailyFolder}/` : '';
	h.add(`${folder}${TODAY}.md`, '---\ntags: ["期间/我的出差"]\n心情: 2\n---\n## 今日总结\n\n我自己的总结\n\n## 日程\n\n- 08:00 - 09:00 我的晨会\n\n## 待办\n\n- [ ] 我的待办甲\n- [x] 我的待办乙\n\n## 快速笔记\n\n- 07:30 我的速记\n');
	h.add(`${folder}${addDays(TODAY, -1)}.md`, '## 待办\n\n- [ ] 昨天没做完的\n');
	h.add(`${folder}2025-12-03.md`, '## 今日总结\n\n去年我写的一句\n');
	h.add('会议.md', '- [ ] 会议里的待办 📅 2026-12-04\n');
}

function snapshot(h: ReturnType<typeof setup>) {
	const week = weekModel(h.plugin, TODAY);
	return JSON.stringify({
		week: { days: week.days.map((d) => ({ ...d, schedMap: [...d.schedMap] })), share: week.share, habits: week.habits },
		today: todayModel(h.plugin),
		five: fiveModel(h.plugin, TODAY),
		stats: h.index.stats(),
	});
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 3, 12)); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); setLang('zh'); });

describe('示例内容：少而全', () => {
	const cases = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'].flatMap((day) => [[day, 1], [day, 0]] as const);
	it.each(cases)('今天是 %s、一周从 %i 开始：4 条待办、3 段日程、1 条期间，只有今天有快速笔记和总结', async (day, weekStart) => {
		vi.setSystemTime(new Date(`${day}T12:00:00`));
		const h = setup(); h.settings.weekStart = weekStart; await h.index.build(); h.enter();
		const week = weekModel(h.plugin, day);
		const tasks = week.days.flatMap((d) => d.tasks), schedules = week.days.flatMap((d) => d.daySchedules);
		expect(tasks).toHaveLength(4); expect(tasks.filter((x) => isDone(x.status)).length).toBeGreaterThanOrEqual(1);
		// 过去的日子不留没做完的：侧栏不会凭空多出「已过期」
		expect(tasks.filter((x) => isOpen(x.status) && x.date! < day)).toEqual([]); expect(h.index.overdue(day, '2020-01-01')).toEqual([]);
		expect(week.days.find((d) => d.today)!.tasks.map((x) => isOpen(x.status))).toEqual([true]);
		expect(schedules).toHaveLength(3); expect(schedules.every((s) => !!s.end && s.end > s.start)).toBe(true);
		// 稀疏：每天最多 1 条待办、1 段日程，至少一天完全空着
		for (const d of week.days) { expect(d.tasks.length).toBeLessThanOrEqual(1); expect(d.daySchedules.length).toBeLessThanOrEqual(1); }
		expect(week.days.some((d) => !d.tasks.length && !d.schedules.length && !d.summary && !d.memos.length)).toBe(true);
		// 期间：第 2、3 天连着，八格和时间轴里都只占一道
		const spanned = week.days.filter((d) => d.spanGrid.some(Boolean)).map((d) => d.date);
		expect(spanned).toEqual(weekDays(day, weekStart).slice(1, 3)); expect(week.spanLanes).toBe(1);
		expect(week.days.find((d) => d.date === spanned[0])!.spanGrid[0]).toMatchObject({ cols: 2, start: true });
		// 快速笔记和今日总结只在今天
		expect(week.days.filter((d) => d.memos.length).map((d) => d.date)).toEqual([day]);
		expect(week.days.filter((d) => d.summary).map((d) => d.date)).toEqual([day]);
		const today = todayModel(h.plugin);
		expect(today.memos.map((m) => m.time)).toEqual(['09:15', '14:30']); expect(today.summary.split('\n')).toHaveLength(2);
		expect(today.todays).toHaveLength(1); expect(today.inbox.total).toBe(0);
	});
	it('占比条由 3 段日程撑出用户自己的三个分类色；每条待办也带分类', async () => {
		const h = setup(); await h.index.build(); h.enter();
		const week = weekModel(h.plugin, TODAY);
		expect(week.share.map((seg) => seg.id).sort()).toEqual(h.settings.categories.map((c) => c.id).sort());
		expect(week.share.map((seg) => seg.color).sort()).toEqual(h.settings.categories.map((c) => c.color).sort());
		expect(week.share.reduce((n, seg) => n + seg.minutes, 0)).toBe(90 + 60 + 90);
		const ids = h.settings.categories.map((c) => c.id);
		for (const task of week.days.flatMap((d) => d.tasks)) expect(ids.some((id) => task.raw.endsWith(` #${id}`))).toBe(true);
	});
	it('五年视图：今年今天是同一份分点总结加一枚开心贴纸，去年今天有一句', async () => {
		const h = setup(); await h.index.build(); h.enter();
		const years = fiveModel(h.plugin, TODAY).days[0]!.years;
		const now = years.find((y) => y.now)!, last = years.find((y) => y.year === 2025)!;
		expect(now.text).toBe(todayModel(h.plugin).summary); expect(now.text.split('\n')).toHaveLength(2); expect(now.mood?.kind).toBe('happy');
		expect(last.text).toBe('搬进新家的第一个周末，阳光很好。'); expect(last.mood?.kind).toBe('calm');
		expect(years.filter((y) => y.text).map((y) => y.year)).toEqual([2025, 2026]);
	});
	it('英文界面整套示例都是英文，期间名能当标签用', async () => {
		const h = setup('en'); await h.index.build();
		const notes = demoNotes(TODAY, h.settings, t);
		for (const note of notes) expect(`${note.content}${JSON.stringify(note.frontmatter)}`).not.toMatch(/[一-鿿]/);
		const tags = notes.flatMap((note) => (note.frontmatter?.tags as string[] | undefined) ?? []);
		expect(new Set(tags).size).toBe(1); expect(tags[0]).not.toMatch(/\s/);
		expect(parseSpanTag(tags[0]!, h.settings.spanPrefix)).toEqual({ categoryId: h.settings.categories[2]!.id, name: 'Vacation' });
		h.enter();
		expect(todayModel(h.plugin).memos.map((m) => m.text)).toEqual(['Grabbed a hot latte; great weather today', 'Pick up a package on the way home']);
		expect(fiveModel(h.plugin, TODAY).days[0]!.years.find((y) => y.now)!.mood?.kind).toBe('happy');
	});
	it('跟着用户的设置走：自定义标题、嵌套日记目录、一个分类都没有时也摆得出来', async () => {
		const h = setup();
		Object.assign(h.settings, { tasksHeading: '### 要做的', notesHeading: '随手记', summaryHeading: '# 小结', scheduleHeading: '## 安排', spanPrefix: 'span/',
			categories: [], dailyFolder: '手账/日记', folderLayout: 'nested', monthFolderFormat: 'YYYY-MM' });
		await h.index.build(); h.enter();
		const week = weekModel(h.plugin, TODAY);
		expect(week.days.flatMap((d) => d.tasks)).toHaveLength(4); expect(week.days.flatMap((d) => d.daySchedules)).toHaveLength(3);
		expect(week.days.flatMap((d) => d.tasks).every((x) => !x.raw.includes('#'))).toBe(true);
		// 没有分类就没有占比条，引导会自动跳过那一步
		expect(week.share).toEqual([]);
		expect(week.days.filter((d) => d.spanGrid.some(Boolean))).toHaveLength(2);
		expect(todayModel(h.plugin).memos).toHaveLength(2); expect(todayModel(h.plugin).summary.split('\n')).toHaveLength(2);
		expect(h.index.dailyPath(TODAY)).toMatch(/^手账\/日记\/.+2026-12-03\.md$/);
	});
	it('演示里结果落下之前先不带的那一条：只少那一条，别的一字不差；落下后就是完整的这一份', async () => {
		const h = setup(); await h.index.build();
		const view = () => { const today = todayModel(h.plugin), cell = weekModel(h.plugin, TODAY).days.find((d) => d.today)!; return { memos: today.memos.map((m) => [m.text, m.mood]), tasks: today.todays.map((x) => x.display), summary: today.summary.split('\n').filter(Boolean).length, mood: today.mood, cellMemos: cell.memos.length, cellTasks: cell.tasks.length, cellSummary: cell.summary.split('\n').filter(Boolean).length }; };
		const others = () => JSON.stringify(weekModel(h.plugin, TODAY).days.filter((d) => !d.today).map((d) => ({ ...d, schedMap: [...d.schedMap] })));
		h.enter(); const full = view(), rest = others();
		expect(full).toMatchObject({ memos: [['早上顺路买了热拿铁，今天天气真好', 5], ['晚上回家记得顺路拿快递', undefined]], tasks: ['整理本周计划 #工作'], summary: 2, mood: 5, cellMemos: 2, cellTasks: 1, cellSummary: 2 });
		const enter = (omit: Parameters<typeof demoNotes>[3]) => h.index.enterSandbox(demoNotes(TODAY, h.settings, t, omit));
		enter('memo'); expect(view()).toEqual({ ...full, memos: [full.memos[0]], cellMemos: 1 });
		enter('task'); expect(view()).toEqual({ ...full, tasks: [], cellTasks: 0 });
		enter('summary'); expect(view()).toEqual({ ...full, summary: 1, cellSummary: 1 }); expect(todayModel(h.plugin).summary).not.toContain('上午把方案初稿写完了');
		enter('mood'); expect(view()).toEqual({ ...full, memos: [full.memos[1]], mood: undefined, cellMemos: 1 });
		for (const omit of ['memo', 'task', 'summary', 'mood'] as const) { enter(omit); expect(others()).toBe(rest); expect(h.index.stats().daily).toBe(7); }
		enter(undefined); expect(view()).toEqual(full);
		expect(h.rawApp.vault.getMarkdownFiles()).toEqual([]); expect(h.contents.size).toBe(0);
	});
	it('2 月 29 日开始引导：不造一个不存在的去年今天', () => {
		const notes = demoNotes('2028-02-29', initialSettings('zh', false), (zh) => zh);
		expect(notes.every((note) => /^\d{4}-\d{2}-\d{2}$/.test(note.date) && note.date.startsWith('2028-'))).toBe(true);
	});
});

describe('沙盒只换读的一侧，退出后一字不差', () => {
	it('有内容的库：进去看到的全是示例，出来和进去前逐字节相同；全程不读正文、不建文件', async () => {
		const h = setup(); seed(h); await h.index.build();
		const before = snapshot(h), files = new Map(h.contents), reads = h.cachedRead.mock.calls.length;
		const updated = vi.fn(); h.index.on('updated', updated);
		const version = h.index.version;

		h.enter();
		expect(h.index.sandboxed).toBe(true); expect(updated).toHaveBeenCalledOnce(); expect(h.index.version).toBeGreaterThan(version);
		const inside = snapshot(h);
		expect(inside).not.toBe(before);
		for (const mine of ['我自己的总结', '我的晨会', '我的待办甲', '我的速记', '昨天没做完的', '去年我写的一句', '会议里的待办', '我的出差']) expect(inside).not.toContain(mine);
		for (const sample of ['整理本周计划', '周会', '年假', '晚上回家记得顺路拿快递']) expect(inside).toContain(sample);
		expect(todayModel(h.plugin).overdue).toEqual([]);

		h.index.leaveSandbox();
		expect(h.index.sandboxed).toBe(false); expect(updated).toHaveBeenCalledTimes(2);
		expect(snapshot(h)).toBe(before);
		expect(h.contents).toEqual(files); expect(h.rawApp.vault.getMarkdownFiles()).toHaveLength(4);
		expect(h.cachedRead.mock.calls).toHaveLength(reads);
		h.index.leaveSandbox(); expect(updated).toHaveBeenCalledTimes(2);
	});
	it('空库：进去立刻有示例，出来还是空的，库里一个文件都没多', async () => {
		const h = setup(); await h.index.build();
		const before = snapshot(h);
		expect(h.index.stats()).toEqual({ files: 0, tasks: 0, daily: 0 });
		h.enter(); expect(h.index.stats().tasks).toBe(4); expect(h.index.stats().daily).toBe(7);
		h.index.leaveSandbox();
		expect(snapshot(h)).toBe(before); expect(h.index.stats()).toEqual({ files: 0, tasks: 0, daily: 0 });
		expect(h.rawApp.vault.getMarkdownFiles()).toEqual([]); expect(h.contents.size).toBe(0);
	});
	it('示例期间库里的笔记照常更新（别处同步进来的改动），只是先不显示；退出就看到最新的', async () => {
		const h = setup(); seed(h); await h.index.build(); h.enter();
		const file = h.rawApp.vault.getAbstractFileByPath('会议.md')!;
		h.contents.set('会议.md', '- [ ] 会议里的待办 📅 2026-12-04\n- [ ] 同步进来的新待办 📅 2026-12-04\n');
		await h.index.onChanged(file as never, h.contents.get('会议.md')!, h.cache(file as never));
		const fresh = h.add('新笔记.md', '- [ ] 示例期间新建的 📅 2026-12-05\n'); await h.index.onCreated(fresh as never);
		expect(JSON.stringify(weekModel(h.plugin, TODAY).days)).not.toContain('同步进来的新待办');
		h.index.leaveSandbox();
		expect(h.index.tasksOn('2026-12-04').map((x) => x.display)).toEqual(['会议里的待办', '同步进来的新待办']);
		expect(h.index.tasksOn('2026-12-05').map((x) => x.display)).toEqual(['示例期间新建的']);
	});
	it('示例期间不混进用户自己的习惯；退出后习惯回来', async () => {
		const h = setup(); h.add(`${h.settings.habitFolder}/阅读.md`, '读书'); await h.index.build();
		expect(todayModel(h.plugin).habits.map((x) => x.name)).toEqual(['阅读']); expect(weekModel(h.plugin, TODAY).habits).toHaveLength(1);
		h.enter(); expect(todayModel(h.plugin).habits).toEqual([]); expect(weekModel(h.plugin, TODAY).habits).toEqual([]);
		h.index.leaveSandbox(); expect(todayModel(h.plugin).habits.map((x) => x.name)).toEqual(['阅读']);
	});
});

describe('示例期间一个字都不写', () => {
	function spied(h: ReturnType<typeof setup>) {
		return {
			create: vi.spyOn(h.rawApp.vault, 'create'), process: vi.spyOn(h.rawApp.vault, 'process'), createFolder: vi.spyOn(h.rawApp.vault, 'createFolder'),
			frontmatter: vi.spyOn(h.rawApp.fileManager, 'processFrontMatter'), trash: vi.spyOn(h.rawApp.fileManager, 'trashFile'),
		};
	}
	it('界面上点得到的每一种改动都不执行：不建日记、不改正文和属性、不打开笔记', async () => {
		const h = setup(); seed(h); await h.index.build();
		const mine = h.index.tasksOn(TODAY)[0]!, mySchedule = h.index.schedulesOn(TODAY)[0]!, myMemo = h.index.memosOn(TODAY)[0]!, myPath = h.index.dailyPath(TODAY)!;
		const files = new Map(h.contents); const spies = spied(h);
		h.enter();
		const demoTask = h.index.tasksOn(TODAY)[0]!, demoSchedule = h.index.schedulesOn(TODAY)[0]!, demoMemo = h.index.memosOn(TODAY)[0]!, demoPath = h.index.dailyPath(TODAY)!;
		const a = h.actions;
		const results = await Promise.all([
			// 示例里的条目
			a.toggle(demoTask), a.cancel(demoTask), a.editText(demoTask, '改一下'), a.reschedule(demoTask, addDays(TODAY, 1)), a.deleteTask(demoTask),
			a.setTaskTime(demoTask, '09:00', '10:00'), a.editMemo(TODAY, demoMemo, '改'), a.deleteMemo(TODAY, demoMemo),
			a.editSchedule(demoSchedule, demoPath, { title: '改' }), a.deleteSchedule(demoSchedule, demoPath), a.moveSchedule(demoSchedule, demoPath, addDays(TODAY, 1)),
			a.renameSpan('年假', '改名', [TODAY]), a.deleteSpan('年假', [TODAY]),
			// 新建
			a.addTask(TODAY, '新待办'), a.addTask(addDays(TODAY, 30), '没有日记的那天'), a.addMemo('新速记', false), a.addMemo('当待办记', true),
			a.setSummary(TODAY, '新总结'), a.setSummary('2024-12-03', '往年补一句'), a.addSpan('新期间', [TODAY, addDays(TODAY, 1)]),
			a.addSchedule(TODAY, { start: '13:00', end: '14:00', title: '新日程' }), a.setMood(TODAY, 5), a.toggleHabit('阅读', false),
			a.createHabit({ name: '跑步', frequency: '每天', start: TODAY, end: '', sidebar: true }),
			// 进引导前拿到的用户自己的条目（旧引用）也改不了
			a.toggle(mine), a.editText(mine, '趁机改我的'), a.deleteTask(mine), a.editSchedule(mySchedule, myPath, { title: '改我的' }), a.deleteMemo(TODAY, myMemo),
		]);
		expect(results.every((ok) => ok === false)).toBe(true);
		expect(await a.createProject('示例项目')).toBeNull();
		await a.openDaily(TODAY); await a.openDaily(addDays(TODAY, 30)); await a.openWeekly(TODAY); await a.openMonthly(TODAY);
		for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
		expect(h.openFile).not.toHaveBeenCalled();
		expect(h.contents).toEqual(files); expect(h.rawApp.vault.getMarkdownFiles()).toHaveLength(4);
	});
	it('绕过界面直接用写回事务也写不进去', async () => {
		const h = setup(); seed(h); await h.index.build();
		const files = new Map(h.contents); const spies = spied(h); h.enter();
		const file = h.rawApp.vault.getAbstractFileByPath('会议.md') as never;
		const tx = new Tx(h.app, h.index);
		await expect(tx.daily(addDays(TODAY, 40))).rejects.toThrow(); await expect(tx.note('新笔记.md', '内容')).rejects.toThrow();
		await expect(tx.modify(file, () => '改掉')).rejects.toThrow(); await expect(tx.frontmatter(file, (fm) => { fm.x = 1; })).rejects.toThrow();
		expect(await new Writer(h.app, h.index).run('保存', async (inner) => { await inner.note('又一篇.md', '内容'); })).toBe(false);
		for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
		expect(h.contents).toEqual(files);
	});
	it('退出后写回恢复正常，写进的是用户自己的日记', async () => {
		const h = setup(); seed(h); await h.index.build(); h.enter();
		expect(await h.actions.addTask(TODAY, '示例里加的')).toBe(false);
		h.index.leaveSandbox();
		expect(await h.actions.addTask(TODAY, '退出后加的')).toBe(true);
		const mine = h.contents.get(h.index.dailyPath(TODAY)!)!;
		expect(mine).toContain('- [ ] 退出后加的'); expect(mine).not.toContain('示例里加的'); expect(mine).not.toContain('整理本周计划');
		expect(h.index.tasksOn(TODAY).map((x) => x.display)).toContain('退出后加的');
	});
});
