// 项目的纯规则：中英双认的识别、终点、里程碑、进度、时间线分组、属性单行改写。
import { describe, expect, it } from 'vitest';
import {
	cleanProjectName, deadlineOf, goalOf, groupFeed, isProjectType, isTemplatePath, milestoneRanges, milestonesOf, nextOpenTask, noteLang, overdueDays,
	progressOf, projectProperties, projectTemplate, stalledDays, startOf, statusLabel, statusOf, statusValue, timeRatio, upcomingNodes, upcomingSchedules, withGoal, withMilestone,
	type FeedItem,
} from '../src/domain/project';
import { scalarProperty, setScalarProperty as writeScalar } from '../src/domain/properties';
import { parseYaml } from './support/obsidian';
import { parseScheduleLine, scheduleMinutes, type Schedule } from '../src/domain/schedule';
import { linkTargets, parseTaskLine } from '../src/domain/task';

const setScalarProperty = writeScalar.bind(null, parseYaml);

describe('是不是项目、状态、截止、开始（中英双认）', () => {
	it('type 是「项目」或 project，去空格、不分大小写；别的都不是', () => {
		for (const v of ['项目', 'project', ' Project ', 'PROJECT']) expect(isProjectType(v)).toBe(true);
		for (const v of ['习惯', 'projects', '', undefined, 3, null]) expect(isProjectType(v)).toBe(false);
	});
	it('模板文件夹里的和名字带「模板 / template」的不是项目', () => {
		expect(isTemplatePath('模板/项目主页.md')).toBe(true);
		expect(isTemplatePath('10-项目/项目主页模板.md')).toBe(true);
		expect(isTemplatePath('Templates/Project.md')).toBe(true);
		expect(isTemplatePath('项目/青禾.md')).toBe(false);
	});
	it.each([
		['active', ['进行中', 'active', 'in progress', 'doing', 'Active', undefined, '', '搁置中', 7]],
		['paused', ['暂停', 'paused', 'on hold', ' Paused ']],
		['done', ['已交付', '已完成', '完成', 'delivered', 'done', 'completed', '归档', 'archived', 'Done']],
	] as const)('状态 %s 认这些写法，认不出当进行中', (status, values) => {
		for (const v of values) expect(statusOf(v)).toBe(status);
	});
	it('第三档界面和新写入都叫「已完成 / done」，值跟着笔记语言', () => {
		expect(statusLabel('done')).toBe('已完成');
		expect((['active', 'paused', 'done'] as const).map((s) => statusValue(s, 'zh'))).toEqual(['进行中', '暂停', '已完成']);
		expect((['active', 'paused', 'done'] as const).map((s) => statusValue(s, 'en'))).toEqual(['active', 'paused', 'done']);
		expect(statusOf(statusValue('done', 'zh'))).toBe('done');
	});
	it('截止认 截止 / deadline / due / 截止日期，值要以 YYYY-MM-DD 开头', () => {
		for (const key of ['截止', 'deadline', 'due', '截止日期']) expect(deadlineOf({ [key]: '2026-12-31' })).toBe('2026-12-31');
		expect(deadlineOf({ deadline: '2026-12-31T18:00' })).toBe('2026-12-31');
		expect(deadlineOf({ 截止: '', due: '2026-12-01' })).toBe('2026-12-01');
		for (const v of ['年底', '', null, undefined, 20261231]) expect(deadlineOf({ 截止: v })).toBeUndefined();
	});
	it('开始认 开始 / start；没写就取最早一条记录的日期，再没有用笔记创建日期', () => {
		expect(projectProperties({ 开始: '2026-11-01', 状态: '已交付' })).toEqual({ start: '2026-11-01', deadline: undefined, status: 'done' });
		expect(projectProperties({ start: '2026-11-02', status: 'on hold', due: '2026-12-01' })).toEqual({ start: '2026-11-02', deadline: '2026-12-01', status: 'paused' });
		expect(startOf('2026-11-01', '2026-10-01', '2026-09-01')).toBe('2026-11-01');
		expect(startOf(undefined, '2026-10-01', '2026-09-01')).toBe('2026-10-01');
		expect(startOf(undefined, undefined, '2026-09-01')).toBe('2026-09-01');
	});
	it('笔记语言看 type 的写法，都不是用界面语言', () => {
		expect(noteLang('项目', 'en')).toBe('zh');
		expect(noteLang('Project', 'zh')).toBe('en');
		expect(noteLang(undefined, 'en')).toBe('en');
	});
});

