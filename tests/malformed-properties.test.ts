import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { parseYaml, vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { FullCalendarImporter } from '../src/data/importers/fullCalendar';
import { initialSettings } from '../src/settings/defaults';
import { showToast } from '../src/data/toast';
import { setLang } from '../src/i18n';
import * as features from '../src/domain/features';

const today = '2026-12-23', yesterday = '2026-12-22';
const daily = '日记/' + today + '.md', earlier = '日记/' + yesterday + '.md', template = '模板/日记.md';
const badTitle = 'title: 会议: 第二次';
const invalid = [
	badTitle, 'title: *未定义', 'title: `会议`', 'title: @会议', 'title: 甲\ntitle: 乙', 'title: <% tp.file.title %>: 日记',
];
const task = '## 待办\n- [ ] 买票\n  保留备注\n';
const header = (raw: string) => '---\n' + raw + '\n别动: 原文 # 注释\n---\n';
let index: TaskIndex;

beforeEach(() => {
	vi.clearAllMocks();
	setLang('zh');
	vi.useFakeTimers({ now: new Date(today + 'T12:00:00') });
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { index?.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function open(notes: Record<string, string>) {
	const h = vaultHarness();
	for (const [path, text] of Object.entries(notes)) h.add(path, text);
	// 与宿主一样，属性解析失败时仍提供正文中的任务位置。
	h.rawApp.metadataCache.getFileCache = file => {
		try { return h.cache(file); }
		catch {
			const listItems = (h.contents.get(file.path) ?? '').split('\n').flatMap((row, line) => {
				const mark = /^- \[(.)\]/.exec(row)?.[1];
				const pos = { line, col: 0, offset: 0 };
				return mark ? [{ task: mark, parent: -1, position: { start: pos, end: pos } }] : [];
			});
			return { listItems, frontmatter: {} };
		}
	};
	const settings = { ...initialSettings('zh', false), folderLayout: 'flat' as const, dailyTemplate: notes[template] ? template : '' };
	if (notes[daily]?.includes('type: 项目')) settings.projectFolder = '日记';
	index = new TaskIndex(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings);
	await index.build();
	return { ...h, actions, settings };
}

async function undo() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function');
	await callback!();
	expect(showToast).toHaveBeenLastCalledWith('已撤销');
}

describe('属性坏了仍能改正文', () => {
	it.each(['待办', '日程', '总结', '全部改到今天'])('模板日期替换后标题有两个冒号，仍能新建日记写入%s并撤销', async op => {
		const source = header('title: {{date}}: 日记') + '## 今日总结\n\n## 日程\n\n## 待办\n';
		const f = await open({ [template]: source, [earlier]: task });
		const before = new Map(f.contents);
		const result = op === '待办' ? await f.actions.addTask(today, '买票')
			: op === '日程' ? await f.actions.addSchedule(today, { start: '10:00', end: '11:00', title: '买票' })
				: op === '总结' ? await f.actions.setSummary(today, '买票')
					: await f.actions.rescheduleAll(index.tasksOn(yesterday), today);
		expect(result).toBe(true);
		expect(f.contents.get(daily)?.startsWith(header('title: ' + today + ': 日记'))).toBe(true);
		expect(f.contents.get(daily)).toContain('买票');
		expect(index.dayUnreadable(today)).toBe(false);
		expect(index.ready).toBe(true);
		await undo();
		expect(f.contents).toEqual(before);
	});

	it.each(invalid)('勾选后正文和索引立即一致，保留 %s', async raw => {
		expect(() => parseYaml(raw)).toThrow();
		const f = await open({ [daily]: header(raw), [earlier]: header(raw) + task });
		const original = new Map(f.contents);
		const toggle = () => f.actions.toggle(index.tasksOn(yesterday)[0]!);
		expect(await toggle()).toBe(true);
		expect(f.contents.get(earlier)).toBe(header(raw) + task.replace('- [ ] 买票', '- [x] 买票 ✅ ' + today));
		expect(index.tasksOn(yesterday)[0]!.raw).toContain('[x]');
		expect(index.dayUnreadable(yesterday)).toBe(false);
		expect(await toggle()).toBe(true);
		expect(f.contents).toEqual(original);
	});

	it.each(invalid)('全部改到今天后正文和索引立即一致，保留 %s', async raw => {
		const f = await open({ [daily]: header(raw), [earlier]: header(raw) + task });
		const original = new Map(f.contents);
		expect(await f.actions.rescheduleAll(index.tasksOn(yesterday), today)).toBe(true);
		expect(index.tasksOn(today)).toHaveLength(1);
		expect(index.tasksOn(yesterday)).toHaveLength(0);
		expect(f.contents.get(daily)).toContain('买票\n  保留备注');
		for (const path of [daily, earlier]) expect(f.contents.get(path)?.startsWith(header(raw))).toBe(true);
		expect(index.ready).toBe(true);
		expect(index.dayUnreadable(yesterday)).toBe(false);
		expect(index.dayUnreadable(today)).toBe(false);
		await undo();
		expect(f.contents).toEqual(original);
	});

	it.each(['归档', '改名'])('会议笔记标题多了冒号，仍能整夹%s和撤销', async op => {
		const home = '项目/甲/甲.md', meeting = '项目/甲/会议.md';
		const body = header(badTitle) + '- [ ] 买票 📅 ' + today + '\n';
		const f = await open({ [home]: header('type: 项目'), [meeting]: body });
		const original = new Map(f.contents);
		const dest = op === '归档' ? '项目/归档/甲' : '项目/乙';
		expect(index.tasksOn(today)[0]?.path).toBe(meeting);
		const moved = op === '归档' ? await f.actions.archiveProject(home) : await f.actions.renameProject(home, '乙');
		expect(moved).toBe(dest + (op === '归档' ? '/甲.md' : '/乙.md'));
		expect(index.tasksOn(today)[0]?.path).toBe(dest + '/会议.md');
		expect(f.contents.get(dest + '/会议.md')).toBe(body);
		await undo();
		expect(f.contents).toEqual(original);
		expect(index.tasksOn(today)[0]?.path).toBe(meeting);
	});
});

const hint = '笔记开头的属性格式有误，请检查后重试';
const edits = ['心情', '打卡', '项目状态', '项目分类', '清除项目分类', '习惯分类'] as const;
function change(actions: Actions, op: typeof edits[number]) {
	switch (op) {
		case '心情': return actions.setMood(today, 4);
		case '打卡': return actions.toggleHabit('跑步', false);
		case '项目状态': return actions.setProjectStatus(daily, 'paused');
		case '项目分类': return actions.setCategory({ kind: 'project', path: daily }, '工作');
		case '清除项目分类': return actions.setCategory({ kind: 'project', path: daily }, null);
		case '习惯分类': return actions.setCategory({ kind: 'habit', path: daily }, '工作');
	}
}

describe.each(invalid)('直接改属性时保护 %s', raw => {
	it.each(edits)('%s 不把原属性当空白重写，逐字保留并提示', async op => {
		// 同一天的同一文件也放在项目目录内，四类入口都操作它。
		const text = header('type: 项目\n' + raw + '\ntags: [个人]\n心情: 2\n习惯: [看书]') + task;
		const f = await open({ [daily]: text });
		// 模拟宿主把解析失败当空对象并真的重写整个属性区，保护必须在调用宿主前生效。
		const rewrite = vi.fn<typeof f.rawApp.fileManager.processFrontMatter>(async (file, edit) => {
			const fm = {};
			edit(fm);
			f.contents.set(file.path, '---\n' + JSON.stringify(fm) + '\n---\n' + task);
		});
		f.rawApp.fileManager.processFrontMatter = rewrite;
		const ok = await change(f.actions, op);
		expect(f.contents.get(daily)).toBe(text);
		expect(ok).toBe(false);
		expect(rewrite).not.toHaveBeenCalled();
		expect(showToast).toHaveBeenCalledExactlyOnceWith(hint);
	});
});

it.each(edits)('带引号的标题包含冒号，%s 正常写入', async op => {
	const text = header('type: 项目\ntitle: "会议: 第二次"\ntags: [个人]') + task;
	const f = await open({ [daily]: text });
	expect(await change(f.actions, op)).toBe(true);
	expect(f.contents.get(daily)).not.toBe(text);
	expect(f.contents.get(daily)).toContain('会议: 第二次');
	expect(f.contents.get(daily)).toContain(task);
	if (op !== '心情') {
		await undo();
		expect(f.contents.get(daily)).toBe(text);
	}
});

it('整段期间遇到坏属性时，原样退回前一天的改动', async () => {
	const f = await open({ [earlier]: header('tags: [原标签]'), [daily]: header(badTitle) + task });
	const before = new Map(f.contents);
	expect(await f.actions.addSpan('出差', [yesterday, today])).toBe(false);
	expect(f.contents).toEqual(before);
	expect(showToast).toHaveBeenCalledExactlyOnceWith(hint);
});

it('写入项目分类前标题才被改坏，不覆盖现场内容', async () => {
	const f = await open({ [daily]: header('type: 项目\ntitle: 会议') + task });
	const changed = header('type: 项目\n' + badTitle) + task;
	const process = f.rawApp.vault.process;
	f.rawApp.vault.process = async (file, fn) => {
		f.contents.set(daily, changed);
		await process(file, fn);
	};
	expect(await change(f.actions, '项目分类')).toBe(false);
	expect(f.contents.get(daily)).toBe(changed);
	expect(showToast).toHaveBeenCalledExactlyOnceWith(hint);
});

it('英文提示指出要检查属性，不显示解析器报错或笔记内容', async () => {
	const f = await open({ [daily]: header(badTitle) + task });
	setLang('en');
	expect(await f.actions.setMood(today, 4)).toBe(false);
	expect(f.contents.get(daily)).toBe(header(badTitle) + task);
	expect(showToast).toHaveBeenCalledExactlyOnceWith('Check the format of the properties at the top of the note and try again.');
});

it('宿主缓存为空时，别篇旅行笔记的坏标题不影响期间和关联旅行一起改名', async () => {
	vi.spyOn(features, 'TRAVEL_AVAILABLE', 'get').mockReturnValue(true);
	const other = '旅行/故障.md', linked = '旅行/出差.md';
	const f = await open({
		[daily]: header('tags: [期间/旧]'),
		[other]: header(badTitle),
		[linked]: header('期间: 旧'),
	});
	f.settings.travelFolder = '旅行';
	const before = new Map(f.contents);
	vi.spyOn(f.app.metadataCache, 'getFileCache').mockReturnValue(null);
	expect(await f.actions.renameSpan('旧', '新', [today])).toBe(true);
	expect(f.contents.get(other)).toBe(before.get(other));
	expect(f.contents.get(linked)).toContain('新');
	expect(f.contents.get(daily)).toContain('期间/新');
	await undo();
	expect(f.contents).toEqual(before);
});

it('导入日程时，日记里的坏标题不影响写入正文和撤销', async () => {
	const f = await open({
		[daily]: header(badTitle) + task,
		'事件/会议.md': header('title: 开会\ndate: ' + today + '\nallDay: false\nstartTime: "13:00"\nendTime: "14:00"'),
	});
	const original = new Map(f.contents);
	const importer = new FullCalendarImporter(f.app, index, f.actions.writer);
	const plan = await importer.scan('事件');
	expect(plan.schedules).toBe(1);
	expect(await importer.import(plan)).toBe(true);
	expect(f.contents.get(daily)?.startsWith(header(badTitle))).toBe(true);
	expect(f.contents.get(daily)).toContain('开会');
	await undo();
	expect(f.contents).toEqual(original);
});

it('导入期间要改标签，目标日记属性坏了，预览拦住且不动原文', async () => {
	const f = await open({
		[daily]: header(badTitle) + task,
		'事件/出差.md': header('title: 出差\ndate: ' + today + '\nallDay: true\nendDate: 2026-12-26'),
	});
	const original = new Map(f.contents);
	const importer = new FullCalendarImporter(f.app, index, f.actions.writer);
	await expect(importer.scan('事件')).rejects.toThrow(hint);
	expect(f.contents).toEqual(original);
});
