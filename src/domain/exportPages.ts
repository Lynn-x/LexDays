import { TRAVEL_AVAILABLE } from './features';
import { addDays, addMonths, daysInMonth, isoWeek, toDate, weekStart, ymd, type Ymd } from './dates';
import { t } from '../i18n';
import type { MediaKind } from './media';

export type WeekStyle = 'grid' | 'timeline';
export type ExportFormat = 'png' | 'pdf';
export type ExportWeekOptions = { weekStart?: 0 | 1; firstDay?: 0 | 1 };
export type ExportScope =
	| ({ kind: 'week'; date: Ymd; weekStyle?: WeekStyle } & ExportWeekOptions)
	| { kind: 'month'; date: Ymd }
	| { kind: 'my100'; date: Ymd }
	| { kind: 'year'; date: Ymd }
	| { kind: 'project'; projectPath: string; projectOverview?: false; projectName?: string }
	| { kind: 'project'; projectOverview: true; projectPath?: never }
	| ({ kind: 'range'; startDate: Ymd; endDate: Ymd; includeMonths?: boolean; includeWeeks?: boolean; weekStyle?: WeekStyle } & ExportWeekOptions)
	| { kind: 'travel'; date: Ymd; tripPath?: string; tripName?: string }
	| { kind: 'media'; date: Ymd; mediaKind?: MediaKind | null; mediaPath?: string | null };
export type ExportPage =
	| { kind: 'media'; date: Ymd; mediaKind?: MediaKind | null; mediaPath?: string | null }
	| { kind: 'week'; date: Ymd; startDate: Ymd; endDate: Ymd; weekStyle: WeekStyle; weekStart?: 0 | 1 }
	| { kind: 'month'; date: Ymd; startDate: Ymd; endDate: Ymd }
	| { kind: 'my100'; date: Ymd }
	| { kind: 'year'; date: Ymd; startDate: Ymd; endDate: Ymd }
	| { kind: 'project'; projectOverview: boolean; projectPath?: string }
	| { kind: 'travel'; date: Ymd; tripPath?: string };
/** Translation keys stay stable when the interface language changes; the UI translates at display time. */
export const EXPORT_VALIDATION = {
	reversed: '结束日期早于开始日期', tooLong: '最多导出 12 个月', noTypes: '请至少选择一种页面', invalidDate: '请选择有效日期', noProject: '请选择项目',
} as const;
export type ExportValidationError = (typeof EXPORT_VALIDATION)[keyof typeof EXPORT_VALIDATION];
export type ExportErrorCode = ExportValidationError | 'TOO_TALL_FOR_PNG' | 'RASTER_FAILED' | 'ASSET_LOAD_FAILED' | 'EMPTY_EXPORT' | 'RANGE_REQUIRES_PDF' | 'INVALID_PDF_IMAGE' | 'SAVE_FAILED';
export type ExportFailureReason = 'ASSET_TIMEOUT' | 'STICKER_LOAD' | 'IMAGE_LOAD' | 'IMAGE_TIMEOUT' | 'IMAGE_RENDER' | 'IMAGE_SAVE';
export class ExportError extends Error {
	readonly cause?: unknown;
	constructor(public readonly code: ExportErrorCode, public readonly reason?: ExportFailureReason, cause?: unknown) {
		super(code); this.name = 'ExportError'; this.cause = cause;
	}
}
export const MAX_EXPORT_PAGES = 66;

