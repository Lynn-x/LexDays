// 「外观」页签的前三组：版面与缩放、纸本样式、字体。色板与分类在 colors.ts。
import type { App, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import { t } from '../i18n';
import { SCRIPT_FONTS, type LexDaysSettings } from './defaults';
import { FontSuggest } from './fontSuggest';

/** 设置页读写值（给自己画控件的项用） */
export interface SettingIO {
	app: App;
	get: (key: string) => unknown;
	set: (key: string, value: unknown) => Promise<void>;
}

/** 字体输入框：能手填，点开有本机字体的下拉（11-27 用户：「字体为什么不做成可以下拉选择的」） */
function fontItem(io: SettingIO, name: string, desc: string, key: string, placeholder: string, visible?: () => boolean): SettingGroupItem {
	return {
		name, desc, visible,
		render: (setting) => {
			setting.addText((text) => {
				const v = io.get(key);
				text.setPlaceholder(placeholder).setValue(typeof v === 'string' ? v : '');
				text.onChange((v) => void io.set(key, v));
				new FontSuggest(io.app, text.inputEl, (v) => void io.set(key, v));
			});
		},
	};
}

export function layoutGroup(): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('版面与缩放'),
		items: [
			{ name: t('手账大小'), control: { type: 'slider', key: 'mainZoom', min: 80, max: 140, step: 5 } },
			{ name: t('侧栏大小'), control: { type: 'slider', key: 'sideZoom', min: 80, max: 140, step: 5 } },
			{ name: t('中缝折痕'), control: { type: 'toggle', key: 'fold' } },
		],
	};
}

export function paperGroup(s: () => LexDaysSettings): SettingDefinitionItem {
	return {
		type: 'group',
		heading: t('纸本样式'),
		items: [
			{ name: t('日程块样式'), control: { type: 'dropdown', key: 'scheduleStyle', options: { highlighter: t('荧光笔'), frame: t('彩墨框'), sticky: t('格纹便签') } } },
			{ name: t('周六周日着色'), desc: t('周六用蓝，周日和节假日用红'), control: { type: 'toggle', key: 'weekendColor' } },
			{ name: t('红色强调'), control: { type: 'toggle', key: 'accentRed' } },
			{ name: t('月份和星期用英文手写体'), control: { type: 'toggle', key: 'scriptWords' } },
			{
				name: t('书影音书架样式'), desc: t('选择书影音总览页的陈列外观'), visible: () => s().mediaEnabled !== false,
				control: { type: 'dropdown', key: 'mediaShelfStyle', options: { vellum: t('半透硫酸纸插袋'), frosted: t('水彩雾面亚克力'), rail: t('纸色细搁条'), acrylic: t('立体亚克力陈列架') } },
			},
		],
	};
}

export function fontsGroup(s: () => LexDaysSettings, io: SettingIO): SettingDefinitionItem {
	const options: Record<string, string> = {};
	SCRIPT_FONTS.forEach(([k, n], i) => { options[k] = i === 0 ? n + t('（默认）') : n; });
	options.local = t('用本机装的字体');
	return {
		type: 'group',
		heading: t('字体'),
		items: [
			{ name: t('手写字体'), desc: t('用于月份和星期'), control: { type: 'dropdown', key: 'scriptFont', options } },
			fontItem(io, t('本机字体名'), '', 'localScriptFont', 'LHF Stanford Script', () => s().scriptFont === 'local'),
			fontItem(io, t('内容字体'), t('用于待办、日程、笔记等你写的内容；留空跟随界面字体'), 'cnFont', t('微软雅黑')),
			{ name: t('内容字体大小'), control: { type: 'slider', key: 'inkScale', min: 80, max: 180, step: 5 } },
			{ name: t('内容字体加粗'), control: { type: 'toggle', key: 'inkBold' } },
			fontItem(io, t('日期数字字体'), t('留空跟随界面字体'), 'numberFont', ''),
		],
	};
}
