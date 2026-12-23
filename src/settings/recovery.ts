import type { App } from 'obsidian';
import { pluginDir } from '../data/pluginDir';
import { DEFAULT_SETTINGS, SCRIPT_FONTS } from './defaults';
import { cleanSharedFolder } from './sharedFolders';

const choices: Record<string, readonly unknown[]> = {
	language: ['auto', 'zh', 'en'], dailyMode: ['core', 'independent'], weekStart: [0, 1],
	weekStyle: ['grid', 'timeline'], defaultView: ['week', 'month', 'five'],
	folderLayout: ['flat', 'nested', 'shared'], scriptFont: [...SCRIPT_FONTS.map(([id]) => id), 'local'],
};
function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

// 先校验有值的键，缺的键仍由版本迁移补齐。嵌套配置沿用各自的 clean 函数。
export function checkedSettings(value: unknown) {
	const raw: Record<string, unknown> = record(value) ? { ...value } : {};
	const whole = !record(value);
	let damaged = whole;
	const locations: Record<string, unknown> = {};
	for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
		if (raw[key] === undefined) continue;
		const v = raw[key];
		const location = /Folder|Format$|Template$|Heading|^dailyMode$|^folderLayout$|^spanPrefix$|^recurringFile$|^summaryAliases$|^weekStart$/.test(key);
		if (v === null) { delete raw[key]; continue; }
		if (key === 'tourSeen' && typeof v === 'boolean') continue; // 旧版开关交给 migrateSettings
		const valid = choices[key] ? choices[key].includes(v)
			: fallback === null ? typeof v === 'boolean'
			: Array.isArray(fallback) ? Array.isArray(v) && (key === 'categories' || v.every(item => typeof item === 'string'))
			: typeof fallback === 'object' ? record(v)
			: typeof fallback === 'number' ? Number.isFinite(v)
			: typeof v === typeof fallback;
		if (!valid || (typeof v === 'string' && /Heading$|Format$|^spanPrefix$/.test(key) && !v.trim())
			|| (key === 'sharedFolder' && !cleanSharedFolder(v))) {
			damaged = true;
			if (location) locations[key] = v;
			raw[key] = fallback;
		}
	}
	for (const key of ['blocks', 'projectWidgets'] as const) {
		if (!record(raw[key])) continue;
		// 第 12 版才定义项目开关的存储格式。之前的对象由 migrateSettings 清洗并补齐。
		if (key === 'projectWidgets' && typeof raw.version === 'number' && raw.version < 12) continue;
		const options = { ...raw[key] };
		for (const [id, fallback] of Object.entries(DEFAULT_SETTINGS[key])) {
			if (id in options && typeof options[id] !== 'boolean') {
				options[id] = fallback;
				if (raw[key][id] !== null) damaged = true;
			}
		}
		raw[key] = options;
	}
	return { raw, damaged, locations, whole };
}

export interface SettingsRead {
	raw: Record<string, unknown> | null;
	damaged?: boolean;
	whole?: boolean;
	locations?: Record<string, unknown>;
	backup?: string;
	repeated?: boolean;
	unchanged?: () => Promise<boolean>;
}

export async function readSettings(app: App, dir: string | undefined, load: () => Promise<unknown>, initial = true): Promise<SettingsRead> {
	const adapter = app.vault.adapter;
	const base = pluginDir(app, dir);
	const path = base + '/data.json';
	let value: unknown;
	try {
		value = await load();
		// 有些宿主把无法解析也返回成 null。只在确实没有文件时走首装流程。
		if (initial && value == null && (!adapter?.exists || !await adapter.exists(path))) return { raw: null };
		if (!initial && record(value) && !Object.keys(value).length) value = null;
	} catch { value = undefined; }
	const state = checkedSettings(value);
	if (!state.damaged) return { raw: state.raw };
	try {
		const bytes = await adapter.readBinary(path);
		const data = new Uint8Array(bytes);
		const same = async (file: string) => {
			const other = new Uint8Array(await adapter.readBinary(file));
			return data.length === other.length && data.every((b, i) => other[i] === b);
		};
		// 文件名只用于快速定位。即使两个名字相同，也按原始字节确认，绝不覆盖已有文件。
		let id = data.length;
		for (const b of data) id = (Math.imul(id, 31) + b) >>> 0;
		for (let i = 0; ; i++) {
			const backup = base + '/data.invalid-' + id + (i ? '-' + i : '') + '.json';
			const repeated = await adapter.exists(backup);
			if (repeated && !await same(backup)) continue;
			if (!repeated) {
				await adapter.writeBinary(backup, bytes);
				if (!await same(backup)) return state;
			}
			return { ...state, backup, repeated, unchanged: async () =>
				await same(backup).catch(() => false) && await same(path).catch(() => false) };
		}
	} catch { /* 原件保持不动。 */ }
	return state;
}