describe('里程碑', () => {
	it('任意级标题，去掉开头表情后是 里程碑 / Milestones / Milestone，不分大小写；代码块里的不算', () => {
		const lines = ['# 标题', '### 🚩 里程碑', '- [ ] a', '### 别的', '## MILESTONES', '- [ ] b', '```', '## 里程碑', '```', '# Milestone', '- [ ] c'];
		expect(milestoneRanges(lines)).toEqual([{ start: 1, end: 3 }, { start: 4, end: 9 }, { start: 9, end: 11 }]);
		expect(milestoneRanges(['## 里程碑计划', '## 我的 Milestones'])).toEqual([]);
	});
	it('只取里程碑标题下的顶层待办，别处的不混进来', () => {
		const content = '- [ ] outside\n### 🎯 里程碑\n- [x] 一期 📅 2026-12-01\n  - [ ] 子待办\n- [ ] 二期\n## 进度\n- [ ] 普通待办';
		expect(milestonesOf(content).map((t) => [t.description, t.status])).toEqual([['一期', 'x'], ['二期', ' ']]);
		expect(milestonesOf('## 待办\n- [ ] x')).toEqual([]);
	});
	it('加一条：写在已有的里程碑标题下最后；没有标题就按笔记语言在文末补上', () => {
		const zh = '---\ntype: 项目\n---\n\n### 🚩 里程碑\n- [ ] 一期\n\n## 进度\n- [ ] 别的\n';
		expect(withMilestone(zh, ' 二期 ', '2026-12-31', 'zh')).toBe('---\ntype: 项目\n---\n\n### 🚩 里程碑\n- [ ] 一期\n- [ ] 二期 📅 2026-12-31\n\n## 进度\n- [ ] 别的\n');
		expect(withMilestone('---\ntype: 项目\n---\n正文\n', '一期', undefined, 'zh')).toBe('---\ntype: 项目\n---\n正文\n\n## 里程碑\n\n- [ ] 一期\n');
		expect(withMilestone('---\ntype: project\n---\n', 'Ship', '2026-12-31', 'en')).toBe('---\ntype: project\n---\n\n## Milestones\n\n- [ ] Ship 📅 2026-12-31\n');
		expect(withMilestone(zh, '  ', undefined, 'zh')).toBeNull();
	});
});

