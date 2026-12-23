import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginManifest, TFile } from 'obsidian';

const { unmountSpy, mountedPickers, mountedStages } = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T) => value);
	return {
		unmountSpy: vi.fn(),
		mountedPickers: [] as { props: Record<string, unknown>; setValue: ReturnType<typeof vi.fn> }[],
		mountedStages: [] as { target: unknown; props: Record<string, unknown>; html: string }[],
	};
});

vi.mock('svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('svelte')>();
	return {
		...actual,
		mount: (component: unknown, options: { target: { innerHTML?: string; createDiv?: (o?: { cls?: string }) => { innerHTML?: string } }; props?: Record<string, unknown> }) => {
			const props = options.props ?? {};
			const html = (render as (c: unknown, o: { props: Record<string, unknown> }) => { body: string })(component, { props }).body.replace(/<!--[\s\S]*?-->/g, '');
			if (typeof options.target.createDiv === 'function') {
				options.target.createDiv({ cls: 'svelte-ssr-mount' }).innerHTML = html;
			} else {
				options.target.innerHTML = (options.target.innerHTML ?? '') + html;
			}
			const setValue = vi.fn();
			if ('onPick' in props) mountedPickers.push({ props, setValue });
			if ('page' in props) mountedStages.push({ target: options.target, props, html });
			return { __ssr: html, setValue, focus: vi.fn() };
		},
		unmount: (...args: unknown[]) => {
			unmountSpy(...args);
			return Promise.resolve();
		},
	};
});
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/appearance', () => ({ applyAppearance: vi.fn(), clearAppearance: vi.fn() }));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));

import LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { ExportService } from '../src/data/export/service';
import { TaskIndex } from '../src/data/index';
import { Projects } from '../src/data/projects';
import { ExportError, pagesFor, type ExportPage } from '../src/domain/exportPages';
import { setLang, showLunarDates } from '../src/i18n';
import { initialSettings } from '../src/settings/defaults';
import { loadWeeklyNote } from '../src/stores/week';
import { loadMonthlyGoals } from '../src/stores/month';
import { loadYearNotes } from '../src/stores/year';
import { createStageRenderer, ExportModal } from '../src/views/ExportModal';
import ExportStage from '../src/views/export/ExportStage.svelte';
import { PlannerView } from '../src/views/PlannerView';
import { Menu, MockElement, vaultHarness } from './support/obsidian';

const TODAY = '2026-12-09';

async function setupVault() {
	const h = vaultHarness();
	const settings = initialSettings('zh', false);
	settings.folderLayout = 'flat';
	settings.weeklyFolder = '周记';
	settings.monthlyFolder = '月记';
	h.add('项目/01 星河主页.md', [
		'---',
		'type: 项目',
		'tags: ["工作"]',
		'状态: 进行中',
		'截止: 2026-12-25',
		'---',
		'## 目标',
		'发布导出引擎与只读舞台',
		'',
		'## 里程碑',
		'- [ ] 前端弹窗定稿 📅 2026-12-12',
		'- [x] 核心栅格引擎 ✅ 2026-12-01 📅 2026-12-01',
		'- [x] 分页命名规则 ✅ 2026-11-20 📅 2026-11-20',
	].join('\n'));
	h.add('项目/02 远山主页.md', '---\ntype: 项目\n状态: 暂停\n---\n## 目标\n第二阶段调研\n');
	h.add('项目/03 归档主页.md', '---\ntype: 项目\n状态: 已完成\n---\n## 目标\n早期原型\n');
	// 超过 6 个月的历史记录，验证项目详情只读导出不截断 3 个月以前的历史
	h.add('日记/2026-04-10.md', '## 待办\n- [x] 四月立项归档 [[01 星河主页]] ✅ 2026-04-10 📅 2026-04-10\n');
	// 单日 6 条待办（超过月视图常规 4 条上限），验证月视图导出取消 +n 折叠
	h.add('日记/2026-12-09.md', [
		'---',
		'tags: ["期间/冲刺周"]',
		'心情: 5',
		'---',
		'## 待办',
		'- [ ] 待办一 [[01 星河主页]] 📅 2026-12-09',
		'- [ ] 待办二 📅 2026-12-09',
		'- [ ] 待办三 📅 2026-12-09',
		'- [ ] 待办四 📅 2026-12-09',
		'- [ ] 待办五 📅 2026-12-09',
		'- [x] 09:00 - 10:00 待办六 [[01 星河主页]] ✅ 2026-12-09 📅 2026-12-09',
		'',
		'## 日程',
		'- 14:00 - 15:30 设计走查 [[01 星河主页]]',
		'',
		'## 快速笔记',
		'- 11:20 记录一条手账速记',
		'',
		'## 今日总结',
		'导出舞台完整展开无滚动条。',
	].join('\n'));
	h.add('周记/2026-W50.md', '## 本周重点\n- 完成导出弹窗\n- 验证双语门禁\n');
	h.add('月记/2026-12.md', [
		'## 本月目标',
		'- [[01 星河主页]]',
		'- 目标二',
		'- 目标三',
		'- 目标四（导出不截断）',
	].join('\n'));
	for (let i = 1; i <= 4; i++) {
		h.add(`习惯/习惯${i}.md`, '---\n频率: 每天\n开始: 2026-11-01\n显示在侧栏: true\n---\n');
	}

	const index = new TaskIndex(h.app, () => settings);
	const projects = new Projects(h.app);
	const actions = new Actions(h.app, index, () => settings, projects);
	const exporter = new ExportService(h.app, () => settings.weekStart);
	await index.build();
	const plugin = {
		app: h.app,
		settings,
		index,
		projects,
		actions,
		exporter,
		showLunar: () => showLunarDates(settings.showLunar),
		onRefresh: () => () => {},
		openProject: vi.fn(),
		openSettings: vi.fn(),
		startTour: vi.fn(),
		saveSettings: vi.fn(async () => {}),
	} as unknown as LexDaysPlugin;

	return { ...h, settings, index, projects, actions, exporter, plugin };
}

