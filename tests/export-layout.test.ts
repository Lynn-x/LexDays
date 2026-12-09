import { describe, expect, it } from 'vitest';
import { readFlowLayout } from '../src/data/export/layout';

function fixture(fail = false, query: { columns?: [string, string]; rows?: [string, string]; typed?: Record<string, string>; flow?: Record<string, string>; tag?: string } = {}) {
	let attached = false, removed = false;
	const properties = new Map<string, string>();
	const child = { tagName: 'SPAN', removeAttribute: () => {}, replaceChildren: () => {} };
	const probe = {
		tagName: 'DIV', querySelectorAll: () => [child], removeAttribute: () => {},
		classList: { add: (cls: string) => properties.set(cls, 'hidden') },
		setAttribute: () => {}, remove: () => { removed = true; attached = false; },
	};
	const sourceChild = { localName: query.tag ?? 'span', ...(query.typed ? { computedStyleMap: () => ({ get: (prop: string) => query.typed?.[prop] }) } : {}) };
	const element = {
		cloneNode: () => probe, querySelectorAll: () => [sourceChild],
		parentElement: { appendChild: () => { attached = true; } },
		ownerDocument: { defaultView: { getComputedStyle: (node: unknown, pseudo: string | null) => {
			expect(attached).toBe(true);
			expect(properties.get('lp-export-probe')).toBe('hidden');
			if (fail) throw new Error('CSS read failed');
			return { getPropertyValue: (prop: string) => {
				const tracks = prop === 'grid-template-columns' ? query.columns : prop === 'grid-template-rows' ? query.rows : undefined;
				return query.flow?.[prop] ?? (tracks ? tracks[node === sourceChild ? 0 : 1] : prop.startsWith('grid-') ? 'repeat(2, minmax(0px, 1fr))' : pseudo ? '12px' : 'auto');
			} };
		} } },
	} as unknown as HTMLElement;
	return { element, sourceChild, state: () => ({ attached, removed }) };
}

describe('export layout before used pixel sizing', () => {
	it('keeps auto text dimensions, authored grid tracks and pseudo sizes while fixing the page', () => {
		const { element, sourceChild, state } = fixture();
		const layout = readFlowLayout(element);
		expect(layout.get(sourceChild as Element)?.get('width')).toBe('auto');
		expect(layout.get(sourceChild as Element)?.get('height')).toBe('auto');
		expect(layout.get(sourceChild as Element)?.get('::beforewidth')).toBe('12px');
		expect(layout.get(element)?.has('width')).toBe(false);
		expect(layout.get(element)?.get('height')).toBe('auto');
		expect(layout.get(element)?.get('grid-template-rows')).toContain('1fr');
		expect(state()).toEqual({ attached: false, removed: true });
	});
	it('always removes the hidden probe when style resolution throws', () => {
		const { element, state } = fixture(true);
		expect(() => readFlowLayout(element)).toThrow('CSS read failed');
		expect(state()).toEqual({ attached: false, removed: true });
	});
	it('preserves the two columns and rows activated by a visible container query', () => {
		const { element, sourceChild } = fixture(false, { columns: ['490px 409px', 'minmax(0px, 1fr)'], rows: ['30px 40px', 'auto'] });
		const layout = readFlowLayout(element).get(sourceChild as Element)!;
		expect(layout.get('grid-template-columns')).toBe('490px 409px');
		expect(layout.get('grid-template-rows')).toBe('30px 40px');
		expect(layout.get('width')).toBe('auto');
	});
	it('uses visible computed rules for same-count queries and percentage sizing when Typed OM is available', () => {
		const columns = 'minmax(0px, 1.2fr) minmax(0px, 1fr)';
		const { element, sourceChild } = fixture(false, { typed: { 'grid-template-columns': columns, width: '80%', height: 'auto' } });
		const layout = readFlowLayout(element).get(sourceChild as Element)!;
		expect(layout.get('grid-template-columns')).toBe(columns);
		expect(layout.get('width')).toBe('80%');
		expect(layout.get('height')).toBe('auto');
	});
	it.each([
		['24px 30px 30px', 'auto repeat(2, minmax(0px, 1fr))'],
		['24px 30px 30px 30px 30px', '[label] auto repeat(2, minmax(0px, 1fr) auto) [end]'],
	])('retains the natural CJK label track when %s has the same tracks as %s', (visible, flow) => {
		const { element, sourceChild } = fixture(false, { columns: [visible, flow] });
		expect(readFlowLayout(element).get(sourceChild as Element)?.get('grid-template-columns')).toBe(flow);
	});
	it.each(['typed', 'fallback'])('preserves auto margins and authored shorthand/physical/logical values via %s', (mode) => {
		const margins = {
			margin: '1px 2px 3px auto', 'margin-top': '1px', 'margin-right': '2px', 'margin-bottom': '3px', 'margin-left': 'auto',
			'margin-inline': 'auto 2px', 'margin-inline-start': 'auto', 'margin-inline-end': '2px',
			'margin-block': '1px 3px', 'margin-block-start': '1px', 'margin-block-end': '3px',
		};
		const { element, sourceChild } = fixture(false, mode === 'typed' ? { typed: margins } : { flow: margins });
		const layout = readFlowLayout(element).get(sourceChild as Element)!;
		for (const [prop, value] of Object.entries(margins)) expect(layout.get(prop), prop).toBe(value);
	});
	it('retains auto margins on fixed graphics without replacing their measured dimensions', () => {
		const { element, sourceChild } = fixture(false, { tag: 'svg', typed: { width: 'auto', 'margin-top': 'auto', 'margin-left': 'auto' } });
		const layout = readFlowLayout(element).get(sourceChild as Element)!;
		expect(layout.has('width')).toBe(false);
		expect(layout.get('margin-top')).toBe('auto');
		expect(layout.get('margin-left')).toBe('auto');
	});
});
