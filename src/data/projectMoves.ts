import { type App, type TAbstractFile, TFile, TFolder } from 'obsidian';
import { PROJECT_ARCHIVE_FOLDER, projectLocation, projectNotePath } from '../domain/project';
import { t } from '../i18n';
import { ensureFolder } from './dailyNotes';
import { scalarProperty } from '../domain/properties';
import type { TaskIndex } from './index';
import {
	beginProjectMove, clearVacantHomes, forgetMovedHome, hasIndependentHome, projectCreationError,
	registerProjectHome, snapshotProjectHome, type ProjectMoveSelection, type Projects,
} from './projects';
import { LineChangedError, RecoveryError, type Tx } from './writer';

const parent = (path: string) => path.split('/').slice(0, -1).join('/');
const leaf = (path: string) => path.split('/').pop()!;
const key = (path: string) => leaf(path).toLowerCase();

/** 同时查看平铺、同名目录和目录中的主页。直接查当前目录对象，不能等元数据通知。 */
function occupants(app: App, base: string, name: string): TAbstractFile[] {
	const dir = base ? app.vault.getAbstractFileByPath(base) : app.vault.getRoot();
	if (!dir) return [];
	if (!(dir instanceof TFolder)) return [dir];
	const stem = name.toLowerCase();
	const entries = dir.children.filter((entry) => key(entry.path) === stem || key(entry.path) === stem + '.md');
	for (const entry of entries.slice()) {
		if (entry instanceof TFolder && key(entry.path) === stem) {
			entries.push(...entry.children.filter((child) => key(child.path) === stem + '.md'));
		}
	}
	return entries;
}

/** 防止新建时把已有的合同、附件等无关目录接管成项目。撤销新建后留下的空目录可复用。 */
export function checkProjectFolder(app: App, root: string, name: string): void {
	const path = [root, name].filter(Boolean).join('/');
	for (const entry of occupants(app, root, name)) {
		if (!(entry instanceof TFolder) || entry.path !== path || entry.children.length) throw new Error(t('已有同名文件或文件夹'));
	}
}

/** 只记录成员对象与相对位置，不读附件正文，不因文件内容更新而改写或丢弃它。 */
function members(folder: TFolder): Map<string, TAbstractFile> {
	const result = new Map<string, TAbstractFile>();
	const visit = (dir: TFolder) => {
		for (const entry of dir.children) {
			result.set(entry.path.slice(folder.path.length), entry);
			if (entry instanceof TFolder) visit(entry);
		}
	};
	visit(folder);
	return result;
}

