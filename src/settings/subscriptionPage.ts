// 「连接」页签里的日历订阅（滴答清单和其他 .ics / webcal:// 链接）：每条订阅一个原生子页面，只读拉取。
// 参照 Apple 日历「添加订阅日历」：贴链接 → 先取一次确认能用 → 再加进列表；链接里常带私密令牌，只进本机钥匙串。
import type { Setting, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import type { SourceStatus, SyncErrorCode } from '../data/caldav/sync';
import { normalizeSubscriptionUrl } from '../data/caldav/subscription';
import { calendarSourceName, t } from '../i18n';
import { addSubscriptionPageId, colorDot, deleteRow, errorCode, showResult, syncErrorText, type ConnectHost } from './caldavPage';
import type { IcsPreset, IcsSubscriptionConfig } from './defaults';

/** 订阅类型的名字（也是没起名时的默认名） */
export function icsPresetLabel(preset: IcsPreset): string {
	return preset === 'dida365' ? t('滴答清单') : t('URL 订阅');
}

function defaultName(preset: IcsPreset): string {
	return preset === 'dida365' ? t('滴答清单') : t('日历订阅');
}

/** 订阅出错时的一句话：链接失效和不是日历要说清，其余同 CalDAV */
export function subscriptionErrorText(code: SyncErrorCode | undefined): string {
	switch (code) {
		case 'auth':
		case 'not-found': return t('链接已失效，请重新复制');
		case 'not-caldav': return t('这个链接不是日历订阅');
		case 'insecure-url': return t('只支持 https:// 或 webcal:// 开头的链接');
		default: return syncErrorText(code);
	}
}

export function subscriptionStatus(sub: IcsSubscriptionConfig, status: SourceStatus | undefined): { text: string; warn: boolean } {
	if (!sub.enabled) return { text: t('已暂停'), warn: false };
	if (status?.lastError) return { text: status.lastError === 'auth' || status.lastError === 'not-found' ? t('链接已失效') : t('同步出错'), warn: true };
	if (!status) return { text: t('还没有同步过'), warn: false };
	return { text: t('{n} 条', { n: status.pulled }), warn: false };
}

/** 贴进来的链接：先规范化、再取一次；能用返回 https 地址和条数，不能用在原处说原因并返回 null */
async function tryLink(host: ConnectHost, key: string, setting: Setting, raw: string): Promise<{ url: string; count: number } | null> {
	const url = normalizeSubscriptionUrl(raw);
	if (!url) {
		showResult(host, key, setting, false, raw.trim() ? subscriptionErrorText('insecure-url') : t('请粘贴订阅链接'));
		return null;
	}
	try {
		return { url, count: await host.testSubscription(url) };
	} catch (e) {
		showResult(host, key, setting, false, subscriptionErrorText(errorCode(e)));
		return null;
	}
}

/** 一行链接输入：输入的内容只在内存里，按钮成功后才进钥匙串 */
function linkInput(host: ConnectHost, key: string, setting: Setting, placeholder: string): void {
	host.state.accountForm?.clear();
	delete host.state.accountForm;
	setting.addText((text) => {
		text.inputEl.autocomplete = 'off';
		text.inputEl.spellcheck = false;
		text.setPlaceholder(placeholder).setValue(host.state.typed?.[key] ?? '');
		text.onChange((v) => { (host.state.typed ??= {})[key] = v; });
	});
}

/** 「添加日历」里滴答清单或 URL 订阅的子页面：贴链接 → 添加（先试取一次），加好回到列表 */
export function addSubscriptionPage(host: ConnectHost, preset: IcsPreset): SettingDefinitionItem {
	const key = addSubscriptionPageId(preset);
	const draft = () => ((host.state.subDrafts ??= {})[preset] ??= { name: '' });
	const busy = () => !!host.state.busy?.[key];
	const rows: SettingGroupItem[] = [
		{ name: t('订阅链接'), desc: preset === 'dida365' ? t('在滴答清单「设置 → 关联与导入 → 订阅滴答清单」开启并复制链接（只读）') : t('粘贴 .ics 或 webcal:// 链接'),
			render: (setting) => linkInput(host, key, setting, 'webcal://') },
		{ name: t('名称'), render: (setting) => {
			setting.addText((text) => text.setPlaceholder(defaultName(preset)).setValue(draft().name).onChange((v) => { draft().name = v.trim(); }));
		} },
		{ name: t('添加'), desc: host.state.result?.[key]?.text ?? t('只保存在本机钥匙串，不写进笔记库'), render: (setting) => {
			setting.addButton((button) => {
				button.setButtonText(busy() ? t('正在添加…') : t('添加')).setCta().setDisabled(busy());
				button.onClick(async () => {
					(host.state.busy ??= {})[key] = true;
					button.setDisabled(true);
					button.setButtonText(t('正在添加…'));
					try {
						const link = await tryLink(host, key, setting, host.state.typed?.[key] ?? '');
						if (!link) return;
						const sub = await host.addSubscription({ preset, url: link.url, name: draft().name || defaultName(preset) });
						if (!sub) { showResult(host, key, setting, false, subscriptionErrorText('insecure-url')); return; }
						if (host.state.subDrafts) delete host.state.subDrafts[preset];
						if (host.state.typed) delete host.state.typed[key];
						if (host.state.result) delete host.state.result[key];
						void host.syncNow().then(() => host.update(), () => host.update());
						host.back();
					} finally {
						host.state.busy[key] = false;
						button.setDisabled(false);
						button.setButtonText(t('添加'));
						host.update();
					}
				});
			});
		} },
	];
	return { type: 'page', id: key, name: icsPresetLabel(preset), desc: preset === 'dida365' ? t('ICS 订阅') : undefined, items: [{ type: 'group', items: rows }] } as SettingDefinitionItem;
}

/** 已有订阅的子页面：改名、换颜色和来源标签、换链接、暂停；底部删除 */
export function subscriptionPage(host: ConnectHost, sub: IcsSubscriptionConfig): SettingDefinitionItem {
	const id = sub.id;
	const cur = () => host.settings().subscriptions.find((x) => x.id === id) ?? sub;
	const patch = async (next: Partial<IcsSubscriptionConfig>, redraw = false) => {
		Object.assign(cur(), next);
		await host.save();
		if (redraw) host.update();
	};
	// 上次同步出错时，链接那一行直接说是什么问题（和列表右侧的状态对上）
	const lastError = () => {
		const error = host.sourceStatus(id)?.lastError;
		return error ? subscriptionErrorText(error) : undefined;
	};
	const rows: SettingGroupItem[] = [
		{ name: t('名称'), render: (setting) => {
			setting.addText((text) => text.setPlaceholder(defaultName(sub.preset)).setValue(cur().name)
				.onChange((v) => void patch({ name: v.trim() || defaultName(sub.preset) })));
		} },
		{ name: t('颜色'), render: (setting) => colorDot(setting, () => cur().color, (color) => void patch({ color }, true)) },
		{ name: t('来源标签'), desc: t('显示在每条日程旁'), render: (setting) => {
			setting.addText((text) => text.setPlaceholder(calendarSourceName(sub.preset === 'dida365' ? 'dida365' : 'ics') ?? '').setValue(cur().sourceLabel ?? '')
				.onChange((v) => {
					const label = v.trim().slice(0, 12);
					if (label) void patch({ sourceLabel: label });
					else { delete cur().sourceLabel; void host.save(); }
				}));
		} },
		{ name: t('订阅链接'), desc: host.state.result?.[id]?.text ?? lastError() ?? t('只保存在本机钥匙串，不写进笔记库'), render: (setting) => {
			linkInput(host, id, setting, host.hasSubscriptionUrl(id) ? '••••••••' : 'webcal://');
			setting.addButton((button) => button.setButtonText(t('更新')).onClick(async () => {
				button.setDisabled(true);
				const link = await tryLink(host, id, setting, host.state.typed?.[id] ?? '');
				button.setDisabled(false);
				if (!link) return;
				host.setSubscriptionUrl(id, link.url);
				if (host.state.typed) delete host.state.typed[id];
				showResult(host, id, setting, true, t('已更新，取到 {n} 条', { n: link.count }));
				void host.syncNow().then(() => host.update(), () => host.update());
			}));
		} },
		{ name: t('启用'), render: (setting) => {
			setting.addToggle((toggle) => toggle.setValue(cur().enabled).onChange((v) => void patch({ enabled: v })));
		} },
	];
	const status = () => subscriptionStatus(cur(), host.sourceStatus(id));
	return {
		type: 'page',
		id,
		name: sub.name || defaultName(sub.preset),
		desc: sub.sourceLabel ?? calendarSourceName(sub.preset === 'dida365' ? 'dida365' : 'ics'),
		displayValue: () => status().text,
		status: () => (status().warn ? 'warning' : null),
		items: [
			{ type: 'group', items: rows },
			{ type: 'group', items: [deleteRow(host, id, t('删除订阅'), t('本机保存的链接会一起清除'), () => host.removeSubscription(id))] },
		],
	} as SettingDefinitionItem;
}
