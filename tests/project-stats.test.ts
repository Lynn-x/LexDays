import { describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { addDays } from '../src/domain/dates';
import { stripInlineMarkdown } from '../src/domain/markdown';
import { projectActivity, projectHeatmap, projectMilestoneTrack, projectOverviewFigures, projectOverviewShare, projectOverviewTrend, projectSparkline, projectTrend, type PortfolioProject, type StatsTask } from '../src/domain/project-stats';
import type { Schedule } from '../src/domain/schedule';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { initialSettings } from '../src/settings/defaults';
import { projectDetail, projectsFigures, projectsOverview, projectsShare, projectsTrend } from '../src/stores/projects';
import { vaultHarness } from './support/obsidian';

const TODAY = '2026-12-04';
const task = (props: Partial<StatsTask> = {}): StatsTask => ({ status: 'x', date: TODAY, ...props });
const schedule = (props: Partial<Schedule> = {}): Schedule => ({ date: TODAY, start: '09:00', end: '10:00', title: '会', links: [], line: 0, raw: '', ...props });
const activity = (tasks: StatsTask[] = [], schedules: Schedule[] = [], today = TODAY) => projectActivity({ tasks, schedules }, today);
const day = (days: ReturnType<typeof activity>, date = TODAY) => days.find((d) => d.date === date)!;

describe('项目投入和 16 周热力图', () => {
	it('空项目补齐 16×7、8 周/6 月序列和 56 天卡片；全部为零', () => {
		const days = activity();
		const heatmap = projectHeatmap(days, TODAY);
		expect(heatmap).toHaveLength(16); expect(heatmap.every((w) => w.length === 7)).toBe(true);
		expect(heatmap.flat().every((d) => d.score === 0 && d.level === 0)).toBe(true);
		expect(heatmap[0]![0]!.date).toBe('2026-08-17'); expect(heatmap[15]![6]!.date).toBe('2026-12-06');
		const trend = projectTrend(days, TODAY);
		expect(trend.weekly).toHaveLength(8); expect(trend.monthly).toHaveLength(6);
		expect([...trend.weekly, ...trend.monthly].every((p) => p.hours === 0 && p.doneTasks === 0)).toBe(true);
		const strip = projectSparkline(days, TODAY);
		expect(strip).toHaveLength(56); expect(strip[0]!.date).toBe('2026-10-10'); expect(strip[55]).toEqual({ date: TODAY, level: 0 });
	});
	it('完成数按完成日，钟点按排期日；取消、无日期、未来记录不进入活动', () => {
		const tasks = [task({ date: '2026-11-30', done: TODAY, time: '10:00', end: '11:30' }),
			task({ status: ' ', time: '14:00', end: '15:00' }), task({ date: undefined, noteDate: TODAY }),
			task({ status: 'X', date: undefined, done: TODAY }), task({ status: '-', time: '12:00', end: '13:00', done: TODAY }),
			task({ date: undefined }), task({ date: '2026-12-05' }), task({ status: ' ', date: '2026-12-05', time: '10:00', end: '11:00' })];
		const before = structuredClone(tasks);
		const days = activity(tasks, [schedule(), schedule({ start: '16:00', end: undefined }), schedule({ date: '2026-12-05' })]);
		expect(day(days)).toEqual({ date: TODAY, doneTasks: 3, eventCount: 3, minutes: 180, score: 9 });
		expect(day(days, '2026-11-30')).toMatchObject({ doneTasks: 0, eventCount: 1, minutes: 90, score: 2.5 });
		expect(days[days.length - 1]!.date).toBe(TODAY); expect(tasks).toEqual(before);
	});
	it('跨天按日拆时长，午夜结束不多记一次；无结束默认一小时可跨午夜', () => {
		const days = activity([], [schedule({ date: '2026-11-30', start: '23:30', endDate: '2026-12-01', end: '01:00' }),
			schedule({ date: '2026-12-01', start: '23:00', endDate: '2026-12-02', end: '00:00' }),
			schedule({ start: '23:30', end: undefined })]);
		expect(day(days, '2026-11-30')).toMatchObject({ eventCount: 1, minutes: 30 });
		expect(day(days, '2026-12-01')).toMatchObject({ eventCount: 2, minutes: 120 });
		expect(day(days, '2026-12-02')).toMatchObject({ eventCount: 0, minutes: 0 });
		expect(day(days)).toMatchObject({ eventCount: 1, minutes: 30 });
	});
	it('24:00 结束与次日 00:00 等价；只有开始钟点的待办保留活动次数', () => {
		const days = activity([task({ status: ' ', time: '13:00' })], [schedule({ start: '23:00', end: '24:00' })]);
		expect(day(days)).toMatchObject({ eventCount: 2, minutes: 60, doneTasks: 0, score: 3 });
	});
	it('只遍历统计窗口，窗口之前开始的长日程会裁切；坏日期、逆向钟点不污染数据', () => {
		const days = activity([task({ done: '2026-02-30' })], [schedule({ date: '2000-01-01', start: '00:00', endDate: '2026-07-01', end: '01:00' }),
			schedule({ date: '2026-02-30' }), schedule({ start: '12:00', end: '11:00' }), schedule({ endDate: 'bad' }), schedule({ start: '99:00' })]);
		expect(day(days, '2026-07-01')).toMatchObject({ minutes: 60, eventCount: 1 });
		expect(day(days)).toMatchObject({ minutes: 0, doneTasks: 0, eventCount: 0 });
	});
	it('非零 score 分成四档，相同分数同档；窗口以外不影响分位，本周未来仍为 0', () => {
		const tasks = [1, 2, 3, 4].flatMap((count, i) => Array.from({ length: count }, () => task({ date: addDays(TODAY, i - 3) })));
		const days = activity([...tasks, ...Array.from({ length: 20 }, () => task({ date: '2026-07-01' }))]);
		const cells = projectHeatmap(days, TODAY).flat();
		expect(cells.filter((c) => c.score > 0).map((c) => c.level)).toEqual([1, 2, 3, 4]);
		expect(cells.filter((c) => c.date > TODAY).every((c) => c.level === 0)).toBe(true);
		const equal = projectHeatmap(activity([task(), task({ date: '2026-12-03' })]), TODAY).flat().filter((c) => c.score > 0);
		expect(equal.map((c) => c.level)).toEqual([1, 1]);
	});
	it('周起始日可切换；56 天迷你热力条用自己的窗口且当天活动非零', () => {
		const days = activity([task({ date: '2026-10-09' }), task({ date: '2026-10-10' }), task()]);
		expect(projectHeatmap(days, TODAY, 0)[0]![0]!.date).toBe('2026-08-16');
		const strip = projectSparkline(days, TODAY);
		expect(strip.filter((c) => c.level > 0).map((c) => c.date)).toEqual(['2026-10-10', TODAY]);
	});
});

describe('周/月投入趋势和跨项目占比', () => {
	it('跨年/月拆桶，保留小数工时；周桶不拿月桶拼，当前周/月排除未来', () => {
		const today = '2027-01-02';
		const days = activity([task({ date: '2026-12-31', done: '2027-01-01' }), task({ date: '2026-12-30' }), task({ date: '2027-01-03' })],
			[schedule({ date: '2026-12-31', start: '23:30', endDate: '2027-01-01', end: '01:15' }), schedule({ date: '2027-01-03' })], today);
		const trend = projectTrend(days, today);
		expect(trend.monthly.map((p) => p.key)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01']);
		expect(trend.monthly[4]).toEqual({ key: '2026-12', label: '2026-12', hours: 0.5, doneTasks: 1 });
		expect(trend.monthly[5]).toEqual({ key: '2027-01', label: '2027-01', hours: 1.25, doneTasks: 1 });
		expect(trend.weekly[7]).toEqual({ key: '2026-12-28', label: '12-28', hours: 1.75, doneTasks: 2 });
	});
	it('空总览返回 tasks/0/空段，全部无时长才退化为完成数，过滤零值', () => {
		expect(projectOverviewShare([], TODAY)).toEqual({ mode: 'tasks', total: 0, segments: [] });
		const projects = [{ projectPath: 'A', name: '甲', color: 'blue' as const, activity: activity([task(), task({ date: '2026-11-05' }), task({ date: '2026-11-04' })]) },
			{ projectPath: 'B', name: '乙', color: 'gray' as const, activity: activity([task()]) }, { projectPath: 'C', name: '空', color: 'red' as const, activity: activity() }];
		const share = projectOverviewShare(projects, TODAY);
		expect(share.mode).toBe('tasks'); expect(share.total).toBe(3);
		expect(share.segments.map((s) => [s.projectPath, s.value, s.ratio])).toEqual([['A', 2, 2 / 3], ['B', 1, 1 / 3]]);
		const hours = projectOverviewShare([...projects, { projectPath: 'D', name: '丁', color: 'green', activity: activity([], [schedule({ start: '09:00', end: '09:30' })]) }], TODAY);
		expect(hours).toEqual({ mode: 'hours', total: 0.5, segments: [{ projectPath: 'D', name: '丁', color: 'green', value: 0.5, ratio: 1 }] });
	});
	it('时长只看近 30 天，范围外的钟点不阻止退化；比例合计为 1', () => {
		const share = projectOverviewShare([{ projectPath: 'A', name: '甲', color: 'blue', activity: activity([task()], [schedule({ date: '2026-11-04' })]) },
			{ projectPath: 'B', name: '乙', color: 'red', activity: activity([task(), task()]) }], TODAY);
		expect(share.mode).toBe('tasks'); expect(share.segments.reduce((n, p) => n + p.ratio, 0)).toBeCloseTo(1);
	});
	it('关键数字 projectOverviewFigures：近 30 天边界精确到天，暂停/已完成计入 30 天合计但不计入本周活跃，随每周起始日切换', () => {
		// TODAY = 2026-12-04（周五），30 天窗口起点 2026-11-05；周一作周起始是 2026-11-30，周日作周起始是 2026-11-29
		expect(projectOverviewFigures([], TODAY)).toEqual({ hours: 0, doneTasks: 0, weekActive: 0 });
		const projects: PortfolioProject[] = [
			{
				projectPath: '项目/甲.md', name: '甲', color: 'blue', active: true,
				// 11-05（第 30 天，算）+ 11-04（第 31 天，不算）+ 11-29（周日）完成 1 条 + 90 分钟日程
				activity: activity([task({ date: '2026-11-05' }), task({ date: '2026-11-04' }), task({ date: '2026-11-29' })],
					[schedule({ date: '2026-11-29', start: '09:00', end: '10:30' }), schedule({ date: '2026-11-04', start: '09:00', end: '11:00' })]),
			},
			{
				projectPath: '项目/乙.md', name: '乙', color: 'green', active: true,
				// 12-01（周二）只有无完成的时间块（score > 0）
				activity: activity([task({ status: ' ', date: '2026-12-01', time: '14:00', end: '15:00' })]),
			},
			{
				projectPath: '项目/丙.md', name: '丙', color: 'gray', active: false,
				// 暂停项目今天有活动：算进 30 天合计，不算进本周活跃
				activity: activity([task({ date: TODAY })], [schedule({ date: TODAY, start: '10:00', end: '11:00' })]),
			},
			{
				projectPath: '项目/丁.md', name: '丁', color: 'orange', active: true,
				activity: activity(),
			},
		];
		// 周一为每周起始日（2026-11-30）：甲的活动在 11-29（上周日），只有乙在本周活跃
		expect(projectOverviewFigures(projects, TODAY, 1)).toEqual({ hours: 3.5, doneTasks: 3, weekActive: 1 });
		// 周日为每周起始日（2026-11-29）：甲和乙都在本周活跃，暂停的丙仍不算
		expect(projectOverviewFigures(projects, TODAY, 0)).toEqual({ hours: 3.5, doneTasks: 3, weekActive: 2 });
	});
	it('跨项目近 8 周趋势 projectOverviewTrend：周键与单项目一致、每周合计等于各序列之和、过滤全零项目并稳定排序', () => {
		const single = projectTrend(activity(), TODAY, 1).weekly.map((w) => ({ key: w.key, label: w.label }));
		const empty = projectOverviewTrend([], TODAY, 1);
		expect(empty).toEqual({ weeks: single, series: [], hours: Array(8).fill(0), doneTasks: Array(8).fill(0) });

		const list = [
			// 丙：8 周全是 0（只有很早以前的活动），不应进 series
			{ projectPath: '项目/丙.md', name: '丙', color: 'gray' as const, activity: activity([task({ date: '2026-08-20' })]) },
			// 乙：时长 1h，完成 3
			{ projectPath: '项目/乙.md', name: '乙', color: 'green' as const, activity: activity([task({ date: '2026-11-25' }), task({ date: TODAY }), task({ date: TODAY })], [schedule({ date: TODAY, start: '09:00', end: '10:00' })]) },
			// 甲：时长 2h（排第一）
			{ projectPath: '项目/甲.md', name: '甲', color: 'blue' as const, activity: activity([], [schedule({ date: '2026-11-24', start: '14:00', end: '16:00' })]) },
			// 戊、丁：时长同为 0、完成同为 1，按 projectPath 升序稳定排
			{ projectPath: '项目/戊.md', name: '戊', color: 'purple' as const, activity: activity([task({ date: TODAY })]) },
			{ projectPath: '项目/丁.md', name: '丁', color: 'orange' as const, activity: activity([task({ date: TODAY })]) },
		];
		const out = projectOverviewTrend(list, TODAY, 1);
		expect(out.weeks).toEqual(single);
		expect(out.series.map((s) => s.projectPath)).toEqual(['项目/甲.md', '项目/乙.md', '项目/丁.md', '项目/戊.md']);
		expect(out.hours).toEqual([0, 0, 0, 0, 0, 0, 2, 1]);
		expect(out.doneTasks).toEqual([0, 0, 0, 0, 0, 0, 1, 4]);
		for (let i = 0; i < 8; i++) {
			expect(out.hours[i]).toBeCloseTo(out.series.reduce((n, s) => n + s.hours[i]!, 0));
			expect(out.doneTasks[i]).toBe(out.series.reduce((n, s) => n + s.doneTasks[i]!, 0));
		}
		expect(projectOverviewTrend(list, TODAY, 0).weeks).toEqual(projectTrend(activity(), TODAY, 0).weekly.map((w) => ({ key: w.key, label: w.label })));
	});
});

describe('里程碑横向刻度', () => {
	const ms = (date?: string, status = ' ') => ({ date, status, description: '**节点**', display: '**节点**' });
	it('无里程碑、只有未定日期/取消/坏日期时隐藏', () => {
		for (const nodes of [[], [ms()], [ms(TODAY, '-')], [ms('2026-02-30')]]) expect(projectMilestoneTrack({ created: TODAY }, nodes, TODAY)).toBeNull();
	});
	it('按日期排序、计算比例；只有未完成且早于今天才超期，今日到期不超期', () => {
		const track = projectMilestoneTrack({ start: '2026-12-01', created: '2026-10-01', deadline: '2026-12-11' }, [ms('2026-12-06'), ms('2026-12-03', 'X'), ms('2026-12-02'), ms(TODAY), ms()], TODAY)!;
		expect(track).toMatchObject({ startDate: '2026-12-01', endDate: '2026-12-11', todayRatio: 0.3 });
		expect(track.nodes.map((n) => [n.text, n.ratio, n.done, n.overdue])).toEqual([['节点', 0.1, false, true], ['节点', 0.2, true, false], ['节点', 0.3, false, false], ['节点', 0.5, false, false]]);
	});
	it('无开始属性用创建日，无截止用最后节点；越界节点扩展范围，今天比例夹紧，同日不出 NaN', () => {
		expect(projectMilestoneTrack({ created: '2026-12-01' }, [ms('2026-12-06')], '2026-11-30')).toMatchObject({ startDate: '2026-12-01', endDate: '2026-12-06', todayRatio: 0 });
		expect(projectMilestoneTrack({ created: '2026-12-01', deadline: '2026-12-02' }, [ms('2026-11-30'), ms('2026-12-06')], '2026-12-10')).toMatchObject({ startDate: '2026-11-30', endDate: '2026-12-06', todayRatio: 1 });
		const single = projectMilestoneTrack({ created: TODAY }, [ms(TODAY)], TODAY)!;
		expect(single.todayRatio).toBe(1); expect(single.nodes[0]!.ratio).toBe(1);
	});
});

describe('目标的纯文本显示', () => {
	it.each([
		['**bold**、*italic*、~~del~~、`code`、[[项目|别名]]', 'bold、italic、del、code、别名'],
		['**粗**与*斜*、~~删~~', '粗与斜、删'], ['***粗斜体*** 和 **粗体里的 *斜体***', '粗斜体 和 粗体里的 斜体'],
		['[[笔记]] [[路径/笔记#标题|显示]] [标签](https://example.com)', '笔记 显示 标签'],
		['`a_b * c` 和 ``a ` b``', 'a_b * c 和 a ` b'], ['`\\*保留代码里的转义`', '\\*保留代码里的转义'], ['\uE000字 **粗**', '\uE000字 粗'],
		['\\*原样\\* snake_case 2 * 3 **未闭合', '*原样* snake_case 2 * 3 **未闭合'],
		['', ''], ['普通文字和标点。', '普通文字和标点。'],
	])('%s → %s', (input, output) => { expect(stripInlineMarkdown(input)).toBe(output); });
});

describe('项目 store 接线、缓存与零读盘', () => {
	it('三个 store 复用一次归集，午夜/周起始日/索引版本更新时刷新；保留目标原文', async () => {
		const h = vaultHarness();
		h.add('项目/甲.md', '---\ntype: 项目\ntags: ["工作"]\n开始: 2026-12-01\n截止: 2026-12-10\n---\n**目标**\n## 里程碑\n- [ ] 交付 📅 2026-12-06\n');
		h.add('项目/乙.md', '---\ntype: 项目\n---\n');
		h.add('日记/2026-12-04.md', '## 日程\n- 09:00 - 10:30 讨论 [[甲]]\n## 待办\n- [x] 处理 [[甲]] [[乙]] ✅ 2026-12-04\n');
		const settings = initialSettings('zh', false); settings.folderLayout = 'flat';
		const index = new TaskIndex(h.app, () => settings), projects = new Projects(h.app);
		await index.build(); const host = { settings, index, projects };
		const reads = vi.spyOn(h.app.vault, 'cachedRead'); reads.mockClear();
		const eachTask = vi.spyOn(index, 'eachTask'), eachSchedule = vi.spyOn(index, 'eachSchedule');
		const detail = projectDetail(host, '项目/甲.md', TODAY)!;
		expect(detail.goal).toBe('**目标**'); expect(detail.heatmap.flat().find((d) => d.date === TODAY)).toMatchObject({ minutes: 90, doneTasks: 1 });
		expect(detail.trend.weekly[7]!.hours).toBe(1.5); expect(detail.milestoneTrack!.nodes).toHaveLength(1);
		expect(projectsOverview(host, TODAY).active.every((s) => s.cardSparkline.length === 56)).toBe(true);
		expect(projectsShare(host, TODAY)).toMatchObject({ mode: 'hours', total: 1.5, segments: [{ projectPath: '项目/甲.md', color: 'blue' }] });
		expect(projectsFigures(host, TODAY)).toEqual({ hours: 1.5, doneTasks: 2, weekActive: 2 });
		expect(projectsTrend(host, TODAY).series.map((s) => s.projectPath)).toEqual(['项目/甲.md', '项目/乙.md']);
		settings.categories = [{ id: '工作', name: '办公', color: 'red' }];
		expect(projectsShare(host, TODAY).segments[0]!.color).toBe('red');
		expect(projectsTrend(host, TODAY).series[0]!.color).toBe('red');
		projectDetail(host, '项目/甲.md', TODAY); expect(eachTask).toHaveBeenCalledTimes(1); expect(eachSchedule).toHaveBeenCalledTimes(1);
		settings.weekStart = 0; expect(projectDetail(host, '项目/甲.md', TODAY)!.heatmap[0]![0]!.date).toBe('2026-08-16');
		expect(projectDetail(host, '项目/甲.md', '2026-12-05')!.cardSparkline[55]!.date).toBe('2026-12-05');
		const path = '日记/2026-12-04.md', file = h.rawApp.vault.getAbstractFileByPath(path)!;
		const next = `${h.contents.get(path)!}- [x] 继续 [[甲]] ✅ 2026-12-04\n`;
		h.contents.set(path, next); await index.onChanged(file as never, next, h.cache(file as never));
		expect(projectDetail(host, '项目/甲.md', TODAY)!.heatmap.flat().find((d) => d.date === TODAY)!.doneTasks).toBe(2);
		expect(eachTask).toHaveBeenCalledTimes(2);
		projects.invalidate(); projectsShare(host, TODAY); expect(eachTask).toHaveBeenCalledTimes(3);
		expect(reads).not.toHaveBeenCalled();
	});
});
