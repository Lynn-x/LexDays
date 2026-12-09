import { afterEach, describe, expect, it } from 'vitest';
import { exportFileName, pagesFor, pdfPageLayout, validateExport, type ExportScope } from '../src/domain/exportPages';
import { addDays, isoWeek, weekStart } from '../src/domain/dates';
import { setLang, t } from '../src/i18n';

afterEach(() => setLang('zh'));
describe('export page planning', () => {
	it('plans one complete year and validates its anchor without adding years to ranges', () => {
		expect(pagesFor({ kind: 'year', date: '2028-02-29' })).toEqual([{ kind: 'year', date: '2028-01-01', startDate: '2028-01-01', endDate: '2028-12-31' }]);
		expect(validateExport({ kind: 'year', date: '2026-02-29' })).toBe('请选择有效日期');
		expect(pagesFor({ kind: 'range', startDate: '2026-01-01', endDate: '2026-12-31' }).some((p) => p.kind === 'year')).toBe(false);
	});
	it('follows a Sunday-start user for the displayed week', () => {
		const scope = { kind: 'week' as const, date: '2026-12-09', weekStart: 0 as const };
		expect(pagesFor(scope)[0]).toMatchObject({ startDate: '2026-12-06', endDate: '2026-12-12' });
	});
	it.each(['grid', 'timeline'] as const)('plans a complete ISO week in %s style', (weekStyle) => {
		expect(pagesFor({ kind: 'week', date: '2027-01-01', weekStyle })).toEqual([{ kind: 'week', date: '2026-12-28', startDate: '2026-12-28', endDate: '2027-01-03', weekStyle, weekStart: 1 }]);
	});
	it('uses the actual leap-month boundary', () => {
		expect(pagesFor({ kind: 'month', date: '2028-02-13' })).toEqual([{ kind: 'month', date: '2028-02-01', startDate: '2028-02-01', endDate: '2028-02-29' }]);
	});
	it('supports individual projects and the project overview', () => {
		expect(pagesFor({ kind: 'project', projectPath: 'Projects/Alpha.md' })).toEqual([{ kind: 'project', projectPath: 'Projects/Alpha.md', projectOverview: false }]);
		expect(pagesFor({ kind: 'project', projectOverview: true })).toEqual([{ kind: 'project', projectPath: undefined, projectOverview: true }]);
		expect(validateExport({ kind: 'project', projectPath: '  ' })).toBe('请选择项目');
	});
	it('defaults to month followed by intersecting weeks, including a partial first week', () => {
		const pages = pagesFor({ kind: 'range', startDate: '2026-12-01', endDate: '2026-12-10', weekStyle: 'timeline' });
		expect(pages.map((page) => page.kind === 'project' ? '' : `${page.kind}:${page.date}`)).toEqual(['month:2026-12-01', 'week:2026-11-30', 'week:2026-12-07']);
		expect(pages[1]).toHaveProperty('weekStyle', 'timeline');
	});
	it('assigns a crossing week only to the month of its first selected day', () => {
		const pages = pagesFor({ kind: 'range', startDate: '2026-12-30', endDate: '2027-01-05' });
		expect(pages.map((page) => page.kind === 'project' ? '' : `${page.kind}:${page.date}`)).toEqual(['month:2026-12-01', 'week:2026-12-28', 'month:2027-01-01', 'week:2027-01-04']);
		expect(isoWeek('2027-01-01')).toEqual({ year: 2026, week: 53 });
	});
	it('keeps the second month page even if its only week was already exported', () => {
		expect(pagesFor({ kind: 'range', startDate: '2027-01-31', endDate: '2027-02-01' }).map((p) => p.kind)).toEqual(['month', 'week', 'month', 'week']);
		expect(pagesFor({ kind: 'range', startDate: '2026-01-31', endDate: '2026-02-01' }).map((p) => p.kind)).toEqual(['month', 'week', 'month']);
	});
	it.each([
		{ includeWeeks: false, includeMonths: true, kinds: ['month', 'month'] },
		{ includeWeeks: true, includeMonths: false, kinds: ['week', 'week'] },
	])('supports selecting just one page type: $kinds', ({ includeWeeks, includeMonths, kinds }) => {
		expect(pagesFor({ kind: 'range', startDate: '2026-12-30', endDate: '2027-01-05', includeWeeks, includeMonths }).map((p) => p.kind)).toEqual(kinds);
	});
	it.each([
		[{ kind: 'range', startDate: '2026-12-01', endDate: '2026-11-30' }, '结束日期早于开始日期'],
		[{ kind: 'range', startDate: '2026-12-01', endDate: '2027-12-01' }, '最多导出 12 个月'],
		[{ kind: 'range', startDate: '2026-12-01', endDate: '2026-12-31', includeMonths: false, includeWeeks: false }, '请至少选择一种页面'],
		[{ kind: 'month', date: '2026-02-30' }, '请选择有效日期'],
		[{ kind: 'week', date: 'wrong' }, '请选择有效日期'],
	] as [ExportScope, string][])('rejects invalid requests with a translatable code', (scope, code) => {
		expect(validateExport(scope)).toBe(code);
		expect(() => pagesFor(scope)).toThrow(code);
	});
	it('allows twelve calendar months and never exceeds 66 pages', () => {
		const pages = pagesFor({ kind: 'range', startDate: '2012-01-01', endDate: '2012-12-31' });
		expect(pages.filter((p) => p.kind === 'month')).toHaveLength(12);
		expect(pages.filter((p) => p.kind === 'week')).toHaveLength(54);
		expect(pages).toHaveLength(66);
	});
	it.each([0, 1] as const)('covers every date exactly once across leap years, DST and year boundaries (first day %i)', (firstDay) => {
		for (const year of [2020, 2024, 2026, 2027, 2032]) {
			const startDate = `${year}-01-01`, endDate = `${year}-12-31`;
			const pages = pagesFor({ kind: 'range', startDate, endDate, weekStart: firstDay });
			const starts = pages.filter((p) => p.kind === 'week').map((p) => p.startDate);
			expect(new Set(starts).size).toBe(starts.length);
			for (let date = startDate; date <= endDate; date = addDays(date, 1)) expect(starts.filter((start) => start === weekStart(date, firstDay))).toHaveLength(1);
		}
	});
	it('deduplicates Sunday weeks across a year boundary and accepts the firstDay alias', () => {
		const pages = pagesFor({ kind: 'range', startDate: '2026-12-30', endDate: '2027-01-05', firstDay: 0 });
		expect(pages.map((p) => p.kind === 'project' ? '' : `${p.kind}:${p.date}`)).toEqual(['month:2026-12-01', 'week:2026-12-27', 'month:2027-01-01', 'week:2027-01-03']);
		expect(pages.filter((p) => p.kind === 'week').every((p) => p.weekStart === 0)).toBe(true);
		expect(pagesFor({ kind: 'week', date: '2026-12-06' }, { weekStart: 0 })[0]).toHaveProperty('startDate', '2026-12-06');
		expect(exportFileName({ kind: 'week', date: '2026-12-06', weekStart: 0 }, 'png')).toBe('手账 2026-W50.png');
	});
});

