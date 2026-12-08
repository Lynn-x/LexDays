import { ExportError } from '../../domain/exportPages';

export type ExportTheme = 'current' | 'light';

/** Frontend mounts its read-only components here, then disposes them before disposing this host. */
export async function createExportContainer(doc: Document, theme: ExportTheme): Promise<{ element: HTMLElement; dispose: () => void }> {
	const element = doc.createElement('div');
	element.className = 'lp-export ' + (theme === 'light' ? 'theme-light' : doc.body.classList.contains('theme-dark') ? 'theme-dark' : 'theme-light');
	element.dataset.lpPalette = doc.body.dataset.lpPalette ?? 'theme';
	element.setAttribute('aria-hidden', 'true');
	doc.body.appendChild(element);
	try {
		if (theme === 'light') await lightVariables(doc, element);
		return { element, dispose: () => element.remove() };
	} catch (error) { element.remove(); throw error; }
}

/** Resolve the installed theme's LIGHT variables in an isolated document, never toggling the UI. */
async function lightVariables(doc: Document, target: HTMLElement): Promise<void> {
	const frame = doc.createElement('iframe');
	frame.className = 'lp-export-theme';
	frame.setAttribute('aria-hidden', 'true');
	doc.body.appendChild(frame);
	try {
		const child = frame.contentDocument;
		if (!child?.defaultView) throw new ExportError('RASTER_FAILED');
		child.body.className = doc.body.className;
		child.body.classList.remove('theme-dark'); child.body.classList.add('theme-light');
		for (const attr of [...doc.body.attributes]) if (attr.name.startsWith('data-')) child.body.setAttribute(attr.name, attr.value);
		// Appearance settings are inline on body; preserve the user's font choices and scale.
		for (const prop of doc.body.style) if (prop.startsWith('--planner-') || prop.startsWith('--lp-')) child.body.style.setProperty(prop, doc.body.style.getPropertyValue(prop));
		await Promise.all([...doc.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link[rel="stylesheet"]')].map(async (source) => {
			const clone = source.cloneNode(true) as HTMLStyleElement | HTMLLinkElement;
			if (source.tagName !== 'LINK') { child.head.appendChild(clone); return; }
			(clone as HTMLLinkElement).href = (source as HTMLLinkElement).href;
			await new Promise<void>((resolve, reject) => {
				const timeout = doc.defaultView!.setTimeout(() => reject(new ExportError('ASSET_LOAD_FAILED')), 10_000);
				clone.onload = () => { doc.defaultView!.clearTimeout(timeout); resolve(); };
				clone.onerror = () => { doc.defaultView!.clearTimeout(timeout); reject(new ExportError('ASSET_LOAD_FAILED')); };
				child.head.appendChild(clone);
			});
		}));
		const computed = child.defaultView.getComputedStyle(child.body);
		for (const prop of computed) if (prop.startsWith('--')) target.style.setProperty(prop, computed.getPropertyValue(prop));
	} finally { frame.remove(); }
}
