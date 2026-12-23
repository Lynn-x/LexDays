import { travelEnabled } from '../domain/travel';
import { modalKeyboard } from './keyboard';
import ExportStage from './export/ExportStage.svelte';
// 导出弹窗（参照 Apple 日历「打印 / 存储为 PDF」、Obsidian「导出为 PDF…」与 GoodNotes「导出页面」）：
// 按用户心里的问题顺序排成原生 Modal + Setting 行：内容 →（日期范围时：开始、结束、页面）→ 格式 → 取消 / 导出。
import { Modal, Setting } from 'obsidian';
import { mount, tick, unmount } from 'svelte';
import type LexDaysPlugin from '../main';
import type { Project } from '../data/projects';
import type { ExportRenderer } from '../data/export/service';
import { exportDeadline, waitForExportFrame } from '../data/export/runtime';
import { addDays, daysInMonth, todayYmd, weekStart } from '../domain/dates';
import {
	EXPORT_VALIDATION,
	ExportError,
	validateExport,
	type ExportErrorCode,
	type ExportFormat,
	type ExportScope,
	type WeekStyle,
	type ExportWeekOptions,
} from '../domain/exportPages';
import { t, yearMonth } from '../i18n';
import { weekTitle } from '../stores/week';
import { preloadPageData } from './export/preload';
import { DateFieldGroup } from './dateField';
import type { PlannerMode } from './PlannerView';
import type { MediaKind } from '../domain/media';
import { waitForExportStickers } from './stickers/exportWait';
import { validYearbookYear, YEARBOOK_MAX_YEAR, YEARBOOK_MIN_YEAR, type YearbookContent } from '../domain/yearbook';
import { ExportCancelled } from '../data/export/yearbook';
import { runYearbookExport } from './export/yearbook';

export interface ExportContext extends ExportWeekOptions {
	mode?: PlannerMode;
	date?: string;
	weekStyle?: WeekStyle;
	project?: string | null;
	trip?: string | null;
	scope?: ExportScope;
	format?: ExportFormat;
	doc?: Document;
	/** 书影音视图当前在哪一层（Item 189） */
	media?: { kind: MediaKind | null; path: string | null };
}

type ContentChoice = 'travel' | 'my100' | 'week' | 'month' | 'year' | 'media' | 'this-project' | 'project-overview' | 'range' | 'yearbook' | `project:${string}`;

function sortedProjects(plugin: LexDaysPlugin): Project[] {
	const rank = { active: 0, paused: 1, done: 2 } as const;
	return [...plugin.projects.list()].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
}

function monthBounds(anchor: string): { startDate: string; endDate: string } {
	const ym = anchor.slice(0, 7);
	const [y, m] = ym.split('-').map(Number);
	const last = daysInMonth(y || 2026, m || 1);
	return { startDate: `${ym}-01`, endDate: `${ym}-${String(last).padStart(2, '0')}` };
}

/** 按页规划挂载离屏只读舞台，供 ExportService 光栅化或打印后统一释放。 */
export function createStageRenderer(plugin: LexDaysPlugin, doc: Document = activeDocument): ExportRenderer {
	return async (pages, theme) => {
		if (plugin.stickers) await exportDeadline(plugin.stickers.font.load(doc), 'ASSET_TIMEOUT', 20000);
		const hosts: Awaited<ReturnType<typeof plugin.exporter.createContainer>>[] = [];
		const mounted: ReturnType<typeof mount>[] = [];
		const dispose = async () => {
			for (const instance of mounted.splice(0)) await unmount(instance);
			for (const host of hosts.splice(0)) host.dispose();
		};
		try {
			for (const page of pages) {
				const extra = await preloadPageData(plugin, page);
				const host = await plugin.exporter.createContainer(doc, theme);
				hosts.push(host);
				host.element.setAttribute('data-lp-export-kind', page.kind);
				mounted.push(mount(ExportStage, {
					target: host.element,
					props: { plugin, page, readonly: true, ...extra },
				}));
			}
			await tick();
			if (doc.defaultView) await waitForExportFrame(doc.defaultView);
			const elements = hosts.map((host) => host.element);
			await waitForExportStickers(elements);
			return { pages: elements, dispose };
		} catch (error) {
			await dispose();
			throw error;
		}
	};
}