function rowByName(modal: ExportModal, label: string): MockElement {
	const items = (modal.contentEl as unknown as MockElement).querySelectorAll('.setting-item');
	const hit = items.find((item) => item.querySelector('.setting-item-name')?.textContent === label);
	if (!hit) throw new Error(`Missing setting row: ${label}`);
	return hit;
}

beforeEach(() => {
	vi.clearAllMocks();
	mountedPickers.length = 0;
	mountedStages.length = 0;
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(2026, 11, 9, 12));
	setLang('zh');
	vi.stubGlobal('activeDocument', {});
	vi.stubGlobal('window', {
		matchMedia: () => ({ matches: true }),
		setInterval: vi.fn(() => 1),
		setTimeout: vi.fn(() => 1),
		clearTimeout: vi.fn(),
		requestAnimationFrame: vi.fn(),
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	setLang('zh');
});

describe('ExportModal 智能预选、状态联动、行内校验与导出调用', () => {
	it('兼容宿主 Modal 的只读 doc 属性，不覆盖宿主文档', async () => {
		const f = await setupVault();
		const modal = new ExportModal(f.plugin, { doc: {} as Document });
		expect((modal as unknown as { readonly doc: Document }).doc).toBe(activeDocument);
		modal.open();
		expect(modal.effectiveFormat()).toBe('png');
		modal.close();
	});
	it('周和期间透传用户周日起始设置，也接受外部 firstDay 上下文', async () => {
		const f = await setupVault();
		f.settings.weekStart = 0;
		const week = new ExportModal(f.plugin, { mode: 'week', date: TODAY });
		expect(week.buildScope()).toMatchObject({ kind: 'week', weekStart: 0 });
		const range = new ExportModal(f.plugin, { mode: 'five', date: TODAY });
		expect(range.buildScope()).toMatchObject({ kind: 'range', weekStart: 0 });
		const override = new ExportModal(f.plugin, { mode: 'week', date: TODAY, firstDay: 1 });
		expect(override.buildScope()).toMatchObject({ kind: 'week', weekStart: 1 });
	});
	it('按当前手账视图智能预选（周八格/时间轴、月、项目详情、项目总览、五年）并在总览/详情均可切换具体项目', async () => {
		const f = await setupVault();

		// 1. 周视图（时间轴）→ 本周（沿用 timeline）
		const weekModal = new ExportModal(f.plugin, { mode: 'week', date: TODAY, weekStyle: 'timeline' });
		weekModal.open();
		expect(weekModal.buildScope()).toEqual({ kind: 'week', date: TODAY, weekStyle: 'timeline', weekStart: 1 });
		expect(weekModal.effectiveFormat()).toBe('png');
		expect(rowByName(weekModal, '开始').hidden).toBe(true);
		expect(rowByName(weekModal, '格式').hidden).toBe(false);
		weekModal.close();

		// 2. 月视图 → 本月
		const monthModal = new ExportModal(f.plugin, { mode: 'month', date: '2026-12-18' });
		monthModal.open();
		expect(monthModal.buildScope()).toEqual({ kind: 'month', date: '2026-12-18' });
		monthModal.close();

		// 2.5 年视图 → 本年（PNG 与 PDF 均可选，不展开日期范围行）
		const yearModal = new ExportModal(f.plugin, { mode: 'year', date: '2026-12-18' });
		yearModal.open();
		expect(yearModal.buildScope()).toEqual({ kind: 'year', date: '2026-12-18' });
		expect(yearModal.effectiveFormat()).toBe('png');
		expect(rowByName(yearModal, '开始').hidden).toBe(true);
		expect(rowByName(yearModal, '格式').querySelector('select')!.disabled).toBe(false);
		yearModal.selectFormat('pdf');
		expect(yearModal.effectiveFormat()).toBe('pdf');
		yearModal.close();

		// 3. 项目详情页 → 这个项目（同时可在下拉切到项目总览或别的项目）
		const detailModal = new ExportModal(f.plugin, { mode: 'projects', date: TODAY, project: '项目/01 星河主页.md' });
		detailModal.open();
		expect(detailModal.buildScope()).toEqual({ kind: 'project', projectPath: '项目/01 星河主页.md', projectName: '星河' });
		const detailSelect = rowByName(detailModal, '内容').querySelector('select')!;
		detailSelect.change!('project-overview');
		expect(detailModal.buildScope()).toEqual({ kind: 'project', projectOverview: true });
		detailSelect.change!('project:项目/02 远山主页.md');
		expect(detailModal.buildScope()).toEqual({ kind: 'project', projectPath: '项目/02 远山主页.md', projectName: '远山' });
		detailModal.close();

		// 4. 项目总览页 → 项目总览（下拉包含库内各具体项目）
		const overviewModal = new ExportModal(f.plugin, { mode: 'projects', date: TODAY, project: null });
		overviewModal.open();
		expect(overviewModal.buildScope()).toEqual({ kind: 'project', projectOverview: true });
		const optionLabels = rowByName(overviewModal, '内容').querySelectorAll('option').map((o) => o.textContent);
		expect(optionLabels).toEqual(['本周', '本月', '本年', '项目总览', '项目 星河', '项目 远山', '项目 归档', '日期范围', '全年计划本 PDF']);
		overviewModal.close();

		// 5. 五年视图 → 日期范围（自动展开开始/结束/页面，保留置灰的格式行显示 PDF；切回单页后恢复原格式与可选状态）
		const fiveModal = new ExportModal(f.plugin, { mode: 'five', date: '2026-12-09', weekStyle: 'grid' });
		fiveModal.open();
		expect(fiveModal.buildScope()).toEqual({
			kind: 'range',
			startDate: '2026-12-01',
			endDate: '2026-12-31',
			includeWeeks: true,
			includeMonths: true,
			weekStyle: 'grid',
			weekStart: 1,
		});
		expect(fiveModal.effectiveFormat()).toBe('pdf');
		expect(rowByName(fiveModal, '开始').hidden).toBe(false);
		expect(rowByName(fiveModal, '结束').hidden).toBe(false);
		expect(rowByName(fiveModal, '页面').hidden).toBe(false);
		const fiveFormatRow = rowByName(fiveModal, '格式');
		const fiveFormatSelect = fiveFormatRow.querySelector('select')!;
		expect(fiveFormatRow.hidden).toBe(false);
		expect(fiveFormatSelect.value).toBe('pdf');
		expect(fiveFormatSelect.disabled).toBe(true);
		fiveModal.selectContent('week');
		expect(fiveFormatSelect.value).toBe('png');
		expect(fiveFormatSelect.disabled).toBe(false);
		fiveModal.close();
	});

	it('翻页到非当前周、月或年时，内容选项按 settings.weekStart 动态显示对应周标题、年月标题或年份标题', async () => {
		const f = await setupVault();
		const labelsOf = (modal: ExportModal) =>
			rowByName(modal, '内容').querySelectorAll('option').slice(0, 3).map((o) => o.textContent);

		// 翻到同年 11 月：周与月用所看周/月标题，年份仍为「本年」
		const novModal = new ExportModal(f.plugin, { mode: 'week', date: '2026-11-15' });
		novModal.open();
		expect(labelsOf(novModal)).toEqual(['2026 年 11 月 9 日 – 15 日', '2026 年 11 月', '本年']);
		novModal.close();

		// 翻到往年 2025：年选项显示「2025 年」（英文显示「2025」）
		const pastYearModal = new ExportModal(f.plugin, { mode: 'year', date: '2025-06-15' });
		pastYearModal.open();
		expect(pastYearModal.buildScope()).toEqual({ kind: 'year', date: '2025-06-15' });
		expect(labelsOf(pastYearModal)).toEqual(['2025 年 6 月 9 日 – 15 日', '2025 年 6 月', '2025 年']);
		pastYearModal.close();
		setLang('en');
		const pastYearEn = new ExportModal(f.plugin, { mode: 'year', date: '2025-06-15' });
		pastYearEn.open();
		expect(rowByName(pastYearEn, 'Content').querySelectorAll('option')[2]?.textContent).toBe('2025');
		pastYearEn.close();
		setLang('zh');

		// 2026-12-06（周日），今天是 2026-12-09（周三）：
		// 周一开头用户看 12-06 属于上周，月仍是本月；周日开头用户看 12-06 正好属于本周
		f.settings.weekStart = 1;
		const monStartModal = new ExportModal(f.plugin, { mode: 'week', date: '2026-12-06' });
		monStartModal.open();
		expect(labelsOf(monStartModal)).toEqual(['2026 年 11 月 30 日 – 12 月 6 日', '本月', '本年']);
		monStartModal.close();

		f.settings.weekStart = 0;
		const sunStartModal = new ExportModal(f.plugin, { mode: 'week', date: '2026-12-06' });
		sunStartModal.open();
		expect(labelsOf(sunStartModal)).toEqual(['本周', '本月', '本年']);
		sunStartModal.close();
	});

	it('行内即时校验：日期倒置、超过 12 个月、未勾选页面类型时提示并置灰导出，修正后恢复', async () => {
		const f = await setupVault();
		const modal = new ExportModal(f.plugin, { mode: 'five', date: TODAY });
		modal.open();
		const cta = (modal.contentEl as unknown as MockElement).querySelector('.mod-cta')!;
		const endRow = rowByName(modal, '结束');
		const pagesRow = rowByName(modal, '页面');

		expect(cta.disabled).toBe(false);
		expect(mountedPickers).toHaveLength(2);

		// 通过挂载的 DatePicker 回调把结束日期改到开始日期之前
		const [startPicker, endPicker] = mountedPickers;
		(startPicker!.props.onPick as (d: string) => void)('2026-12-20');
		(endPicker!.props.onPick as (d: string) => void)('2026-12-05');
		expect(endRow.querySelector('.setting-item-description')?.textContent).toBe('结束日期早于开始日期');
		expect(endRow.querySelector('.setting-item-description')?.className).toContain('lp-export-error');
		expect(cta.disabled).toBe(true);

		// 超过 12 个自然月
		(startPicker!.props.onPick as (d: string) => void)('2026-01-15');
		(endPicker!.props.onPick as (d: string) => void)('2027-01-01');
		expect(endRow.querySelector('.setting-item-description')?.textContent).toBe('最多导出 12 个月');
		expect(cta.disabled).toBe(true);

		// 恢复合法日期，改为取消全部页面勾选
		(startPicker!.props.onPick as (d: string) => void)('2026-12-01');
		(endPicker!.props.onPick as (d: string) => void)('2026-12-31');
		expect(endRow.querySelector('.setting-item-description')?.textContent).toBe('');
		expect(cta.disabled).toBe(false);

		const checks = pagesRow.querySelectorAll('input');
		expect(checks).toHaveLength(2);
		checks[0]!.checked = false;
		checks[0]!.dispatch('change');
		checks[1]!.checked = false;
		checks[1]!.dispatch('change');
		expect(pagesRow.querySelector('.setting-item-description')?.textContent).toBe('请至少选择一种页面');
		expect(cta.disabled).toBe(true);

		// 重新勾上「月」后立刻恢复可导出
		checks[1]!.checked = true;
		checks[1]!.dispatch('change');
		expect(pagesRow.querySelector('.setting-item-description')?.textContent).toBe('');
		expect(cta.disabled).toBe(false);
		modal.close();
	});

	it('导出失败保留原始异常并在窗口显示简短原因', async () => {
		const f = await setupVault();
		const modal = new ExportModal(f.plugin, { date: TODAY });
		modal.open();
		const error = new Error('Failed to fetch');
		vi.spyOn(f.exporter, 'run').mockRejectedValueOnce(error);
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			expect(await modal.submit()).toBe(false);
			expect(log).toHaveBeenCalledWith('[LexDays] Export failed:', error);
			expect(rowByName(modal, '格式').querySelector('.setting-item-description')?.textContent).toBe('无法导出此页面：无法读取图片或字体');
		} finally { log.mockRestore(); }
	});

	it('执行中置灰防连点（导出中…），TOO_TALL_FOR_PNG 引导切换 PDF，成功后自动关窗', async () => {
		const f = await setupVault();
		const modal = new ExportModal(f.plugin, { mode: 'projects', date: TODAY, project: '项目/01 星河主页.md' });
		modal.open();
		const cta = (modal.contentEl as unknown as MockElement).querySelector('.mod-cta')!;
		const formatRow = rowByName(modal, '格式');
		const formatSelect = formatRow.querySelector('select')!;
		const closeSpy = vi.spyOn(modal, 'close');

		// 第一次：导出超长 PNG 触发 TOO_TALL_FOR_PNG
		let rejectFirst!: (reason: unknown) => void;
		const runSpy = vi.spyOn(f.exporter, 'run').mockImplementationOnce(
			() => new Promise<TFile>((_, reject) => { rejectFirst = reject; }),
		);
		const firstRun = cta.click!();
		expect(cta.textContent).toBe('导出中…');
		expect(cta.disabled).toBe(true);
		// 连点被拦截
		await modal.submit();
		expect(runSpy).toHaveBeenCalledOnce();

		rejectFirst(new ExportError('TOO_TALL_FOR_PNG'));
		await firstRun;
		expect(closeSpy).not.toHaveBeenCalled();
		expect(cta.textContent).toBe('导出');
		expect(formatRow.querySelector('.setting-item-description')?.textContent).toBe('内容太长，请选 PDF');
		expect(cta.disabled).toBe(true);

		// 切换到 PDF 后错误即刻消失、按钮恢复可点，再次点击成功导出并自动关窗
		formatSelect.change!('pdf');
		expect(formatRow.querySelector('.setting-item-description')?.textContent).toBe('');
		expect(cta.disabled).toBe(false);

		runSpy.mockResolvedValueOnce({ path: '附件/项目 星河.pdf' } as TFile);
		await cta.click!();
		expect(runSpy).toHaveBeenLastCalledWith(
			{ kind: 'project', projectPath: '项目/01 星河主页.md', projectName: '星河' },
			'pdf',
			expect.any(Function),
		);
		expect(closeSpy).toHaveBeenCalledOnce();
	});

	it('命令面板 export-planner 与 PlannerView 上下文联动，无手账视图时回退预选本周', async () => {
		const h = vaultHarness();
		let activePlanner: PlannerView | null = null;
		Object.assign(h.rawApp.workspace, {
			getActiveViewOfType: () => activePlanner,
			getLeavesOfType: () => (activePlanner ? [{ view: activePlanner }] : []),
		});
		const plugin = new LexDaysPlugin(h.app, {} as PluginManifest);
		vi.mocked(plugin.addRibbonIcon).mockReturnValue({} as HTMLElement);
		vi.spyOn(plugin, 'openToday').mockResolvedValue();
		await plugin.onload();

		const exportCmd = vi.mocked(plugin.addCommand).mock.calls
			.map(([cmd]) => cmd)
			.find((cmd) => cmd.id === 'export-planner');
		expect(exportCmd?.name).toBe('导出手账…');

		const openSpy = vi.spyOn(ExportModal.prototype, 'open');
		let openedModal: ExportModal | null = null;
		openSpy.mockImplementation(function (this: ExportModal) { openedModal = this; });

		// 未打开手账视图 → 默认本周
		await exportCmd!.callback!();
		expect(openedModal!.buildScope()).toEqual({ kind: 'week', date: TODAY, weekStyle: plugin.settings.weekStyle, weekStart: plugin.settings.weekStart });

		// 激活的手账视图处于月视图 → 智能预选本月
		const view = new PlannerView({} as never, plugin);
		view.date = '2026-11-15';
		view.mode = 'month';
		activePlanner = view;
		await exportCmd!.callback!();
		expect(openedModal!.buildScope()).toEqual({ kind: 'month', date: '2026-11-15' });

		// 激活的手账视图处于年视图 → 智能预选所看年份
		view.date = '2025-08-20';
		view.mode = 'year';
		await exportCmd!.callback!();
		expect(openedModal!.buildScope()).toEqual({ kind: 'year', date: '2025-08-20' });

		// 顶栏「更多」菜单包含「导出…」
		const Planner = (await import('../src/views/planner/Planner.svelte')).default;
		const plannerHtml = render(Planner, {
			props: { plugin, view, initial: TODAY, initialMode: 'week', onDate: vi.fn() },
		}).body;
		expect(plannerHtml).toContain('aria-label="更多"');
		void Menu;
	});
});

