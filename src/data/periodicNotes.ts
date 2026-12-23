import { type App, TFile } from 'obsidian';
import { extractWeeklySummary, sectionEntries, type SectionEntry } from '../domain/note';
import { WEEKLY_SUMMARY_FALLBACKS } from '../i18n';
import type { TaskIndex } from './index';
import type { PeriodicNoteKind } from './dailyNotes';

export interface WeeklyNoteState {
	expectedWeeklyPath: string;
	weeklyNoteExists: boolean;
	focusEntries: SectionEntry[];
	summary?: string;
}

/** 与打开动作共用 periodicPath，保留平铺/嵌套既有文件兼容，避免重复创建。 */
export function weeklyNoteLocation(app: App, index: TaskIndex, date: string): Pick<WeeklyNoteState, 'expectedWeeklyPath' | 'weeklyNoteExists'> {
	const expectedWeeklyPath = index.periodicPath('weekly', date);
	return { expectedWeeklyPath, weeklyNoteExists: app.vault.getAbstractFileByPath(expectedWeeklyPath) instanceof TFile };
}

/** 只读当前配置解析到的周期文件，不枚举或读取其他笔记。 */
export async function readPeriodicEntries(app: App, index: TaskIndex, kind: PeriodicNoteKind, date: string, missing?: string[]): Promise<SectionEntry[]> {
	if (index.sandboxed) return [];
	const path = index.periodicPath(kind, date), file = app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) return [];
	const heading = index.settingsSnapshot()[kind === 'weekly' ? 'focusHeading' : 'goalsHeading'];
	const content = await readForDisplay(app, file, missing);
	return content === undefined ? [] : sectionEntries(content, heading);
}

// 展示用的旧正文不交给写回或导出。较晚返回的旧请求不能替换新快照。
const snapshots = new WeakMap<TFile, { path: string; content?: string }>();
export async function readForDisplay(app: App, file: TFile, missing?: string[]): Promise<string | undefined> {
	if (!missing) return app.vault.cachedRead(file);
	const path = file.path, previous = snapshots.get(file);
	const entry = { path, content: previous?.path === path ? previous.content : undefined };
	snapshots.set(file, entry);
	try {
		const content = await app.vault.cachedRead(file);
		if (file.path !== path || app.vault.getAbstractFileByPath(path) !== file) return undefined;
		entry.content = content;
		return content;
	} catch {
		missing.push(path);
		return entry.content;
	}
}

export async function readWeeklyNote(app: App, index: TaskIndex, date: string, missing?: string[]): Promise<WeeklyNoteState> {
	await index.refreshStorageSettings();
	const location = weeklyNoteLocation(app, index, date);
	if (index.sandboxed || !location.weeklyNoteExists) return { ...location, focusEntries: [], summary: '' };
	const file = app.vault.getAbstractFileByPath(location.expectedWeeklyPath);
	if (!(file instanceof TFile)) return { ...location, focusEntries: [], summary: '' };
	const content = await readForDisplay(app, file, missing);
	if (content === undefined) return { ...location, focusEntries: [], summary: '' };
	const s = index.settingsSnapshot();
	return {
		...location,
		focusEntries: sectionEntries(content, s.focusHeading),
		summary: extractWeeklySummary(content, [s.weeklySummaryHeading, ...WEEKLY_SUMMARY_FALLBACKS]),
	};
}