function setRowDesc(row: Setting | null, message: string, isError = false): void {
	if (!row) return;
	row.setDesc(message);
	const el = row.descEl as HTMLElement & { classList?: DOMTokenList; className: string };
	if (el.classList?.toggle) el.classList.toggle('lp-export-error', isError && Boolean(message));
	else el.className = isError && message ? 'setting-item-description lp-export-error' : 'setting-item-description';
}

export class ExportModal extends Modal {
	private dates = new DateFieldGroup();
	private anchor: string;
	private weekStyle: WeekStyle;
	private firstDay: 0 | 1;
	private currentProjectPath: string | null;
	private content: ContentChoice;
	private startDate: string;
	private endDate: string;
	private includeWeeks = true;
	private includeMonths = true;
	private format: ExportFormat;
	private exportDoc?: Document;

	private offerWishes = false;
	private travelPath: string | null = null;
	private offerTravel = false;
	private media: { kind: MediaKind | null; path: string | null } | null = null;
	private exporting = false;
	private bookYear: number;
	private bookContent: YearbookContent = 'records';
	private bookAbort: AbortController | null = null;
	private progress = '';
	private yearRow: Setting | null = null;
	private bookRow: Setting | null = null;
	private actionsRow: Setting | null = null;
	private yearInput: HTMLInputElement | null = null;
	private bookSelect: HTMLSelectElement | null = null;
	private runtimeError = '';
	private runtimeErrorCode: ExportErrorCode | null = null;

	private contentRow: Setting | null = null;
	private startRow: Setting | null = null;
	private endRow: Setting | null = null;
	private pagesRow: Setting | null = null;
	private formatRow: Setting | null = null;
	private contentSelect: HTMLSelectElement | null = null;
	private formatSelect: HTMLSelectElement | null = null;
	private weekCheck: HTMLInputElement | null = null;
	private monthCheck: HTMLInputElement | null = null;
	private cancelButton: { setDisabled: (disabled: boolean) => unknown } | null = null;
	private submitButton: { setButtonText: (text: string) => unknown; setDisabled: (disabled: boolean) => unknown } | null = null;

	constructor(private plugin: LexDaysPlugin, context: ExportContext = {}) {
		super(plugin.app);
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
		const validAnchor = context.date && /^\d{4}-\d{2}-\d{2}$/.test(context.date) ? context.date : todayYmd();
		this.anchor = validAnchor;
		this.bookYear = Number(validAnchor.slice(0, 4));
		this.weekStyle = context.weekStyle ?? plugin.settings.weekStyle;
		this.firstDay = context.weekStart ?? context.firstDay ?? plugin.settings.weekStart;
		this.currentProjectPath = context.project ?? null;
		const bounds = monthBounds(validAnchor);
		this.startDate = bounds.startDate;
		this.endDate = bounds.endDate;
		this.format = context.format ?? 'png';
		this.exportDoc = context.doc;
		this.offerWishes = context.scope?.kind === 'my100';
		this.offerTravel = travelEnabled(plugin.settings) && (context.mode === 'travel' || context.scope?.kind === 'travel');
		this.travelPath = context.trip ?? (context.scope?.kind === 'travel' ? context.scope.tripPath ?? null : null);
		this.media = context.mode === 'media' && context.media ? context.media : null;

		if (context.scope) {
			const scope = context.scope;
			if (scope.kind === 'travel') {
				this.content = this.offerTravel ? 'travel' : 'week';
				this.anchor = scope.date;
			} else if (scope.kind === 'week') {
				this.firstDay = scope.weekStart ?? scope.firstDay ?? this.firstDay;
				this.content = 'week';
				this.anchor = scope.date;
				if (scope.weekStyle) this.weekStyle = scope.weekStyle;
			} else if (scope.kind === 'month' || scope.kind === 'year' || scope.kind === 'my100') {
				this.content = scope.kind;
				this.anchor = scope.date;
			} else if (scope.kind === 'range') {
				this.firstDay = scope.weekStart ?? scope.firstDay ?? this.firstDay;
				this.content = 'range';
				this.startDate = scope.startDate;
				this.endDate = scope.endDate;
				this.includeWeeks = scope.includeWeeks !== false;
				this.includeMonths = scope.includeMonths !== false;
				if (scope.weekStyle) this.weekStyle = scope.weekStyle;
			} else if (scope.kind === 'media') {
				this.content = 'media';
				this.anchor = scope.date;
				this.media = { kind: scope.mediaKind ?? null, path: scope.mediaPath ?? null };
			} else if (scope.projectOverview) {
				this.content = 'project-overview';
			} else if (!scope.projectPath?.trim()) {
				this.content = 'project:';
			} else if (this.currentProjectPath && scope.projectPath === this.currentProjectPath) {
				this.content = 'this-project';
			} else {
				this.content = `project:${scope.projectPath}`;
			}
		} else if (context.mode === 'travel') {
			this.content = this.offerTravel ? 'travel' : 'week';
		} else if (context.mode === 'month') {
			this.content = 'month';
		} else if (context.mode === 'year') {
			this.content = 'year';
		} else if (context.mode === 'five') {
			this.content = 'range';
		} else if (context.mode === 'projects') {
			this.content = this.currentProjectPath ? 'this-project' : 'project-overview';
		} else if (this.media) {
			this.content = 'media';
		} else {
			this.content = 'week';
		}
	}

