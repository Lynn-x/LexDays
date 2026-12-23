// 项目选择与新建弹窗：右键「归到项目…」、命令「查看项目」「新建项目」共用。
import { modalKeyboard } from '../keyboard';
import { Modal, Setting, SuggestModal } from 'obsidian';
import { projectCategory, categoryTone } from '../../domain/category';
import { cleanProjectName, isDateProjectName, statusLabel } from '../../domain/project';
import { projectCreationError, projectNames, type Project, type ProjectMoveSelection } from '../../data/projects';
import { showToast } from '../../data/toast';
import { t } from '../../i18n';
import type LexDaysPlugin from '../../main';
import { addNoteTagField } from '../noteTagField';

/** 选择框里的一项：已有的项目、「不归任何项目」，或者按输入的名字新建 */
export interface ProjectChoice { name: string | null; create: boolean; project?: Project; blocked?: string }
export type ChooseProject = (target: Project | string | null, create: boolean) => void;

/** 选择框的选项：没打字时第一项是「不归任何项目」；打了字且没有同名项目时，最后一项是「新建项目「xxx」」 */
export function projectChoices(items: readonly (Project | string)[], query: string): ProjectChoice[] {
	const q = query.trim().toLowerCase();
	if (isDateProjectName(q)) return [];
	const hits = items.map((item) => typeof item === 'string' ? { name: item, create: false }
		: { name: item.name, project: item, create: false })
		.filter((item) => !isDateProjectName(item.name) && item.name.toLowerCase().includes(q));
	if (!q) return items.length ? [{ name: null, create: false }, ...hits] : [];
	return hits.some((item) => item.name.toLowerCase() === q) ? hits : [...hits, { name: query.trim(), create: true }];
}

function renderChoiceDot(el: HTMLElement, plugin: LexDaysPlugin, project?: Project): void {
	const cat = projectCategory(project, plugin.settings.categories);
	el.createSpan({ cls: `lp-pj-dot lp-pc-${categoryTone(cat)}` });
}

/** 选项目：Obsidian 原生 SuggestModal；空库时一句提示，输名字回车直接新建并挂上 */
export class ProjectPicker extends SuggestModal<ProjectChoice> {
	constructor(private plugin: LexDaysPlugin, private done: ChooseProject) {
		super(plugin.app);
		this.setPlaceholder(t('归到哪个项目'));
		this.emptyStateText = t('输入名字，回车新建项目');
	}

	getSuggestions(query: string): ProjectChoice[] {
		const { projects } = this.plugin;
		const choices = projectChoices(projects.list(), query);
		const available = this.choices(query, choices).filter(({ name, blocked }) => blocked || projects.linkName(name) !== undefined);
		this.emptyStateText = isDateProjectName(query) || choices.some(({ name }) => projects.linkName(name) === undefined)
			? t('项目名不能是日期') : t('输入名字，回车新建项目');
		return available;
	}

	private choices(query: string, choices: ProjectChoice[]): ProjectChoice[] {
		const { projects } = this.plugin;
		const name = cleanProjectName(query);
		if (!name) return choices.filter((item) => !item.create);
		const known = projects.find(name);
		const blocked = projectCreationError(name, known);
		if (blocked) return [{ name, create: false, blocked }, ...choices.filter((item) => !item.create)];
		if (!known) return choices;
		return [{ name: known.name, create: false, project: known },
			...choices.filter((item) => !item.create && item.project?.path !== known.path)];
	}

	renderSuggestion(choice: ProjectChoice, el: HTMLElement): void {
		el.addClass('lp-pj-pick-item');
		if (choice.blocked) {
			el.createSpan({ cls: 'lp-pj-pick-none', text: choice.blocked });
			return;
		}
		if (choice.create) {
			el.createSpan({ cls: 'lp-pj-pick-create', text: t('新建项目「{n}」', { n: choice.name ?? '' }) });
			return;
		}
		if (!choice.name) {
			el.createSpan({ cls: 'lp-pj-pick-none', text: t('不归任何项目') });
			return;
		}
		renderChoiceDot(el, this.plugin, choice.project);
		el.createSpan({ cls: 'lp-pj-pick-name', text: choice.name });
	}

	onChooseSuggestion(choice: ProjectChoice): void {
		if (choice.blocked) { showToast(choice.blocked); return; }
		this.done(choice.project ?? choice.name, choice.create);
	}
}

type SwitchChoice = { project: Project; create: false } | { name: string; create: true };

