import { storageDefaults, type Lang } from '../i18n';

export const DEFAULT_SHARED_FOLDER = 'LexDays';

/** A shared folder must be a named folder inside the vault. */
export function cleanSharedFolder(value: unknown): string {
	if (typeof value !== 'string') return '';
	const path = value.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/');
	if (path.startsWith('/') || /[<>:"|?*]/.test(path) || path.split('/').some(p => p === '.' || p === '..')) return '';
	return path.replace(/\/$/, '');
}

function folders(value: unknown): string[] {
	return Array.isArray(value) ? [...new Set(value.map(cleanSharedFolder).filter(Boolean))] : [];
}

export function sharedFolderSettings(saved: Record<string, unknown>, lang: Lang) {
	const name = saved.sharedHabitFolderName;
	return {
		sharedFolder: cleanSharedFolder(saved.sharedFolder) || DEFAULT_SHARED_FOLDER,
		habitsInSharedFolder: saved.habitsInSharedFolder === true,
		sharedHabitFolderName: name === storageDefaults('en').habitFolder || name === storageDefaults('zh').habitFolder
			? name : storageDefaults(lang).habitFolder,
		previousSharedFolders: folders(saved.previousSharedFolders),
		previousHabitFolders: folders(saved.previousHabitFolders),
	};
}

export function sharedHabitFolder(s: ReturnType<typeof sharedFolderSettings>): string {
	return `${s.sharedFolder}/${s.sharedHabitFolderName}`;
}
