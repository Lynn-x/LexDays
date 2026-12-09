import type { App, TFile } from 'obsidian';
import { t } from '../../i18n';
import { showToast } from '../toast';
import { ExportError } from '../../domain/exportPages';

/** Only creates attachments: never modifies a note or overwrites an existing binary. */
export async function saveExport(app: App, fileName: string, bytes: Uint8Array): Promise<TFile> {
	let path: string;
	let file: TFile;
	try {
		path = await app.fileManager.getAvailablePathForAttachment(fileName);
		// Copy the view, so a pooled Buffer or Uint8Array offset cannot leak unrelated bytes.
		file = await app.vault.createBinary(path, new Uint8Array(bytes).buffer);
	} catch (error) { throw new ExportError('SAVE_FAILED', undefined, error); }
	showToast(t('已导出到 {path}', { path }), () => app.workspace.getLeaf(false).openFile(file), 10_000, t('打开'));
	return file;
}
