// 目录内按布局识别，切入已有项目时还须核对 type。目录外兼容旧的 type 属性。
// 列表只读元数据缓存；待办、里程碑、终点都在 TaskIndex 里，这里不读正文（硬规则 5）。
import { type App, TFile, TFolder } from 'obsidian';
import { categoryOf, extractTags, projectCategory, PROJECT_CATEGORY, tagsOf, type Category } from '../domain/category';
import { ymd } from '../domain/dates';
import type { Task } from './index';
import { cleanProjectName, isDateProjectName, isProjectType, isTemplatePath, milestonesOf, projectLocation, projectProperties, type ProjectLocation, type ProjectStatus } from '../domain/project';
import { scalarProperty } from '../domain/properties';
import { linkDate, linkTargets } from '../domain/task';
import { getLang, storageDefaults, t } from '../i18n';
import { normalizeFolder } from './dailyNotes';

export interface Project {
	name: string;
	/** 日程等紧凑位置显示：去掉编号和「主页」。 */
	shortName: string;
	path: string;
	location?: ProjectLocation;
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

/** 选中时的主页、所在目录和移动范围。旧归档的有效根可能与当前设置不同。 */
export type ProjectMoveSelection = Readonly<ProjectLocation & {
	project: Project;
	file: TFile;
	folder: TFolder;
	root: string;
	layout: 'flat' | 'folder';
}>;

const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;
const short = (name: string) => name.replace(/^\d+\.?\s*/, '').replace(/主页$/, '').trim();
const lookupKey = (name: string) => name.trim().replace(/\.md$/i, '').toLowerCase();

/** 名字、路径或别名之一与输入相同。日期文件不进候选，仍要靠它拦下指向日期的新建。 */
export function matchesProjectName(p: Project, name: string): boolean {
	const key = lookupKey(name);
	return !!key && [...projectNames(p), p.path, p.path.replace(/\.md$/i, '')].some((n) => n.toLowerCase() === key);
}

// root 是首次确认的项目目录，archiveRoot 仅用于取消旧归档后保留还原状态。
// 记录绑定文件对象和路径，临时切换目录不覆盖它，同路径的新文件也不继承它。
type Home = {
	path: string; root: string; layout: 'flat' | 'folder'; archiveRoot?: string; explicit?: boolean;
};
const homes = new WeakMap<TFile, Home>();
const folderProjects = new WeakMap<TFolder, { home: TFile; scanned?: boolean }>();
const folderDocuments = new WeakMap<TFolder, { files: WeakSet<TFile>; paths: Set<string> }>();
// 只有显式新建或移动才登记。相对位置用于保护整夹移动，不赋予替身原文件的操作权限或还原状态。
type HomeSlot = Readonly<{
	registeredDirPath: string;
	// 已核对的占用者与正在读正文的占用者互斥。正文核对和来源确认分开。
	confirmedFile: TFile | null;
	pendingFile: TFile | null;
	// 同一占用者重读尚未返回时，更新的 changed 仍能暂停之前已确认的槽位。
	rechecking?: boolean;
	provisionalCopy: boolean;
	lastConfirmedData?: string;
	// 移出后只在原路径比对最后一次确认的正文。即使父目录对象未变，快照也不跟它移动。
	movedFrom?: string;
	epoch: number;
}>;
const folderHomePaths = new WeakMap<TFolder, Map<string, HomeSlot>>();
const movingHomes = new WeakMap<TFile, readonly string[]>();
// 来源跟着文件对象走。主动移动和撤销只改布局，外部移动后的实际停留可以改变归属。
const confirmedOrigins = new WeakSet<TFile>();
// 主动改名只改变位置。期间收到的子文档来源必须跨过目标登记和归位快照。
const childOrigins = new WeakMap<TFile, { dir: TFolder; displaced?: { path: string; slot: HomeSlot } }>();
// 仅保留同一对象在未登记位置实际读到的主页。回程借用过这个名字，不足以证明来源。
const observedHomes = new WeakMap<TFile, { root: string; path: string }>();
// 一条连续的主页来源可以跨过多个项目根。它们只用于核对出发路径，不能给当前位置授予移动权限。
const validRoots = new WeakMap<TFile, Set<string>>();
function rememberRoot(file: TFile, root: string): void {
	if (childOrigins.has(file) || movingHomes.has(file)) return;
	const roots = validRoots.get(file);
	if (roots) roots.add(root);
	else validRoots.set(file, new Set([root]));
}

// 暂停期间不占槽位，不保存正文。只有原对象在原路径重新读到项目类型才可恢复。
type DormantHome = {
	known?: Home;
	observed?: { root: string; path: string };
	origin: boolean;
	roots?: Set<string>;
	slot?: { dir: TFolder; root: string; provisionalCopy: boolean };
};
// 正文可能先于改名通知到达。只让最近一次尚未送达的外部移入参与判断，更早的按旧路径逐条核销。
type Residence = {
	lastObservedPath: string;
	readVersion: number;
	nonProjectAt?: string;
	dormant?: DormantHome;
	unreportedFrom?: string;
	supersededDepartures?: Map<string, number>;
};
const residences = new WeakMap<TFile, Residence>();
// 每步一个对象，同一来源可重复。宿主通知只带旧路径，送达时文件可能已经历多次往返。
type RenameStep = { from: string };
const pendingRenames = new WeakMap<TFile, Set<RenameStep>>();

/** 只认本次操作的原对象和经过的路径。目录改名失败时，临时文件还会沿原路返回。 */
export function beginProjectMove(file: TFile, from: string, intermediate: string, to: string): () => void {
	movingHomes.set(file, [from, intermediate, to]);
	return () => {
		movingHomes.delete(file);
		// 只同步最终落点，途中每一步由 pendingRenames 核销，原有的外部来源仍然有效。
		residenceOf(file).lastObservedPath = file.path;
	};
}

function residenceOf(file: TFile): Residence {
	let current = residences.get(file);
	if (!current) {
		current = { lastObservedPath: file.path, readVersion: 0 };
		residences.set(file, current);
	}
	return current;
}

function discardMovedResidence(file: TFile, from?: string): void {
	const current = residences.get(file);
	// 已核销的旧通知不会到这里。即使已经回到原位，从暂停路径出发也证明曾经移出。
	if (!current?.nonProjectAt || (current.nonProjectAt === file.path && !from)) return;
	current.nonProjectAt = undefined;
	current.dormant = undefined;
}

function supersedeDeparture(current: Residence): void {
	const from = current.unreportedFrom;
	if (!from) return;
	const counts = current.supersededDepartures ??= new Map<string, number>();
	counts.set(from, (counts.get(from) ?? 0) + 1);
	current.unreportedFrom = undefined;
}

/** 推进一次外部移动。子文档实际落在新的独立主页时，已经可以确定归属。 */
function observePosition(app: App, file: TFile, root: string, from?: string): boolean {
	const current = residenceOf(file);
	discardMovedResidence(file, from);
	if (current.lastObservedPath === file.path) return false;
	supersedeDeparture(current);
	current.unreportedFrom = current.lastObservedPath;
	// 本条通知的来源登记要留到判断完归属后，再由 onRenamed 腾出。
	if (from !== current.lastObservedPath) forgetMovedHome(app, file, current.lastObservedPath);
	current.lastObservedPath = file.path;

	const child = childOrigins.get(file);
	if (!child || !projectLocation(file.path, root) || homeAt(app, file.path)) return false;
	const { dir, displaced } = child;
	// 已知子文档和撤下过登记的旧位仍须等来源，切根本身也不能证明独立。
	if (file.path.startsWith(dir.path + '/') && (dir.path !== root || displaced?.path === file.path
		|| folderDocuments.get(dir)?.paths.has(file.path.slice(dir.path.length + 1)))) return false;
	supersedeDeparture(current);
	confirmOrigin(app, file);
	observedHomes.set(file, { root, path: file.path });
	return true;
}

// 创建和正文确认之间名录可能重建。槽位变化后，不能继续用等待期间算出的布局。
const layoutVersions = new WeakMap<App, number>();
function layoutChanged(app: App): number {
	const version = (layoutVersions.get(app) ?? 0) + 1;
	layoutVersions.set(app, version);
	return version;
}
function knownHome(file: TFile) {
	const known = homes.get(file);
	return known?.path === file.path ? known : undefined;
}

/** 子文档和曾用项目根都可以在任意深度。只遍历内存中的目录和笔记，不读取正文。 */
function* folderContents(dir: TFolder): Generator<TFolder | TFile> {
	const folders = [dir];
	while (folders.length) {
		const folder = folders.pop()!;
		yield folder;
		for (const entry of folder.children) {
			if (entry instanceof TFolder) folders.push(entry);
			else if (entry instanceof TFile && entry.extension.toLowerCase() === 'md') yield entry;
		}
	}
}

/** 同步可能在原路径换掉文件对象。相对路径只在原文件夹内有效。 */
function wasFolderDocument(dir: TFolder, file: TFile, path = file.path): boolean {
	const docs = folderDocuments.get(dir);
	return !!docs && (docs.files.has(file) || docs.paths.has(path.slice(dir.path.length + 1)));
}

function homeIn(app: App, dir: TFolder, path: string) {
	const entries = folderHomePaths.get(dir);
	if (!entries || !path.startsWith(dir.path + '/')) return undefined;
	const relative = path.slice(dir.path.length + 1);
	let slot = entries.get(relative);
	// 子文件的创建通知可能早于父目录的改名通知，必须先检查原登记，不能让新对象抢先确认。
	if (slot && slot.registeredDirPath !== dir.path) {
		clearVacantHomes(app, dir);
		slot = entries.get(relative);
	}
	if (slot?.movedFrom && slot.movedFrom !== path) return undefined;
	return slot ? { dir, entries, relative, slot } : undefined;
}

/** 改名时原文件可能已不在，沿路径查找仍在的祖先目录。 */
function* ancestorFolders(app: App, path: string) {
	for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
		const ancestor = path.slice(0, end);
		const dir = app.vault.getAbstractFileByPath(ancestor);
		// 父目录可能已经原地改名，迟到的旧路径不能再指向它。
		if (dir instanceof TFolder && dir.path === ancestor) yield dir;
	}
}

