// 照 Obsidian 画声明式设置的样子：只画看得见的组和行；子页面画成一行入口（名字、说明、右侧状态），点进去再画。
import { MockElement, Setting } from './obsidian';

export type Def = {
	type?: string; id?: string; name?: string; heading?: string; desc?: string;
	visible?: boolean | (() => boolean);
	items?: Def[];
	render?: (s: Setting) => void;
	control?: { type: string; key: string };
	displayValue?: string | (() => string);
	status?: 'warning' | null | (() => 'warning' | null);
};

export const shown = (v: boolean | (() => boolean) | undefined) => (typeof v === 'function' ? v() : v !== false);
export const value = <T>(v: T | (() => T) | undefined) => (typeof v === 'function' ? (v as () => T)() : v);
export function all(el: MockElement): MockElement[] { return [el, ...el.children.flatMap(all)]; }

export interface Rendered {
	headings: string[];
	/** 每一行（含子页面入口），按名字 */
	rows: Map<string, Setting>;
	/** 行的名字，自上而下 */
	order: string[];
	/** 子页面入口，按 id（没有 id 用名字），和 Obsidian 找子页面的规则一样 */
	pages: Map<string, Def>;
	texts: string[];
	row: (name: string) => Setting;
	find: (name: string, tag: string) => MockElement;
	page: (id: string) => Def;
}

export function renderDefs(defs: Def[]): Rendered {
	const headings: string[] = [];
	const rows = new Map<string, Setting>();
	const order: string[] = [];
	const pages = new Map<string, Def>();
	const walk = (list: Def[]) => {
		for (const def of list) {
			if (!shown(def.visible)) continue;
			if (def.type === 'group' || def.type === 'list') {
				if (def.heading) headings.push(def.heading);
				walk(def.items ?? []);
				continue;
			}
			const setting = new Setting().setName(def.name ?? '');
			if (def.desc) setting.setDesc(def.desc);
			if (def.type === 'page') {
				pages.set(def.id ?? def.name ?? '', def);
				const v = value(def.displayValue);
				if (v) setting.controlEl.createSpan({ cls: 'setting-item-display-value', text: v });
				if (value(def.status) === 'warning') setting.settingEl.addClass('mod-warning');
			} else {
				def.render?.(setting);
			}
			// 同名的行（已连接的「企业微信」和添加日历里的「企业微信」）按出现先后留第一个
			if (!rows.has(def.name ?? '')) rows.set(def.name ?? '', setting);
			order.push(def.name ?? '');
		}
	};
	walk(defs);
	const els = [...rows.values()].flatMap((s) => all(s.settingEl));
	const texts = [...headings, ...els.flatMap((e) => [e.textContent, e.placeholder])].filter(Boolean);
	const row = (name: string) => {
		const found = rows.get(name);
		if (!found) throw new Error(`no row ${name}; rows: ${order.join(', ')}`);
		return found;
	};
	const find = (name: string, tag: string) => {
		const el = all(row(name).controlEl).find((e) => e.tag === tag || e.className.split(/\s+/).includes(tag));
		if (!el) throw new Error(`no ${tag} in ${name}`);
		return el;
	};
	const page = (id: string) => {
		const found = pages.get(id);
		if (!found) throw new Error(`no page ${id}; pages: ${[...pages.keys()].join(', ')}`);
		return found;
	};
	return { headings, rows, order, pages, texts, row, find, page };
}

/** 打开子页面：画它的 items */
export const openPage = (page: Def) => renderDefs(page.items ?? []);

/** 入口那一行右侧显示的状态 */
export const entryValue = (r: Rendered, name: string) => all(r.row(name).controlEl).find((e) => e.className === 'setting-item-display-value')?.textContent ?? '';
