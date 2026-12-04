// 读习惯：习惯文件夹里每篇笔记一个习惯（属性：频率、开始、结束、显示在侧栏），今天打了哪些卡读日记属性「习惯」。
import { type App, TFile, TFolder, normalizePath } from 'obsidian';
import type { Habit } from '../domain/habit';
import { tagsOf } from '../domain/category';
import { frequencyValue, propertyValue } from '../domain/properties';

function asDate(v: unknown): string | undefined {
	if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
	return undefined;
}

export function listHabits(app: App, folder: string): Habit[] {
	// 空值明确表示库根目录，不暗中回落到中文文件夹。
	const dir = folder.trim() ? app.vault.getAbstractFileByPath(normalizePath(folder)) : app.vault.getRoot();
	if (!(dir instanceof TFolder)) return [];
	const out: Habit[] = [];
	for (const f of dir.children) {
		if (!(f instanceof TFile) || f.extension !== 'md') continue;
		const fm = app.metadataCache.getFileCache(f)?.frontmatter ?? {};
		out.push({
			name: f.basename,
			path: f.path,
			frequency: frequencyValue(propertyValue(fm, '频率')),
			start: asDate(propertyValue(fm, '开始')),
			end: asDate(propertyValue(fm, '结束')),
			sidebar: propertyValue(fm, '显示在侧栏') !== false,
			tags: tagsOf(fm.tags),
		});
	}
	return out.sort((a, b) => (a.start ?? '').localeCompare(b.start ?? '') || a.name.localeCompare(b.name));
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