function homeAt(app: App, path: string) {
	for (const dir of ancestorFolders(app, path)) {
		const home = homeIn(app, dir, path);
		if (home) return home;
	}
	return undefined;
}

function clearDocumentMarks(app: App, file: TFile): void {
	for (const dir of ancestorFolders(app, file.path)) {
		const docs = folderDocuments.get(dir);
		if (docs?.files.delete(file)) docs.paths.delete(file.path.slice(dir.path.length + 1));
	}
}

function confirmOrigin(app: App, file: TFile): void {
	// 中间站的通知可能更早送达。最近一次已读出发尚未核销时，仍需用它的根核对后续来源。
	if (!residences.get(file)?.unreportedFrom) observedHomes.delete(file);
	const child = childOrigins.get(file);
	if (child) {
		childOrigins.delete(file);
		const { dir, displaced } = child;
		const docs = folderDocuments.get(dir);
		docs?.files.delete(file);
		const epoch = layoutChanged(app);
		// 只恢复同一对象失去的登记。若已移入别处的主页，旧位只留空位，不能认领后来的占用者。
		if (file.path.startsWith(dir.path + '/') && app.vault.getAbstractFileByPath(file.path) === file) {
			docs?.paths.delete(file.path.slice(dir.path.length + 1));
		}
		if (displaced?.slot.registeredDirPath === dir.path) {
			const relative = displaced.path.slice(dir.path.length + 1);
			const entries = folderHomePaths.get(dir);
			const occupant = app.vault.getAbstractFileByPath(displaced.path);
			if (entries && !entries.has(relative) && (!occupant || occupant === file)) {
				docs?.paths.delete(relative);
				const restored = { ...displaced.slot, provisionalCopy: false, epoch };
				entries.set(relative, occupant ? restored : {
					...restored, confirmedFile: null, pendingFile: null, movedFrom: displaced.path,
				});
			}
		}
	}
	confirmedOrigins.add(file);
	const home = homeAt(app, file.path);
	if (home || knownHome(file) || observedHomes.get(file)?.path === file.path) clearDocumentMarks(app, file);
	if (home?.slot.provisionalCopy && (home.slot.pendingFile ?? home.slot.confirmedFile) === file) {
		home.entries.set(home.relative, { ...home.slot, provisionalCopy: false });
	}
}

function movedOut(slot: HomeSlot, path: string): boolean {
	// 新占用者的通知可能先到。此时旧文件对象上的路径已经变了，仍能辨认出移出。
	const previous = slot.pendingFile ?? slot.confirmedFile;
	return !!slot.movedFrom || (!!previous && previous.path !== path);
}

function isRegisteredHome(app: App, dir: TFolder, file: TFile): boolean {
	const home = homeIn(app, dir, file.path);
	if (!home) return false;
	const { confirmedFile, pendingFile } = home.slot;
	if (pendingFile === file || confirmedFile === file) return true;
	if (movedOut(home.slot, file.path)) return !wasFolderDocument(dir, file);
	// 新占用者的正文还没核实，不能先把它当成可随整夹移动的子文档。
	return true;
}

