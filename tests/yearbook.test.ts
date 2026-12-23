import { describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { render } from 'svelte/server';
import type LexDaysPlugin from '../src/main';
import { monthPageIndex, solarTerms, weekMonth, weekPageIndex, yearbookPlan } from '../src/domain/yearbook';
import { imagePdf, type PdfLink } from '../src/data/export/pdfWriter';
import { initialSettings } from '../src/settings/defaults';
import YearbookPage from '../src/views/export/YearbookPage.svelte';

const jpeg = new Uint8Array([255, 216, 0, 255, 217]);

describe('全年计划本页序', () => {
	it('年页、My 100、12 个月，再接覆盖全年每一天的周页', () => {
		for (const year of [2025, 2026, 2027, 2028, 2012]) {
			for (const firstDay of [0, 1] as const) {
				const plan = yearbookPlan(year, firstDay);
				expect(plan.pages.slice(0, 14).map((p) => p.kind)).toEqual(['year', 'my100', ...Array(12).fill('month')]);
				expect(plan.pages.length).toBeGreaterThanOrEqual(67);
				expect(plan.pages.length).toBeLessThanOrEqual(68);
				expect(weekPageIndex(plan, `${year}-01-01`)).toBe(14);
				expect(weekPageIndex(plan, `${year}-12-31`)).toBe(plan.pages.length - 1);
			}
		}
	});
	it('月签和周页所属月份', () => {
		expect(monthPageIndex(1)).toBe(2);
		expect(monthPageIndex(12)).toBe(13);
		const plan = yearbookPlan(2027, 1);
		const first = plan.pages[14]!;
		expect(first.kind === 'week' && weekMonth(first)).toBe(1);
		expect(weekPageIndex(plan, '2028-01-10')).toBeNull();
	});
	it('节气', () => {
		const terms = solarTerms(2026);
		expect(terms.get('2026-02-04')).toBe('立春');
		expect(terms.get('2026-02-18')).toBe('雨水');
		expect(terms.get('2026-04-05')).toBe('清明');
		expect(terms.get('2026-12-22')).toBe('冬至');
		expect(terms.size).toBe(24);
	});
});

describe('PDF 页内链接', () => {
	it('写出无边框的 GoTo 链接，指向目标页对象', () => {
		const pdf = new TextDecoder('latin1').decode(imagePdf([
			{ jpeg, width: 100, height: 50, links: [{ x: 0, y: 0, width: 10, height: 10, target: 1 }, { x: 0, y: 0, width: 10, height: 10, target: 9 }] },
			{ jpeg, width: 100, height: 50 },
		]));
		expect(pdf).toMatch(/\/Annots \[<< \/Type \/Annot \/Subtype \/Link \/Rect \[[\d. ]+\] \/Border \[0 0 0\] \/Dest \[6 0 R \/Fit\] >>\]/);
		expect(pdf.match(/\/Subtype \/Link/g)).toHaveLength(1);
	});
});

describe('空白年份（2027）的全年计划本', () => {
	const plan = yearbookPlan(2027, 1);
	const plugin = { settings: initialSettings('zh', false), showLunar: () => false } as unknown as LexDaysPlugin;
	const targets = (index: number) => [...render(YearbookPage, { props: { plugin, plan, index, content: 'blank' } }).body.matchAll(/data-lp-yb-to="(\d+)"/g)].map((m) => Number(m[1]));

	it('页序完整：年页、My 100、1–12 月，周页首尾相接盖住全年每一天', () => {
		expect(plan.pages.slice(0, 14).map((p) => p.kind === 'month' ? p.month : p.kind)).toEqual(['year', 'my100', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
		const weeks = plan.pages.slice(14);
		expect(weeks.every((p) => p.kind === 'week')).toBe(true);
		expect(weeks).toHaveLength(plan.weekStarts.length);
		weeks.forEach((p, i) => {
			if (p.kind !== 'week') return;
			expect(p.week).toBe(i);
			expect(p.start).toBe(plan.weekStarts[i]);
			if (i) expect(Date.parse(p.start) - Date.parse(plan.weekStarts[i - 1]!)).toBe(7 * 864e5);
		});
		const first = weeks[0]!, last = weeks.at(-1)!;
		expect(first.kind === 'week' && first.start <= '2027-01-01' && first.end >= '2027-01-01').toBe(true);
		expect(last.kind === 'week' && last.start <= '2027-12-31' && last.end >= '2027-12-31').toBe(true);
	});

	it('空白页不读笔记，每页都有指向本册之内的跳转热区', () => {
		for (const index of [0, 1, 2, 8, 13, 14, 40, plan.pages.length - 1]) {
			const html = render(YearbookPage, { props: { plugin, plan, index, content: 'blank' } }).body;
			expect(html).toContain('2027');
			const to = targets(index);
			expect(to.length).toBeGreaterThan(0);
			for (const target of to) {
				expect(target).toBeGreaterThanOrEqual(0);
				expect(target).toBeLessThan(plan.pages.length);
			}
			expect(to).toContain(0);
			expect(to).toContain(1);
		}
		// 月页能跳到本月的周页，周页能前后翻
		expect(targets(monthPageIndex(3))).toContain(weekPageIndex(plan, '2027-03-15')!);
		expect(targets(20)).toEqual(expect.arrayContaining([19, 21]));
	});

	it('按热区生成的 PDF 带 /Annots /Link /Dest 页内跳转，目标是对应页对象', () => {
		const jpeg = new Uint8Array([255, 216, 0, 255, 217]);
		const pages = [0, monthPageIndex(1), 14];
		const images = pages.map((index) => ({
			jpeg, width: 100, height: 70,
			links: targets(index).filter((t) => pages.includes(t)).map((t): PdfLink => ({ x: 1, y: 1, width: 10, height: 5, target: pages.indexOf(t) })),
		}));
		const pdf = new TextDecoder('latin1').decode(imagePdf(images));
		expect(pdf.startsWith('%PDF-')).toBe(true);
		expect(pdf).toContain('/Annots [');
		expect(pdf).toContain('/Subtype /Link');
		expect(pdf).toMatch(/\/Dest \[\d+ 0 R \/Fit\]/);
		const links = pdf.match(/\/Subtype \/Link/g)!.length;
		expect(links).toBe(images.reduce((n, img) => n + img.links.length, 0));
		const pageObjects = [...pdf.matchAll(/(\d+) 0 obj\s*<< \/Type \/Page\b/g)].map((m) => m[1]);
		for (const dest of pdf.matchAll(/\/Dest \[(\d+) 0 R/g)) expect(pageObjects).toContain(dest[1]);
	});
});
