import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./obsidian-mock'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import type LexDaysPlugin from '../src/main';
import { memoryApp } from './obsidian-mock';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { Projects } from '../src/data/projects';
import { TaskIndex } from '../src/data/index';
import { habitTone, schedTone, scheduleParts, tagTone, taskParts, taskTone, toneOf } from '../src/views/shared';
import { todayModel } from '../src/stores/today';
import { weekModel } from '../src/stores/week';
import { monthModel } from '../src/stores/month';
import { setLang } from '../src/i18n';
import { dragDuration, endDrag, startDrag, startDragSchedule } from '../src/views/drag';
import { parseTaskLine } from '../src/domain/task';
import type { Task } from '../src/data/index';

vi.stubGlobal('$state', <T>(value: T) => value);
const { pending, startPending, setPendingCategory, togglePendingCategory, cancelPending, commitPending } = await import('../src/views/range.svelte');

function fixture(initial: Record<string, string> = {}) {
	const { app, ...vault } = memoryApp(initial);
	const settings = structuredClone(DEFAULT_SETTINGS);
	const index = new TaskIndex(app, () => settings);
	const projects = new Projects(app);
	const actions = { addSpan: vi.fn(() => Promise.resolve(true)) };
	const plugin = { app, settings, index, projects, actions, showLunar: () => false } as unknown as LexDaysPlugin;
	return { plugin, settings, index, projects, actions, ...vault };
}
beforeEach(() => { vi.clearAllMocks(); cancelPending(); setLang('zh'); });

describe('各视图共用分类取色', () => {
	it('待办自身标签优先，然后项目标签，来源笔记不再猜色', async () => {
		const f = fixture({ '2026-12-04.md': '- [ ] A #生活 [[P]]\n- [ ] B [[P]]\n- [ ] C\n',
			'P.md': '---\ntype: 项目\ntags: ["工作"]\n---\n- [ ] milestone 📅 2026-12-04\n',
			'会议.md': '- [ ] 来源 📅 2026-12-04\n' });
		await f.index.build();
		const tasks = f.index.tasksOn('2026-12-04');
		const tones = Object.fromEntries(tasks.map((task) => [task.display.split(/\s/)[0], taskTone(f.plugin, task)]));
		expect(tones.A).toBe('lp-pc-task lp-pc-green');
		expect(tones.B).toBe('lp-pc-task lp-pc-blue');
		expect(tones.C).toBe('lp-pc-task lp-pc-gray');
		expect(tones.milestone).toBe('lp-pc-task lp-pc-blue');
		expect(tones.来源).toBe('lp-pc-task lp-pc-gray');
	});
	it('标签在日期字段后仍算自身分类；注释里的示例标签不参与', async () => {
		const f = fixture({ '2026-12-04.md': '- [ ] A 📅 2026-12-04 #生活\n- [ ] B <!-- #生活 -->\n' }); await f.index.build();
		const tasks = f.index.tasksOn('2026-12-04');
		expect(taskTone(f.plugin, tasks[0]!)).toBe('lp-pc-task lp-pc-green');
		expect(taskTone(f.plugin, tasks[1]!)).toBe('lp-pc-task lp-pc-gray');
	});
	it('日程、期间、习惯、标签按同一个 id 匹配，不随名字或色板变化', () => {
		const f = fixture({ 'P.md': '---\ntype: 项目\ntags: ["工作"]\n---\n' });
		expect(schedTone(f.plugin, '评审 #生活 [[P]]')).toBe('lp-sbar lp-pc-green');
		expect(schedTone(f.plugin, '评审 [[P]]')).toBe('lp-sbar lp-pc-blue');
		expect(schedTone(f.plugin, '评审')).toBe('lp-sbar lp-pc-gray');
		expect(schedTone(f.plugin, '评审', 'P.md')).toBe('lp-sbar lp-pc-blue');
		expect(toneOf(f.plugin, '个人/出差')).toMatch(/^lp-pc-orange lp-hv-[0-3]$/);
		expect(toneOf(f.plugin, 'P')).toMatch(/^lp-pc-gray /);
		expect(habitTone(f.plugin, { tags: ['生活/运动'] })).toBe('lp-pc-green');
		expect(habitTone(f.plugin, { tags: [] })).toBe('lp-pc-gray');
		expect(tagTone(f.plugin, '#工作/会议')).toBe('lp-pc-blue');
		f.settings.categories[0]!.name = '办公'; f.settings.colorPalette = 'mist';
		expect(tagTone(f.plugin, '工作')).toBe('lp-pc-blue'); expect(tagTone(f.plugin, '办公')).toBe('lp-pc-gray');
	});
	it('侧栏、周和月均携带习惯原始 tags，重算配置即可换色', async () => {
		const f = fixture({ '习惯/阅读.md': '---\ntags: ["个人"]\n颜色: 红\n---\n', '2026-12-04.md': '- [ ] a\n' }); await f.index.build();
		for (const model of [todayModel(f.plugin), weekModel(f.plugin, '2026-12-04'), monthModel(f.plugin, '2026-12-04')]) {
			const habit = model.habits[0]!; expect(habit.tags).toEqual(['个人']); expect(habitTone(f.plugin, habit)).toBe('lp-pc-orange');
		}
		f.settings.categories[2]!.color = 'purple';
		expect(habitTone(f.plugin, { tags: ['个人'] })).toBe('lp-pc-purple');
	});
	it('链接显示仍支持短名和用户别名', () => {
		const f = fixture({ '项目/00. 示例主页.md': '---\ntype: 项目\n---\n' });
		expect(scheduleParts('评审 [[00. 示例主页]]', f.projects)).toEqual({ text: '评审', project: '示例', tags: [] });
		expect(scheduleParts('[[00. 示例主页|别名]] 评审', f.projects)).toEqual({ text: '评审', project: '别名', tags: [] });
		// #229：标题只剩一条非项目内链时，带上 link 供点开那篇笔记。
		expect(scheduleParts('[[未知]]', f.projects)).toEqual({ text: '未知', tags: [], link: '未知' });
		expect(scheduleParts('评审 #工作 #紧急 [[00. 示例主页]]', f.projects, f.settings.categories)).toEqual({ text: '评审', project: '示例', tags: ['紧急'] });
		expect(scheduleParts('评审 [[00. 示例主页]] #工作', f.projects, f.settings.categories)).toEqual({ text: '评审', project: '示例', tags: [] });
		expect(taskParts({ description: '09:00 评审 #工作 #紧急', display: '评审 #工作 #紧急' }, f.settings.categories)).toEqual({ text: '评审', tags: ['紧急'] });
	});
});