function markFolderDocument(app: App, dir: TFolder, file: TFile): void {
	observedHomes.delete(file);
	const relative = file.path.slice(dir.path.length + 1);
	const entries = folderHomePaths.get(dir);
	const slot = entries?.get(relative);
	const child = childOrigins.get(file);
	const occupant = slot?.pendingFile ?? slot?.confirmedFile;
	if (child?.dir === dir && slot && (!occupant || occupant === file)) {
		child.displaced = { path: file.path, slot };
	}
	entries?.delete(relative);
	// 等待读取时曾切入该目录，旧缓存可能让普通笔记暂时被当作独立主页。
	if (knownHome(file)?.root === dir.path) homes.delete(file);
	const docs = folderDocuments.get(dir);
	docs?.paths.add(relative);
	docs?.files.add(file);
	layoutChanged(app);
}

function forgetHomeEvidence(file: TFile): void {
	confirmedOrigins.delete(file);
	observedHomes.delete(file);
	homes.delete(file);
	validRoots.delete(file);
}

function confirmChild(app: App, dir: TFolder, file: TFile): void {
	forgetHomeEvidence(file);
	residenceOf(file).dormant = undefined;
	if (childOrigins.get(file)?.dir !== dir) childOrigins.set(file, { dir });
	// 在途位置可能只存在一步，等登记目标或归位时再注销槽位。
	if (!movingHomes.has(file)) markFolderDocument(app, dir, file);
}

function isHomeSource(dir: TFolder, file: TFile, from: string): boolean {
	if (!projectLocation(from, dir.path)) return false;
	if (!wasFolderDocument(dir, file, from)) return true;
	// 当前对象的子文档标记不能否定后来从另一处独立主页移入。已知子文档路径仍不作证。
	return childOrigins.get(file)?.dir === dir && from !== file.path
		&& !folderDocuments.get(dir)?.paths.has(from.slice(dir.path.length + 1));
}

/** 只凭同文暂保的对象归位后，子文档的原始来源可能与回程同名。该条先认来源，留着主动步骤等自己的通知。 */
function awaitingChildSource(app: App, file: TFile, from: string, root: string): boolean {
	if (file.path === from || movingHomes.has(file) || confirmedOrigins.has(file)) return false;
	const home = homeAt(app, file.path);
	if (!home?.slot.provisionalCopy || (home.slot.pendingFile ?? home.slot.confirmedFile) !== file) return false;
	return folderDocuments.has(home.dir) && from.startsWith(home.dir.path + '/')
		&& (home.dir.path !== root || !isHomeSource(home.dir, file, from));
}

/** 主动移动的即时通知和绕回原路径的通知也各核销一步。 */
function consumeMoveStep(app: App, file: TFile, from: string, root: string): boolean {
	const pending = pendingRenames.get(file);
	if (pending) for (const step of pending) {
		if (step.from !== from) continue;
		// 已读过原主页时，每个主动步骤只扣一次。保留来源证据，等同名步骤以外的通知。
		if (!residences.get(file)?.supersededDepartures?.has(from) && !observedHomes.has(file)
			&& awaitingChildSource(app, file, from, root)) return false;
		return pending.delete(step);
	}
	return false;
}

function takeDeparture(counts: Map<string, number> | undefined, from: string): boolean {
	const count = counts?.get(from);
	if (!counts || !count) return false;
	if (count === 1) counts.delete(from);
	else counts.set(from, count - 1);
	return true;
}

/** 过时的出发只核销计数，最近一次出发还要参与来源判断。 */
function consumeDeparture(file: TFile, from: string): boolean {
	const current = residences.get(file);
	const counts = current?.supersededDepartures;
	if (takeDeparture(counts, from)) return true;
	if (current?.unreportedFrom === from) {
		current.unreportedFrom = undefined;
		// X 读过正文，Y 仅选中便又移走。Y 的通知先到时，仍待送达的 X 要保留来源资格。
		const observed = observedHomes.get(file)?.path;
		if (observed && observed !== file.path && takeDeparture(counts, observed)) current.unreportedFrom = observed;
	}
	return false;
}

/** 同一项目内改名，原子文档的归属优先于目标路径上的旧登记。 */
export function trackRenamedDocument(app: App, file: TFile, from: string, root: string): void {
	if (consumeMoveStep(app, file, from, root)) return;
	// 旧通知可能先于新位置的正文到达。先推进实际停留，再核销外部通知，主动移动的中间位置除外。
	const moving = movingHomes.has(file);
	const present = app.vault.getAbstractFileByPath(file.path) === file;
	const position = residences.get(file);
	// 暂停前可能已读到 X → Y → X。即使来源同名，也先核销一次旧出发，耗尽后才算再次移出。
	if (present && !moving && position?.dormant && position.nonProjectAt === file.path
		&& position.lastObservedPath === file.path
		&& (position.unreportedFrom === from || (position.supersededDepartures?.get(from) ?? 0) > 0)) {
		consumeDeparture(file, from);
		return;
	}
	const upgraded = present && !moving && observePosition(app, file, root, from);
	if (consumeDeparture(file, from) || !present || upgraded) return;
	// 原路径的资格按实际读到它时的根判断。送达时可能已切根，也可能曾主动借用该路径。
	const observed = observedHomes.get(file);
	if (observed?.path === from) {
		confirmOrigin(app, file);
		return;
	}
	if (file.path === from && !moving) return;
	const target = knownHome(file);
	const source = homes.get(file);
	const ancestors = [...ancestorFolders(app, from)];
	// 同名夹的直接父目录可能也有子文档表。先核对全部合法来源，再决定是否降为子文档。
	const roots = validRoots.get(file);
	if (ancestors.some((dir) => (dir.path === root || dir.path === observed?.root || roots?.has(dir.path))
		&& isHomeSource(dir, file, from))) {
		confirmOrigin(app, file);
		return;
	}
	for (const dir of ancestors) {
		if (!file.path.startsWith(dir.path + '/') || !folderDocuments.has(dir)) continue;
		if (!confirmedOrigins.has(file)) {
			confirmChild(app, dir, file);
			continue;
		}
		// 已有独立来源的对象仍要区分重复通知与真实移出后从已知子文档位置移回。
		if (target?.root === dir.path && target.explicit) continue;
		// 重复通知不能推翻原位已确认的同一对象。已知子文档来源仍按实际归属处理。
		const occupied = homeIn(app, dir, file.path)?.slot;
		if (occupied?.confirmedFile === file && !occupied.provisionalCopy && !wasFolderDocument(dir, file, from)) continue;
		if (source?.explicit && source.path === from && source.root === dir.path) continue;
		const origin = homeIn(app, dir, from)?.slot;
		if (origin?.confirmedFile === file && !origin.provisionalCopy) continue;
		confirmChild(app, dir, file);
	}
}