describe('终点那句话', () => {
	const CALLOUT = '---\ntype: 项目\n---\n\n> [!info] 定位\n> 整理花园展览的设计与布置。\n\n## 里程碑\n';
	it('标题是 定位 / 目标 / 终点 / 愿景 / Goal 的提示框里的正文，单行可改', () => {
		expect(goalOf(CALLOUT)).toEqual({ text: '整理花园展览的设计与布置。', line: 5, raw: '> 整理花园展览的设计与布置。', editable: true });
		for (const name of ['目标', '终点', '愿景', 'Goal', 'goal']) expect(goalOf(`> [!note]+ ${name}\n> 一句话`).text).toBe('一句话');
	});
	it('提示框里写了多行：连起来读，只读', () => {
		expect(goalOf('> [!info] 定位\n> 第一行。\n> 成功＝每周有人用。\n')).toMatchObject({ text: '第一行。 成功＝每周有人用。', editable: false });
	});
	it('已有笔记另一种写法：「## 🎯 愿景」下的引用段', () => {
		expect(goalOf('---\ntype: 项目\n---\n# 开源拆解\n\n## 🎯 愿景\n> 每周拆一个开源项目。\n\n- 列表不是终点')).toEqual({ text: '每周拆一个开源项目。', line: 6, raw: '> 每周拆一个开源项目。', editable: true });
	});
	it('没有提示框就取属性区之后第一段正文：跳过标题、代码块、列表、表格、注释和别的提示框', () => {
		const content = '---\ntype: project\n---\n# Title\n\n```\ncode\n```\n- item\n| a | b |\n<!-- note -->\n> [!warning] 注意\n> 别当成终点\n\nShip the first paid version.\n\nSecond paragraph.';
		expect(goalOf(content)).toEqual({ text: 'Ship the first paid version.', line: 14, raw: 'Ship the first paid version.', editable: true });
		expect(goalOf('第一行\n第二行\n').editable).toBe(false);
	});
	it('新建的空模板没有终点', () => {
		for (const lang of ['zh', 'en'] as const) expect(goalOf(projectTemplate(lang))).toEqual({ text: '', line: -1, raw: '', editable: true });
	});
	it('写回：还没有的插在属性区后面；单行的只换那一行，引用里保留「> 」', () => {
		expect(withGoal(projectTemplate('zh'), null, ' 年底前上线 ')).toBe('---\ntype: 项目\n状态: 进行中\n截止:\n---\n\n年底前上线\n\n## 里程碑\n\n');
		expect(withGoal('正文之前没有属性区\n', null, '目标')).toBeNull();
		expect(withGoal('## 标题\n- 列表\n', null, '目标')).toBe('目标\n\n## 标题\n- 列表\n');
		expect(withGoal(CALLOUT, { line: 5, raw: '> 整理花园展览的设计与布置。' }, '新的定位')).toBe(CALLOUT.replace('> 整理花园展览的设计与布置。', '> 新的定位'));
		expect(withGoal('---\na: 1\n---\n\n旧目标\n\n## 里程碑\n', { line: 4, raw: '旧目标' }, '新目标')).toBe('---\na: 1\n---\n\n新目标\n\n## 里程碑\n');
		expect(withGoal('---\na: 1\n---\n\n旧目标\n\n## 里程碑\n', { line: 4, raw: '旧目标' }, '')).toBe('---\na: 1\n---\n\n## 里程碑\n');
	});
	it('写回：那一行已经变了、或是多行老写法，返回 null 不写', () => {
		expect(withGoal(CALLOUT, { line: 5, raw: '> 页面上读到的旧句子' }, '新')).toBeNull();
		expect(withGoal('> [!info] 定位\n> 第一行。\n> 第二行。\n', { line: 1, raw: '> 第一行。' }, '新')).toBeNull();
		expect(withGoal(CALLOUT, null, '新')).toBeNull();
	});
});

describe('新建项目的模板和名字', () => {
	it('中文、英文标准模板逐字一致，选了分类才写 tags', () => {
		expect(projectTemplate('zh')).toBe('---\ntype: 项目\n状态: 进行中\n截止:\n---\n\n## 里程碑\n\n');
		expect(projectTemplate('en')).toBe('---\ntype: project\nstatus: active\ndeadline:\n---\n\n## Milestones\n\n');
		expect(projectTemplate('zh', { tag: '工作' })).toContain('截止:\ntags: [工作]\n---');
	});
	it('文件名里不能有的字符去掉', () => {
		expect(cleanProjectName('  青禾 / 二期: [草稿]#1^  ')).toBe('青禾 二期 草稿1');
		expect(cleanProjectName('\\ / : * ? " < > |')).toBe('');
	});
});

