// 项目和它的标签：属性 type 是「项目 / project」的笔记；名字认 project 字段、文件名、别名。
// 列表只读元数据缓存；待办、里程碑、终点都在 TaskIndex 里，这里不读正文（硬规则 5）。
import { type App, TFile } from 'obsidian';
import { categoryOf, extractTags, projectCategory, PROJECT_CATEGORY, tagsOf, type Category } from '../domain/category';
import { ymd } from '../domain/dates';
import type { Task } from './index';
import { isProjectType, isTemplatePath, milestonesOf, projectProperties, type ProjectStatus } from '../domain/project';
import { linkTargets } from '../domain/task';

export interface Project {
	name: string;
	/** 日程等紧凑位置显示：去掉编号和「主页」。 */
	shortName: string;
	path: string;
	tags: string[];
	categoryId?: string;
	start?: string;
	deadline?: string;
	status: ProjectStatus;
	/** 笔记创建、最后修改的日期 */
	created: string;
	modified: string;
	/** 属性里的别名（期间按名字跟项目走时也认） */
	aliases: string[];
}

const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;
const short = (name: string) => name.replace(/^\d+\.?\s*/, '').replace(/主页$/, '').trim();

export class Projects {
	private cache: { list: Project[]; byName: Map<string, Project>; byPath: Map<string, Project> } | null = null;
	/** 名录每作废一次加一：项目页按它缓存聚合结果 */
	version = 0;

	constructor(private app: App) {}

	invalidate(): void {
		this.cache = null;
		this.version++;
	}

	/** 这篇笔记是不是项目主页 */
	isProjectFile(file: TFile): boolean {
		return isProjectType(this.app.metadataCache.getFileCache(file)?.frontmatter?.type);
	}

	private build() {
		const list: Project[] = [];
		const byName = new Map<string, Project>();
		const byPath = new Map<string, Project>();
		for (const f of this.app.vault.getMarkdownFiles()) {
			const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
			if (!fm || !isProjectType(fm.type) || isTemplatePath(f.path)) continue;
			const name = typeof fm.project === 'string' && fm.project.trim() ? fm.project.trim() : f.basename;
			const raw: unknown = fm.aliases;
			const aliases = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw ? [raw] : [];
			const p: Project = {
				name, shortName: short(name) || name, path: f.path, tags: tagsOf(fm.tags), ...projectProperties(fm),
				categoryId: typeof fm[PROJECT_CATEGORY] === 'string' ? fm[PROJECT_CATEGORY] : undefined,
				created: ymd(new Date(f.stat.ctime)), modified: ymd(new Date(f.stat.mtime)), aliases,
			};
			list.push(p);
			byPath.set(f.path, p);
			for (const n of [name, p.shortName, f.path, f.path.replace(/\.md$/, ''), f.basename, short(f.basename), ...aliases]) {
				if (n && !byName.has(n.toLowerCase())) byName.set(n.toLowerCase(), p);
			}
		}
		list.sort((a, b) => a.name.localeCompare(b.name));
		this.cache = { list, byName, byPath };
		return this.cache;
	}

	private current() {
		return this.cache ?? this.build();
	}

	list(): Project[] {
		return this.current().list;
	}

	find(name: string): Project | undefined {
		return this.current().byName.get(name.trim().replace(/\.md$/i, '').toLowerCase());
	}

	byPath(path: string): Project | undefined {
		return this.current().byPath.get(path);
	}

	/** 仅请求某个项目时读它的正文，不遍历读取全库。 */
	async milestones(path: string) {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile) || !this.isProjectFile(file)) return [];
		return milestonesOf(await this.app.vault.cachedRead(file));
	}

	/** 识别真实链接目标，别名仅来自项目笔记的 aliases，不把链接显示名当目标。 */
	resolve(target: string): Project | undefined {
		const name = target.split('#')[0]!.trim();
		return this.find(name) ?? this.find(name.split('/').pop() ?? name);
	}

	/** 一组链接目标里认得到的项目（去重，按出现顺序） */
	ofLinks(links: readonly string[]): Project[] {
		const out: Project[] = [];
		for (const link of links) {
			const p = this.resolve(link);
			if (p && !out.includes(p)) out.push(p);
		}
		return out;
	}

	ofText(text: string): Project | undefined {
		return this.ofLinks(linkTargets(text))[0];
	}

	ofTask(task: Pick<Task, 'body' | 'path'>): Project | undefined {
		return this.ofText(task.body) ?? this.current().byPath.get(task.path);
	}

	/** 行内优先，再查第一个项目双链、所在的项目笔记；普通日记的属性不参与。 */
	categoryFor(text: string, categories: readonly Category[], path?: string): Category | null {
		return categoryOf(extractTags(text), categories)
			?? projectCategory(this.ofText(text), categories)
			?? (path ? projectCategory(this.byPath(path), categories) : null);
	}

	spanCategory(span: { categoryId: string | null; name: string }, categories: readonly Category[]): Category | null {
		return categoryOf(span.categoryId ? [span.categoryId] : [], categories) ?? projectCategory(this.ofText(span.name), categories);
	}

	/** 关联规则只有一条：文字里链到的项目，加上它所在的项目笔记自己 */
	allOfTask(task: Pick<Task, 'links' | 'path'>): Project[] {
		const out = this.ofLinks(task.links);
		const own = this.current().byPath.get(task.path);
		if (own && !out.includes(own)) out.push(own);
		return out;
	}

	tagsOfName(name?: string): string[] {
		return name ? this.resolve(name)?.tags ?? [] : [];
	}

	tagsOfText(text: string): string[] { return this.ofText(text)?.tags ?? []; }

	shortNameOf(name: string): string | undefined { return this.resolve(name)?.shortName; }
}

/** 显示用：[[链接|别名]] 换成别名或名字 */
export function plainLinks(text: string, projects?: Pick<Projects, 'shortNameOf'>): string {
	return text.replace(WIKILINK_RE, (_s, target: string, alias?: string) => alias ?? projects?.shortNameOf(target)
		?? projects?.shortNameOf(target.split('/').pop() ?? target) ?? target.split('/').pop() ?? target);
}
