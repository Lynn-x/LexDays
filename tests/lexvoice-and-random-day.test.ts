// #229 LexVoice 联动与 #135 随便翻一天：注释原样保留、展示剥离、双内链会议日程、过去非空日记抽样。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { PROJECT_CATEGORY } from '../src/domain/category';
import { fiveAnchorFor, hasDayContent, pickRandomPastDay, type DayFacts } from '../src/domain/random-day';
import { editedScheduleLine, parseScheduleLine, setScheduleTimes, splitActual, withActual } from '../src/domain/schedule';
import { markCancelled, markDone, markOpen, nextInstanceLine, parseTaskLine, removeDue, setDue, setRepeat, setText, setTime } from '../src/domain/task';
import { initialSettings } from '../src/settings/defaults';
import { projectDetail } from '../src/stores/projects';
import { projectMark, scheduleParts, taskParts } from '../src/views/shared';
import { vaultHarness } from './support/obsidian';

const TODAY = '2026-12-21';
const DAILY = `日记/${TODAY}.md`;
const TODO_ID = '<!-- lexvoice-todo:t1 -->';
const MEETING_ID = '<!-- lexvoice-meeting:m1 -->';
const MEETING = `- 10:00 - 11:30 [[纪要/${TODAY} 周会|周会]] [[星河]] ${MEETING_ID}`;

async function fixture(files: Record<string, string>) {
	const h = vaultHarness();
	for (const [path, content] of Object.entries(files)) h.add(path, content);
	const settings = initialSettings('zh', false);
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = { app: h.app, index, settings, projects, actions, showLunar: () => false, onRefresh: () => () => {} } as unknown as LexDaysPlugin;
	return { ...h, plugin, index, actions, projects, settings };
}

/** 最近一次提示里的撤销 */
async function undo() {
	const call = vi.mocked(showToast).mock.calls.at(-1);
	expect(call?.[1]).toBeTypeOf('function');
	await call![1]!();
}

