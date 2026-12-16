// 项目选择与新建弹窗：右键「归到项目…」、命令「查看项目」「新建项目」共用。
import { Modal, Setting, SuggestModal } from 'obsidian';
import { projectCategory, categoryTone } from '../../domain/category';
import { cleanProjectName, statusLabel } from '../../domain/project';
import type { Project } from '../../data/projects';
import { t } from '../../i18n';
import type LexDaysPlugin from '../../main';
import { addNoteTagField } from '../noteTagField';

/** 选择框里的一项：已有的项目、「不归任何项目」，或者按输入的名字新建 */
export interface ProjectChoice { name: string | null; create: boolean }

/** 选择框的选项：没打字时第一项是「不归任何项目」；打了字且没有同名项目时，最后一项是「新建项目「xxx」」 */
export function projectChoices(names: string[], query: string): ProjectChoice[] {
	const q = query.trim().toLowerCase();
	const hits = names.filter((n) => n.toLowerCase().includes(q)).map((name): ProjectChoice => ({ name, create: false }));
	if (!q) return names.length ? [{ name: null, create: false }, ...hits] : [];
	return names.some((n) => n.toLowerCase() === q) ? hits : [...hits, { name: query.trim(), create: true }];
}

function renderChoiceDot(el: HTMLElement, plugin: LexDaysPlugin, project?: Project): void {
	const cat = projectCategory(project, plugin.settings.categories);
	el.createSpan({ cls: `lp-pj-dot lp-pc-${categoryTone(cat)}` });
}

/** 选项目：Obsidian 原生 SuggestModal；空库时一句提示，输名字回车直接新建并挂上 */
export class ProjectPicker extends SuggestModal<ProjectChoice> {
	constructor(private plugin: LexDaysPlugin, private done: (name: string | null, create: boolean) => void) {
		super(plugin.app);
		this.setPlaceholder(t('归到哪个项目'));
		this.emptyStateText = t('输入名字，回车新建项目');
	}

	getSuggestions(query: string): ProjectChoice[] {
		return projectChoices(this.plugin.projects.list().map((p) => p.name), query);
	}

	renderSuggestion(choice: ProjectChoice, el: HTMLElement): void {
		el.addClass('lp-pj-pick-item');
		if (choice.create) {
			el.createSpan({ cls: 'lp-pj-pick-create', text: t('新建项目「{n}」', { n: choice.name ?? '' }) });
			return;
		}
		if (!choice.name) {
			el.createSpan({ cls: 'lp-pj-pick-none', text: t('不归任何项目') });
			return;
		}
		const project = this.plugin.projects.find(choice.name);
		renderChoiceDot(el, this.plugin, project);
		el.createSpan({ cls: 'lp-pj-pick-name', text: choice.name });
	}

	onChooseSuggestion(choice: ProjectChoice): void {
		this.done(choice.name, choice.create);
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
		const list = this.plugin.projects.list();
		const q = query.trim().toLowerCase();
		const rank = { active: 0, paused: 1, done: 2 } as const;
		const sorted = [...list].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
		const hits: SwitchChoice[] = sorted
			.filter((p) => !q || p.name.toLowerCase().includes(q) || p.shortName.toLowerCase().includes(q) || p.aliases.some((a) => a.toLowerCase().includes(q)))
			.map((project) => ({ project, create: false }));
		const clean = cleanProjectName(query);
		if (clean && !list.some((p) => p.name.toLowerCase() === clean.toLowerCase() || p.shortName.toLowerCase() === clean.toLowerCase())) {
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
		if (choice.project.status !== 'active') {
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

/** 命令「新建项目」：输名字回车建新项目笔记并直接进入详情页 */
export class NewProjectModal extends Modal {
	private value = '';

	constructor(private plugin: LexDaysPlugin) {
		super(plugin.app);
	}

	onOpen(): void {
		this.setTitle(t('新建项目'));
		let input: HTMLInputElement | null = null;
		let busy = false;
		const submit = async () => {
			const name = cleanProjectName(this.value);
			if (!name || busy) return;
			busy = true;
			try {
				const made = await this.plugin.actions.createProject(name, tags.value);
				if (made) {
					this.close();
					await this.plugin.openProject(made);
				}
			} finally { busy = false; }
		};
		new Setting(this.contentEl).setName(t('项目名')).addText((tx) => {
			input = tx.inputEl;
			tx.setPlaceholder(t('项目名')).onChange((v) => { this.value = v; });
			tx.inputEl.addEventListener('keydown', (e) => {
				if (e.isComposing) return;
				if (e.key === 'Enter') { e.preventDefault(); void submit(); }
			});
		});
		const tags = addNoteTagField(this.contentEl, this.plugin, this.plugin.settings.projectNoteTags);
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(t('新建项目')).setCta().onClick(submit))
			.addButton((b) => b.setButtonText(t('取消')).onClick(() => this.close()));
		window.setTimeout(() => input?.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
