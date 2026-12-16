import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
vi.mock('obsidian', async () => import('./support/obsidian'));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { vaultHarness } from './support/obsidian';
import TodoList from '../src/views/planner/TodoList.svelte';
import { cleanTodoSplit, DEFAULT_SETTINGS, initialSettings, migrateSettings, TODO_SPLIT } from '../src/settings/defaults';
import { createSplitDrag, splitAt, splitByKey, SPLIT_STEP } from '../src/views/planner/splitDrag';

async function fixture(files: Record<string, string>) {
	const h = vaultHarness();
	for (const [path, text] of Object.entries(files)) h.add(path, text);
	const settings = initialSettings('zh', false);
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	return { app: h.app, settings, index, projects, actions, showLunar: () => false } as unknown as LexDaysPlugin;
}

const box = { left: 100, width: 1000 };

function machine(start = 62) {
	let value = start;
	const preview = vi.fn((v: number) => { value = v; });
	const commit = vi.fn((v: number) => { value = v; });
	const drag = createSplitDrag({ value: () => value, box: () => box, preview, commit });
	return { drag, preview, commit, get value() { return value; } };
}

describe('Todo 双栏比例', () => {
	it('默认 62，钳在 32–76，坏值回默认', () => {
		expect(DEFAULT_SETTINGS.todoSplit).toBe(62);
		expect(initialSettings('zh', true).todoSplit).toBe(62);
		expect(TODO_SPLIT).toEqual({ default: 62, min: 32, max: 76 });
		expect(cleanTodoSplit(10)).toBe(32);
		expect(cleanTodoSplit(32)).toBe(32);
		expect(cleanTodoSplit(76)).toBe(76);
		expect(cleanTodoSplit(99)).toBe(76);
		expect(cleanTodoSplit(50.04)).toBe(50);
		for (const bad of [undefined, null, '50', Number.NaN, Infinity]) expect(cleanTodoSplit(bad)).toBe(62);
	});

	it('升级：旧设置补默认，存下的值保留，越界的钳回', () => {
		expect(migrateSettings({}).todoSplit).toBe(62);
		expect(migrateSettings({ todoSplit: 45 }).todoSplit).toBe(45);
		expect(migrateSettings({ todoSplit: 5 }).todoSplit).toBe(32);
		expect(migrateSettings({ todoSplit: 'x' }).todoSplit).toBe(62);
	});

	it('指针位置换算成左栏占比', () => {
		expect(splitAt(100 + 500, box)).toBe(50);
		expect(splitAt(100 + 350, box)).toBe(35);
		expect(splitAt(100 + 750, box)).toBe(75);
		expect(splitAt(0, box)).toBe(32);
		expect(splitAt(5000, box)).toBe(76);
		expect(splitAt(500, { left: 0, width: 0 })).toBe(62);
	});

	it('拖动中只预览不存盘，松手存一次', () => {
		const m = machine();
		m.drag.move(600);
		expect(m.preview).not.toHaveBeenCalled();
		m.drag.down();
		m.drag.move(100 + 400);
		m.drag.move(100 + 400);
		m.drag.move(100 + 450);
		expect(m.preview.mock.calls.map((c) => c[0])).toEqual([40, 45]);
		expect(m.commit).not.toHaveBeenCalled();
		m.drag.up();
		expect(m.commit).toHaveBeenCalledOnce();
		expect(m.commit).toHaveBeenCalledWith(45);
		expect(m.drag.dragging).toBe(false);
		m.drag.up();
		expect(m.commit).toHaveBeenCalledOnce();
	});

	it('按下松开没挪动、或挪回原处，不存盘', () => {
		const m = machine(50);
		m.drag.down();
		m.drag.up();
		m.drag.down();
		m.drag.move(100 + 600);
		m.drag.move(100 + 500);
		m.drag.up();
		expect(m.commit).not.toHaveBeenCalled();
	});

	it('双击复位到 62', () => {
		const m = machine(40);
		m.drag.reset();
		expect(m.commit).toHaveBeenCalledWith(62);
		expect(m.value).toBe(62);
	});

	it('键盘：左右各 2%，Home / Enter 复位，End 到最大，到边不越界，别的键不拦', () => {
		expect(SPLIT_STEP).toBe(2);
		expect(splitByKey(62, 'ArrowLeft')).toBe(60);
		expect(splitByKey(62, 'ArrowRight')).toBe(64);
		expect(splitByKey(33, 'ArrowLeft')).toBe(32);
		expect(splitByKey(76, 'ArrowRight')).toBe(76);
		expect(splitByKey(40, 'Home')).toBe(62);
		expect(splitByKey(40, 'Enter')).toBe(62);
		expect(splitByKey(40, 'End')).toBe(76);
		expect(splitByKey(40, 'a')).toBeNull();
		const m = machine();
		expect(m.drag.key('ArrowLeft')).toBe(true);
		expect(m.drag.key('ArrowLeft')).toBe(true);
		expect(m.value).toBe(58);
		expect(m.drag.key('Tab')).toBe(false);
		expect(m.commit).toHaveBeenCalledTimes(2);
	});

	it('样式：比例由 --lp-todo-split 驱动；窄屏单列时藏起分割线', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		expect(css).toMatch(/\.lp-tdo-board \{[^}]*grid-template-columns: minmax\(0, var\(--lp-todo-split, 62%\)\) minmax\(0, 1fr\)/);
		const at = css.indexOf('  .lp-tdo-board { display: block;');
		const block = css.slice(css.lastIndexOf('@container (max-width: 61em)', at), css.indexOf('\n}', at));
		expect(block).not.toContain('\n}\n');
		expect(block).toContain('.lp-tdo-board > .lp-tdo-split { display: none; }');
	});

	it('TodoList 周/月：分割线可读可聚焦，比例写进 --lp-todo-split；项目页没有分割线', async () => {
		const plugin = await fixture({ 'Daily/2026-12-15.md': '- [ ] 今天的事\n', 'Inbox.md': '- [ ] 收集箱里的事\n' });
		plugin.settings.todoSplit = 45;
		for (const mode of ['week', 'month'] as const) {
			const html = render(TodoList, { props: { plugin, mode, anchor: '2026-12-15', tick: 0 } }).body;
			expect(html).toContain('--lp-todo-split: 45%');
			expect(html).toMatch(/class="lp-tdo-split" role="separator" tabindex="0" aria-orientation="vertical" aria-label="[^"]+" aria-valuenow="45" aria-valuemin="32" aria-valuemax="76"/);
		}
		plugin.settings.todoSplit = 'x' as unknown as number;
		expect(render(TodoList, { props: { plugin, mode: 'week', anchor: '2026-12-15', tick: 0 } }).body).toContain('--lp-todo-split: 62%');
		expect(render(TodoList, { props: { plugin, mode: 'projects', anchor: '2026-12-15', tick: 0 } }).body).not.toContain('lp-tdo-split');
	});
});
