import type { App, TFile } from 'obsidian';
import { exportFileName, pagesFor, ExportError, type ExportFormat, type ExportPage, type ExportScope } from '../../domain/exportPages';
import { toPdf } from './pdf';
import { toPng } from './raster';
import { saveExport } from './save';
import { createExportContainer, type ExportTheme } from './stage';
import { t } from '../../i18n';

export function exportErrorMessage(error: unknown): string {
	if (!(error instanceof ExportError)) return t('无法导出此页面');
	if (error.code === 'TOO_TALL_FOR_PNG') return t('内容太长，请选 PDF');
	if (error.code === 'ASSET_LOAD_FAILED') return t('无法读取图片或字体');
	if (error.code === 'RANGE_REQUIRES_PDF') return t('选择日期时请用 PDF');
	if (['RASTER_FAILED', 'EMPTY_EXPORT', 'INVALID_PDF_IMAGE'].includes(error.code)) return t('无法导出此页面');
	return t(error.code);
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
			const bytes = format === 'png' ? await toPng(rendered.pages[0]!) : await toPdf(rendered.pages, { pageKinds: pages.map((page) => page.kind) });
			return await saveExport(this.app, exportFileName(scope, format), bytes);
		} finally { await rendered.dispose(); }
	}
}