function validDate(date: string): boolean {
	return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number(date.slice(0, 4)) >= 100 && ymd(toDate(date)) === date;
}
function monthDistance(start: string, end: string): number {
	return (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(start.slice(5, 7));
}
export function validateExport(scope: ExportScope): ExportValidationError | null {
	if (scope.kind === 'project') return scope.projectOverview || scope.projectPath?.trim() ? null : EXPORT_VALIDATION.noProject;
	if (scope.kind !== 'range') return validDate(scope.date) ? null : EXPORT_VALIDATION.invalidDate;
	if (!validDate(scope.startDate) || !validDate(scope.endDate)) return EXPORT_VALIDATION.invalidDate;
	if (scope.endDate < scope.startDate) return EXPORT_VALIDATION.reversed;
	// Count touched calendar months inclusively; 12 months can intersect 54 weeks (66 pages).
	if (monthDistance(scope.startDate, scope.endDate) >= 12) return EXPORT_VALIDATION.tooLong;
	if (scope.includeMonths === false && scope.includeWeeks === false) return EXPORT_VALIDATION.noTypes;
	return null;
}
function weekPage(date: string, weekStyle: WeekStyle = 'grid', firstDay: 0 | 1 = 1): ExportPage {
	const startDate = weekStart(date, firstDay);
	return { kind: 'week', date: startDate, startDate, endDate: addDays(startDate, 6), weekStyle, weekStart: firstDay };
}
function monthPage(date: string): Extract<ExportPage, { kind: 'month' }> {
	const startDate = date.slice(0, 7) + '-01';
	const d = toDate(startDate);
	return { kind: 'month', date: startDate, startDate, endDate: `${date.slice(0, 7)}-${daysInMonth(d.getFullYear(), d.getMonth() + 1)}` };
}

/** Each intersecting user-defined week belongs to its first in-range month's bucket, once. */
export function pagesFor(scope: ExportScope, options: ExportWeekOptions = {}): ExportPage[] {
	if (scope.kind === 'travel' && !TRAVEL_AVAILABLE) throw new ExportError('EMPTY_EXPORT');
	const error = validateExport(scope);
	if (error) throw new ExportError(error);
	if (scope.kind === 'project') return [{ kind: 'project', projectOverview: scope.projectOverview === true, projectPath: scope.projectPath }];
	if (scope.kind === 'my100') return [{ kind: 'my100', date: scope.date }];
	if (scope.kind === 'media') return [{ kind: 'media', date: scope.date, mediaKind: scope.mediaKind ?? null, mediaPath: scope.mediaPath ?? null }];
	if (scope.kind === 'month') return [monthPage(scope.date)];
	if (scope.kind === 'year') {
		const year = scope.date.slice(0, 4), date = `${year}-01-01`;
		return [{ kind: 'year', date, startDate: date, endDate: `${year}-12-31` }];
	}
	if (scope.kind === 'travel') return [{ kind: 'travel', date: scope.date, ...(scope.tripPath ? { tripPath: scope.tripPath } : {}) }];
	const firstDay = scope.weekStart ?? scope.firstDay ?? options.weekStart ?? options.firstDay ?? 1;
	if (scope.kind === 'week') return [weekPage(scope.date, scope.weekStyle, firstDay)];
	const pages: ExportPage[] = [];
	let week = weekStart(scope.startDate, firstDay);
	const firstMonth = scope.startDate.slice(0, 7) + '-01';
	for (let index = 0; index <= monthDistance(scope.startDate, scope.endDate); index++) {
		const month = addMonths(firstMonth, index);
		if (scope.includeMonths !== false) pages.push(monthPage(month));
		if (scope.includeWeeks === false) continue;
		const end = monthPage(month).endDate;
		while (validDate(week) && week <= scope.endDate && (week < scope.startDate ? scope.startDate : week) <= end) {
			pages.push(weekPage(week, scope.weekStyle, firstDay));
			week = addDays(week, 7);
		}
	}
	if (pages.length > MAX_EXPORT_PAGES) throw new ExportError(EXPORT_VALIDATION.tooLong);
	return pages;
}

/** Portrait A4 at the requested canvas width, shared by image and print export. */
export function portraitPageHeight(width: number): number {
	return Math.round(width * 297 / 210);
}

/** A4 landscape. Only moderately tall planner pages shrink; long streams retain natural pagination. */
export function pdfPageLayout(width: number, height: number, kind?: ExportPage['kind']): { orientation: 'landscape' | 'portrait'; pageHeight: number; fit: number; count: number } {
	if (![width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new ExportError('RASTER_FAILED');
	if (kind === 'year' || kind === 'my100') {
		const pageHeight = portraitPageHeight(width);
		return { orientation: 'portrait', pageHeight, fit: Math.min(1, pageHeight / height), count: 1 };
	}
	const pageHeight = width * 210 / 297;
	const ratio = height / pageHeight;
	const fit = (kind === 'week' || kind === 'month') && ratio > 1 && ratio <= 1.55 ? 1 / ratio : 1;
	return { orientation: 'landscape', pageHeight, fit, count: fit < 1 ? 1 : Math.ceil(ratio) };
}

/** 光栅分页不会触发 CSS 分页规则。断点落在文字或明细内时退到行首，下一页从同一位置续排。 */
export function pdfRasterSlices(height: number, pageHeight: number, rows: readonly { top: number; bottom: number }[]) {
	const slices: { top: number; height: number }[] = [];
	// 时间轴与超长明细的多列文字行可能相交，按行首倒序退到各列都安全的位置。
	const bands = [...rows].sort((a, b) => b.top - a.top);
	for (let top = 0; top < height;) {
		if (slices.length >= MAX_EXPORT_PAGES) throw new ExportError(EXPORT_VALIDATION.tooLong);
		let size = Math.min(pageHeight, height - top);
		if (top + size < height) {
			for (const row of bands) {
				if (row.top <= top) break;
				if (row.top < top + size && row.bottom > top + size) size = row.top - top;
			}
		}
		slices.push({ top, height: size });
		top += size;
	}
	return slices;
}

export function exportFileName(scope: ExportScope, format: ExportFormat): string {
	// Keep validation identical whether naming or rendering is requested first.
	const error = validateExport(scope);
	if (error) throw new ExportError(error);
	if (scope.kind === 'my100') return scope.date.slice(0, 4) + '-My100.' + format;
	let name: string;
	if (scope.kind === 'travel') {
		name = t('旅行 {name}', { name: scope.tripName ?? scope.date.slice(0, 4) });
	} else if (scope.kind === 'media') {
		name = scope.mediaPath ? t('书影音 {name}', { name: scope.mediaPath.split('/').pop()?.replace(/\.md$/i, '') ?? '' }) : t('书影音');
	} else if (scope.kind === 'project') {
		name = scope.projectOverview ? t('项目总览') : t('项目 {name}', { name: scope.projectName ?? scope.projectPath.split('/').pop()?.replace(/\.md$/i, '') ?? '' });
	} else {
		let period: string;
		if (scope.kind === 'range') period = t('{start} 至 {end}', { start: scope.startDate, end: scope.endDate });
		else if (scope.kind === 'month') period = scope.date.slice(0, 7);
		else if (scope.kind === 'year') period = scope.date.slice(0, 4);
		else {
			const firstDay = scope.weekStart ?? scope.firstDay ?? 1;
			const start = weekStart(scope.date, firstDay);
			const iso = isoWeek(firstDay === 0 ? addDays(start, 1) : start);
			period = `${iso.year}-W${String(iso.week).padStart(2, '0')}`;
		}
		name = t('手账 {name}', { name: period });
	}
	return [...name].filter((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127).join('').replace(/[\\/:*?"<>|]/g, '').replace(/[. ]+$/g, '').trim() + '.' + format;
}