describe('进度、超期、停滞（个人手账不考核）', () => {
	it('里程碑做完几个 / 共几个，取消的不算；有截止才有时间进度', () => {
		const ms = [{ status: 'x' }, { status: ' ' }, { status: '-' }, { status: '/' }];
		expect(progressOf(ms, '2026-12-04', '2026-11-04', '2027-01-03')).toEqual({ done: 1, total: 3, time: 0.5 });
		expect(progressOf(ms, '2026-12-04', '2026-11-04')).toEqual({ done: 1, total: 3 });
	});
	it('进度比时间慢不标落后：输出里没有「落后」这类字段', () => {
		const out = progressOf([{ status: ' ' }, { status: ' ' }], '2026-12-30', '2026-01-01', '2026-12-31');
		expect(Object.keys(out).sort()).toEqual(['done', 'time', 'total']);
		expect(JSON.stringify(out)).not.toMatch(/behind|late|落后|risk/i);
	});
	it('时间进度夹在 0–1；截止不晚于开始时过了算 1', () => {
		expect(timeRatio('2026-10-01', '2026-11-01', '2026-12-01')).toBe(0);
		expect(timeRatio('2027-01-01', '2026-11-01', '2026-12-01')).toBe(1);
		expect(timeRatio('2026-12-04', '2026-12-10', '2026-12-01')).toBe(1);
		expect(timeRatio('2026-11-01', '2026-12-10', '2026-12-01')).toBe(0);
		expect(timeRatio('2026-11-01', '2026-11-01')).toBeUndefined();
	});
	it('只有过了截止日且还在进行中才算超期；当天、暂停、已完成、没截止都不算', () => {
		expect(overdueDays('active', '2026-12-04', '2026-12-01')).toBe(3);
		expect(overdueDays('active', '2026-12-04', '2026-12-04')).toBe(0);
		expect(overdueDays('paused', '2026-12-04', '2026-12-01')).toBe(0);
		expect(overdueDays('done', '2026-12-04', '2026-12-01')).toBe(0);
		expect(overdueDays('active', '2026-12-04')).toBe(0);
	});
	it('停滞四个条件，每个一条反例', () => {
		const base = { status: 'active' as const, lastActivity: '2026-11-18', hasUpcoming: false, everUsed: true };
		expect(stalledDays(base, '2026-12-04')).toBe(16);
		expect(stalledDays({ ...base, status: 'paused' }, '2026-12-04')).toBe(0);
		expect(stalledDays({ ...base, status: 'done' }, '2026-12-04')).toBe(0);
		expect(stalledDays({ ...base, lastActivity: '2026-11-21' }, '2026-12-04')).toBe(0);
		expect(stalledDays({ ...base, hasUpcoming: true }, '2026-12-04')).toBe(0);
		expect(stalledDays({ ...base, everUsed: false }, '2026-12-04')).toBe(0);
		expect(stalledDays({ ...base, lastActivity: undefined }, '2026-12-04')).toBe(0);
		expect(stalledDays({ ...base, lastActivity: '2026-11-20' }, '2026-12-04')).toBe(14);
	});
});

describe('链接和日程时长', () => {
	it('待办留下这一行全部链接的目标：去掉小标题和显示名，来源括号里的、行内代码里的不算', () => {
		const p = parseTaskLine('- [ ] 发文档 [[青禾]] 和 [[10-项目/青禾/00. 青禾主页#计划|主页]] `[[示例]]` 📅 2026-12-04 (来源: [[纪要/周会]])')!;
		expect(p.links).toEqual(['青禾', '10-项目/青禾/00. 青禾主页']);
		expect(p.project).toBe('青禾');
		expect(parseTaskLine('- [ ] 没有链接')!.links).toEqual([]);
		expect(linkTargets('（来源：[[纪要]]）[[A]] [[A]]')).toEqual(['A', 'A']);
	});
	it('日程同样留下全部链接', () => {
		expect(parseScheduleLine('- 14:00 - 15:30 评审会 [[青禾]] [[另一个|别名]]')!.links).toEqual(['青禾', '另一个']);
	});
	it('日程时长：有结束按实际；没写结束按 1 小时；跨天按起止相隔', () => {
		expect(scheduleMinutes({ date: '2026-12-04', start: '14:00', end: '15:30' })).toBe(90);
		expect(scheduleMinutes({ date: '2026-12-04', start: '14:00' })).toBe(60);
		expect(scheduleMinutes({ date: '2026-11-28', start: '09:00', end: '18:00', endDate: '2026-11-29' })).toBe(1980);
	});
});

