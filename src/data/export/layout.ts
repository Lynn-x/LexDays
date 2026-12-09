// Typed OM returns computed sizing rules with the visible container queries
// applied. CSSOM's display:none fallback preserves auto sizes, but loses those
// queries: never let it replace a visible grid with a different track count.
const FLOW_PROPERTIES = [
	'width', 'height', 'inline-size', 'block-size', 'grid-template-columns', 'grid-template-rows',
	// Shorthands and physical/logical aliases must all retain auto; a later
	// resolved margin declaration could otherwise overwrite it with used pixels.
	'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
	'margin-inline', 'margin-inline-start', 'margin-inline-end',
	'margin-block', 'margin-block-start', 'margin-block-end',
];
type ComputedSizing = Element & { computedStyleMap?: () => { get: (property: string) => { toString(): string } | undefined } };

function trackCount(value: string): number | null {
	if (value === 'none') return 0;
	if (/\b(?:subgrid|masonry)\b/.test(value)) return null;
	const tracks: string[] = [];
	let depth = 0, token = '';
	for (const char of value.replace(/\[[^\]]*\]/g, '').trim() + ' ') {
		if (/\s/.test(char) && depth === 0) {
			if (token) tracks.push(token);
			token = '';
		} else {
			token += char;
			if (char === '(') depth++;
			if (char === ')') depth--;
		}
	}
	let count = 0;
	for (const track of tracks) {
		if (!track.startsWith('repeat(')) { count++; continue; }
		const repeat = /^repeat\(\s*(\d+)\s*,([\s\S]*)\)$/.exec(track);
		const repeated = repeat ? trackCount(repeat[2]!) : null;
		if (repeated === null) return null;
		count += Number(repeat![1]) * repeated;
	}
	return count;
}

export function readFlowLayout(element: HTMLElement): Map<Element, Map<string, string>> {
	const doc = element.ownerDocument;
	const win = doc.defaultView!;
	const probe = element.cloneNode(true) as HTMLElement;
	const sources = [element, ...element.querySelectorAll('*')];
	const targets = [probe, ...probe.querySelectorAll('*')];
	const result = new Map<Element, Map<string, string>>();
	// The probe only resolves CSS. Never reload media or run embedded content.
	for (const target of targets) {
		for (const attr of ['src', 'srcset', 'srcdoc', 'data', 'poster', 'href', 'xlink:href']) target.removeAttribute(attr);
		if (['SCRIPT', 'STYLE', 'LINK', 'IFRAME', 'OBJECT', 'EMBED'].includes(target.tagName.toUpperCase())) target.replaceChildren();
	}
	probe.classList.add('lp-export-probe');
	probe.setAttribute('aria-hidden', 'true');
	try {
		(element.parentElement ?? doc.body).appendChild(probe);
		for (let i = 0; i < sources.length; i++) {
			const source = sources[i]! as ComputedSizing;
			const typed = source.computedStyleMap?.();
			const values = new Map<string, string>();
			for (const pseudo of ['', '::before', '::after']) {
				const computed = win.getComputedStyle(targets[i]!, pseudo || null);
				const visible = win.getComputedStyle(source, pseudo || null);
				for (const prop of FLOW_PROPERTIES) {
					// Keep the canvas width and replaced graphics fixed. An auto root
					// height must stay auto too, or descendant percentages gain a new
					// definite containing height (and can add a blank printed page).
					if (!prop.startsWith('margin') && ['svg', 'canvas', 'img', 'video'].includes(sources[i]!.localName)) continue;
					if (i === 0 && ['width', 'inline-size'].includes(prop)) continue;
					let value = !pseudo ? typed?.get(prop)?.toString() : undefined;
					if (!value) {
						value = computed.getPropertyValue(prop);
						if (prop.startsWith('grid-')) {
							const used = visible.getPropertyValue(prop);
							const flowCount = trackCount(value), usedCount = trackCount(used);
							if (flowCount !== null && usedCount !== null && flowCount !== usedCount) value = used;
						}
					}
					values.set(pseudo + prop, value);
				}
			}
			result.set(sources[i]!, values);
		}
	} finally { probe.remove(); }
	return result;
}