/** 改名、归档和撤销都只移动原对象。附件随文件夹移动，不逐个重写链接或复制文件。 */
export async function moveProject(app: App, index: TaskIndex, projects: Projects, tx: Tx, path: string,
	change: { name: string } | { archived: boolean }, expected: ProjectMoveSelection): Promise<string> {
	const { vault, fileManager } = app;
	const type = scalarProperty(await vault.read(expected.file), 'type')?.value;
	const location = projects.selectedHome(expected.project, { type, root: expected.root })?.move;
	if (!location || location.file !== expected.file || location.folder !== expected.folder
		|| location.layout !== expected.layout || location.root !== expected.root || location.archived !== expected.archived) {
		throw new LineChangedError();
	}
	const { file, root: projectRoot } = location;
	const nested = location.layout === 'folder';
	const folder = nested ? location.folder : null;
	const archived = 'archived' in change ? change.archived : location.archived;
	const archiveDir = [projectRoot, PROJECT_ARCHIVE_FOLDER].filter(Boolean).join('/');
	const base = archived ? archiveDir : projectRoot;
	const target = 'name' in change ? projectNotePath(base, change.name, nested)
		: [base, folder && leaf(folder.path), leaf(path)].filter(Boolean).join('/');
	if (target === path) return path;
	const error = projectCreationError(target);
	if (error) throw new Error(error);
	const destination = projectLocation(target, projectRoot, type);
	if (!destination || destination.archived !== archived || destination.layout !== location.layout) throw new LineChangedError();

	// 平铺的「归档.md」可以与固定归档目录共存。仅放行原容器或本次新建的容器，仍核对同名文件。
	let archiveFolder = vault.getAbstractFileByPath(archiveDir);
	const peers = (note: string) => {
		const container = !nested && note === archiveDir + '.md' && archiveFolder instanceof TFolder ? archiveFolder : null;
		return occupants(app, nested ? parent(parent(note)) : parent(note), leaf(note).slice(0, -3))
			.filter((entry) => entry !== file && entry !== folder && entry !== container);
	};
	// 既有的另一份主页只允许在原路径、原对象上共存。撤销不放行同名的新占位者。
	const original = new Map(peers(path).map((entry) => [entry.path, entry]));
	const at = (note: string) => file.path === note && vault.getAbstractFileByPath(note) === file
		&& (!folder || (folder.path === parent(note) && vault.getAbstractFileByPath(folder.path) === folder));
	const nameAvailable = (note: string) => !(folder instanceof TFolder) || !folder.children.some(
		(entry) => entry !== file && key(entry.path) === key(note));
	const valid = (from: string, to: string) => at(from) && nameAvailable(from) && nameAvailable(to)
		&& peers(to).every((entry) => to === path && original.get(entry.path) === entry);

	// 宿主可能先改路径再抛错，或在两步之间发出事件。按同一批文件对象记录每次实际经过的位置。
	const affected = new Set<string>();
	const home = snapshotProjectHome(app, file, projectRoot);
	// 只有移动前已知无需索引的原文件可以跳过，旧位新出现的同名笔记必须重读。
	const skipped = new Set<TFile>();
	if (folder) for (const note of members(folder).values()) {
		if (note instanceof TFile && note.extension === 'md' && !index.requiresRead(note)) skipped.add(note);
	}
	const rename = async (entry: TFile | TFolder, to: string) => {
		const from = entry.path;
		const notes = entry instanceof TFolder
			? [...members(entry).values()].filter((item): item is TFile => item instanceof TFile && item.extension === 'md')
			: [entry];
		for (const note of notes) {
			affected.add(note.path);
			// 改名后到撤销前，原本没有待办的子文档也可能新增了待办。
			if (index.hasIndexedTasks(note.path)) skipped.delete(note);
		}
		const cancelUnmovedStep = home.beginStep();
		try { await fileManager.renameFile(entry, to); }
		catch (cause) {
			cancelUnmovedStep();
			throw cause;
		}
		finally {
			if (entry instanceof TFolder && entry.path !== from) clearVacantHomes(app, entry);
			for (const note of notes) affected.add(note.path);
		}
	};
	const recoveryError = () => new RecoveryError(t('无法还原项目，原笔记在 {path}', { path: file.path }));

	// 同步抢占原名时不能覆盖新文件，也不能把原主页留作子文档。仅将原主页放入空闲的相邻项目目录。
	const recoverBeside = async (intermediate: string, from: string) => {
		const dir = parent(parent(from));
		const stem = leaf(from).slice(0, -3);
		const container = dir ? vault.getAbstractFileByPath(dir) : vault.getRoot();
		if (!(container instanceof TFolder)) throw new LineChangedError();
		const taken = new Set(container.children.map((entry) => key(entry.path).replace(/\.md$/, '')));
		let suffix = 2;
		while (taken.has(stem.toLowerCase() + ' (' + suffix + ')')) suffix++;
		const name = stem + ' (' + suffix + ')';
		const recovery = projectNotePath(dir, name, true);
		await ensureFolder(app, recovery);
		if (!at(intermediate)) throw new LineChangedError();
		checkProjectFolder(app, dir, name);
		await rename(file, recovery);
	};

	// renameFile 可能先移动再报错。只有同一文件、父目录仍在中间位置且原位空闲时才补偿。
	const restoreNote = async (intermediate: string, from: string) => {
		for (let attempt = 0; attempt < 2 && at(intermediate) && nameAvailable(from); attempt++) {
			try { await rename(file, from); }
			catch (cause) { if (!at(from)) console.error('LexDays: project rename recovery', cause); }
		}
		if (at(from)) return;
		if (at(intermediate)) {
			try { await recoverBeside(intermediate, from); }
			catch (cause) { console.error('LexDays: project recovery failed', cause); }
		}
		throw recoveryError();
	};
	let unregister: (() => void) | undefined;
	const move = async (from: string, to: string) => {
		if (!valid(from, to)) throw new Error(t('已有同名文件或文件夹'));
		await ensureFolder(app, folder ? parent(to) : to);
		if (!archiveFolder && parent(to) === archiveDir) archiveFolder = vault.getAbstractFileByPath(archiveDir);
		if (!valid(from, to)) throw new Error(t('已有同名文件或文件夹'));
		const intermediate = folder ? parent(from) + '/' + leaf(to) : to;
		const endMove = beginProjectMove(file, from, intermediate, to);
		try {
			if (!(folder instanceof TFolder)) {
				await rename(file, to);
			} else {
				if (hasIndependentHome(app, folder, file)) throw new LineChangedError();
				if (intermediate !== from) {
					await rename(file, intermediate);
					if (hasIndependentHome(app, folder, file)) throw new LineChangedError();
				}
				if (!valid(intermediate, to) || !nameAvailable(from)) throw new Error(t('已有同名文件或文件夹'));
				if (folder.path !== parent(to)) await rename(folder, parent(to));
			}
			if (!valid(to, to) || !valid(to, from)) throw new Error(t('已有同名文件或文件夹'));
		} catch (cause) {
			if (folder && intermediate !== from && at(intermediate)) await restoreNote(intermediate, from);
			throw cause;
		} finally {
			endMove();
			if (to === target && at(target)) {
				// 旧归档还原的主页保留原根，以便再次归档。
				forgetMovedHome(app, file, from);
				unregister = registerProjectHome(app, file, projectRoot, location.layout, 'move', archived ? undefined : location.archiveRoot);
			}
			projects.invalidate();
		}
	};
	let moved: Map<string, TAbstractFile> | undefined;
	await tx.effect({
		apply: async () => {
			await move(path, target);
			await index.refreshProjectPaths(affected, skipped);
			if (folder instanceof TFolder) moved = members(folder);
		},
		unchanged: () => {
			if (!valid(target, path)) return false;
			if (!moved || !(folder instanceof TFolder)) return true;
			const current = members(folder);
			return current.size === moved.size && [...current].every(([name, entry]) => moved?.get(name) === entry);
		},
		revert: async () => {
			try {
				if (!at(target)) return;
				// 补偿操作也可能先落盘再报错。仍在目标且无冲突才重试。
				for (let attempt = 0; attempt < 2 && valid(target, path); attempt++) {
					try { await move(target, path); return; }
					catch (cause) {
						if (at(path)) return;
						if (!at(target)) throw cause;
						console.error('LexDays: project move recovery', cause);
					}
				}
				// 原位已被抢占或宿主一直拒绝移回。保留双方，报告原笔记现在的位置。
				throw recoveryError();
			} finally {
				// 原位被占时保留各自的身份。宿主先移回再抛错时，仍以实际归位为准。
				if (at(path)) {
					unregister?.();
					home.restore();
				}
				// 首步失败时也可能停在中间路径或相邻恢复目录，不能只处理已到达目标的情况。
				projects.invalidate();
				await index.refreshProjectPaths(affected, skipped, true);
			}
		},
	});
	return target;
}
