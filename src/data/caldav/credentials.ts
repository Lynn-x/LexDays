// CalDAV 密码和日历订阅链接只存在本机：优先 Obsidian 的钥匙串（app.secretStorage，1.11.4 起），
// 没有就退到本库的 localStorage（app.saveLocalStorage）；测试用内存。绝不写进 data.json。
import type { App } from 'obsidian';
import { stableHash } from '../../domain/ics';
import type { CalDavAccountConfig } from '../../settings/defaults';

export interface SecretBackend {
	get(key: string): string | null;
	set(key: string, value: string): void;
	remove(key: string): void;
}

export function memoryBackend(): SecretBackend {
	const map = new Map<string, string>();
	return {
		get: (k) => map.get(k) ?? null,
		set: (k, v) => { map.set(k, v); },
		remove: (k) => { map.delete(k); },
	};
}

/** Obsidian 自带的存储：钥匙串优先，旧版退到按库区分的 localStorage。 */
export function obsidianBackend(app: App): SecretBackend {
	const secrets = (app as Partial<Pick<App, 'secretStorage'>>).secretStorage;
	if (secrets && typeof secrets.setSecret === 'function') {
		return {
			get: (k) => secrets.getSecret(k) || null,
			set: (k, v) => secrets.setSecret(k, v),
			// 钥匙串没有删除接口，写空值当作删除；写不进去时读出来的旧值也会被下一次 set 覆盖
			remove: (k) => { try { secrets.setSecret(k, ''); } catch { /* 留给下一次 set 覆盖 */ } },
		};
	}
	return {
		get: (k) => { const v: unknown = app.loadLocalStorage(k); return typeof v === 'string' && v ? v : null; },
		set: (k, v) => app.saveLocalStorage(k, v),
		remove: (k) => app.saveLocalStorage(k, null),
	};
}

/** 旧版（单账号）钥匙串用的账号身份：服务商 + 地址 + 用户名。新版按账号 id 存，查不到时回退到这个键，老用户升级不用重填密码。 */
export function caldavAccountId(s: Pick<CalDavAccountConfig, 'preset' | 'serverUrl' | 'username'>): string {
	return stableHash(`${s.preset}|${s.preset === 'custom' ? s.serverUrl.trim() : ''}|${s.username.trim().toLowerCase()}`);
}

/** 认得出一个账号的几项：id 和身份（服务商、地址、用户名） */
type AccountIdentity = Pick<CalDavAccountConfig, 'id' | 'preset' | 'serverUrl' | 'username'>;

/** 订阅链接在钥匙串里的名字（按订阅 id） */
const subscriptionKey = (subscriptionId: string) => `url-${subscriptionId}`;

export class CredentialStore {
	/** scope 区分不同的库（例如库名），钥匙串是全应用共享的 */
	constructor(private backend: SecretBackend, private scope: string) {}

	private key(name: string): string {
		// 钥匙串的键只能是小写字母、数字和短横线
		return `lexdays-caldav-${stableHash(this.scope)}-${name}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
	}

	getSecret(name: string): string | null {
		return this.backend.get(this.key(name)) || null;
	}

	setSecret(name: string, value: string): void {
		if (value) this.backend.set(this.key(name), value);
		else this.deleteSecret(name);
	}

	deleteSecret(name: string): void {
		this.backend.remove(this.key(name));
	}

	/**
	 * 账号密码的键：账号 id + 账号身份（服务商 + 地址 + 用户名）。
	 * 服务商、地址或用户名一变，键就对不上，读出来是 null：旧密码绝不会发到新服务器。
	 */
	private accountKey(account: AccountIdentity): string {
		return `${account.id}-${caldavAccountId(account)}`;
	}

	/** 账号密码：只按「id + 身份」找；找不到再按旧版单账号的身份键找（同样绑定身份），找到就搬到新键下、旧键清掉 */
	accountPassword(account: AccountIdentity): string | null {
		const own = this.getSecret(this.accountKey(account));
		if (own) return own;
		const legacy = caldavAccountId(account);
		const old = this.getSecret(legacy);
		if (!old) return null;
		this.setSecret(this.accountKey(account), old);
		this.deleteSecret(legacy);
		return old;
	}

	setAccountPassword(account: AccountIdentity, password: string): void {
		this.setSecret(this.accountKey(account), password);
	}

	/** 删账号或改了身份：这个身份的新键、旧版身份键，以及 1.3 开发版只按 id 存的键都清掉 */
	deleteAccount(account: AccountIdentity): void {
		this.deleteSecret(this.accountKey(account));
		this.deleteSecret(caldavAccountId(account));
		this.deleteSecret(account.id);
	}

	subscriptionUrl(subscriptionId: string): string | null {
		return this.getSecret(subscriptionKey(subscriptionId));
	}

	setSubscriptionUrl(subscriptionId: string, url: string): void {
		this.setSecret(subscriptionKey(subscriptionId), url);
	}

	deleteSubscription(subscriptionId: string): void {
		this.deleteSecret(subscriptionKey(subscriptionId));
	}
}