describe('PDF planning page layout', () => {
	it('always fits a year to one A4 portrait page, including arbitrarily tall content', () => {
		expect(pdfPageLayout(1131, 1600, 'year')).toEqual({ orientation: 'portrait', pageHeight: 1600, fit: 1, count: 1 });
		expect(pdfPageLayout(1131, 1700, 'year')).toEqual({ orientation: 'portrait', pageHeight: 1600, fit: 1600 / 1700, count: 1 });
		expect(pdfPageLayout(1131, 16000, 'year')).toMatchObject({ orientation: 'portrait', fit: 0.1, count: 1 });
		expect(pdfPageLayout(1131, 100, 'year')).toMatchObject({ orientation: 'portrait', fit: 1, count: 1 });
		expect(pdfPageLayout(1600, 1131, 'month').orientation).toBe('landscape');
	});
	it.each(['week', 'month'] as const)('fits moderately tall %s pages and preserves the extreme-page escape hatch', (kind) => {
		expect(pdfPageLayout(1600, 1131, kind)).toMatchObject({ count: 1, fit: 1 });
		expect(pdfPageLayout(1600, 1377, kind)).toMatchObject({ count: 1 });
		expect(pdfPageLayout(1600, 1377, kind).fit).toBeCloseTo(1600 * 210 / 297 / 1377);
		expect(pdfPageLayout(1600, 1600 * 210 / 297 * 1.55, kind).count).toBe(1);
		expect(pdfPageLayout(1600, 1800, kind)).toMatchObject({ count: 2, fit: 1 });
	});
	it('never shrinks a streaming project or an unclassified legacy page', () => {
		expect(pdfPageLayout(1600, 1377, 'project')).toMatchObject({ count: 2, fit: 1 });
		expect(pdfPageLayout(1600, 1377)).toMatchObject({ count: 2, fit: 1 });
		expect(pdfPageLayout(1600, 9000, 'project')).toMatchObject({ count: 8, fit: 1 });
	});
});
describe('localized safe file names', () => {
	it('names years in both languages', () => {
		expect(exportFileName({ kind: 'year', date: '2026-06-15' }, 'png')).toBe('手账 2026.png');
		setLang('en'); expect(exportFileName({ kind: 'year', date: '2026-06-15' }, 'pdf')).toBe('Planner 2026.pdf');
	});
	it('uses ISO week year, natural month and custom range', () => {
		setLang('zh');
		expect(exportFileName({ kind: 'week', date: '2027-01-01' }, 'png')).toBe('手账 2026-W53.png');
		expect(exportFileName({ kind: 'month', date: '2026-12-09' }, 'pdf')).toBe('手账 2026-12.pdf');
		expect(exportFileName({ kind: 'range', startDate: '2026-12-01', endDate: '2026-12-31' }, 'pdf')).toBe('手账 2026-12-01 至 2026-12-31.pdf');
	});
	it.each(['zh', 'en'] as const)('cleans forbidden characters, control bytes and trailing periods in %s', (language) => {
		setLang(language);
		const name = exportFileName({ kind: 'project', projectPath: 'Projects/Alpha.md', projectName: 'A\\/:*?"<>|B\n. ' }, 'png');
		expect(name).toBe(language === 'zh' ? '项目 AB.png' : 'Project AB.png');
	});
	it('provides English names without changing the stored project path', () => {
		setLang('en');
		expect(exportFileName({ kind: 'project', projectOverview: true }, 'pdf')).toBe('Projects overview.pdf');
		expect(exportFileName({ kind: 'project', projectPath: 'Projects/Alpha.md' }, 'png')).toBe('Project Alpha.png');
		expect(exportFileName({ kind: 'range', startDate: '2026-12-01', endDate: '2026-12-02' }, 'pdf')).toBe('Planner 2026-12-01 to 2026-12-02.pdf');
		expect(t('日期范围')).toBe('Date range');
		expect(t('选择日期')).toBe('Select date');
	});
});
