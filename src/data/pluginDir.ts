// 插件自己的目录：缓存、下载都放在这下面。优先用 Obsidian 给的 manifest.dir（装在改过名的文件夹里也对），
// 拿不到时退回「配置目录/plugins/lexdays」。
import { type App, normalizePath } from 'obsidian';

export function pluginDir(app: App, dir?: string): string {
	return normalizePath(dir || `${app.vault.configDir}/plugins/lexdays`);
}

/** 逐级建目录（adapter.mkdir 在部分平台上不建上级） */
export async function ensureDir(app: App, path: string): Promise<void> {
	const parts = normalizePath(path).split('/').filter(Boolean);
	for (let i = 1; i <= parts.length; i++) {
		const parent = parts.slice(0, i).join('/');
		if (!await app.vault.adapter.exists(parent)) await app.vault.adapter.mkdir(parent);
	}
}