/** 命令「查看项目」：搜并打开任意项目详情页；输新名字回车直接新建并进入 */
export class ProjectSwitchModal extends SuggestModal<SwitchChoice> {
	constructor(private plugin: LexDaysPlugin) {
		super(plugin.app);
		this.setPlaceholder(t('查看项目'));
		this.emptyStateText = t('输入名字，回车新建项目');
	}

	getSuggestions(query: string): SwitchChoice[] {
		this.emptyStateText = isDateProjectName(query) ? t('项目名不能是日期') : t('输入名字，回车新建项目');
		const list = this.plugin.projects.list(true);
		const q = query.trim().toLowerCase();
		const rank = { active: 0, paused: 1, done: 2 } as const;
		const sorted = [...list].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
		const hits: SwitchChoice[] = sorted
			.filter((p) => !q || projectNames(p).some((n) => n.toLowerCase().includes(q)))
			.map((project) => ({ project, create: false }));
		const clean = cleanProjectName(query);
		if (clean && !this.plugin.projects.find(clean)) {
			hits.push({ name: clean, create: true });
		}
		return hits;
	}

	renderSuggestion(choice: SwitchChoice, el: HTMLElement): void {
		el.addClass('lp-pj-pick-item');
		if (choice.create) {
			el.createSpan({ cls: 'lp-pj-pick-create', text: t('新建项目「{n}」', { n: choice.name }) });
			return;
		}
		renderChoiceDot(el, this.plugin, choice.project);
		el.createSpan({ cls: 'lp-pj-pick-name', text: choice.project.name });
		if (choice.project.location?.archived) {
			el.createSpan({ cls: 'lp-pj-pick-state', text: t('已归档') });
		} else if (choice.project.status !== 'active') {
			el.createSpan({ cls: 'lp-pj-pick-state', text: t(statusLabel(choice.project.status)) });
		}
	}

	onChooseSuggestion(choice: SwitchChoice): void {
		if (choice.create) {
			void this.plugin.actions.createProject(choice.name).then((made) => {
				if (made) void this.plugin.openProject(made);
			});
			return;
		}
		void this.plugin.openProject(choice.project.path);
	}
}

/** 新建和改名共用项目名输入框，改名时不碰标签。 */
export class NewProjectModal extends Modal {
	private value = '';

	constructor(private plugin: LexDaysPlugin, private renamePath?: string, private renameSelection?: ProjectMoveSelection) {
		super(plugin.app);
		// LexDays 自己的弹窗：红色强调时主按钮跟着变红
		this.modalEl?.addClass('lp-modal');
		this.value = renamePath?.split('/').pop()?.replace(/\.md$/i, '') ?? '';
	}

	onOpen(): void {
		// 沿用菜单选中的范围。直接按路径打开时，在弹窗打开时绑定。
		const selection = this.renameSelection ?? (this.renamePath ? this.plugin.projects.selectForMove(this.renamePath) : undefined);
		if (this.renamePath && !selection) { this.close(); return; }
		const title = this.renamePath ? t('改名') : t('新建项目');
		this.setTitle(title);
		// 手机键盘弹起：输入框和主按钮被挡住时整个弹窗往上抬
		this.offKeyboard = modalKeyboard(this.modalEl);
		let input: HTMLInputElement | null = null;
		let busy = false;
		const submit = async () => {
			if (isDateProjectName(this.value)) { showToast(t('项目名不能是日期')); return; }
			const name = cleanProjectName(this.value);
			if (!name || busy) return;
			busy = true;
			try {
				const made = this.renamePath ? await this.plugin.actions.renameProject(this.renamePath, name, selection)
					: await this.plugin.actions.createProject(name, tags?.value);
				if (made) {
					this.close();
					await this.plugin.openProject(made);
				}
			} finally { busy = false; }
		};
		new Setting(this.contentEl).setName(t('项目名')).addText((tx) => {
			input = tx.inputEl;
			tx.setValue(this.value).setPlaceholder(t('项目名')).onChange((v) => { this.value = v; });
			tx.inputEl.addEventListener('keydown', (e) => {
				if (e.isComposing) return;
				if (e.key === 'Enter') { e.preventDefault(); void submit(); }
			});
		});
		const tags = this.renamePath ? null : addNoteTagField(this.contentEl, this.plugin, this.plugin.settings.projectNoteTags);
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(title).setCta().onClick(submit))
			.addButton((b) => b.setButtonText(t('取消')).onClick(() => this.close()));
		window.setTimeout(() => input?.focus(), 0);
	}

	private offKeyboard: (() => void) | null = null;
	onClose(): void {
		this.offKeyboard?.();
		this.offKeyboard = null;
		this.contentEl.empty();
	}
}
