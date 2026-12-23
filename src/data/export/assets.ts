import type { App } from 'obsidian';
import { dataUrl } from '../stickers/canvas';
let readAsset: ((url: string) => Promise<string>) | undefined;
/** Only paths beneath this vault's local resource prefix are read. No network. */
export function configureExportAssets(app: App): void {
	readAsset = async (url) => {
		const root = app.vault.adapter.getResourcePath('').split('?')[0]!.replace(/\/?$/, '/');
		const value = url.split('?')[0]!;
		if (!value.startsWith(root)) throw new Error('External export asset');
		const path = decodeURIComponent(value.slice(root.length)).replace(/^\/+/, '');
		if (!path || path.includes('\\') || path.split('/').some(p => !p || p === '..' || p === '.')) throw new Error('Invalid export asset');
		const extension = path.split('.').pop()?.toLowerCase() ?? '';
		const mime: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' };
		if (!mime[extension]) throw new Error('Invalid export asset');
		return dataUrl(await app.vault.adapter.readBinary(path), mime[extension]);
	};
}
export async function localExportAsset(url: string, doc: Document): Promise<string> {
	if (url.startsWith('data:')) return url;
	if (readAsset && !url.startsWith('blob:')) return readAsset(url);
	// Existing local image URLs can be painted without opening another connection.
	if (!/^(?:app:|capacitor:|blob:|file:)/.test(url)) throw new Error('External export asset');
	const img = new doc.defaultView!.Image(); img.src = url; await img.decode();
	const canvas = doc.createElement('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
	const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas unavailable');
	context.drawImage(img, 0, 0); return canvas.toDataURL('image/png');
}
