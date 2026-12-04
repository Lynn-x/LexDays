// 项目页的聚合：单一关联规则、0 待办的项目、总览分区、单项目统计和按年月的时间线、零读盘。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { type TFile, vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { groupFeed } from '../src/domain/project';
import { initialSettings, type FolderLayout } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { dayDeadlines, projectDetail, projectsFigures, projectsOverview, projectsSchedules, projectsShare, projectsTrend, projectsUpcoming, stalledProjects, type FeedItem } from '../src/stores/projects';

const TODAY = '2026-12-04';
const HOME = '项目/00. 青禾主页.md';

const VAULT: Record<string, string> = {
	[HOME]: [
		'---', 'type: 项目', 'project: 青禾', 'aliases: ["QH"]', 'tags: ["项目", "工作"]', '状态: 进行中', '截止: 2026-12-31', '---', '',
		'> [!info] 定位', '> 整理花园展览的设计与布置。', '',
		'## 🚩 里程碑',
		'- [x] 原型能跑 📅 2026-11-30 ✅ 2026-11-29',
		'- [ ] 一期交付 📅 2026-12-18',
		'- [-] 砍掉的 📅 2026-12-20 ❌ 2026-12-01',
		'- [ ] 还没定日期',
		'',
		'## 进度',
		'- [ ] 主页里的普通待办',
	].join('\n'),
	'Projects/Empty.md': '---\ntype: project\nstatus: paused\n---\n\nA quiet side project.\n\n## Milestones\n\n',
	'项目/旧案.md': '---\ntype: 项目\n状态: 已交付\n截止: 2026-10-01\n---\n',
	'项目/项目主页模板.md': '---\ntype: 项目\n状态: 进行中\n---\n## 里程碑\n- [ ] 模板里的里程碑\n',
	'日记/2026-11-28.md': '## 日程\n- 09:00 - 2026-11-29 18:00 出差深圳 [[00. 青禾主页|青禾]]\n## 待办\n- [x] 跑通样例联动 [[青禾]] ✅ 2026-11-28\n- [ ] 和项目无关的事\n',
	'日记/2026-12-01.md': '---\ntags: ["期间/青禾"]\n---\n',
	'日记/2026-12-02.md': '---\ntags: ["期间/青禾"]\n---\n',
	'日记/2026-12-04.md': '## 日程\n- 10:00 周会 [[青禾]]\n- 16:00 和项目无关的会\n## 待办\n- [ ] 整理口径 [[项目/00. 青禾主页]]\n- [ ] 14:00 - 15:30 写方案 [[QH]]\n- [ ] 纪要里来的 (来源: [[青禾]])\n',
	'日记/2026-12-09.md': '## 日程\n- 14:00 - 15:30 评审会 [[青禾]]\n## 待办\n- [ ] 准备评审材料 [[青禾]] [[Empty]]\n',
	'日记/2026-12-10.md': '---\ntags: ["期间/工作/青禾"]\n---\n',
	'纪要/周会.md': '- [ ] 没日期的事 [[青禾]]\n- [x] 早先做完的 [[青禾]] ✅ 2026-11-20\n- [ ] 链到普通笔记 [[某本书]]\n',
	'某本书.md': '普通笔记\n',
};

async function fixture(vault: Record<string, string> = VAULT, layout: FolderLayout = 'nested') {
	const h = vaultHarness();
	for (const [path, text] of Object.entries(vault)) h.add(path, text);
	const settings = initialSettings('zh', false);
	settings.folderLayout = layout;
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	await index.build();
	return { ...h, settings, index, projects, host: { settings, index, projects } };
}

