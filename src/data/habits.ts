// 读习惯：习惯文件夹里每篇笔记一个习惯（属性：频率、开始、结束、显示在侧栏），今天打了哪些卡读日记属性「习惯」。
import { type App, TFile, TFolder } from 'obsidian';
import type { Habit } from '../domain/habit';
import { tagsOf } from '../domain/category';
import { frequencyValue, propertyValue } from '../domain/properties';
import type { LexDaysSettings } from '../settings/defaults';
import { sharedHabitFolder } from '../settings/sharedFolders';
import { normalizeFolder } from './dailyNotes';

function asDate(v: unknown): string | undefined {
	if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
	return undefined;
}

export function habitFolders(s: LexDaysSettings): string[] {
	const shared = s.folderLayout === 'shared' && s.habitsInSharedFolder ? [sharedHabitFolder(s)] : [];
	return [...new Set([...shared, normalizeFolder(s.habitFolder), ...s.previousHabitFolders])];
}

export function listHabits(app: App, source: LexDaysSettings | string): Habit[] {
	const out = new Map<string, Habit>();
	for (const folder of typeof source === 'string' ? [normalizeFolder(source)] : habitFolders(source)) {
		const dir = folder ? app.vault.getAbstractFileByPath(folder) : app.vault.getRoot();
		if (!(dir instanceof TFolder)) continue;
		for (const f of dir.children) {
			// Check-ins identify habits by name. Prefer the current folder when copies exist.
			if (!(f instanceof TFile) || f.extension !== 'md' || out.has(f.basename)) continue;
			const fm = app.metadataCache.getFileCache(f)?.frontmatter ?? {};
			out.set(f.basename, {
				name: f.basename,
				path: f.path,
				frequency: frequencyValue(propertyValue(fm, '频率')),
				start: asDate(propertyValue(fm, '开始')),
				end: asDate(propertyValue(fm, '结束')),
				sidebar: propertyValue(fm, '显示在侧栏') !== false,
				tags: tagsOf(fm.tags),
			});
		}
	}
	return [...out.values()].sort((a, b) => (a.start ?? '').localeCompare(b.start ?? '') || a.name.localeCompare(b.name));
}

export function checkedHabits(app: App, dailyPath: string | undefined): string[] {
	if (!dailyPath) return [];
	const f = app.vault.getAbstractFileByPath(dailyPath);
	if (!(f instanceof TFile)) return [];
	const v = propertyValue(app.metadataCache.getFileCache(f)?.frontmatter ?? {}, '习惯');
	if (Array.isArray(v)) return v.map(String);
	if (typeof v === 'string' && v) return [v];
	return [];
}