describe('时间线：以今天为界两头排，按年月、日期分组', () => {
	const today = '2026-12-04';
	const item = (kind: FeedItem['kind'], id: string, date: string | undefined, open: boolean, time?: string): FeedItem<string> => ({ kind, date, open, time, task: id });
	const items: FeedItem<string>[] = [
		item('task', '没排期', undefined, true),
		item('milestone', '明年交付', '2027-01-15', true),
		item('task', '评审材料', '2026-12-09', true),
		item('schedule', '评审会', '2026-12-09', true, '14:00'),
		item('milestone', '一期交付', '2026-12-18', true),
		item('task', '今天的事', '2026-12-04', true),
		item('schedule', '周会', '2026-12-04', true, '10:00'),
		item('task', '写方案', '2026-12-04', true, '09:00'),
		item('span', '期间', '2026-12-01', false),
		item('task', '发文档', '2026-12-02', false),
		item('schedule', '出差', '2026-11-28', false, '09:00'),
		item('task', '跑通联动', '2026-11-28', false),
		item('task', '很早的事', '2025-08-03', false),
	];
	const ids = (list: FeedItem<string>[]) => list.map((i) => i.task);
	const shape = (months: { ym: string; days: { date: string; items: FeedItem<string>[] }[] }[]) => months.map((m) => [m.ym, m.days.map((d) => [d.date, ids(d.items)])]);

	it('今天以后的按日期正序（最近的在前），今天和以前的按日期倒序；跨年也按年月分开', () => {
		const feed = groupFeed(items, today, { kind: 'all', openOnly: false });
		expect(ids(feed.undated)).toEqual(['没排期']);
		expect(shape(feed.upcoming)).toEqual([
			['2026-12', [['2026-12-09', ['评审会', '评审材料']], ['2026-12-18', ['一期交付']]]],
			['2027-01', [['2027-01-15', ['明年交付']]]],
		]);
		expect(shape(feed.past)).toEqual([
			['2026-12', [['2026-12-04', ['写方案', '周会', '今天的事']], ['2026-12-02', ['发文档']], ['2026-12-01', ['期间']]]],
			['2026-11', [['2026-11-28', ['出差', '跑通联动']]]],
			['2025-08', [['2025-08-03', ['很早的事']]]],
		]);
	});
	it('今天这一天算在线下面；一天多条时日期只出现一次', () => {
		const feed = groupFeed(items, today, { kind: 'all', openOnly: false });
		expect(feed.upcoming.flatMap((m) => m.days).every((d) => d.date > today)).toBe(true);
		expect(feed.past[0]!.days[0]!.date).toBe(today);
		const dates = [...feed.upcoming, ...feed.past].flatMap((m) => m.days.map((d) => d.date));
		expect(new Set(dates).size).toBe(dates.length);
	});
	it('类型四选一：期间算在「日程」里', () => {
		const pick = (kind: 'task' | 'schedule' | 'milestone') => {
			const f = groupFeed(items, today, { kind, openOnly: false });
			return [...f.undated, ...[...f.upcoming, ...f.past].flatMap((m) => m.days.flatMap((d) => d.items))].map((i) => i.task).sort();
		};
		expect(pick('task')).toEqual(['今天的事', '写方案', '发文档', '很早的事', '没排期', '评审材料', '跑通联动'].sort());
		expect(pick('schedule')).toEqual(['出差', '周会', '期间', '评审会'].sort());
		expect(pick('milestone')).toEqual(['一期交付', '明年交付'].sort());
	});
	it('只看没做完的：藏掉做完的待办、里程碑和已经过去的日程、期间', () => {
		const feed = groupFeed(items, today, { kind: 'all', openOnly: true });
		expect(shape(feed.past)).toEqual([['2026-12', [['2026-12-04', ['写方案', '周会', '今天的事']]]]]);
		expect(ids(feed.undated)).toEqual(['没排期']);
		expect(feed.upcoming).toHaveLength(2);
	});
	it('一条记录都没有时三组都是空的', () => {
		expect(groupFeed([], today, { kind: 'all', openOnly: false })).toEqual({ undated: [], upcoming: [], past: [] });
	});
});

