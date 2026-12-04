// 测试里要真的渲染 Svelte 组件时，把 .svelte 编译成服务端渲染的模块（不需要浏览器环境）。
import { compile } from 'svelte/compiler';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: { include: ['tests/**/*.test.ts'] },
	plugins: [{
		name: 'lexdays-svelte-ssr',
		transform(code: string, id: string) {
			if (!id.endsWith('.svelte')) return undefined;
			const out = compile(code, { filename: id, generate: 'server' });
			return { code: out.js.code, map: out.js.map };
		},
	}],
});