	buildScope(): ExportScope {
		if (this.content === 'travel') {
			const name = this.travelPath?.split('/').pop()?.replace(/\.md$/i, '');
			return { kind: 'travel', date: this.anchor, ...(this.travelPath ? { tripPath: this.travelPath } : {}), ...(name ? { tripName: name } : {}) };
		}
		if (this.content === 'week') return { kind: 'week', date: this.anchor, weekStyle: this.weekStyle, weekStart: this.firstDay };
		if (this.content === 'month') return { kind: 'month', date: this.anchor };
		if (this.content === 'my100') return { kind: 'my100', date: this.anchor };
		if (this.content === 'media') return { kind: 'media', date: this.anchor, mediaKind: this.media?.kind ?? null, mediaPath: this.media?.path ?? null };
		if (this.content === 'year') return { kind: 'year', date: this.anchor };
		if (this.content === 'range') {
			return {
				kind: 'range',
				startDate: this.startDate,
				endDate: this.endDate,
				includeWeeks: this.includeWeeks,
				includeMonths: this.includeMonths,
				weekStyle: this.weekStyle,
				weekStart: this.firstDay,
			};
		}
		if (this.content === 'project-overview') return { kind: 'project', projectOverview: true };
		const path = this.content === 'this-project' ? (this.currentProjectPath ?? '') : this.content.slice('project:'.length);
		const project = path ? this.plugin.projects.byPath(path) : undefined;
		return { kind: 'project', projectPath: path, ...(project?.shortName ? { projectName: project.shortName } : {}) };
	}

	effectiveFormat(): ExportFormat {
		return this.content === 'range' ? 'pdf' : this.format;
	}

