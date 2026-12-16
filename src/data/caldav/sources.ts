// 日历账号和订阅的增删：设置里只记元数据，密码和订阅链接同时进出本机钥匙串。
// 删账号、删订阅时当场清掉钥匙串里对应的密码和链接（账号连旧版键一起清）。
import {
	EXTERNAL_DEFAULT_COLOR, newSourceId,
	type CalDavAccountConfig, type CalDavSettings, type IcsPreset, type IcsSubscriptionConfig,
} from '../../settings/defaults';
import type { ColorKey } from '../../domain/colors';
import type { CalDavPreset } from './client';
import type { CredentialStore } from './credentials';
import { normalizeSubscriptionUrl } from './subscription';

type Secrets = Pick<CredentialStore, 'deleteAccount' | 'setSubscriptionUrl' | 'deleteSubscription'>;

/** 新建一个账号（还没连接，没有日历） */
export function addAccount(s: CalDavSettings, input: { preset: CalDavPreset; serverUrl?: string; username?: string; name?: string }): CalDavAccountConfig {
	const ids = new Set(s.accounts.map((a) => a.id));
	let id = newSourceId('acc');
	while (ids.has(id)) id = newSourceId('acc');
	const account: CalDavAccountConfig = {
		id, name: input.name?.trim() ?? '', preset: input.preset, serverUrl: input.serverUrl?.trim() ?? '',
		username: input.username?.trim() ?? '', enabled: true, calendars: [],
	};
	s.accounts.push(account);
	return account;
}

/** 删账号：钥匙串里的密码（含旧版键）当场清掉；推送目标指着它就关掉推送 */
export function removeAccount(s: CalDavSettings, secrets: Secrets, id: string): boolean {
	const account = s.accounts.find((a) => a.id === id);
	if (!account) return false;
	secrets.deleteAccount(account);
	s.accounts = s.accounts.filter((a) => a.id !== id);
	if (s.pushAccountId === id) Object.assign(s, { pushEnabled: false, pushAccountId: '', pushCalendarUrl: '' });
	return true;
}

/** 加订阅：链接规范化（webcal → https）后只进钥匙串；链接不安全或不合法返回 null，什么都不存 */
export function addSubscription(s: CalDavSettings, secrets: Secrets,
	input: { preset: IcsPreset; url: string; name?: string; color?: ColorKey; sourceLabel?: string }): IcsSubscriptionConfig | null {
	const url = normalizeSubscriptionUrl(input.url);
	if (!url) return null;
	const ids = new Set(s.subscriptions.map((x) => x.id));
	let id = newSourceId('sub');
	while (ids.has(id)) id = newSourceId('sub');
	const label = input.sourceLabel?.trim();
	const sub: IcsSubscriptionConfig = {
		id, preset: input.preset, name: input.name?.trim() ?? '', ...(label ? { sourceLabel: label } : {}),
		color: input.color ?? EXTERNAL_DEFAULT_COLOR, enabled: true,
	};
	secrets.setSubscriptionUrl(id, url);
	s.subscriptions.push(sub);
	return sub;
}

/** 删订阅：钥匙串里的链接当场清掉 */
export function removeSubscription(s: CalDavSettings, secrets: Secrets, id: string): boolean {
	if (!s.subscriptions.some((x) => x.id === id)) return false;
	secrets.deleteSubscription(id);
	s.subscriptions = s.subscriptions.filter((x) => x.id !== id);
	return true;
}