beforeEach(() => {
	vi.clearAllMocks(); setLang('zh');
	vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const texts = (items: FeedItem[]) => items.map((i) => i.task?.display ?? i.schedule?.title.replace(/\s*\[\[.*$/, '') ?? `${i.span!.start}–${i.span!.end}`);

describe('索引：项目笔记和三个标记', () => {
	it('一条待办都没有的项目笔记也被解析，读得到终点；模板不算项目', async () => {
		const f = await fixture();
		expect(f.projects.list().map((p) => p.name).sort()).toEqual(['Empty', '旧案', '青禾'].sort());
		expect(f.index.projectGoal('Projects/Empty.md')).toEqual({ text: 'A quiet side project.', line: 5, raw: 'A quiet side project.', editable: true });
		expect(f.index.projectGoal('项目/旧案.md')?.text).toBe('');
		expect(f.index.projectGoal(HOME)?.text).toBe('整理花园展览的设计与布置。');
		expect(f.index.projectGoal('项目/项目主页模板.md')).toBeUndefined();
		expect(f.index.projectGoal('某本书.md')).toBeUndefined();
	});
	it('里程碑标题下的待办标上 milestone，同一篇里别处的不标；每条待办、日程带全部链接', async () => {
		const f = await fixture();
		const own: [string, boolean][] = [];
		f.index.eachTask((t) => { if (t.path === HOME) own.push([t.description, !!t.milestone]); });
		expect(own).toEqual([['原型能跑', true], ['一期交付', true], ['砍掉的', true], ['还没定日期', true], ['主页里的普通待办', false]]);
		expect(f.index.tasksOn('2026-12-09')[0]!.links).toEqual(['青禾', 'Empty']);
		expect(f.index.schedulesOn('2026-11-28')[0]!.links).toEqual(['00. 青禾主页']);
	});
	it('当天的里程碑排在普通待办前面', async () => {
		const f = await fixture({ ...VAULT, '日记/2026-12-18.md': '## 待办\n- [ ] 09:00 当天的普通待办\n' });
		expect(f.index.tasksOn('2026-12-18').map((t) => t.description)).toEqual(['一期交付', '09:00 当天的普通待办']);
	});
	it('项目笔记改了（仍然没有待办）也会重新解析，版本号加一', async () => {
		const f = await fixture();
		const file = f.rawApp.vault.getAbstractFileByPath('Projects/Empty.md')!;
		const before = f.index.version;
		const next = '---\ntype: project\nstatus: paused\n---\n\nA louder goal.\n';
		f.contents.set('Projects/Empty.md', next);
		await f.index.onChanged(file as never, next, f.cache(file as never));
		expect(f.index.projectGoal('Projects/Empty.md')?.text).toBe('A louder goal.');
		expect(f.index.version).toBeGreaterThan(before);
		// 不再是项目：终点从索引里拿掉
		const plain = 'A louder goal.\n';
		f.contents.set('Projects/Empty.md', plain);
		await f.index.onChanged(file as never, plain, f.cache(file as never));
		expect(f.index.projectGoal('Projects/Empty.md')).toBeUndefined();
	});
	it('期间按显示名找，连着的几天合成一段，带分类段的也认', async () => {
		const f = await fixture();
		expect(f.index.spanRuns(['青禾'])).toEqual([{ name: '青禾', start: '2026-12-01', end: '2026-12-02' }, { name: '青禾', start: '2026-12-10', end: '2026-12-10' }]);
		expect(f.index.spanRuns(['没有的期间', ''])).toEqual([]);
	});
	it.each(['nested', 'flat'] as const)('%s 模式的项目期间按所选日记聚合，切换和删除后跟随回退，不额外读盘', async (layout) => {
		const flat = '日记/2026-12-01.md';
		const nested = '日记/2026年12月/2026-W49/2026-12-01.md';
		const f = await fixture({
			[flat]: '---\ntags: ["期间/旧案"]\n---\n',
			[nested]: '---\ntags: ["期间/工作/青禾"]\n---\n',
			'日记/2026-12-02.md': '---\ntags: ["期间/青禾"]\n---\n',
			'日记/2026年12月/2026-W49/2026-12-02.md': '---\ntags: ["期间/青禾"]\n---\n',
		}, layout);
		const verify = (selected: FolderLayout) => {
			expect(f.index.spanRuns(['青禾'])).toEqual([{
				name: '青禾', start: selected === 'nested' ? '2026-12-01' : '2026-12-02', end: '2026-12-02',
			}]);
			expect(f.index.spanRuns(['旧案'])).toEqual(selected === 'nested' ? [] : [{ name: '旧案', start: '2026-12-01', end: '2026-12-01' }]);
		};
		f.cachedRead.mockClear();
		verify(layout);
		expect(f.cachedRead).not.toHaveBeenCalled();
		const next = layout === 'nested' ? 'flat' : 'nested';
		f.settings.folderLayout = next;
		await f.index.refreshStorageSettings();
		f.cachedRead.mockClear();
		verify(next);
		const path = next === 'nested' ? nested : flat;
		await f.rawApp.fileManager.trashFile(f.rawApp.vault.getAbstractFileByPath(path) as TFile);
		f.index.onDeleted(path);
		verify(layout);
		expect(f.cachedRead).not.toHaveBeenCalled();
	});
	it('删除无待办的项目也清除终点、更新索引版本并通知视图', async () => {
		const f = await fixture();
		const updated = vi.fn();
		f.index.on('updated', updated);
		const version = f.index.version;
		const path = 'Projects/Empty.md';
		await f.rawApp.fileManager.trashFile(f.rawApp.vault.getAbstractFileByPath(path) as TFile);
		f.index.onDeleted(path);
		expect(f.index.projectGoal(path)).toBeUndefined();
		expect(f.index.version).toBeGreaterThan(version);
		await vi.waitFor(() => expect(updated).toHaveBeenCalled());
	});
});

describe('单一关联规则：链到项目，或写在项目笔记里', () => {
	it('链接的五种认法：项目名、短名、路径、文件名、别名', async () => {
		const f = await fixture();
		for (const target of ['青禾', '00. 青禾主页', '项目/00. 青禾主页', '项目/00. 青禾主页.md', 'QH', '10-别处/00. 青禾主页', '青禾#计划']) {
			expect(f.projects.resolve(target)?.path, target).toBe(HOME);
		}
		expect(f.projects.resolve('某本书')).toBeUndefined();
		expect(f.projects.ofLinks(['某本书', 'QH', '青禾', 'Empty']).map((p) => p.name)).toEqual(['青禾', 'Empty']);
	});
	it('日记里带链接的待办、日程、时间块，纪要里的待办，项目笔记里没写链接的待办，都归这个项目', async () => {
		const f = await fixture();
		const d = projectDetail(f.host, HOME, TODAY)!;
		expect(texts(d.items.filter((i) => i.kind === 'task')).sort()).toEqual(['主页里的普通待办', '跑通样例联动', '整理口径', '写方案', '准备评审材料', '没日期的事', '早先做完的'].sort());
		expect(texts(d.items.filter((i) => i.kind === 'milestone'))).toEqual(['原型能跑', '一期交付', '砍掉的', '还没定日期']);
		expect(texts(d.items.filter((i) => i.kind === 'schedule'))).toEqual(['出差深圳', '周会', '评审会']);
		expect(d.items.filter((i) => i.kind === 'span').map((i) => i.span)).toEqual([
			{ name: '青禾', start: '2026-12-01', end: '2026-12-02' }, { name: '青禾', start: '2026-12-10', end: '2026-12-10' }]);
	});
	it('没链接的、只在「来源」括号里提到的、链到普通笔记的，都不算', async () => {
		const f = await fixture();
		const all = texts(projectDetail(f.host, HOME, TODAY)!.items);
		for (const other of ['和项目无关的事', '纪要里来的', '链到普通笔记', '和项目无关的会', '模板里的里程碑']) expect(all).not.toContain(other);
	});
	it('一条待办链了两个项目，在两个项目里都出现', async () => {
		const f = await fixture();
		expect(texts(projectDetail(f.host, HOME, TODAY)!.items)).toContain('准备评审材料');
		const empty = projectDetail(f.host, 'Projects/Empty.md', TODAY)!;
		expect(texts(empty.items)).toEqual(['准备评审材料']);
		expect(empty.tasks).toEqual({ done: 0, total: 1 });
	});
	it('不是项目的路径返回 null', async () => {
		const f = await fixture();
		expect(projectDetail(f.host, '某本书.md', TODAY)).toBeNull();
		expect(projectDetail(f.host, '项目/项目主页模板.md', TODAY)).toBeNull();
	});
});

describe('总览：按 进行中 / 暂停 / 已完成 分区', () => {
	it('三个分区各归各的；0 待办的项目也在；颜色只来自 tags → 分类', async () => {
		const f = await fixture();
		const o = projectsOverview(f.host, TODAY);
		expect([o.active, o.paused, o.done].map((list) => list.map((s) => s.project.name))).toEqual([['青禾'], ['Empty'], ['旧案']]);
		expect(o.active[0]!.category).toMatchObject({ id: '工作', color: 'blue' });
		expect(o.paused[0]!.category).toBeNull();
		expect(Object.keys(o.active[0]!.project)).not.toContain('color');
	});
	it('每项的终点、截止倒计时、里程碑、待办、日程和时长、起止', async () => {
		const f = await fixture();
		const s = projectsOverview(f.host, TODAY).active[0]!;
		expect(s.goal).toBe('整理花园展览的设计与布置。');
		expect(s.deadline).toEqual({ date: '2026-12-31', daysLeft: 27, overdue: 0 });
		// 取消的里程碑不算
		expect(s.milestones).toEqual({ done: 1, total: 3 });
		// 不含里程碑：7 条里做完 2 条
		expect(s.tasks).toEqual({ done: 2, total: 7 });
		// 3 条日程：跨天 1980 分钟 + 没写结束按 60 + 90；再加写了起止钟点的待办 90
		expect(s.schedules).toEqual({ count: 3, minutes: 1980 + 60 + 90 + 90 });
		expect([s.first, s.last]).toEqual(['2026-11-20', TODAY]);
		expect(s.stalled).toBe(0);
		// 进行中的项目算出下一条待办（今天 12-04 的第一条普通待办），暂停和已完成项目不算 next
		expect(s.next?.description).toBe('整理口径 [[项目/00. 青禾主页]]');
		expect(projectsOverview(f.host, TODAY).paused[0]!.next).toBeUndefined();
		expect(projectsOverview(f.host, TODAY).done[0]!.next).toBeUndefined();
	});
	it('总览近期里程碑与近期日程只收进行中项目，跨项目同日程合并，暂停与已完成不混入', async () => {
		const f = await fixture({
			...VAULT,
			'项目/第二项.md': '---\ntype: 项目\ntags: ["生活"]\n状态: 进行中\n---\n',
			'日记/2026-12-09.md': '## 日程\n- 14:00 - 15:30 评审会 [[青禾]] [[第二项]] [[Empty]]\n## 待办\n- [ ] 准备评审材料 [[青禾]] [[Empty]]\n',
		});
		const up = projectsUpcoming(f.host, TODAY);
		expect(up.map((r) => [r.node.date, r.node.kind, r.project.shortName, r.category?.id ?? null])).toEqual([
			['2026-12-18', 'milestone', '青禾', '工作'],
			['2026-12-31', 'deadline', '青禾', '工作'],
		]);
		const scheds = projectsSchedules(f.host, TODAY);
		expect(scheds.map((r) => [r.schedule.date, r.schedule.start, r.projects.map((p) => p.project.shortName).sort()])).toEqual([
			['2026-12-04', '10:00', ['青禾']],
			['2026-12-09', '14:00', ['青禾', '第二项'].sort()],
		]);
	});
	it('已完成的项目过了截止日也不算超期；空项目各项都是 0、没有最近活跃日', async () => {
		const f = await fixture();
		const o = projectsOverview(f.host, TODAY);
		expect(o.done[0]!.deadline).toEqual({ date: '2026-10-01', daysLeft: -64, overdue: 0 });
		expect(o.done[0]).toMatchObject({ milestones: { done: 0, total: 0 }, tasks: { done: 0, total: 0 }, schedules: { count: 0, minutes: 0 }, first: undefined, last: undefined, stalled: 0 });
	});
	it('分区内按最近活跃日从新到旧', async () => {
		const f = await fixture({
			'项目/甲.md': '---\ntype: 项目\n---\n', '项目/乙.md': '---\ntype: 项目\n---\n', '项目/丙.md': '---\ntype: 项目\n---\n',
			'日记/2026-11-10.md': '## 待办\n- [x] a [[甲]] ✅ 2026-11-10\n',
			'日记/2026-12-03.md': '## 待办\n- [x] b [[乙]] ✅ 2026-12-03\n',
			'日记/2026-11-25.md': '## 待办\n- [ ] c [[丙]]\n',
		});
		expect(projectsOverview(f.host, TODAY).active.map((s) => [s.project.name, s.last])).toEqual([['乙', '2026-12-03'], ['丙', '2026-11-25'], ['甲', '2026-11-10']]);
	});
});

describe('单项目详情：统计 + 里程碑 + 以今天为界两头排的时间线', () => {
	it('统计、时间进度、里程碑按日期排（没日期的在后）', async () => {
		const f = await fixture();
		const d = projectDetail(f.host, HOME, TODAY)!;
		expect(d.milestoneList.map((m) => [m.description, m.date])).toEqual([['原型能跑', '2026-11-30'], ['一期交付', '2026-12-18'], ['砍掉的', '2026-12-20'], ['还没定日期', undefined]]);
		expect(d.goalEditable).toBe(true);
		// 没写开始：从最早一条记录 11-20 算到截止 12-31，共 41 天，过了 14 天
		expect(d.time).toBeCloseTo(14 / 41);
		expect(d).toMatchObject({ milestones: { done: 1, total: 3 }, tasks: { done: 2, total: 7 }, schedules: { count: 3 } });
		expect(Object.keys(d).join(',')).not.toMatch(/behind|late/);
	});
	it('某年某月是这个待办、某年某月是这个日程：按 YYYY-MM 分组，今天线上面正序、下面倒序', async () => {
		const f = await fixture();
		const feed = groupFeed(projectDetail(f.host, HOME, TODAY)!.items, TODAY, { kind: 'all', openOnly: false });
		const shape = (months: typeof feed.past) => months.map((m) => [m.ym, m.days.map((day) => [day.date, texts(day.items)])]);
		expect(texts(feed.undated).sort()).toEqual(['还没定日期', '主页里的普通待办', '没日期的事'].sort());
		expect(shape(feed.upcoming)).toEqual([['2026-12', [
			['2026-12-09', ['评审会', '准备评审材料']],
			['2026-12-10', ['2026-12-10–2026-12-10']],
			['2026-12-18', ['一期交付']],
			['2026-12-20', ['砍掉的']],
		]]]);
		expect(shape(feed.past)).toEqual([
			['2026-12', [['2026-12-04', ['周会', '写方案', '整理口径']], ['2026-12-01', ['2026-12-01–2026-12-02']]]],
			['2026-11', [['2026-11-30', ['原型能跑']], ['2026-11-28', ['出差深圳', '跑通样例联动']], ['2026-11-20', ['早先做完的']]]],
		]);
	});
	it('筛选：只看日程（含期间）、只看里程碑、只看没做完的', async () => {
		const f = await fixture();
		const items = projectDetail(f.host, HOME, TODAY)!.items;
		const flat = (kind: 'schedule' | 'milestone' | 'all', openOnly: boolean) => {
			const feed = groupFeed(items, TODAY, { kind, openOnly });
			return texts([...feed.undated, ...[...feed.upcoming, ...feed.past].flatMap((m) => m.days.flatMap((day) => day.items))]);
		};
		expect(flat('schedule', false)).toEqual(['评审会', '2026-12-10–2026-12-10', '周会', '2026-12-01–2026-12-02', '出差深圳']);
		expect(flat('milestone', false)).toEqual(['还没定日期', '一期交付', '砍掉的', '原型能跑']);
		// 做完和取消的待办、里程碑，过去的日程和期间都藏掉
		expect(flat('all', true).sort()).toEqual(['还没定日期', '主页里的普通待办', '没日期的事', '评审会', '准备评审材料', '2026-12-10–2026-12-10', '一期交付', '周会', '写方案', '整理口径'].sort());
	});
	it('没日期但做完了的用完成日期排；没日期也没做完的进「没有日期」', async () => {
		const f = await fixture();
		const items = projectDetail(f.host, HOME, TODAY)!.items;
		expect(items.find((i) => i.task?.description === '早先做完的 [[青禾]]')?.date).toBe('2026-11-20');
		expect(items.find((i) => i.task?.description === '没日期的事 [[青禾]]')?.date).toBeUndefined();
	});
});

describe('零读盘和缓存', () => {
	it('打开总览全部模块和详情不读任何文件，且复用同一次索引归集', async () => {
		const f = await fixture();
		const read = vi.spyOn(f.rawApp.vault, 'read');
		const eachTask = vi.spyOn(f.index, 'eachTask');
		const eachSchedule = vi.spyOn(f.index, 'eachSchedule');
		const cached = f.cachedRead.mock.calls.length;
		projectsOverview(f.host, TODAY);
		projectsFigures(f.host, TODAY);
		projectsTrend(f.host, TODAY);
		projectsShare(f.host, TODAY);
		projectsUpcoming(f.host, TODAY);
		projectsSchedules(f.host, TODAY);
		projectDetail(f.host, HOME, TODAY);
		projectDetail(f.host, 'Projects/Empty.md', TODAY);
		dayDeadlines(f.host, '2026-12-31', TODAY);
		stalledProjects(f.host, TODAY);
		expect(f.cachedRead.mock.calls.length).toBe(cached);
		expect(read).not.toHaveBeenCalled();
		expect(eachTask).toHaveBeenCalledTimes(1);
		expect(eachSchedule).toHaveBeenCalledTimes(1);
	});
	it('索引没变就用上次的聚合，总览和详情共用一次遍历；索引或项目名录变了才重算', async () => {
		const f = await fixture();
		const each = vi.spyOn(f.index, 'eachTask');
		projectsOverview(f.host, TODAY); projectDetail(f.host, HOME, TODAY); projectsOverview(f.host, TODAY);
		expect(each).toHaveBeenCalledTimes(1);
		f.projects.invalidate();
		projectsOverview(f.host, TODAY);
		expect(each).toHaveBeenCalledTimes(2);
		const file = f.rawApp.vault.getAbstractFileByPath('日记/2026-12-09.md')!;
		const next = '## 待办\n- [ ] 准备评审材料 [[青禾]]\n- [ ] 新加的一条 [[青禾]]\n';
		f.contents.set('日记/2026-12-09.md', next);
		await f.index.onChanged(file as never, next, f.cache(file as never));
		expect(projectsOverview(f.host, TODAY).active[0]!.tasks.total).toBe(8);
		expect(each).toHaveBeenCalledTimes(3);
	});
});

describe('截止行和停滞提醒', () => {
	async function stale() {
		const f = await fixture({
			'项目/停了.md': '---\ntype: 项目\n---\n', '项目/超期.md': '---\ntype: 项目\n截止: 2026-12-01\n---\n',
			'项目/暂停的.md': '---\ntype: 项目\n状态: 暂停\n截止: 2026-12-01\n---\n', '项目/没用过.md': '---\ntype: 项目\n---\n',
			'日记/2026-11-10.md': '## 待办\n- [x] a [[停了]] ✅ 2026-11-10\n- [x] b [[暂停的]] ✅ 2026-11-10\n',
			'日记/2026-12-03.md': '## 待办\n- [x] c [[超期]] ✅ 2026-12-03\n',
		});
		// 项目笔记自己最后修改的那天也算动静：都设成很久以前
		for (const p of f.projects.list()) (f.rawApp.vault.getAbstractFileByPath(p.path) as { stat: { mtime: number } }).stat.mtime = new Date('2026-11-01T12:00:00').getTime();
		f.projects.invalidate();
		return f;
	}
	it('进行中、挂过事、往后没排事、14 天没动才提示；超期单独算', async () => {
		const f = await stale();
		expect(stalledProjects(f.host, TODAY).map((s) => [s.project.name, s.days, s.overdue]).sort()).toEqual([['停了', 24, 0], ['超期', 0, 3]]);
	});
	it('排一件今天往后的事，或者项目笔记近期改过，就不提示', async () => {
		const f = await stale();
		f.add('日记/2026-12-08.md', '## 待办\n- [ ] 下一步 [[停了]]\n');
		await f.index.build();
		expect(stalledProjects(f.host, TODAY).map((s) => s.project.name)).toEqual(['超期']);
		const g = await stale();
		(g.rawApp.vault.getAbstractFileByPath('项目/停了.md') as { stat: { mtime: number } }).stat.mtime = new Date('2026-12-02T12:00:00').getTime();
		g.projects.invalidate();
		expect(stalledProjects(g.host, TODAY).map((s) => s.project.name)).toEqual(['超期']);
	});
	it('格子里的截止行：这天截止的项目，已完成的不画；过了且还在进行中才标超期', async () => {
		const f = await stale();
		expect(dayDeadlines(f.host, '2026-12-01', TODAY).map((d) => [d.project.name, d.overdue]).sort()).toEqual([['暂停的', false], ['超期', true]]);
		expect(dayDeadlines(f.host, '2026-12-02', TODAY)).toEqual([]);
		const g = await fixture();
		expect(dayDeadlines(g.host, '2026-10-01', TODAY)).toEqual([]);
		expect(dayDeadlines(g.host, '2026-12-31', TODAY).map((d) => [d.project.name, d.category?.id, d.overdue])).toEqual([['青禾', '工作', false]]);
	});
});