function homeForRead(app: App, file: TFile, root: string) {
	// 第一次 changed 之前，名录也可能已在原根确认过同一对象和路径。
	const previous = residences.get(file)?.lastObservedPath ?? knownHome(file)?.path;
	observePosition(app, file, root);
	if (residences.get(file)?.dormant) return undefined;
	const atHome = projectLocation(file.path, root);
	for (const dir of ancestorFolders(app, file.path)) {
		const home = homeIn(app, dir, file.path);
		if (home) return home;
		const docs = folderDocuments.get(dir);
		if (!docs || folderProjects.get(dir)?.home === file) continue;
		const observed = observedHomes.get(file);
		if (!atHome && !projectLocation(file.path, dir.path)) {
			// 切根只改变当前可见的布局。原地重读仍保留同一对象在原路径的主页资格。
			if (previous === file.path && (observed?.path === file.path || knownHome(file))) return undefined;
			// 连以所属文件夹为根也不是主页。这次真实停留取代旧主页身份和还未送达的去程。
			supersedeDeparture(residenceOf(file));
			if (childOrigins.get(file)?.dir !== dir || !docs.paths.has(file.path.slice(dir.path.length + 1))) {
				confirmChild(app, dir, file);
			}
			return undefined;
		}
		if (dir.path === root) {
			if (wasFolderDocument(dir, file)) return undefined;
			continue;
		}
		// 当前根下的主页不同时归外层项目所有。原根重读时也不能补上祖先的子文档标记。
		if (atHome || knownHome(file) || observed?.path === file.path) continue;
		docs.files.add(file);
		docs.paths.add(file.path.slice(dir.path.length + 1));
	}
	if (atHome && !childOrigins.has(file)) observedHomes.set(file, { root, path: file.path });
	return undefined;
}

export type ProjectHomeEvent = 'create' | 'refresh';

type Registration = NonNullable<ReturnType<typeof homeAt>>;

/** 删除时按事件的原对象清理，同路径新文件不受影响。 */
export function discardProjectResidence(file: TFile): void {
	residences.delete(file);
	forgetHomeEvidence(file);
}

function suspendHome(app: App, file: TFile, position: Residence, home?: Registration): void {
	const { path } = file;
	if (position.nonProjectAt !== path && !childOrigins.has(file)) {
		const known = knownHome(file), seen = observedHomes.get(file), roots = validRoots.get(file);
		const observed = seen?.path === path && roots?.has(seen.root) ? seen : undefined;
		const slot = home && (home.slot.confirmedFile === file || (home.slot.pendingFile === file && home.slot.rechecking))
			? { dir: home.dir, root: home.dir.path, provisionalCopy: home.slot.provisionalCopy } : undefined;
		// 主动移动也会暂时登记旧版无类型主页；这种登记本身不能证明它曾有项目类型。
		if ((known || observed || slot) && (roots || home?.slot.lastConfirmedData !== undefined)) {
			position.dormant = { known, observed, origin: confirmedOrigins.has(file), roots, slot };
		}
	}
	position.nonProjectAt = path;
	forgetHomeEvidence(file);
	layoutChanged(app);
}

function resumeHome(app: App, file: TFile, position: Residence, data: string): void {
	const saved = position.dormant;
	position.dormant = undefined;
	position.nonProjectAt = undefined;
	layoutChanged(app);
	if (!saved || childOrigins.has(file)) return;
	if (saved.roots) validRoots.set(file, saved.roots);
	if (saved.known) homes.set(file, saved.known);
	if (saved.observed) observedHomes.set(file, saved.observed);
	if (saved.origin) confirmedOrigins.add(file);
	clearDocumentMarks(app, file);
	const slot = saved.slot;
	if (!slot || slot.dir.path !== slot.root || app.vault.getAbstractFileByPath(slot.root) !== slot.dir) return;
	const relative = file.path.slice(slot.root.length + 1);
	const entries = folderHomePaths.get(slot.dir);
	if (entries && !entries.has(relative)) entries.set(relative, {
		registeredDirPath: slot.root, confirmedFile: file, pendingFile: null,
		provisionalCopy: slot.provisionalCopy, lastConfirmedData: data, epoch: layoutChanged(app),
	});
}

/** 每次读取都绑定新的版本。同一文件的 changed 也会使先前的读取失效。 */
export function beginProjectHomeRead(app: App, file: TFile, root: string, event: ProjectHomeEvent = 'refresh') {
	const { path } = file;
	// 移动中不读临时路径的正文，但 create 仍是这个对象的证据。
	if (event === 'create') confirmOrigin(app, file);
	if (app.vault.getAbstractFileByPath(path) !== file || movingHomes.has(file)) return;
	const home = homeForRead(app, file, root);
	const position = residenceOf(file);
	const version = ++position.readVersion;
	const remembered = () => homes.has(file) || observedHomes.has(file);
	if (!home && !remembered() && !confirmedOrigins.has(file) && position.nonProjectAt !== path) return;
	const currentFile = () => residences.get(file) === position && position.readVersion === version && file.path === path
		&& app.vault.getAbstractFileByPath(path) === file && !movingHomes.has(file);
	const verifyType = (data: string) => {
		const project = isProjectType(scalarProperty(data, 'type')?.value);
		if (!project) {
			if (home || remembered()) suspendHome(app, file, position, home);
			else forgetHomeEvidence(file);
		} else {
			if (position.nonProjectAt === path) resumeHome(app, file, position, data);
			const observed = observedHomes.get(file);
			if (observed?.path === path && !childOrigins.has(file)) {
				rememberRoot(file, observed.root);
				clearDocumentMarks(app, file);
			}
		}
		return project;
	};
	if (!home) {
		// 外部创建的主页没有登记槽位。较晚返回的 create 不能推翻同一对象更新的 changed。
		return (data: string): boolean => {
			if (!currentFile() || homeAt(app, path)) return false;
			verifyType(data);
			return true;
		};
	}
	const { dir, entries, relative, slot } = home;
	if (childOrigins.get(file)?.dir === dir || wasFolderDocument(dir, file)) {
		markFolderDocument(app, dir, file);
		return;
	}
	const epoch = layoutChanged(app);
	const moved = movedOut(slot, path);
	const same = (slot.pendingFile ?? slot.confirmedFile) === file;
	// 仅凭同文占位时，切换目录、写回和撤销后的重读都不能代替创建或实际根内的合法移入。
	const provisionalCopy = !confirmedOrigins.has(file) && (!same || slot.provisionalCopy);
	entries.set(relative, {
		...slot, confirmedFile: null, pendingFile: file, rechecking: same && (!!slot.confirmedFile || slot.rechecking),
		provisionalCopy, movedFrom: moved ? path : undefined, epoch,
	});
	return (data: string): boolean => {
		const current = homeAt(app, path)?.slot;
		if (current?.epoch !== epoch || current.pendingFile !== file || !currentFile()) return false;
		// 删除后重建只看类型。移出后原项目仍在，只有原文副本能保留旧位保护。
		if (verifyType(data) && !wasFolderDocument(dir, file)
			&& (!current.movedFrom || data === current.lastConfirmedData)) {
			entries.set(relative, { registeredDirPath: dir.path, confirmedFile: file, pendingFile: null, provisionalCopy: current.provisionalCopy, lastConfirmedData: data, epoch });
			if (confirmedOrigins.has(file)) rememberRoot(file, dir.path);
			layoutChanged(app);
		} else markFolderDocument(app, dir, file);
		return true;
	};
}

