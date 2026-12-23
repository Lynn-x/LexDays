import type { App, TFile } from 'obsidian';
import { exportFileName, pagesFor, portraitPageHeight, ExportError, type ExportFormat, type ExportPage, type ExportScope } from '../../domain/exportPages';
import { toPdf } from './pdf';
import { PNG_SCALE, toPng } from './raster';
import { saveExport } from './save';
import { createExportContainer, type ExportTheme } from './stage';
import { t } from '../../i18n';

export function exportErrorMessage(error: unknown): string {
	let reason: string;
	if (error instanceof ExportError) {
		if (error.code === 'TOO_TALL_FOR_PNG') return t('内容太长，请选 PDF');
		if (error.code === 'RANGE_REQUIRES_PDF') return t('选择日期时请用 PDF');
		if (error.reason) reason = {
			STICKER_LOAD: t('贴纸未能加载，请稍后重试'),
			ASSET_TIMEOUT: t('读取图片或字体超时'), IMAGE_LOAD: t('图片加载失败'), IMAGE_TIMEOUT: t('页面生成超时'), IMAGE_RENDER: t('页面生成失败'), IMAGE_SAVE: t('图片无法保存'),
		}[error.reason];
		else if (error.code === 'ASSET_LOAD_FAILED') reason = t('无法读取图片或字体');
		else if (error.code === 'EMPTY_EXPORT') reason = t('没有可导出的内容');
		else if (error.code === 'INVALID_PDF_IMAGE') reason = t('无法生成 PDF');
		else if (error.code === 'RASTER_FAILED') reason = t('页面生成失败');
		else if (error.code === 'SAVE_FAILED') reason = t('文件无法保存');
		else return t(error.code);
	} else {
		const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
		if (/fetch|network|load failed/i.test(message)) reason = t('无法读取图片或字体');
		else if (/security|taint/i.test(message)) reason = t('图片无法保存');
		else reason = t('页面生成失败');
	}
	return t('无法导出此页面：{reason}', { reason });
}

export interface RenderedExport { pages: HTMLElement[]; dispose: () => void | Promise<void> }
export type ExportRenderer = (pages: readonly ExportPage[], theme: ExportTheme) => Promise<RenderedExport>;

/** Stable frontend boundary. The renderer owns Svelte mounting; this owns validation and I/O. */
export class ExportService {
	constructor(private readonly app: App, private readonly firstDay: () => 0 | 1 = () => 1) {}
	errorMessage(error: unknown): string { return exportErrorMessage(error); }
	createContainer(doc: Document, theme: ExportTheme): ReturnType<typeof createExportContainer> { return createExportContainer(doc, theme); }
	async run(scope: ExportScope, format: ExportFormat, render: ExportRenderer): Promise<TFile> {
		if (scope.kind === 'week' || scope.kind === 'range') scope = { ...scope, weekStart: scope.weekStart ?? scope.firstDay ?? this.firstDay() };
		const pages = pagesFor(scope);
		if (scope.kind === 'range' && format !== 'pdf') throw new ExportError('RANGE_REQUIRES_PDF');
		const rendered = await render(pages, format === 'pdf' ? 'light' : 'current');
		try {
			if (rendered.pages.length !== pages.length) throw new ExportError('EMPTY_EXPORT');
			const first = rendered.pages[0]!;
			const bytes = format === 'png'
				? await toPng(first, PNG_SCALE, scope.kind === 'year' ? portraitPageHeight(first.scrollWidth) : undefined)
				: await toPdf(rendered.pages, { pageKinds: pages.map((page) => page.kind) });
			return await saveExport(this.app, exportFileName(scope, format), bytes);
		} finally { await rendered.dispose(); }
	}
}
