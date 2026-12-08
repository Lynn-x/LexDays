import { type App, TFile } from 'obsidian';
import { sectionEntries, type SectionEntry } from '../domain/note';
import { mismatchWeeklyPath } from '../domain/weeklyPath';
import type { TaskIndex } from './index';
import type { PeriodicNoteKind } from './dailyNotes';

export interface WeeklyNoteState {
	expectedWeeklyPath: string;
	weeklyNoteExists: boolean;
	mismatchWeeklyPath: string | null;
	focusEntries: SectionEntry[];
}

/** 与打开动作共用 periodicPath，保留平铺/嵌套既有文件兼容，绝不因提示重复创建。 */
export function weeklyNoteLocation(app: App, index: TaskIndex, date: string): Pick<WeeklyNoteState, 'expectedWeeklyPath' | 'weeklyNoteExists'> {
	const expectedWeeklyPath = index.periodicPath('weekly', date);
	return { expectedWeeklyPath, weeklyNoteExists: app.vault.getAbstractFileByPath(expectedWeeklyPath) instanceof TFile };
}

/** 只读当前周期文件，未命中路径的候选只看名字；绝不读取全部周记正文。 */
export async function readPeriodicEntries(app: App, index: TaskIndex, kind: PeriodicNoteKind, date: string): Promise<SectionEntry[]> {
	if (index.sandboxed) return [];
	const path = index.periodicPath(kind, date), file = app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) return [];
	const heading = index.settingsSnapshot()[kind === 'weekly' ? 'focusHeading' : 'goalsHeading'];
	return sectionEntries(await app.vault.cachedRead(file), heading);
}

export async function readWeeklyNote(app: App, index: TaskIndex, date: string): Promise<WeeklyNoteState> {
	await index.refreshStorageSettings();
	const location = weeklyNoteLocation(app, index, date);
	const focusEntries = await readPeriodicEntries(app, index, 'weekly', date);
	return { ...location, focusEntries,
		mismatchWeeklyPath: !index.sandboxed && !focusEntries.length
			? mismatchWeeklyPath(app.vault.getMarkdownFiles().map((file) => file.path), location.expectedWeeklyPath, date) : null };
}
