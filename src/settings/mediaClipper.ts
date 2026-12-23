// 「连接 → 其他连接」里的一行：导出官方 Obsidian Web Clipper 的书影音模板（豆瓣读书 / 电影 / 音乐、小宇宙单集）。
import type { SettingGroupItem } from 'obsidian';
import { t } from '../i18n';
import type LexDaysPlugin from '../main';

export function mediaClipperItem(plugin: LexDaysPlugin): SettingGroupItem {
	return {
		name: t('书影音剪藏模板'),
		desc: t('用于 Obsidian Web Clipper'),
		visible: () => plugin.settings.mediaEnabled !== false,
		render: (setting) => {
			setting.addButton((button) => button.setButtonText(t('导出模板包')).onClick(async () => {
				button.setDisabled(true);
				try { await plugin.media.exportClipper(); } finally { button.setDisabled(false); }
			}));
		},
	};
}
