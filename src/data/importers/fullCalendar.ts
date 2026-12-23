// 只读来源 → 预览快照 → Writer 事务。来源目录与目标目录可嵌套，但目标文件绝不能落入来源目录。
import { type App, TFile, TFolder, parseYaml } from 'obsidian';
import { addDays, todayYmd } from '../../domain/dates';
import { calendarEntryExists, calendarFrontmatter, calendarSpanTag, fullCalendarEvent, type CalendarEntry, type CalendarNote } from '../../domain/fullCalendar';
import { insertUnderHeading, insertUnderHeadingBefore, joinLines, splitLines, frontmatterEnd } from '../../domain/note';
import { tagsOf } from '../../domain/category';
import { t } from '../../i18n';
import { dailyDateOf, normalizeFolder } from '../dailyNotes';
import { noteProperties, propertiesForEdit } from '../noteTags';
import type { TaskIndex } from '../index';
import { LineChangedError, type Writer } from '../writer';

interface ImportWrite { entry: CalendarEntry; date: string; path: string; expected: string | null }
export interface CalendarImportPlan {
	folder: string;
	scanned: number;
	schedules: number;
	spans: number;
	tasks: number;
	existing: number;
	skipped: number;
	notes: string[];
	writes: ImportWrite[];
	sources: Map<string, string>;
	configuration: string;
}
function configuration(index: TaskIndex): string {
	const s = index.settingsSnapshot();
	return JSON.stringify([index.dailySettings(), s.scheduleHeading, s.tasksHeading, s.spanPrefix]);
}
function importNote(note: CalendarNote): string {
	return note === 'split-weekdays' ? t('多选星期拆为每周待办') : note === 'scan-start' ? t('未设开始日期，按扫描日期开始') : t('结束日期不晚于开始日期，按单日导入');
}
function yamlObject(yaml: string): Record<string, unknown> {
	const value: unknown = parseYaml(yaml);
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** 只有期间要按标签查重。候选日记可以缺属性，真正写入时在 appendSpan 里严格核对。 */
function alreadyImported(content: string, entry: CalendarEntry, prefix: string): boolean {
	return calendarEntryExists(content, entry, prefix, entry.kind === 'span' ? noteProperties(content).tags : undefined);
}

/** 仅增改 tags 所在一行或列表块，其他属性、注释和正文逐字保留。复杂 YAML 不猜。 */
function appendSpan(content: string, tag: string): string {
	const raw = propertiesForEdit(content).tags;
	if (presentTags(raw) && !Array.isArray(raw) && typeof raw !== 'string') throw new Error(t('期间标签格式不支持，未导入'));
	const tags = tagsOf(raw);
	if (tags.includes(tag)) return content;
	const { lines, eol } = splitLines(content);
	const end = frontmatterEnd(lines);
	const at = lines.findIndex((line, i) => i > 0 && i < end - 1 && /^tags\s*:/.test(line));
	if (at < 0) {
		if (end) lines.splice(end - 1, 0, `tags: ${JSON.stringify([tag])}`);
		else lines.unshift('---', `tags: ${JSON.stringify([tag])}`, '---', '');
	} else {
		const line = lines[at]!;
		if (/^tags\s*:\s*(?:#.*)?$/.test(line) && Array.isArray(raw)) {
			let after = at + 1;
			while (after < end - 1 && /^(?:\s+|\s*#|\s*$|-\s)/.test(lines[after]!)) after++;
			lines.splice(after, 0, `  - ${JSON.stringify(tag)}`);
		} else {
			if (/[&*!|>]/.test(line)) throw new Error(t('期间标签格式不支持，未导入'));
			const comment = /\s+#.*$/.exec(line)?.[0] ?? '';
			lines[at] = `tags: ${JSON.stringify([...tags, tag])}${comment}`;
		}
	}
	return joinLines(lines, eol);
}
const presentTags = (v: unknown) => v !== null && v !== undefined;

export class FullCalendarImporter {
	constructor(private app: App, private index: TaskIndex, private writer: Writer) {}

	async scan(input: string, anchor = todayYmd()): Promise<CalendarImportPlan> {
		if (!input.trim() || /(^|[/\\])\.\.?([/\\]|$)|^[A-Za-z]:/.test(input)) throw new Error(t('请选择库内的事件文件夹'));
		const folder = normalizeFolder(input);
		if (!folder || !(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) throw new Error(t('事件文件夹不存在'));
		await this.index.refreshStorageSettings();
		const plan: CalendarImportPlan = { folder, scanned: 0, schedules: 0, spans: 0, tasks: 0, existing: 0, skipped: 0, notes: [], writes: [], sources: new Map(), configuration: configuration(this.index) };
		const entries: CalendarEntry[] = [];
		const files = this.app.vault.getMarkdownFiles();
		for (const file of files.filter((f) => f.path.startsWith(folder + '/')).sort((a, b) => a.path.localeCompare(b.path))) {
			plan.scanned++;
			const content = await this.app.vault.cachedRead(file);
			const split = calendarFrontmatter(content);
			try {
				const converted = split ? fullCalendarEvent(yamlObject(split.yaml), file.path, split.body, anchor) : { entries: [], notes: [] };
				if (!converted.entries.length) { plan.skipped++; plan.notes.push(`${file.path} · ${t('不匹配')}`); continue; }
				plan.sources.set(file.path, content);
				entries.push(...converted.entries);
				plan.notes.push(...converted.notes.map((note) => `${file.path} · ${importNote(note)}`));
			} catch {
				plan.skipped++; plan.notes.push(`${file.path} · ${t('属性格式不支持')}`);
			}
		}
		const byDate = new Map<string, TFile[]>();
		for (const file of files) {
			const date = dailyDateOf(file.path, this.index.dailySettings());
			if (date) byDate.set(date, [...(byDate.get(date) ?? []), file]);
		}
		const originals = new Map<string, string | null>();
		const simulated = new Map<string, string>();
		const prefix = this.index.settingsSnapshot().spanPrefix;
		for (const entry of entries) {
			// 无 startRecur 的重复项不能随扫描日期每天再播一颗种子；已导入标记在内存索引中定位。
			if (entry.rule) {
				const candidates = new Set<string>();
				this.index.eachTask((task) => { if (task.raw.includes(entry.marker)) candidates.add(task.path); });
				let imported = false;
				for (const path of candidates) {
					const file = this.app.vault.getAbstractFileByPath(path);
					if (file instanceof TFile && (await this.app.vault.cachedRead(file)).includes(entry.marker)) { imported = true; break; }
				}
				if (imported) { plan.existing++; continue; }
			}
			let pending = false;
			// 避免损坏的百年跨度拖垮移动设备；保留来源并在预览中列为不匹配。
			if (entry.endDate && entry.kind === 'span' && Number(entry.endDate.slice(0, 4)) - Number(entry.date.slice(0, 4)) > 100) {
				plan.skipped++; plan.notes.push(`${entry.source} · ${t('期间超过一百年，未导入')}`); continue;
			}
			for (let date = entry.date; date <= (entry.kind === 'span' ? entry.endDate ?? entry.date : entry.date); date = addDays(date, 1)) {
				const path = this.index.dailyWritePath(date);
				if (path.startsWith(folder + '/')) throw new Error(t('日记位于事件文件夹内，请先调整日记目录'));
				const candidates = [...new Set([path, ...(byDate.get(date) ?? []).map((f) => f.path)])];
				let exists = false;
				for (const candidate of candidates) {
					if (!originals.has(candidate)) {
						const file = this.app.vault.getAbstractFileByPath(candidate);
						originals.set(candidate, file instanceof TFile ? await this.app.vault.cachedRead(file) : null);
					}
					const content = simulated.get(candidate) ?? originals.get(candidate) ?? '';
					if (alreadyImported(content, entry, prefix)) exists = true;
				}
				if (exists) { plan.existing++; continue; }
				const content = simulated.get(path) ?? originals.get(path) ?? '';
				simulated.set(path, this.append(content, entry));
				plan.writes.push({ entry, date, path, expected: originals.get(path) ?? null });
				pending = true;
			}
			if (pending) {
				if (entry.kind === 'schedule') plan.schedules++;
				else if (entry.kind === 'span') plan.spans++;
				else plan.tasks++;
			}
		}
		return plan;
	}

	private append(content: string, entry: CalendarEntry): string {
		const s = this.index.settingsSnapshot();
		if (entry.kind === 'span') return appendSpan(content, calendarSpanTag(entry, s.spanPrefix));
		const next = entry.kind === 'schedule' ? insertUnderHeadingBefore(content, s.scheduleHeading, [entry.line], s.tasksHeading) : insertUnderHeading(content, s.tasksHeading, [entry.line]);
		if (next === null) throw new LineChangedError();
		return next;
	}

	async import(plan: CalendarImportPlan): Promise<boolean> {
		return this.writer.run(t('已导入 Full Calendar'), async (tx) => {
			await this.index.refreshStorageSettings();
			if (plan.configuration !== configuration(this.index)) throw new LineChangedError();
			for (const [path, expected] of plan.sources) {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile) || await this.app.vault.cachedRead(file) !== expected) throw new LineChangedError();
			}
			const touched = new Set<string>();
			for (const write of plan.writes) {
				if (write.path.startsWith(plan.folder + '/')) throw new LineChangedError();
				let exists = false;
				// 确认期间另一篇同日日记可能已补过这条记录；只读当天候选，再次防重。
				for (const candidate of this.app.vault.getMarkdownFiles()) {
					if (dailyDateOf(candidate.path, this.index.dailySettings()) !== write.date) continue;
					const content = await this.app.vault.cachedRead(candidate);
					if (alreadyImported(content, write.entry, this.index.settingsSnapshot().spanPrefix)) { exists = true; break; }
				}
				if (exists) continue;
				const current = this.app.vault.getAbstractFileByPath(write.path);
				if (!touched.has(write.path)) {
					const content = current instanceof TFile ? await this.app.vault.cachedRead(current) : null;
					if (content !== write.expected) throw new LineChangedError();
				}
				const file = await tx.daily(write.date, write.path);
				if (file.path !== write.path) throw new LineChangedError();
				const expected = await this.app.vault.cachedRead(file);
				await tx.modify(file, (content) => {
					if (content !== expected) return null;
					if (alreadyImported(content, write.entry, this.index.settingsSnapshot().spanPrefix)) return content;
					return this.append(content, write.entry);
				});
				touched.add(write.path);
			}
		});
	}
}