describe('只改属性区里的一行（状态、截止）', () => {
	const NOTE = '---\ntype: 项目\n状态: 进行中 # 进行中 / 暂停 / 已完成\ntags: [项目, 工作]\n截止:\n---\n\n正文 状态: 不是属性\n';
	it('读：值去掉行尾注释和引号；列表、多行的标成不是单行', () => {
		expect(scalarProperty(NOTE, '状态')).toEqual({ line: 2, value: '进行中', simple: true });
		expect(scalarProperty(NOTE, '截止')).toEqual({ line: 4, value: '', simple: true });
		expect(scalarProperty(NOTE, 'tags')?.simple).toBe(false);
		expect(scalarProperty('---\nstatus: "paused"\n---\n', 'status')?.value).toBe('paused');
		expect(scalarProperty(NOTE, '没有的键')).toBeNull();
	});
	it('情况一：键在，只换那一行，注释和别的行逐字保留', () => {
		expect(setScalarProperty(NOTE, '状态', '进行中', '暂停')).toBe(NOTE.replace('状态: 进行中 # 进行中', '状态: 暂停 # 进行中'));
		expect(setScalarProperty(NOTE, '截止', '', '2026-12-31')).toBe(NOTE.replace('截止:\n', '截止: 2026-12-31\n'));
		expect(setScalarProperty(NOTE.replace('截止:', '截止: 2026-12-31'), '截止', '2026-12-31', null)).toBe(NOTE);
	});
	it('情况二：没有这个键，加在属性区末尾；没有属性区就在文首补一个', () => {
		expect(setScalarProperty('---\ntype: project\n---\nbody\n', 'status', undefined, 'done')).toBe('---\ntype: project\nstatus: done\n---\nbody\n');
		expect(setScalarProperty('body\n', 'status', '', 'paused')).toBe('---\nstatus: paused\n---\n\nbody\n');
	});
	it('情况三：现值和页面读到的不一样，不写', () => {
		expect(setScalarProperty(NOTE, '状态', '暂停', '已完成')).toBeNull();
		expect(setScalarProperty('---\ntype: project\n---\n', 'status', 'active', 'done')).toBeNull();
	});
	it('情况四：现值是列表或跨多行，不写', () => {
		expect(setScalarProperty(NOTE, 'tags', undefined, '工作')).toBeNull();
		expect(setScalarProperty('---\n状态:\n  - 进行中\n---\n', '状态', undefined, '暂停')).toBeNull();
		expect(setScalarProperty('---\n截止: |\n  2026-12-31\n---\n', '截止', undefined, '2027-01-01')).toBeNull();
	});
	it('保留 CRLF 换行', () => {
		expect(setScalarProperty('---\r\nstatus: active\r\n---\r\nbody', 'status', 'active', 'paused')).toBe('---\r\nstatus: paused\r\n---\r\nbody');
	});
});

