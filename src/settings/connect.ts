// 「连接」页签：把外部日历、滴答清单、AI 工具和旧日程接进手账。
// 自上而下回答：同步开没开、多久一次、推不推回手机 → 已经接了哪些日历 → 还能接哪几家（一眼看全）→ 其他连接。
// 参照 Apple 设置「日历 → 账户」（账号列表右侧显示状态）、滴答清单「日历关联」（每家一个入口，点哪家进哪家）、
// Things 3「设置 → 日历事件」（总开关在最上面）。
import type { SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import { t } from '../i18n';
import { accountName, accountPage, addAccountPage, syncStatusText, type ConnectHost } from './caldavPage';
import { addSubscriptionPage, subscriptionPage } from './subscriptionPage';

/** 同步间隔：0 是手动（每次打开 Obsidian 时取一次，其余点「立即同步」） */
const INTERVALS = [0, 15, 30, 60];

/** 推送目标的下拉值：账号 id 和日历地址用空格隔开（账号 id 里没有空格） */
const targetValue = (accountId: string, url: string) => `${accountId} ${url}`;

/** 能推送的日历：开着的账号里不是只读的日历 */
function writableTargets(host: ConnectHost) {
	return host.settings().accounts.filter((a) => a.enabled).flatMap((a) =>
		a.calendars.filter((c) => !c.readOnly).map((c) => ({ value: targetValue(a.id, c.url), label: `${accountName(a)} · ${c.name}` })));
}

function syncGroup(host: ConnectHost): SettingDefinitionItem {
	const s = host.settings;
	const on = () => s().enabled;
	const save = async (next: Partial<ReturnType<typeof s>>, redraw = false) => {
		Object.assign(s(), next);
		await host.save();
		if (redraw) host.update();
	};
	// 出错时按出错那个账号的服务商给提示（多个账号时不说成别家的）
	const status = () => {
		const last = host.lastSync();
		const failed = s().accounts.find((a) => a.id === last?.errors[0]?.source);
		return syncStatusText(last, host.syncing(), s().pushEnabled && !!s().pushCalendarUrl, failed?.preset);
	};
	const items: SettingGroupItem[] = [
		{ name: t('开启日历同步'), desc: t('外部日历的日程显示在周视图和月视图里'), render: (setting) => {
			setting.addToggle((toggle) => toggle.setValue(on()).onChange((v) => void save({ enabled: v }, true)));
		} },
		{ name: t('同步间隔'), visible: on, render: (setting) => {
			setting.addDropdown((dd) => {
				const cur = s().syncIntervalMin;
				for (const n of [...new Set([...INTERVALS, cur])].sort((a, b) => a - b)) dd.addOption(String(n), n ? t('{n} 分钟', { n }) : t('手动'));
				dd.setValue(String(cur));
				dd.onChange((v) => void save({ syncIntervalMin: Number(v) }));
			});
		} },
		{ name: t('同步状态'), desc: on() ? status() : '', visible: on, render: (setting) => {
			setting.addButton((button) => {
				const refreshButton = () => {
					const busy = host.syncing();
					button.setButtonText(busy ? t('同步中…') : t('立即同步')).setDisabled(busy);
				};
				refreshButton();
				const refreshSyncStatus = (refreshAccounts = false) => {
					const row = setting.settingEl;
					if (!on() || row.isConnected === false || row.isShown?.() === false) return;
					setting.setDesc(status());
					refreshButton();
					if (refreshAccounts) host.update();
				};
				host.state.refreshSyncStatus = refreshSyncStatus;
				button.onClick(async () => {
					button.setButtonText(t('同步中…'));
					button.setDisabled(true);
					setting.setDesc(t('同步中…'));
					try { await host.syncNow(); } catch { /* 结果记在上次同步里 */ }
					// 留在原列表时一并更新各账号的条数，换页后只通知当前状态行。
					const current = host.state.refreshSyncStatus;
					if (current === refreshSyncStatus) refreshSyncStatus(true);
					else current?.();
				});
			});
		} },
		{ name: t('推回手机日历'), desc: t('建议先在手机日历新建一个「LexDays」专属空日历再选它；只维护插件写入的日程，不碰原有日程'),
			visible: () => on() && writableTargets(host).length > 0, render: (setting) => {
				setting.addToggle((toggle) => toggle.setValue(s().pushEnabled).onChange((v) => void save({ pushEnabled: v }, true)));
			} },
		{ name: t('推送到'), visible: () => on() && s().pushEnabled && writableTargets(host).length > 0, render: (setting) => {
			setting.addDropdown((dd) => {
				dd.addOption('', t('选择日历'));
				for (const c of writableTargets(host)) dd.addOption(c.value, c.label);
				const cur = s().pushAccountId && s().pushCalendarUrl ? targetValue(s().pushAccountId, s().pushCalendarUrl) : '';
				dd.setValue(writableTargets(host).some((c) => c.value === cur) ? cur : '');
				dd.onChange((v) => {
					const at = v.indexOf(' ');
					void save(at > 0 ? { pushAccountId: v.slice(0, at), pushCalendarUrl: v.slice(at + 1) } : { pushAccountId: '', pushCalendarUrl: '' });
				});
			});
		} },
	];
	return { type: 'group', heading: t('日历同步'), items };
}

/**
 * 「添加日历」里一眼能看到的七个入口（参照滴答清单「日历关联」：每家一个格子，点哪家进哪家）。
 * 顺序同 CSS 里 .lp-provider-grid 的图标顺序（styles.src.css），改顺序两边一起改。
 */
const ADD_ENTRIES = ['icloud', 'wecom', 'feishu', 'dingtalk', 'dida365', 'custom', 'ics'] as const;

/** 连接页签的全部分组；没开同步时只留总开关和其他连接 */
export function connectGroups(host: ConnectHost, others: SettingDefinitionItem[]): SettingDefinitionItem[] {
	const s = host.settings;
	const on = () => s().enabled;
	const connected = () => s().accounts.length + s().subscriptions.length > 0;
	return [
		syncGroup(host),
		{ type: 'group', heading: t('已连接的日历'), visible: () => on() && connected(), items: [
			...s().accounts.map((a) => accountPage(host, a)),
			...s().subscriptions.map((x) => subscriptionPage(host, x)),
		] as SettingGroupItem[] },
		{ type: 'group', heading: t('添加日历'), cls: 'lp-provider-grid', visible: on, items: ADD_ENTRIES.map((p) =>
			p === 'dida365' ? addSubscriptionPage(host, 'dida365') : p === 'ics' ? addSubscriptionPage(host, 'custom') : addAccountPage(host, p)) as SettingGroupItem[] },
		{ type: 'group', heading: t('其他连接'), items: others as SettingGroupItem[] },
	];
}