/** 删除后只保留空位，直到同路径重建或父目录移走。空位不是实际成员，不阻挡移动。 */
export function vacateProjectHome(app: App, path: string): void {
	const home = homeAt(app, path);
	// rename 也会清理旧路径的索引，不能把已经移出的空位改成普通删除。
	if (!home || (!home.slot.confirmedFile && !home.slot.pendingFile)) return;
	home.entries.set(home.relative, {
		...home.slot, confirmedFile: null, pendingFile: null, rechecking: false, provisionalCopy: false, epoch: layoutChanged(app),
	});
}

export function clearVacantHomes(app: App, dir: TFolder): void {
	const entries = folderHomePaths.get(dir);
	if (!entries) return;
	for (const [relative, slot] of entries) {
		const path = dir.path + '/' + relative;
		const file = app.vault.getAbstractFileByPath(path);
		const moved = slot.registeredDirPath !== dir.path;
		// 目录对象随整夹移动，旧位置的空位、移出快照和同文替身都不能跟随。
		if (!file || (slot.movedFrom && slot.movedFrom !== path)
			|| (moved && file !== slot.confirmedFile && file !== slot.pendingFile)) {
			entries.delete(relative);
			layoutChanged(app);
		} else if (moved) {
			entries.set(relative, { ...slot, registeredDirPath: dir.path, epoch: layoutChanged(app) });
		}
	}
}

/** 移动不同于删除再创建。迟到的改名事件不能清除后来占用旧位置的独立主页。 */
export function forgetMovedHome(app: App, file: TFile, from: string): void {
	const home = homeAt(app, from);
	if (!home || file.path === from) return;
	if (home.slot.confirmedFile !== file && home.slot.pendingFile !== file) return;
	const other = app.vault.getAbstractFileByPath(from);
	home.entries.set(home.relative, {
		...home.slot, confirmedFile: null, pendingFile: other instanceof TFile ? other : null, rechecking: false,
		provisionalCopy: other instanceof TFile && !confirmedOrigins.has(other), movedFrom: from, epoch: layoutChanged(app),
	});
}

/** 切入已确认的项目文件夹时才记下当时的子文档。之后新建的项目仍是独立成员。 */
function isFolderDocument(app: App, root: string, file: TFile): boolean {
	const dir = app.vault.getAbstractFileByPath(root);
	if (!(dir instanceof TFolder) || isRegisteredHome(app, dir, file)) return false;
	const project = folderProjects.get(dir);
	if (!project) return false;
	if (!project.scanned) {
		if (knownHome(project.home)?.layout === 'flat' || !dir.children.includes(project.home)) return false;
		const paths = new Set<string>();
		const files = new WeakSet<TFile>();
		for (const entry of folderContents(dir)) {
			if (!(entry instanceof TFile)) continue;
			// 文件可能已落位而 create 尚未送达。已登记的位置等正文核实，不按临时缓存认领。
			const position = residences.get(entry);
			if (homeIn(app, dir, entry.path) || knownHome(entry) || observedHomes.get(entry)?.path === entry.path
				|| (position?.nonProjectAt === entry.path && position.dormant)) continue;
			files.add(entry);
			paths.add(entry.path.slice(dir.path.length + 1));
		}
		folderDocuments.set(dir, { files, paths });
		project.scanned = true;
	}
	return wasFolderDocument(dir, file);
}

/** 同名笔记换了对象或目录曾切为根时，核对仍在原位的独立主页。 */
function isFlatHome(app: App, file: TFile): boolean {
	const known = knownHome(file);
	if (known?.layout === 'flat') return true;
	const root = file.path.slice(0, file.path.lastIndexOf('/'));
	const dir = app.vault.getAbstractFileByPath(root);
	if (!(dir instanceof TFolder)) return false;
	return hasIndependentHome(app, dir, file);
}

/** 两步改名之间主页可能暂时不同名，仍按原目录和实际成员核对。 */
export function hasIndependentHome(app: App, dir: TFolder, file: TFile): boolean {
	const prefix = dir.path + '/';
	const inside = (root: string) => root === dir.path || root.startsWith(prefix);
	for (const entry of folderContents(dir)) {
		if (entry instanceof TFolder) {
			// 同步期间 children 和路径表可能先后更新。按每个曾用根的原登记查实际占用者。
			const slots = folderHomePaths.get(entry);
			if (!slots?.size || !inside(entry.path) || app.vault.getAbstractFileByPath(entry.path) !== entry) continue;
			for (const relative of slots.keys()) {
				const current = app.vault.getAbstractFileByPath(entry.path + '/' + relative);
				if (current instanceof TFile && current !== file && !childOrigins.has(current)
					&& isRegisteredHome(app, entry, current)) return true;
			}
		} else if (entry !== file && !childOrigins.has(entry)) {
			const known = knownHome(entry), observed = observedHomes.get(entry);
			const independent = (known && inside(known.root)) || (observed?.path === entry.path && inside(observed.root));
			if (independent && app.vault.getAbstractFileByPath(entry.path) === entry) return true;
		}
	}
	return false;
}

/** 记录只整条替换。撤销和回滚都还原原对象的快照，不能用临时目录下的布局反推。 */
export function snapshotProjectHome(app: App, file: TFile, root: string) {
	const before = homes.get(file);
	const home = homeAt(app, file.path);
	const dir = app.vault.getAbstractFileByPath(root);
	const docs = dir instanceof TFolder ? folderDocuments.get(dir) : undefined;
	const relative = root ? file.path.slice(root.length + 1) : file.path;
	const hadFile = docs?.files.has(file);
	const hadPath = docs?.paths.has(relative);
	const pending = pendingRenames.get(file) ?? new Set<RenameStep>();
	pendingRenames.set(file, pending);
	const beginStep = () => {
		// renameFile 可能同步通知，也可能改完路径再抛错。未移动才撤回本步。
		const step = { from: file.path };
		pending.add(step);
		return () => { if (file.path === step.from) pending.delete(step); };
	};
	const restore = () => {
		// 归位只恢复布局。已经移动的每一步仍等宿主通知，期间确认的来源仍归原对象。
		if (before) homes.set(file, before);
		else homes.delete(file);
		const current = dir instanceof TFolder ? folderDocuments.get(dir) : undefined;
		if (current) {
			if (hadFile) current.files.add(file);
			else current.files.delete(file);
			if (hadPath) current.paths.add(relative);
			else current.paths.delete(relative);
		}
		if (home) home.entries.set(home.relative, {
			...home.slot, provisionalCopy: home.slot.provisionalCopy && !confirmedOrigins.has(file), epoch: layoutChanged(app),
		});
		if (dir instanceof TFolder && childOrigins.get(file)?.dir === dir) markFolderDocument(app, dir, file);
	};
	return { beginStep, restore };
}

