import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { render } from 'svelte/server';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import type LexDaysPlugin from '../src/main';
import { Actions, type FocusRecord } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { actualUnion, parseScheduleLine, scheduleMinutes, setScheduleTimes, movedSchedule, withActual } from '../src/domain/schedule';
import { focusId, isOpen, nextInstanceLine } from '../src/domain/task';
import { projectActivity, projectTrend } from '../src/domain/project-stats';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { focusDisplayTitle, FocusTimer, timerText } from '../src/stores/focus';
import { projectDetail } from '../src/stores/projects';
import { weekModel } from '../src/stores/week';
import { yearModel } from '../src/stores/year';
import { actualLabel, focusTitle, scheduleComparison, scheduleMenu, startFocus, taskMenu } from '../src/views/shared';
import { Menu, Notice, vaultHarness } from './support/obsidian';
import FocusBar from '../src/views/FocusBar.svelte';

const date = '2026-12-18', path = '日记/' + date + '.md', project = 'Projects/Atlas.md';
const tomorrow = '2026-12-19', nextPath = '日记/' + tomorrow + '.md';
const title = 'Review #工作 [[Atlas]]';
const line = '- 10:00-11:30 ' + title;
const ranges = [{ start: '10:05', end: '10:30' }, { start: '10:40', end: '11:05' }];
const clock = (time: string) => vi.setSystemTime(new Date(date + 'T' + time));
beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers();
	vi.stubGlobal('window', { setInterval, clearInterval, setTimeout, clearTimeout });
	clock('10:05:00');
	setLang('zh');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setLang('zh'); });

function timerFixture() {
	const save = vi.fn<(record: FocusRecord, completedMinutes: number | null) => Promise<boolean>>().mockResolvedValue(true);
	const short = vi.fn();
	const timer = new FocusTimer(save, short);
	const text = () => timerText(get(timer));
	return { timer, save, short, text };
}

describe('专注时钟', () => {
	it('后台无刷新，唤醒只结算一次，并截在目标时刻', async () => {
		const { timer, save, text } = timerFixture();
		expect(timer.start(null, 'Review')).toBe(true);
		expect(text()).toBe('25:00');
		expect(timer.start(null, 'Other')).toBe(false);
		clock('10:11:17');
		await vi.advanceTimersByTimeAsync(1000);
		expect(text()).toBe('18:42');
		clock('11:10:00');
		await vi.advanceTimersByTimeAsync(3000);
		await timer.finish();
		expect(save).toHaveBeenCalledExactlyOnceWith({ date, ranges: [ranges[0]], target: null, title: 'Review' }, 25);
		expect(get(timer).status).toBe('idle');
		expect(vi.getTimerCount()).toBe(0);
	});
	it('暂停期间不累计，切换预设和正计时不丢进度，完成保留两段', async () => {
		const { timer, save, text } = timerFixture();
		timer.select(null);
		timer.start(null, 'Write');
		expect(text()).toBe('00:00');
		clock('10:30:00');
		timer.toggle();
		expect(text()).toBe('25:00');
		clock('10:40:00');
		timer.select(45);
		expect(text()).toBe('20:00');
		timer.select(null);
		timer.toggle();
		clock('11:05:00');
		await Promise.all([timer.finish(), timer.finish()]);
		expect(save).toHaveBeenCalledExactlyOnceWith({ date, ranges, title: 'Write', target: null }, null);
	});
	it('不足一分钟、放弃都不写；暂停后完成按暂停时刻，保存失败可重试', async () => {
		const { timer, save, short } = timerFixture();
		timer.select(15);
		timer.start(null, 'A');
		clock('10:05:59.999');
		await timer.finish();
		expect(short).toHaveBeenCalledOnce();
		timer.start(null, 'B');
		clock('10:13:00');
		timer.discard();
		expect(vi.getTimerCount()).toBe(0);
		expect(save).not.toHaveBeenCalled();
		timer.start(null, 'C');
		clock('10:14:00');
		timer.toggle();
		clock('10:42:00');
		save.mockResolvedValueOnce(false);
		await timer.finish();
		expect(get(timer)).toMatchObject({ status: 'paused', accumulatedMs: 60000, saving: false });
		await timer.finish();
		expect(save.mock.calls[1]![0].ranges).toEqual([{ start: '10:13', end: '10:14' }]);
		expect(get(timer).status).toBe('idle');
	});
	it.each([['23:50:00', '00:15'], ['23:59:00', '00:24'], ['23:59:30', '00:24']])('跨零点从 %s 开始，按自然日无损拆分', async (start, end) => {
		const { timer, save } = timerFixture();
		clock(start); timer.start(null, 'Read');
		vi.setSystemTime(new Date('2026-12-19T00:35:00'));
		await timer.finish();
		expect(save.mock.calls[0]![0]).toMatchObject({ date, ranges: [{ start: start.slice(0, 5), end: '24:00' }],
			following: [{ date: tomorrow, ranges: [{ start: '00:00', end }] }] });
		expect(save.mock.calls[0]![1]).toBe(25);
	});
	it('跨日暂停前只有半分钟，累计够一分钟后也有合法的记录', async () => {
		const { timer, save } = timerFixture();
		clock('23:58:20'); timer.start(null, 'Read');
		clock('23:58:50'); timer.toggle();
		vi.setSystemTime(new Date('2026-12-19T00:05:00')); timer.toggle();
		vi.setSystemTime(new Date('2026-12-19T00:05:30')); await timer.finish();
		expect(save.mock.calls[0]![0]).toMatchObject({ date, ranges: [{ start: '23:58', end: '23:59' }] });
	});
	it('刚好午夜结束不写空白续段，正计时跨两夜保留中间整天', async () => {
		const { timer, save } = timerFixture();
		timer.select(null);
		clock('23:59:00'); timer.start(null);
		vi.setSystemTime(new Date(tomorrow + 'T00:00')); await timer.finish();
		expect(save.mock.calls[0]![0].following).toBeUndefined();
		clock('23:59:00'); timer.start(null);
		vi.setSystemTime(new Date('2026-12-20T00:02')); await timer.finish();
		expect(save.mock.calls[1]![0].following).toEqual([
			{ date: tomorrow, ranges: [{ start: '00:00', end: '24:00' }] },
			{ date: '2026-12-20', ranges: [{ start: '00:00', end: '00:02' }] },
		]);
	});
});

async function fixture(note = '', extra: Record<string, string> = {}, heading = '## 日程') {
	const h = vaultHarness();
	h.add(path, note);
	for (const [file, content] of Object.entries(extra)) h.add(file, content);
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat'; settings.scheduleHeading = heading;
	const index = new TaskIndex(h.app, () => settings), projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = { app: h.app, settings, index, projects, actions, focus: timerFixture().timer, showLunar: () => false } as unknown as LexDaysPlugin;
	return { ...h, actions, index, plugin, event: () => index.schedulesOn(date)[0]! };
}
async function undo() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function');
	await callback!();
}

async function expectConflict(f: Awaited<ReturnType<typeof fixture>>, timer: FocusTimer) {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const before = new Map(f.contents);
	clock('10:30:00');
	await timer.finish();
	expect(f.contents).toEqual(before);
	expect(get(timer)).toMatchObject({ status: 'paused', accumulatedMs: 25 * 60000, saving: false });
	expect(showToast).toHaveBeenCalledExactlyOnceWith('这一行在笔记里已经变了，没有改动');
}

function start(f: Awaited<ReturnType<typeof fixture>>, kind: 'task' | 'schedule' = 'schedule') {
	const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
	Object.assign(f.plugin, { focus: timer });
	if (kind === 'task') taskMenu(f.plugin, f.index.tasksOn(date)[0]!, { x: 0, y: 0 });
	else scheduleMenu(f.plugin, f.event(), { x: 0, y: 0 });
	Menu.latest.items.find((i) => i.title === '开始专注')!.click!();
	expect(get(timer).status).toBe('running');
	return timer;
}

const htmlExamples = [['<pre>', '</pre>'], ['<pre><code>', '</code></pre>'], ['<textarea>', '</textarea>']] as const;
const delimiters = ['.', ')'];
// 待办顶格起列，重复规则下的子列表再缩进两列。Tab 补到四列制表位后，间隔都为五列。
const orderedExamples = delimiters.flatMap((mark) => [
	{ number: 2, gap: ' ', text: '~~~md' }, { number: 2, gap: ' ', text: '```md' },
	{ number: 2, gap: '     ', text: '示例' }, { number: 2, gap: '     ', text: '~~~md' },
	{ number: 2, gap: '\t   ', text: '示例' }, { number: 2, gap: '       ', text: '示例' },
	{ number: 1, gap: '     ', text: '示例' },
].map(({ number, gap, text }) => ({
	first: '1' + mark + ' 第一项',
	open: number + mark + gap + text,
	close: text.startsWith('`') ? '```' : '~~~',
	indent: gap === ' ' ? '   ' : '       ',
	checkMinutes: number === 2 && (gap === ' ' || gap === '     '),
})));

describe('保留首日原行的重复菜单', () => {
	const rules = '日记/重复日程.md', friday = '2026-12-25';
	const original = '## 日程\r\n' + line + ' <!-- user --> ^eve\r\n';
	const daily = '- 10:00 - 11:30 ' + title + ' 🔁 every day 📅 ' + date + '\r\n';
	const skip = '\t- ❌ ' + date + '\r\n';

	function open(f: Awaited<ReturnType<typeof fixture>>, checked: string) {
		scheduleMenu(f.plugin, f.event(), { x: 0, y: 0 });
		Menu.latest.items.find((i) => i.title === '重复')!.click!();
		const items = Menu.latest.items;
		expect(items.filter((i) => i.checked).map((i) => i.title)).toEqual([checked]);
		return (label: string) => {
			const write = vi.spyOn(f.actions, 'setScheduleRepeat');
			items.find((i) => i.title === label)!.click!();
			return write.mock.results.at(-1)!.value as Promise<boolean>;
		};
	}

	async function checkPreserved(tail: string) {
		const before = daily + skip + tail;
		const f = await fixture(original, { [rules]: before });
		const counts = () => [tomorrow, friday].map((day) => f.index.schedulesOn(day).length);
		expect(counts()).toEqual([1, 1]);
		expect(await open(f, '每天')('不重复')).toBe(true);
		await f.index.build();
		expect(f.contents.get(rules)).toBe(tail);
		expect(f.contents.get(path)).toBe(original);
		expect(counts()).toEqual([0, 0]);
		await undo();
		await f.index.build();
		expect(f.contents.get(rules)).toBe(before);
		expect(f.contents.get(path)).toBe(original);
		expect(counts()).toEqual([1, 1]);
	}

	it.each([
		['<!-- 示例', '-->', date],
		['%%', '%%', date],
		['~~~md', '~~~', date],
		['<!-- 示例', '-->', tomorrow],
		['\t````md', '\t````', date],
		['说明 <!-- 示例', '-->', date],
	])('停用和撤销都保留 %s 内的跳过示例（%s，%s）', async (start, end, example) => {
		await checkPreserved(['  ' + start, '  - ❌ ' + example, '  ' + end, '正文不动', ''].join('\r\n'));
	});

	it.each([
		['  - ~~~md', '    ~~~'],
		['  - ```md', '    ```'],
		['  说明 %% 示例', '  %%'],
		['  ~~~md', '  ~~~'],
		['  %% 示例', '  %%'],
		['  说明 <!-- 示例', '  -->'],
	])('R5-1 停用仅移除真实跳过行，保留 %s 中的同日示例', async (start, end) => {
		await checkPreserved([start, '    - ❌ ' + date, end, '正文不动', ''].join('\r\n'));
	});
	it.each(['  - - ~~~', '  - - ```', '  - ~~~', '  - ```'])('R6-3 停用保留 %s 内缩进六列的跳过示例', async (prefix) => {
		await checkPreserved([prefix + 'md', '      - ❌ ' + date, '      ' + prefix.slice(-3), '正文不动', ''].join('\r\n'));
	});
	it.each([
		['  -     ~~~md', '~~~'], ['  -     ```md', '```'], ['  -\t    ~~~md', '~~~'], ['  -     代码', '代码结束'],
	])('R7-1 停用和撤销保留列表内缩进代码 %j', async (opening, closing) => {
		await checkPreserved([opening, '        - ❌ ' + date, '        ' + closing, '正文不动', ''].join('\r\n'));
	});
	it.each(orderedExamples)('R8-1 停用保留有序列表 $open 中的跳过示例', async ({ first, open, close, indent }) => {
		const pad = '  ' + indent;
		await checkPreserved(['  ' + first.replace('第一项', '组'), '  ' + open.replace('\t   ', '\t '),
			pad + '- ❌ ' + date, pad + close, '正文不动', ''].join('\r\n'));
	});
	it.each(htmlExamples)('R8-2 停用保留 %s 中的跳过示例', async (open, close) => {
		await checkPreserved(['  ' + open, '  - ❌ ' + date, '  ' + close, '正文不动', ''].join('\r\n'));
	});
	it('制表符列表的长围栏遇到短围栏或另一种围栏仍保留示例', async () => {
		await checkPreserved(['\t- ````md', '\t  ```', '\t  ~~~', '\t  - ❌ ' + date, '\t  ````', ''].join('\r\n'));
	});

	it('R12 停用重复只移除规则及跳过日，保留中间的缩进标题和末尾说明', async () => {
		const before = daily + ' ## 分组\n - ❌ ' + date + '\r\n ### 说明\n  - ❌ ' + tomorrow + '\n  附记';
		const f = await fixture(original, { [rules]: before });
		expect(f.index.schedulesOn(tomorrow)).toEqual([]);
		expect(await open(f, '每天')('不重复')).toBe(true);
		expect(f.contents.get(rules)).toBe(' ## 分组\n ### 说明\n  附记');
		await undo();
		expect(f.contents.get(rules)).toBe(before);
	});

	it.each(['不重复', '每周'])('菜单打开时没有规则，选择「%s」不能覆盖另一操作新建的规则', async (label) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const f = await fixture(original);
		const choose = open(f, '不重复');
		expect(await f.actions.setScheduleRepeat(f.event(), path, 'every day')).toBe(true);
		await f.index.build();
		const before = new Map(f.contents);
		expect(before.get(rules)).toContain('🔁 every day');
		expect(await choose(label)).toBe(false);
		expect(f.contents).toEqual(before);
	});

	const duplicate = original + line + ' <!-- other --> ^other\r\n';
	const source = daily + skip;
	it('改频和停用保留相邻示例的混合换行及文件末尾', async () => {
		const tail = '  ~~~md\n  - ❌ ' + date + '\r\n  ~~~\n正文不动';
		const f = await fixture(original, { [rules]: source + tail });
		expect(await open(f, '每天')('每周')).toBe(true);
		expect(f.contents.get(rules)).toBe(source.replace('every day', 'every week') + tail);
		expect(await open(f, '每周')('不重复')).toBe(true);
		expect(f.contents.get(rules)).toBe(tail);
		expect(f.contents.get(path)).toBe(original);
	});

	it.each([false, true])('原行改动后不在围栏示例中找旧原文（重复实例 %s）', async (series) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const file = series ? rules : path;
		const row = series ? daily : line + '\r\n';
		const text = '## 日程\r\n' + row + '~~~md\r\n' + row + '~~~\r\n';
		const f = series ? await fixture('', { [file]: text }) : await fixture(text);
		const choose = open(f, series ? '每天' : '不重复');
		f.contents.set(file, text.replace('Review', 'Changed'));
		await f.index.build();
		const before = new Map(f.contents);
		expect(await choose(series ? '不重复' : '每天')).toBe(false);
		expect(f.contents).toEqual(before);
	});

	it('没有规则时重选不重复不创建空文件', async () => {
		const f = await fixture(original);
		expect(await open(f, '不重复')('不重复')).toBe(true);
		expect([...f.contents]).toEqual([[path, original]]);
	});

	it.each([
		['新增同名原行', duplicate, source, '不重复'],
		['新增同名原行', duplicate, source, '每周'],
		['重复跳过同一天', original, source + skip, '不重复'],
		['改跳过行缩进', original, source.replace('\t', '  '), '不重复'],
		['另加跳过日期', original, source + '\t- ❌ ' + tomorrow + '\r\n', '不重复'],
		['换成每月', original, source.replace('every day', 'every month'), '不重复'],
		['新增同名规则', original, source + source, '不重复'],
		['原行尾缀已改', original.replace('^eve', '^new'), source, '每周'],
		['跳过行有尾空格', original, source.trimEnd() + '  \r\n', '每周'],
		['原行移入注释', '<!--\r\n' + original + '-->\r\n', source, '不重复'],
	] as const)('打开菜单后%s，拒绝旧菜单写回（%#）', async (_change, note, changed, label) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const f = await fixture(original, { [rules]: source });
		const choose = open(f, '每天');
		f.contents.set(path, note);
		f.contents.set(rules, changed);
		await f.index.build();
		const before = new Map(f.contents);
		expect(await choose(label)).toBe(false);
		expect(f.contents).toEqual(before);
	});

	it('索引尚未刷新时也核对日记中是否仍只有一条原行', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const f = await fixture(original, { [rules]: source });
		const choose = open(f, '每天');
		f.contents.set(path, duplicate);
		expect(await choose('不重复')).toBe(false);
		expect(f.contents.get(rules)).toBe(source);
		expect(f.contents.get(path)).toBe(duplicate);
	});
	it('索引尚未刷新时也拒绝覆盖新规则', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const f = await fixture(original, { [rules]: '' });
		const choose = open(f, '不重复');
		f.contents.set(rules, source);
		expect(await choose('每周')).toBe(false);
		expect(f.contents.get(rules)).toBe(source);
		expect(f.contents.get(path)).toBe(original);
	});
	it('日记中的注释、伪标题和围栏示例不参与原行关联', async () => {
		const note = '<!--\n## 日程\n' + line + ' ^example\n## 待办\n-->\n' + original
			+ '~~~md\n' + line + ' ^other\n~~~\n<!--\n' + line + ' ^third\n-->\n';
		const f = await fixture(note, { [rules]: source });
		expect(f.index.schedulesOn(date)).toHaveLength(1);
		expect(await open(f, '每天')('不重复')).toBe(true);
		expect(f.contents.get(path)).toBe(note);
		expect(f.contents.get(rules)).toBe('');
	});
});