describe('ExportStage 离屏只读完整展开与 createStageRenderer 生命周期', () => {
	const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
	const noPeriodicActions = (html: string) => {
		for (const text of ['添加本周重点', '打开周记', '本周重点可能在', '存储设置', '打开月记']) expect(html).not.toContain(text);
		expect(html).not.toMatch(/<(?:button|input\b[^>]*type="text")\b/);
		expect(html).not.toContain('aria-readonly="false"');
		for (const input of html.matchAll(/<input\b[^>]*type="checkbox"[^>]*>/g)) expect(input[0]).toContain('disabled');
	};

	it.each(['grid', 'timeline'] as const)('#89 × #92：%s 导出经真实预加载显示普通段落/列表/勾选重点与全部月目标，零写回和动作入口', async (weekStyle) => {
		const f = await setupVault();
		f.settings.weekStart = 0;
		f.contents.set('周记/2026-W50.md', '## 本周重点\n手写段落重点\n- 列表重点\n- [x] 已完成重点\n### 其他\n不应显示的重点\n');
		f.contents.set('月记/2026-12.md', '## 本月目标\n手写段落目标\n- 列表目标\n- [x] 已完成目标\n第四条普通段落目标\n### 其他\n不应显示的目标\n');
		const before = new Map(f.contents);
		const process = vi.spyOn(f.rawApp.vault, 'process');
		const create = vi.spyOn(f.rawApp.vault, 'create');
		f.cachedRead.mockClear();
		vi.spyOn(f.exporter, 'createContainer').mockImplementation(async () => ({ element: new MockElement('div') as unknown as HTMLElement, dispose: vi.fn() }));
		const result = await createStageRenderer(f.plugin, {} as Document)(pagesFor({ kind: 'range', startDate: '2026-12-07', endDate: '2026-12-13', includeMonths: true, includeWeeks: true, weekStyle }), 'light');
		const [month, week] = mountedStages;
		for (const text of ['手写段落重点', '列表重点', '已完成重点']) expect(week!.html).toContain(text);
		for (const text of ['手写段落目标', '列表目标', '已完成目标', '第四条普通段落目标']) expect(month!.html).toContain(text);
		for (const stage of mountedStages) {
			noPeriodicActions(stage.html);
			expect(stage.html).toContain('is-done');
			expect(stage.html).not.toContain('不应显示');
		}
		if (weekStyle === 'timeline') expect(week!.html.indexOf('lp-tl2-week')).toBeLessThan(week!.html.indexOf('手写段落重点'));
		expect(f.cachedRead.mock.calls.map(([file]) => file.path)).toEqual(['月记/2026-12.md', '周记/2026-W50.md']);
		expect(f.contents).toEqual(before);
		expect(f.settings.weekStart).toBe(0);
		expect(process).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
		await result.dispose();
	});

	it.each(['grid', 'timeline'] as const)('#89 × #92：%s 空态导出隐藏添加链，不读取其他同周文件', async (weekStyle) => {
		const f = await setupVault();
		f.contents.set('周记/2026-W50.md', '## 本周重点\n');
		f.add('归档/2026-w50.md', '## 本周重点\n错位正文不应读取\n');
		f.cachedRead.mockClear();
		vi.spyOn(f.exporter, 'createContainer').mockImplementation(async () => ({ element: new MockElement('div') as unknown as HTMLElement, dispose: vi.fn() }));
		const result = await createStageRenderer(f.plugin, {} as Document)(pagesFor({ kind: 'week', date: TODAY, weekStyle }), 'current');
		expect(mountedStages[0]!.props.initialWeekly).toEqual({ expectedWeeklyPath: '周记/2026-W50.md', weeklyNoteExists: true, focusEntries: [], summary: '' });
		noPeriodicActions(mountedStages[0]!.html);
		expect(mountedStages[0]!.html).not.toContain('归档/');
		expect(f.cachedRead.mock.calls.map(([file]) => file.path)).toEqual(['周记/2026-W50.md']);
		await result.dispose();
	});

	it.each([0, 1] as const)('跨年周的标题与预加载重点共同遵循 weekStart=%s，显式设置不串周', async (firstDay) => {
		const f = await setupVault();
		f.settings.weekStart = 0;
		f.add('周记/2026-W53.md', '## 本周重点\n跨年本周重点\n');
		f.add('周记/2027-W01.md', '## 本周重点\n下一周的重点\n');
		const page = pagesFor({ kind: 'week', date: '2027-01-03', weekStyle: 'timeline', weekStart: firstDay })[0]!;
		vi.spyOn(f.exporter, 'createContainer').mockImplementation(async () => ({ element: new MockElement('div') as unknown as HTMLElement, dispose: vi.fn() }));
		const result = await createStageRenderer(f.plugin, {} as Document)([page], 'current');
		expect(mountedStages[0]!.props.initialWeekly).toMatchObject({ expectedWeeklyPath: firstDay === 1 ? '周记/2026-W53.md' : '周记/2027-W01.md' });
		const html = mountedStages[0]!.html;
		expect(html).toContain(firstDay === 1 ? '第 53 周' : '第 1 周');
		expect(html).toContain(firstDay === 1 ? '跨年本周重点' : '下一周的重点');
		expect(html).not.toContain(firstDay === 1 ? '下一周的重点' : '跨年本周重点');
		noPeriodicActions(html);
		expect(f.settings.weekStart).toBe(0);
		await result.dispose();
	});

	it('时间轴导出每条日程只续排一次，完整列出窄列普通日程、长标题与所有区间', async () => {
		const f = await setupVault();
		const name = '汇总本季度全部跨部门产品需求'.repeat(12);
		f.add('日记/2026-12-10.md', '## 日程\n- 09:00-09:45 阅读 (实 16:30-17:10)\n- 09:05-09:40 访谈\n- 10:00-11:30 ' + name + ' (实 10:05-10:30, 10:40-11:05)\n- 10:20-11:45 需求评审\n- 10:50-11:15 临时电话 #工作\n- 07:05-07:06 自由专注');
		await f.plugin.index.build();
		const page = pagesFor({ kind: 'week', date: TODAY, weekStyle: 'timeline', weekStart: 1 })[0]!;
		const html = clean(render(ExportStage, { props: { plugin: f.plugin, page, readonly: true } }).body);
		const details = html.split('class="lp-focus-detail"').slice(1);
		expect(details.filter((row) => row.includes('计划 09:00–09:45（45m） · 实际 16:30–17:10（40m）'))).toHaveLength(1);
		expect(details.filter((row) => row.includes(name) && row.includes('实际 10:05–10:30, 10:40–11:05（50m）'))).toHaveLength(1);
		expect(details.filter((row) => row.includes('临时电话') && row.includes('10:50–11:15'))).toHaveLength(1);
		expect(details.filter((row) => row.includes('自由专注') && row.includes('07:05–07:06'))).toHaveLength(1);
		expect(html).toMatch(/class="lp-tl2-b lp-sbar [^"]*lp-visible-ink[^"]*"[^>]*height: 0\.093%/);
		expect(html).not.toContain('lp-rz');
	});

	it('周（八格/时间轴）沿用用户周日起始设置，不渲染翻页/添加待办/交互手柄', async () => {
		const f = await setupVault();
		f.settings.weekStart = 0; // 用户当前设为周日开头

		for (const weekStyle of ['grid', 'timeline'] as const) {
			const page = pagesFor({ kind: 'week', date: TODAY, weekStyle, weekStart: f.settings.weekStart })[0]!;
			if (page.kind !== 'week') throw new Error('Expected a week export page');
			const html = clean(render(ExportStage, {
				props: { plugin: f.plugin, page, readonly: true, initialWeekly: await loadWeeklyNote(f.plugin, page.date, { weekStart: page.weekStart }) },
			}).body);

			// 与屏幕同一周，包含周日 12 月 6 日，终止于周六 12 月 12 日。
			expect(html).toContain('2026 年 12 月 6 日 – 12 日');
			expect(html).toContain('data-date="2026-12-06"');
			expect(html).not.toContain('data-date="2026-12-13"');
			expect(html).toContain('完成导出弹窗');
			// 纯净纸本版面：无顶栏按钮、无 + 添加待办、无打开周记、无拖拽和缩放把手
			expect(html).not.toContain('上一页');
			expect(html).not.toContain('下一页');
			expect(html).not.toContain('aria-label="更多"');
			expect(html).not.toContain('添加待办');
			expect(html).not.toContain('打开周记');
			expect(html).not.toContain('lp-rz');
			expect(html).not.toContain('draggable="true"');
		}
		expect(f.settings.weekStart).toBe(0);
	});

	it('月视图取消 4 条上限与 +n 折叠，完整渲染全部待办、目标与习惯且无交互入口', async () => {
		const f = await setupVault();
		const page: ExportPage = { kind: 'month', date: '2026-12-01', startDate: '2026-12-01', endDate: '2026-12-31' };
		const html = clean(render(ExportStage, {
			props: {
				plugin: f.plugin,
				page,
				readonly: true,
				initialGoals: await loadMonthlyGoals(f.plugin, page.date),
			},
		}).body);

		for (const label of ['待办一', '待办二', '待办三', '待办四', '待办五', '待办六', '目标四（导出不截断）', '习惯4']) {
			expect(html).toContain(label);
		}
		expect(html).not.toContain('lp-more');
		expect(html).not.toContain('打开月记');
		expect(html).not.toContain('新建习惯');
		expect(html).not.toContain('draggable="true"');
		expect(html).not.toContain('minmax(min-content, 1fr)');
		expect(html).toContain('auto)');
	});

	it('项目总览与项目详情完整展开折叠分组、已完成里程碑、超 3 个月历史记录并保留 SVG 图表', async () => {
		const f = await setupVault();

		// 1. 项目总览：进行中 / 暂停 / 已完成全部展开，无「新建项目」按钮
		const overviewHtml = clean(render(ExportStage, {
			props: { plugin: f.plugin, page: { kind: 'project', projectOverview: true }, readonly: true },
		}).body);
		expect(overviewHtml).toContain('01 星河主页');
		expect(overviewHtml).toContain('02 远山主页');
		expect(overviewHtml).toContain('03 归档主页');
		expect(overviewHtml).toContain('lp-pj-spark');
		expect(overviewHtml).not.toContain('新建项目');
		expect(overviewHtml).not.toContain('lp-pj-more');

		// 2. 项目详情：已完成里程碑直接展开、4 月历史记录不被 3 个月窗口截断、保留热力图/趋势/刻度线 SVG、无输入框与筛选栏
		const detailHtml = clean(render(ExportStage, {
			props: { plugin: f.plugin, page: { kind: 'project', projectOverview: false, projectPath: '项目/01 星河主页.md' }, readonly: true },
		}).body);
		expect(detailHtml).toContain('01 星河主页');
		expect(detailHtml).toContain('前端弹窗定稿');
		expect(detailHtml).toContain('核心栅格引擎');
		expect(detailHtml).toContain('分页命名规则');
		expect(detailHtml).toContain('四月立项归档');
		expect(detailHtml).toContain('lp-pj-heat-svg');
		expect(detailHtml).toContain('lp-pj-trend-svg');
		expect(detailHtml).toContain('lp-pj-track-svg');
		expect(detailHtml).not.toContain('lp-pj-new');
		expect(detailHtml).not.toContain('lp-pj-filter');
		expect(detailHtml).not.toContain('lp-pj-fold-btn');
		expect(detailHtml).not.toContain('更早');
	});

	it('年度导出舞台预载 12 篇月度总结、完整挂载 Year.svelte、按导出上限截断并在无习惯/无月结时静默收起空块', async () => {
		const f = await setupVault();
		f.contents.set('月记/2026-12.md', '## 本月目标\n- 目标一\n\n## 月度总结\n十二月顺利收官年度手账海报。后续补充。\n');
		for (let i = 5; i <= 12; i++) {
			f.add(`习惯/习惯${String(i).padStart(2, '0')}.md`, '---\n频率: 每天\n开始: 2026-01-01\n显示在侧栏: true\n---\n');
		}
		for (let i = 1; i <= 26; i++) {
			const mm = String(((i - 1) % 11) + 1).padStart(2, '0');
			const dd = String(((i - 1) % 27) + 1).padStart(2, '0');
			const d = `2026-${mm}-${dd}`;
			if (!f.contents.has(`日记/${d}.md`)) {
				f.add(`日记/${d}.md`, `---\ntags: ["期间/年度阶段${i}"]\n---\n## 快速笔记\n- 09:00 记事\n`);
			}
		}
		await f.index.build();

		const yearPages = pagesFor({ kind: 'year', date: TODAY });
		expect(yearPages).toEqual([{ kind: 'year', date: '2026-01-01', startDate: '2026-01-01', endDate: '2026-12-31' }]);

		vi.spyOn(f.exporter, 'createContainer').mockImplementation(async () => ({
			element: new MockElement('div') as unknown as HTMLElement,
			dispose: vi.fn(),
		}));
		const rendered = await createStageRenderer(f.plugin, {} as Document)(yearPages, 'light');
		expect(rendered.pages[0]!.getAttribute('data-lp-export-kind')).toBe('year');
		expect(mountedStages).toHaveLength(1);
		expect(mountedStages[0]!.props.initialNotes).toHaveLength(12);
		const html = mountedStages[0]!.html;
		expect(html).toContain('lp-yr-year');
		expect(html).toContain('2026');
		expect(html).toContain('十二月顺利收官年度手账海报。');
		expect(html).toContain('还有 2 个');
		const months = [...html.matchAll(/<section class="lp-yr-month[^"]*">([\s\S]*?)<\/section>/g)];
		expect(months).toHaveLength(12);
		expect(Math.max(...months.map((m) => [...m[1]!.matchAll(/class="lp-yr-span"/g)].length))).toBe(2);
		noPeriodicActions(html);
		expect(html).not.toContain('还没有习惯');
		await rendered.dispose();

		// 空库只读年度导出：空习惯块（含标题）与全空月度总结块均静默不画
		const emptyH = vaultHarness();
		const emptySettings = initialSettings('zh', false);
		const emptyIdx = new TaskIndex(emptyH.app, () => emptySettings);
		const emptyProj = new Projects(emptyH.app);
		const emptyAct = new Actions(emptyH.app, emptyIdx, () => emptySettings, emptyProj);
		await emptyIdx.build();
		const emptyPlugin = {
			app: emptyH.app,
			settings: emptySettings,
			index: emptyIdx,
			projects: emptyProj,
			actions: emptyAct,
			exporter: new ExportService(emptyH.app, () => emptySettings.weekStart),
			showLunar: () => false,
			onRefresh: () => () => {},
		} as unknown as LexDaysPlugin;
		const emptyYearHtml = clean(render(ExportStage, {
			props: {
				plugin: emptyPlugin,
				page: yearPages[0]!,
				readonly: true,
				initialNotes: await loadYearNotes(emptyPlugin, 2026),
			},
		}).body);
		expect(emptyYearHtml).toContain('lp-yr-mood');
		expect(emptyYearHtml).not.toContain('lp-yr-habits');
		expect(emptyYearHtml).not.toContain('还没有习惯');
		expect(emptyYearHtml).not.toContain('lp-yr-notes');
		expect(emptyYearHtml).not.toContain('月度总结');
	});

	it('createStageRenderer 按页挂载离屏容器、预加载周记/月记并在完成后彻底卸载清理', async () => {
		const f = await setupVault();
		const hostDisposers: ReturnType<typeof vi.fn>[] = [];
		vi.spyOn(f.exporter, 'createContainer').mockImplementation(async (_doc, theme) => {
			const dispose = vi.fn();
			hostDisposers.push(dispose);
			const element = new MockElement('div') as unknown as HTMLElement;
			element.className = `lp-export ${theme === 'light' ? 'theme-light' : 'theme-dark'}`;
			return { element, dispose };
		});

		const pages = pagesFor({
			kind: 'range',
			startDate: '2026-12-07',
			endDate: '2026-12-13',
			includeMonths: true,
			includeWeeks: true,
			weekStyle: 'grid',
			weekStart: f.settings.weekStart,
		});
		expect(pages).toHaveLength(2); // 12 月历 + W50 周

		const renderer = createStageRenderer(f.plugin, {} as Document);
		const rendered = await renderer(pages, 'light');
		expect(rendered.pages).toHaveLength(2);
		expect(rendered.pages[0]!.getAttribute('data-lp-export-kind')).toBe('month');
		expect(rendered.pages[1]!.getAttribute('data-lp-export-kind')).toBe('week');
		expect(mountedStages).toHaveLength(2);
		expect(mountedStages[0]!.props.initialGoals).toHaveLength(4);
		expect(mountedStages[1]!.props.initialWeekly).toMatchObject({ focusEntries: [{ text: '完成导出弹窗' }, { text: '验证双语门禁' }] });

		await rendered.dispose();
		expect(unmountSpy).toHaveBeenCalledTimes(2);
		for (const dispose of hostDisposers) expect(dispose).toHaveBeenCalledOnce();

		// 若中途挂载失败，renderer 自身负责逆向卸载已创建的舞台与宿主元素
		unmountSpy.mockClear();
		hostDisposers.length = 0;
		let callCount = 0;
		vi.spyOn(f.exporter, 'createContainer').mockImplementation(async () => {
			callCount++;
			if (callCount === 2) throw new ExportError('RASTER_FAILED');
			const dispose = vi.fn();
			hostDisposers.push(dispose);
			return { element: new MockElement('div') as unknown as HTMLElement, dispose };
		});
		await expect(renderer(pages, 'current')).rejects.toMatchObject({ code: 'RASTER_FAILED' });
		expect(unmountSpy).toHaveBeenCalledTimes(1);
		expect(hostDisposers[0]).toHaveBeenCalledOnce();
	});
});
