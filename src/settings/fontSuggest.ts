// 字体输入框的下拉建议（11-27 用户：「字体为什么不做成可以下拉选择的」）：
// 点开就列出本机装的字体（浏览器自带的 Local Font Access 接口 queryLocalFonts），打字筛选，每个名字用它自己的字体显示；
// 用 Obsidian 的 AbstractInputSuggest（和它自己的文件夹选择框一样）。手机上没有这个接口就不列，照样能手填。
import { AbstractInputSuggest, type App } from 'obsidian';

let cache: Promise<string[]> | null = null;

interface LocalFont { family: string }

/** 本机字体的家族名，去重、排序；读不到就空 */
export function localFontFamilies(): Promise<string[]> {
	if (!cache) {
		const q = (window as unknown as { queryLocalFonts?: () => Promise<LocalFont[]> }).queryLocalFonts;
		cache = q ? q().then((list) => [...new Set(list.map((f) => f.family))].sort((a, b) => a.localeCompare(b))).catch(() => []) : Promise.resolve([]);
	}
	return cache;
}

export class FontSuggest extends AbstractInputSuggest<string> {
	private fonts: string[] = [];

	constructor(app: App, inputEl: HTMLInputElement, private onPick: (name: string) => void) {
		super(app, inputEl);
		void localFontFamilies().then((f) => { this.fonts = f; });
	}

	protected getSuggestions(query: string): string[] {
		const q = query.trim().toLowerCase();
		return q ? this.fonts.filter((f) => f.toLowerCase().includes(q)) : this.fonts;
	}

	renderSuggestion(name: string, el: HTMLElement): void {
		el.setText(name);
		el.addClass('lp-font-suggest');
		el.setCssProps({ '--lp-suggest-font': `"${name.replace(/["\\\r\n]/g, '')}"` });
	}

	selectSuggestion(name: string): void {
		this.setValue(name);
		this.onPick(name);
		this.close();
	}
}