describe('专注与日记正文边界', () => {
	const rules = '日记/重复日程.md';
	const daily = '- 10:00 - 11:30 ' + title + ' 🔁 every day 📅 ' + date + '\r\n';
	const original = line + ' <!-- user --> ^eve';
	const empty = '## 日程\n\n## 待办\n';
	const meta = '---\ntype: project\n---\n';

	async function checkOccurrence(prefix: string) {
		const note = prefix + empty;
		const f = await fixture(note, { [rules]: daily, [project]: meta });
		expect(f.event().series?.date).toBe(date);
		const timer = start(f);
		clock('10:30:00');
		await timer.finish();
		await f.index.build();
		expect(get(timer).status).toBe('idle');
		expect(f.contents.get(path)).toBe(prefix + '## 日程\n\n- 10:00 - 11:30 ' + title + ' (实 10:05-10:30)\n\n## 待办\n');
		expect(f.contents.get(rules)).toBe(daily + '\t- ❌ ' + date + '\r\n');
		expect(f.index.schedulesOn(date)).toMatchObject([{ title, actualRanges: [ranges[0]] }]);
		expect(f.index.schedulesOn(tomorrow)).toHaveLength(1);
		expect(scheduleMinutes(f.event())).toBe(25);
		expect(projectDetail(f.plugin, project, date)!.schedules.minutes).toBe(25);
		expect(projectActivity({ tasks: [], schedules: f.index.schedulesOn(date) }, date).at(-1)?.minutes).toBe(25);
		await undo();
		await f.index.build();
		expect(f.contents.get(path)).toBe(note);
		expect(f.contents.get(rules)).toBe(daily);
		expect(scheduleMinutes(f.event())).toBe(90);
	}

	it.each([
		'<!-- 示例\n## 日程\n## 待办\n-->\n',
		'%% 示例\n## 日程\n## 待办\n%%\n',
		'<!-- 示例\n## 日程\n-->\n',
	])('R5-2 重复实例跳过伪标题 %j，在真实日程节写入一次', checkOccurrence);

	it.each(['查看 `<!--` 语法\n', ''])('R5-3 现有日程在行内代码前缀 %j 后仍可读取', async (prefix) => {
		const f = await fixture(prefix + '## 日程\n' + original);
		expect(f.index.schedulesOn(date)).toMatchObject([{ raw: original, title }]);
	});
	it.each(['查看 `<!--` 语法\n', ''])('R5-3 重复实例在行内代码前缀 %j 后仍可写回并读出', checkOccurrence);
	it.each([
		'说明 `%%` 语法\n',
		'说明 `` 含 ``` 和 ` 的 <!-- 和 %% `` 语法\n',
		'说明 %% 单行 %% 和 <!-- 注释 -->\n',
		'  - ~~~~md\n    ~~~\n    ## 日程\n    ## 待办\n    ~~~~~\n',
		'-\t```md\n\t## 日程\n\t## 待办\n\t  ```\n',
	])('跳过行内代码和示例区块 %j 后正确写入并撤销', checkOccurrence);
	it.each([
		'说明 %% 示例\n`%%`\n## 日程\n## 待办\n%%\n',
		'<!-- 示例\n`-->`\n## 日程\n## 待办\n-->\n',
	])('注释中的反引号不推迟闭合，重复实例落到首个日程节 %j', async (prefix) => {
		const note = prefix + empty;
		const f = await fixture(note, { [rules]: daily });
		const before = new Map(f.contents);
		const timer = start(f);
		clock('10:30:00');
		await timer.finish();
		expect(get(timer).status).toBe('idle');
		await f.index.build();
		const actual = '- 10:00 - 11:30 ' + title + ' (实 10:05-10:30)';
		expect(f.contents.get(path)).toBe(note.replace('## 日程\n', '## 日程\n\n' + actual + '\n\n'));
		expect(f.contents.get(rules)).toBe(daily + '\t- ❌ ' + date + '\r\n');
		expect(f.index.schedulesOn(date)).toMatchObject([{ raw: actual }]);
		await undo();
		expect(f.contents).toEqual(before);
	});

	it('自由专注补标题时只认正文待办，保留相邻示例的混合换行', async () => {
		const prefix = '说明 %% 示例\r\n## 日程\n## 待办\r\n%%\n';
		const note = prefix + '## 待办\n';
		const f = await fixture(note);
		expect(await f.actions.recordFocus({ date, target: null, title, ranges: [ranges[0]!] })).toBe(true);
		await f.index.build();
		expect(f.index.schedulesOn(date)).toMatchObject([{ title, start: '10:05', end: '10:30' }]);
		expect(f.contents.get(path)).toBe(prefix + '## 日程\r\n\r\n' + f.event().raw + '\r\n\r\n## 待办\n');
		await undo();
		expect(f.contents.get(path)).toBe(note);
	});

	it.each(['~~~', '```'])('R6-3 顶格 %s 内四空格的同符号行不闭合，实测写在最后一个日程节', async (fence) => {
		const prefix = [fence + 'md', '    ' + fence, '## 日程', '## 待办', '    ' + fence, fence, ''].join('\n');
		const f = await fixture(prefix + empty);
		expect(await f.actions.recordFocus({ date, target: null, title: 'Free', ranges: [ranges[0]!] })).toBe(true);
		await f.index.build();
		expect(f.index.schedulesOn(date)).toMatchObject([{ title: 'Free', start: '10:05', end: '10:30' }]);
		expect(f.contents.get(path)).toBe(prefix + '## 日程\n\n' + f.event().raw + '\n\n## 待办\n');
		await undo();
		expect(f.contents.get(path)).toBe(prefix + empty);
	});

	it.each([
		'- ~~~md\n  foo\n- Title\n',
		'查看 \\` 和 `<!--` 语法\n',
		'说明 \\<!-- 符号\n',
		'示例 `abc\nxyz <!--` 示例\n',
		'- - ~~~md\n    code\n    ~~~\n',
		'1. - ~~~md\n     code\n     ~~~\n',
		'查看 `<!--` 语法\n',
		'- ~~~md\n  foo\n  ~~~\n- Title\n',
		'',
	])('R6-4 %j 后三节均可读，自由专注只追加一条日程', checkThreeSections);

	it.each([
		'- 组\n续行\n    ~~~md\n    <!--\n    ~~~\n',
		'- 组\n续行\n    ```md\n    <!--\n    ```\n',
		'    ~~~md\n    <!--\n    ~~~\n', '    <!--\n',
		'示例 `abc\n2. <!--` 结束\n', '示例 `abc\n2) %%` 结束\n',
		'    <!-- lexvoice-daily-overview:a -->\n', '说明 `abc\n2. <!-- lexvoice-daily-overview:a -->`\n',
		'- - ~~~md\n    <!--\n    ~~~\n', '- - ~~~md\n    <!--\n  - 退回外层\n',
		'- 组\n\t- ```md\n\t  <!--\n\t  ```\n',
		'说明 \\<!--\n', '说明 \\\\\\%%\n', '查看 \\` 和 `<!--` 语法\n', '说明 `abc\nxyz <!--` 结束\n',
		'<!-- lexvoice-daily-overview:a -->\n- [ ] 内部\n<!-- lexvoice-daily-overview-end:a -->\n', '',
	])('R7-4 %j 后三节可读，追加与撤销逐字核对', checkThreeSections);

	const literals = ['<!--', '%%', '<!-- lexvoice-daily-overview:a -->'];
	it.each(delimiters.flatMap((mark) => ['~~~', '```'].flatMap((fence) => literals.map((text) =>
		['1' + mark + ' 甲', '2' + mark + ' ' + fence + 'md', '   ' + text, '   ' + fence, ''].join('\n')))))(
		'R8-1 有序列表围栏 %j 后三节和自由专注正常', checkThreeSections);
	it.each(htmlExamples)('R8-2 跳过 %s 中的伪标题后追加自由专注', async (open, close) => {
		await checkThreeSections(open + '\n## 日程\n## 待办\n' + close + '\n');
	});
	it.each(['<!-- 注释 \\-->\n', '<!-- 注释 `-->`\n'])('R8-2 注释原样闭合 %j 后可读写三节', checkThreeSections);
	it.each(['_ _ _', '__ _', '* * *', '- - -', '---', '===', '_\t_ _'])('R8-2 分隔线或标题 %j 后注释不吞正文', async (sep) => {
		await checkThreeSections(['说明 `示例', sep, '%%', '注释 `', '## 日程', '## 待办', '%%', ''].join('\n'));
	});
	it.each(['2.', '2)', '3.', '0)'].flatMap((marker) => literals.map((text) => '示例 `abc\n' + marker + ' ' + text + '` 结束\n')))(
		'R8-1 普通段落里的数字 %j 保留跨行代码', checkThreeSections);
	it.each([
		'<!-- 注释 -->\n', '说明 <!-- 示例 --> 结束\n', '%% 注释 %%\n', '说明 %% 示例 %% 结束\n',
		'<!-- lexvoice-daily-overview:a -->\n- [ ] 内部\n<!-- lexvoice-daily-overview-end:a -->\n',
		'示例\n---\n    <!--\n', '示例\n===\n\t%%\n', '段落\n\n\t<!--\n',
		'说明 \\<!--\n', '说明 \\%%\n', '说明 \\` 和 `<!--`\n', '`<!-- lexvoice-daily-overview:a -->`\n',
		'- 组\n续行\n    ~~~md\n    <!--\n    ~~~\n',
	])('R8-2 注释、缩进及转义对照 %j 后三节可读写', checkThreeSections);

	it.each(['<pre>\n</style>', '<textarea>\n</script>', '<script>\n</pre>', '<style>\n</textarea>'])(
		'R9-3 异名闭合 %j 后三节可读写并撤销', (block) => checkThreeSections(block + '\n\n'));

	const tags = [['<div>', '</div>'], ['<details open>', '</details>'], ['<x-box name="demo">', '</x-box>'], ['<code>', '</code>']] as const;
	const separators = [[''], [' \t'], ['', ''], ['', '', '']];
	const boundaries = tags.flatMap(([open, close]) => [false, true].flatMap((prior) =>
		['\n', '\r\n'].flatMap((eol) => separators.flatMap((gap) => [true, false].map((setext) =>
			({ open, close, prior, eol, gap, setext }))))));
	describe.each(['free', 'task', 'series'] as const)('R10-2 %s', (kind) => {
		it.each(boundaries)('HTML 后保留快速笔记节 %# $open Setext $setext', async ({ open, close, prior, eol, gap, setext }) => {
			const task = '- [ ] 10:00-11:30 ' + title + ' 📅 ' + date;
			const head = ['## 日程', ...(prior ? [line, ''] : []), open, '示例', close, gap[0]!];
			const tail = [...(setext ? ['快速笔记', '---'] : ['## 快速笔记']), '- 07:00 Record', '## 待办'];
			const note = [...head, ...gap.slice(1), ...tail, task].join(eol);
			const f = await fixture(note, kind === 'series' ? { [rules]: daily } : {});
			const before = new Map(f.contents);
			const counts = () => [f.index.schedulesOn(date).length, f.index.tasksOn(date).length, f.index.memosOn(date).length];
			const initial = [Number(prior) + Number(kind === 'series'), 1, 1];
			expect(counts()).toEqual(initial);
			const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
			const target = kind === 'task' ? f.actions.bindFocusTarget({ kind, task: f.index.tasksOn(date)[0]! })
				: kind === 'series' ? f.actions.bindFocusTarget({ kind: 'schedule', schedule: f.index.schedulesOn(date).find((s) => s.series)! })
					: null;
			expect(timer.start(target, 'Free')).toBe(true);
			clock('10:30:00');
			await timer.finish();
			expect(get(timer).status).toBe('idle');
			await f.index.build();
			expect(counts()).toEqual([Number(prior) + 1, 1, 1]);
			expect(f.index.memosOn(date)[0]!.text).toBe('Record');
			const added = f.index.schedulesOn(date).find((s) => s.raw !== line)!;
			expect(added.raw).toContain('10:05');
			const after = setext && gap.length === 1 ? [''] : gap.slice(1);
			expect(f.contents.get(path)).toBe([...head, added.raw, ...after, ...tail, f.index.tasksOn(date)[0]!.raw].join(eol));
			expect(showToast).toHaveBeenCalledOnce();
			await undo();
			expect(f.contents).toEqual(before);
			await f.index.build();
			expect(counts()).toEqual(initial);
		});
	});

	describe.each(['free', 'task', 'series'] as const)('R9-2 %s', (kind) => {
		const task = '- [ ] 10:00-11:30 Write #工作 [[Atlas]] 📅 ' + date;
		const other = ['## 待办', task, '## 快速笔记', '- 07:00 Record'];
		const setup = (note: string) => fixture(note, kind === 'series' ? { [rules]: daily } : {});

		function begin(f: Awaited<ReturnType<typeof fixture>>) {
			const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
			const target = kind === 'task' ? f.actions.bindFocusTarget({ kind, task: f.index.tasksOn(date)[0]! })
				: kind === 'series' ? f.actions.bindFocusTarget({ kind: 'schedule', schedule: f.index.schedulesOn(date).find((s) => s.series)! })
					: null;
			expect(timer.start(target, 'Free')).toBe(true);
			return timer;
		}

		const endings = [
			{ name: '节末一个空行', tail: ['', ...other], after: [...other] },
			{ name: '节末多个空行', tail: ['', '', '', ...other, ''], after: ['', '', ...other, ''] },
			{ name: '空行后有附记', tail: ['', '附记', '', ...other], after: ['', ...other] },
			{ name: '文件末无换行', tail: [], after: [] },
			{ name: '文件末仅换行', tail: [''], after: [''] },
			{ name: '文件末一个空行', tail: ['', ''], after: [''] },
			{ name: '文件末多个空行', tail: ['', '', '', ''], after: ['', '', ''] },
		];
		const cases = tags.flatMap(([open, close]) => [false, true].flatMap((prior) =>
			['\n', '\r\n'].flatMap((eol) => endings.map((ending) => ({
				...ending, open, close, prior, eol, format: eol === '\n' ? 'LF' : 'CRLF',
			})))));

		it.each(cases)('$open $format $name 前序日程 $prior，保留空行，重建三节并一次撤销', async ({ open, close, prior, eol, tail, after }) => {
			const head = [...(tail.includes('## 待办') ? [] : other), '## 日程', ...(prior ? [line, ''] : []), open, '示例', close];
			const note = [...head, ...tail].join(eol);
			const f = await setup(note);
			const before = new Map(f.contents);
			const counts = () => [f.index.schedulesOn(date).length, f.index.tasksOn(date).length, f.index.memosOn(date).length];
			const initial = [Number(prior) + Number(kind === 'series'), 1, 1];
			expect(counts()).toEqual(initial);
			const timer = begin(f);
			clock('10:30:00');
			await timer.finish();
			expect(get(timer).status).toBe('idle');
			await f.index.build();
			expect(counts()).toEqual([Number(prior) + 1, 1, 1]);
			const added = f.index.schedulesOn(date).find((s) => s.raw !== line)!;
			expect(added.series).toBeUndefined();
			if (kind === 'series') {
				expect(added.raw).toBe('- 10:00 - 11:30 ' + title + ' (实 10:05-10:30)');
				expect(f.contents.get(rules)).toBe(daily + '\t- ❌ ' + date + '\r\n');
			} else {
				expect(added).toMatchObject({ start: '10:05', end: '10:30', title: kind === 'free' ? 'Free' : 'Write #工作 [[Atlas]]' });
				expect(focusId(added.raw)).toBeTruthy();
			}
			const expected = [...head, '', ...(tail.includes('附记') ? ['附记'] : []), added.raw, ...after].join(eol);
			expect(f.contents.get(path)).toBe(kind === 'task' ? expected.replace(task, task + ' <!-- lexdays-focus:' + focusId(added.raw) + ' -->') : expected);
			expect(showToast).toHaveBeenCalledOnce();
			await undo();
			expect(f.contents).toEqual(before);
			await f.index.build();
			expect(counts()).toEqual(initial);
		});

		it.each(['<pre>', '<textarea>', '<script>', '<style>', '<!--', '<?xml', '<!DOCTYPE', '<![CDATA[',
			'~~~md', '```md', '%%', '说明 %%', '说明 <!--'])('未闭合 %s 遇空行仍拒写，整笔回滚并保留计时', async (open) => {
			const f = await setup([...other, '## 日程', line, '', open, '示例', '', ''].join('\r\n'));
			await expectConflict(f, begin(f));
			await f.index.build();
			expect(f.index.schedulesOn(date)).toHaveLength(kind === 'series' ? 2 : 1);
			expect(f.index.tasksOn(date)[0]!.raw).toBe(task);
		});
	});

	async function checkThreeSections(prefix: string) {
		const before = prefix + '## 日程\n' + line + '\n## 待办\n- [ ] Write\n## 快速笔记\n- 07:00 Record\n';
		const f = await fixture(before);
		const counts = () => [f.index.schedulesOn(date).length, f.index.tasksOn(date).length, f.index.memosOn(date).length];
		expect(counts()).toEqual([1, 1, 1]);
		expect(await f.actions.recordFocus({ date, target: null, title: 'Free', ranges: [ranges[0]!] })).toBe(true);
		await f.index.build();
		expect(counts()).toEqual([2, 1, 1]);
		const schedules = f.index.schedulesOn(date);
		expect(schedules).toMatchObject([{ raw: line }, { title: 'Free', start: '10:05', end: '10:30' }]);
		expect(f.contents.get(path)).toBe(before.replace(line, line + '\n' + schedules[1]!.raw));
		await undo();
		expect(f.contents.get(path)).toBe(before);
	}

	it.each(['_ _ _', '__ _', '___', '---', '', '# 分隔'])('R7-3 %j 中断段落，专注只写到注释外的日程节', async (separator) => {
		const prefix = ['说明 `示例', separator, '%%', '注释 `', '## 日程', '## 待办', '%%', ''].join('\n');
		const task = '- [ ] 10:00-11:30 ' + title + ' 📅 ' + date + ' ^t1';
		const before = prefix + empty + task;
		const f = await fixture(before);
		const counts = () => [f.index.schedulesOn(date).length, f.index.tasksOn(date).length, f.index.memosOn(date).length];
		expect(counts()).toEqual([0, 1, 0]);
		expect(await f.actions.recordFocus({ date, target: null, title: 'Free', ranges: [ranges[0]!] })).toBe(true);
		await f.index.build();
		expect(counts()).toEqual([1, 1, 0]);
		expect(f.event()).toMatchObject({ title: 'Free', start: '10:05', end: '10:30' });
		expect(f.contents.get(path)).toBe(prefix + '## 日程\n\n' + f.event().raw + '\n\n## 待办\n' + task);
		await undo();
		expect(f.contents.get(path)).toBe(before);
	});

	async function checkConflict(example: string) {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const note = '## 日程\n' + original + '\n' + example;
		const f = await fixture(note);
		const timer = start(f);
		const edited = note.replace('Review', 'Edited');
		f.contents.set(path, edited);
		await f.index.build();
		clock('10:30:00');
		await timer.finish();
		expect(f.contents.get(path)).toBe(edited);
		expect(get(timer)).toMatchObject({ status: 'paused', accumulatedMs: 25 * 60000, saving: false });
		expect(showToast).toHaveBeenCalledWith('这一行在笔记里已经变了，没有改动');
		expect(f.index.schedulesOn(date)).toMatchObject([{ title: 'Edited #工作 [[Atlas]]' }]);
		expect(scheduleMinutes(f.event())).toBe(90);
	}
	it.each(['~~~md\n' + original + '\n~~~\n', '%%\n' + original + '\n%%\n', ''])(
		'R5-4 计时中改名后保留原计时，不写同文示例 %j', checkConflict);
	it.each(['<!--\n' + original + '\n-->\n', '## 资料\n' + original + '\n'])(
		'计时中改名后也不写 HTML 注释或日程节外的同文行 %j', checkConflict);

	it.each([date, tomorrow])('原行号没变但移入示例时拒绝写入 %s 的专注，索引尚未刷新也不例外', async (day) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const f = await fixture('## 日程\n说明\n' + original + '\n');
		vi.setSystemTime(new Date(day + 'T10:05'));
		const timer = start(f);
		const edited = '## 日程\n说明 %% 示例\n' + original + '\n%%\n';
		f.contents.set(path, edited);
		vi.setSystemTime(new Date(day + 'T10:30'));
		await timer.finish();
		expect([...f.contents]).toEqual([[path, edited]]);
		expect(get(timer)).toMatchObject({ status: 'paused', accumulatedMs: 25 * 60000, saving: false });
	});

	it.each([false, true])('原行号处出现同文示例，只有启动前已存在的示例允许跟随平移（日程 %s）', async (existing) => {
		const prefix = '## 日程\r\n~~~md\n' + original + '\n~~~\r\n';
		const f = await fixture(existing ? prefix + '说明\n' + original : '## 日程\n说明\n' + original);
		const timer = start(f);
		f.contents.set(path, prefix + original);
		if (!existing) return expectConflict(f, timer);
		clock('10:30:00');
		await timer.finish();
		expect(get(timer).status).toBe('idle');
		expect(f.contents.get(path)).toBe(prefix + line + ' (实 10:05-10:30) <!-- user --> ^eve');
		expect(f.index.schedulesOn(date)).toMatchObject([{ actualRanges: [ranges[0]] }]);
		await undo();
		expect(f.contents.get(path)).toBe(prefix + original);
	});

	it.each([false, true])('原行号处出现同文示例，只有启动前已存在的示例允许跟随平移（规则 %s）', async (existing) => {
		const prefix = '~~~md\r\n' + daily + '~~~\r\n';
		const f = await fixture(empty, { [rules]: (existing ? prefix : '') + '说明\r\n' + daily });
		const timer = start(f);
		const moved = prefix + daily;
		f.contents.set(rules, moved);
		if (!existing) return expectConflict(f, timer);
		clock('10:30:00');
		await timer.finish();
		expect(get(timer).status).toBe('idle');
		expect(f.contents.get(rules)).toBe(moved + '\t- ❌ ' + date + '\r\n');
		expect(f.index.schedulesOn(date)).toMatchObject([{ actualRanges: [ranges[0]] }]);
		await undo();
		expect(f.contents.get(rules)).toBe(moved);
		expect(f.contents.get(path)).toBe(empty);
	});

	it.each(['<!-- 示例\n## 日程', '## 日程\n说明 %% 示例', '## 日程\n```md', '## 日程\n~~~md\n    ~~~', '---\n## 日程'])(
		'无法安全插入 %j 时回滚当日跳过行，修复笔记后可继续保存', async (note) => {
			vi.spyOn(console, 'error').mockImplementation(() => {});
			const f = await fixture(note, { [rules]: daily });
			const timer = start(f);
			clock('10:30:00');
			await timer.finish();
			expect(f.contents.get(rules)).toBe(daily);
			expect(f.contents.get(path)).toBe(note);
			expect(get(timer)).toMatchObject({ status: 'paused', accumulatedMs: 25 * 60000, saving: false });
			expect(f.event().series?.date).toBe(date);
			f.contents.set(path, empty);
			await timer.finish();
			expect(get(timer).status).toBe('idle');
			expect(f.index.schedulesOn(date)).toMatchObject([{ actualRanges: [ranges[0]] }]);
			await undo();
			expect(f.contents.get(path)).toBe(empty);
			expect(f.contents.get(rules)).toBe(daily);
		});
});

