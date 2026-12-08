import type { App, TFile } from 'obsidian';
import { t } from '../../i18n';
import { showToast } from '../toast';

/** Only creates attachments: never modifies a note or overwrites an existing binary. */
export async function saveExport(app: App, fileName: string, bytes: Uint8Array): Promise<TFile> {
	const path = await app.fileManager.getAvailablePathForAttachment(fileName);
	// Copy the view, so a pooled Buffer or Uint8Array offset cannot leak unrelated bytes.
	const file = await app.vault.createBinary(path, new Uint8Array(bytes).buffer);
	showToast(t('已导出到 {path}', { path }), () => app.workspace.getLeaf(false).openFile(file), 10_000, t('打开'));
	return file;
}
