import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { showToast } from '../src/data/toast';
import { initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import { vaultHarness } from './support/obsidian';

const dates = ['2026-11-30', '2026-12-01'] as const;
const [from, to] = dates.map(d => '日记/' + d + '.md') as [string, string];
const names = ['买票', '取件', '取药', '寄信', '订房'];
const source = '来源正文\n## 日程\n- 09:00 - 10:00 见客户\n## 待办\n'
	+ names.map(name => '- [ ] ' + name + '\n  备注' + names.indexOf(name) + '\n').join('');
const destination = '目标正文\n## 日程\n## 待办\n- [ ] 留在目标\n';
const tokens = [...names, '见客户', '来源正文', '留在目标', ...names.map((_, i) => '备注' + i)];
const operations = ['拖待办', '拖日程', '批量改期', '整段期间'] as const;
type Operation = typeof operations[number];
type Scope = '来源' | '目标' | '整库';
type Point = 'read' | 'write' | 'cachedRead' | 'create' | 'trash' | 'written';

beforeEach(() => {
	vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00') });
	vi.spyOn(console, 'error').mockImplementation(() => {});
	setLang('zh');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function open(create = false, header = '') {
	const h = vaultHarness();
	h.add(from, header + source);
	if (!create) h.add(to, header + destination);
	const settings = { ...initialSettings('zh', false), folderLayout: 'flat' as const };
	const index = new TaskIndex(h.app, () => settings);
	const actions = new Actions(h.app, index, () => settings);
	await index.build();
	const vault = h.rawApp.vault, manager = h.rawApp.fileManager;
	const { read, create: make } = vault;
	const { processFrontMatter, trashFile } = manager;
	const check = () => {
		const text = [...h.contents.values()].join('\n');
		return tokens.filter(token => !(create && token === '留在目标') && !text.includes(token));
	};
	const missing = new Set<string>();
	let inject = (_point: Point, _path: string) => {};
	const written = (path: string) => {
		for (const token of check()) missing.add(token);
		inject('written', path);
	};
	vault.read = async file => { inject('read', file.path); return read(file); };
	h.cachedRead.mockImplementation(async file => { inject('cachedRead', file.path); return read(file); });
	// process 将读、回调和提交分开，能精确模拟回调已执行、写盘失败。
	vault.process = async (file, fn) => {
		const next = fn(await vault.read(file));
		inject('write', file.path);
		h.contents.set(file.path, next);
		written(file.path);
	};
	manager.processFrontMatter = async (file, fn) => {
		inject('read', file.path);
		await processFrontMatter(file, fm => { fn(fm); inject('write', file.path); });
		written(file.path);
	};
	vault.create = async (path, text) => {
		inject('create', path);
		const file = await make(path, text);
		written(path);
		return file;
	};
	manager.trashFile = async file => {
		inject('trash', file.path);
		await trashFile(file);
		written(file.path);
	};
	const act = (kind: Operation) => {
		const tasks = index.tasksOn(dates[0]);
		switch (kind) {
			case '拖待办': return actions.rescheduleAt(tasks[0]!, dates[1], '14:00');
			case '拖日程': return actions.moveSchedule(index.schedulesOn(dates[0])[0]!, from, dates[1], '13:00');
			case '批量改期': return actions.rescheduleAll(tasks, dates[1]);
			case '整段期间': return actions.addSpan('出差', [...dates]);
		}
	};
	return { ...h, index, actions, act, missing, check, fault(fn: typeof inject) { inject = fn; } };
}

function undo() {
	const reverse = vi.mocked(showToast).mock.calls.at(-1)?.[1];
	if (!reverse) throw new Error('没有撤销入口');
	return reverse();
}

// 先取得这条操作正常执行时的全部 I/O，再逐个起点重放。每个读写点推进 1ms 虚拟时间。
async function replay(op: Operation, reverse: boolean, scope: Scope, duration: number, start = -1, create = false) {
	const f = await open(create);
	const before = new Map(f.contents);
	vi.mocked(showToast).mockClear();
	try {
		if (reverse) {
			expect(await f.act(op)).toBe(true);
			f.missing.clear(); // 单独测撤销，排除准备阶段的写入。
		}
		let points = 0, until = 0;
		f.fault((kind, path) => {
			if (kind === 'written') return;
			vi.advanceTimersByTime(1);
			if (points++ === start) until = Date.now() + duration;
			const locked = scope === '整库' ? kind !== 'read' && kind !== 'cachedRead' : path === (scope === '来源' ? from : to);
			if (locked && Date.now() < until) throw new Error('locked');
		});
		if (reverse) await undo();
		else {
			const ok = await f.act(op);
			if (start < 0) expect(ok).toBe(true);
		}
		if (start < 0 && reverse) expect(f.contents).toEqual(before);
		if (start < 0 && !reverse) {
			const moved = op === '拖待办' ? ['买票', '备注0'] : op === '拖日程' ? ['见客户'] : op === '批量改期' ? names : [];
			for (const name of moved) {
				expect(f.contents.get(from)).not.toContain(name);
				expect(f.contents.get(to)).toContain(name);
			}
			if (op === '整段期间') for (const text of f.contents.values()) expect(text).toContain('期间/出差');
		}
		vi.advanceTimersByTime(duration);
		await f.index.retryFailed();
		return { points, lost: f.check(), gap: [...f.missing] };
	} finally { f.index.dispose(); }
}

async function sweep(op: Operation, reverse: boolean, scope: Scope, duration: number, create = false) {
	const { points } = await replay(op, reverse, scope, duration, -1, create);
	expect(points).toBeGreaterThan(0);
	const lost: number[] = [], gaps: number[] = [];
	for (let i = 0; i < points; i++) {
		const result = await replay(op, reverse, scope, duration, i, create);
		if (result.lost.length) lost.push(i);
		if (result.gap.length) gaps.push(i);
	}
	console.info(JSON.stringify({ op, reverse, scope, duration, create, points, lost: lost.length, gaps: gaps.length }));
	expect(lost, points + ' 个起点中，结束时丢失').toEqual([]);
	expect(gaps, points + ' 个起点中，写入之间一度丢失').toEqual([]);
}

describe('跨篇逐点锁定', () => {
	it.each([10, 30, 300, 3000])('同一天 5 条改到今天，逐点锁来源 %i 毫秒', duration =>
		sweep('批量改期', false, '来源', duration));
	for (const op of operations) for (const reverse of [false, true]) {
		it.each(['整库', '来源', '目标'] as const)((reverse ? '撤销' : '') + op + '，锁%s', scope =>
			sweep(op, reverse, scope, 3000));
	}
	it.each(['拖待办', '拖日程', '批量改期'] as const)('新建目标时%s，来源锁住不能连目标一起清理', op =>
		sweep(op, false, '来源', 3000, true));
});

describe('自动更新修改时间', () => {
	const header = '---\nmodified: 0\nkeep: "原属性"\n---\n';
	it.each(operations)('%s 每次写完都改时间，第一次操作和撤销都成功', async op => {
		const f = await open(false, header);
		const before = new Map(f.contents);
		let clock = 0;
		const stamps = new Map<string, number>();
		try {
			f.fault((kind, path) => {
				if (kind !== 'written') return;
				stamps.set(path, ++clock);
				f.contents.set(path, f.contents.get(path)!.replace(/^modified: \d+$/m, 'modified: ' + clock));
			});
			expect(await f.act(op)).toBe(true);
			expect(clock).toBe(op === '批量改期' ? 10 : 2);
			const moved = op === '拖待办' ? ['买票', '备注0'] : op === '拖日程' ? ['见客户'] : op === '批量改期' ? names : [];
			for (const name of moved) {
				expect(f.contents.get(from)).not.toContain(name);
				expect(f.contents.get(to)).toContain(name);
			}
			if (op === '整段期间') for (const text of f.contents.values()) expect(text).toContain('期间/出差');
			const atUndo = clock;
			await undo();
			expect(showToast).toHaveBeenLastCalledWith('已撤销');
			expect(clock).toBe(atUndo + 2);
			for (const [path, original] of before) {
				expect(f.contents.get(path)).toBe(original.replace('modified: 0', 'modified: ' + stamps.get(path)));
			}
			expect(f.missing.size).toBe(0);
		} finally { f.index.dispose(); }
	});

	it('同日 5 条，上一条触发的修改时间写回排在下一条预读和删行之间', async () => {
		const f = await open(false, header);
		let pending = false, clock = 0;
		const flush = () => {
			if (!pending) return;
			pending = false;
			expect(f.contents.get(from)).toContain('modified: ' + clock + '\n');
			f.contents.set(from, f.contents.get(from)!.replace(/^modified: \d+$/m, 'modified: ' + ++clock));
		};
		try {
			f.fault((kind, path) => {
				if (kind === 'written' && path === from) pending = true;
				if (kind === 'written' && path === to) flush();
			});
			expect(await f.act('批量改期')).toBe(true);
			expect(clock).toBe(4);
			flush();
			expect(f.contents.get(from)).toContain('modified: 5');
			for (const name of names) expect(f.contents.get(to)).toContain(name);
			await undo();
			expect(showToast).toHaveBeenLastCalledWith('已撤销');
			expect(f.contents.get(from)).toBe(header.replace('modified: 0', 'modified: 6') + source);
			expect(f.contents.get(to)).toBe(header + destination);
		} finally { f.index.dispose(); }
	});
});

it.each(['拖待办', '拖日程'] as const)('%s 删行前插入无关正文，保留新增段落', async op => {
	const f = await open();
	try {
		f.fault((kind, path) => {
			if (kind === 'written' && path === to) f.contents.set(from, '别人加的段落\n' + source);
		});
		expect(await f.act(op)).toBe(true);
		expect(f.contents.get(from)).toContain('别人加的段落\n来源正文');
		expect(f.contents.get(from)).not.toContain(op === '拖待办' ? '买票' : '见客户');
		expect(f.contents.get(to)).toContain(op === '拖待办' ? '买票' : '见客户');
	} finally { f.index.dispose(); }
});

it.each([
	['拖日程', '见客户', '别人改了日程'],
	['拖待办', '买票', '别人改了待办'],
	['拖待办', '备注0', '用户改了备注'],
	['拖待办', '备注0', '备注0\n  - [ ] 新的子行'],
] as const)('%s 的原块被改动（%s），保留外部改动，撤掉临时副本', async (op, old, replacement) => {
	const f = await open();
	try {
		f.fault((kind, path) => {
			if (kind === 'written' && path === to) f.contents.set(from, source.replace(old, replacement));
		});
		expect(await f.act(op)).toBe(false);
		expect(f.contents.get(from)).toBe(source.replace(old, replacement));
		expect(f.contents.get(to)).toBe(destination);
	} finally { f.index.dispose(); }
});

it.each(['拖待办', '拖日程'] as const)('%s 预读后原行被改，不得剪走另一条同文副本', async op => {
	const f = await open();
	const raw = op === '拖待办' ? '- [ ] 买票\n  备注0\n' : '- 09:00 - 10:00 见客户\n';
	const both = source.replace(raw, raw + raw);
	const changed = both.replace(raw, raw.replace(op === '拖待办' ? '买票' : '见客户', '用户改了'));
	try {
		f.contents.set(from, both);
		await f.index.build();
		f.fault((kind, path) => {
			if (kind === 'written' && path === to) f.contents.set(from, changed);
		});
		expect(await f.act(op)).toBe(false);
		expect(f.contents.get(from)).toBe(changed);
		expect(f.contents.get(to)).toBe(destination);
	} finally { f.index.dispose(); }
});

it('原块没变，同名但备注不同的另一条改了标题，仍能搬走选中项', async () => {
	const f = await open();
	const other = '- [ ] 买票\n  另一份备注\n';
	const changed = other.replace('买票', '别的票');
	try {
		f.contents.set(from, source + other);
		await f.index.build();
		f.fault((kind, path) => {
			if (kind === 'written' && path === to) f.contents.set(from, source + changed);
		});
		expect(await f.act('拖待办')).toBe(true);
		expect(f.contents.get(from)).toBe(source.replace('- [ ] 买票\n  备注0\n', '') + changed);
		expect(f.contents.get(to)).toContain('买票\n  备注0');
	} finally { f.index.dispose(); }
});

it.each(['拖待办', '拖日程'] as const)('%s 撤销前目标原块被改，不能还原来源或覆盖目标', async op => {
	const f = await open();
	try {
		expect(await f.act(op)).toBe(true);
		f.contents.set(to, f.contents.get(to)!.replace(op === '拖待办' ? '备注0' : '见客户', '用户写的'));
		const edited = new Map(f.contents);
		await undo();
		expect(showToast).toHaveBeenLastCalledWith('笔记在这之后又改过，没有撤销');
		expect(f.contents).toEqual(edited);
	} finally { f.index.dispose(); }
});

it('批量第 3 次写目标失败，能恢复时逐字回到原状', async () => {
	const f = await open();
	try {
		let n = 0;
		f.fault((kind, path) => { if (kind === 'write' && path === to && ++n === 3) throw new Error('disk'); });
		expect(await f.act('批量改期')).toBe(false);
		expect(f.contents.get(from)).toBe(source);
		expect(f.contents.get(to)).toBe(destination);
		expect(f.missing.size).toBe(0);
	} finally { f.index.dispose(); }
});

it('两篇来源，回滚时一篇锁住，另一篇仍能还原，目标保留锁住的待办', async () => {
	const f = await open();
	const other = '日记/2026-11-29.md';
	try {
		f.add(other, '## 待办\n- [ ] 带证件\n');
		await f.index.build();
		let n = 0, locked = false;
		f.fault((kind, path) => {
			if (kind === 'write' && path === to && ++n === 3) {
				locked = true;
				throw new Error('disk');
			}
			if (locked && path === other) throw new Error('locked');
		});
		const tasks = ['2026-11-29', dates[0]].flatMap(d => f.index.tasksOn(d));
		expect(await f.actions.rescheduleAll(tasks, dates[1])).toBe(false);
		expect(locked).toBe(true);
		expect(f.contents.get(other)).not.toContain('带证件');
		expect(f.contents.get(to)).toContain('带证件');
		expect(f.contents.get(from)).toBe(source);
		expect(f.missing.size).toBe(0);
		locked = false;
		await f.index.retryFailed();
		expect(f.index.tasksOn(dates[1]).some(t => t.description === '带证件')).toBe(true);
	} finally { f.index.dispose(); }
});

it.each(['拖待办', '拖日程'] as const)('%s提交后报错，又暂时读不到，不能删掉另一份', async op => {
	for (const reverse of [false, true]) {
		const f = await open();
		try {
			if (reverse) expect(await f.act(op)).toBe(true);
			const cut = reverse ? to : from;
			let locked = false;
			f.fault((kind, path) => {
				if (kind === 'written' && path === cut) locked = true;
				if (locked && path === cut) throw new Error('offline');
			});
			if (reverse) await undo();
			else expect(await f.act(op)).toBe(false);
			expect(locked).toBe(true);
			expect(f.check()).toEqual([]);
			expect(f.missing.size).toBe(0);
		} finally { f.index.dispose(); }
	}
});

it.each(['换行', '追加'])('撤销删目标后报错并遇到外部%s，来源仍在', async change => {
	const f = await open();
	try {
		expect(await f.act('拖待办')).toBe(true);
		const external = change === '换行' ? destination.replaceAll('\n', '\r\n') : destination + '外部写入\n';
		f.fault((kind, path) => {
			if (kind === 'written' && path === to) {
				f.contents.set(to, external);
				throw new Error('offline');
			}
		});
		await undo();
		expect(f.contents.get(to)).toBe(external);
		expect(f.contents.get(from)).toBe(source);
	} finally { f.index.dispose(); }
});

it.each([
	{ seed: 0x4c455834, groups: 1, mode: '单次读写故障，每条恰好一份' },
	{ seed: 0x4c455835, groups: 40, mode: '连续故障，允许重复但每条至少一份' },
])('种子 $seed 随机 2000 轮，$mode', async ({ seed, groups }) => {
	const next = (size: number) => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return (seed >>> 8) % size; };
	const faults = { read: 0, cachedRead: 0, write: 0, written: 0 };
	let undos = 0, successes = 0;
	// 单次故障连做 2000 轮。连续故障可能留下副本，分组重置，避免副本掩盖后续丢失。
	const rounds = 2000 / groups;
	for (let group = 0; group < groups; group++) {
		const f = await open();
		try {
			let enabled = true;
			function verify(label: string) {
				expect(f.check(), label).toEqual([]);
				if (groups === 1) {
					const text = [...f.contents.values()].join('\n');
					expect(tokens.filter(t => text.indexOf(t) !== text.lastIndexOf(t)), label).toEqual([]);
				}
			}
			f.fault(kind => {
				if (!enabled || kind === 'create' || kind === 'trash') return;
				if (!next(kind === 'cachedRead' ? 5 : kind === 'written' ? 13 : 10)) {
					faults[kind]++;
					if (groups === 1) enabled = false;
					throw new Error('offline');
				}
			});
			for (let step = 0; step < rounds; step++) {
				const round = group * rounds + step + 1;
				const tasks = dates.flatMap(d => f.index.tasksOn(d)).filter(t => names.includes(t.description));
				expect(tasks.length).toBeGreaterThanOrEqual(5);
				const task = tasks[next(tasks.length)]!;
				const target = task.noteDate === dates[0] ? dates[1] : dates[0];
				vi.mocked(showToast).mockClear();
				enabled = true;
				const schedules = dates.flatMap(d => f.index.schedulesOn(d));
				const s = schedules[next(schedules.length)]!;
				const ok = !next(4)
					? await f.actions.moveSchedule(s, s.date === dates[0] ? from : to, s.date === dates[0] ? dates[1] : dates[0], '11:00')
					: next(2) ? await f.actions.reschedule(task, target)
						: await f.actions.rescheduleAll(tasks.filter(t => t.noteDate !== target), target);
				if (ok) successes++;
				verify('动作 ' + round);
				if (ok && next(3)) {
					undos++;
					enabled = true;
					await undo();
					verify('撤销 ' + round);
				}
				expect([...f.missing], '两次写入间 ' + round).toEqual([]);
				enabled = false;
				vi.advanceTimersByTime(130);
				await f.index.retryFailed();
			}
		} finally { f.index.dispose(); }
	}
	console.info(JSON.stringify({ groups, faults, undos, successes }));
	for (const n of Object.values(faults)) expect(n).toBeGreaterThan(50);
	expect(undos).toBeGreaterThan(200);
}, 90_000);
