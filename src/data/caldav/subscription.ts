// 只读日历订阅（.ics / webcal://，例如滴答清单）：GET 一份 .ics 文本，交给 domain/ics 解析。
// 订阅链接里常带私密令牌：链接只存在本机钥匙串（见 credentials.ts），不进 data.json，也不进任何日志和报错。
import { assertSecureUrl, CalDavError, type HttpResponse, type Transport } from './client';

/** 用户贴进来的订阅链接 → 能直接请求的 https 地址；webcal:// 和 webcals:// 都按 https 处理。不合法或不安全时返回 null。 */
export function normalizeSubscriptionUrl(raw: string): string | null {
	const text = raw.trim();
	if (!text) return null;
	const swapped = text.replace(/^webcals?:\/\//i, 'https://');
	try {
		return assertSecureUrl(swapped).href;
	} catch {
		return null;
	}
}

function header(headers: Record<string, string>, name: string): string | undefined {
	const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
	return key ? headers[key] : undefined;
}

/** 拉订阅：不带任何认证头；跟随重定向（最多 5 次），每一跳都只许 https（本机除外），不许从 https 降到 http。 */
export class IcsSubscriptionClient {
	constructor(private transport: Transport, private timeoutMs = 30_000) {}

	async fetchIcs(url: string): Promise<string> {
		let current = url;
		for (let hop = 0; hop < 6; hop++) {
			assertSecureUrl(current);
			let res: HttpResponse;
			try {
				res = await this.withTimeout(this.transport({ url: current, method: 'GET', headers: { Accept: 'text/calendar' } }));
			} catch (e) {
				if (e instanceof CalDavError) throw e;
				throw new CalDavError('unreachable');
			}
			const location = header(res.headers, 'location');
			if ([301, 302, 303, 307, 308].includes(res.status) && location) {
				let next: string;
				try { next = new URL(location, current).href; } catch { throw new CalDavError('not-caldav', res.status); }
				if (new URL(current).protocol === 'https:' && new URL(next).protocol !== 'https:') throw new CalDavError('insecure-url', res.status);
				current = next;
				continue;
			}
			if (res.status === 401 || res.status === 403) throw new CalDavError('auth', res.status);
			if (res.status === 404 || res.status === 410) throw new CalDavError('not-found', res.status);
			if (res.status >= 500) throw new CalDavError('server', res.status);
			if (res.status < 200 || res.status >= 300 || !/BEGIN:VCALENDAR/i.test(res.text)) throw new CalDavError('not-caldav', res.status);
			return res.text;
		}
		throw new CalDavError('not-caldav');
	}

	private withTimeout<T>(p: Promise<T>): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new CalDavError('unreachable')), this.timeoutMs);
			p.then((v) => { window.clearTimeout(timer); resolve(v); }, (e: unknown) => { window.clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); });
		});
	}
}
