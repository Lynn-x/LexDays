import { readFileSync } from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import type { Component } from 'svelte';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { setLang } from '../src/i18n';
import { initialSettings, PROJECT_WIDGET_KEYS } from '../src/settings/defaults';
import { projectsOverview, projectsUpcoming } from '../src/stores/projects';
import { vaultHarness } from './support/obsidian';

const TODAY = '2026-12-04';

type ProjectsProps = {
	plugin: LexDaysPlugin;
	tick: number;
	path: string | null;
	creating?: boolean;
	onOpen: (path: string | null) => void;
	onCreating: (on: boolean) => void;
};

let ProjectsView: Component<ProjectsProps>;

async function loadProjectsComponent() {
	if (ProjectsView) return ProjectsView;
	const built = await esbuild.build({
		entryPoints: ['src/views/planner/Projects.svelte'],
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'node',
		conditions: ['svelte', 'node'],
		alias: { obsidian: path.resolve('tests/support/obsidian.ts') },
		plugins: [esbuildSvelte({ compilerOptions: { generate: 'server' } })],
	});
	const code = built.outputFiles[0]!.text;
	const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
	ProjectsView = mod.default as Component<ProjectsProps>;
	return ProjectsView;
}

async function setupVault(files: Record<string, string> = {}) {
	const h = vaultHarness();
	for (const [p, content] of Object.entries(files)) h.add(p, content);
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	await index.build();
	const plugin = {
		app: h.app,
		settings,
		index,
		projects,
		actions,
		openProject: vi.fn(),
	} as unknown as LexDaysPlugin;
	return { ...h, settings, index, projects, actions, plugin, host: { settings, index, projects } };
}

async function renderOverview(plugin: LexDaysPlugin, extra: Partial<ProjectsProps> = {}) {
	const Comp = await loadProjectsComponent();
	return render(Comp, {
		props: {
			plugin,
			tick: plugin.index.version + plugin.projects.version,
			path: null,
			creating: false,
			onOpen: vi.fn(),
			onCreating: vi.fn(),
			...extra,
		},
	}).body.replace(/<!--[\s\S]*?-->/g, '');
}

