import { ExportError } from '../../domain/exportPages';
import { exportDeadline } from './runtime';
import { fontWeightsMatch } from './styles';
import { readFlowLayout } from './layout';

const SVG_NS = 'http://www.w3.org/2000/svg';
const URLS = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;
let serial = 0;

export async function waitForExportAssets(element: HTMLElement): Promise<void> {
	try {
		await exportDeadline(Promise.all([element.ownerDocument.fonts.ready, ...[...element.querySelectorAll('img')].map((img) => img.decode())]), 'ASSET_TIMEOUT');
	} catch (error) {
		if (error instanceof ExportError) throw error;
		throw new ExportError('ASSET_LOAD_FAILED', 'IMAGE_LOAD', error);
	}
}

/** A static clone: resolved CSS, pseudo elements, local SVG defs, fonts and assets travel together. */
export async function snapshot(element: HTMLElement): Promise<HTMLElement> {
	const doc = element.ownerDocument;
	const win = doc.defaultView;
	if (!win) throw new ExportError('RASTER_FAILED');
	await waitForExportAssets(element);
	const layout = readFlowLayout(element);
	const assets = new Map<string, Promise<string>>();
	const fragments = new Set<string>();
	const pseudoRules: string[] = [];
	const prefix = ++serial;
	const families = new Set<string>();
	const css = doc.createElement('style');
	async function asset(url: string): Promise<string> {
		if (url.startsWith('data:')) return url;
		let pending = assets.get(url);
		if (!pending) {
			pending = (async () => {
				const abort = new AbortController();
				const response = await exportDeadline(win!.fetch(url, { signal: abort.signal }), 'ASSET_TIMEOUT', 5000, () => abort.abort());
				if (!response.ok) throw new ExportError('ASSET_LOAD_FAILED');
				const blob = await response.blob();
				return new Promise<string>((resolve, reject) => {
					const reader = new win!.FileReader();
					reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new ExportError('ASSET_LOAD_FAILED'));
					reader.onerror = () => reject(new ExportError('ASSET_LOAD_FAILED'));
					reader.readAsDataURL(blob);
				});
			})();
			assets.set(url, pending);
		}
		return pending;
	}
	function fragment(url: string): string | null {
		if (url.startsWith('#')) return url.slice(1);
		const parsed = new URL(url, doc.baseURI);
		return parsed.hash && parsed.href.split('#')[0] === doc.URL.split('#')[0] ? parsed.hash.slice(1) : null;
	}
	async function inline(value: string, fontBase?: string): Promise<string> {
		for (const match of [...value.matchAll(URLS)]) {
			const url = (match[1] ?? match[2] ?? match[3] ?? '').trim();
			const id = fragment(url);
			if (id) fragments.add(id);
			// Computed declarations are already resolved. Keep local defs/data; never
			// copy theme @imports or decorative network resources into foreignObject.
			const data = id ? '#' + id : url.startsWith('data:') ? url : fontBase ? await asset(new URL(url, fontBase).href) : '';
			value = value.replace(match[0], data ? `url("${data}")` : 'none');
		}
		return value;
	}
	async function style(source: Element, target: Element, pseudo?: string): Promise<string> {
		const computed = win!.getComputedStyle(source, pseudo);
		families.add(computed.fontFamily);
		if (pseudo && ['none', 'normal', ''].includes(computed.content)) return '';
		const declarations = doc.createElement('span').style;
		const values: string[] = [];
		// Custom properties include unused theme assets, often repeated on every
		// node. The longhand computed values below already contain their result.
		for (const prop of computed) {
			if (prop.startsWith('--')) continue;
			const value = layout.get(source)?.get((pseudo ?? '') + prop) ?? computed.getPropertyValue(prop);
			values.push(`${prop}:${value.includes('url(') ? await inline(value) : value};`);
		}
		declarations.cssText = values.join('');
		declarations.setProperty('animation', 'none');
		declarations.setProperty('transition', 'none');
		if (source === element && !pseudo) {
			declarations.setProperty('position', 'relative');
			declarations.setProperty('inset', 'auto');
			declarations.setProperty('transform', 'none');
		}
		if (!pseudo) target.setAttribute('style', declarations.cssText);
		return declarations.cssText;
	}
	async function clone(source: Element): Promise<Element> {
		if (['SCRIPT', 'STYLE', 'LINK', 'IFRAME', 'OBJECT', 'EMBED'].includes(source.tagName.toUpperCase())) return doc.createElement('span');
		let target = source.cloneNode(false) as Element;
		if (source.tagName === 'CANVAS') {
			target = doc.createElement('img');
			target.setAttribute('src', (source as HTMLCanvasElement).toDataURL());
		}
		for (const attribute of [...target.attributes]) if (attribute.name.startsWith('on')) target.removeAttribute(attribute.name);
		await style(source, target);
		for (const pseudo of ['::before', '::after']) {
			const text = await style(source, target, pseudo);
			if (text) {
				const cls = `lp-export-pseudo-${prefix}-${pseudoRules.length}`;
				target.classList.add(cls);
				pseudoRules.push(`.${cls}${pseudo}{${text}}`);
			}
		}
		if (source.tagName === 'INPUT') {
			const input = source as HTMLInputElement;
			target.toggleAttribute('checked', input.checked);
			target.setAttribute('value', input.value);
		}
		for (const attr of ['src', 'href', 'xlink:href']) {
			const url = target.getAttribute(attr);
			if (!url) continue;
			const id = fragment(url);
			if (id) { fragments.add(id); target.setAttribute(attr, '#' + id); }
			else if (attr === 'src' || source.localName === 'image') target.setAttribute(attr, await asset(new URL(url, doc.baseURI).href));
			else target.removeAttribute(attr);
		}
		target.removeAttribute('srcset');
		for (const child of source.childNodes) target.appendChild(child.nodeType === 1 ? await clone(child as Element) : child.cloneNode(true));
		return target;
	}
	const root = await clone(element) as HTMLElement;
	const defs = doc.createElementNS(SVG_NS, 'svg');
	defs.setAttribute('width', '0'); defs.setAttribute('height', '0');
	const copied = new Set<string>();
	for (const id of fragments) {
		if (copied.has(id) || root.querySelector(`[id="${win.CSS.escape(id)}"]`)) continue;
		copied.add(id);
		const source = doc.getElementById(id);
		if (source) defs.appendChild(await clone(source));
	}
	const loadedFonts = [...doc.fonts].filter((face) => face.status === 'loaded');
	async function fonts(rules: CSSRuleList, base: string): Promise<string[]> {
		const out: string[] = [];
		for (const rule of rules) {
			if (rule.cssText.startsWith('@font-face')) {
				const face = rule as CSSFontFaceRule;
				const family = face.style.getPropertyValue('font-family').replace(/["']/g, '').trim();
				const used = [...families].some((list) => list.replace(/["']/g, '').split(',').some((part) => part.trim() === family));
				const loaded = loadedFonts.some((font) => font.family.replace(/["']/g, '') === family && font.style === (face.style.fontStyle || 'normal') && fontWeightsMatch(font.weight, face.style.fontWeight));
				if (used && loaded) {
					// Unloaded fallback/italic faces may reference nonexistent files in a
					// third-party theme. They must not make a rendered page unexportable.
					try { out.push(await inline(rule.cssText, base)); } catch { /* Preserve the browser's existing font fallback. */ }
				}
			} else if ('cssRules' in rule) out.push(...await fonts((rule as CSSGroupingRule).cssRules, base));
		}
		return out;
	}
	const faces: string[] = [];
	for (const sheet of doc.styleSheets) {
		let rules: CSSRuleList;
		try { rules = sheet.cssRules; } catch { continue; /* Cross-origin theme sheets are covered by computed styles. */ }
		faces.push(...await fonts(rules, sheet.href || doc.baseURI));
	}
	css.textContent = [...new Set(faces), ...pseudoRules].join('\n');
	root.prepend(css, defs);
	return root;
}