describe('新建期间预览', () => {
	it('拖动时长仍优先使用待办和日程自身时长，未设结束默认一小时', () => {
		const event = { dataTransfer: { setData: vi.fn(), effectAllowed: '' } } as unknown as DragEvent;
		for (const [raw, expected] of [['- [ ] 09:00 - 10:30 内容', 90], ['- [ ] 09:00 内容', 60], ['- [ ] 内容', 60]] as const) {
			startDrag(event, { ...parseTaskLine(raw)!, raw, line: 0, path: 'A.md', isDaily: true } as Task); expect(dragDuration()).toBe(expected);
		}
		const f = fixture(); vi.spyOn(f.index, 'dailyPath').mockReturnValue('2026-12-04.md');
		startDragSchedule(event, f.plugin, { date: '2026-12-04', start: '14:00', end: '16:00', title: '评审', links: [], line: 0, raw: '- 14:00 - 16:00 评审' });
		expect(dragDuration()).toBe(120); endDrag(); expect(dragDuration()).toBe(60);
	});
	it('无分类始终灰，明确分类 id 才用分类色；保存不附带任何额外颜色设置', async () => {
		const f = fixture(); startPending(['2026-12-04', '2026-12-05'], f.plugin);
		expect(pending.color).toBe('gray'); pending.value = '出差'; expect(pending.color).toBe('gray');
		pending.value = '工作/出差'; expect(pending.color).toBe('blue');
		await commitPending(f.plugin);
		expect(f.actions.addSpan).toHaveBeenCalledWith('工作/出差', ['2026-12-04', '2026-12-05']);
		expect(pending.dates).toBeNull(); expect(pending.value).toBe('');
	});
	it('内联分类色点切换实时改预览色，提交时透传 categoryId，再点取消回到无分类灰', async () => {
		const f = fixture(); startPending(['2026-12-04', '2026-12-05'], f.plugin);
		expect(pending.categoryId).toBeNull(); expect(pending.color).toBe('gray');
		togglePendingCategory('工作');
		expect(pending.categoryId).toBe('工作'); expect(pending.color).toBe('blue');
		pending.value = '出差';
		expect(pending.color).toBe('blue');
		togglePendingCategory('生活');
		expect(pending.categoryId).toBe('生活'); expect(pending.color).toBe('green');
		togglePendingCategory('生活');
		expect(pending.categoryId).toBeNull(); expect(pending.color).toBe('gray');
		setPendingCategory('工作');
		expect(pending.color).toBe('blue');
		await commitPending(f.plugin);
		expect(f.actions.addSpan).toHaveBeenCalledWith('出差', ['2026-12-04', '2026-12-05'], '工作');
		expect(pending.dates).toBeNull(); expect(pending.value).toBe(''); expect(pending.categoryId).toBeNull();
	});
	it('未选分类色点时提交不传 categoryId，空名称选了分类也不写回并重置状态', async () => {
		const f = fixture(); startPending(['2026-12-04'], f.plugin);
		pending.value = '休假';
		await commitPending(f.plugin);
		expect(f.actions.addSpan).toHaveBeenCalledWith('休假', ['2026-12-04']);
		f.actions.addSpan.mockClear();
		startPending(['2026-12-04'], f.plugin);
		togglePendingCategory('工作');
		await commitPending(f.plugin);
		expect(f.actions.addSpan).not.toHaveBeenCalled();
		expect(pending.categoryId).toBeNull();
	});
	it.each(['', '   '])('空名称 %j 不写回', async (name) => {
		const f = fixture(); startPending(['2026-12-04'], f.plugin); pending.value = name;
		await commitPending(f.plugin); expect(f.actions.addSpan).not.toHaveBeenCalled();
	});
});