	private offKeyboard: (() => void) | null = null;
	onOpen(): void {
		this.dates.destroy();
		this.contentEl.empty();
		this.setTitle(t('导出'));
		this.offKeyboard?.();
		this.offKeyboard = modalKeyboard(this.modalEl);
		const c = this.contentEl;
		const firstDay = this.firstDay;
		const today = todayYmd();
		const anchorWeek = weekStart(this.anchor, firstDay);
		const weekLabel = anchorWeek === weekStart(today, firstDay)
			? t('本周')
			: weekTitle(anchorWeek, addDays(anchorWeek, 6));
		const monthLabel = this.anchor.slice(0, 7) === today.slice(0, 7)
			? t('本月')
			: yearMonth(this.anchor.slice(0, 7));
		const anchorYear = this.anchor.slice(0, 4);
		const yearLabel = anchorYear === today.slice(0, 4)
			? t('本年')
			: t('{y} 年', { y: anchorYear });
		const projects = sortedProjects(this.plugin);
		const currentProject = this.currentProjectPath ? this.plugin.projects.byPath(this.currentProjectPath) : undefined;

		this.contentRow = new Setting(c).setName(t('内容')).addDropdown((dd) => {
			this.contentSelect = dd.selectEl;
			dd.addOption('week', weekLabel);
			dd.addOption('month', monthLabel);
			dd.addOption('year', yearLabel);
			if (this.offerWishes) dd.addOption('my100', t('My wishes 100'));
			if (this.offerTravel) dd.addOption('travel', this.travelPath ? this.travelPath.split('/').pop()!.replace(/\.md$/i, '') : t('旅行'));
			if (this.media) dd.addOption('media', t('书影音'));
			if (this.currentProjectPath) {
				dd.addOption('this-project', t('这个项目'));
			}
			dd.addOption('project-overview', t('项目总览'));
			for (const p of projects) {
				if (currentProject && p.path === currentProject.path) continue;
				dd.addOption(`project:${p.path}`, t('项目 {name}', { name: p.shortName || p.name }));
			}
			if (this.content.startsWith('project:')) {
				const chosen = this.content.slice('project:'.length);
				if (!chosen) dd.addOption('project:', t('请选择项目'));
				else if (!projects.some((p) => p.path === chosen)) dd.addOption(this.content, t('项目 {name}', { name: chosen.split('/').pop()?.replace(/\.md$/i, '') ?? chosen }));
			}
			dd.addOption('range', t('日期范围'));
			dd.addOption('yearbook', t('全年计划本 PDF'));
			dd.setValue(this.content);
			dd.onChange((value) => this.selectContent(value as ContentChoice));
		});

		this.startRow = new Setting(c).setName(t('开始'));
		this.dates.mount(this.startRow.controlEl, {
			value: this.startDate,
			firstDay,
			label: t('开始'),
			clearable: false,
			onChange: (date) => this.setStartDate(date),
		});

		this.endRow = new Setting(c).setName(t('结束'));
		this.dates.mount(this.endRow.controlEl, {
			value: this.endDate,
			firstDay,
			label: t('结束'),
			clearable: false,
			onChange: (date) => this.setEndDate(date),
		});

		this.pagesRow = new Setting(c).setName(t('页面'));
		const pagesWrap = this.pagesRow.controlEl.createDiv({ cls: 'lp-export-pages' });
		this.weekCheck = this.buildCheckbox(pagesWrap, t('周'), this.includeWeeks, (checked) => this.setPageTypes(checked, this.includeMonths));
		this.monthCheck = this.buildCheckbox(pagesWrap, t('月'), this.includeMonths, (checked) => this.setPageTypes(this.includeWeeks, checked));

		this.yearRow = new Setting(c).setName(t('年份')).addText((text) => {
			this.yearInput = text.inputEl;
			text.inputEl.type = 'number';
			text.inputEl.min = String(YEARBOOK_MIN_YEAR);
			text.inputEl.max = String(YEARBOOK_MAX_YEAR);
			text.inputEl.step = '1';
			text.setValue(String(this.bookYear));
			text.onChange((value) => this.setBookYear(Number(value)));
		});

		this.bookRow = new Setting(c).setName(t('页面')).addDropdown((dd) => {
			this.bookSelect = dd.selectEl;
			dd.addOption('records', t('包含已有记录'));
			dd.addOption('blank', t('空白计划本（适合打印或手写）'));
			dd.setValue(this.bookContent);
			dd.onChange((value) => this.setBookContent(value as YearbookContent));
		});

		this.formatRow = new Setting(c).setName(t('格式')).addDropdown((dd) => {
			this.formatSelect = dd.selectEl;
			dd.addOption('png', t('图片（PNG）'));
			dd.addOption('pdf', t('PDF'));
			dd.setValue(this.format);
			dd.onChange((value) => this.selectFormat(value as ExportFormat));
		});

		this.actionsRow = new Setting(c)
			.addButton((b) => {
				this.cancelButton = b;
				b.setButtonText(t('取消')).onClick(() => {
					if (this.bookAbort) this.bookAbort.abort();
					else if (!this.exporting) this.close();
				});
			})
			.addButton((b) => {
				this.submitButton = b;
				b.setButtonText(t('导出')).setCta().onClick(() => void this.submit());
			});

		this.syncState();
		window.setTimeout(() => this.contentSelect?.focus(), 0);
	}

