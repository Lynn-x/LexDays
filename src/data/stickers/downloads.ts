import { t } from '../../i18n';
import type { Writer } from '../writer';
import { requestUrl, type App } from 'obsidian';
import { writable, type Readable } from 'svelte/store';
import { sha256 } from './binary';
import { DOWNLOADS, type DownloadItem } from './manifest';
import { ensureDir, pluginDir } from '../pluginDir';

export type DownloadState = 'not_downloaded' | 'waiting' | 'downloading' | 'downloaded' | 'failed' | 'files_incomplete';
export interface OfflineFile { name: string; arrayBuffer(): Promise<ArrayBuffer> }
export interface DownloadBackup { id: string; files: Map<string, ArrayBuffer> }
type Transport = (url: string) => Promise<{ status: number; arrayBuffer: ArrayBuffer }>;
const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
	const timer = window.setTimeout(done, ms);
	function done() { signal.removeEventListener('abort', abort); resolve(); }
	function abort() { window.clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('Cancelled')); }
	if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
});
export class OptionalDownloads {
	writer?: Writer;
	private values: Record<string, DownloadState> = {};
	private store = writable<Record<string, DownloadState>>({});
	readonly states: Readable<Record<string, DownloadState>> = { subscribe: this.store.subscribe };
	private verified = new Set<string>();
	private controllers = new Map<string, AbortController>();
	private queue: Promise<unknown> = Promise.resolve();
	constructor(private app: App, readonly manifest: readonly DownloadItem[] = DOWNLOADS,
		private transport: Transport = async (url) => requestUrl({ url, throw: false }),
		private sleep = wait, private timeoutMs = 60_000, private dir?: string) {}
	private item(id: string): DownloadItem { const item = this.manifest.find((x) => x.id === id); if (!item) throw new Error('Unknown download'); return item; }
	path(id: string, name = ''): string {
		const item = this.item(id);
		if (name && !item.files.some((f) => f.name === name)) throw new Error('Unknown download file');
		return `${pluginDir(this.app, this.dir)}/downloads/${id}${name ? '/' + name : ''}`;
	}
	state(id: string): DownloadState { return this.values[id] ?? 'not_downloaded'; }
	private set(id: string, state: DownloadState) { this.values = { ...this.values, [id]: state }; this.store.set(this.values); }
	private async checked(bytes: ArrayBuffer, file: DownloadItem['files'][number]): Promise<boolean> {
		return bytes.byteLength === file.bytes && await sha256(bytes) === file.sha256;
	}
	private revision(id: string): string { return this.item(id).files.map((f) => f.sha256).join(':'); }
	private revisionPath(id: string): string { return this.path(id) + '/.revision'; }
	async verify(id: string): Promise<boolean> {
		if (this.controllers.has(id)) return false;
		if (this.verified.has(id)) return true;
		const item = this.item(id), adapter = this.app.vault.adapter;
		let any = false;
		try {
			await this.cleanParts(id);
			if (await adapter.exists(this.revisionPath(id))) {
				const revision = new TextDecoder().decode(await adapter.readBinary(this.revisionPath(id)));
				if (revision !== this.revision(id)) { this.set(id, 'not_downloaded'); return false; }
			}
			for (const file of item.files) {
				const path = this.path(id, file.name);
				if (!await adapter.exists(path)) {
					const partial = any || (await Promise.all(item.files.map(f => adapter.exists(this.path(id, f.name))))).some(Boolean);
					this.set(id, partial ? 'files_incomplete' : 'not_downloaded'); return false;
				}
				any = true;
				if (!await this.checked(await adapter.readBinary(path), file)) { this.set(id, 'files_incomplete'); return false; }
			}
			this.verified.add(id); this.set(id, 'downloaded'); return true;
		} catch { this.set(id, 'files_incomplete'); return false; }
	}
	async read(id: string, name: string): Promise<ArrayBuffer | null> {
		if (!await this.verify(id)) return null;
		const spec = this.item(id).files.find(file => file.name === name);
		if (!spec) throw new Error('Unknown download file');
		const bytes = await this.app.vault.adapter.readBinary(this.path(id, name)).catch(() => null);
		if (bytes && await this.checked(bytes, spec)) return bytes;
		this.verified.delete(id); this.set(id, 'files_incomplete'); return null;
	}
	cancel(id: string): void { this.controllers.get(id)?.abort(); }
	private serial<T>(id: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
		if (this.controllers.has(id)) return Promise.reject(new Error('Download already pending'));
		const controller = new AbortController(); this.controllers.set(id, controller); this.set(id, 'waiting');
		const pending = this.queue.catch(() => {}).then(async () => {
			try {
				if (controller.signal.aborted) throw new Error('Cancelled');
				this.set(id, 'downloading');
				const result = await work(controller.signal);
				this.controllers.delete(id); this.set(id, 'downloaded'); return result;
			} catch (error) { this.set(id, controller.signal.aborted ? 'not_downloaded' : 'failed'); throw error; }
			finally { this.controllers.delete(id); await this.cleanParts(id); }
		});
		this.queue = pending.catch(() => {}); return pending;
	}
	private async request(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
		let timer: number | undefined;
		let abort: (() => void) | undefined;
		try {
			return await Promise.race([
				this.transport(url).then((r) => { if (r.status !== 200) throw new Error('Download failed'); return r.arrayBuffer; }),
				new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error('Download timeout')), this.timeoutMs); }),
				new Promise<never>((_, reject) => { abort = () => reject(new Error('Cancelled')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); }),
			]);
		} finally { if (timer !== undefined) window.clearTimeout(timer); if (abort) signal.removeEventListener('abort', abort); }
	}
	download(id: string): Promise<void> {
		return this.serial(id, async (signal) => {
			const item = this.item(id), files = new Map<string, ArrayBuffer>();
			for (const file of item.files) {
				for (let attempt = 0; ; attempt++) {
					try {
						const bytes = await this.request(`${item.url}/${file.name}`, signal);
						if (!await this.checked(bytes, file)) throw new Error('Download incomplete');
						files.set(file.name, bytes); break;
					} catch (error) {
						if (signal.aborted || attempt === 3) throw error;
						await this.sleep([2000, 5000, 10000][attempt]!, signal);
					}
				}
			}
			await this.transaction(id, files, signal);
		});
	}
	installFromFiles(id: string, inputs: OfflineFile[]): Promise<void> {
		return this.serial(id, async (signal) => {
			const files = new Map<string, ArrayBuffer>(), item = this.item(id);
			if (inputs.length !== item.files.length || new Set(inputs.map((f) => f.name)).size !== inputs.length) throw new Error('Files incomplete');
			for (const file of item.files) {
				const input = inputs.find((x) => x.name === file.name); if (!input) throw new Error('Files incomplete');
				const bytes = await input.arrayBuffer(); if (!await this.checked(bytes, file)) throw new Error('Files incomplete');
				files.set(file.name, bytes);
			}
			await this.transaction(id, files, signal);
		});
	}
	private folder(path: string): Promise<void> { return ensureDir(this.app, path); }
	private async transaction(id: string, files: Map<string, ArrayBuffer> | null, signal: AbortSignal) {
		const a = this.app.vault.adapter, prev = new Map<string, ArrayBuffer>(), item = this.item(id);
		let captured = false;
		const paths = item.files.map(f => this.path(id, f.name)).concat(this.revisionPath(id));
		const apply = async () => {
			for (const path of paths) if (await a.exists(path)) prev.set(path, await a.readBinary(path));
			captured = true;
			if (files) await this.commit(id, files, signal);
			else {
				for (const path of prev.keys()) await a.remove(path);
				this.verified.delete(id); this.set(id, 'not_downloaded');
			}
		};
		const revert = async () => {
			if (!captured) return;
			for (const path of paths) {
				const before = prev.get(path);
				if (before) await a.writeBinary(path, before);
				else if (await a.exists(path)) await a.remove(path);
			}
			this.verified.delete(id);
			this.set(id, 'not_downloaded');
			if (prev.size) await this.verify(id);
		};
		const unchanged = async () => {
			if (this.controllers.has(id)) return false;
			for (const path of paths) {
				const expected = files && (path === this.revisionPath(id) ? new TextEncoder().encode(this.revision(id)).buffer : files.get(path.split('/').pop()!));
				if (await a.exists(path) !== !!expected) return false;
				if (expected && await sha256(await a.readBinary(path)) !== await sha256(expected)) return false;
			}
			return true;
		};
		if (this.writer) {
			const ok = await this.writer.run(files ? t('已安装') : t('已移除'), tx => tx.effect({ apply, unchanged, revert }));
			if (!ok) throw new Error('Download change failed');
		} else {
			try { await apply(); } catch (error) { await revert(); throw error; }
		}
		return prev;
	}
	private async commit(id: string, files: Map<string, ArrayBuffer>, signal: AbortSignal): Promise<void> {
		const a = this.app.vault.adapter;
		await this.folder(this.path(id));
		this.verified.delete(id);
		for (const [name, bytes] of files) {
			if (signal.aborted) throw new Error('Cancelled');
			const path = this.path(id, name);
			await a.writeBinary(path + '.part', bytes);
			const spec = this.item(id).files.find((f) => f.name === name)!;
			if (!await this.checked(await a.readBinary(path + '.part'), spec)) throw new Error('Files incomplete');
		}
		for (const name of files.keys()) {
			if (signal.aborted) throw new Error('Cancelled');
			const path = this.path(id, name);
			if (await a.exists(path)) await a.remove(path);
			await a.rename(path + '.part', path);
		}
		await a.writeBinary(this.revisionPath(id), new TextEncoder().encode(this.revision(id)).buffer);
		this.verified.add(id);
	}
	private async cleanParts(id: string) {
		for (const file of this.item(id).files) { const path = this.path(id, file.name) + '.part'; if (await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.remove(path); }
	}
	async deleteDownload(id: string): Promise<DownloadBackup> {
		if (this.controllers.has(id)) throw new Error('Download pending');
		const prev = await this.transaction(id, null, new AbortController().signal);
		const files = new Map<string, ArrayBuffer>();
		for (const spec of this.item(id).files) {
			const bytes = prev.get(this.path(id, spec.name));
			if (bytes) files.set(spec.name, bytes);
		}
		return { id, files };
	}
	async restoreDownload(backup: DownloadBackup): Promise<void> {
		for (const spec of this.item(backup.id).files) if (await this.app.vault.adapter.exists(this.path(backup.id, spec.name))) throw new Error('Files changed');
		await this.installFromFiles(backup.id, [...backup.files].map(([name, bytes]) => ({ name, arrayBuffer: () => Promise.resolve(bytes) })));
	}
	dispose(): void { for (const controller of this.controllers.values()) controller.abort(); this.verified.clear(); }
}