describe('总览纯函数：nextOpenTask、upcomingNodes、upcomingSchedules', () => {
	const TODAY = '2026-12-04';
	type Row = { id: string; status: string; date?: string; milestone?: boolean; path: string; line: number };
	const mk = (id: string, patch: Partial<Row> = {}): Row => ({ id, status: ' ', path: '日记/2026-12-04.md', line: 1, ...patch });

	it('nextOpenTask 五种规则：过期优先、有日期先于没日期、没日期按路径和行号、普通待办先于里程碑、全结清返回 undefined', () => {
		expect(nextOpenTask([])).toBeUndefined();
		expect(nextOpenTask([mk('已做完', { status: 'x' }), mk('大写做完', { status: 'X' }), mk('已取消', { status: '-' })])).toBeUndefined();
		// 1. 过期优先于今天和未来
		expect(nextOpenTask([mk('明天', { date: '2026-12-05' }), mk('过期', { date: '2026-12-01' }), mk('今天', { date: TODAY })])?.id).toBe('过期');
		// 2. 有日期先于没日期
		expect(nextOpenTask([mk('没日期', { line: 1 }), mk('未来', { date: '2026-12-20', line: 99 })])?.id).toBe('未来');
		// 3. 同为无日期（或同日期）：先按 path 升序，同文件按 line 升序
		expect(nextOpenTask([
			mk('B行2', { path: 'B.md', line: 2 }),
			mk('A行8', { path: 'A.md', line: 8 }),
			mk('A行3', { path: 'A.md', line: 3, status: '/' }),
		])?.id).toBe('A行3');
		// 4. 普通待办永远先于里程碑（哪怕里程碑日期更早）；普通待办都没了才取最早未完成里程碑
		expect(nextOpenTask([
			mk('过期里程碑', { milestone: true, date: '2026-11-01' }),
			mk('无日期普通待办', { milestone: false }),
		])?.id).toBe('无日期普通待办');
		expect(nextOpenTask([
			mk('已完成普通待办', { status: 'x', date: '2026-12-01' }),
			mk('晚里程碑', { milestone: true, date: '2026-12-20' }),
			mk('早里程碑', { milestone: true, date: '2026-12-08' }),
		])?.id).toBe('早里程碑');
	});

	it('upcomingNodes：30 天窗口边界、过期置前标红、排除已完成/已取消/无日期、同日里程碑先于截止日再按项目路径', () => {
		expect(upcomingNodes([], TODAY)).toEqual([]);
		const nodes = upcomingNodes([
			{
				path: '项目/B.md',
				deadline: '2026-12-18',
				milestones: [
					{ id: '过期节点', status: ' ', date: '2026-12-01' },
					{ id: '当天节点', status: ' ', date: TODAY },
					{ id: '同日第一条', status: ' ', date: '2026-12-18' },
					{ id: '同日第二条', status: '/', date: '2026-12-18' },
					{ id: '第30天边界内', status: ' ', date: '2027-01-03' },
					{ id: '第31天边界外', status: ' ', date: '2027-01-04' },
					{ id: '已完成', status: 'x', date: '2026-12-05' },
					{ id: '已取消', status: '-', date: '2026-12-05' },
					{ id: '无日期', status: ' ' },
				],
			},
			{
				path: '项目/A.md',
				deadline: '2026-12-01', // 过期截止日，和 B 的过期节点同日，排在里程碑后面
				milestones: [{ id: 'A的18日节点', status: ' ', date: '2026-12-18' }],
			},
			{
				path: '项目/C.md',
				deadline: '2027-01-04', // 超过 30 天，不收
				milestones: [],
			},
		], TODAY, 30);

		expect(nodes.map((n) => [n.date, n.kind, n.projectPath, n.overdue, n.task?.id ?? null])).toEqual([
			['2026-12-01', 'milestone', '项目/B.md', true, '过期节点'],
			['2026-12-01', 'deadline', '项目/A.md', true, null],
			[TODAY, 'milestone', '项目/B.md', false, '当天节点'],
			['2026-12-18', 'milestone', '项目/A.md', false, 'A的18日节点'],
			['2026-12-18', 'milestone', '项目/B.md', false, '同日第一条'],
			['2026-12-18', 'milestone', '项目/B.md', false, '同日第二条'],
			['2026-12-18', 'deadline', '项目/B.md', false, null],
			['2027-01-03', 'milestone', '项目/B.md', false, '第30天边界内'],
		]);
	});

	it('upcomingSchedules：14 天边界、跨天进行中保留、已结束跨天排除、多项目同对象去重合并 projectPaths', () => {
		expect(upcomingSchedules([], TODAY)).toEqual([]);
		const sc = (title: string, date: string, start: string, extra: Partial<Schedule> = {}): Schedule => ({
			date, start, end: '10:00', title, links: [], line: 1, raw: '', ...extra,
		});
		const shared = sc('联合评审', '2026-12-07', '14:00', { line: 5 });
		const spanningActive = sc('封闭开发', '2026-12-02', '09:00', { endDate: TODAY });
		const spanningEnded = sc('上月出差', '2026-11-28', '09:00', { endDate: '2026-12-03' });
		const day14EdgeIn = sc('第14天内', '2026-12-17', '09:00'); // today + 13
		const day15Out = sc('第15天外', '2026-12-18', '09:00');    // today + 14
		const todayLate = sc('今日下午', TODAY, '15:00', { line: 8 });
		const todayEarly = sc('今日上午', TODAY, '09:30', { line: 2 });

		const rows = upcomingSchedules([
			{ path: '项目/青禾.md', schedules: [todayLate, shared, spanningEnded, day15Out, spanningActive] },
			{ path: '项目/LexDays.md', schedules: [shared, todayEarly, day14EdgeIn] },
		], TODAY, 14);

		expect(rows.map((r) => [r.schedule.title, r.projectPaths])).toEqual([
			['封闭开发', ['项目/青禾.md']],
			['今日上午', ['项目/LexDays.md']],
			['今日下午', ['项目/青禾.md']],
			['联合评审', ['项目/青禾.md', '项目/LexDays.md']],
			['第14天内', ['项目/LexDays.md']],
		]);
	});
});
