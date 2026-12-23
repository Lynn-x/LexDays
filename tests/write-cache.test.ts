import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { CachedMetadata } from 'obsidian';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { Projects } from '../src/data/projects';
import { initialSettings } from '../src/settings/defaults';
import { showToast } from '../src/data/toast';
import { setLang } from '../src/i18n';
import * as features from '../src/domain/features';

const today = '2026-12-23', yesterday = '2026-12-22';
const project = '项目/P.md', from = '日记/' + yesterday + '.md', to = '日记/' + today + '.md';
const pair = '---\ntype: 项目\n---\n- [ ] A 📅 2026-12-20\n- [ ] B 📅 2026-12-21\n';
const five = pair + ['C', 'D', 'E'].map(name => '- [ ] ' + name + ' 📅 2026-12-20\n').join('');
const diary = '## 日程\n- 09:00 - 10:00 开会\n## 待办\n- [ ] 买票\n  备注\n';
const ten = diary + Array.from({ length: 9 }, (_, i) => '- [ ] 安排 ' + i + '\n').join('');
const target = '---\n心情: null\n---\n## 今日总结\n原文\n';

beforeEach(() => {
	vi.clearAllMocks();
	setLang('zh');
	vi.useFakeTimers({ now: new Date(today + 'T12:00:00') });
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function open(ms: number, notes: Record<string, string> = { [project]: five, [from]: diary, [to]: target }) {
	const h = vaultHarness();
	for (const [path, text] of Object.entries(notes)) h.add(path, text);
	const settings = { ...initialSettings('zh', false), folderLayout: 'flat' as const };
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const until = new Map<string, number>();
	const expire = (path: string) => until.set(path, Date.now() + ms);
	const { vault, fileManager, metadataCache } = h.rawApp;
	const { process } = vault;
	const { processFrontMatter } = fileManager;
	// 每次落笔都重新开始计时。0 毫秒只在当前时刻为空。
	const cache = (file: Parameters<typeof h.cache>[0]): CachedMetadata | null =>
		(until.get(file.path) ?? -1) >= Date.now() ? null : h.cache(file);
	vi.spyOn(metadataCache, 'getFileCache').mockImplementation(cache as typeof h.cache);
	vault.process = async (file, fn) => { await process(file, fn); expire(file.path); };
	fileManager.processFrontMatter = async (file, fn) => { await processFrontMatter(file, fn); expire(file.path); };
	return { ...h, index, actions, projects, cache, expire, settings };
}

async function undo() {
	const callback = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	expect(callback).toBeTypeOf('function');
	await callback!();
	expect(showToast).toHaveBeenLastCalledWith('已撤销');
}

it('同篇项目第二次写入时缓存为空，两条待办一次改到今天', async () => {
	const f = await open(50, { [project]: pair });
	try {
		const tasks = ['2026-12-20', '2026-12-21'].flatMap(d => f.index.tasksOn(d));
		expect(tasks).toHaveLength(2);
		expect(await f.actions.rescheduleAll(tasks, today)).toBe(true);
		expect(f.contents.get(project)).toBe(pair.replace(/2026-12-2[01]/g, today));
		await undo();
		expect(f.contents.get(project)).toBe(pair);
	} finally { f.index.dispose(); }
});

it.each(['type: 会议', ''])('缓存为空时确认原项目真的已改作他用（%s），不写', async type => {
	const f = await open(200, { [project]: pair });
	try {
		const task = f.index.tasksOn('2026-12-20')[0]!;
		const edited = pair.replace('type: 项目', type);
		f.contents.set(project, edited);
		f.expire(project);
		expect(await f.actions.toggle(task)).toBe(false);
		expect(f.contents.get(project)).toBe(edited);
	} finally { f.index.dispose(); }
});

const operations = ['同篇 5 条', '日记混项目', '拖待办', '拖日程', '整段期间', '勾选', '改标题', '改时间', '心情', '打卡', '总结'] as const;
const items = (index: TaskIndex) => ['2026-12-20', '2026-12-21', yesterday].flatMap(d => index.tasksOn(d));
for (const ms of [0, 10, 50, 200]) describe('每次写入后缓存为空 ' + ms + ' 毫秒', () => {
	it.each(operations)('%s 和撤销一次成功', async op => {
		const f = await open(ms, op === '日记混项目' ? { [project]: five, [from]: ten, [to]: target } : undefined);
		const original = new Map(f.contents);
		const task = () => f.index.tasksOn('2026-12-20').find(t => t.path === project)!;
		try {
			// 批量改期的第一笔能查到项目，第二笔才查不到。其余操作还模拟前一次改动的通知未到。
			const batch = op === '同篇 5 条' || op === '日记混项目';
			if (!batch) for (const path of original.keys()) f.expire(path);
			const p = f.rawApp.vault.getMarkdownFiles().find(file => file.path === project)!;
			if (batch) expect(f.cache(p)?.frontmatter?.type).toBe('项目');
			else expect(f.cache(p)).toBeNull();
			switch (op) {
				case '日记混项目':
				case '同篇 5 条': {
					const group = items(f.index).filter(t => op === '日记混项目' || t.path === project);
					expect(group).toHaveLength(op === '日记混项目' ? 15 : 5);
					expect(await f.actions.rescheduleAll(group, today)).toBe(true);
					expect(f.cache(p)).toBeNull();
					expect(f.contents.get(project)).toBe(five.replace(/2026-12-2[01]/g, today));
					expect(f.index.tasksOn(today)).toHaveLength(group.length);
					break;
				}
				case '拖待办':
					expect(await f.actions.rescheduleAt(f.index.tasksOn(yesterday)[0]!, today, '14:00')).toBe(true);
					expect(f.contents.get(to)).toContain('14:00 买票\n  备注');
					break;
				case '拖日程':
					expect(await f.actions.moveSchedule(f.index.schedulesOn(yesterday)[0]!, from, today, '13:00')).toBe(true);
					expect(f.contents.get(to)).toContain('13:00 - 14:00 开会');
					break;
				case '整段期间':
					expect(await f.actions.addSpan('出差', [yesterday, today])).toBe(true);
					for (const day of [yesterday, today]) expect(f.index.dayInfo(day)?.tags).toContain('期间/出差');
					break;
				case '勾选':
					expect(await f.actions.toggle(task())).toBe(true);
					expect(f.contents.get(project)).toContain('- [x] A');
					expect(await f.actions.toggle(task())).toBe(true);
					break;
				case '改标题':
					expect(await f.actions.editText(task(), '改了标题')).toBe(true);
					expect(f.contents.get(project)).toContain('改了标题 📅');
					break;
				case '改时间':
					expect(await f.actions.setTaskRange(task(), '11:00', '12:00')).toBe(true);
					expect(f.contents.get(project)).toContain('11:00 - 12:00 A');
					break;
				case '心情':
					expect(await f.actions.setMood(today, 4)).toBe(true);
					expect(f.index.dayInfo(today)?.mood).toBe(4);
					expect(await f.actions.setMood(today, 4)).toBe(true);
					break;
				case '打卡':
					expect(await f.actions.toggleHabit('跑步', false)).toBe(true);
					expect(f.index.dayInfo(today)?.habits).toContain('跑步');
					break;
				case '总结':
					expect(await f.actions.setSummary(today, '新的总结')).toBe(true);
					expect(f.contents.get(to)).toContain('新的总结');
					break;
			}
			if (op !== '心情' && op !== '勾选') await undo();
			expect(f.contents).toEqual(original);
			vi.advanceTimersByTime(ms + 1);
			expect(f.cache(p)?.frontmatter?.type).toBe('项目');
		} finally { f.index.dispose(); }
	});
});

it.each(['新日记', '关联新项目', '同批两个新项目'])('%s 写入后不从刚建好的文件取元数据', async op => {
	const f = await open(200, { [project]: pair, [from]: diary });
	try {
		const { vault, metadataCache } = f.rawApp;
		const created = new Set<string>();
		const create = vault.create;
		vault.create = async (path, text) => {
			const file = await create(path, text);
			created.add(path);
			f.expire(path);
			return file;
		};
		const late: string[] = [];
		vi.mocked(metadataCache.getFileCache).mockImplementation(note => {
			if (created.has(note.path)) late.push(note.path);
			return f.cache(note)!;
		});
		const original = new Map(f.contents);
		const ok = op === '新日记' ? await f.actions.addProjectTask(project, today, '出发')
			: op === '关联新项目' ? await f.actions.setTaskProject(f.index.tasksOn(yesterday)[0]!, '甲', () => false, true)
				: await f.actions.addTask(yesterday, '[[甲]] [[乙]]', { newProjects: ['甲', '乙'] });
		expect(ok).toBe(true);
		expect(created.size).toBe(op === '同批两个新项目' ? 2 : 1);
		await undo();
		expect(f.contents).toEqual(original);
		expect(late).toEqual([]);
	} finally { f.index.dispose(); }
});

it.each([true, false])('新项目同名链接去重，已指向普通笔记的保留（已有同名普通笔记 %s）', async existing => {
	const f = await open(200);
	try {
		if (existing) f.add('资料/甲.md', '同名的普通笔记');
		const before = new Map(f.contents);
		expect(await f.actions.addTask(yesterday, '材料 [[参考]] [[甲]]', { project: { name: '甲', create: true } })).toBe(true);
		expect(f.contents.get(from)).toContain(existing ? '材料 [[参考]] [[甲]] [[项目/甲|甲]]' : '材料 [[参考]] [[项目/甲|甲]]');
		await undo();
		expect(f.contents).toEqual(before);
	} finally { f.index.dispose(); }
});

it('期间改名和分类不把暂缺的缓存当成空属性', async () => {
	vi.spyOn(features, 'TRAVEL_AVAILABLE', 'get').mockReturnValue(true);
	const f = await open(200, {
		[from]: '---\ntags: ["期间/旧","保留"]\n---\n正文\n',
		[to]: '---\ntags: ["期间/旧","保留"]\n---\n正文\n',
		[project]: '---\ntype: 项目\ntags: [个人, 保留]\n---\n',
		'习惯/跑步.md': '---\ntags: [个人, 保留]\n---\n',
		'旅行/长途.md': '---\n期间: 旧\n---\n',
	});
	try {
		f.settings.travelFolder = '旅行';
		const original = new Map(f.contents);
		for (const path of original.keys()) f.expire(path);
		expect(await f.actions.renameSpan('旧', '新', [yesterday, today])).toBe(true);
		for (const path of [from, to, '旅行/长途.md']) expect(f.contents.get(path)).toContain('新');
		await undo();
		for (const kind of ['project', 'habit'] as const) {
			const path = kind === 'project' ? project : '习惯/跑步.md';
			expect(await f.actions.setCategory({ kind, path }, '工作')).toBe(true);
			expect(f.contents.get(path)).toContain('工作');
			expect(f.contents.get(path)).toContain('保留');
			await undo();
		}
		expect(f.contents).toEqual(original);
	} finally { f.index.dispose(); }
});

it.each(['项目属性', '项目里程碑', '项目关联'] as const)('%s 在 process 内不以宿主缓存判断项目身份或生成链接', async op => {
	const f = await open(200);
	try {
		const old = new Map(f.contents);
		const selected = f.projects.byPath(project)!;
		const file = f.projects.selectedFile(selected)!;
		const { vault, metadataCache } = f.rawApp;
		const process = vault.process;
		let inside = false, calls = 0;
		vault.process = async (note, fn) => {
			inside = true;
			try { await process(note, fn); } finally { inside = false; }
		};
		vi.mocked(metadataCache.getFileCache).mockImplementation(note => {
			if (inside) calls++;
			return f.cache(note)!;
		});
		f.fileToLinktext.mockImplementation(note => { if (inside) calls++; return note.path.replace(/\.md$/, ''); });
		const ok = op === '项目属性' ? await f.actions.setProjectStatus(project, 'paused', file)
			: op === '项目里程碑' ? await f.actions.addProjectMilestone(project, '新的目标', today, file)
				: await f.actions.setTaskProject(f.index.tasksOn(yesterday)[0]!, selected, () => false);
		expect(ok).toBe(true);
		expect(calls).toBe(0);
		await undo();
		expect(f.contents).toEqual(old);
	} finally { f.index.dispose(); }
});

it('项目归档排队后缓存为空，仍用原文件正文核对身份', async () => {
	const f = await open(200);
	try {
		const selection = f.projects.selectForMove(project)!;
		f.expire(project);
		expect(await f.actions.archiveProject(project, true, selection)).toBe('项目/归档/P.md');
		await undo();
		expect(f.contents.get(project)).toBe(five);
	} finally { f.index.dispose(); }
});

it('归档开始后不再向宿主要项目属性或子文档待办列表', async () => {
	const f = await open(200, { '项目/P/P.md': five, '项目/P/会议.md': '- [ ] 会议 📅 2026-12-20\n' });
	try {
		const { fileManager, metadataCache } = f.rawApp;
		const rename = fileManager.renameFile.getMockImplementation()!;
		let started = false, calls = 0;
		fileManager.renameFile.mockImplementation(async (entry, path) => { started = true; await rename(entry, path); });
		vi.mocked(metadataCache.getFileCache).mockImplementation(note => {
			if (started) calls++;
			return f.cache(note)!;
		});
		expect(await f.actions.archiveProject('项目/P/P.md')).toBe('项目/归档/P/P.md');
		await undo();
		expect(calls).toBe(0);
		expect(items(f.index)).toHaveLength(6);
	} finally { f.index.dispose(); }
});

it('缓存间歇为空时随机连做 2000 轮，项目和日记待办不丢不重，撤销逐字还原', async () => {
	const f = await open(200);
	let seed = 0x6c6406, undos = 0;
	const next = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
	const dates = ['2026-12-20', '2026-12-21', yesterday, today];
	try {
		for (let i = 0; i < 2000; i++) {
			if (!(i % 25)) await yieldTurn(); // 允许旧任务弱引用在两次操作之间释放。
			vi.advanceTimersByTime(next(260));
			const before = new Map(f.contents);
			const tasks = dates.flatMap(day => f.index.tasksOn(day));
			const task = tasks[next(tasks.length)]!;
			const dest = dates.filter(d => d !== task.date)[next(3)]!;
			const batch = tasks.filter(t => t.date !== dest && (t.path === project || t.noteDate === yesterday || t.noteDate === today));
			vi.mocked(showToast).mockClear();
			const op = next(4);
			const ok = op === 0 ? await f.actions.toggle(task)
				: op === 1 && batch.length ? await f.actions.rescheduleAll(batch, dest)
					: await f.actions.reschedule(task, dest);
			expect(ok, '操作 ' + i).toBe(true);
			const text = [...f.contents.values()].join('\n');
			for (const title of ['A', 'B', 'C', 'D', 'E', '买票', '备注']) expect(text.split(title).length, title + i).toBe(2);
			expect(dates.flatMap(d => f.index.tasksOn(d))).toHaveLength(6);
			if (op && next(3) === 0) {
				await undo();
				undos++;
				expect(f.contents).toEqual(before);
			}
		}
		expect(undos).toBeGreaterThan(300);
		console.info({ undos });
	} finally { f.index.dispose(); }
}, 90_000);
