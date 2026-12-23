// 全年计划本：把一页挂进离屏容器，交给 data/export/yearbook 光栅化，用完立即卸载。
import { mount, tick, unmount } from 'svelte';
import type { TFile } from 'obsidian';
import type LexDaysPlugin from '../../main';
import type { ExportPage } from '../../domain/exportPages';
import { addDays, daysInMonth, weekStart } from '../../domain/dates';
import { monthPageIndex, weekPageIndex, yearbookPlan, type YearbookContent, type YearbookPage as PlanPage, type YearbookPlan } from '../../domain/yearbook';
import { exportDeadline, waitForExportFrame } from '../../data/export/runtime';
import { exportYearbook, type YearbookSheet } from '../../data/export/yearbook';
import { t, words } from '../../i18n';
import { waitForExportStickers } from '../stickers/exportWait';
import { preloadPageData } from './preload';
import YearbookPage from './YearbookPage.svelte';

const pad = (n: number) => String(n).padStart(2, '0');

/** 「包含已有记录」时，各页正文对应的导出舞台描述。 */
function stagePageFor(page: PlanPage, firstDay: 0 | 1): ExportPage {
	if (page.kind === 'year') return { kind: 'year', date: `${page.year}-01-01`, startDate: `${page.year}-01-01`, endDate: `${page.year}-12-31` };
	if (page.kind === 'my100') return { kind: 'my100', date: `${page.year}-01-01` };
	if (page.kind === 'month') {
		const ym = `${page.year}-${pad(page.month)}`;
		return { kind: 'month', date: `${ym}-01`, startDate: `${ym}-01`, endDate: `${ym}-${pad(daysInMonth(page.year, page.month))}` };
	}
	return { kind: 'week', date: page.start, startDate: page.start, endDate: page.end, weekStyle: 'grid', weekStart: firstDay };
}

/** 复用的视图组件自己不带跳转目标，按它们的版面结构补上：年页 12 个月块 → 月页，月页每一周行 → 周页。 */
function markStageLinks(root: HTMLElement, plan: YearbookPlan, page: PlanPage): void {
	if (page.kind === 'year') {
		root.querySelectorAll<HTMLElement>('.lp-yr-month').forEach((el, i) => {
			if (i < 12) el.dataset.lpYbTo = String(monthPageIndex(i + 1));
		});
	} else if (page.kind === 'month') {
		const firstRow = weekStart(`${page.year}-${pad(page.month)}-01`, plan.firstDay);
		root.querySelectorAll<HTMLElement>('.lp-cal2 > .lp-mrow:not(.is-head)').forEach((el, i) => {
			const target = weekPageIndex(plan, addDays(firstRow, i * 7));
			if (target !== null) el.dataset.lpYbTo = String(target);
		});
	}
}

export function yearbookPageName(page: PlanPage): string {
	if (page.kind === 'year') return t('{y} 年', { y: page.year });
	if (page.kind === 'my100') return t('My wishes 100');
	if (page.kind === 'month') return words.month(page.month);
	return t('第 {n} 周', { n: page.num });
}

export interface YearbookExportOptions {
	year: number;
	content: YearbookContent;
	doc?: Document;
	signal?: AbortSignal;
	onProgress?: (name: string, page: number, count: number) => void;
}

export async function runYearbookExport(plugin: LexDaysPlugin, options: YearbookExportOptions): Promise<TFile> {
	const doc = options.doc ?? activeDocument;
	const plan = yearbookPlan(options.year, plugin.settings.weekStart);
	if (options.content === 'records' && plugin.stickers) await exportDeadline(plugin.stickers.font.load(doc), 'ASSET_TIMEOUT', 20000);
	// 一个离屏容器反复使用：浅色主题变量只算一次。
	const host = await plugin.exporter.createContainer(doc, 'light');
	const fileName = (options.content === 'blank' ? t('{y} 空白计划本', { y: options.year }) : t('{y} 全年计划本', { y: options.year })).replace(/[\\/:*?"<>|]/g, '') + '.pdf';
	try {
		return await exportYearbook(plugin.app, {
			count: plan.pages.length,
			fileName,
			signal: options.signal,
			onProgress: (index, count) => options.onProgress?.(yearbookPageName(plan.pages[index]!), index + 1, count),
			mount: async (index): Promise<YearbookSheet> => {
				const page = plan.pages[index]!;
				const records = options.content === 'records';
				const stagePage = records ? stagePageFor(page, plan.firstDay) : undefined;
				const preloaded = stagePage ? await preloadPageData(plugin, stagePage) : {};
				host.element.setAttribute('data-lp-export-kind', page.kind);
				const instance = mount(YearbookPage, {
					target: host.element,
					props: { plugin, plan, index, content: options.content, stagePage, preloaded },
				});
				const release = async () => { await unmount(instance); host.element.empty(); };
				try {
					await tick();
					if (doc.defaultView) await waitForExportFrame(doc.defaultView);
					if (records) {
						await waitForExportStickers([host.element]);
						markStageLinks(host.element, plan, page);
					}
				} catch (error) {
					await release();
					throw error;
				}
				return { element: host.element, orientation: page.kind === 'year' || page.kind === 'my100' ? 'portrait' : 'landscape', release };
			},
		});
	} finally { host.dispose(); }
}