beforeEach(() => {
	vi.clearAllMocks();
	setLang('zh');
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('Projects.svelte 四段总览版式、优雅降级与写回交互', () => {
	it('只剩已归档的同名文件夹项目时，仍能展开归档分区和访问详情', async () => {
		const path = '项目/归档/青禾/青禾.md';
		const f = await setupVault({ [path]: '## 里程碑\n- [ ] 校稿', '项目/归档/青禾/会议.md': '会议正文' });
		const html = await renderOverview(f.plugin);
		expect(html).toContain('已归档');
		expect(html).toContain('aria-expanded="false"');
		expect(html).not.toContain('还没有项目');
		const detail = await renderOverview(f.plugin, { path });
		expect(detail).toContain('青禾');
		expect(detail).toContain('已归档');
		expect(detail).toContain('校稿');
	});
	it('空项目库：只渲染空状态与新建入口，不出关键数字、图表或近期栏目', async () => {
		const f = await setupVault();
		const html = await renderOverview(f.plugin);
		expect(html).toContain('lp-pj-empty');
		expect(html).toContain('还没有项目');
		expect(html).toContain('新建项目');
		expect(html).not.toContain('lp-pj-overview');
		expect(html).not.toContain('lp-pj-figs');
		expect(html).not.toContain('lp-pj-viz');
	});

	it('稀疏库优雅降级（无日程、无里程碑、无已完成投入）：隐藏近期两栏与占比条，待办归零时关键数字整排收起', async () => {
		const f = await setupVault({
			'项目/青禾.md': '---\ntype: 项目\ntags: ["工作"]\n状态: 进行中\n---\n\n> [!info] 定位\n> **核心目标**一句话\n',
			'项目/读书.md': '---\ntype: 项目\n状态: 进行中\n---\n',
			'日记/2026-12-04.md': '## 待办\n- [ ] 约技术对接口 [[青禾]] 📅 2026-12-07\n',
		});
		const html = await renderOverview(f.plugin);
		// ① 关键数字只出非零项：「进行中 2」+「未完成的待办 1」
		expect(html).toContain('lp-pj-figs');
		expect(html).toContain('进行中');
		expect(html).toContain('未完成的待办');
		expect(html).not.toContain('本周活跃');
		// ② 趋势图保留空柱位并独占整行，占比条和胶囊切换都不出
		expect(html).toContain('lp-pj-trend');
		expect(html).not.toContain('lp-pj-share');
		expect(html).not.toContain('is-pair');
		expect(html).not.toContain('lp-pj-pills');
		// ③ 无里程碑、无日程时整段不出现，不占空框
		expect(html).not.toContain('lp-pj-up');
		expect(html).not.toContain('近期里程碑');
		expect(html).not.toContain('近期日程');
		// ④ 项目条目：目标净文本去星号，下一条待办直接展示，按钮不嵌套复选框
		expect(html).toContain('>核心目标一句话<');
		expect(html).toContain('lp-pj-next');
		expect(html).toContain('约技术对接口');
		expect(html).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?<input\b[^>]*type="checkbox"/);

		// 若连未完成的待办也是 0，只剩「进行中」一项，关键数字整排收起避免与分区标题重复
		const emptyProjectsOnly = await setupVault({
			'项目/青禾.md': '---\ntype: 项目\n状态: 进行中\n---\n',
		});
		const minimal = await renderOverview(emptyProjectsOnly.plugin);
		expect(minimal).not.toContain('lp-pj-figs');
	});

	it('演示级完整数据：五项关键数字、对开堆叠柱与占比去重、近期两栏展开与去重圆点、分段/连续里程碑条与七开关独立显隐', async () => {
		const f = await setupVault({
			'项目/01. 青禾主页.md': [
				'---', 'type: 项目', 'project: 青禾', 'tags: ["工作"]', '状态: 进行中', '截止: 2026-12-20', '---',
				'按时完成花园展览布置',
				'## 里程碑',
				'- [x] 原型验证 📅 2026-11-25 ✅ 2026-11-25',
				'- [ ] 接口联调 📅 2026-12-01',
				'- [ ] 一期交付 📅 2026-12-15',
				'- [ ] 二期灰度 📅 2026-12-18',
			].join('\n'),
			'项目/长线项目.md': [
				'---', 'type: 项目', 'tags: ["生活"]', '状态: 进行中', '截止: 2026-12-25', '---',
				'## 里程碑',
				...Array.from({ length: 9 }, (_, i) => `- [${i < 2 ? 'x' : ' '}] 节点${i + 1} 📅 2026-12-${String(10 + i).padStart(2, '0')}${i < 2 ? ' ✅ 2026-12-01' : ''}`),
			].join('\n'),
			'项目/已暂停.md': '---\ntype: 项目\n状态: 暂停\n---\n',
			'日记/2026-12-04.md': [
				'## 日程',
				'- 14:00 - 15:30 联合评审 #重点 [[青禾]] [[长线项目]]',
				'## 待办',
				'- [x] 跑通鉴权 [[青禾]] ✅ 2026-12-04',
				'- [ ] 补齐压测脚本 [[青禾]] 📅 2026-12-02',
			].join('\n'),
		});

		const html = await renderOverview(f.plugin);
		// ① 五个关键数字齐全；点号两侧带正常空格不粘连；占比条右上角只留「近 30 天」，不重复合计
		for (const label of ['进行中', '未完成的待办', '完成待办', '投入时长', '本周活跃']) expect(html).toContain(label);
		expect(html).toContain('<span class="lp-pj-fig-span"> · 近 30 天</span>');
		expect(html).toContain('<span class="lp-pj-viz-note">近 30 天</span>');

		// ② 对开图表、切换胶囊、堆叠柱分段（青禾 + 长线项目两段，中间留 1 单位缝）
		expect(html).toContain('lp-pj-viz is-pair');
		expect(html).toContain('lp-pj-pills');
		expect(html.match(/class="lp-pj-stack-seg /g)?.length).toBeGreaterThanOrEqual(2);

		// ③ 近期里程碑共 12 条（青禾 3 + 长线 7 + 两个截止日），先出前 6 条并给「还有 6 个」；近期日程联合评审只出 1 条、去项目尾链、带 2 枚项目圆点
		expect(html).toContain('还有 6 个');
		expect(html.match(/>联合评审/g)).toHaveLength(1);
		expect(html).not.toContain('联合评审 青禾');
		expect(html.match(/class="lp-pdot /g)).toHaveLength(2);

		// ④ 里程碑 ≤ 8 用分段条 is-steps，> 8 退回连续进度条
		expect(html).toContain('lp-pj-bar is-steps');
		expect(html).toContain('--lp-n: 4');
		expect(html).toContain('aria-valuemax="9"');
		expect(html).not.toContain('--lp-n: 9');

		// 关掉关键数字后，占比条右上角恢复显示总计
		f.settings.projectWidgets.overviewFigures = false;
		const noFigs = await renderOverview(f.plugin);
		expect(noFigs).not.toContain('lp-pj-figs');
		expect(noFigs).toMatch(/lp-pj-viz-note">近 30 天 · [\d.]+ 小时</);

		// 七个总览模块全部关闭后，各模块干净隐藏，只留项目条目基础信息
		for (const k of PROJECT_WIDGET_KEYS) f.settings.projectWidgets[k] = false;
		const bare = await renderOverview(f.plugin);
		for (const cls of ['lp-pj-figs', 'lp-pj-trend', 'lp-pj-share', 'lp-pj-up', 'lp-pj-next', 'lp-pj-spark']) {
			expect(bare).not.toContain(cls);
		}
		expect(bare).toContain('青禾');
	});

	it('勾选下一条待办与近期里程碑：精准单行写回、自动推进下一条、再点原样复原', async () => {
		const dailyRaw = [
			'## 待办',
			'- [ ] 第一条过期任务 [[青禾]] 📅 2026-12-01',
			'- [ ] 第二条待办任务 [[青禾]] 📅 2026-12-08',
			'- [ ] 无关笔记行不许动',
		].join('\n');
		const projectRaw = [
			'---', 'type: 项目', 'tags: ["工作"]', '状态: 进行中', '---',
			'## 里程碑',
			'- [ ] 首期里程碑 📅 2026-12-10',
		].join('\n');
		const f = await setupVault({
			'项目/青禾.md': projectRaw,
			'日记/2026-12-04.md': dailyRaw,
		});

		// 1. 勾选项目行里的「下一条待办」→ 原行变 [x]，下一条自动推进到第二条，再次 toggle 原样恢复
		const firstNext = projectsOverview(f.host, TODAY).active[0]!.next!;
		expect(firstNext.description).toBe('第一条过期任务 [[青禾]]');
		await f.actions.toggle(firstNext);
		expect(f.contents.get('日记/2026-12-04.md')).toBe(
			dailyRaw.replace('- [ ] 第一条过期任务 [[青禾]] 📅 2026-12-01', `- [x] 第一条过期任务 [[青禾]] 📅 2026-12-01 ✅ ${TODAY}`),
		);
		const afterFirst = projectsOverview(f.host, TODAY).active[0]!;
		expect(afterFirst.next?.description).toBe('第二条待办任务 [[青禾]]');
		expect(await renderOverview(f.plugin)).toContain('第二条待办任务');

		// 再点一次撤销回未完成
		const toggledTask = f.index.tasksOn('2026-12-01').find((t) => t.description.includes('第一条过期任务'))!;
		await f.actions.toggle(toggledTask);
		expect(f.contents.get('日记/2026-12-04.md')).toBe(dailyRaw);
		expect(projectsOverview(f.host, TODAY).active[0]!.next?.description).toBe('第一条过期任务 [[青禾]]');

		// 2. 勾选「近期里程碑」里的节点 → 项目笔记该行变 [x]，从近期里程碑列表移出，里程碑计数加一
		const msTask = projectsUpcoming(f.host, TODAY)[0]!.node.task!;
		expect(msTask.description).toBe('首期里程碑');
		await f.actions.toggle(msTask);
		expect(f.contents.get('项目/青禾.md')).toBe(
			projectRaw.replace('- [ ] 首期里程碑 📅 2026-12-10', `- [x] 首期里程碑 📅 2026-12-10 ✅ ${TODAY}`),
		);
		expect(projectsUpcoming(f.host, TODAY)).toHaveLength(0);
		expect(projectsOverview(f.host, TODAY).active[0]!.milestones).toEqual({ done: 1, total: 1 });
	});

	it('版式硬禁令与三处联动接线守卫：严禁圆角卡片与左粗竖条，堆叠柱/占比条/图例共用同一 focus', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		const svelte = readFileSync('src/views/planner/Projects.svelte', 'utf8');

		// .lp-pj-row 不得出现圆角卡片边框，也不得用 ::before 画左粗竖条
		const rowRule = css.slice(css.indexOf('\n.lp-pj-row {'), css.indexOf('}', css.indexOf('\n.lp-pj-row {')));
		expect(rowRule).not.toMatch(/border-radius|box-shadow/);
		expect(css).not.toMatch(/\.lp-pj-row::before/);

		// 堆叠柱段、占比条段、图例按钮三处均绑定同一个 focus 状态与 onOpen 跳转
		for (const cls of ['lp-pj-stack-seg', 'lp-pj-share-seg', 'lp-pj-share-item']) {
			const at = svelte.indexOf(cls);
			expect(at, cls).toBeGreaterThan(-1);
			const block = svelte.slice(at, at + 520);
			expect(block, cls).toContain('focus !== null && focus !== seg.projectPath');
			expect(block, cls).toContain('focus = seg.projectPath');
			expect(block, cls).toContain('onOpen(seg.projectPath)');
		}
	});
});
