import { dataUrl } from './canvas';
import type { OptionalDownloads } from './downloads';
/** Constructed FontFaces are not in CSSOM. Export explicitly embeds their source. */
const exportFaces = new WeakMap<Document, string>();
export function downloadedFontCss(doc: Document): string { return exportFaces.get(doc) ?? ''; }
export class StickerFont {
	private faces = new Map<Document, FontFace>();
	constructor(private downloads: OptionalDownloads) {}
	async load(doc: Document): Promise<boolean> {
		if (this.faces.has(doc)) return true;
		const buffer = await this.downloads.read('font-lexdays-kai', 'lexdays-kai.woff2');
		if (!buffer || !doc.defaultView) return false;
		try {
			const face = new doc.defaultView.FontFace('LexDays Kai', buffer); await face.load();
			doc.fonts.add(face); this.faces.set(doc, face);
			exportFaces.set(doc, `@font-face{font-family:"LexDays Kai";src:url("${dataUrl(buffer, 'font/woff2')}") format("woff2");font-style:normal;font-weight:400;}`);
			return true;
		} catch { return false; }
	}
	clear(): void { for (const [doc, face] of this.faces) { doc.fonts.delete(face); exportFaces.delete(doc); } this.faces.clear(); }
}