	private buildCheckbox(parent: HTMLElement, label: string, checked: boolean, onToggle: (next: boolean) => void): HTMLInputElement {
		const wrap = parent.createEl('label', { cls: 'lp-export-check' });
		const input = wrap.createEl('input', { type: 'checkbox' });
		input.checked = checked;
		wrap.createSpan({ text: label });
		input.addEventListener('change', () => onToggle(input.checked));
		return input;
	}

	selectContent(next: ContentChoice): void {
		this.content = next;
		if (this.contentSelect) this.contentSelect.value = next;
		this.clearRuntimeError();
		this.syncState();
	}

	setStartDate(date: string): void {
		this.startDate = date;
		this.clearRuntimeError();
		this.syncState();
	}

	setEndDate(date: string): void {
		this.endDate = date;
		this.clearRuntimeError();
		this.syncState();
	}

	setPageTypes(includeWeeks: boolean, includeMonths: boolean): void {
		this.includeWeeks = includeWeeks;
		this.includeMonths = includeMonths;
		if (this.weekCheck) this.weekCheck.checked = includeWeeks;
		if (this.monthCheck) this.monthCheck.checked = includeMonths;
		this.clearRuntimeError();
		this.syncState();
	}

	selectFormat(next: ExportFormat): void {
		this.format = next;
		if (this.formatSelect) this.formatSelect.value = next;
		this.clearRuntimeError();
		this.syncState();
	}

	setBookYear(year: number): void {
		this.bookYear = year;
		this.clearRuntimeError();
		this.syncState();
	}

	setBookContent(next: YearbookContent): void {
		this.bookContent = next;
		if (this.bookSelect) this.bookSelect.value = next;
		this.clearRuntimeError();
		this.syncState();
	}

	private clearRuntimeError(): void {
		this.runtimeError = '';
		this.runtimeErrorCode = null;
	}

	private syncState(): void {
		if (this.content === 'yearbook') {
			this.syncBookState();
			return;
		}
		this.yearRow?.settingEl.hide();
		this.bookRow?.settingEl.hide();
		setRowDesc(this.actionsRow, '');
		const isRange = this.content === 'range';
		if (isRange) {
			this.startRow?.settingEl.show();
			this.endRow?.settingEl.show();
			this.pagesRow?.settingEl.show();
		} else {
			this.startRow?.settingEl.hide();
			this.endRow?.settingEl.hide();
			this.pagesRow?.settingEl.hide();
		}
		this.formatRow?.settingEl.show();

		setRowDesc(this.contentRow, '');
		setRowDesc(this.endRow, '');
		setRowDesc(this.pagesRow, '');
		setRowDesc(this.formatRow, '');

		const scope = this.buildScope();
		const validation = validateExport(scope);
		if (validation) {
			const message = t(validation);
			if (validation === EXPORT_VALIDATION.noProject) setRowDesc(this.contentRow, message, true);
			else if (validation === EXPORT_VALIDATION.noTypes) setRowDesc(this.pagesRow, message, true);
			else setRowDesc(this.endRow, message, true);
		} else if (this.runtimeError) {
			setRowDesc(this.formatRow, this.runtimeError, true);
		}

		const blockedByHeight = this.runtimeErrorCode === 'TOO_TALL_FOR_PNG' && this.effectiveFormat() === 'png';
		const disabled = this.exporting || validation !== null || blockedByHeight;
		if (this.contentSelect) this.contentSelect.disabled = this.exporting;
		if (this.formatSelect) {
			this.formatSelect.value = isRange ? 'pdf' : this.format;
			this.formatSelect.disabled = this.exporting || isRange;
		}
		if (this.weekCheck) this.weekCheck.disabled = this.exporting;
		if (this.monthCheck) this.monthCheck.disabled = this.exporting;
		this.cancelButton?.setDisabled(this.exporting);
		this.submitButton?.setButtonText(this.exporting ? t('导出中…') : t('导出'));
		this.submitButton?.setDisabled(disabled);
	}

