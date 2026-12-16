// CalDAV 测试用的本地假服务器：按「方法 + 地址」回预设内容，记下每个请求。不发任何真实网络请求。
import type { HttpRequest, HttpResponse, Transport } from '../../src/data/caldav/client';

export type Route = (req: HttpRequest) => HttpResponse | Promise<HttpResponse>;

export function mockTransport(routes: Record<string, Route | HttpResponse>): Transport & { calls: HttpRequest[] } {
	const calls: HttpRequest[] = [];
	const transport = (async (req: HttpRequest) => {
		calls.push(req);
		const route = routes[`${req.method} ${req.url}`];
		if (!route) return { status: 404, headers: {}, text: '' };
		return typeof route === 'function' ? route(req) : route;
	}) as Transport & { calls: HttpRequest[] };
	transport.calls = calls;
	return transport;
}

export const ms = (body: string): HttpResponse => ({ status: 207, headers: { 'Content-Type': 'application/xml' }, text: body });