/** 只有明确新建或移动才能占用原子文档的位置。撤销时只还原本次清掉的标记。 */
export function registerProjectHome(app: App, file: TFile, root: string, layout: 'flat' | 'folder',
	origin: 'create' | 'move', archiveRoot?: string): () => void {
	if (origin === 'create') confirmOrigin(app, file);
	const dir = app.vault.getAbstractFileByPath(root);
	const docs = dir instanceof TFolder ? folderDocuments.get(dir) : undefined;
	const relative = root ? file.path.slice(root.length + 1) : file.path;
	const hadPath = docs?.paths.delete(relative);
	const hadFile = docs?.files.delete(file);
	const registered = { registeredDirPath: root, confirmedFile: file, pendingFile: null, provisionalCopy: false, epoch: layoutChanged(app) };
	const entries = (dir instanceof TFolder && folderHomePaths.get(dir)) || new Map<string, HomeSlot>();
	if (dir instanceof TFolder) folderHomePaths.set(dir, entries);
	entries.set(relative, registered);
	homes.set(file, { path: file.path, root, layout, archiveRoot, explicit: true });
	if (origin === 'create' || confirmedOrigins.has(file)) rememberRoot(file, root);
	if (dir instanceof TFolder && childOrigins.get(file)?.dir === dir) markFolderDocument(app, dir, file);
	return () => {
		homes.delete(file);
		const current = entries.get(relative);
		const occupant = current?.pendingFile ?? current?.confirmedFile;
		if (!occupant || occupant === file) entries.delete(relative);
		if (hadPath) docs?.paths.add(relative);
		else if (dir instanceof TFolder && childOrigins.get(file)?.dir === dir) docs?.paths.delete(relative);
		if (hadFile) docs?.files.add(file);
	};
}

/** 重建先核实对象、位置和版本。等正文解析确认是合法主页后，才能记下这次停留。 */
export function beginProjectScan(app: App, file: TFile) {
	discardMovedResidence(file);
	const { path } = file;
	// 首次读取期间选中同一路径只会初始化停留记录（版本 0），不会带来更新的正文。
	const version = residences.get(file)?.readVersion ?? 0;
	return (data: string) => {
		const position = residences.get(file);
		if (file.path !== path || app.vault.getAbstractFileByPath(path) !== file || (position?.readVersion ?? 0) !== version) return false;
		const home = homeAt(app, path);
		if (movingHomes.has(file) || home?.slot.pendingFile) return true;
		if (position?.nonProjectAt !== path && !knownHome(file) && observedHomes.get(file)?.path !== path
			&& home?.slot.confirmedFile !== file) return true;
		const project = isProjectType(scalarProperty(data, 'type')?.value);
		if (position?.nonProjectAt === path) {
			if (project) resumeHome(app, file, position, data);
		} else if (!project) {
			const registered = home?.slot.confirmedFile === file ? home : undefined;
			suspendHome(app, file, residenceOf(file), registered);
			if (registered) markFolderDocument(app, registered.dir, file);
		}
		return true;
	};
}

/** 在已有项目内部切换根时，普通子文档不能因路径恰好匹配而成为主页。 */
function insideProject(app: App, file: TFile): boolean {
	for (const dir of ancestorFolders(app, file.path)) {
		const parent = folderProjects.get(dir)?.home;
		if (parent && parent !== file && dir.children.includes(parent)) return true;
	}
	return false;
}

/** 索引预筛选只决定是否读取正文，不能按路径或尚未刷新的缓存登记独立主页。 */
export function locateProject(app: App, file: { path: string }, root: string, type: unknown,
	source: 'cache' | 'candidate' | 'body' = 'cache'): ProjectLocation | null {
	const { path } = file;
	if (file instanceof TFile) {
		discardMovedResidence(file);
		const position = residences.get(file);
		if (source !== 'candidate' && position?.nonProjectAt === path && (position.dormant || type !== undefined)) return null;
	}
	const owner = file instanceof TFile && childOrigins.get(file)?.dir;
	if (owner && path.startsWith(owner.path + '/')) return null;
	let location = projectLocation(path, root, type);
	const known = file instanceof TFile ? knownHome(file) : undefined;
	// 上移目录后，旧根可能超出一层深度，也可能恰好叫「归档」。只还原原文件的状态。
	if (known?.archiveRoot !== undefined && (!location || location.archived)) {
		location = { layout: known.layout, archived: false, archiveRoot: known.archiveRoot };
	}
	if (!location) return null;
	if (location.layout === 'folder' && file instanceof TFile && isFlatHome(app, file)) {
		return isProjectType(type) ? { ...location, layout: 'external' } : null;
	}
	if ((location.layout === 'external' || location.archiveRoot !== undefined) && hasFolderOwner(app, file, root)) return null;
	if (source === 'candidate') return location;
	if (file instanceof TFile && location.layout !== 'external') {
		const typed = isProjectType(type);
		// 独立目录仍兼容旧的无类型主页，但不凭路径登记跨根保护。
		if (!typed) {
			if (source === 'body' && residences.get(file)?.nonProjectAt !== path) {
				residenceOf(file).nonProjectAt = path;
				layoutChanged(app);
			}
			if (type !== undefined || insideProject(app, file)) return null;
		}
		if (location.layout === 'folder') {
			const dir = app.vault.getAbstractFileByPath(path.slice(0, path.lastIndexOf('/')));
			if (dir instanceof TFolder) {
				folderProjects.set(dir, { home: file });
				// 删除到重建之间可能短暂恢复整夹布局，仍需保护原会议等子文档。
				if (!folderHomePaths.get(dir)?.size) folderDocuments.delete(dir);
			}
		}
		const projectRoot = location.archiveRoot ?? root;
		if (!isFolderDocument(app, projectRoot, file) && typed) {
			if (!known) homes.set(file, { path, root: projectRoot, layout: location.layout });
			// 重建可能是中间站唯一一次读到正文。预筛选和只列名录都不能代替它。
			if (source === 'body' && !movingHomes.has(file)) observePosition(app, file, projectRoot);
			// 临时列出的旧归档和只凭同文保留的占用者都不能替过去的来源作证。
			if (projectRoot === root && (!homeAt(app, path) || confirmedOrigins.has(file))) {
				rememberRoot(file, projectRoot);
				clearDocumentMarks(app, file);
			}
		}
	}
	return location;
}

