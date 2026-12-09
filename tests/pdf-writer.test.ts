import { describe, expect, it } from 'vitest';
import { imagePdf } from '../src/data/export/pdfWriter';

const jpeg = new Uint8Array([255, 216, 255, 224, 0, 2, 128, 255, 217]);
const image = { jpeg, width: 3200, height: 2262 };
describe('portable PDF writer', () => {
	it('supports a portrait MediaBox per page while retaining the landscape default in a mixed PDF', () => {
		const bytes = imagePdf([{ ...image, width: 2262, height: 3200, page: { width: 595.275591, height: 841.889764 } }, image]);
		const text = new TextDecoder().decode(bytes);
		expect(text).toContain('/MediaBox [0 0 595.275591 841.889764]');
		expect(text).toContain('/MediaBox [0 0 841.889764 595.275591]');
		expect(text).toContain('/Type /Pages /Count 2');
		expect(text).toContain('595.11083 0 0 841.88976 0 0.00000 cm');
	});
	it.each([{ width: 0, height: 1 }, { width: NaN, height: 1 }, { width: 1, height: Infinity }])('rejects invalid page dimensions %j', (page) => {
		expect(() => imagePdf([{ ...image, page }])).toThrow('INVALID_PDF_IMAGE');
	});
	it.each([1, 2, 66])('writes a %i-page PDF with byte-accurate xref, stream lengths and page tree', (count) => {
		const bytes = imagePdf(Array.from({ length: count }, () => image));
		const text = Buffer.from(bytes).toString('latin1');
		expect(text.startsWith('%PDF-1.4\n%')).toBe(true);
		expect(text.endsWith('%%EOF\n')).toBe(true);
		expect(text).toContain(`/Type /Pages /Count ${count} /Kids [`);
		expect([...text.matchAll(/\/Type \/Page\b/g)]).toHaveLength(count);
		const xrefOffset = Number(/startxref\n(\d+)/.exec(text)![1]);
		expect(text.slice(xrefOffset, xrefOffset + 4)).toBe('xref');
		const lines = text.slice(xrefOffset).split('\n');
		expect(lines[1]).toBe(`0 ${3 + count * 3}`);
		expect(lines[2]).toBe('0000000000 65535 f ');
		for (let id = 1; id < 3 + count * 3; id++) {
			const offset = Number(lines[id + 2]!.slice(0, 10));
			expect(text.slice(offset, offset + `${id} 0 obj`.length)).toBe(`${id} 0 obj`);
		}
		for (const match of text.matchAll(/\/Length (\d+) >>\nstream\n/g)) {
			const start = match.index + match[0].length;
			expect(text.slice(start + Number(match[1]), start + Number(match[1]) + 10)).toBe('\nendstream');
		}
	});
	it('keeps short final strips at the top of an A4 page with their aspect ratio', () => {
		const text = new TextDecoder().decode(imagePdf([{ ...image, height: 200 }]));
		expect(text).toMatch(/841\.88976 0 0 52\.61811 0 542\.65748 cm/);
	});
	it('rejects empty page lists, invalid dimensions and non-JPEG streams', () => {
		expect(() => imagePdf([])).toThrow('EMPTY_EXPORT');
		for (const broken of [{ ...image, width: 0 }, { ...image, height: NaN }, { ...image, jpeg: new Uint8Array([137, 80, 78, 71]) }]) expect(() => imagePdf([broken])).toThrow('INVALID_PDF_IMAGE');
	});
});
