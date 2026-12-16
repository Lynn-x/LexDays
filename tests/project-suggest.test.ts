// 输入框 `[[` / `【【` 项目联想纯逻辑 + 同事务新建项目写回测试。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));
import { vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { Actions } from '../src/data/actions';
import { Projects, type Project } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { DEFAULT_SETTINGS, initialSettings } from '../src/settings/defaults';
import { setLang } from '../src/i18n';
import {
	applyLinkSuggestion,
	extractPendingNewProjects,
	projectLinkSuggestions,
} from '../src/views/project/linkSuggest';
import { findLinkTrigger } from '../src/views/suggestPopup';

const TODAY = '2026-12-04';
const CATEGORIES = DEFAULT_SETTINGS.categories;

const SAMPLE_PROJECTS: Project[] = [
	{ name: '00. 青禾主页', shortName: '青禾', path: '项目/00. 青禾主页.md', tags: ['项目', '工作'], status: 'active', created: '2026-11-01', modified: '2026-12-01', aliases: ['QH'] },
	{ name: '开源拆解', shortName: '开源拆解', path: '项目/开源拆解.md', tags: ['个人'], status: 'paused', created: '2026-10-01', modified: '2026-11-15', aliases: [] },
	{ name: '已归档旧案', shortName: '已归档旧案', path: '项目/已归档旧案.md', tags: [], status: 'done', created: '2026-08-01', modified: '2026-10-01', aliases: [] },
];

beforeEach(() => {
	vi.clearAllMocks();
	setLang('zh');
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('findLinkTrigger：识别 [[ 与中文输入法 【【', () => {
	it('光标前有未闭合的 [[ 或 【【 时触发，提取查询词', () => {
		expect(findLinkTrigger('评审材料 [[青禾', 9)).toEqual({ start: 5, end: 9, query: '青禾' });
		expect(findLinkTrigger('评审材料 【【新项', 9)).toEqual({ start: 5, end: 9, query: '新项' });
		expect(findLinkTrigger('[[', 2)).toEqual({ start: 0, end: 2, query: '' });
	});

	it('已闭合、跨行或无触发符号时不触发', () => {
		expect(findLinkTrigger('评审材料 [[青禾]] 后面', 14)).toBeNull();
		expect(findLinkTrigger('评审材料 【【青禾】】', 11)).toBeNull();
		expect(findLinkTrigger('第一行 [[有\n第二行', 11)).toBeNull();
		expect(findLinkTrigger('普通文字', 4)).toBeNull();
	});
});

describe('projectLinkSuggestions：排序、过滤与新建项', () => {
	it('进行中在前、暂停在后、已完成不列，支持短名与别名匹配', () => {
		const all = projectLinkSuggestions(SAMPLE_PROJECTS, CATEGORIES, '');
		expect(all.map((x) => (x.kind === 'project' ? [x.project.shortName, x.color] : ['+', x.name]))).toEqual([
			['青禾', 'blue'],
			['开源拆解', 'orange'],
		]);
		const byAlias = projectLinkSuggestions(SAMPLE_PROJECTS, CATEGORIES, 'qh');
		expect(byAlias.map((x) => (x.kind === 'project' ? x.project.shortName : `create:${x.name}`))).toEqual(['青禾', 'create:qh']);
	});

	it('空库未打字不弹出；打字后仅展示「新建项目」项；已有同名项目不重复出新建', () => {
		expect(projectLinkSuggestions([], CATEGORIES, '')).toEqual([]);
		expect(projectLinkSuggestions([], CATEGORIES, '新计划')).toEqual([{ kind: 'create', name: '新计划' }]);
		expect(projectLinkSuggestions(SAMPLE_PROJECTS, CATEGORIES, '青禾').some((x) => x.kind === 'create')).toBe(false);
		expect(projectLinkSuggestions(SAMPLE_PROJECTS, CATEGORIES, '已归档旧案')).toEqual([]);
	});
});

describe('applyLinkSuggestion & extractPendingNewProjects', () => {
	it('替换 [[ / 【【 为合法链接并吞掉紧跟的闭合括号；新建项回传 createdName', () => {
		const trigger = findLinkTrigger('整理方案 【【青禾】】', 9)!;
		const existing = projectLinkSuggestions(SAMPLE_PROJECTS, CATEGORIES, '青禾')[0]!;
		const r1 = applyLinkSuggestion('整理方案 【【青禾】】', trigger, existing, '项目/00. 青禾主页');
		expect(r1).toEqual({ value: '整理方案 [[项目/00. 青禾主页|青禾]]', caret: '整理方案 [[项目/00. 青禾主页|青禾]]'.length });

		const t2 = findLinkTrigger('约会议 [[二期]]', 8)!;
		const created = { kind: 'create' as const, name: '二期' };
		const r2 = applyLinkSuggestion('约会议 [[二期]]', t2, created);
		expect(r2).toEqual({ value: '约会议 [[二期]]', caret: 10, createdName: '二期' });
	});

	it('只保留最终提交文本里仍然存在的待新建项目名', () => {
		expect(extractPendingNewProjects('做完 [[甲]] 和 [[乙]]', ['甲', '丙'])).toEqual(['甲']);
		expect(extractPendingNewProjects('删掉链接了', ['甲'])).toEqual([]);
	});
});

describe('Actions newProjects：memo / schedule / taskAfter 同事务建项目与冲突提示', () => {
	async function fixture(initial: Record<string, string> = {}) {
		const h = vaultHarness();
		for (const [path, text] of Object.entries(initial)) h.add(path, text);
		const settings = initialSettings('zh', false);
		const index = new TaskIndex(h.app, () => settings);
		const projects = new Projects(h.app);
		const actions = new Actions(h.app, index, () => settings, projects);
		await index.build();
		return { ...h, settings, index, projects, actions };
	}

	it('addMemo（待办/速记）与 addSchedule 同事务建新项目，撤销两步都退', async () => {
		const f = await fixture();
		const daily = '日记/2026年12月/2026-W49/2026-12-04.md';
		expect(await f.actions.addMemo('启动会 [[新项目]]', true, undefined, { newProjects: ['新项目'] })).toBe(true);
		expect(f.contents.has('项目/新项目.md')).toBe(true);
		expect(f.contents.get(daily)).toContain('- [ ] 启动会 [[新项目]]');
		const undo1 = vi.mocked(showToast).mock.calls.at(-1)?.[1];
		await undo1!();
		expect(f.contents.has('项目/新项目.md')).toBe(false);

		expect(await f.actions.addSchedule(TODAY, { start: '10:00', end: '11:00', title: '评审 [[日程项目]]' }, { newProjects: ['日程项目'] })).toBe(true);
		expect(f.contents.has('项目/日程项目.md')).toBe(true);
		expect(f.contents.get(daily)).toContain('- 10:00 - 11:00 评审 [[日程项目]]');
	});

	it('已有同名普通笔记时不覆盖，只挂链接并提示「已有同名笔记，没有新建项目」', async () => {
		const f = await fixture({ '项目/同名.md': '普通笔记内容\n' });
		expect(await f.actions.addTask(TODAY, '看看 [[同名]]', { newProjects: ['同名'] })).toBe(true);
		expect(f.contents.get('项目/同名.md')).toBe('普通笔记内容\n');
		expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toBe('已有同名笔记，没有新建项目');
	});
});
