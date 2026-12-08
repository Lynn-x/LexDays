// 新手引导的示例内容：几篇只存在内存里的日记正文，交给索引照常解析（见 TaskIndex.enterSandbox）。
// 故意放得少：一周里 4 条待办、3 段日程、1 条期间，只有今天有快速笔记和今日总结。
import { weekDays } from '../domain/dates';
import { normalizeHeading, type SectionEntry } from '../domain/note';
import { scheduleLine } from '../domain/schedule';
import type { Category } from '../domain/category';
import type { SandboxNote } from '../data/index';
import { withMood } from '../domain/mood';
import type { LiveItem } from './live';
import { DEMO_MEMO, DEMO_MOOD, DEMO_MOOD_MEMO, DEMO_SUMMARY, DEMO_TASK } from './steps';

export interface DemoSettings {
	weekStart: 0 | 1;
	categories: readonly Category[];
	spanPrefix: string;
	summaryHeading: string;
	scheduleHeading: string;
	tasksHeading: string;
	notesHeading: string;
}

interface Day { tasks: string[]; schedules: string[]; memos: string[]; summary: string[]; tags: string[]; mood?: string | number }

/** tr：取当前界面语言的文字。分类用用户自己的前三个，颜色就是他设置里的颜色。 */
/** omit：侧栏那几步的演示里，结果落下之前先不带这一条（见 live.ts）；落下后和别的步骤用的是同一份完整示例。 */
export function demoNotes(today: string, s: DemoSettings, tr: (zh: string) => string, omit?: LiveItem): SandboxNote[] {
	const days = new Map<string, Day>();
	const day = (date: string): Day => {
		let d = days.get(date);
		if (!d) { d = { tasks: [], schedules: [], memos: [], summary: [], tags: [] }; days.set(date, d); }
		return d;
	};
	const category = (i: number) => (s.categories.length ? s.categories[i % s.categories.length]! : null);
	const tagged = (zh: string, i: number) => { const c = category(i); return c ? `${tr(zh)} #${c.id}` : tr(zh); };
	const task = (date: string, zh: string, i: number, done: boolean) => day(date).tasks.push(`- [${done || date < today ? 'x' : ' '}] ${tagged(zh, i)}`);
	const schedule = (date: string, start: string, end: string, zh: string, i: number) => day(date).schedules.push(scheduleLine({ start, end, title: tagged(zh, i) }, date));

	const week = weekDays(today, s.weekStart);
	const others = week.filter((d) => d !== today);

	const now = day(today);
	// 这几条和引导前四步输入框里摆的字是同一份：动作和结果对得上
	if (omit !== 'mood') now.memos.push(`- 09:15 ${withMood(tr(DEMO_MOOD_MEMO), DEMO_MOOD)}`);
	if (omit !== 'memo') now.memos.push(`- 14:30 ${tr(DEMO_MEMO)}`);
	if (omit !== 'summary') now.summary.push(`- ${tr(DEMO_SUMMARY)}`);
	now.summary.push(`- ${tr('下班去理了发，顺路买了水果')}`);
	if (omit !== 'mood') now.mood = DEMO_MOOD;
	if (omit !== 'task') task(today, DEMO_TASK, 0, false);
	// 放在早上：时间轴那步的拖动演示叠在今天这一栏的中下段，两边不挤在一起
	schedule(today, '08:00', '09:30', '周会', 0);

	task(others[0]!, '预约体检', 1, true);
	schedule(others[1]!, '15:00', '16:00', '健身', 2);
	task(others[2]!, '给家里打个电话', 1, false);
	schedule(others[3]!, '19:30', '21:00', '和朋友吃饭', 1);
	task(others[4]!, '读 30 页书', 2, false);

	// 期间：一周里第 2、3 天，八格里同一排、时间轴里同一页，连得成一笔
	const span = category(2);
	const spanTag = `${s.spanPrefix}${span ? `${span.id}/` : ''}${tr('年假')}`;
	for (const d of week.slice(1, 3)) day(d).tags.push(spanTag);

	// 五年视图：去年今天也有一句，才看得出「同一天往下排」
	if (!today.endsWith('-02-29')) {
		const before = day(`${Number(today.slice(0, 4)) - 1}${today.slice(4)}`);
		before.summary.push(tr('搬进新家的第一个周末，阳光很好。'));
		before.mood = tr('平静');
	}

	const section = (heading: string, lines: string[]): string[] => {
		const { level, text } = normalizeHeading(heading);
		return text && lines.length ? [`${'#'.repeat(level)} ${text}`, '', ...lines, ''] : [];
	};
	return [...days].map(([date, d]) => ({
		date,
		content: [...section(s.summaryHeading, d.summary), ...section(s.scheduleHeading, d.schedules), ...section(s.tasksHeading, d.tasks), ...section(s.notesHeading, d.memos)].join('\n'),
		frontmatter: { ...(d.tags.length ? { tags: d.tags } : {}), ...(d.mood ? { mood: d.mood } : {}) },
	}));
}

/** 引导沙盒里的「本周重点」内存示例：一条列表、一条普通行，退出引导后零残留。 */
export function demoFocusEntries(tr: (zh: string) => string): SectionEntry[] {
	const first = tr('敲定方案初稿');
	const second = tr('休年假前交接手头工作');
	return [
		{ line: 1, raw: `- ${first}`, text: first, checked: false, checkbox: false },
		{ line: 2, raw: second, text: second, checked: false, checkbox: false },
	];
}