describe('实测时段与工时', () => {
	it.each(['(实 10:05-10:30)', '（实 10:05-10:30）', '(actual 10:05-10:30)'])('单段 %s 在两种界面语言下均可读', (suffix) => {
		for (const lang of ['zh', 'en'] as const) {
			setLang(lang);
			const parsed = parseScheduleLine(line + ' ' + suffix)!;
			expect(parsed).toMatchObject({ title, actualRanges: [ranges[0]] });
			expect(scheduleMinutes({ ...parsed, date })).toBe(25);
			expect(actualLabel({ ...parsed, date, line: 0, raw: line })).toBe(lang === 'zh' ? '实 10:05–10:30' : 'Actual 10:05–10:30');
		}
	});
	it.each(['(实 10:05-10:30, 10:40-11:05)', '（实 10:05-10:30，10:40-11:05）', '(actual 10:05-10:30, 10:40-11:05)'])('兼容 %s，标题不含括号，改期与改钟点不丢时段', (suffix) => {
		const raw = line + ' ' + suffix;
		const parsed = parseScheduleLine(raw)!;
		expect(parsed).toMatchObject({ title, actualRanges: ranges, links: ['Atlas'] });
		expect(parseScheduleLine(setScheduleTimes(raw, date, '10:20', '11:20')!)!.actualRanges).toEqual(ranges);
		expect(parseScheduleLine(movedSchedule({ ...parsed, date }, date, '12:00').line)!.actualRanges).toEqual(ranges);
		expect(scheduleMinutes({ ...parsed, date })).toBe(50);
		expect(scheduleMinutes({ ...parsed, date, actualRanges: [] })).toBe(90);
	});
	it.each(['(实 13:00-12:00)', '(actual 24:05-24:15)', '(实 08:60-09:00)', '(实 09:00-09:20, typo)', '(实际安排)'])('非法或普通标题不吞字 %s', (suffix) => {
		expect(parseScheduleLine(line + ' ' + suffix)!.title).toBe(title + ' ' + suffix);
	});
	it('项目汇总、趋势、年回顾、周分类均只计实绩，条数不拆开', async () => {
		const f = await fixture('## 日程\n' + withActual(line, ranges), { [project]: '---\ntype: project\n---\n' });
		expect(projectDetail(f.plugin, project, date)!.schedules).toEqual({ count: 1, minutes: 50 });
		const activity = projectActivity({ tasks: [], schedules: [f.event()] }, date);
		expect(activity.at(-1)).toMatchObject({ eventCount: 1, minutes: 50 });
		expect(projectTrend(activity, date).weekly.at(-1)!.hours).toBeCloseTo(50 / 60);
		expect(weekModel(f.plugin, date).share[0]!.minutes).toBe(50);
		expect(yearModel(f.plugin, date).figures.minutes).toBe(50);
		expect(actualLabel(f.event())).toBe('实 50m');
		setLang('en');
		expect(scheduleComparison(f.event())).toBe('Planned 10:00–11:30 (1h30m) · Actual 10:05–10:30, 10:40–11:05 (50m)');
		expect(actualLabel(f.event())).toBe('Actual 50m');
	});
	it('原行后双语追加，保留 CRLF、邻行、编辑和分类；撤销逐次还原', async () => {
		const before = '## 日程\r\n' + line + '\r\n## 待办\r\n';
		const f = await fixture(before);
		const write = (i: number) => f.actions.recordFocus({ date, title, target: { kind: 'schedule', schedule: f.event() }, ranges: [ranges[i]!] });
		expect(await write(0)).toBe(true);
		const once = before.replace(line, line + ' (实 10:05-10:30)');
		expect(f.contents.get(path)).toBe(once);
		setLang('en');
		expect(await write(1)).toBe(true);
		expect(f.contents.get(path)).toBe(before.replace(line, line + ' (actual 10:05-10:30, 10:40-11:05)'));
		await undo();
		expect(f.contents.get(path)).toBe(once);
		await f.actions.editSchedule(f.event(), path, { title: 'New title' });
		await f.actions.setCategory({ kind: 'schedule', schedule: f.event(), path }, '工作');
		expect(f.event().actualRanges).toEqual([ranges[0]]);
		expect(f.event().title).toBe('New title #工作');
	});
	it('原行已变时拒写，不另建日程', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const f = await fixture('## 日程\n' + line);
		const target = { kind: 'schedule' as const, schedule: f.event() };
		f.contents.set(path, '## 日程\n- 10:00 Changed');
		expect(await f.actions.recordFocus({ date, target, title, ranges })).toBe(false);
		expect(f.contents.get(path)).toBe('## 日程\n- 10:00 Changed');
	});
	it('日记待办保留分类和项目双链，忽略日期与块标识，原行不变', async () => {
		const task = '- [ ] Review #工作 [[Atlas]] 📅 ' + date + ' ^t1';
		const f = await fixture('## 待办\n' + task);
		const target = { kind: 'task' as const, task: f.index.tasksOn(date)[0]! };
		expect(await f.actions.recordFocus({ date, title: 'Review', target, ranges: [ranges[0]!] })).toBe(true);
		expect(f.event().raw).toMatch(/^- 10:05 - 10:30 Review #工作 \[\[Atlas\]\] <!-- lexdays-focus:[0-9a-f]{32} -->$/);
		expect(f.contents.get(path)).toContain(task);
		expect(f.index.schedulesOn(date)).toHaveLength(1);
	});
	it('项目笔记继承隐式项目及分类，保留显式别名与块标识，按自定义日程标题插入并撤销', async () => {
		const task = '---\ntype: project\nlexdays-category: 工作\n---\n- [ ] 08:00 Prepare [[Q4|Report]] 📅 ' + date + ' ^id';
		const before = '## 待办\n';
		const f = await fixture(before, { [project]: task }, '## 时间记录');
		const target = { kind: 'task' as const, task: f.index.tasksOn(date)[0]! };
		expect(await f.actions.recordFocus({ date, title: 'Prepare', target, ranges: [ranges[0]!] })).toBe(true);
		const recorded = f.contents.get(project)!;
		expect(recorded.replace(/ <!-- lexdays-focus:[0-9a-f]{32} -->/, '')).toBe(task);
		expect(focusId(recorded)).toBeTruthy();
		expect(focusId(recorded)).toBe(focusId(f.contents.get(path)!));
		expect(f.contents.get(path)).toContain('## 时间记录\n\n- 10:05 - 10:30 Prepare [[Q4|Report]] #工作 [[Projects/Atlas]]');
		await undo(); expect(f.contents.get(path)).toBe(before); expect(f.contents.get(project)).toBe(task);
	});
	it('重复日程只落本次，撤销还原规则和日记', async () => {
		const rule = '日记/重复日程.md', text = '- 10:00 - 11:30 Review 🔁 every day 📅 ' + date;
		const f = await fixture('', { [rule]: text });
		expect(await f.actions.recordFocus({ date, title, target: { kind: 'schedule', schedule: f.event() }, ranges })).toBe(true);
		expect(f.index.schedulesOn(date)).toHaveLength(1);
		expect(f.event().actualRanges).toEqual(ranges);
		expect(f.index.schedulesOn('2026-12-19')[0]!.actualRanges).toBeUndefined();
		await undo(); expect(f.contents.get(rule)).toBe(text); expect(f.contents.get(path)).toBe('');
	});
	it('已专注的日程再设重复，今天仍然一条，未来只有计划', async () => {
		const before = '## 日程\n' + withActual(line, ranges);
		const f = await fixture(before);
		expect(await f.actions.setScheduleRepeat(f.event(), path, 'every day')).toBe(true);
		expect(f.contents.get(path)).toBe(before);
		expect(f.index.schedulesOn(date)).toHaveLength(1);
		expect(f.event().actualRanges).toEqual(ranges);
		const next = f.index.schedulesOn('2026-12-19');
		expect(next).toHaveLength(1);
		expect(next[0]!.actualRanges).toBeUndefined();
	});
	it.each([true, false])('设为每天重复，原行专属的块标识和注释只保留一次，已有实测 %s', async (measured) => {
		const rule = '日记/重复日程.md';
		const before = '## 日程\r\n' + line + ' <!-- user --> <!-- extra --> ^eve\r\n';
		const next = '## 日程\n- 08:00 - 08:30 Original ^eve\n';
		const f = await fixture(before, { [nextPath]: next });
		if (measured) await f.actions.recordFocus({ date, title, ranges, target: { kind: 'schedule', schedule: f.event() } });
		const original = f.contents.get(path);
		expect(await f.actions.setScheduleRepeat(f.event(), path, 'every day')).toBe(true);
		await f.index.build();
		expect(f.contents.get(rule)).not.toMatch(/\^eve|<!--|\(实/);
		expect(f.contents.get(path)).toBe(original);
		expect(f.index.schedulesOn(date)).toHaveLength(1);
		const occurrence = f.index.schedulesOn(tomorrow).find((s) => s.series)!;
		expect(await f.actions.recordFocus({ date: tomorrow, title, ranges, target: { kind: 'schedule', schedule: occurrence } })).toBe(true);
		expect(f.contents.get(nextPath)!.match(/\^eve/g)).toHaveLength(1);
		expect(f.contents.get(nextPath)).not.toContain('<!--');
		expect(f.contents.get(nextPath)).toContain('Original ^eve');
		expect(f.index.schedulesOn(tomorrow)[1]!.actualRanges).toEqual(ranges);
		await undo();
		expect(f.contents.get(nextPath)).toBe(next);
	});
	it('旧规则已有注释和块标识，派生的单次日程也不复制', async () => {
		const rule = '日记/重复日程.md', raw = '- 10:00 - 11:30 ' + title + ' <!-- user --> ^eve 🔁 every day 📅 ' + date;
		const f = await fixture('## 日程\n- 08:00 - 08:30 Original ^eve', { [rule]: raw });
		const schedule = f.index.schedulesOn(date)[1]!;
		expect(schedule.series?.date).toBe(date);
		expect(await f.actions.recordFocus({ date, title, ranges, target: { kind: 'schedule', schedule } })).toBe(true);
		expect(f.contents.get(rule)).toContain(raw);
		expect(f.contents.get(path)!.match(/\^eve/g)).toHaveLength(1);
		expect(f.contents.get(path)).not.toContain('<!-- user -->');
	});
	it.each(['', ' (实 10:05-10:30)'])('从保留的原行重开重复菜单，同频、改频、停用与撤销只改一套规则 %s', async (actual) => {
		const rule = '日记/重复日程.md', friday = '2026-12-25';
		const original = '## 日程\r\n' + line + actual + ' <!-- user --> ^eve\r\n';
		const other = actual ? '- 14:00 - 15:30 ' + title + ' 🔁 every day 📅 ' + date + '\r\n\t- ❌ ' + date + '\r\n' : '';
		const f = await fixture(original, other ? { [rule]: other } : {});
		const write = vi.spyOn(f.actions, 'setScheduleRepeat');
		const open = (checked: string) => {
			scheduleMenu(f.plugin, f.event(), { x: 0, y: 0 });
			Menu.latest.items.find((i) => i.title === '重复')!.click!();
			expect(Menu.latest.items.filter((i) => i.checked).map((i) => i.title)).toEqual([checked]);
		};
		const choose = async (label: string) => {
			Menu.latest.items.find((i) => i.title === label)!.click!();
			expect(await write.mock.results.at(-1)!.value).toBe(true);
			await f.index.build();
			expect(f.contents.get(path)).toBe(original);
			expect(f.contents.get(rule)).not.toMatch(/\^eve|<!--|\(实/);
			expect(f.contents.get(rule)!.startsWith(other)).toBe(true);
			expect(f.index.schedulesOn(date)).toHaveLength(1);
			expect(f.index.schedulesOn(tomorrow).filter((s) => s.start === '14:00')).toHaveLength(other ? 1 : 0);
		};
		const count = (day: string) => f.index.schedulesOn(day).filter((s) => s.start === '10:00').length;
		open('不重复'); await choose('每天');
		const daily = f.contents.get(rule)!;
		open('每天'); await choose('每天');
		expect(f.contents.get(rule)).toBe(daily);
		expect([count(tomorrow), count(friday)]).toEqual([1, 1]);
		open('每天'); await choose('每周');
		const weekly = f.contents.get(rule)!;
		expect(weekly.slice(other.length).match(/🔁/g)).toHaveLength(1);
		expect([count(tomorrow), count(friday)]).toEqual([0, 1]);
		open('每周'); await undo(); await f.index.build();
		expect(f.contents.get(rule)).toBe(daily);
		open('每天'); await choose('每周');
		open('每周'); await choose('不重复');
		expect(f.contents.get(rule)).toBe(other);
		expect([count(tomorrow), count(friday)]).toEqual([0, 0]);
		open('不重复'); await undo(); await f.index.build();
		expect(f.contents.get(rule)).toBe(weekly);
		expect(f.contents.get(path)).toBe(original);
		open('每周');
	});
	it('英文两个菜单直接绑定；自由专注只有一行并扣除休息', async () => {
		const f = await fixture('## 日程\n' + line + '\n## 待办\n- [ ] Ship #工作 [[Atlas]]', { [project]: '---\ntype: project\n---\n' });
		setLang('en');
		const task = f.index.tasksOn(date)[0]!;
		taskMenu(f.plugin, task, { x: 0, y: 0 });
		Menu.latest.items.find((i) => i.title === 'Start focus')!.click!();
		expect(get(f.plugin.focus).target).toEqual({ kind: 'task', task });
		f.plugin.focus.discard();
		scheduleMenu(f.plugin, f.event(), { x: 0, y: 0 });
		Menu.latest.items.find((i) => i.title === 'Start focus')!.click!();
		expect(get(f.plugin.focus).title).toBe('Review');
		f.plugin.focus.discard();
		await f.actions.recordFocus({ date, title: 'Free focus', target: null, ranges });
		expect(f.contents.get(path)).toContain('- 10:05 - 11:05 Free focus (actual 10:05-10:30, 10:40-11:05)');
	});
});

describe('专注写回回归', () => {
	const meta = '---\ntype: project\n---\n';
	const checkMinutes = (f: Awaited<ReturnType<typeof fixture>>, minutes: number, count: number) => {
		const activity = projectActivity({ tasks: f.index.tasksOn(date), schedules: f.index.schedulesOn(date) }, date);
		expect(projectDetail(f.plugin, project, date)!.schedules.minutes).toBe(minutes);
		expect(activity.at(-1)).toMatchObject({ eventCount: count, minutes });
		expect(projectTrend(activity, date).weekly.at(-1)!.hours).toBeCloseTo(minutes / 60);
		expect(weekModel(f.plugin, date).share[0]!.minutes).toBe(minutes);
		expect(yearModel(f.plugin, date).figures.minutes).toBe(minutes);
	};

	const task = '- [ ] 10:00-11:30 ' + title + ' 📅 ' + date + ' ^t1';
	const header = '## 日程\n\n## 待办\n';
	const example = '~~~md\n' + task + '\n~~~\n';

	it.each([
		['    ', '~~~', false], ['    ', '```', false], ['\t', '~~~', false], ['    ', '', false],
		['    ', '~~~', true], ['    ', '```', true],
	] as const)('R7-1 原行转入代码，索引未刷新也拒写（%j %s 懒续行 %s）', async (indent, fence, lazy) => {
		const group = lazy ? '- 组\n续行\n' : '- 组\n';
		const f = await fixture(header + group + indent + '说明\n' + indent + task);
		const timer = start(f, 'task');
		const code = fence ? indent + fence + 'md\n' + indent + task + '\n' + indent + fence : '\n' + indent + task;
		f.contents.set(path, header + (lazy ? group : '## 示例\n') + code);
		await expectConflict(f, timer);
		await f.index.build();
		expect(f.index.tasksOn(date)).toEqual([]);
		expect(f.index.schedulesOn(date)).toEqual([]);
	});
	it.each([['    ', '~~~'], ['    ', '```'], ['\t', '~~~']])('R7-1 改名不借用缩进代码 %j %s，四处只计 90 分钟', async (indent, fence) => {
		const before = header + '- 组\n' + indent + task;
		const f = await fixture(before, { [project]: meta });
		const timer = start(f, 'task');
		f.contents.set(path, [before.replace('Review', 'Edited'), '## 示例', indent + fence + 'md', indent + task, indent + fence].join('\n'));
		await f.index.build();
		await expectConflict(f, timer);
		expect(f.index.tasksOn(date)).toMatchObject([{ raw: indent + task.replace('Review', 'Edited') }]);
		expect(f.index.schedulesOn(date)).toEqual([]);
		checkMinutes(f, 90, 1);
	});

	async function orderedTask({ first, open, close, indent }: typeof orderedExamples[number], withEdited: boolean) {
		const group = header + first + '\n';
		const second = open.slice(0, 2) + (indent.length === 3 ? ' ' : '   ') + '第二项';
		const f = await fixture(group + second + '\n' + indent + task, { [project]: meta });
		expect(f.index.tasksOn(date)).toMatchObject([{ raw: indent + task }]);
		const timer = start(f, 'task');
		const code = [group + open, indent + task];
		if (!withEdited || indent.length === 3) code.push(indent + close);
		const edited = task.replace('Review', 'Edited').replace(' ^t1', '');
		if (withEdited) code.push('## 其他', edited);
		f.contents.set(path, code.join('\n'));
		async function checkIndex() {
			await f.index.build();
			expect(f.index.tasksOn(date).map((t) => t.raw)).toEqual(withEdited ? [edited] : []);
			expect(f.index.schedulesOn(date)).toEqual([]);
			if (withEdited) checkMinutes(f, 90, 1);
		}
		await checkIndex();
		await expectConflict(f, timer);
		await checkIndex();
	}

	it.each(orderedExamples)('R8-1 有序列表 $open 原位置改成代码，保留计时', (sample) => orderedTask(sample, false));
	it.each(orderedExamples.filter((sample) => sample.checkMinutes))(
		'R8-1 有序列表 $open 另有 Edited，四处只计 90 分钟', (sample) => orderedTask(sample, true));

	describe.each(['schedule', 'task', 'series'] as const)('专注来源 %s', (kind) => {
		const rules = '日记/重复日程.md';
		const file = kind === 'series' ? rules : path;
		const raw = kind === 'series' ? '- 10:00 - 11:30 ' + title + ' 🔁 every day 📅 ' + date
			: kind === 'task' ? task.replace(' ^t1', '') : line;
		const head = kind === 'series' ? '' : kind === 'task' ? header : '## 日程\n';
		const lead = head + '说明\r\n';
		const a = raw + '\n  - [ ] 甲', b = raw + '\n  - [ ] 乙';
		const one = lead + a + '\r\n尾行', two = one + '\n' + b;
		const edited = one.replace('Review', 'Edited');
		const setup = (note: string) => kind === 'series' ? fixture(header, { [rules]: note }) : fixture(note);
		const wrap = (open: string, close: string) => head + open + '\r\n' + a + '\r\n' + close;

		function open(f: Awaited<ReturnType<typeof fixture>>, choice = 0) {
			const timer = new FocusTimer((record) => f.actions.recordFocus(record), vi.fn());
			Object.assign(f.plugin, { focus: timer });
			if (kind === 'task') taskMenu(f.plugin, f.index.tasksOn(date)[choice]!, { x: 0, y: 0 });
			else scheduleMenu(f.plugin, f.index.schedulesOn(date)[choice]!, { x: 0, y: 0 });
			return () => {
				Menu.latest.items.find((i) => i.title === '开始专注')!.click!();
				expect(get(timer).status).toBe('running');
				return timer;
			};
		}

		it.each([
			['围栏内甲，另加乙', one, wrap('~~~md', '~~~') + '\n' + b],
			['HTML 内甲，另加乙', one, wrap('<!--', '-->') + '\n' + b],
			['%% 内甲，另加乙', one, wrap('%%', '%%') + '\n' + b],
			['甲改名，另加乙', one, edited + '\n' + b],
			['乙顶替，甲挪行改名', two, lead + b + '\r\n尾行\n' + a.replace('Review', 'Edited')],
			['只包围栏', one, wrap('~~~', '~~~')],
			['两条整体平移', two, '前文\n' + two],
			['新加乙后整体平移', one, '前文\n' + two],
			['菜单打开后新增乙，开始后改甲', two, edited + '\n' + b, one],
		] as const)('R7-2 %s 时整笔拒写并暂停', async (_, initial, current, menu = initial) => {
			const f = await setup(menu);
			const begin = open(f);
			f.contents.set(file, initial);
			const timer = begin();
			f.contents.set(file, current);
			await f.index.build();
			await expectConflict(f, timer);
		});

		it.each([
			['唯一挪行', one, '前文\n' + one, 0],
			['同文选第一条', two, two, 0],
			['同文选第二条', two, two, 1],
		] as const)('R7-2 %s 时只写选中项，混合换行和文件末尾逐字还原', async (_, initial, current, choice) => {
			await checkSelected(initial, current, choice === 1, choice);
		});

		async function checkSelected(initial: string, current: string, last: boolean, choice = 0, source = raw, expectedTitle = title) {
			const f = await setup(initial);
			const timer = open(f, choice)();
			f.contents.set(file, current);
			await f.index.build();
			const before = new Map(f.contents);
			clock('10:30:00');
			await timer.finish();
			expect(get(timer).status).toBe('idle');
			await f.index.build();
			const at = last ? current.lastIndexOf(source) : current.indexOf(source);
			expect(at).toBeGreaterThanOrEqual(0);
			const eol = current.includes('\r\n') ? '\r\n' : '\n';
			let added = ' (实 10:05-10:30)';
			if (kind === 'series') {
				added = eol + '\t- ❌ ' + date;
				expect(f.contents.get(path)).toBe('## 日程\n\n- 10:00 - 11:30 ' + expectedTitle + ' (实 10:05-10:30)\n\n## 待办\n');
			} else if (kind === 'task') {
				expect(f.event().raw).toContain('10:05 - 10:30 ' + expectedTitle);
				const id = focusId(f.event().raw);
				expect(id).toBeTruthy();
				added = ' <!-- lexdays-focus:' + id + ' -->';
			}
			const changed = current.slice(0, at) + source + added + current.slice(at + source.length);
			expect(f.contents.get(file)).toBe(kind === 'task' ? changed.replace('## 待办', f.event().raw + eol + eol + '## 待办') : changed);
			expect(showToast).toHaveBeenCalledOnce();
			await undo();
			expect(f.contents).toEqual(before);
		}

		const indents = [' ', '  ', '\t'];
		const blocks = [
			...indents.map((pad) => ({ name: '子待办', source: raw, pad, skip: false })),
			...(kind === 'series' ? indents.map((pad) => ({ name: '跳过日', source: raw, pad, skip: true })) : []),
			...(kind === 'task' ? ['2.', '2)', '1.'].map((name) => ({ name, source: raw.replace('-', name), pad: '   ', skip: false })) : []),
		];
		const loose = blocks.flatMap(({ name, source, pad, skip }) => [0, 1].map((choice) => {
			const first = skip ? head : lead;
			const child = (i: number) => pad + (skip ? '- ❌ 2026-12-' + (19 + i) : '- [ ] ' + ['甲', '乙', '丙'][i]);
			const pair = (a: number, b: number) => first + source + '\n' + child(a) + (skip ? '\n\n' : '\r\n\n') + source + '\n' + child(b);
			const initial = pair(0, 1);
			return { name, pad, source, choice, initial, swapped: pair(1, 0), edited: initial.replace(child(choice), child(2)) };
		}));
		async function checkChanged(initial: string, current: string, choice: number) {
			const f = await setup(initial);
			const timer = open(f, choice)();
			const snapshot = await get(timer).target?.snapshotAtStart;
			f.contents.set(file, current);
			await f.index.build();
			await expectConflict(f, timer);
			expect(snapshot?.startChildLines.length).toBeGreaterThan(0);
			expect(snapshot?.startCandidates).toEqual([snapshot?.startValidLines[choice]]);
		}
		it.each(loose)('R10-1 $name 缩进 "$pad" 互换，选中 $choice 拒写保时', ({ initial, swapped, choice }) =>
			checkChanged(initial, swapped, choice));
		it.each(loose)('R10-1 $name 缩进 "$pad" 改动，选中 $choice 拒写保时', ({ initial, edited, choice }) =>
			checkChanged(initial, edited, choice));
		it.each(loose)('R10-1 $name 缩进 "$pad" 未动，选中 $choice 写回并撤销', ({ initial, source, choice }) =>
			checkSelected(initial, initial, choice === 1, choice, source));

		if (kind === 'task') {
			const nested = ['-', '2.', '2)'].flatMap((parent) => {
				const source = raw.replace('-', parent), pad = parent === '-' ? ' ' : '   ';
				const child = '说明\r\n' + source + '\n' + pad + '- [ ] 同名子任务\n';
				return ['续行', pad + '  项目说明 <!-- 备注\n-->', pad + '  项目说明 %% 备注\n%%'].flatMap((continuation) => {
					const block = (v: string) => child + continuation + '\n\n' + pad + '  - [ ] ' + v;
					const pair = (a: string, b: string) => head + block(a) + '\r\n\n' + block(b);
					return [0, 1].map((choice) => ({
						parent, source, continuation, choice, initial: pair('甲', '乙'), swapped: pair('乙', '甲'),
						edited: choice ? pair('甲', '丙') : pair('丙', '乙'),
					}));
				});
			});
			it.each(nested)('R11-1 $parent 子待办接 $continuation 后互换，选中 $choice 拒写保时', ({ initial, swapped, choice }) =>
				checkChanged(initial, swapped, choice));
			it.each(nested)('R11-1 $parent 子待办接 $continuation 后改动，选中 $choice 拒写保时', ({ initial, edited, choice }) =>
				checkChanged(initial, edited, choice));
			it.each(nested)('R11-1 $parent 子待办接 $continuation 后未动，选中 $choice 写回并撤销', ({ initial, source, choice }) =>
				checkSelected(initial, initial, choice === 1, choice, source));

			it.each([' ## 后节', ' 后节\n ---'])('连续认领子项，保留内部空行，在缩进标题 %j 前停止', async (heading) => {
				const children = [' - [ ] 第一项', '续行', '', '   - 甲', '', ' - [ ] 第二项', '续行', '', '   - 乙'];
				const f = await setup(lead + raw + '\n' + children.join('\n') + '\n \t\n' + heading + '\n  - 其他');
				const timer = open(f)();
				expect((await get(timer).target?.snapshotAtStart)?.startChildLines).toEqual(children);
			});
		}

		const descriptions = ['  项目说明 <!-- 备注\n-->', '  项目说明 <!-- 备注\n续行\n-->', '  项目说明 %% 备注\n%%',
			'  项目说明 <!-- 备注\n  -->', '  项目说明\n续行', '  > 项目说明\n续行'];
		const pairs = (descriptions: string[]) => descriptions.flatMap((description) => ['  - ', '  - [ ] '].flatMap((marker) => [0, 1].map((choice) => {
			const block = (v: string) => raw + '\n' + description + '\n\n' + marker + v;
			const initial = lead + block('甲') + '\r\n\n' + block('乙');
			return { description, marker, choice, initial, swapped: lead + block('乙') + '\r\n\n' + block('甲'),
				edited: initial.replace(choice ? '乙' : '甲', '丙') };
		})));
		const continuations = pairs(descriptions);
		it.each(continuations)('R10-3 $description $marker 互换，选中 $choice 拒写保时', ({ initial, swapped, choice }) =>
			checkChanged(initial, swapped, choice));
		it.each(continuations)('R10-3 $description $marker 改动，选中 $choice 拒写保时', ({ initial, edited, choice }) =>
			checkChanged(initial, edited, choice));
		it.each(continuations)('R10-3 $description $marker 未动，选中 $choice 写回并撤销', ({ initial, choice }) =>
			checkSelected(initial, initial, choice === 1, choice));

		const quoted = pairs(['  > 项目说明 <!-- 备注\n-->', '  > 项目说明 <!-- 备注\n补充\n-->', '  > > 项目说明 <!-- 备注\n-->']);
		it.each(quoted)('R11-2 $description $marker 互换，选中 $choice 拒写保时', ({ initial, swapped, choice }) =>
			checkChanged(initial, swapped, choice));
		it.each(quoted)('R11-2 $description $marker 改动，选中 $choice 拒写保时', ({ initial, edited, choice }) =>
			checkChanged(initial, edited, choice));
		it.each(quoted)('R11-2 $description $marker 未动，选中 $choice 写回并撤销', ({ initial, choice }) =>
			checkSelected(initial, initial, choice === 1, choice));

		const primary = raw.replace('Review', 'Primary'), exampleRow = raw.replace('Review', 'Example');
		const comments = ['> ', '> > '].flatMap((quote) => ['', '续行\n'].map((lazy) => {
			const note = lead + primary + '\n  ' + quote + '说明 %% 备注\n' + lazy + '%%\n\n  - 甲\n\n' + raw + '\n\n%%\n' + exampleRow + '\n%%\n';
			return { quote, lazy, note };
		}));
		it.each(comments)('R11-3 $quote $lazy 索引和专注选项只列出正文', async ({ note }) => {
			const f = await setup(note);
			const tasks = f.index.tasksOn(date), schedules = f.index.schedulesOn(date);
			expect([...tasks, ...schedules].map((row) => row.raw)).toEqual([primary, raw]);
			expect([
				...tasks.filter((t) => isOpen(t.status)).map((task) => focusTitle(f.plugin, { kind: 'task', task })),
				...schedules.map((schedule) => focusTitle(f.plugin, { kind: 'schedule', schedule })),
			]).toEqual(kind === 'task' ? ['Primary', 'Review'] : ['Primary Atlas', 'Review Atlas']);
		});
		it.each(comments.flatMap((c) => [0, 1].map((choice) => ({ ...c, choice }))))(
			'R11-3 $quote $lazy 选中 $choice 保存和撤销均不动示例', ({ note, choice }) =>
				checkSelected(note, note, false, choice, choice ? raw : primary, choice ? title : title.replace('Review', 'Primary')));
		it.each(comments.flatMap((c) => ['开始前', '完成前'].map((when) => ({ ...c, when }))))(
			'R11-3 $quote $lazy $when原行变为注释示例，拒写保时', async ({ note, when }) => {
				// 旧菜单或启动快照确实指向同一行的 Example，写入时该位置已在注释内。
				const at = note.split(/\r?\n/).indexOf(exampleRow);
				const f = await setup(head + '\n'.repeat(at - head.split('\n').length + 1) + exampleRow + '\n');
				const begin = open(f);
				if (when === '开始前') f.contents.set(file, note);
				const timer = begin();
				const snapshot = await get(timer).target?.snapshotAtStart;
				if (when === '完成前') f.contents.set(file, note);
				await f.index.build();
				await expectConflict(f, timer);
				if (when === '开始前') expect(snapshot).toBeNull();
				else expect(snapshot?.startLineNo).toBe(at);
			});

		const lazyCode = ['> ', '> > '].flatMap((quote) => ['`', '``'].flatMap((ticks) =>
			['', '\n  ' + quote + '结束'].map((end) => ({ quote, ticks, end }))));
		it.each(lazyCode)('R12-1 $quote $ticks 顶格百分号后 $end 闭合，只列正文并保存撤销 Review', async ({ quote, ticks, end }) => {
			const note = lead + primary + '\n  ' + quote + '说明 ' + ticks + '示例\n%%' + end + ticks
				+ '\n\n  - 甲\n\n' + raw + '\n\n%%\n' + exampleRow + '\n%%\n';
			const f = await setup(note);
			expect([...f.index.tasksOn(date), ...f.index.schedulesOn(date)].map((r) => r.raw)).toEqual([primary, raw]);
			await checkSelected(note, note, false, 1);
		});

		function checkPair(name: string, prefix: string, block: (value: string) => string, source = raw, values = ['甲', '乙', '丙']) {
			const pair = (a: number, b: number) => prefix + block(values[a]!) + '\r\n\n' + block(values[b]!);
			const initial = pair(0, 1);
			it.each([0, 1])(name + ' 互换，选中 %i 拒写保时', (choice) => checkChanged(initial, pair(1, 0), choice));
			it.each([0, 1])(name + ' 改动，选中 %i 拒写保时', (choice) => checkChanged(initial, choice ? pair(0, 2) : pair(2, 1), choice));
			it.each([0, 1])(name + ' 未动，选中 %i 写回并撤销', (choice) => checkSelected(initial, initial, choice === 1, choice, source));
		}
		for (const quote of ['> ', '> > ']) for (const marker of ['  - ', '  - [ ] ']) {
			checkPair('R12-2 ' + quote + marker, lead, (v) => raw + '\n  ' + quote + '说明 `示例\n%% 备注 %%`\n\n' + marker + v);
		}
		for (const depth of [1, 2, 3]) for (const ticks of ['`', '``', '```']) for (const code of [ticks, '']) {
			const quote = '  ' + '> '.repeat(depth);
			const start = quote + '说明 ' + ticks + '示例\n';
			const description = start + quote + '<!-- ' + code + '备注' + code + ' -->\n' + start;
			const name = depth + ' 层引用，' + ticks.length + ' 枚反引号，注释内' + (code ? '有代码' : '无代码');
			it('R13-1 ' + name + '，只列正文，保存并撤销 Review', async () => {
				const note = lead + primary + '\n' + description + '%%' + ticks + '\n\n  - 甲\n\n' + raw + '\n\n%%\n' + exampleRow + '\n%%\n';
				const f = await setup(note);
				expect([...f.index.tasksOn(date), ...f.index.schedulesOn(date)].map((r) => r.raw)).toEqual([primary, raw]);
				await checkSelected(note, note, false, 1);
			});
			if (depth === ticks.length) for (const marker of ['  - ', '  - [ ] ']) {
				checkPair('R13-2 ' + name + marker, lead, (v) => raw + '\n' + description + '%% 备注 %%' + ticks + '\n\n' + marker + v);
			}
		}
		if (kind === 'task') {
			for (const parent of ['-', '2.', '2)']) for (const heading of [' ## 待办', ' ## 说明']) {
				const source = raw.replace('-', parent), pad = parent === '-' ? ' ' : '   ';
				checkPair('R12-3A ' + parent + heading, head, (v) => '说明\r\n' + source + '\n' + pad + '- [ ] 同名子任务\n'
					+ heading + '\n' + pad + '- [ ] ' + v, source);
			}
			it.each(['-', '2.', '2)'])('R12 子列表 %s 保护到最后一项，后节说明可改', async (marker) => {
				const children = [' ## 说明', ' - [ ] 甲', '  ## 分组', '  ' + marker + ' 乙'];
				const note = lead + raw + '\n' + children.join('\n') + '\n  其他';
				const f = await setup(note);
				// 与 #243 的列表内容列规则合并：只缩进一格的项与父项同级，不显示为子待办；专注核对仍覆盖到最后一项。
				expect(f.index.tasksOn(date)[0]!.subtasks).toBeUndefined();
				expect((await get(open(f)()).target?.snapshotAtStart)?.startChildLines).toEqual(children);
				await checkSelected(note, note.replace('其他', '改动'), false);
			});
			it.each([' ## 后节', ' 后节\n ---'])('R12 外部空行后 %j 的列表改动不拦截保存', async (heading) => {
				const note = lead + raw + '\n - [ ] 甲\n \t\n' + heading + '\n  - 其他';
				await checkSelected(note, note.replace('其他', '改动'), false);
			});
		}
		if (kind === 'series') {
			for (const heading of [' ## 分组', ' ### 说明']) for (const pad of [' ', '  ', '   ']) {
				checkPair('R12-3B ' + heading + ' 缩进' + pad.length, heading + '\n',
					(d) => raw + '\n' + heading + '\n' + pad + '- ❌ 2026-12-' + d, raw, ['19', '20', '21']);
			}
			it.each(['\t- ❌ 2026-12-19', ' - ❌ 2026-02-30', ' %% 备注 %%\n - ❌ 2026-12-19', ' - 普通列表'])(
				'R12 标题后未采纳的 %j 不属于重复日程', async (other) => {
					const note = raw + '\n ## 分组\n' + other;
					const f = await setup(note);
					expect(f.index.schedulesOn(tomorrow)).toHaveLength(1);
					expect((await get(open(f)()).target?.snapshotAtStart)?.startChildLines).toEqual([]);
					await checkSelected(note, note + '改动', false);
				});
			it('R12 重复规则保护到最后一个生效的跳过日，包括重复日期，末尾说明可改', async () => {
				const children = [' ## 分组', ' - ❌ 2026-12-19', ' ### 说明', '  - ❌ 2026-12-19'];
				const note = raw + '\n' + children.join('\n') + '\n  其他';
				const f = await setup(note);
				expect(f.index.schedulesOn(tomorrow)).toEqual([]);
				expect((await get(open(f)()).target?.snapshotAtStart)?.startChildLines).toEqual(children);
				await checkSelected(note, note.replace('其他', '改动'), false);
			});
		}

		const shifted = [['<textarea>', '</textarea>'], ['<script>', '</script>'], ['<details>', '</details>'], ['<x-box>', '</x-box>'],
			['~~~', '~~~'], ['<!--', '-->'], ['%%', '%%'], ['<code>', '</code>']].flatMap(([start, end]) =>
			['  - ', '  - [ ] '].flatMap((marker) => {
				const example = [start, '说明', raw, end].join('\r\n');
				const item = raw + '\n  项目说明\n续行A\r\n续行B\n\n' + marker + '甲';
				const above = head + example + '\n\n' + item, below = head + item + '\r\n\n' + example;
				return [{ start, marker, initial: above, current: '前文\n另行\n\n' + above, last: true },
					{ start, marker, initial: '前文\n'.repeat(9) + below, current: below, last: false }];
			}));
		it.each(shifted)('R10-1 $start 旧示例平移到原行号 $marker 选末条 $last', async ({ initial, current, last }) => {
			const old = last ? initial.lastIndexOf(raw) : initial.indexOf(raw);
			const at = initial.slice(0, old).split('\n').length - 1;
			expect(current.split(/\r?\n/)[at]).toBe(raw);
			await checkSelected(initial, current, last);
		});

		const lazy = raw + '\n  项目说明\n续行\n\n';
		const lazyPairs = ['  - ', '  - [ ] '].flatMap((marker) => [0, 1].map((choice) => {
			const block = (name: string) => lazy + marker + name;
			const initial = lead + block('甲') + '\r\n\n' + block('乙');
			const swapped = lead + block('乙') + '\r\n\n' + block('甲');
			return { marker, choice, initial, swapped };
		}));
		it.each(lazyPairs)('R9-1 懒续行后 $marker 子项互换，选中 $choice 拒写并暂停 25 分钟', async ({ initial, swapped, choice, marker }) => {
			const f = await setup(initial);
			const timer = open(f, choice)();
			const snapshot = await get(timer).target?.snapshotAtStart;
			f.contents.set(file, swapped);
			await f.index.build();
			await expectConflict(f, timer);
			const first = lead.split('\n').length - 1, at = first + choice * 6;
			expect(snapshot).toMatchObject({
				startLineNo: at, startCandidates: [at], startValidLines: [first, first + 6],
				startChildLines: ['  项目说明', '续行', '', marker + (choice ? '乙' : '甲')],
			});
		});
		it.each(lazyPairs)('R9-1 懒续行后 $marker 子项未动，只写选中 $choice 并逐字撤销', async ({ initial, choice }) => {
			await checkSelected(initial, initial, choice === 1, choice);
		});

		const lazyItem = lazy + '  - 甲';
		it.each([
			['续行', '改过的续行'], ['续行', '新行\n续行'], ['  - 甲', '  - 乙'], ['\n\n', '\n \n'],
		])('R9-1 唯一目标的内部从 %j 改成 %j，拒写并保留计时', async (from, to) => {
			const f = await setup(lead + lazyItem);
			const timer = open(f)();
			f.contents.set(file, lead + lazyItem.replace(from, to));
			await f.index.build();
			await expectConflict(f, timer);
		});

		const examples = [['~~~', '~~~'], ['<!--', '-->'], ['%%', '%%'], ['<pre>', '</pre>'], ['<div>', '</div>'],
			['<code>', '</code>'], ['<style>', '</style>'], ['<?xml', '?>'], ['<![CDATA[', ']]>'], ['<!DOCTYPE', '>']];
		it.each(examples.flatMap(([start, end]) => {
			const example = [start, raw, end].join('\r\n');
			const above = head + example + '\n\n' + lazyItem;
			const below = head + lazyItem + '\r\n\n' + example;
			return [
				{ start, direction: '下移', initial: above, current: '前文\n另行\n\n' + above, last: true },
				{ start, direction: '上移', initial: '前文\n'.repeat(7) + below, current: below, last: false },
			];
		}))('R9-1 $start 旧示例 $direction 到旧行号，保留懒续行与子项并撤销', async ({ initial, current, last }) => {
			await checkSelected(initial, current, last);
		});

		const gapA = raw + '\n\n  - [ ] 甲', gapB = raw + '\n\n  - [ ] 乙';
		const pair = (first: string, second: string) => lead + first + '\r\n尾行\n' + second;
		const separated = pair(gapA, gapB);
		const headed = (x: string, y: string) => pair('### ' + x + '\n' + raw, '### ' + y + '\n' + raw);
		it.each([
			['紧邻子项交换甲', two, pair(b, a), 0],
			['紧邻子项交换乙', two, pair(b, a), 1],
			['紧邻子项删除甲', two, lead + b, 0],
			['紧邻子项删除乙', two, one, 1],
			['跨空行交换甲', separated, pair(gapB, gapA), 0],
			['跨空行交换乙', separated, pair(gapB, gapA), 1],
			['跨空行删除甲', separated, lead + gapB, 0],
			['交换三级标题', headed('甲', '乙'), headed('乙', '甲'), 0],
			['普通列表和同文副本', lead + raw, lead + '- Edited\n' + raw, 0],
			['普通列表和同文子块副本', lead + a, lead + '- Edited\n  - [ ] 甲\n' + a, 0],
			['围栏包甲另加乙', one, wrap('~~~md', '~~~') + '\n\n' + b, 0],
			['HTML 注释包甲另加乙', one, wrap('<!--', '-->') + '\n\n' + b, 0],
			['%% 包甲另加乙', one, wrap('%%', '%%') + '\n\n' + b, 0],
			['改名另加乙', one, edited + '\n\n' + b, 0],
			['pre 包甲另加乙', one, wrap('<pre>', '</pre>') + '\n\n' + b, 0],
			...htmlExamples.map(([start, end]) => [start, one, wrap(start, end), 0] as const),
		] as const)('R8-3 %s 时拒绝写回并保留 25 分钟', async (_, initial, current, choice) => {
			const f = await setup(initial);
			const timer = open(f, choice)();
			f.contents.set(file, current);
			await f.index.build();
			await expectConflict(f, timer);
		});

		const sample = '~~~md\n' + raw + '\n~~~';
		const above = head + sample + '\n' + a, below = head + a + '\n' + sample;
		it.each([
			['普通平移', one, '前文\n' + one, false, 0],
			['已有示例平移一行', above, '前文\n' + above, true, 0],
			['已有示例向下移到旧行号', above, '前文\n另行\n' + above, true, 0],
			['已有示例向上移到旧行号', '前文\n另行\n第三行\n' + below, below, false, 0],
			['同文甲未动', two, two, false, 0],
			['同文乙未动', two, two, true, 1],
		] as const)('R8-4 %s 时只写选中正文并逐字撤销', async (_, initial, current, last, choice) => {
			await checkSelected(initial, current, last, choice);
		});

		it.each([
			['上方插入说明', lead + '补充\n' + a + '\r\n尾行'],
			['下方插入说明', lead + a + '\n补充\r\n尾行'],
			['上下各插入一行', lead + '前文\n' + a + '\n后文\r\n尾行'],
			['锚点外新增普通列表行', head + '- Other\n' + one.slice(head.length)],
		])('%s 时跟随选中块', async (_, current) => {
			await checkSelected(one, current, false);
		});

		it.each(['# 甲\n', '甲\n===\n', '### 甲\n#### 同名\n', '#### 甲\n', '##### 甲\n', '###### 甲\n'])(
			'完整标题路径 %j 有变化时拒写', async (heading) => {
				const initial = heading.startsWith('# ') || heading.includes('===') ? heading + one : lead + heading + a;
				const f = await setup(initial);
				const timer = open(f)();
				f.contents.set(file, initial.replace('甲', '乙'));
				await f.index.build();
				await expectConflict(f, timer);
			});
		it('多个空行后的 Tab 子项变化时拒写，原样恢复后可保留尾随空行', async () => {
			const initial = lead + raw + '\n\n \r\n\t- [ ] 甲';
			const f = await setup(initial);
			const timer = open(f)();
			f.contents.set(file, initial.replace('甲', '乙'));
			await expectConflict(f, timer);
			f.contents.set(file, initial + '\r\n\n');
			await timer.finish();
			expect(get(timer).status).toBe('idle');
			await undo();
			expect(f.contents.get(file)).toBe(initial + '\r\n\n');
		});
		it('同文示例数未增加但原项被包入围栏，不能改写另一侧的新副本', async () => {
			const f = await setup(above);
			const timer = open(f)();
			f.contents.set(file, below);
			await f.index.build();
			await expectConflict(f, timer);
		});

		it.each([
			['同文无子行，甲改名，乙顶替甲', lead + raw + '\n' + raw, lead + raw + '\n' + raw.replace('Review', 'Edited')],
			['同文同子行，甲删除，乙顶替甲', lead + a + '\n' + a, lead + a],
			['原处改名，另加完全相同的块', one, edited + '\n' + a],
			['原处改名，前面新增完全相同的块', one, head + a + '\n' + edited.slice(head.length)],
			['旧行移入注释，外部复制整个块', one, wrap('<!--', '-->') + '\n' + a],
			['原处更改子行', one, one.replace('甲', '乙')],
			['原处增加子行', one, one.replace('甲', '甲\n    - [ ] 新增')],
			['原处删除子行', one, one.replace('\n  - [ ] 甲', '')],
			['原处改名且无子行，后面增同文', lead + raw, lead + raw.replace('Review', 'Edited') + '\n' + raw],
		])('索引直接启动后%s，索引重建也不改变起始快照', async (_, initial, current) => {
			const f = await setup(initial);
			const timer = new FocusTimer((record) => f.actions.recordFocus(record), vi.fn());
			timer.start(kind === 'task' ? { kind: 'task', task: f.index.tasksOn(date)[0]! } : { kind: 'schedule', schedule: f.event() });
			f.contents.set(file, current);
			await f.index.build();
			await expectConflict(f, timer);
		});

		it.each([0, 1])('完全相同的两块保留原位，更新所选的第 %i 个位置', async (choice) => {
			const initial = lead + a + '\r\n' + a;
			const f = await setup(initial);
			const timer = open(f, choice)();
			const before = new Map(f.contents);
			clock('10:30:00');
			await timer.finish();
			expect(get(timer).status).toBe('idle');
			const after = f.contents.get(file)!.split('说明\r\n')[1]!;
			expect(after.split(a)).toHaveLength(2);
			expect(after.startsWith(a)).toBe(choice === 1);
			await undo();
			expect(f.contents).toEqual(before);
		});

		it('在未改动的说明前插入无关条目，仍跟随完整的原块', async () => {
			const f = await setup(one);
			const timer = open(f)();
			const added = raw.replace('Review', 'Other');
			const current = head + added + '\n' + one.slice(head.length);
			f.contents.set(file, current);
			clock('10:30:00');
			await timer.finish();
			expect(get(timer).status).toBe('idle');
			expect(f.contents.get(file)).toContain(added + '\n说明\r\n' + raw + (kind === 'series' ? '\r\n\t- ❌ ' : ' '));
			await undo();
			expect(f.contents.get(file)).toBe(current);
		});
	});

	it('原位移入另一个有效二级标题的正文，拒绝关联待办', async () => {
		const f = await fixture(header + task);
		const timer = start(f, 'task');
		f.contents.set(path, header.replace('待办', '其他') + task);
		await expectConflict(f, timer);
	});

	it('启动读取失败，不借用过期索引猜测原行', async () => {
		const f = await fixture('## 日程\n' + line);
		vi.spyOn(f.app.vault, 'cachedRead').mockRejectedValueOnce(new Error('unavailable'));
		await expectConflict(f, start(f));
	});

	it.each([example, '<!--\n' + task + '\n-->\n', '%%\n' + task + '\n%%\n', ''])(
		'R6-1 带钟点待办改名后拒写，不借用同文示例 %j', async (tail) => {
			const before = header + task + '\n' + tail;
			const f = await fixture(before, { [project]: meta });
			const timer = start(f, 'task');
			f.contents.set(path, before.replace('Review', 'Edited'));
			await f.index.build();
			await expectConflict(f, timer);
			await f.index.build();
			expect(f.index.schedulesOn(date)).toHaveLength(0);
			expect(f.index.tasksOn(date)).toMatchObject([{ raw: task.replace('Review', 'Edited') }]);
			checkMinutes(f, 90, 1);
		});

	it('R6-1 待办原行号未变但被围栏包住，索引未刷新也拒写', async () => {
		const f = await fixture(header + '说明\n' + task + '\n', { [project]: meta });
		const timer = start(f, 'task');
		f.contents.set(path, header + example);
		await expectConflict(f, timer);
		await f.index.build();
		expect(f.index.tasksOn(date)).toHaveLength(0);
		expect(f.index.schedulesOn(date)).toHaveLength(0);
	});

	async function checkTaskWrite(tail: string, minutes: number, count = 1) {
		const before = header + task + '\n' + tail;
		const f = await fixture(before, { [project]: meta });
		const timer = start(f, 'task');
		clock('10:30:00');
		await timer.finish();
		await f.index.build();
		expect(get(timer).status).toBe('idle');
		expect(f.index.schedulesOn(date)).toMatchObject([{ title, start: '10:05', end: '10:30' }]);
		const id = focusId(f.event().raw);
		expect(id).toBeTruthy();
		const eol = before.includes('\r\n') ? '\r\n' : '\n';
		const marked = task.replace(' ^t1', ' <!-- lexdays-focus:' + id + ' --> ^t1');
		expect(f.contents.get(path)).toBe(before.replace(task, marked).replace('## 待办', f.event().raw + eol + eol + '## 待办'));
		checkMinutes(f, minutes, count);
		await undo();
		expect(f.contents.get(path)).toBe(before);
	}
	it.each([example, '正文\r\n不动\n'])('R6-1 只关联真待办，原样保留后文 %j', (tail) => checkTaskWrite(tail, 25));

	it.each(['schedule', 'task', 'series'] as const)('R6-2 启动时两条相同 %s，第一条改名后不写第二条', async (kind) => {
		const rules = '日记/重复日程.md';
		const rule = '- 10:00 - 11:30 ' + title + ' 🔁 every day 📅 ' + date + '\n';
		const note = kind === 'task' ? header + task + '\n' + task : '## 日程\n' + line + '\n' + line;
		const f = kind === 'series' ? await fixture(header, { [rules]: rule + rule }) : await fixture(note);
		const timer = start(f, kind === 'task' ? 'task' : 'schedule');
		const file = kind === 'series' ? rules : path;
		f.contents.set(file, f.contents.get(file)!.replace('Review', 'Edited'));
		await f.index.build();
		await expectConflict(f, timer);
	});
	it.each([false, true])('R6-2 单条日程挪行或两条同文日程未动（同文 %s）仍更新所选行', async (duplicate) => {
		const note = '## 日程\n' + line + '\n' + (duplicate ? line + '\n' : '');
		const f = await fixture(note);
		const timer = start(f);
		const current = duplicate ? note : '说明\n' + note;
		f.contents.set(path, current);
		await f.index.build();
		clock('10:30:00');
		await timer.finish();
		expect(get(timer).status).toBe('idle');
		expect(f.contents.get(path)).toBe(current.replace(line, line + ' (实 10:05-10:30)'));
		await undo();
		expect(f.contents.get(path)).toBe(current);
	});
	it('R6-2 两条同文待办未动只改第一条', () => checkTaskWrite(task + '\n', 115, 2));

	it('打开菜单后新增同文行但未刷新索引，按点击开始时的正文判断，原位恢复后可重试', async () => {
		const note = '## 日程\n' + line + '\n';
		const f = await fixture(note);
		const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
		Object.assign(f.plugin, { focus: timer });
		scheduleMenu(f.plugin, f.event(), { x: 0, y: 0 });
		f.contents.set(path, note + line);
		Menu.latest.items.find((i) => i.title === '开始专注')!.click!();
		f.contents.set(path, note.replace('Review', 'Edited') + line);
		await expectConflict(f, timer);
		f.contents.set(path, note + line);
		await timer.finish();
		expect(get(timer).status).toBe('idle');
		expect(f.contents.get(path)).toBe(note.replace(line, line + ' (实 10:05-10:30)') + line);
		await undo();
		expect(f.contents.get(path)).toBe(note + line);
	});

	it.each([true, false])('同文规则有一条跳过当天，仍按两条原文拒绝挪行（菜单 %s）', async (menu) => {
		const rules = '日记/重复日程.md';
		const rule = '- 10:00 - 11:30 ' + title + ' 🔁 every day 📅 ' + date + '\n';
		const f = await fixture(header, { [rules]: rule + rule + '\t- ❌ ' + date + '\n' });
		expect(f.index.schedulesOn(date)).toHaveLength(1);
		const timer = menu ? start(f) : new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
		if (!menu) timer.start({ kind: 'schedule', schedule: f.event() });
		f.contents.set(rules, rule.replace('Review', 'Edited') + rule);
		await f.index.build();
		await expectConflict(f, timer);
	});

	it('唯一待办挪行时跳过同文示例，保留前后混合换行和无换行的文件末尾', async () => {
		const prefix = '## 待办\r\n' + example + '说明\n';
		const f = await fixture(prefix + task);
		const timer = start(f, 'task');
		const current = '## 日程\n\n' + prefix + task;
		f.contents.set(path, current);
		clock('10:30:00');
		await timer.finish();
		expect(get(timer).status).toBe('idle');
		const id = focusId(f.event().raw);
		expect(id).toBeTruthy();
		expect(f.contents.get(path)).toBe('## 日程\n\n' + f.event().raw + '\r\n\r\n' + prefix + task.replace(' ^t1', ' <!-- lexdays-focus:' + id + ' --> ^t1'));
		await undo();
		expect(f.contents.get(path)).toBe(current);
	});

	it.each(['## 资料', '<!--', '%%'])('计时中将同一行待办放入 %s 后拒绝在原位加标记', async (opening) => {
		const f = await fixture(header + '说明\n' + task);
		f.plugin.settings.skipHeadings = ['## 资料'];
		const timer = start(f, 'task');
		f.contents.set(path, header + opening + '\n' + task + (opening === '<!--' ? '\n-->' : opening === '%%' ? '\n%%' : ''));
		await expectConflict(f, timer);
	});

	it.each(['10:00-11:30', '10:00'])('带钟点的待办 %s 在重建索引后也只计专注，撤销恢复原行', async (time) => {
		const before = '## 待办\r\n- [ ] ' + time + ' ' + title + ' 📅 ' + date + ' <!-- keep --> ^t1\r\n';
		const f = await fixture(before, { [project]: meta }, '## 工作记录');
		const write = (i: number) => f.actions.recordFocus({ date, title, ranges: [ranges[i]!],
			target: { kind: 'task', task: f.index.tasksOn(date)[0]! } });
		expect(await write(0)).toBe(true);
		const once = f.contents.get(path)!;
		expect(once).toContain('<!-- keep --> ^t1\r\n');
		await f.index.build();
		checkMinutes(f, 25, 1);
		expect(await write(1)).toBe(true);
		expect(f.contents.get(path)!.match(/lexdays-focus:/g)).toHaveLength(3);
		checkMinutes(f, 50, 2);
		await undo();
		expect(f.contents.get(path)).toBe(once);
		checkMinutes(f, 25, 1);
		const fresh = await fixture(before, { [project]: meta });
		await fresh.actions.recordFocus({ date, title, ranges, target: { kind: 'task', task: fresh.index.tasksOn(date)[0]! } });
		await undo();
		expect(fresh.contents.get(path)).toBe(before);
		expect(fresh.index.tasksOn(date)[0]!.focusRecorded).toBeUndefined();
	});

	it.each(['task', 'schedule'] as const)('从首次专注后改走 %s 菜单，重建后仍有两段，撤销只退第二段', async (entry) => {
		const f = await fixture('## 待办\n- [ ] 10:00-11:30 ' + title + ' 📅 ' + date + ' ^t1', { [project]: meta });
		const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
		Object.assign(f.plugin, { focus: timer });
		const focus = async (kind: 'task' | 'schedule', time: typeof ranges[number]) => {
			clock(time.start);
			if (kind === 'task') taskMenu(f.plugin, f.index.tasksOn(date)[0]!, { x: 0, y: 0 });
			else scheduleMenu(f.plugin, f.event(), { x: 0, y: 0 });
			Menu.latest.items.find((i) => i.title === '开始专注')!.click!();
			clock(time.end);
			await timer.finish();
			await f.index.build();
		};
		await focus('task', ranges[0]!);
		const once = f.contents.get(path);
		checkMinutes(f, 25, 1);
		await focus(entry, ranges[1]!);
		checkMinutes(f, 50, entry === 'schedule' ? 1 : 2);
		if (entry === 'schedule') expect(f.event().raw).toContain('(实 10:05-10:30, 10:40-11:05)');
		await undo();
		await f.index.build();
		expect(f.contents.get(path)).toBe(once);
		checkMinutes(f, 25, 1);
	});

	it.each(['自由专注', '无钟点待办'])('%s 生成的单段记录可继续追加实测', async (kind) => {
		const f = await fixture('## 待办\n- [ ] ' + title, { [project]: meta });
		await f.actions.recordFocus({ date, title, ranges: [ranges[0]!],
			target: kind === '自由专注' ? null : { kind: 'task', task: f.index.tasksOn(date)[0]! } });
		await f.index.build();
		await f.actions.recordFocus({ date, title, ranges: [ranges[1]!], target: { kind: 'schedule', schedule: f.event() } });
		expect(f.event().actualRanges).toEqual(ranges);
		checkMinutes(f, 50, 1);
	});

	it('完全相同的两条待办只有选中项扣除计划，重复续期不复制关联，删除记录恢复计划', async () => {
		const task = '- [ ] 10:00-11:30 ' + title + ' 🔁 every day 📅 ' + date;
		const f = await fixture('## 待办\n' + task + '\n' + task, { [project]: meta });
		await f.actions.recordFocus({ date, target: { kind: 'task', task: f.index.tasksOn(date)[1]! }, title, ranges: [ranges[0]!] });
		checkMinutes(f, 115, 2);
		const tasks = f.index.tasksOn(date);
		expect(tasks[0]!.raw).toBe(task);
		expect(tasks[1]!.focusRecorded).toBe(true);
		expect(focusId(nextInstanceLine(tasks[1]!.raw, tomorrow)!)).toBeUndefined();
		await f.actions.deleteSchedule(f.event(), path);
		checkMinutes(f, 180, 2);
	});

	it('跨午夜两篇已有日记只提示一次，计算总分钟并逐字撤销', async () => {
		const before = '## 日程\r\n' + line + '\r\n', after = '## 日程\n\n## 待办\n- [ ] Other\n';
		const f = await fixture(before, { [nextPath]: after, [project]: meta });
		const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
		clock('23:50:00'); timer.start({ kind: 'schedule', schedule: f.event() }, 'Review');
		vi.setSystemTime(new Date(tomorrow + 'T00:15:00')); await timer.finish();
		expect(f.contents.get(path)).toContain('(实 23:50-24:00)');
		expect(f.contents.get(nextPath)).toContain('- 00:00 - 00:15 ' + title);
		expect(scheduleMinutes(f.event())).toBe(10);
		expect(scheduleMinutes(f.index.schedulesOn(tomorrow)[0]!)).toBe(15);
		expect(projectDetail(f.plugin, project, tomorrow)!.schedules.minutes).toBe(25);
		expect(yearModel(f.plugin, tomorrow).figures.minutes).toBe(25);
		expect(weekModel(f.plugin, date).share[0]!.minutes).toBe(25);
		expect(showToast).toHaveBeenCalledTimes(1);
		await undo();
		expect(f.contents.get(path)).toBe(before);
		expect(f.contents.get(nextPath)).toBe(after);
	});

	it('暂停跨午夜且次日再暂停，关联待办与新日记可一次撤销', async () => {
		const before = '## 待办\n- [ ] 10:00 ' + title;
		const f = await fixture(before, { [project]: meta });
		const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
		clock('23:50:00'); timer.start({ kind: 'task', task: f.index.tasksOn(date)[0]! }, 'Review');
		clock('23:55:00'); timer.toggle();
		for (const time of ['00:05', '00:15', '00:20']) {
			vi.setSystemTime(new Date(tomorrow + 'T' + time)); timer.toggle();
		}
		vi.setSystemTime(new Date(tomorrow + 'T00:30')); await timer.finish();
		expect(scheduleMinutes(f.event())).toBe(5);
		expect(f.index.schedulesOn(tomorrow)[0]!.actualRanges).toEqual([{ start: '00:05', end: '00:15' }, { start: '00:20', end: '00:30' }]);
		expect(projectDetail(f.plugin, project, tomorrow)!.schedules.minutes).toBe(25);
		await undo();
		expect(f.contents.get(path)).toBe(before);
		expect(f.contents.has(nextPath)).toBe(false);
	});

	it('次日写入失败时回滚第一天，原计时可重试', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const before = '## 日程\n' + line;
		const f = await fixture(before);
		vi.spyOn(f.rawApp.vault, 'create').mockRejectedValueOnce(new Error('test'));
		const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
		clock('23:50:00'); timer.start({ kind: 'schedule', schedule: f.event() }, 'Review');
		vi.setSystemTime(new Date(tomorrow + 'T00:15')); await timer.finish();
		expect(f.contents.get(path)).toBe(before);
		expect(get(timer).status).toBe('paused');
		await timer.finish();
		expect(f.contents.get(nextPath)).toContain('00:00 - 00:15');
		await undo();
		expect(f.contents.get(path)).toBe(before);
		expect(f.contents.has(nextPath)).toBe(false);
	});

	const checkTwoDays = (f: Awaited<ReturnType<typeof fixture>>, firstDay: number, secondDay: number) => {
		vi.setSystemTime(new Date(tomorrow + 'T12:00'));
		const detail = projectDetail(f.plugin, project, tomorrow)!;
		const total = firstDay + secondDay;
		expect(detail.schedules.minutes).toBe(total);
		const activity = detail.heatmap.flat().filter((d) => d.date === date || d.date === tomorrow);
		expect(activity.map((d) => d.minutes)).toEqual([firstDay, secondDay]);
		expect(detail.trend.weekly.at(-1)!.hours).toBeCloseTo(total / 60);
		expect(weekModel(f.plugin, date).share[0]!.minutes).toBe(total);
		expect(yearModel(f.plugin, tomorrow).figures.minutes).toBe(total);
	};

	it.each(['2026-12-17', tomorrow])('异日日程只在实际日 %s 计时，原计划关联可撤销', async (day) => {
		const before = '## 日程\r\n' + line + ' <!-- keep --> ^id\r\n';
		const f = await fixture(before, { [project]: meta });
		vi.setSystemTime(new Date(day + 'T10:05'));
		const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
		Object.assign(f.plugin, { focus: timer });
		scheduleMenu(f.plugin, f.event(), { x: 0, y: 0 });
		Menu.latest.items[0]!.click!();
		vi.setSystemTime(new Date(day + 'T10:30')); await timer.finish();
		await f.index.build();
		if (day === tomorrow) checkTwoDays(f, 0, 25);
		else {
			expect(projectDetail(f.plugin, project, date)!.schedules.minutes).toBe(25);
			expect(weekModel(f.plugin, date).share[0]!.minutes).toBe(25);
		}
		const id = focusId(f.event().raw);
		expect(id).toBeTruthy();
		expect(f.event().raw.endsWith(' <!-- keep --> ^id')).toBe(true);
		expect(f.index.schedulesOn(day)).toMatchObject([{ title, start: '10:05', end: '10:30' }]);
		expect(focusId(f.index.schedulesOn(day)[0]!.raw)).toBe(id);
		await undo();
		await f.index.build();
		expect(f.contents.get(path)).toBe(before);
		expect(f.index.schedulesOn(day)).toHaveLength(0);
		checkTwoDays(f, 90, 0);
	});

	it('同名日程独立，异日追加可从计划或派生行继续，删完实测恢复计划', async () => {
		const f = await fixture('## 日程\n' + line + '\n' + line, { [project]: meta });
		const record = (which: string, i: number) => f.actions.recordFocus({ date: tomorrow, title, ranges: [ranges[i]!],
			target: { kind: 'schedule', schedule: f.index.schedulesOn(which)[0]! } });
		await record(date, 0);
		expect(f.index.schedulesOn(date)[1]!.raw).toBe(line);
		checkTwoDays(f, 90, 25);
		await record(tomorrow, 1);
		await f.index.build();
		checkTwoDays(f, 90, 50);
		await undo();
		await record(date, 1);
		await f.index.build();
		checkTwoDays(f, 90, 50);
		for (const count of [25, 0]) {
			await f.actions.deleteSchedule(f.index.schedulesOn(tomorrow)[0]!, nextPath);
			checkTwoDays(f, count ? 90 : 180, count);
		}
		await f.actions.recordFocus({ date, title, ranges: [ranges[0]!], target: { kind: 'schedule', schedule: f.event() } });
		checkTwoDays(f, 115, 0);
	});

	it.each([true, false])('同一日程在两天分别实做，保留原日实测且不计计划，异日先记 %s', async (otherFirst) => {
		const f = await fixture('## 日程\n' + line + ' ^eve', { [project]: meta });
		for (const day of otherFirst ? [tomorrow, date] : [date, tomorrow]) {
			expect(await f.actions.recordFocus({ date: day, title, ranges: [ranges[0]!], target: { kind: 'schedule', schedule: f.event() } })).toBe(true);
		}
		await f.index.build();
		expect(f.event().actualRanges).toEqual([ranges[0]]);
		checkTwoDays(f, 25, 25);
		await undo();
		checkTwoDays(f, otherFirst ? 0 : 25, otherFirst ? 25 : 0);
	});

	it('异日写回拒绝已变化的原行，实测日创建失败也不留关联', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const before = '## 日程\r\n' + line + ' <!-- keep --> ^eve\r\n';
		const f = await fixture(before, { [project]: meta });
		const write = () => f.actions.recordFocus({ date: tomorrow, title, ranges, target: { kind: 'schedule', schedule: f.event() } });
		vi.spyOn(f.rawApp.vault, 'create').mockRejectedValueOnce(new Error('test'));
		expect(await write()).toBe(false);
		expect(f.contents.get(path)).toBe(before);
		expect(f.contents.has(nextPath)).toBe(false);
		checkTwoDays(f, 90, 0);
		f.contents.set(path, before.replace('Review', 'Edited'));
		expect(await write()).toBe(false);
		expect(f.contents.get(path)).toBe(before.replace('Review', 'Edited'));
		expect(f.contents.has(nextPath)).toBe(false);
	});

	it('三个入口实写 1、2、3 分钟的单段日程，绘制所需的最小高度不改变分钟数', async () => {
		const f = await fixture('## 日程\n' + line, { [nextPath]: '## 待办\n- [ ] 09:00-10:00 ' + title });
		const timer = new FocusTimer((r) => f.actions.recordFocus(r), vi.fn());
		const sessions = [
			['07:05', '07:06', null],
			['07:15', '07:17', { kind: 'task', task: f.index.tasksOn(tomorrow)[0]! }],
			['07:25', '07:28', { kind: 'schedule', schedule: f.event() }],
		] as const;
		for (const [start, end, target] of sessions) {
			vi.setSystemTime(new Date(tomorrow + 'T' + start));
			expect(timer.start(target, '自由专注')).toBe(true);
			vi.setSystemTime(new Date(tomorrow + 'T' + end));
			await timer.finish();
		}
		await f.index.build();
		const recorded = f.index.schedulesOn(tomorrow);
		expect(recorded.map(scheduleMinutes)).toEqual([1, 2, 3]);
		expect(recorded.map((s) => s.start)).toEqual(['07:05', '07:15', '07:25']);
		expect(recorded.every((s) => !s.actualRanges && focusId(s.raw))).toBe(true);
	});

	it('重复日程异日专注只替代指定一期，撤销恢复规则和原日记', async () => {
		const rule = '日记/重复日程.md', text = line.replace('10:00-11:30', '10:00 - 11:30') + ' 🔁 every day until ' + tomorrow + ' 📅 ' + date;
		const f = await fixture('', { [rule]: text, [project]: meta });
		await f.actions.recordFocus({ date: tomorrow, title, ranges: [ranges[0]!], target: { kind: 'schedule', schedule: f.event() } });
		await f.index.build();
		checkTwoDays(f, 0, 115);
		expect(f.index.schedulesOn(tomorrow)).toHaveLength(2);
		expect(f.index.schedulesOn(tomorrow)[0]!.series?.date).toBe(tomorrow);
		await undo();
		await f.index.build();
		expect(f.contents.get(rule)).toBe(text);
		expect(f.contents.get(path)).toBe('');
		checkTwoDays(f, 90, 90);
	});

	it.each([' ^event-42', ' <!-- keep #ignore [[Hidden]] -->', ' <!-- one --> <!-- two --> ^event-42'])('多次专注与编辑后仍保留行尾 %s', async (suffix) => {
		const f = await fixture('## 日程\n' + line + suffix, { [project]: meta });
		for (const r of ranges) await f.actions.recordFocus({ date, title, ranges: [r], target: { kind: 'schedule', schedule: f.event() } });
		expect(f.event().title).toBe(title);
		expect(f.event().links).toEqual(['Atlas']);
		await f.actions.editSchedule(f.event(), path, { title: 'New [[Atlas]]' });
		await f.actions.setScheduleProject(f.event(), path, null, (n) => n === 'Atlas');
		await f.actions.setCategory({ kind: 'schedule', schedule: f.event(), path }, '工作');
		await f.actions.setScheduleRange(f.event(), path, '11:00', '12:00');
		expect(f.event().raw).toBe('- 11:00 - 12:00 New #工作 (实 10:05-10:30, 10:40-11:05)' + suffix);
		expect(f.event().actualRanges).toEqual(ranges);
		expect(movedSchedule(f.event(), tomorrow, '12:00').line.endsWith(suffix)).toBe(true);
	});

	it('修复旧版块引用位置，保留日历行内日期和注释', async () => {
		expect(withActual(line + ' ^event-42 <!-- keep -->', ranges)).toBe(withActual(line, ranges) + ' <!-- keep --> ^event-42');
		const mixed = line + ' <!-- before --> ^event-42 (实 10:05-10:30) <!-- after -->';
		expect(withActual(mixed, [ranges[1]!])).toBe(withActual(line, ranges) + ' <!-- before --> <!-- after --> ^event-42');
		const raw = '- Review [date:: 2026-12-19] [startTime:: 10:00] [endTime:: 11:30] <!-- keep --> ^event-42 (实 10:05-10:30)';
		const f = await fixture('## 日程\n' + raw);
		const event = () => f.index.schedulesOn(tomorrow)[0]!;
		await f.actions.recordFocus({ date: tomorrow, title, ranges: [ranges[1]!], target: { kind: 'schedule', schedule: event() } });
		await f.actions.editSchedule(event(), path, { title: 'Revised' });
		expect(event().title).toBe('Revised');
		expect(event().raw.endsWith('<!-- keep --> ^event-42')).toBe(true);
		expect(event().actualRanges).toEqual(ranges);
		expect(f.index.schedulesOn(date)).toHaveLength(0);
	});

	it('同一日程乱序、重复与交叠只按并集计，相接两段仍分开显示', async () => {
		const overlapping = [{ start: '10:20', end: '10:45' }, ranges[0]!, ranges[0]!, { start: '10:45', end: '10:50' }];
		const f = await fixture('## 日程\n' + withActual(line, overlapping), { [project]: meta });
		expect(actualUnion(overlapping)).toEqual([{ start: '10:05', end: '10:45' }, overlapping[3]]);
		checkMinutes(f, 45, 1);
		expect(f.event().actualRanges).toEqual(overlapping);
	});

	it.each([false, true])('累计 61 秒同样只记一分钟，暂停 %s', async (pause) => {
		const { timer, save } = timerFixture();
		clock('10:00:59'); timer.start(null);
		if (pause) { clock('10:01:30'); timer.toggle(); clock('10:05:00'); timer.toggle(); clock('10:05:30'); }
		else clock('10:02:00');
		await timer.finish();
		expect(save.mock.calls[0]![0].ranges).toEqual([{ start: '10:00', end: '10:01' }]);
	});

	it('自由专注随语言刷新读数、到点提醒和写入标题，手写标题原样保留', { timeout: 20_000 }, async () => {
		vi.stubGlobal('$state', Object.assign(<T>(v: T) => v, { raw: <T>(v: T) => v }));
		const Plugin = (await import('../src/main')).default;
		const f = await fixture();
		const p = Object.assign(new Plugin(f.app, {} as never), { settings: f.plugin.settings, index: f.index, actions: f.actions, projects: f.plugin.projects });
		Notice.messages.length = 0;
		startFocus(p, null);
		expect(get(p.focus).title).toBe('');
		expect(focusDisplayTitle(get(p.focus).title)).toBe('自由专注');
		setLang('en');
		expect(focusDisplayTitle(get(p.focus).title)).toBe('Focus without a task');
		for (const placement of ['top', 'strip'] as const) {
			const html = render(FocusBar, { props: { plugin: p, tick: 1, placement } }).body;
			expect(html).toContain('title="Focus without a task"');
			expect(html).not.toContain('自由专注');
			if (placement === 'top') expect(html).toContain('aria-label="Focus without a task · 25:00"');
		}
		clock('10:30:00'); await p.focus.finish();
		expect(Notice.messages).toEqual(['Focus complete: Focus without a task (25 min)']);
		expect(f.event().title).toBe('Focus without a task');
		expect(focusDisplayTitle('自由专注')).toBe('自由专注');
	});
});