	private syncBookState(): void {
		this.startRow?.settingEl.hide();
		this.endRow?.settingEl.hide();
		this.pagesRow?.settingEl.hide();
		this.formatRow?.settingEl.hide();
		this.yearRow?.settingEl.show();
		this.bookRow?.settingEl.show();
		setRowDesc(this.contentRow, '');
		const valid = validYearbookYear(this.bookYear);
		setRowDesc(this.yearRow, valid ? '' : t('请输入 {min}–{max} 之间的年份', { min: YEARBOOK_MIN_YEAR, max: YEARBOOK_MAX_YEAR }), !valid);
		setRowDesc(this.actionsRow, this.runtimeError || this.progress, Boolean(this.runtimeError));
		if (this.contentSelect) this.contentSelect.disabled = this.exporting;
		if (this.yearInput) this.yearInput.disabled = this.exporting;
		if (this.bookSelect) this.bookSelect.disabled = this.exporting;
		this.cancelButton?.setDisabled(false);
		this.submitButton?.setButtonText(this.exporting ? t('导出中…') : t('导出'));
		this.submitButton?.setDisabled(this.exporting || !valid);
	}

	private async submitBook(): Promise<boolean> {
		if (!validYearbookYear(this.bookYear)) {
			this.syncState();
			return false;
		}
		const abort = new AbortController();
		this.bookAbort = abort;
		this.exporting = true;
		this.clearRuntimeError();
		this.progress = '';
		this.syncState();
		try {
			await runYearbookExport(this.plugin, {
				year: this.bookYear,
				content: this.bookContent,
				doc: this.exportDoc ?? activeDocument,
				signal: abort.signal,
				onProgress: (name, page, count) => {
					this.progress = t('正在生成 {name}（第 {k} / {n} 页）…', { name, k: page, n: count });
					this.syncState();
				},
			});
			this.finishBook();
			this.close();
			return true;
		} catch (error) {
			this.finishBook();
			if (!(error instanceof ExportCancelled)) {
				console.error('[LexDays] Export failed:', error);
				this.runtimeErrorCode = error instanceof ExportError ? error.code : null;
				this.runtimeError = this.plugin.exporter.errorMessage(error);
			}
			this.syncState();
			return false;
		}
	}

	private finishBook(): void {
		this.exporting = false;
		this.bookAbort = null;
		this.progress = '';
	}

	async submit(): Promise<boolean> {
		if (this.exporting) return false;
		if (this.content === 'yearbook') return this.submitBook();
		const scope = this.buildScope();
		if (validateExport(scope)) {
			this.syncState();
			return false;
		}
		const format = this.effectiveFormat();
		this.exporting = true;
		this.clearRuntimeError();
		this.syncState();
		try {
			await this.plugin.exporter.run(scope, format, createStageRenderer(this.plugin, this.exportDoc ?? activeDocument));
			this.exporting = false;
			this.close();
			return true;
		} catch (error) {
			this.exporting = false;
			console.error('[LexDays] Export failed:', error);
			this.runtimeErrorCode = error instanceof ExportError ? error.code : null;
			this.runtimeError = this.plugin.exporter.errorMessage(error);
			this.syncState();
			return false;
		}
	}

	onClose(): void {
		this.offKeyboard?.();
		this.offKeyboard = null;
		this.bookAbort?.abort();
		this.dates.destroy();
		this.contentEl.empty();
	}
}

export function openExportModal(plugin: LexDaysPlugin, context?: ExportContext): ExportModal {
	const modal = new ExportModal(plugin, context);
	modal.open();
	return modal;
}
