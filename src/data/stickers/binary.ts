import type { App } from 'obsidian';
import type { Tx } from '../writer';

export async function sha256(bytes: ArrayBuffer): Promise<string> {
	return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((n) => n.toString(16).padStart(2, '0')).join('');
}
export async function readOptional(app: App, path: string): Promise<ArrayBuffer | null> {
	return await app.vault.adapter.exists(path) ? app.vault.adapter.readBinary(path) : null;
}
/** Attachments use the host trash policy. Never overwrite an occupied path on undo. */
export async function binaryChange(tx: Tx, app: App, path: string, after: ArrayBuffer | null, owner?: string, canTrash?: () => boolean): Promise<void> {
	const before = await readOptional(app, path);
	if (after && before !== null) throw new Error('Attachment already exists');
	if (!after && (!before || canTrash?.() === false)) return;
	const expected = after && await sha256(after);
	let applied = false;
	const put = async (bytes: ArrayBuffer | null) => {
		if (bytes) await app.vault.createBinary(path, bytes);
		else {
			const file = app.vault.getFileByPath(path);
			if (!file) throw new Error('Attachment unavailable');
			await app.fileManager.trashFile(file);
		}
	};
	await tx.effect({
		apply: async () => { await put(after); applied = true; },
		unchanged: async () => {
			if (owner) {
				const refs = app.metadataCache.resolvedLinks;
				if (!refs || Object.entries(refs).some(([p, links]) => (links[path] ?? 0) > (owner === p ? 1 : 0))) return false;
			}
			const current = await readOptional(app, path);
			return current === null ? expected === null : expected !== null && await sha256(current) === expected;
		},
		revert: async () => { if (applied) await put(before); },
	});
}
