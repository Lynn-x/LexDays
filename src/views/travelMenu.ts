// 期间条和旅行之间的入口：右键菜单里的「打开旅行」「新建旅行」「关联旅行…」，以及期间条末端的地图钉。
import { travelEnabled } from '../domain/travel';
import { type Menu, SuggestModal, type TFile } from 'obsidian';
import { spanDisplayName } from '../domain/category';
import { createTrip, linkTrip, tripFiles, tripForSpan } from '../data/travel';
import { t } from '../i18n';
import type LexDaysPlugin from '../main';

export function openTrip(plugin: LexDaysPlugin, path: string): void {
	void plugin.openPlanner(undefined, { mode: 'travel', todo: false, trip: path });
}

/** 选一篇旅行笔记：Obsidian 原生搜索选择框，只列旅行文件夹里的笔记 */
class TripPicker extends SuggestModal<TFile> {
	constructor(private plugin: LexDaysPlugin, private done: (file: TFile) => void) {
		super(plugin.app);
		this.setPlaceholder(t('关联哪趟旅行'));
		this.emptyStateText = t('旅行文件夹里还没有笔记');
	}
	getSuggestions(query: string): TFile[] {
		const q = query.trim().toLowerCase();
		return tripFiles(this.plugin).filter((f) => f.basename.toLowerCase().includes(q)).sort((a, b) => b.basename.localeCompare(a.basename));
	}
	renderSuggestion(file: TFile, el: HTMLElement): void { el.setText(file.basename); }
	onChooseSuggestion(file: TFile): void { this.done(file); }
}

/** 期间右键菜单里的旅行几项 */
export function addTravelItems(menu: Menu, plugin: LexDaysPlugin, name: string, dates: string[]): void {
	if (!travelEnabled(plugin.settings)) return;
	const linked = tripForSpan(plugin, name);
	if (linked) {
		menu.addItem((i) => i.setTitle(t('打开旅行')).setIcon('map-pin').onClick(() => openTrip(plugin, linked.path)));
		return;
	}
	menu.addItem((i) => i.setTitle(t('新建旅行')).setIcon('map-pin').onClick(async () => {
		// 文件名用干净的名字；属性里写完整期间名（带分类，如「旅行/东京行」），旅行页才能按分类取色
		const path = await createTrip(plugin, { name: spanDisplayName(name), start: dates[0]!, end: dates[dates.length - 1]!, period: name });
		if (path) openTrip(plugin, path);
	}));
	menu.addItem((i) => i.setTitle(t('关联旅行…')).setIcon('link').onClick(() => {
		new TripPicker(plugin, (file) => void linkTrip(plugin, file, name, dates).then((ok) => { if (ok) openTrip(plugin, file.path); })).open();
	}));
}