beforeEach(() => {
	vi.mocked(showToast).mockClear();
	vi.useFakeTimers({ toFake: ['Date'], now: new Date(TODAY + 'T12:00:00') });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('#229 待办行尾的 lexvoice-todo 注释', () => {
	const line = `  - [ ] 写周报 📅 ${TODAY} ${TODO_ID}`;

	it('展示文字剥离注释，注释留在行尾原文里', () => {
		const p = parseTaskLine(line)!;
		expect(p.display).toBe('写周报');
		expect(p.description).toBe('写周报');
		expect(p.due).toBe(TODAY);
		expect(p.tail.endsWith(TODO_ID)).toBe(true);
		expect(taskParts(p, []).text).toBe('写周报');
	});

	it.each([
		['勾选', (l: string) => markDone(l, TODAY), `  - [x] 写周报 📅 ${TODAY} ✅ ${TODAY} ${TODO_ID}`],
		['取消勾选', (l: string) => markOpen(markDone(l, TODAY)!), line],
		['取消', (l: string) => markCancelled(l, TODAY), `  - [-] 写周报 📅 ${TODAY} ❌ ${TODAY} ${TODO_ID}`],
		['改字', (l: string) => setText(l, '改周报'), `  - [ ] 改周报 📅 ${TODAY} ${TODO_ID}`],
		['改期', (l: string) => setDue(l, '2026-12-25'), `  - [ ] 写周报 📅 2026-12-25 ${TODO_ID}`],
		['清期', (l: string) => removeDue(l), `  - [ ] 写周报 ${TODO_ID}`],
		['重复规则', (l: string) => setRepeat(l, 'every week'), `  - [ ] 写周报 📅 ${TODAY} 🔁 every week ${TODO_ID}`],
		['设时间', (l: string) => setTime(l, '09:00', '10:00'), `  - [ ] 09:00 - 10:00 写周报 📅 ${TODAY} ${TODO_ID}`],
	] as const)('%s：缩进和注释原地不动', (_name, edit, expected) => {
		expect(edit(line)).toBe(expected);
	});

	it('重复待办的下一条带走同一个注释，缩进不变', () => {
		const next = nextInstanceLine(`  - [ ] 写周报 🔁 every week 📅 ${TODAY} ${TODO_ID}`, '2026-12-28');
		expect(next).toContain(TODO_ID);
		expect(next?.startsWith('  - [ ] 写周报')).toBe(true);
		expect(next).toContain('📅 2026-12-28');
	});

	it('写回：勾选、改字、改期、清期、重复都保留注释，每一步都能撤销回原文', async () => {
		const before = `## 待办\n- [ ] 写周报 📅 ${TODAY} ${TODO_ID}\n  - [ ] 子项\n`;
		const f = await fixture({ [DAILY]: before });
		const current = () => f.index.tasksOn(TODAY)[0] ?? f.index.inbox({ since: '', exclude: [], hidden: [] }).items[0]!;
		const steps: [string, () => Promise<boolean>, string][] = [
			['勾选', () => f.actions.toggle(current()), `- [x] 写周报 📅 ${TODAY} ✅ ${TODAY} ${TODO_ID}`],
			['改字', () => f.actions.editTaskText(current(), '改周报'), `- [ ] 改周报 📅 ${TODAY} ${TODO_ID}`],
			['清期', () => f.actions.clearDue(current()), `- [ ] 写周报 ${TODO_ID}`],
			['重复', () => f.actions.setRepeat(current(), 'every day'), `- [ ] 写周报 📅 ${TODAY} 🔁 every day ${TODO_ID}`],
		];
		for (const [name, run, expected] of steps) {
			vi.mocked(showToast).mockClear();
			expect(await run(), name).toBe(true);
			expect(f.contents.get(DAILY), name).toBe(before.replace(`- [ ] 写周报 📅 ${TODAY} ${TODO_ID}`, expected));
			if (vi.mocked(showToast).mock.calls.length) await undo();
			else expect(await f.actions.toggle(current())).toBe(true);
			expect(f.contents.get(DAILY), name).toBe(before);
			await f.index.build();
		}
	});

	it('改期到别的日记：注释随行搬走，原文一次撤销还原', async () => {
		const before = `## 待办\n- [ ] 写周报 📅 ${TODAY} ${TODO_ID}\n`;
		const f = await fixture({ [DAILY]: before });
		expect(await f.actions.reschedule(f.index.tasksOn(TODAY)[0]!, '2026-12-23')).toBe(true);
		expect([...f.contents.values()].join('\n')).toContain(`写周报 📅 2026-12-23 ${TODO_ID}`);
		await undo();
		expect(f.contents.get(DAILY)).toBe(before);
	});

	it('「跟进：… #跟进」按普通待办解析，标签留在原文', async () => {
		const p = parseTaskLine('- [ ] 跟进：给法务回电 #跟进')!;
		expect(p).toMatchObject({ status: ' ', description: '跟进：给法务回电 #跟进', tail: '' });
		expect(p.due).toBeUndefined();
		const f = await fixture({ [DAILY]: '## 待办\n- [ ] 跟进：给法务回电 #跟进\n' });
		expect(f.index.tasksOn(TODAY).map((t) => t.description)).toEqual(['跟进：给法务回电 #跟进']);
		expect(taskParts(f.index.tasksOn(TODAY)[0]!, []).tags).toEqual(['跟进']);
	});
});

describe('#229 会议日程：双内链与 lexvoice-meeting 注释', () => {
	it('拆出时间、标题、两条内链，注释单独放在 suffix', () => {
		const p = parseScheduleLine(MEETING)!;
		expect(p).toMatchObject({ start: '10:00', end: '11:30', title: `[[纪要/${TODAY} 周会|周会]] [[星河]]`, suffix: ` ${MEETING_ID}` });
		expect(p.links).toEqual([`纪要/${TODAY} 周会`, '星河']);
	});

	it('改时间、记实测时段都留住注释', () => {
		expect(setScheduleTimes(MEETING, TODAY, '14:00', '15:30')).toBe(MEETING.replace('10:00 - 11:30', '14:00 - 15:30'));
		const actual = withActual(MEETING, [{ start: '10:05', end: '11:20' }]);
		expect(actual.endsWith(MEETING_ID)).toBe(true);
		expect(splitActual(actual)).toMatchObject({ suffix: ` ${MEETING_ID}`, actualRanges: [{ start: '10:05', end: '11:20' }] });
		const p = parseScheduleLine(actual)!;
		expect(editedScheduleLine(actual, TODAY, { ...p, title: '周会（改）' })).toContain(MEETING_ID);
	});

	it('界面显示会议名、纪要链接可点、项目名进圆点并继承项目分类色，项目工时计入', async () => {
		const f = await fixture({
			'项目/星河.md': `---\ntype: 项目\n${PROJECT_CATEGORY}: 工作\n---\n`,
			[`纪要/${TODAY} 周会.md`]: '会议',
			[DAILY]: `## 日程\n${MEETING}\n`,
		});
		const s = f.index.schedulesOn(TODAY)[0]!;
		expect(scheduleParts(s, f.projects, f.settings.categories)).toEqual({ text: '周会', project: '星河', tags: [], link: `纪要/${TODAY} 周会` });
		const category = f.settings.categories.find((c) => c.id === '工作')!;
		expect(projectMark(f.plugin, s)).toEqual({ name: '星河', tone: `lp-pc-${category.color}` });
		expect(projectDetail(f.plugin as never, '项目/星河.md', TODAY)?.schedules).toEqual({ count: 1, minutes: 90 });
	});

	it('写回：改标题和时间后注释仍在行尾，撤销还原', async () => {
		const before = `## 日程\n${MEETING}\n`;
		const f = await fixture({ [DAILY]: before });
		const s = f.index.schedulesOn(TODAY)[0]!;
		expect(await f.actions.editSchedule(s, DAILY, { title: '周会（改）', start: '14:00', end: '15:00' })).toBe(true);
		expect(f.contents.get(DAILY)).toBe(`## 日程\n- 14:00 - 15:00 周会（改） ${MEETING_ID}\n`);
		await undo();
		expect(f.contents.get(DAILY)).toBe(before);
	});
});

describe('#135 随便翻一天', () => {
	const day = (date: string, facts: Partial<DayFacts> = {}): DayFacts =>
		({ date, tasks: 0, memos: 0, schedules: 0, images: 0, summary: '', mood: false, prose: false, ...facts });

	it('只有写过东西的日记算数：空模板不算', () => {
		expect(hasDayContent(day('2026-01-01'))).toBe(false);
		expect(hasDayContent(day('2026-01-01', { summary: '  ' }))).toBe(false);
		for (const key of ['tasks', 'memos', 'schedules', 'images'] as const) expect(hasDayContent(day('2026-01-01', { [key]: 1 }))).toBe(true);
		expect(hasDayContent(day('2026-01-01', { summary: '晴' }))).toBe(true);
		expect(hasDayContent(day('2026-01-01', { mood: true }))).toBe(true);
		expect(hasDayContent(day('2026-01-01', { prose: true }))).toBe(true);
	});

	it('只抽今天以前、非空的日记，不重复当前那天', () => {
		const days = [day('2026-12-01', { memos: 1 }), day('2026-12-10'), day(TODAY, { tasks: 2 }), day('2026-12-30', { tasks: 1 }), day('2026-11-02', { prose: true })];
		const seen = new Set<string>();
		for (let i = 0; i < 20; i++) seen.add(pickRandomPastDay(days, TODAY, null, () => i / 20)!);
		expect([...seen].sort()).toEqual(['2026-11-02', '2026-12-01']);
		for (let i = 0; i < 20; i++) expect(pickRandomPastDay(days, TODAY, '2026-12-01', () => i / 20)).toBe('2026-11-02');
		// 只剩当前那一天时仍然给它
		expect(pickRandomPastDay([day('2026-12-01', { memos: 1 })], TODAY, '2026-12-01')).toBe('2026-12-01');
		// random() 取到 1 也不越界
		expect(pickRandomPastDay(days, TODAY, null, () => 1)).toBe('2026-11-02');
	});

	it('空库或只有空模板、只有今天以后的日记时返回 null（不新建日记）', () => {
		expect(pickRandomPastDay([], TODAY)).toBeNull();
		expect(pickRandomPastDay([day('2026-12-01'), day('2026-12-02')], TODAY)).toBeNull();
		expect(pickRandomPastDay([day(TODAY, { tasks: 1 }), day('2027-01-01', { memos: 1 })], TODAY)).toBeNull();
	});

	it('五年视图的锚点：近五年摆在今年那页，更早或 2 月 29 日按原日期', () => {
		expect(fiveAnchorFor('2024-03-15', TODAY)).toBe('2026-03-15');
		expect(fiveAnchorFor('2022-07-01', TODAY)).toBe('2026-07-01');
		expect(fiveAnchorFor('2018-07-01', TODAY)).toBe('2018-07-01');
		expect(fiveAnchorFor('2024-02-29', TODAY)).toBe('2024-02-29');
	});
});