function hasFolderOwner(app: App, file: { path: string }, root: string): boolean {
	const parts = file.path.split('/');
	parts.pop();
	while (parts.length) {
		const dir = app.vault.getAbstractFileByPath(parts.join('/'));
		const name = parts.pop()!.toLowerCase();
		if (!(dir instanceof TFolder)) continue;
		const home = dir.children.find((child) => child instanceof TFile && child.extension === 'md' && child.basename.toLowerCase() === name);
		if (!(home instanceof TFile) || home.path === file.path) continue;
		// 旧位正在核对原文副本时，先拦整夹移动，也不能提前单独取消归档。
		const registered = homeIn(app, dir, file.path);
		if (registered && movedOut(registered.slot, file.path)) return true;
		// 切入后若又新建了独立项目，拒绝整夹接管的同时仍保护原有子文档。
		if (file instanceof TFile && wasFolderDocument(dir, file) && knownHome(file)?.root !== dir.path) return true;
		if (isFlatHome(app, home)) continue;
		// 上移目录后原主页可能已超出当前根的一层深度。按其父目录再验一次布局，
		// 即使主页没有 type 也保护它的子文档。平铺的「归档/归档.md」不占有整个归档目录。
		const owner = projectLocation(home.path, root)
			?? projectLocation(home.path, parts.join('/'));
		if (owner && owner.layout !== 'flat') return true;
	}
	return false;
}

/** 新建查重、查找和联想共用显示名、文件名、短名与别名。 */
export function projectNames(p: Pick<Project, 'name' | 'shortName' | 'path' | 'aliases'>): string[] {
	const file = p.path.split('/').pop()!.replace(/\.md$/i, '');
	return [p.name, p.shortName, file, short(file), ...p.aliases].filter(Boolean);
}

// 两种列表视图共用完整的名称索引。只展示活动项目时，查重仍须认归档和被折叠的主页。
const nameIndexes = new WeakMap<readonly Project[], ReadonlyMap<string, Project>>();
export function projectNamed(list: readonly Project[], name: string): Project | undefined {
	const key = lookupKey(name);
	const index = nameIndexes.get(list);
	if (index) return index.get(key);
	// 独立的候选数组没有名录缓存。
	const matches = (p: Project) => projectNames(p).some((n) => n.toLowerCase() === key);
	return list.find((p) => !p.location?.archived && matches(p)) ?? list.find(matches);
}

export function projectCreationError(path: string, known?: Project): string | undefined {
	if (known?.location?.archived) return t('已有同名归档项目，请换个名字或先取消归档');
	if (!known && isTemplatePath(path)) return t('项目名或文件夹名含有「模板」或「template」，请换个名字');
	return undefined;
}

export class Projects {
	private layoutVersion?: number;
	private cache: { root: string; list: Project[]; all: Project[]; byPath: Map<string, Project> } | null = null;
	private readonly files = new WeakMap<Project, { file: TFile; typed: boolean }>();
	/** 名录每作废一次加一：项目页按它缓存聚合结果 */
	version = 0;

	constructor(private app: App, private settings: () => { projectFolder: string } = () => storageDefaults(getLang())) {}

	invalidate(): void {
		this.cache = null;
		this.version++;
	}

	private properties = (file: TFile): Record<string, unknown> | undefined => this.app.metadataCache.getFileCache(file)?.frontmatter;

	/** 连建多篇时，第一篇落盘前固定已有笔记的属性。目录仍按当前位置查重，随后同步来的文件单独核对。 */
	forCreation() {
		const known = new Map<TFile, Record<string, unknown> | undefined>();
		const lookup = new Projects(this.app, this.settings);
		lookup.properties = file => {
			if (!known.has(file)) known.set(file, this.properties(file));
			return known.get(file);
		};
		return {
			lookup,
			created: (file: TFile) => known.set(file, { type: 'project' }),
			release: () => { known.clear(); lookup.invalidate(); },
		};
	}

	private locationOf(file: TFile, root: string): ProjectLocation | null {
		return locateProject(this.app, file, root, this.properties(file)?.type);
	}

	/** 这篇笔记是不是项目主页 */
	isProjectFile(file: TFile): boolean {
		return !!this.locationOf(file, normalizeFolder(this.settings().projectFolder));
	}

	/** 切回上级后，活动主页可能超出名录深度，但原位的变化仍会改变上级项目的移动范围。 */
	affectsFolderLayout(path: string): boolean {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile && (!!homeAt(this.app, path) || !!knownHome(file) || observedHomes.get(file)?.path === path);
	}

	private build(root: string) {
		const candidates: { file: TFile; location: ProjectLocation }[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const location = this.locationOf(file, root);
			if (location) candidates.push({ file, location });
		}
		const all: Project[] = [];
		const byName = new Map<string, Project>();
		const byPath = new Map<string, Project>();
		// 仅列表去重。短链优先活动项目、平铺主页，完整路径和主页里的待办始终归原文件。
		const seen = new Set<string>();
		const rank = { flat: 0, folder: 1, external: 2 };
		candidates.sort((a, b) => Number(a.location.archived) - Number(b.location.archived)
			|| rank[a.location.layout] - rank[b.location.layout] || (a.file.path < b.file.path ? -1 : 1));
		for (const { file: f, location } of candidates) {
			const fm = this.properties(f) ?? {};
			const label = typeof fm.project === 'string' ? fm.project.trim() : '';
			const name = label || f.basename;
			const raw: unknown = fm.aliases;
			const aliases = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw ? [raw] : [];
			const p: Project = {
				name, shortName: short(name) || name, path: f.path, location, tags: tagsOf(fm.tags), ...projectProperties(fm),
				categoryId: typeof fm[PROJECT_CATEGORY] === 'string' ? fm[PROJECT_CATEGORY] : undefined,
				created: ymd(new Date(f.stat.ctime)), modified: ymd(new Date(f.stat.mtime)), aliases,
			};
			const key = location.layout === 'external' ? f.path
				: JSON.stringify([location.archiveRoot ?? root, location.archived, f.basename.toLowerCase()]);
			if (!seen.has(key)) all.push(p);
			seen.add(key);
			byPath.set(f.path, p);
			this.files.set(p, { file: f, typed: isProjectType(fm.type) });
			for (const n of [...projectNames(p), f.path.replace(/\.md$/i, '')]) {
				if (n && !byName.has(n.toLowerCase())) byName.set(n.toLowerCase(), p);
			}
		}
		all.sort((a, b) => a.name.localeCompare(b.name));
		const list = all.filter((p) => !p.location?.archived);
		nameIndexes.set(list, byName);
		nameIndexes.set(all, byName);
		this.cache = { root, list, all, byPath };
		return this.cache;
	}

	private current() {
		const root = normalizeFolder(this.settings().projectFolder);
		const version = layoutVersions.get(this.app);
		if (this.cache && (this.cache.root !== root || this.layoutVersion !== version)) this.invalidate();
		this.layoutVersion = version;
		return this.cache ?? this.build(root);
	}

	list(includeArchived = false): Project[] {
		const cache = this.current();
		return includeArchived ? cache.all : cache.list;
	}

	find(name: string): Project | undefined {
		const key = name.trim().replace(/\.md$/i, '');
		const cache = this.current();
		return (key.includes('/') ? cache.byPath.get(key + '.md') : undefined) ?? projectNamed(cache.all, name);
	}