describe('周占比来自本周占钟点事项的分类', () => {
	it('只算日程和时间块；自身分类优先、项目笔记里的时间块继承项目；不额外读盘', async () => {
		const f = fixture({
			'2026-12-04.md': '## 日程\n- 09:00 - 10:00 评审 [[P]]\n- 11:00 - 12:00 无分类\n## 待办\n- [ ] 13:00 - 14:00 写作 #个人\n- [ ] 无钟点 #生活\n',
			'P.md': '---\ntype: 项目\ntags: ["工作"]\n---\n- [ ] 15:00 - 16:00 里程碑 📅 2026-12-04\n',
		}); await f.index.build(); f.host.vault.cachedRead.mockClear();
		const share = weekModel(f.plugin, '2026-12-04').share;
		expect(share.map((seg) => [seg.id, seg.minutes, seg.percent])).toEqual([['工作', 120, 50], ['个人', 60, 25], [null, 60, 25]]);
		expect(f.host.vault.cachedRead).not.toHaveBeenCalled();
	});
	it('跨天日程仅累计落在本周的时长，全无分类时隐藏', async () => {
		const f = fixture({ '2026-11-29.md': '## 日程\n- 23:00 - 2026-11-30 01:00 出差 #工作\n' }); await f.index.build();
		expect(weekModel(f.plugin, '2026-12-04').share).toMatchObject([{ id: '工作', minutes: 60, percent: 100 }]);
		f.settings.categories = []; expect(weekModel(f.plugin, '2026-12-04').share).toEqual([]);
	});
	it('其他本地化不覆盖灰色分类显示名，内置预设分类按英文展示、自定义分类保持原名', async () => {
		const f = fixture({ '2026-12-04.md': '## 日程\n- 09:00 记录 #工作\n- 10:00 读书 #阅读\n- 11:00 无分类\n' });
		f.settings.categories[0]!.color = 'gray';
		f.settings.categories.push({ id: '阅读', name: '阅读', color: 'gray' });
		await f.index.build();
		setLang('en');
		expect(weekModel(f.plugin, '2026-12-04').share.map((s) => s.name)).toEqual(['Work', '阅读', 'Other']);
	});
});
