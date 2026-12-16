// 插件运行时的网络出口：Obsidian 的 requestUrl（不受 CORS 限制，桌面和手机都能用）。
// 单独成文件，客户端和测试不依赖 obsidian 包。
import { requestUrl } from 'obsidian';
import type { Transport } from './client';

export const obsidianTransport: Transport = async (req) => {
	const res = await requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body, throw: false });
	let text = '';
	try { text = res.text; } catch { text = ''; }
	return { status: res.status, headers: res.headers, text };
};