	/** 选择和写入共用。已有名字优先，清理后也要重新查到实际文件。null 解除归属，undefined 拒绝日期目标。 */
	linkName(name: string | null): string | null | undefined {
		if (!name) return name;
		if (isDateProjectName(name)) return undefined;
		const known = this.find(name);
		const shown = known ? name : cleanProjectName(name) || name;
		const project = known ?? this.find(shown);
		return project && linkDate(project.path) ? undefined : shown;
	}

	byPath(path: string): Project | undefined {
		return this.current().byPath.get(path);
	}

	/** 选择到保存之间可能改名、归档或被同路径新文件替换。名录重建时仍按原文件核对。 */
	selectedHome(target: Project | string, live?: { type: unknown; root: string }): { file: TFile; typed: boolean; move?: ProjectMoveSelection } | undefined {
		const project = typeof target === 'string' ? this.byPath(target) : target;
		if (!project) return undefined;
		const original = this.files.get(project);
		if (!original) return undefined;
		const { file, typed } = original;
		if (file.path !== project.path || this.app.vault.getAbstractFileByPath(project.path) !== file) return undefined;
		const root = normalizeFolder(this.settings().projectFolder);
		const meta = live ? undefined : this.app.metadataCache.getFileCache(file);
		const type: unknown = live ? live.type : meta ? meta.frontmatter?.type : typed ? 'project' : undefined;
		// 原先靠路径识别的无类型主页仍可写，原来有项目类型的旧选择不能写入已改作他用的笔记。
		const isTyped = isProjectType(type);
		if (typed && !isTyped) return undefined;
		const location = locateProject(this.app, file, root, type);
		if (!location) return undefined;
		// 切根后仍能打开原文件，名录与实际归属不符时不能据此移动或记下新位置。
		const { layout, archived, archiveRoot } = location;
		const effectiveRoot = archiveRoot ?? root;
		if (layout === 'external' || layout !== project.location?.layout || archived !== project.location.archived
			|| effectiveRoot !== (project.location.archiveRoot ?? live?.root ?? root)) return { file, typed: isTyped };
		const parent = file.path.split('/').slice(0, -1).join('/');
		const folder = parent ? this.app.vault.getAbstractFileByPath(parent) : this.app.vault.getRoot();
		if (!(folder instanceof TFolder)) return { file, typed: isTyped };
		// 明确选择的旧根归档也是实际停留位置。这里只记录出发，不给旧根新增归属。
		if (isTyped && knownHome(file) && !movingHomes.has(file) && !childOrigins.has(file)
			&& residences.get(file)?.nonProjectAt !== file.path && !isFolderDocument(this.app, effectiveRoot, file)) {
			observePosition(this.app, file, effectiveRoot);
		}
		return { file, typed: isTyped, move: { project, file, folder, layout, archived, archiveRoot, root: effectiveRoot } };
	}

	selectedFile(target: Project | string): TFile | undefined {
		return this.selectedHome(target)?.file;
	}

	selectForMove(target: Project | string): ProjectMoveSelection | undefined {
		return this.selectedHome(target)?.move;
	}

	/** 仅请求某个项目时读它的正文，不遍历读取全库。 */
	async milestones(path: string) {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile) || !this.byPath(path)) return [];
		return milestonesOf(await this.app.vault.cachedRead(file));
	}

	/** 识别真实链接目标，别名仅来自项目笔记的 aliases，不把链接显示名当目标。 */
	resolve(target: string, sourcePath?: string): Project | undefined {
		const name = target.split('#')[0]!.trim();
		if (linkDate(name)) return undefined;
		if (/^\.{1,2}\//.test(name)) {
			if (!sourcePath) return undefined;
			const parts = sourcePath.split('/').slice(0, -1);
			for (const part of name.split('/')) {
				if (part === '..') { if (!parts.pop()) return undefined; }
				else if (part && part !== '.') parts.push(part);
			}
			return this.byPath(parts.join('/').replace(/\.md$/i, '') + '.md');
		}
		// 明确的文件路径优先于同名别名。Obsidian 的最短链接也可能只写了部分目录。
		if (name.includes('/')) {
			const file = this.app.vault.getAbstractFileByPath(name.replace(/\.md$/i, '') + '.md');
			if (file instanceof TFile) return this.byPath(file.path);
			if (!sourcePath) return this.find(name) ?? this.find(name.split('/').pop()!);
		}
		if (sourcePath) {
			const dest = this.app.metadataCache.getFirstLinkpathDest?.(name, sourcePath);
			if (dest) return this.byPath(dest.path);
		}
		return this.find(name);
	}

	/** 一组链接目标里认得到的项目（去重，按出现顺序） */
	ofLinks(links: readonly string[], sourcePath?: string): Project[] {
		const out: Project[] = [];
		for (const link of links) {
			const p = this.resolve(link, sourcePath);
			if (p && !out.includes(p)) out.push(p);
		}
		return out;
	}

	ofText(text: string, sourcePath?: string): Project | undefined {
		return this.ofLinks(linkTargets(text), sourcePath)[0];
	}

	ofTask(task: Pick<Task, 'body' | 'path'>): Project | undefined {
		return this.ofText(task.body, task.path) ?? this.current().byPath.get(task.path);
	}

	/** 行内优先，再查第一个项目双链、所在的项目笔记；普通日记的属性不参与。 */
	categoryFor(text: string, categories: readonly Category[], path?: string): Category | null {
		return categoryOf(extractTags(text), categories)
			?? projectCategory(this.ofText(text, path), categories)
			?? (path ? projectCategory(this.byPath(path), categories) : null);
	}

	spanCategory(span: { categoryId: string | null; name: string }, categories: readonly Category[]): Category | null {
		return categoryOf(span.categoryId ? [span.categoryId] : [], categories) ?? projectCategory(this.ofText(span.name), categories);
	}

	/** 关联规则只有一条：文字里链到的项目，加上它所在的项目笔记自己 */
	allOfTask(task: Pick<Task, 'links' | 'path'>): Project[] {
		const out = this.ofLinks(task.links, task.path);
		const own = this.current().byPath.get(task.path);
		if (own && !out.includes(own)) out.push(own);
		return out;
	}

	tagsOfName(name?: string): string[] {
		return name ? this.resolve(name)?.tags ?? [] : [];
	}

	tagsOfText(text: string): string[] { return this.ofText(text)?.tags ?? []; }

	shortNameOf(name: string, sourcePath?: string): string | undefined { return this.resolve(name, sourcePath)?.shortName; }
}

/** 显示用：[[链接|别名]] 换成别名或名字 */
export function plainLinks(text: string, projects?: Pick<Projects, 'shortNameOf'>, sourcePath?: string): string {
	return text.replace(WIKILINK_RE, (_s, target: string, alias?: string) => alias
		?? projects?.shortNameOf(target, sourcePath) ?? target.split('/').pop() ?? target);
}
